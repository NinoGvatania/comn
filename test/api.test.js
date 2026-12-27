import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { createBotHandler } from '../src/bot.js';
import { signInitData, validateInitData } from '../src/telegram.js';
import { parseDeadlineText, fmtDate, addDays, mskDate } from '../src/deadline.js';

const TOKEN = '123456:TEST';
const config = {
  botToken: TOKEN, webappUrl: 'https://app.example', adminIds: [999], devAuth: false,
  prices: { bumpMinStars: 50, bumpMaxStars: 10000, bumpHours: 24, bumpPresets: [50, 100, 250, 500, 1000] },
  reviewAskAfterHours: 72,
};

// stars: транзакции бота для getStarTransactions (массив в том порядке, в каком их отдаёт Telegram)
// answers: ответы на методы бота (значение или функция от тела запроса); files: файлы по file_path для download
function setup({ cfg = config, stars = null, rejectSafe, chats = {}, me = null, answers = {}, files = {} } = {}) {
  const db = openDb(':memory:');
  const sent = [];
  const bot = {
    async call(method, body) {
      sent.push({ method, body });
      if (method === 'createInvoiceLink') return 'https://t.me/$invoice';
      if (method === 'getStarTransactions' && stars) return { transactions: stars.slice(body.offset || 0, (body.offset || 0) + (body.limit || 100)) };
      return true;
    },
    async safe(method, body) {
      sent.push({ method, body });
      if (method === 'getChat') return chats[body.chat_id] || true;
      if (method === 'getMe' && me) return me;
      if (rejectSafe?.(method, body)) return null;
      const a = answers[method];
      return (typeof a === 'function' ? a(body) : a) ?? true;
    },
    async download(filePath) {
      sent.push({ method: 'download', body: { file_path: filePath } });
      return files[filePath] ?? null;
    },
    async upload(method, fields, files) {
      sent.push({ method, body: fields, files: Object.keys(files) });
      return true;
    },
  };
  const log = { warn() {}, error(e) { console.error(e); } };
  const app = createApp({ db, bot, config: cfg, log });
  const botHandler = createBotHandler({ db, bot, app, config: cfg, log });
  const server = http.createServer((req, res) => app.handleHttp(req, res));
  return new Promise((resolve) => server.listen(0, () => resolve({ db, sent, app, botHandler, server, port: server.address().port })));
}

// Текст сообщения бота: у приветствия с обложкой он в подписи к картинке
const textOf = (m) => m?.body?.text ?? m?.body?.caption ?? '';
const appUrl = (m, row = 0) => m.reply_markup.inline_keyboard[row]?.[0]?.web_app?.url;

const initFor = (user, extra = {}) => signInitData({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify(user), query_id: 'x', ...extra }, TOKEN);

// Срок по Москве через n дней (YYYY-MM-DD), как его присылает календарь приложения
const inDays = (n) => new Date(Date.now() + 3 * 3600 * 1000 + n * 86400 * 1000).toISOString().slice(0, 10);

function client(port, user, extra) {
  const init = user ? initFor(user, extra) : '';
  return async (method, path, body) => {
    // Срок у запроса обязателен: где тест его не задаёт, ставим через неделю
    if (method === 'POST' && path === '/api/requests' && body && !('deadline_date' in body) && !('deadline' in body)) body = { ...body, deadline_date: inDays(7) };
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method, headers: { 'content-type': 'application/json', ...(init ? { authorization: 'tma ' + init } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, data: await res.json() };
  };
}

// Сделка без лишних уведомлений: запрос заказчика закрыт в приложении с выбранным исполнителем (оба уже есть в базе).
// Оценить друг друга могут только участники сделки. ago: сколько секунд назад закрыт
const deal = (db, customerId, executorId, ago = 0) => {
  const t = Math.floor(Date.now() / 1000) - ago;
  return Number(db.prepare(`INSERT INTO requests (customer_id, category, title, status, chosen_executor_id, created_at, closed_at)
    VALUES (?, 'work', 'Сделка', 'closed', ?, ?, ?)`).run(customerId, executorId, t, t).lastInsertRowid);
};

test('initData: подпись проверяется, подделка отклоняется', () => {
  const init = initFor({ id: 1, first_name: 'A' });
  assert.equal(validateInitData(init, TOKEN).user.id, 1);
  assert.equal(validateInitData(init, '1:OTHER'), null);
  assert.equal(validateInitData(init.replace('first_name', 'first_namf'), TOKEN), null);
});

test('справочники: предметы и вузы по группам, без повторов', async () => {
  const { SUBJECTS, SUBJECT_GROUPS, UNIVERSITIES, UNIVERSITY_GROUPS } = await import('../src/catalog.js');
  for (const [flat, groups] of [[SUBJECTS, SUBJECT_GROUPS], [UNIVERSITIES, UNIVERSITY_GROUPS]]) {
    assert.ok(flat.length > 100);
    assert.equal(new Set(flat).size, flat.length);
    assert.deepEqual(flat, groups.flatMap((g) => g.items));
    for (const g of groups) assert.ok(g.title && g.items.length);
  }
  assert.deepEqual(SUBJECT_GROUPS.map((g) => g.title), ['Технические', 'Экономические', 'Естественные', 'Гуманитарные']);
});

test('полный сценарий: запрос → отклик → контакт → отзывы → оплата', async () => {
  const { db, sent, app, botHandler, server, port } = await setup();
  try {
    const anon = client(port, null);
    assert.equal((await anon('GET', '/api/me')).status, 401);

    const customer = client(port, { id: 10, first_name: 'Маша', username: 'masha' });
    const exec = client(port, { id: 20, first_name: 'Петя' }); // без юзернейма
    const exec2 = client(port, { id: 30, first_name: 'Оля', username: 'olya' });

    // Анкеты исполнителей
    let r = await exec('PUT', '/api/executor', { university: 'НИУ ВШЭ', subjects: ['Математический анализ'], work_types: ['Решение задач'], about: 'ФКН, 3 курс', price_from: 500 });
    assert.equal(r.status, 200);
    assert.equal(r.data.executor.is_published, true, 'анкета сразу в каталоге бесплатно');
    r = await exec2('PUT', '/api/executor', { university: 'МФТИ', subjects: ['Физика'] });
    assert.equal(r.status, 200);
    assert.equal((await exec('PUT', '/api/executor', { university: 'НИУ ВШЭ', subjects: [] })).status, 400);

    // Каталог и фильтры
    r = await customer('GET', '/api/executors');
    assert.equal(r.data.items.length, 2);
    r = await customer('GET', '/api/executors?subject=' + encodeURIComponent('Математический анализ'));
    assert.deepEqual(r.data.items.map((x) => x.user.id), [20]);
    r = await customer('GET', '/api/executors?university=' + encodeURIComponent('МФТИ'));
    assert.deepEqual(r.data.items.map((x) => x.user.id), [30]);
    r = await exec('GET', '/api/executors');
    assert.deepEqual(r.data.items.map((x) => x.user.id).sort(), [20, 30], 'своя анкета в общем списке, без закрепа');
    assert.equal(r.data.pinned, undefined);
    r = await exec('GET', '/api/executors?university=' + encodeURIComponent('МФТИ'));
    assert.deepEqual(r.data.items.map((x) => x.user.id), [30], 'и фильтры действуют на неё как на всех');

    // Запрос: уходит пуш исполнителю ВШЭ по матану
    sent.length = 0;
    r = await customer('POST', '/api/requests', { category: 'exam', title: 'Разобрать билеты по матану', subject: 'Математический анализ', university: 'НИУ ВШЭ', budget: 1500 });
    assert.equal(r.status, 200);
    const reqId = r.data.id;
    const push = sent.find((s) => s.method === 'sendMessage' && s.body.chat_id === 20)?.body;
    assert.ok(push, 'исполнитель получил пуш');
    assert.match(push.text, /Новый запрос по твоему предмету<\/b>/);
    assert.match(push.text, /Разобрать билеты по матану/);
    assert.match(push.text, /1[\s\u00a0]500 ₽/, 'бюджет с разрядами');
    assert.equal(appUrl(push), `https://app.example/#request/${reqId}`, 'кнопка ведёт сразу на запрос');
    assert.equal(push.reply_markup.inline_keyboard[0][0].style, 'primary', 'главная кнопка цветная');
    assert.ok(!sent.some((s) => s.body?.chat_id === 30), 'исполнитель другого вуза пуш не получил');
    assert.equal((await customer('POST', '/api/requests', { category: 'bad', title: 'x', subject: 'y' })).status, 400);

    // Переключатель «Присылать новые запросы» в профиле: выключил, пуша нет; включил, снова приходят
    assert.equal((await customer('PUT', '/api/executor/notify', { on: false })).status, 404, 'без анкеты переключать нечего');
    r = await exec('PUT', '/api/executor/notify', { on: false });
    assert.equal(r.data.executor.notify_new, false);
    sent.length = 0;
    const quietId = (await customer('POST', '/api/requests', { category: 'exam', title: 'Ещё матан', subject: 'Математический анализ', university: 'НИУ ВШЭ' })).data.id;
    assert.ok(!sent.some((s) => s.body?.chat_id === 20), 'выключил: пуша нет');
    assert.equal((await exec('PUT', '/api/executor/notify', { on: true })).data.executor.notify_new, true);
    // Лента «Мои предметы»: только предметы из анкеты
    await customer('POST', '/api/requests', { category: 'work', title: 'Курсовая по физике', subject: 'Физика', university: 'НИУ ВШЭ' });
    r = await exec('GET', '/api/requests?scope=feed&my_subjects=1');
    assert.ok(r.data.items.length >= 2 && r.data.items.every((x) => x.subject === 'Математический анализ'), 'только мои предметы');
    r = await exec('GET', '/api/requests?scope=feed&university=' + encodeURIComponent('МФТИ|НИУ ВШЭ'));
    assert.ok(r.data.items.length >= 2 && r.data.items.every((x) => ['МФТИ', 'НИУ ВШЭ'].includes(x.university)), 'несколько вузов сразу');
    r = await exec2('GET', '/api/requests?scope=feed&subject=' + encodeURIComponent('Физика|Математический анализ'));
    assert.deepEqual([...new Set(r.data.items.map((x) => x.subject))].sort(), ['Математический анализ', 'Физика'], 'несколько предметов сразу');
    r = await exec('GET', '/api/requests?scope=feed&university=' + encodeURIComponent('МФТИ'));
    assert.equal(r.data.items.length, 0, 'в МФТИ запросов нет');
    r = await exec2('GET', '/api/requests?scope=feed&my_subjects=1');
    assert.deepEqual(r.data.items.map((x) => x.subject), ['Физика']);
    db.prepare("UPDATE requests SET status = 'closed' WHERE id = ? OR subject = 'Физика'").run(quietId);

    // Лента исполнителя
    r = await exec('GET', '/api/requests?scope=feed&university=' + encodeURIComponent('НИУ ВШЭ'));
    assert.equal(r.data.items.length, 1);
    r = await customer('GET', '/api/requests?scope=feed');
    assert.equal(r.data.items.length, 0, 'своего запроса в ленте нет');
    assert.equal(r.data.pinned, undefined, 'и наверху он не закреплён');
    assert.deepEqual((await customer('GET', '/api/requests?scope=mine')).data.items.map((x) => x.id).includes(reqId), true, 'он в «Моих запросах»');
    r = await exec('GET', '/api/requests?scope=feed&q=' + encodeURIComponent('билеты'));
    assert.equal(r.data.items.length, 1, 'поиск по запросам находит по названию');
    r = await exec('GET', '/api/requests?scope=feed&q=' + encodeURIComponent('химия'));
    assert.equal(r.data.items.length, 0, 'поиск по запросам без совпадений');

    // Отзыв без связи запрещён
    assert.equal((await customer('POST', '/api/reviews', { target_id: 20, role: 'executor', rating: 5 })).status, 403);

    // Отклик
    sent.length = 0;
    r = await exec('POST', `/api/requests/${reqId}/responses`, { message: 'Сдавал у Иванова на 10', price: 1200 });
    assert.equal(r.status, 200);
    const gotResp = sent.find((s) => s.body?.chat_id === 10)?.body;
    assert.ok(gotResp, 'заказчик получил уведомление');
    assert.match(gotResp.text, /Новый отклик<\/b>\nна запрос «Разобрать билеты по матану»/);
    // Как карточка отклика в приложении: шапка исполнителя (лига, рейтинг, вуз), его слова цитатой, цена
    assert.match(gotResp.text, /\n\n<b>Петя<\/b>\n✏️ Студент · нет отзывов\n🏛 НИУ ВШЭ\n<blockquote>Сдавал у Иванова на 10<\/blockquote>\nЦена: <b>1[\s\u00a0]200 ₽<\/b>$/);
    // «Написать» открывает приложение и сразу чат с исполнителем (нажатие засчитывается), «Открыть» — все отклики
    assert.deepEqual(gotResp.reply_markup.inline_keyboard[0].map((b) => [b.text, b.web_app.url, b.style]), [
      ['✉️ Написать', `https://app.example/#request/${reqId}/write/20`, 'primary'],
      ['Открыть', `https://app.example/#request/${reqId}`, undefined],
    ]);
    assert.equal((await exec('POST', `/api/requests/${reqId}/responses`, { message: 'ещё' })).status, 400, 'повторный отклик');
    assert.equal((await customer('POST', `/api/requests/${reqId}/responses`, { message: 'я' })).status, 400, 'на свой нельзя');

    // Заказчик видит отклики
    r = await customer('GET', `/api/requests/${reqId}`);
    assert.equal(r.data.is_owner, true);
    assert.equal(r.data.responses.length, 1);
    r = await exec('GET', `/api/requests/${reqId}`);
    assert.equal(r.data.is_owner, false);
    assert.ok(r.data.my_response);
    assert.equal(r.data.responses, undefined, 'исполнитель не видит чужие отклики');

    // Контакт: у Пети нет юзернейма → упоминание в чат с ботом
    sent.length = 0;
    r = await customer('POST', '/api/contact', { user_id: 20, request_id: reqId });
    assert.equal(r.data.sent_to_bot, true);
    const toCustomer = sent.find((m) => m.method === 'sendMessage' && m.body.chat_id === 10);
    assert.match(toCustomer.body.text, /tg:\/\/user\?id=20/);
    assert.deepEqual(toCustomer.body.reply_markup.inline_keyboard[0], [{ text: '✉️ Написать', url: 'tg://user?id=20', style: 'primary' }]);
    const toExec = sent.find((m) => m.method === 'sendMessage' && m.body.chat_id === 20);
    assert.match(toExec.body.text, /href="tg:\/\/user\?id=10"/, 'сначала ссылка по id');
    assert.deepEqual(toExec.body.reply_markup.inline_keyboard[0], [{ text: '✉️ Написать', url: 'tg://user?id=10', style: 'primary' }]);
    assert.match(toExec.body.text, /хочет связаться с тобой<\/b>\nпо запросу «Разобрать билеты по матану»/);
    assert.equal(appUrl(toExec.body, 1), 'https://app.example/#user/10/customer', 'вторым рядом профиль того, кто написал, в роли заказчика');
    r = await exec('POST', '/api/contact', { user_id: 10 });
    assert.equal(r.data.link, 'https://t.me/masha');

    // Переписка ещё не сделка: оценить друг друга можно только после закрытия запроса с выбранным исполнителем
    assert.equal((await customer('POST', '/api/reviews', { target_id: 20, role: 'executor', rating: 5 })).status, 403);
    assert.equal((await exec('POST', '/api/reviews', { target_id: 10, role: 'customer', rating: 5 })).status, 403);
    assert.deepEqual((await customer('GET', '/api/users/20')).data.can_review, { executor: false, customer: false });

    // Закрытие с выбором исполнителя: исполнителя сразу зовут оценить заказчика
    sent.length = 0;
    assert.equal((await customer('POST', `/api/requests/${reqId}/close`, { executor_id: 20 })).status, 200);
    const chosen = sent.find((s) => s.body?.chat_id === 20)?.body;
    assert.match(chosen.text, /Тебя выбрали исполнителем/);
    assert.equal(appUrl(chosen), 'https://app.example/#user/10/review/customer');
    r = await exec('GET', '/api/requests?scope=feed');
    assert.equal(r.data.items.length, 0, 'закрытый не в ленте');
    assert.deepEqual((await customer('GET', '/api/users/20')).data.can_review, { executor: true, customer: false }, 'заказчик оценивает исполнителя');
    assert.deepEqual((await exec('GET', '/api/users/10')).data.can_review, { executor: false, customer: true }, 'исполнитель оценивает заказчика');
    assert.equal((await exec('GET', '/api/me')).data.stats.done, 1, 'у исполнителя один запрос, закрытый с ним');

    // Отзывы в обе стороны, рейтинги раздельные
    sent.length = 0;
    assert.equal((await customer('POST', '/api/reviews', { target_id: 20, role: 'executor', rating: 5, text: 'Супер' })).status, 200);
    let rv = sent.find((m) => m.method === 'sendMessage' && m.body.chat_id === 20).body;
    assert.match(rv.text, /Новый отзыв о тебе как об исполнителе<\/b>\n\n★★★★★ · Маша\n<blockquote>Супер<\/blockquote>/);
    assert.equal(appUrl(rv), 'https://app.example/#user/20/executor/reviews', 'кнопка открывает отзывы об исполнителе');
    assert.equal(appUrl(rv, 1), 'https://app.example/#user/10/review/customer', 'на добрый отзыв предлагаем ответить своей оценкой');
    sent.length = 0;
    assert.equal((await customer('POST', '/api/reviews', { target_id: 20, role: 'executor', rating: 4, text: 'Хорошо' })).status, 200, 'повтор обновляет');
    assert.ok(!sent.some((m) => m.method === 'sendMessage'), 'о правке отзыва не пишем');
    assert.equal((await exec('POST', '/api/reviews', { target_id: 10, role: 'customer', rating: 5 })).status, 200);
    rv = sent.find((m) => m.method === 'sendMessage' && m.body.chat_id === 10).body;
    assert.match(rv.text, /Новый отзыв о тебе как о заказчике/);
    assert.equal(appUrl(rv), 'https://app.example/#user/10/customer/reviews');
    assert.equal(rv.reply_markup.inline_keyboard.length, 1, 'Маша уже оценила Петю: ответную оценку не предлагаем');
    assert.equal((await exec('POST', '/api/reviews', { target_id: 10, role: 'executor', rating: 5 })).status, 400, 'у заказчика нет анкеты');
    r = await customer('GET', '/api/users/20');
    assert.deepEqual(r.data.ratings.executor, { count: 1, avg: 4 });
    assert.deepEqual(r.data.ratings.customer, { count: 0, avg: null });
    r = await exec('GET', '/api/users/10');
    assert.deepEqual(r.data.ratings.customer, { count: 1, avg: 5 });
    assert.equal(r.data.reviews.customer.length, 1, 'исполнитель видит отзывы о заказчике');
    const stranger = client(port, { id: 40, first_name: 'Гость' });
    r = await stranger('GET', '/api/users/10');
    assert.equal(r.data.reviews.customer, null, 'не-исполнитель не видит отзывы о заказчике');

    // Оплата: инвойс в звёздах
    r = await exec('POST', '/api/invoice', { product: 'bump', stars: 50 });
    assert.equal(r.status, 200);
    const inv = sent.find((s) => s.method === 'createInvoiceLink');
    assert.equal(inv.body.currency, 'XTR');
    assert.equal(inv.body.prices[0].amount, 50);
    assert.equal((await stranger('POST', '/api/invoice', { product: 'bump' })).status, 400, 'без анкеты нельзя');

    // pre_checkout + successful_payment через бота
    sent.length = 0;
    await botHandler.handleUpdate({ update_id: 1, pre_checkout_query: { id: 'pq1', from: { id: 20 }, currency: 'XTR', total_amount: 50, invoice_payload: inv.body.payload } });
    assert.deepEqual(sent.find((s) => s.method === 'answerPreCheckoutQuery').body, { pre_checkout_query_id: 'pq1', ok: true });
    await botHandler.handleUpdate({ update_id: 2, pre_checkout_query: { id: 'pq2', from: { id: 30 }, currency: 'XTR', total_amount: 50, invoice_payload: inv.body.payload } });
    assert.equal(sent.find((s) => s.body.pre_checkout_query_id === 'pq2').body.ok, false, 'чужой payload отклонён');
    const paidMsg = { update_id: 3, message: { message_id: 1, chat: { id: 20, type: 'private' }, from: { id: 20, first_name: 'Петя' }, successful_payment: { currency: 'XTR', total_amount: 50, invoice_payload: inv.body.payload, telegram_payment_charge_id: 'ch_1' } } };
    await botHandler.handleUpdate(paidMsg);
    const paidNote = sent.filter((s) => s.method === 'sendMessage' && s.body.chat_id === 20);
    assert.match(paidNote[0].body.text, /Оплачено: анкета в топе<\/b>\n\nСтавка: 50 ⭐\nВ топе до .+ по Москве/);
    assert.equal(appUrl(paidNote[0].body), 'https://app.example/#profile');
    await botHandler.handleUpdate({ ...paidMsg, update_id: 4 }); // дубль не применяется дважды
    assert.equal(sent.filter((s) => s.method === 'sendMessage' && s.body.chat_id === 20).length, 1, 'на дубль второго сообщения нет');
    r = await exec('GET', '/api/me');
    assert.equal(r.data.executor.is_bumped, true);
    const bumpedFor = r.data.executor.bumped_until - Math.floor(Date.now() / 1000);
    assert.ok(bumpedFor > 23 * 3600 && bumpedFor <= 24 * 3600, 'поднято на 24 часа, дубль не удвоил');
    r = await exec('GET', '/api/payments');
    assert.equal(r.data.items.length, 1);

    // Поднятый исполнитель первый в каталоге
    r = await stranger('GET', '/api/executors');
    assert.equal(r.data.items[0].user.id, 20);

    // Возврат админом
    sent.length = 0;
    await botHandler.handleUpdate({ update_id: 5, message: { message_id: 2, chat: { id: 999, type: 'private' }, from: { id: 999, first_name: 'Admin' }, text: '/refund ch_1' } });
    assert.ok(sent.some((s) => s.method === 'refundStarPayment' && s.body.telegram_payment_charge_id === 'ch_1'));
    assert.equal(db.prepare('SELECT status FROM payments').get().status, 'refunded');
    assert.match(sent.find((s) => s.body?.chat_id === 20).body.text, /Вернули 50 ⭐/, 'человеку написали о возврате');

    // Жалоба уходит админу, бан работает
    sent.length = 0;
    assert.equal((await customer('POST', '/api/complaints', { target_id: 30, text: 'спам' })).status, 200);
    assert.ok(sent.some((s) => s.body?.chat_id === 999));
    await botHandler.handleUpdate({ update_id: 6, message: { message_id: 3, chat: { id: 999, type: 'private' }, from: { id: 999, first_name: 'Admin' }, text: '/ban 30' } });
    assert.equal((await exec2('GET', '/api/me')).status, 403);

    // Напоминание об отзыве через 3 дня после сделки. Пара Маша и Петя: запрос закрыт, оба уже оценили друг друга
    const day = { hour: 12 }; // днём по Москве: ночью бот молчит
    db.prepare('UPDATE contacts SET created_at = created_at - 73*3600').run();
    db.prepare('UPDATE requests SET closed_at = closed_at - 73*3600').run();
    sent.length = 0;
    assert.equal(app.tick(day), 0, 'Маша уже оценила Петю как исполнителя, Петя Машу как заказчика: спрашивать некого');
    const msgTo = (id) => sent.find((s) => s.method === 'sendMessage' && s.body.chat_id === id)?.body;
    const H73 = Math.floor(Date.now() / 1000) - 73 * 3600;
    // Переписка по открытому запросу больше не повод писать: о сделке бот спросит, когда выйдет срок
    db.prepare("INSERT INTO users (id, first_name, created_at, last_seen_at) VALUES (50, 'Н', 0, 0), (51, 'О', 0, 0)").run();
    const open50 = Number(db.prepare("INSERT INTO requests (customer_id, category, title, deadline_date, created_at) VALUES (50, 'work', 'Контрольная', ?, ?)").run(inDays(5), H73).lastInsertRowid);
    db.prepare('INSERT INTO contacts (from_user, to_user, request_id, created_at) VALUES (50, 20, ?, ?), (51, 50, ?, ?)').run(open50, H73, open50, H73);
    // Переписка из каталога без запроса сделкой не станет: о ней бот тоже молчит
    db.prepare("INSERT INTO users (id, first_name, created_at, last_seen_at) VALUES (52, 'П', 0, 0)").run();
    db.prepare('INSERT INTO contacts (from_user, to_user, created_at) VALUES (52, 20, ?)').run(H73);
    assert.equal(app.tick(day), 0);
    // Сделка закрыта 3 дня назад, оценок нет: зовём обоих
    sent.length = 0;
    const d50 = deal(db, 50, 20, 73 * 3600);
    db.prepare("UPDATE requests SET title = 'Контрольная' WHERE id = ?").run(d50);
    assert.equal(app.tick({ hour: 22 }), 0, 'в 22:00 по Москве не пишем');
    assert.equal(app.tick(day), 2, 'напоминание получают оба');
    assert.match(msgTo(50).text, /Пара слов об исполнителе\?<\/b>\n\nВы договорились по запросу «Контрольная»\. Исполнитель: <a href="tg:\/\/user\?id=20">Петя<\/a>\./);
    assert.equal(appUrl(msgTo(50)), 'https://app.example/#user/20/review/executor', 'кнопка сразу открывает отзыв об исполнителе');
    assert.match(msgTo(20).text, /Как прошло с заказчиком\?<\/b>\n\nЗапрос «Контрольная», заказчик: /);
    assert.equal(appUrl(msgTo(20)), 'https://app.example/#user/50/review/customer', 'исполнителю кнопка на отзыв о заказчике');
    assert.equal(app.tick(day), 0, 'второй раз не спрашиваем');
    // Свежая сделка ждёт 3 дня; кто свою оценку уже поставил, того не беспокоим
    db.prepare("INSERT INTO users (id, first_name, created_at, last_seen_at) VALUES (60, 'К', 0, 0)").run();
    deal(db, 60, 20);
    assert.equal(app.tick(day), 0, 'ещё рано');
    db.prepare("UPDATE requests SET closed_at = closed_at - 73*3600 WHERE customer_id = 60").run();
    db.prepare("INSERT INTO reviews (author_id, target_id, role, rating, text, created_at, updated_at) VALUES (60, 20, 'executor', 5, '', 0, 0)").run();
    sent.length = 0;
    assert.equal(app.tick(day), 0, 'Пете сегодня уже напоминали: не чаще раза в сутки');
    db.prepare('UPDATE users SET nudged_at = nudged_at - 21*3600').run();
    assert.equal(app.tick(day), 1);
    assert.equal(sent[0].body.chat_id, 20, 'спрашиваем только Петю');
  } finally {
    server.close();
  }
});

test('продвижение запроса — аукцион: ставка от 50, кто больше, тот выше', async () => {
  const { db, sent, botHandler, server, port } = await setup();
  try {
    const masha = client(port, { id: 10, first_name: 'Маша' });
    const vasya = client(port, { id: 11, first_name: 'Вася' });
    const exec = client(port, { id: 20, first_name: 'Петя' });
    const mk = (c, title) => c('POST', '/api/requests', { category: 'work', title, subject: 'Физика' });
    const mReq = (await mk(masha, 'Запрос Маши')).data.id;
    const vReq = (await mk(vasya, 'Запрос Васи')).data.id;
    await mk(vasya, 'Самый свежий');

    // Публикация бесплатная, без ставок в ленте сначала свежий
    let r = await exec('GET', '/api/requests?scope=feed');
    assert.equal(r.data.items[0].title, 'Самый свежий');

    let n = 0;
    const pay = async (who, uid, reqId, stars) => {
      sent.length = 0;
      const res = await who('POST', '/api/invoice', { product: 'request_bump', request_id: reqId, stars });
      assert.equal(res.status, 200, JSON.stringify(res.data));
      const inv = sent.find((s) => s.method === 'createInvoiceLink');
      assert.equal(inv.body.currency, 'XTR');
      assert.equal(inv.body.prices[0].amount, stars);
      n++;
      await botHandler.handleUpdate({ update_id: n * 10, pre_checkout_query: { id: 'pq' + n, from: { id: uid }, currency: 'XTR', total_amount: stars, invoice_payload: inv.body.payload } });
      assert.equal(sent.find((s) => s.method === 'answerPreCheckoutQuery').body.ok, true);
      await botHandler.handleUpdate({ update_id: n * 10 + 1, message: { message_id: n, chat: { id: uid, type: 'private' }, from: { id: uid, first_name: 'X' }, successful_payment: { currency: 'XTR', total_amount: stars, invoice_payload: inv.body.payload, telegram_payment_charge_id: 'ch_' + n } } });
      return inv;
    };

    // Границы ставки
    assert.equal((await masha('POST', '/api/invoice', { product: 'request_bump', request_id: mReq, stars: 49 })).status, 400, 'меньше 50 нельзя');
    assert.equal((await masha('POST', '/api/invoice', { product: 'request_bump', request_id: mReq, stars: 10001 })).status, 400, 'больше потолка нельзя');
    assert.equal((await masha('POST', '/api/invoice', { product: 'request_bump', request_id: mReq, stars: 75.5 })).status, 400, 'только целые');
    assert.equal((await vasya('POST', '/api/invoice', { product: 'request_bump', request_id: mReq, stars: 100 })).status, 400, 'чужой запрос нельзя');

    // Подменённая сумма в pre_checkout отклоняется
    sent.length = 0;
    await masha('POST', '/api/invoice', { product: 'request_bump', request_id: mReq, stars: 60 });
    const fake = sent.find((s) => s.method === 'createInvoiceLink');
    await botHandler.handleUpdate({ update_id: 1, pre_checkout_query: { id: 'pqx', from: { id: 10 }, currency: 'XTR', total_amount: 1, invoice_payload: fake.body.payload } });
    assert.equal(sent.find((s) => s.method === 'answerPreCheckoutQuery').body.ok, false);

    // Маша 60, Вася 100: Вася первый, Маша вторая
    await pay(masha, 10, mReq, 60);
    await pay(vasya, 11, vReq, 100);
    r = await exec('GET', '/api/requests?scope=feed');
    assert.deepEqual(r.data.items.slice(0, 3).map((x) => x.id), [vReq, mReq, r.data.items[2].id]);
    assert.equal(r.data.items[2].title, 'Самый свежий');

    // Окно ставки подсказывает, сколько доплатить до первого места
    r = await masha('GET', `/api/promo?product=request_bump&request_id=${mReq}`);
    assert.equal(r.data.min, 50);
    assert.equal(r.data.top, 100);
    assert.equal(r.data.mine.stars, 60);
    assert.equal(r.data.to_first, 50, 'нужно 101, у Маши 60, но не меньше минимума');
    assert.deepEqual(r.data.presets, [50, 100, 250, 500, 1000]);

    // Маша доплачивает 50: ставка 110, она первая
    await pay(masha, 10, mReq, 50);
    r = await exec('GET', '/api/requests?scope=feed');
    assert.equal(r.data.items[0].id, mReq);
    assert.equal(r.data.items[0].bump_stars, 110);
    r = await masha('GET', `/api/requests/${mReq}`);
    assert.deepEqual(r.data.request.bump_rank, { place: 1, total: 2 });
    r = await vasya('GET', `/api/requests/${vReq}`);
    assert.deepEqual(r.data.request.bump_rank, { place: 2, total: 2 });

    // Ставка сгорает через сутки: после этого запрос снова обычный
    db.prepare('UPDATE requests SET bumped_until = 1 WHERE id = ?').run(mReq);
    r = await exec('GET', '/api/requests?scope=feed');
    assert.equal(r.data.items[0].id, vReq);
    db.prepare('UPDATE requests SET bumped_until = ? WHERE id = ?').run(Math.floor(Date.now() / 1000) + 3600, mReq);

    r = await masha('GET', '/api/payments');
    assert.equal(r.data.items[0].product, 'request_bump');

    // Закрытый запрос поднять нельзя
    await masha('POST', `/api/requests/${mReq}/close`, {});
    assert.equal((await masha('POST', '/api/invoice', { product: 'request_bump', request_id: mReq, stars: 50 })).status, 400);
    // Размещения анкеты больше нет как платной услуги
    assert.equal((await exec('POST', '/api/invoice', { product: 'placement', stars: 50 })).status, 400);
  } finally {
    server.close();
  }
});

test('старые поднятия без ставки получают оплаченную сумму, но не меньше минимума', () => {
  const db = openDb(':memory:');
  const t = Math.floor(Date.now() / 1000);
  for (const id of [1, 2]) db.prepare("INSERT INTO users (id, first_name, created_at, last_seen_at) VALUES (?, 'A', 0, 0)").run(id);
  const ins = db.prepare("INSERT INTO executor_profiles (user_id, university, created_at, updated_at, bumped_until, bump_stars) VALUES (?, 'ВШЭ', 0, 0, ?, 0)");
  ins.run(1, t + 3600);
  ins.run(2, t + 3600);
  db.prepare("INSERT INTO payments (user_id, product, stars, charge_id, created_at) VALUES (1, 'bump', 25, 'a', ?)").run(t - 100);
  db.prepare("INSERT INTO payments (user_id, product, stars, charge_id, created_at) VALUES (2, 'bump', 25, 'b', ?), (2, 'bump', 50, 'c', ?)").run(t - 200, t - 100);
  db.prepare("INSERT INTO requests (customer_id, category, title, created_at, bumped_until, bump_stars) VALUES (1, 'work', 'x', 0, ?, 0)").run(t + 3600);
  createApp({ db, bot: { call() {}, safe() {} }, config, log: { warn() {}, error() {} } });
  const st = (id) => db.prepare('SELECT bump_stars s FROM executor_profiles WHERE user_id = ?').get(id).s;
  assert.equal(st(1), 50, '25 ⭐ поднимаем до минимума');
  assert.equal(st(2), 75, 'оплачено 75 ⭐');
  assert.equal(db.prepare('SELECT bump_stars s FROM requests').get().s, 50);
});

test('статика отдаётся, выход за пределы public запрещён', async () => {
  const { server, port } = await setup();
  try {
    let res = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /Comn Course/);
    assert.match(html, /src="app\.js\?v=[0-9a-f]{10}"/, 'app.js с хешем против кэша Telegram');
    assert.match(html, /href="style\.css\?v=[0-9a-f]{10}"/);
    res = await fetch(`http://127.0.0.1:${port}/..%2fsrc%2fconfig.js`);
    assert.equal(res.status, 404);
    // Обложку приветствия Telegram забирает по ссылке с хешем
    res = await fetch(`http://127.0.0.1:${port}/bot/welcome.png?v=0123456789`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/png');
  } finally {
    server.close();
  }
});

test('редактирование запроса и отклика; избранного больше нет', async () => {
  const { sent, server, port } = await setup();
  try {
    const customer = client(port, { id: 10, first_name: 'Маша', username: 'masha' });
    const exec = client(port, { id: 20, first_name: 'Петя', username: 'petya' });
    const other = client(port, { id: 30, first_name: 'Оля' });
    await exec('PUT', '/api/executor', { university: 'НИУ ВШЭ', subjects: ['Физика'] });
    await other('PUT', '/api/executor', { university: 'МФТИ', subjects: ['Физика'] });
    let r = await customer('POST', '/api/requests', { category: 'exam', title: 'Билеты', subject: 'Физика', budget: 1000 });
    const id = r.data.id;

    // Редактирует только владелец, валидация та же
    r = await customer('PUT', `/api/requests/${id}`, { category: 'work', title: 'Билеты и лабы', subject: 'Физика', description: 'до пятницы', budget: 2000 });
    assert.equal(r.status, 200);
    r = await exec('GET', `/api/requests/${id}`);
    assert.equal(r.data.request.title, 'Билеты и лабы');
    assert.equal(r.data.request.budget, 2000);
    assert.equal(r.data.request.category, 'work');
    assert.ok(r.data.request.updated_at);
    assert.equal((await exec('PUT', `/api/requests/${id}`, { category: 'work', title: 'взлом', subject: 'Физика' })).status, 404, 'чужой запрос');
    assert.equal((await customer('PUT', `/api/requests/${id}`, { category: 'work', title: '', subject: 'Физика' })).status, 400);

    // Отклик: изменить можно только свой и пока запрос открыт
    assert.equal((await exec('PUT', `/api/requests/${id}/responses`, { message: 'x' })).status, 404, 'отклика ещё нет');
    await exec('POST', `/api/requests/${id}/responses`, { message: 'Помогу', price: 1500 });
    sent.length = 0;
    r = await exec('PUT', `/api/requests/${id}/responses`, { message: 'Помогу, сдавал на 10', price: 1800 });
    assert.equal(r.status, 200);
    assert.ok(sent.some((s) => s.body?.chat_id === 10), 'заказчик узнал об изменении');
    r = await customer('GET', `/api/requests/${id}`);
    assert.equal(r.data.responses[0].message, 'Помогу, сдавал на 10');
    assert.equal(r.data.responses[0].price, 1800);
    assert.ok(r.data.responses[0].updated_at);
    assert.equal((await exec('PUT', `/api/requests/${id}/responses`, { message: '' })).status, 400);

    // Избранное убрали из приложения: ручек больше нет, и в ответах нет признака «в избранном»
    assert.equal((await customer('GET', '/api/favorites')).status, 404);
    assert.equal((await customer('POST', '/api/favorites/executor/20')).status, 404);
    assert.equal((await exec('DELETE', `/api/favorites/request/${id}`)).status, 404);
    r = await customer('GET', '/api/executors');
    assert.deepEqual(r.data.items.map((x) => x.user.id).sort(), [20, 30]);
    assert.ok(r.data.items.every((x) => !('is_favorite' in x)));
    r = await exec('GET', '/api/requests?scope=feed');
    assert.deepEqual(r.data.items.map((x) => x.id), [id]);
    assert.ok(!('is_favorite' in r.data.items[0]));
    assert.ok(!('is_favorite' in (await customer('GET', '/api/requests?scope=mine')).data.items[0]));
    assert.ok(!('is_favorite' in (await exec('GET', `/api/requests/${id}`)).data));
    assert.ok(!('is_favorite' in (await customer('GET', '/api/users/20')).data));

    // Закрытый запрос: отклик по нему уже не изменить
    await customer('POST', `/api/requests/${id}/close`, {});
    assert.equal((await exec('PUT', `/api/requests/${id}/responses`, { message: 'ещё' })).status, 400);
  } finally {
    server.close();
  }
});

test('сезоны: границы по сессиям', async () => {
  const { seasonAt, prevSeason } = await import('../src/leagues.js');
  const msk = (iso) => Date.parse(iso + '+03:00') / 1000;
  assert.equal(seasonAt(msk('2026-12-16T12:00:00')).id, '2026-winter');
  assert.equal(seasonAt(msk('2027-01-31T23:59:00')).id, '2026-winter');
  assert.equal(seasonAt(msk('2027-02-01T00:00:00')).id, '2027-summer');
  assert.equal(seasonAt(msk('2027-08-01T00:00:00')).id, '2027-winter');
  assert.equal(prevSeason(seasonAt(msk('2026-12-16T12:00:00'))).id, '2026-summer');
  assert.equal(seasonAt(msk('2026-12-16T12:00:00')).end, msk('2027-02-01T00:00:00'));
});

test('лиги: обращения и отзывы к человеку как к заказчику не влияют на его рейтинг исполнителя', async () => {
  const { db, server, port } = await setup();
  try {
    // Петя и исполнитель, и заказчик: у него анкета и свой запрос
    const petya = client(port, { id: 20, first_name: 'Петя', username: 'petya' });
    await petya('PUT', '/api/executor', { university: 'НИУ ВШЭ', subjects: ['Физика'] });
    const req = await petya('POST', '/api/requests', { category: 'work', title: 'Лаба по физике', subject: 'Физика' });
    const reqId = req.data.id ?? req.data.request?.id;
    assert.ok(reqId);

    // Вася как исполнитель пишет Пете по его запросу и ставит ему 5★ как заказчику
    const vasya = client(port, { id: 30, first_name: 'Вася', username: 'vasya' });
    await vasya('PUT', '/api/executor', { university: 'НИУ ВШЭ', subjects: ['Физика'] });
    await vasya('POST', '/api/contact', { user_id: 20, request_id: reqId });
    deal(db, 20, 30);
    await vasya('POST', '/api/reviews', { target_id: 20, role: 'customer', rating: 5 });
    // ...и плохой отзыв о заказчике тоже не отнимает очков исполнителя
    const kolya = client(port, { id: 31, first_name: 'Коля' });
    await kolya('POST', '/api/contact', { user_id: 20, request_id: reqId });
    deal(db, 20, 31);
    await kolya('POST', '/api/reviews', { target_id: 20, role: 'customer', rating: 1 });

    let r = await petya('GET', '/api/me');
    assert.equal(r.data.league.points, 0, 'очки лиги только за то, что связано с исполнителем');
    assert.equal(r.data.stats.done, 0, 'сделки, где Петя заказчик, в плитку исполнителя не идут');
    assert.equal(r.data.ratings.executor.count, 0);
    assert.equal(r.data.ratings.customer.count, 2);
    r = await vasya('GET', '/api/executors');
    const card = r.data.items.find((x) => x.id === 20 || x.user?.id === 20 || x.user_id === 20);
    if (card) assert.equal(card.rating.count, 0);

    // Тот же Вася заказал у Пети работу (сделка, где Петя исполнитель) и оценил её: это уже в зачёт
    db.prepare('UPDATE contacts SET created_at = created_at - 7200').run();
    await vasya('POST', '/api/contact', { user_id: 20 });
    deal(db, 30, 20);
    await vasya('POST', '/api/reviews', { target_id: 20, role: 'executor', rating: 5 });
    r = await petya('GET', '/api/me');
    assert.equal(r.data.league.points, 5, 'очки только за отзыв, нажатие «Написать» не в счёт');
    assert.equal(r.data.stats.done, 1, 'сделка, где Петя исполнитель');
    assert.equal(r.data.ratings.executor.count, 1);
  } finally {
    server.close();
  }
});

test('лиги: очки только за отзывы на 5★, откат на одну лигу, Ректор = топ-10 вуза', async () => {
  const { db, sent, server, port } = await setup();
  try {
    const exec = client(port, { id: 20, first_name: 'Петя', username: 'petya' });
    await exec('PUT', '/api/executor', { university: 'НИУ ВШЭ', subjects: ['Физика'] });
    let r = await exec('GET', '/api/me');
    assert.equal(r.data.league.key, 'applicant');
    assert.equal(r.data.league.points, 0);
    assert.equal(r.data.league.next.need_points, 15);
    assert.deepEqual(r.data.leagues.points, { review5: 5, reviewLow: -5 });

    // Нажатия «Написать» очков не дают, сколько бы их ни было
    const c1 = client(port, { id: 11, first_name: 'А' });
    for (let i = 0; i < 3; i++) await c1('POST', '/api/contact', { user_id: 20 });
    db.prepare('UPDATE contacts SET created_at = created_at - 7200').run();
    await c1('POST', '/api/contact', { user_id: 20 });
    await client(port, { id: 12, first_name: 'Б' })('POST', '/api/contact', { user_id: 20 });
    r = await exec('GET', '/api/me');
    assert.equal(r.data.league.points, 0);

    // Отзыв от одного человека один, повторный перезаписывает (+5). Оценить можно только после сделки
    assert.equal((await c1('POST', '/api/reviews', { target_id: 20, role: 'executor', rating: 5 })).status, 403, 'переписка ещё не сделка');
    deal(db, 11, 20);
    await c1('POST', '/api/reviews', { target_id: 20, role: 'executor', rating: 5 });
    await c1('POST', '/api/reviews', { target_id: 20, role: 'executor', rating: 5, text: 'ещё раз' });
    r = await exec('GET', '/api/me');
    assert.equal(r.data.league.points, 5);
    // Отзыв на 4★ очков не меняет
    const c4 = client(port, { id: 15, first_name: 'Д' });
    await c4('POST', '/api/contact', { user_id: 20 });
    deal(db, 15, 20);
    await c4('POST', '/api/reviews', { target_id: 20, role: 'executor', rating: 4 });
    r = await exec('GET', '/api/me');
    assert.equal(r.data.league.points, 5);

    sent.length = 0;
    for (const id of [13, 14]) {
      const c = client(port, { id, first_name: 'В' + id });
      await c('POST', '/api/contact', { user_id: 20 });
      deal(db, id, 20);
      await c('POST', '/api/reviews', { target_id: 20, role: 'executor', rating: 5 });
    }
    r = await exec('GET', '/api/me');
    assert.equal(r.data.league.points, 15);
    assert.equal(r.data.league.key, 'student');
    assert.ok(sent.some((s) => s.body?.chat_id === 20 && /Новая лига/.test(s.body.text)), 'поздравили с новой лигой');

    // Лига видна в каталоге и в профиле; у заказчиков лиг нет
    r = await c1('GET', '/api/executors');
    assert.equal(r.data.items[0].league.key, 'student');
    r = await c1('GET', '/api/users/20');
    assert.equal(r.data.league.key, 'student');
    r = await c1('GET', '/api/me');
    assert.equal(r.data.league, null);

    // Плохой отзыв отнимает очки, заблокированные не считаются
    deal(db, 12, 20);
    await client(port, { id: 12, first_name: 'Б' })('POST', '/api/reviews', { target_id: 20, role: 'executor', rating: 1 });
    db.prepare('UPDATE users SET is_banned = 1 WHERE id = 13').run();
    r = await exec('GET', '/api/me');
    assert.equal(r.data.league.points, 5, '15 − 5 (плохой отзыв) − 5 (заблокированный)');

    // Новый сезон: всё сдвигаем на полгода назад. Прошлый сезон закончился Магистром → сейчас Бакалавр
    const half = 200 * 86400;
    db.prepare('UPDATE users SET is_banned = 0').run();
    for (let id = 30; id < 36; id++) {
      const c = client(port, { id, first_name: 'Г' + id });
      await c('POST', '/api/contact', { user_id: 20 });
      deal(db, id, 20);
      await c('POST', '/api/reviews', { target_id: 20, role: 'executor', rating: 5 });
    }
    db.prepare('UPDATE contacts SET created_at = created_at - ?').run(half);
    db.prepare('UPDATE reviews SET created_at = created_at - ?').run(half);
    db.prepare('UPDATE executor_profiles SET created_at = created_at - ?').run(half);
    r = await exec('GET', '/api/me');
    assert.equal(r.data.league.points, 0);
    assert.equal(r.data.league.key, 'student', 'был Магистр (40 очков), в новом сезоне на одну ниже');
    assert.equal(r.data.league.carried, true);

    // Ректор: топ-10 вуза среди набравших очки Профессора
    const ins = db.prepare(`INSERT INTO reviews (author_id, target_id, role, rating, text, created_at, updated_at) VALUES (?, 20, ?, 5, '', ?, ?)`);
    const t = Math.floor(Date.now() / 1000);
    for (let i = 100; i < 130; i++) {
      db.prepare('INSERT INTO users (id, first_name, created_at, last_seen_at) VALUES (?, ?, ?, ?)').run(i, 'Ф' + i, t, t);
      ins.run(i, 'executor', t, t);
    }
    r = await exec('GET', '/api/me');
    assert.equal(r.data.league.points, 150);
    assert.equal(r.data.league.key, 'rector');
    assert.equal(r.data.league.place, 1);
  } finally {
    server.close();
  }
});

test('лента запросов: запросы заказчиков с хорошими отзывами выше, ставки аукциона выше всех', async () => {
  const { db, server, port } = await setup();
  try {
    const exec = client(port, { id: 20, first_name: 'Петя', username: 'petya' });
    await exec('PUT', '/api/executor', { university: 'НИУ ВШЭ', subjects: ['Физика'] });
    const good = client(port, { id: 1, first_name: 'Хороший' });
    const fresh = client(port, { id: 2, first_name: 'Новый' });
    const bad = client(port, { id: 3, first_name: 'Плохой' });
    const mk = async (c, title) => (await c('POST', '/api/requests', { category: 'exam', title, subject: 'Физика' })).data.id;
    const g = await mk(good, 'от хорошего');
    const b = await mk(bad, 'от плохого');
    const f = await mk(fresh, 'от нового');
    // Запрос хорошего заказчика создан на 10 часов раньше, плохого — на 1 час раньше
    db.prepare('UPDATE requests SET created_at = created_at - 36000 WHERE id = ?').run(g);
    db.prepare('UPDATE requests SET created_at = created_at - 3600 WHERE id = ?').run(b);
    let r = await exec('GET', '/api/requests?scope=feed');
    assert.deepEqual(r.data.items.map((x) => x.id), [f, b, g], 'без отзывов — по свежести');

    // Отзывы о заказчиках от разных исполнителей
    const t = Math.floor(Date.now() / 1000);
    for (let i = 100; i < 105; i++) {
      db.prepare('INSERT INTO users (id, first_name, created_at, last_seen_at) VALUES (?, ?, ?, ?)').run(i, 'И' + i, t, t);
      db.prepare(`INSERT INTO reviews (author_id, target_id, role, rating, text, created_at, updated_at) VALUES (?, 1, 'customer', 5, '', ?, ?)`).run(i, t, t);
      db.prepare(`INSERT INTO reviews (author_id, target_id, role, rating, text, created_at, updated_at) VALUES (?, 3, 'customer', 1, '', ?, ?)`).run(i, t, t);
    }
    r = await exec('GET', '/api/requests?scope=feed');
    assert.deepEqual(r.data.items.map((x) => x.id), [g, f, b], 'хороший заказчик выше, плохой ниже');

    // Ставка аукциона всё равно выше органики
    db.prepare('UPDATE requests SET bumped_until = ?, bump_stars = 50 WHERE id = ?').run(t + 3600, b);
    r = await exec('GET', '/api/requests?scope=feed');
    assert.equal(r.data.items[0].id, b);
  } finally {
    server.close();
  }
});

test('контакт: id, если приватность позволяет, иначе юзернейм, иначе предупреждение', async () => {
  const chats = {
    30: { id: 30, has_private_forwards: true, username: 'anya' },
    31: { id: 31, has_private_forwards: true },
    32: { id: 32, has_private_forwards: true },
    33: { id: 33 },
  };
  const { sent, server, port } = await setup({ chats });
  const lastTo = (id) => sent.filter((m) => m.method === 'sendMessage' && m.body.chat_id === id).at(-1);
  const btn = (m) => m.body.reply_markup.inline_keyboard[0][0].url;
  try {
    const a = client(port, { id: 30, first_name: 'Аня', username: 'anya' });
    const b = client(port, { id: 31, first_name: 'Боря' });
    const c = client(port, { id: 32, first_name: 'Вера' });
    const d = client(port, { id: 33, first_name: 'Гоша' });
    for (const x of [a, b, c, d]) await x('GET', '/api/me');

    // Скрытый профиль без юзернейма: ссылки нет, Аню предупреждаем, Борю просим написать первым
    sent.length = 0;
    let r = await a('POST', '/api/contact', { user_id: 31 });
    assert.deepEqual(r.data, { unreachable: true });
    assert.match(lastTo(30).body.text, /Чат отсюда не открыть.*жди сообщение в личке/s);
    assert.doesNotMatch(lastTo(30).body.text, /tg:\/\//);
    assert.match(lastTo(31).body.text, /Начни разговор: нажми «Написать»/);
    assert.equal(btn(lastTo(31)), 'https://t.me/anya', 'у Ани профиль скрыт, но есть юзернейм');
    assert.equal((await a('GET', '/api/users/31')).data.user.can_open_chat, false);
    assert.equal((await b('GET', '/api/users/30')).data.user.can_open_chat, true);

    // Скрыт у обоих: ссылок нет никому
    sent.length = 0;
    r = await c('POST', '/api/contact', { user_id: 31 });
    assert.deepEqual(r.data, { unreachable: true });
    assert.match(lastTo(31).body.text, /у вас обоих скрыт профиль/);
    assert.ok(!sent.some((m) => /tg:\/\//.test(JSON.stringify(m.body))));

    // Открытый профиль без юзернейма: ссылка по id в бота
    sent.length = 0;
    r = await a('POST', '/api/contact', { user_id: 33 });
    assert.deepEqual(r.data, { sent_to_bot: true });
    assert.equal(btn(lastTo(30)), 'tg://user?id=33');
    r = await d('POST', '/api/contact', { user_id: 30 });
    assert.equal(r.data.link, 'https://t.me/anya');
    assert.equal(btn(lastTo(30)), 'tg://user?id=33');
  } finally {
    server.close();
  }
});

test('история «Написать»: кто нажал, по какому запросу, новые до первого просмотра, без заблокированных', async () => {
  const { db, server, port } = await setup();
  try {
    const author = client(port, { id: 40, first_name: 'Автор', username: 'author' });
    const kate = client(port, { id: 41, first_name: 'Катя', username: 'kate' });
    const lev = client(port, { id: 42, first_name: 'Лёва' });
    const spam = client(port, { id: 43, first_name: 'Спам' });
    for (const x of [author, kate, lev, spam]) await x('GET', '/api/me');
    await author('PUT', '/api/executor', { university: 'МГУ', subjects: ['Физика'], about: 'Помогу' });
    const req = (await author('POST', '/api/requests', { category: 'work', title: 'Курсовая по праву', subject: 'Право' })).data;
    const reqId = req.id ?? req.request?.id;

    assert.deepEqual((await author('GET', '/api/contacts')).data, { items: [], people: 0 });
    await kate('POST', '/api/contact', { user_id: 40 });
    await kate('POST', '/api/contact', { user_id: 40 }); // повтор в течение часа не пишется
    await lev('POST', '/api/contact', { user_id: 40, request_id: reqId });
    await spam('POST', '/api/contact', { user_id: 40 });
    db.prepare('UPDATE users SET is_banned = 1 WHERE id = 43').run();

    let stats = (await author('GET', '/api/me')).data.stats;
    // «Кто нажал „Написать“»: все обращения, и как к исполнителю, и по запросу
    assert.deepEqual([stats.inbox, stats.inbox_new], [2, 2], 'заблокированный не считается');
    const { items, people } = (await author('GET', '/api/contacts')).data;
    assert.equal(people, 2);
    assert.deepEqual(items.map((i) => [i.user.id, i.user.name, i.role, i.request?.title ?? null, i.request?.mine ?? null, i.is_new]), [
      [42, 'Лёва', 'customer', 'Курсовая по праву', true, true],
      [41, 'Катя', 'executor', null, null, true],
    ]);
    assert.equal(items[1].user.username, 'kate');
    assert.ok(items[0].created_at > 0);

    // Открыл раздел: новых больше нет, а всего столько же
    stats = (await author('GET', '/api/me')).data.stats;
    assert.deepEqual([stats.inbox, stats.inbox_new], [2, 0]);
    // Чужие видят только закрытые в приложении запросы, без новых и без того, кто написал
    assert.deepEqual((await kate('GET', '/api/users/40')).data.stats, { done: 0, closed: 0 });
    assert.ok((await author('GET', '/api/contacts')).data.items.every((i) => !i.is_new));
    // Чужую историю не видно: у Кати своя, пустая
    assert.equal((await kate('GET', '/api/contacts')).data.items.length, 0);

    // Миша нажал «Написать» в отклике автора на свой запрос: запрос чужой, к автору как к исполнителю
    const misha = client(port, { id: 44, first_name: 'Миша' });
    await misha('GET', '/api/me');
    const own = (await misha('POST', '/api/requests', { category: 'work', title: 'Эссе по истории', subject: 'История' })).data;
    await misha('POST', '/api/contact', { user_id: 40, request_id: own.id ?? own.request?.id });
    const top = (await author('GET', '/api/contacts')).data.items[0];
    assert.deepEqual([top.user.id, top.role, top.request.title, top.request.mine], [44, 'executor', 'Эссе по истории', false]);
  } finally {
    server.close();
  }
});

test('новые отклики: видны автору запроса до первого открытия, без заблокированных', async () => {
  const { db, server, port } = await setup();
  try {
    const cust = client(port, { id: 50, first_name: 'Заказчик' });
    const ex1 = client(port, { id: 51, first_name: 'Первый' });
    const ex2 = client(port, { id: 52, first_name: 'Второй' });
    const ex3 = client(port, { id: 53, first_name: 'Третий' });
    for (const x of [ex1, ex2, ex3]) await x('PUT', '/api/executor', { university: 'МГУ', subjects: ['Физика'] });
    const req = (await cust('POST', '/api/requests', { category: 'work', title: 'Задачи по физике', subject: 'Физика' })).data;
    const reqId = req.id ?? req.request?.id;
    const fresh = async () => [(await cust('GET', '/api/me')).data.stats.requests_new, (await cust('GET', '/api/requests?scope=mine')).data.items[0].responses_new];

    assert.deepEqual(await fresh(), [0, 0]);
    await ex1('POST', `/api/requests/${reqId}/responses`, { message: 'Помогу' });
    await ex2('POST', `/api/requests/${reqId}/responses`, { message: 'И я' });
    assert.deepEqual(await fresh(), [2, 2]);
    // Своего запроса в ленте нет, у чужого счётчика новых нет
    const feedItem = async (who) => (await who('GET', '/api/requests')).data.items.find((x) => x.id === reqId);
    assert.equal((await feedItem(cust)), undefined, 'своего запроса в ленте нет, новые видны в «Моих запросах»');
    assert.equal((await feedItem(ex1)).responses_new, undefined);
    // «Отклики» → «Мне откликнулись»: каждый отклик отдельно и к какому запросу, свежие сверху, чужим не видны
    const incoming = async () => (await cust('GET', '/api/responses/incoming')).data.items.map((x) => [x.executor.id, x.is_new, x.request.id]);
    assert.equal((await ex1('GET', '/api/responses/incoming')).data.items.length, 0);

    // Автор открыл запрос: оба отклика помечены новыми, дальше уже нет
    let r = await cust('GET', `/api/requests/${reqId}`);
    assert.deepEqual(r.data.responses.map((x) => x.is_new), [true, true]);
    assert.deepEqual(await fresh(), [0, 0]);
    r = await cust('GET', `/api/requests/${reqId}`);
    assert.deepEqual(r.data.responses.map((x) => x.is_new), [false, false]);
    assert.deepEqual(await incoming(), [[52, false, reqId], [51, false, reqId]], 'открыл запрос: во входящих тоже просмотрены');
    // Исполнитель, открыв чужой запрос, ничего не сбрасывает
    await ex3('POST', `/api/requests/${reqId}/responses`, { message: 'Тоже могу' });
    await ex1('GET', `/api/requests/${reqId}`);
    assert.deepEqual(await fresh(), [1, 1]);
    // Отклик заблокированного не считается
    db.prepare('UPDATE users SET is_banned = 1 WHERE id = 53').run();
    assert.deepEqual(await fresh(), [0, 0]);
    assert.deepEqual((await incoming()).map(([id]) => id), [52, 51], 'и во входящих его нет');
    // Открыл «Мне откликнулись»: новый помечен один раз, дальше просмотрен и там, и в запросе, счётчики обнулились
    db.prepare('UPDATE users SET is_banned = 0 WHERE id = 53').run();
    assert.deepEqual(await fresh(), [1, 1]);
    assert.deepEqual(await incoming(), [[53, true, reqId], [52, false, reqId], [51, false, reqId]]);
    assert.deepEqual(await fresh(), [0, 0], 'открыл входящие: новых больше нет');
    assert.deepEqual(await incoming(), [[53, false, reqId], [52, false, reqId], [51, false, reqId]]);
    r = await cust('GET', `/api/requests/${reqId}`);
    assert.deepEqual(r.data.responses.map((x) => x.is_new), [false, false, false], 'и в запросе уже не новые');
  } finally {
    server.close();
  }
});

test('мои отклики: к какому запросу и кому, видел ли заказчик, выбрал ли меня; профиль заказчика открывает первый запрос', async () => {
  const { server, port } = await setup();
  try {
    const cust = client(port, { id: 70, first_name: 'Ольга', last_name: 'Петрова' });
    const ex = client(port, { id: 71, first_name: 'Исполнитель' });
    await ex('PUT', '/api/executor', { university: 'МГУ', subjects: ['Физика'] });
    assert.equal((await cust('GET', '/api/me')).data.stats.requests, 0, 'до первого запроса вкладка заказчика закрыта');
    const a = (await cust('POST', '/api/requests', { category: 'work', title: 'Задачи по физике', subject: 'Физика' })).data.id;
    const b = (await cust('POST', '/api/requests', { category: 'work', title: 'Лабораторная по физике', subject: 'Физика' })).data.id;
    assert.equal((await cust('GET', '/api/me')).data.stats.requests, 2);

    await ex('POST', `/api/requests/${a}/responses`, { message: 'Решу', price: 1500 });
    await ex('POST', `/api/requests/${b}/responses`, { message: 'Сделаю' });
    const mine = async () => (await ex('GET', '/api/responses/mine')).data.items;
    let items = await mine();
    assert.deepEqual(items.map((x) => [x.request.id, x.is_seen, x.is_chosen]), [[b, false, false], [a, false, false]], 'свежие сверху, заказчик ещё не видел');
    assert.equal(items[1].request.title, 'Задачи по физике');
    assert.equal(items[1].price, 1500);
    assert.equal(items[0].customer.name, 'Ольга Петрова');
    assert.equal((await cust('GET', '/api/responses/mine')).data.items.length, 0, 'у заказчика своих откликов нет');

    // Заказчик открыл «Мне откликнулись»: у исполнителя две галочки
    await cust('GET', '/api/responses/incoming');
    assert.deepEqual((await mine()).map((x) => x.is_seen), [true, true]);

    // Заказчик закрыл первый запрос и выбрал исполнителя: «Тебя выбрали», закрытый уходит вниз
    assert.equal((await cust('POST', `/api/requests/${a}/close`, { executor_id: 71 })).status, 200);
    items = await mine();
    assert.deepEqual(items.map((x) => [x.request.id, x.request.status, x.is_chosen]), [[b, 'open', false], [a, 'closed', true]]);
    // Закрытый запрос тоже считается: профиль заказчика не закрывается обратно
    assert.equal((await cust('GET', '/api/me')).data.stats.requests, 2);
  } finally {
    server.close();
  }
});

test('отклик одной карточкой: у заказчика, у самого исполнителя и в сообщении бота', async () => {
  const { db, sent, server, port } = await setup();
  try {
    const cust = client(port, { id: 60, first_name: 'Заказчик' });
    const ex = client(port, { id: 61, first_name: 'Дарья', last_name: 'Смирнова', username: 'dasha' });
    // Два вуза в анкете: в шапке первый и «+1», как на карточке
    await ex('PUT', '/api/executor', { universities: ['НИУ ВШЭ', 'МФТИ'], subjects: ['Маркетинг'] });
    const id = (await cust('POST', '/api/requests', { category: 'work', title: 'Курсовая по маркетингу', subject: 'Маркетинг' })).data.id;
    // Три отзыва на 5★ в этом сезоне (лига Бакалавр) и анкета в топе: всё это есть в шапке
    const t = Math.floor(Date.now() / 1000);
    for (const a of [62, 63, 64]) {
      db.prepare('INSERT INTO users (id, first_name, created_at, last_seen_at) VALUES (?, ?, ?, ?)').run(a, 'О' + a, t, t);
      db.prepare("INSERT INTO reviews (author_id, target_id, role, rating, text, created_at, updated_at) VALUES (?, 61, 'executor', 5, '', ?, ?)").run(a, t, t);
    }
    db.prepare('UPDATE executor_profiles SET bumped_until = ?, bump_stars = 100 WHERE user_id = 61').run(t + 3600);

    // Сообщение бота: заголовок, шапка исполнителя, длинные слова свёрнуты, цена, «Написать» и «Открыть»
    sent.length = 0;
    const long = 'Пишу курсовые по маркетингу третий год, сделаю анализ рынка и вторую главу. '.repeat(5).trim();
    assert.equal((await ex('POST', `/api/requests/${id}/responses`, { message: long })).status, 200);
    const note = sent.find((m) => m.body?.chat_id === 60).body;
    assert.match(note.text, /^📩 <b>Новый отклик<\/b>\nна запрос «Курсовая по маркетингу»\n\n<b>Дарья Смирнова<\/b> · 🔥 Топ\n📚 Бакалавр · ★ 5,0 · 3 отзыва\n🏛 НИУ ВШЭ \+1\n<blockquote expandable>Пишу/);
    assert.match(note.text, /<\/blockquote>\nЦена: договорная$/, 'без цены: договорная');
    assert.deepEqual(note.reply_markup.inline_keyboard.map((row) => row.map((b) => b.text)), [['✉️ Написать', 'Открыть']]);

    // Свой отклик исполнитель видит той же карточкой, что и заказчик: одна галочка, пока заказчик не открыл запрос
    assert.equal((await ex('GET', `/api/requests/${id}`)).data.my_response.is_seen, false);
    const theirs = (await cust('GET', `/api/requests/${id}`)).data.responses[0];
    const mine = (await ex('GET', `/api/requests/${id}`)).data.my_response;
    assert.equal(mine.is_seen, true, 'заказчик открыл запрос: две галочки');
    const { is_seen, ...a } = mine;
    const { is_new, ...b } = theirs;
    assert.deepEqual(a, b, 'те же текст, цена, время и шапка');
    assert.equal(a.executor.name, 'Дарья Смирнова');
    assert.equal(a.executor.league.title, 'Бакалавр');
    assert.deepEqual(a.executor.rating, { count: 3, avg: 5 });
    assert.equal(a.executor.profile.is_bumped, true);
    assert.deepEqual(a.executor.profile.universities, ['НИУ ВШЭ', 'МФТИ']);

    // Правка приходит тем же сообщением с заголовком «Отклик изменён»
    sent.length = 0;
    await ex('PUT', `/api/requests/${id}/responses`, { message: 'Сделаю за 5 дней', price: 4500 });
    const edit = sent.find((m) => m.body?.chat_id === 60).body;
    assert.match(edit.text, /^✏️ <b>Отклик изменён<\/b>\nна запрос «Курсовая по маркетингу»\n\n<b>Дарья Смирнова<\/b> · 🔥 Топ\n/);
    assert.match(edit.text, /\n<blockquote>Сделаю за 5 дней<\/blockquote>\nЦена: <b>4[\s\u00a0]500 ₽<\/b>$/);
    assert.deepEqual(edit.reply_markup.inline_keyboard[0].map((x) => x.web_app.url), [`https://app.example/#request/${id}/write/61`, `https://app.example/#request/${id}`]);
    const after = (await ex('GET', `/api/requests/${id}`)).data.my_response;
    assert.equal(after.price, 4500);
    assert.ok(after.updated_at, 'в пузыре будет «изменён»');
  } finally {
    server.close();
  }
});

test('профиль из Telegram: имя, ник и фото обновляются сами, фото отдаём со своего адреса', async () => {
  const jpeg = (n) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, n, 1, 1, 0, 0]);
  const photo = (v) => ({ small_file_id: `cs${v}`, small_file_unique_id: `S${v}`, big_file_id: `cb${v}`, big_file_unique_id: `B${v}` });
  let v = 1;
  const chats = { 40: { id: 40, first_name: 'Лена', last_name: 'Старая', username: 'lena_old', photo: photo(1) } };
  const files = {};
  for (const n of [1, 2, 3]) Object.assign(files, { [`photos/p160_${n}.jpg`]: jpeg(n * 10), [`photos/p320_${n}.jpg`]: jpeg(n * 10 + 1) });
  const answers = {
    // Размеры в ответе Telegram идут не по порядку: берём 160 для списков и 320 для профиля, 640 не нужен
    getUserProfilePhotos: () => ({ total_count: 1, photos: [[{ file_id: `p640_${v}`, width: 640, height: 640 }, { file_id: `p160_${v}`, width: 160, height: 160 }, { file_id: `p320_${v}`, width: 320, height: 320 }]] }),
    getFile: (b) => ({ file_id: b.file_id, file_path: `photos/${b.file_id}.jpg` }),
  };
  const { db, sent, app, botHandler, server, port } = await setup({ chats, files, answers });
  const get = async (path) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`);
    return { status: res.status, type: res.headers.get('content-type'), cache: res.headers.get('cache-control'), body: Buffer.from(await res.arrayBuffer()) };
  };
  const stale = (id) => db.prepare('UPDATE users SET privacy_checked_at = 0 WHERE id = ?').run(id);
  const asks = (id) => sent.filter((m) => m.method === 'getChat' && m.body.chat_id === id).length;
  try {
    const lena = client(port, { id: 40, first_name: 'Лена', last_name: 'Старая', username: 'lena_old', photo_url: 'https://t.me/i/userpic/320/one.jpg' });
    const viewer = client(port, { id: 41, first_name: 'Зритель' });
    await lena('GET', '/api/me');
    await viewer('GET', '/api/me');
    await app.profilesIdle();

    // Фото сверили с Telegram и скачали: в приложение идёт свой адрес с версией фото и подписью
    let u = (await viewer('GET', '/api/users/40')).data.user;
    assert.match(u.photo_url, /^\/api\/avatar\/40\?v=B1&s=[\w-]{16}$/);
    let r = await get(u.photo_url);
    assert.equal(r.status, 200);
    assert.equal(r.type, 'image/jpeg');
    assert.equal(r.cache, 'public, max-age=31536000, immutable');
    assert.deepEqual(r.body, jpeg(10), 'в списках 160 px');
    assert.deepEqual((await get(u.photo_url + '&big=1')).body, jpeg(11), 'в шапке профиля 320 px');
    assert.ok(!sent.some((m) => m.method === 'download' && /p640/.test(m.body.file_path)), '640 px не качаем');
    assert.equal((await get(u.photo_url.replace(/s=[\w-]+/, 's=AAAAAAAAAAAAAAAA'))).status, 403, 'без подписи не отдаём');
    assert.equal((await get(u.photo_url.replace('/40?', '/41?'))).status, 403, 'подпись от чужого фото не подходит');
    // Пока сверка свежая, Telegram зря не спрашиваем
    const before = asks(40);
    await viewer('GET', '/api/users/40');
    await lena('GET', '/api/me');
    await app.profilesIdle();
    assert.equal(asks(40), before);

    // Лена сменила в Telegram имя, ник и фото, а приложение не открывала: зритель открыл анкету и видит новое
    chats[40] = { id: 40, first_name: 'Лена', last_name: 'Новая', username: 'lena_new', photo: photo(2) };
    v = 2;
    stale(40);
    u = (await viewer('GET', '/api/users/40')).data.user;
    assert.equal(u.name, 'Лена Новая');
    assert.equal(u.username, 'lena_new');
    assert.match(u.photo_url, /v=B2/);
    assert.deepEqual((await get(u.photo_url)).body, jpeg(20));
    // По старому адресу уже новое фото, но без вечного кэша
    r = await get(u.photo_url.replace('v=B2', 'v=B1'));
    assert.deepEqual(r.body, jpeg(20));
    assert.equal(r.cache, 'no-cache');

    // Лена открыла приложение с новым фото, которое мы ещё не скачали: сразу показываем его по ссылке из Telegram,
    // а сверка идёт тут же, не дожидаясь срока
    chats[40] = { ...chats[40], photo: photo(3) };
    v = 3;
    const lena2 = client(port, { id: 40, first_name: 'Лена', last_name: 'Новая', username: 'lena_new', photo_url: 'https://t.me/i/userpic/320/two.jpg' });
    assert.equal((await lena2('GET', '/api/me')).data.user.photo_url, 'https://t.me/i/userpic/320/two.jpg');
    await app.profilesIdle();
    assert.match((await lena2('GET', '/api/me')).data.user.photo_url, /^\/api\/avatar\/40\?v=B3/);

    // Фото убрали или скрыли настройками приватности: показываем букву, а фото больше не отдаём
    const old = (await viewer('GET', '/api/users/40')).data.user.photo_url;
    delete chats[40].photo;
    stale(40);
    assert.equal((await viewer('GET', '/api/users/40')).data.user.photo_url, null);
    assert.equal((await get(old)).status, 404);

    // Бот человека не видит (не запускал бота): фото по ссылке из Telegram, как раньше.
    // Открыл приложение без фото: старую ссылку не держим. Сообщение боту ссылку на фото не стирает
    const anon = (photo_url) => client(port, { id: 42, first_name: 'Аноним', ...(photo_url ? { photo_url } : {}) });
    assert.equal((await anon('https://t.me/i/userpic/320/x.jpg')('GET', '/api/me')).data.user.photo_url, 'https://t.me/i/userpic/320/x.jpg');
    await botHandler.handleUpdate({ update_id: 1, message: { message_id: 1, chat: { id: 42, type: 'private' }, from: { id: 42, first_name: 'Аноним' }, text: 'привет' } });
    assert.equal(app.getUser(42).photo_url, 'https://t.me/i/userpic/320/x.jpg');
    assert.equal((await anon()('GET', '/api/me')).data.user.photo_url, null);

    // Фоновая сверка доходит и до тех, кто давно не открывал приложение
    chats[41] = { id: 41, first_name: 'Зритель', last_name: 'Переименованный' };
    stale(41);
    assert.ok((await app.refreshProfiles()) >= 1);
    assert.equal(app.getUser(41).last_name, 'Переименованный');
  } finally {
    server.close();
  }
});

// ---------- партнёрская программа Telegram ----------
const affConfig = { ...config, botUsername: 'ComnCourseBot', affiliate: { percent: 20, months: 12 } };
const msgFrom = (id, text, n = 1) => ({ update_id: n, message: { message_id: n, chat: { id, type: 'private' }, from: { id, first_name: 'U' + id }, text } });
const payUpdate = (uid, payload, charge, stars, n = 1) => ({
  update_id: n,
  message: { message_id: n, chat: { id: uid, type: 'private' }, from: { id: uid, first_name: 'U' + uid }, successful_payment: { currency: 'XTR', total_amount: stars, invoice_payload: payload, telegram_payment_charge_id: charge } },
});
// Оплатить продвижение анкеты от имени пользователя: инвойс → pre_checkout → successful_payment
async function payBump({ sent, botHandler }, c, uid, charge, stars = 50) {
  sent.length = 0;
  assert.equal((await c('POST', '/api/invoice', { product: 'bump', stars })).status, 200);
  const inv = sent.find((s) => s.method === 'createInvoiceLink');
  await botHandler.handleUpdate(payUpdate(uid, inv.body.payload, charge, stars));
}

test('партнёрская ссылка: разбор разных форм', async () => {
  const { parseAffiliateLink, affiliateTerms, fromNano, toNano } = await import('../src/affiliate.js');
  assert.deepEqual(parseAffiliateLink('https://t.me/ComnCourseBot?start=_tgr_AbC-1_2'), { bot: 'ComnCourseBot', param: '_tgr_AbC-1_2', url: 'https://t.me/ComnCourseBot?start=_tgr_AbC-1_2' });
  assert.equal(parseAffiliateLink('t.me/ComnCourseBot?ref=XyZ').param, '_tgr_XyZ', 'вариант ?ref= и без https');
  assert.equal(parseAffiliateLink('tg://resolve?domain=ComnCourseBot&start=_tgr_q1').bot, 'ComnCourseBot');
  assert.equal(parseAffiliateLink('Вот моя ссылка: https://t.me/ComnCourseBot?start=_tgr_abc.').param, '_tgr_abc', 'ссылка внутри текста, точка в конце');
  assert.equal(parseAffiliateLink('https://telegram.me/ComnCourseBot?start=_tgr_abc').param, '_tgr_abc');
  for (const bad of ['', 'https://t.me/ComnCourseBot', 'https://t.me/ComnCourseBot?start=vk_ads', 'https://example.com/ComnCourseBot?start=_tgr_x', 'https://t.me/ComnCourseBot?start=_tgr_', 'https://t.me/ComnCourseBot?start=_tgr_a%20b'])
    assert.equal(parseAffiliateLink(bad), null, bad);
  const t = affiliateTerms(affConfig);
  assert.deepEqual([t.enabled, t.percent, t.months, t.join_url], [true, 20, 12, 'https://t.me/ComnCourseBot?profile']);
  assert.deepEqual(t.example, { bid: 250, reward: 50 });
  assert.equal(affiliateTerms({ ...affConfig, affiliate: { percent: 0, months: 12 } }).enabled, false);
  assert.equal(fromNano(toNano(2, 500_000_000)), 2.5);
});

test('партнёрская программа: ссылка, приглашённые, начисления от Telegram, возврат', async () => {
  const now = Math.floor(Date.now() / 1000);
  const stars = [];
  const env = await setup({ cfg: affConfig, stars });
  const { db, sent, app, botHandler, server, port } = env;
  try {
    const aleks = client(port, { id: 100, first_name: 'Алекс', username: 'aleks' });
    const other = client(port, { id: 101, first_name: 'Другой' });

    // Карточка в профиле и экран программы
    let r = await aleks('GET', '/api/me');
    assert.deepEqual(r.data.affiliate, { percent: 20, months: 12, earned: 0, invited: 0 });
    r = await aleks('GET', '/api/affiliate');
    assert.equal(r.data.enabled, true);
    assert.equal(r.data.join_url, 'https://t.me/ComnCourseBot?profile');
    assert.equal(r.data.link, null);
    assert.ok(r.data.share_text);

    // Сохранение своей ссылки
    assert.equal((await aleks('PUT', '/api/affiliate', { link: 'https://t.me/ComnCourseBot' })).status, 400, 'без кода это не партнёрская ссылка');
    assert.equal((await aleks('PUT', '/api/affiliate', { link: 'https://t.me/OtherBot?start=_tgr_zzz' })).status, 400, 'ссылка на другого бота');
    r = await aleks('PUT', '/api/affiliate', { link: 'Заходи: t.me/comncoursebot?start=_tgr_AAA' });
    assert.equal(r.status, 200);
    assert.equal(r.data.link, 'https://t.me/ComnCourseBot?start=_tgr_AAA');
    assert.equal((await other('PUT', '/api/affiliate', { link: 'https://t.me/ComnCourseBot?start=_tgr_AAA' })).status, 409, 'чужую ссылку себе не присвоить');
    assert.equal((await other('PUT', '/api/affiliate', { link: 'https://t.me/ComnCourseBot?start=_tgr_ZZZ' })).status, 200);

    // Новый человек пришёл в бота по ссылке Алекса: запомнили, Алекс получил уведомление
    sent.length = 0;
    await botHandler.handleUpdate(msgFrom(200, '/start _tgr_AAA'));
    assert.equal(db.prepare('SELECT start_param FROM users WHERE id = 200').get().start_param, '_tgr_AAA');
    assert.equal(db.prepare('SELECT referrer_id FROM users WHERE id = 200').get().referrer_id, 100);
    assert.ok(sent.some((s) => s.body?.chat_id === 100 && /пришёл новый человек/.test(s.body.text)), 'партнёру сообщили о новом приглашённом');
    const hello = sent.find((s) => s.body?.chat_id === 200);
    assert.equal(hello.method, 'sendPhoto', 'приветствие с обложкой');
    assert.match(hello.body.photo, /^https:\/\/app\.example\/bot\/welcome\.png\?v=[0-9a-f]{10}$/);
    assert.match(hello.body.caption, /^<b>Привет, U200!<\/b>\n\n<b>Нужна помощь с учёбой\?<\/b>/, 'название уже на обложке, подпись начинается с дела');
    assert.ok(hello.body.caption.length < 1024, 'подпись к картинке не длиннее лимита Telegram');
    assert.equal(appUrl(hello.body), 'https://app.example/', 'главная кнопка открывает приложение');
    assert.equal(hello.body.reply_markup.inline_keyboard[1][0].text, 'Звёзды за друзей: 20%');
    // Уже знакомый боту пользователь по ссылке приглашённым не становится
    await botHandler.handleUpdate(msgFrom(101, '/start _tgr_AAA'));
    assert.equal(db.prepare('SELECT start_param FROM users WHERE id = 101').get().start_param, null);
    // Новый пользователь мини-приложения по ссылке с startapp и по рекламной метке
    const viaApp = client(port, { id: 300, first_name: 'Канальный' }, { start_param: '_tgr_CHAN' });
    await viaApp('GET', '/api/me');
    assert.equal(db.prepare('SELECT start_param FROM users WHERE id = 300').get().start_param, '_tgr_CHAN');
    await botHandler.handleUpdate(msgFrom(400, '/start vk_mgu'));
    assert.equal(db.prepare('SELECT start_param, referrer_id FROM users WHERE id = 400').get().start_param, 'vk_mgu');
    // Ещё один новичок по ссылке, которую «присвоил» Другой: потом Telegram покажет настоящего партнёра
    await botHandler.handleUpdate(msgFrom(500, '/start _tgr_ZZZ'));
    assert.equal(db.prepare('SELECT referrer_id FROM users WHERE id = 500').get().referrer_id, 101);

    // Приглашённые платят за продвижение
    const friend = client(port, { id: 200, first_name: 'Друг' });
    await friend('PUT', '/api/executor', { university: 'НИУ ВШЭ', subjects: ['Физика'] });
    await viaApp('PUT', '/api/executor', { university: 'МГУ', subjects: ['Физика'] });
    const u500 = client(port, { id: 500, first_name: 'П' });
    await u500('PUT', '/api/executor', { university: 'МГУ', subjects: ['Химия'] });
    const u400 = client(port, { id: 400, first_name: 'Р' });
    await u400('PUT', '/api/executor', { university: 'МГУ', subjects: ['Химия'] });
    await payBump(env, friend, 200, 'ch_a', 50);
    await payBump(env, viaApp, 300, 'ch_b', 100);
    await payBump(env, u500, 500, 'ch_c', 250);
    await payBump(env, u400, 400, 'ch_d', 50);

    // Транзакции бота в Telegram: у трёх платежей есть партнёр, у одного нет; возврат с тем же id не путает
    const tx = (id, uid, affiliate) => ({ id, amount: 40, date: now, source: { type: 'user', transaction_type: 'invoice_payment', user: { id: uid }, ...(affiliate ? { affiliate } : {}) } });
    stars.push(
      tx('ch_a', 200, { affiliate_user: { id: 100, is_bot: false, first_name: 'Алекс' }, commission_per_mille: 200, amount: 10 }),
      tx('ch_b', 300, { affiliate_chat: { id: -1001, type: 'channel', title: 'Канал' }, commission_per_mille: 200, amount: 20 }),
      tx('ch_c', 500, { affiliate_user: { id: 100, is_bot: false, first_name: 'Алекс' }, commission_per_mille: 200, amount: 50, nanostar_amount: 500_000_000 }),
      tx('ch_d', 400, null),
      { id: 'ch_old', amount: -50, date: now - 100, receiver: { type: 'user', user: { id: 1 } } },
    );
    sent.length = 0;
    assert.equal(await app.syncStarTransactions(), 4);
    let p = db.prepare("SELECT * FROM payments WHERE charge_id = 'ch_a'").get();
    assert.deepEqual([p.affiliate_user_id, p.affiliate_nanostars, p.affiliate_permille], [100, 10e9, 200]);
    p = db.prepare("SELECT * FROM payments WHERE charge_id = 'ch_b'").get();
    assert.deepEqual([p.affiliate_user_id, p.affiliate_chat_id], [null, -1001]);
    p = db.prepare("SELECT * FROM payments WHERE charge_id = 'ch_d'").get();
    assert.ok(p.tx_checked_at, 'платёж без партнёра тоже сверен');
    assert.equal(p.affiliate_nanostars, null);
    const notes = sent.filter((s) => s.body?.chat_id === 100 && /по партнёрской программе/.test(s.body.text));
    assert.equal(notes.length, 2, 'Алекс узнал о двух начислениях');
    assert.match(notes[0].body.text, /\+10 ⭐/);
    assert.match(notes[1].body.text, /\+50,5 ⭐/);
    assert.ok(!notes.some((n) => /Друг|П\b/.test(n.body.text)), 'кто платил, партнёру не раскрываем');
    // Telegram подтвердил настоящего владельца ссылки _tgr_ZZZ, а канал стал пригласившим для 300
    assert.equal(db.prepare('SELECT referrer_id FROM users WHERE id = 500').get().referrer_id, 100);
    assert.deepEqual({ ...db.prepare("SELECT owner_id, verified FROM affiliate_codes WHERE code = '_tgr_ZZZ'").get() }, { owner_id: 100, verified: 1 });
    assert.equal(db.prepare('SELECT referrer_id FROM users WHERE id = 300').get().referrer_id, -1001);
    assert.equal((await other('PUT', '/api/affiliate', { link: 'https://t.me/ComnCourseBot?start=_tgr_ZZZ' })).status, 409, 'подтверждённую ссылку уже не присвоить');
    assert.equal((await other('GET', '/api/affiliate')).data.link, null, 'чужую ссылку у Другого убрали, чтобы он её не раздавал');

    r = await aleks('GET', '/api/affiliate');
    assert.deepEqual(r.data.stats, { invited: 2, executors: 2, payers: 2, earned: 60.5 });
    assert.deepEqual(r.data.recent.map((x) => [x.product, x.stars, x.refunded]).sort((a, b) => a[1] - b[1]), [['bump', 10, false], ['bump', 50.5, false]]);
    assert.equal((await aleks('GET', '/api/me')).data.affiliate.earned, 60.5);

    // Повторная сверка ничего не запрашивает: всё уже сверено
    sent.length = 0;
    assert.equal(await app.syncStarTransactions(), 0);
    assert.ok(!sent.some((s) => s.method === 'getStarTransactions'));

    // Возврат платежа: начисление больше не считается
    await botHandler.handleUpdate(msgFrom(999, '/refund ch_a', 9));
    r = await aleks('GET', '/api/affiliate');
    assert.equal(r.data.stats.earned, 50.5);
    assert.equal(r.data.recent.find((x) => x.stars === 10).refunded, true);

    // Бот: /earn, /start earn, /help, /terms, /stats
    sent.length = 0;
    await botHandler.handleUpdate(msgFrom(100, '/earn'));
    let m = sent.find((s) => s.method === 'sendMessage' && s.body.chat_id === 100);
    assert.match(m.body.text, /20%/);
    assert.match(m.body.text, /12 месяцев/);
    assert.match(m.body.text, /Твоя ссылка<\/b>\nhttps:\/\/t\.me\/ComnCourseBot\?start=_tgr_AAA/, 'ссылка сохранена: показываем её');
    assert.ok(m.body.reply_markup.inline_keyboard[0][0].url.startsWith('https://t.me/share/url?url=' + encodeURIComponent('https://t.me/ComnCourseBot?start=_tgr_AAA')));
    assert.equal(m.body.reply_markup.inline_keyboard[1][0].web_app.url, 'https://app.example/#earn');
    sent.length = 0;
    await botHandler.handleUpdate(msgFrom(400, '/earn'));
    m = sent.find((s) => s.method === 'sendMessage' && s.body.chat_id === 400);
    assert.match(m.body.text, /пришли её мне сюда/, 'ссылки нет: объясняем, как получить и прислать боту');
    assert.equal(m.body.reply_markup.inline_keyboard[0][0].url, 'https://t.me/ComnCourseBot?profile');
    sent.length = 0;
    await botHandler.handleUpdate(msgFrom(100, '/start earn'));
    assert.match(sent.find((s) => s.method === 'sendMessage').body.text, /Звёзды за друзей<\/b>/);
    sent.length = 0;
    await botHandler.handleUpdate(msgFrom(100, '/terms'));
    assert.match(sent[0].body.text, /6\. Партнёрская программа/);
    sent.length = 0;
    await botHandler.handleUpdate(msgFrom(999, '/stats'));
    const stats = sent.find((s) => s.body?.chat_id === 999).body.text;
    assert.match(stats, /Пришли по партнёрским ссылкам: 3/, '200, 300 и 500; 400 пришёл по рекламе');
    assert.match(stats, /Партнёрские начисления: 2 платежа, партнёров: 2/);
    assert.match(stats, /из них партнёрам 70,5/);
    assert.match(stats, /vk_mgu 1/);
    sent.length = 0;
    await botHandler.handleUpdate(msgFrom(999, '/payments'));
    assert.match(sent.find((s) => s.body?.chat_id === 999).body.text, /партнёру -1001: 20⭐/);

    // Удалить сохранённую ссылку: подтверждённую от Telegram обратно не подставляем
    r = await aleks('PUT', '/api/affiliate', { link: '' });
    assert.equal(r.data.link, null);
    assert.equal((await aleks('GET', '/api/affiliate')).data.link, null);

    // Собрать много чужих ссылок нельзя
    const collector = client(port, { id: 700, first_name: 'Сборщик' });
    for (let i = 0; i < 5; i++) assert.equal((await collector('PUT', '/api/affiliate', { link: `t.me/ComnCourseBot?start=_tgr_c${i}` })).status, 200);
    assert.equal((await collector('PUT', '/api/affiliate', { link: 't.me/ComnCourseBot?start=_tgr_c9' })).status, 429);
    assert.equal((await collector('PUT', '/api/affiliate', { link: 't.me/ComnCourseBot?start=_tgr_c4' })).status, 200, 'свою же сохранить повторно можно');
  } finally {
    server.close();
  }
});

test('партнёрская ссылка сохраняется сама: из чата с ботом и из первого начисления, юзернейм бота из getMe', async () => {
  const now = Math.floor(Date.now() / 1000);
  const stars = [];
  const cfg = { ...affConfig, affiliate: { ...affConfig.affiliate } };
  const me = { id: 42, is_bot: true, first_name: 'Comn Course', username: 'ComnCourseApp', active_usernames: ['ComnCourseApp', 'ComnCourseBot'] };
  const env = await setup({ cfg, stars, me });
  const { db, sent, app, botHandler, server, port } = env;
  const lastText = (id) => sent.filter((s) => s.method === 'sendMessage' && s.body.chat_id === id).at(-1)?.body;
  try {
    // В .env старый юзернейм, Telegram знает настоящий: берём его, старый тоже понимаем
    await botHandler.setup();
    assert.equal(cfg.botUsername, 'ComnCourseApp');
    assert.deepEqual(cfg.botAliases, ['ComnCourseApp', 'ComnCourseBot']);
    assert.equal(sent.find((s) => s.method === 'setMyCommands').body.commands[1].command, 'earn');

    // Прислал ссылку боту в чат: сохранена, в ответе кнопки «Поделиться» и «Мои приглашения»
    sent.length = 0;
    await botHandler.handleUpdate(msgFrom(100, 'Вот моя ссылка: https://t.me/ComnCourseBot?start=_tgr_OLD1'));
    let m = lastText(100);
    assert.match(m.text, /Ссылка сохранена<\/b>/);
    assert.ok(m.text.includes('https://t.me/ComnCourseApp?start=_tgr_OLD1'), 'ссылка на основной юзернейм');
    assert.ok(m.reply_markup.inline_keyboard[0][0].url.startsWith('https://t.me/share/url?url='));
    assert.equal(m.reply_markup.inline_keyboard[1][0].web_app.url, 'https://app.example/#earn');
    const aleks = client(port, { id: 100, first_name: 'Алекс' });
    assert.equal((await aleks('GET', '/api/affiliate')).data.link, 'https://t.me/ComnCourseApp?start=_tgr_OLD1');
    await botHandler.handleUpdate(msgFrom(100, 't.me/ComnCourseApp?start=_tgr_OLD1', 2));
    assert.match(lastText(100).text, /уже сохранена/);

    // Ссылка под словом (text_link) и в подписи к картинке
    await botHandler.handleUpdate({ update_id: 3, message: { message_id: 3, chat: { id: 101, type: 'private' }, from: { id: 101, first_name: 'Б' }, text: 'моя ссылка', entities: [{ type: 'text_link', offset: 0, length: 10, url: 'https://t.me/ComnCourseApp?start=_tgr_B2' }] } });
    assert.match(lastText(101).text, /Ссылка сохранена/);
    await botHandler.handleUpdate({ update_id: 4, message: { message_id: 4, chat: { id: 105, type: 'private' }, from: { id: 105, first_name: 'Е' }, photo: [{ file_id: 'x' }], caption: 'Заходи t.me/ComnCourseApp?ref=E5' } });
    assert.equal(db.prepare('SELECT affiliate_link FROM users WHERE id = 105').get().affiliate_link, 'https://t.me/ComnCourseApp?start=_tgr_E5');

    // Переслал чужое сообщение со ссылкой: не сохраняем. Ссылка на другого бота и чужая ссылка: объясняем
    const fwd = { update_id: 5, message: { message_id: 5, chat: { id: 102, type: 'private' }, from: { id: 102, first_name: 'В' }, text: 'Заходи: t.me/ComnCourseApp?start=_tgr_OLD1', forward_origin: { type: 'user', date: now, sender_user: { id: 100, is_bot: false, first_name: 'Алекс' } } } };
    await botHandler.handleUpdate(fwd);
    assert.match(lastText(102).text, /из чужого сообщения/);
    await botHandler.handleUpdate(msgFrom(102, 'https://t.me/OtherBot?start=_tgr_x1', 6));
    assert.match(lastText(102).text, /другого бота.*@ComnCourseApp/s);
    await botHandler.handleUpdate(msgFrom(102, 'https://t.me/ComnCourseApp?start=_tgr_OLD1', 7));
    assert.match(lastText(102).text, /уже сохранил другой человек/);
    assert.equal(db.prepare('SELECT affiliate_link FROM users WHERE id = 102').get().affiliate_link, null);
    // Обычный текст без ссылки читает команда: он уходит админу с подсказкой, как ответить
    sent.length = 0;
    await botHandler.handleUpdate(msgFrom(102, 'Привет! Не могу найти свой <запрос>', 8));
    const toTeam = sent.find((s) => s.method === 'sendMessage' && s.body.chat_id === 999).body;
    assert.match(toTeam.text, /Сообщение команде<\/b> · из чата с ботом/);
    assert.match(toTeam.text, /<blockquote>Привет! Не могу найти свой &lt;запрос&gt;<\/blockquote>/);
    assert.match(toTeam.text, /<code>\/reply 102 <\/code>/);
    assert.match(lastText(102).text, /Сообщение у команды/);
    // Картинка пересылается как есть
    await botHandler.handleUpdate({ update_id: 81, message: { message_id: 81, chat: { id: 102, type: 'private' }, from: { id: 102, first_name: 'В' }, photo: [{ file_id: 'x' }], caption: 'вот скрин' } });
    assert.deepEqual(sent.find((s) => s.method === 'forwardMessage').body, { chat_id: 999, from_chat_id: 102, message_id: 81 });
    // Команда отвечает через /reply, посторонним команда недоступна
    sent.length = 0;
    await botHandler.handleUpdate(msgFrom(999, '/reply 102 Запрос лежит в разделе «Мои»', 82));
    assert.match(lastText(102).text, /Ответ команды Comn Course<\/b>\n\nЗапрос лежит в разделе «Мои»/);
    sent.length = 0;
    await botHandler.handleUpdate(msgFrom(102, '/reply 100 привет', 83));
    assert.equal(sent.length, 0);
    // Стикер вместо слов: показываем, с чего начать
    await botHandler.handleUpdate({ update_id: 84, message: { message_id: 84, chat: { id: 102, type: 'private' }, from: { id: 102, first_name: 'В' }, sticker: { file_id: 's' } } });
    assert.match(textOf(sent.find((s) => s.body?.chat_id === 102)), /Нужна помощь с учёбой/);

    // Партнёр 103 ссылку не сохранял. По ней пришёл 200 и поднял анкету: Telegram показал партнёра,
    // и бот сам сохранил 103 его ссылку. 104 ещё не открывал бота: ссылка появится, когда откроет
    const p103 = client(port, { id: 103, first_name: 'Партнёр' });
    await p103('GET', '/api/me');
    await botHandler.handleUpdate(msgFrom(200, '/start _tgr_C3', 9));
    await botHandler.handleUpdate(msgFrom(201, '/start _tgr_D4', 10));
    const u200 = client(port, { id: 200, first_name: 'Друг' });
    const u201 = client(port, { id: 201, first_name: 'Друг2' });
    await u200('PUT', '/api/executor', { university: 'МГУ', subjects: ['Физика'] });
    await u201('PUT', '/api/executor', { university: 'МГУ', subjects: ['Химия'] });
    await payBump(env, u200, 200, 'ch_1', 50);
    await payBump(env, u201, 201, 'ch_2', 100);
    const tx = (id, uid, aff) => ({ id, amount: 40, date: now, source: { type: 'user', transaction_type: 'invoice_payment', user: { id: uid }, affiliate: { commission_per_mille: 200, ...aff } } });
    stars.push(tx('ch_1', 200, { affiliate_user: { id: 103, is_bot: false, first_name: 'Партнёр' }, amount: 10 }), tx('ch_2', 201, { affiliate_user: { id: 104, is_bot: false, first_name: 'Новый' }, amount: 20 }));
    sent.length = 0;
    assert.equal(await app.syncStarTransactions(), 2);
    assert.equal((await p103('GET', '/api/affiliate')).data.link, 'https://t.me/ComnCourseApp?start=_tgr_C3');
    const note = lastText(103);
    assert.match(note.text, /\+10 ⭐/);
    assert.match(note.text, /ссылка теперь сохранена в приложении/);
    const p104 = client(port, { id: 104, first_name: 'Новый' });
    assert.equal((await p104('GET', '/api/affiliate')).data.link, 'https://t.me/ComnCourseApp?start=_tgr_D4');
    sent.length = 0;
    await botHandler.handleUpdate(msgFrom(104, '/earn', 11));
    assert.match(lastText(104).text, /Твоя ссылка<\/b>\nhttps:\/\/t\.me\/ComnCourseApp\?start=_tgr_D4/);
    // Свою сохранённую ссылку автоматическая не перебивает
    stars.push(tx('ch_3', 200, { affiliate_user: { id: 100, is_bot: false, first_name: 'Алекс' }, amount: 5 }));
    assert.equal((await aleks('GET', '/api/affiliate')).data.link, 'https://t.me/ComnCourseApp?start=_tgr_OLD1');
  } finally {
    server.close();
  }
});

test('сверка транзакций: порядок выдачи Telegram не важен, длинная история листается', async () => {
  const now = Math.floor(Date.now() / 1000);
  for (const order of ['asc', 'desc']) {
    // 250 старых чужих транзакций и наша оплата в самом конце истории
    const stars = Array.from({ length: 250 }, (_, i) => ({ id: 'old' + i, amount: 50, date: now - 86400 * 5 + i, source: { type: 'user', user: { id: 1 } } }));
    const env = await setup({ cfg: affConfig, stars });
    const { db, sent, app, server, port } = env;
    try {
      const u = client(port, { id: 200, first_name: 'Друг' });
      await u('PUT', '/api/executor', { university: 'МГУ', subjects: ['Физика'] });
      await payBump(env, u, 200, 'ch_new', 50);
      stars.push({ id: 'ch_new', amount: 40, date: now, source: { type: 'user', user: { id: 200 }, affiliate: { affiliate_user: { id: 100, is_bot: false }, commission_per_mille: 200, amount: 10 } } });
      if (order === 'desc') stars.reverse();
      sent.length = 0;
      assert.equal(await app.syncStarTransactions(), 1, order);
      const calls = sent.filter((s) => s.method === 'getStarTransactions').length;
      assert.equal(calls, order === 'desc' ? 1 : 3, `${order}: свежие сверху находятся с первой страницы`);
      assert.equal(db.prepare("SELECT value FROM meta WHERE key = 'star_tx_order'").get().value, order);
      if (order === 'asc') {
        assert.equal(db.prepare("SELECT value FROM meta WHERE key = 'star_tx_offset'").get().value, '251');
        // Следующая оплата: листаем не с начала, а с запомненного места
        await payBump(env, u, 200, 'ch_next', 50);
        stars.push({ id: 'ch_next', amount: 50, date: now + 1, source: { type: 'user', user: { id: 200 } } });
        sent.length = 0;
        assert.equal(await app.syncStarTransactions(), 1);
        assert.deepEqual(sent.filter((s) => s.method === 'getStarTransactions').map((s) => s.body.offset), [151, 251], 'одна страница внахлёст и хвост');
      }
      // Платёж, которого нет в истории, через трое суток перестаём искать
      db.prepare("INSERT INTO payments (user_id, product, stars, charge_id, created_at) VALUES (200, 'bump', 50, 'ghost', ?)").run(now - 4 * 86400);
      await app.syncStarTransactions();
      assert.ok(db.prepare("SELECT tx_checked_at FROM payments WHERE charge_id = 'ghost'").get().tx_checked_at);
    } finally {
      server.close();
    }
  }
});

test('партнёрская программа выключена: раздел скрыт', async () => {
  const cfg = { ...affConfig, affiliate: { percent: 0, months: 12 } };
  const { sent, botHandler, server, port } = await setup({ cfg });
  try {
    const u = client(port, { id: 1, first_name: 'А' });
    assert.equal((await u('GET', '/api/me')).data.affiliate, null);
    assert.deepEqual((await u('GET', '/api/affiliate')).data, { enabled: false });
    assert.equal((await u('PUT', '/api/affiliate', { link: 'https://t.me/ComnCourseBot?start=_tgr_A' })).status, 400);
    sent.length = 0;
    await botHandler.handleUpdate(msgFrom(1, '/earn'));
    assert.match(sent[0].body.text, /пока не запущена/);
    sent.length = 0;
    await botHandler.handleUpdate(msgFrom(1, '/start'));
    assert.match(textOf(sent[0]), /Нужна помощь с учёбой/);
    assert.doesNotMatch(JSON.stringify(sent[0].body), /earn|Звёзды за друзей/);
    sent.length = 0;
    await botHandler.handleUpdate(msgFrom(1, '/terms'));
    assert.match(sent[0].body.text, /^<b>Правила Comn Course<\/b>\n\n1\. /);
    assert.doesNotMatch(sent[0].body.text, /Партнёрская программа/);
    assert.equal((await u('GET', '/api/rules')).data.items.length, 5);
  } finally {
    server.close();
  }
});

test('партнёрская программа: если Telegram платит другой процент, показываем фактический и предупреждаем админа', async () => {
  const now = Math.floor(Date.now() / 1000);
  const stars = [];
  const cfg = { ...affConfig, affiliate: { percent: 20, months: 12 } };
  const env = await setup({ cfg, stars });
  const { sent, app, server, port } = env;
  try {
    const u = client(port, { id: 200, first_name: 'Друг' });
    await u('PUT', '/api/executor', { university: 'МГУ', subjects: ['Физика'] });
    await payBump(env, u, 200, 'ch_1', 100);
    await payBump(env, u, 200, 'ch_2', 100);
    const aff = { affiliate_user: { id: 100, is_bot: false }, commission_per_mille: 300, amount: 30 };
    stars.push(
      { id: 'ch_1', amount: 70, date: now, source: { type: 'user', user: { id: 200 }, affiliate: aff } },
      { id: 'ch_2', amount: 70, date: now, source: { type: 'user', user: { id: 200 }, affiliate: aff } },
    );
    sent.length = 0;
    assert.equal(await app.syncStarTransactions(), 2);
    const warns = sent.filter((s) => s.body?.chat_id === 999 && /AFFILIATE_PERCENT=30/.test(s.body.text));
    assert.equal(warns.length, 1, 'админ предупреждён один раз');
    assert.equal((await u('GET', '/api/affiliate')).data.percent, 30);
    assert.equal((await u('GET', '/api/me')).data.affiliate.percent, 30);
  } finally {
    server.close();
  }
});

test('исполнитель может скрыть анкету из каталога и вернуть', async () => {
  const { sent, server, port } = await setup();
  try {
    const customer = client(port, { id: 10, first_name: 'Маша' });
    const exec = client(port, { id: 20, first_name: 'Петя' });
    assert.equal((await exec('PUT', '/api/executor/visibility', { hidden: true })).status, 404, 'анкеты нет');
    await exec('PUT', '/api/executor', { university: 'НИУ ВШЭ', subjects: ['Физика'] });

    let r = await exec('PUT', '/api/executor/visibility', { hidden: true });
    assert.equal(r.status, 200);
    assert.equal(r.data.executor.is_hidden, true);
    assert.equal((await exec('GET', '/api/me')).data.executor.is_hidden, true);
    assert.equal((await customer('GET', '/api/executors')).data.items.length, 0, 'нет в каталоге');
    assert.equal((await exec('GET', '/api/executors')).data.items.length, 0, 'и себе в каталоге не видна, как и всем');
    assert.equal((await exec('POST', '/api/invoice', { product: 'bump', stars: 50 })).status, 400, 'скрытую не поднять');

    sent.length = 0;
    r = await customer('POST', '/api/requests', { category: 'exam', title: 'Билеты', subject: 'Физика', university: 'НИУ ВШЭ' });
    assert.ok(!sent.some((s) => s.body?.chat_id === 20), 'скрытому пуш не уходит');
    assert.equal((await exec('POST', `/api/requests/${r.data.id}/responses`, { message: 'Помогу' })).status, 200, 'откликаться можно');

    // Правка анкеты не возвращает её в каталог
    await exec('PUT', '/api/executor', { university: 'НИУ ВШЭ', subjects: ['Физика', 'Химия'] });
    assert.equal((await customer('GET', '/api/executors')).data.items.length, 0);

    await exec('PUT', '/api/executor/visibility', { hidden: false });
    assert.deepEqual((await customer('GET', '/api/executors')).data.items.map((x) => x.user.id), [20]);
  } finally {
    server.close();
  }
});

test('сообщение команде из приложения, правила, счётчик запросов', async () => {
  const { sent, server, port, db } = await setup({ cfg: affConfig });
  const down = await setup({ rejectSafe: (m, b) => m === 'sendMessage' && b.chat_id === 999 });
  try {
    const u = client(port, { id: 10, first_name: 'Маша', username: 'masha' });
    assert.equal((await u('POST', '/api/support', { text: ' ' })).status, 400, 'пустое не отправляем');
    sent.length = 0;
    assert.equal((await u('POST', '/api/support', { text: 'Не включилось продвижение', topic: 'payment' })).status, 200);
    const m = sent.find((s) => s.method === 'sendMessage' && s.body.chat_id === 999).body;
    assert.match(m.text, /Вопрос по оплате<\/b> · из приложения/);
    assert.match(m.text, /@masha \(<code>10<\/code>\)/);
    assert.match(m.text, /<blockquote>Не включилось продвижение<\/blockquote>/);
    assert.match(m.text, /<code>\/reply 10 <\/code>/, 'админу подсказка, как ответить');
    for (let i = 0; i < 5; i++) assert.equal((await u('POST', '/api/support', { text: 'ещё ' + i })).status, 200);
    assert.equal((await u('POST', '/api/support', { text: 'седьмое за час' })).status, 429);

    // Админы недоступны: честно говорим, что не передали
    const lost = client(down.port, { id: 10, first_name: 'Маша' });
    assert.equal((await lost('POST', '/api/support', { text: 'ау' })).status, 503);

    // Правила в приложении те же, что по /terms: с партнёрской программой шесть пунктов
    const rules = (await u('GET', '/api/rules')).data;
    assert.equal(rules.items.length, 6);
    assert.match(rules.items[5], /Партнёрская программа/);

    // В профиле заказчика только запросы, закрытые в приложении с выбранным исполнителем: открытый не в счёт
    await u('POST', '/api/requests', { category: 'work', title: 'Курсовая', subject: 'Физика' });
    assert.equal((await u('GET', '/api/me')).data.stats.closed, 0);
    const other = client(port, { id: 11, first_name: 'Вася' });
    await other('GET', '/api/me');
    deal(db, 10, 11);
    assert.equal((await u('GET', '/api/me')).data.stats.closed, 1);
    assert.deepEqual((await other('GET', '/api/users/10')).data.stats, { done: 0, closed: 1 });
    assert.equal((await u('GET', '/api/users/11')).data.stats.done, 1, 'у Васи как исполнителя та же сделка');
  } finally {
    server.close();
    down.server.close();
  }
});

test('приветствие: обложка по ссылке, потом по file_id; без картинки уходит текстом; /avatar ставит аватарку', async () => {
  const withId = await setup({ answers: { sendPhoto: { message_id: 1, photo: [{ file_id: 'small' }, { file_id: 'BIG' }] } } });
  const noPhoto = await setup({ rejectSafe: (m) => m === 'sendPhoto' });
  try {
    // Первый раз Telegram забирает картинку по ссылке, дальше шлём её по file_id
    await withId.botHandler.handleUpdate(msgFrom(1, '/start'));
    await withId.botHandler.handleUpdate(msgFrom(2, '/start'));
    const photos = withId.sent.filter((s) => s.method === 'sendPhoto').map((s) => s.body.photo);
    assert.match(photos[0], /^https:\/\/app\.example\/bot\/welcome\.png\?v=/);
    assert.equal(photos[1], 'BIG');
    assert.ok(!withId.sent.some((s) => s.method === 'sendMessage'), 'второго сообщения с тем же текстом нет');

    // Картинка не отправилась: приветствие всё равно приходит, текстом и с названием
    await noPhoto.botHandler.handleUpdate(msgFrom(1, '/start'));
    const plain = noPhoto.sent.find((s) => s.method === 'sendMessage').body;
    assert.match(plain.text, /^<b>Привет, U1!<\/b> Это Comn Course: студенты помогают студентам\./);
    assert.equal(appUrl(plain), 'https://app.example/');

    // Аватарку бота ставит админ, из файла в репозитории
    withId.sent.length = 0;
    await withId.botHandler.handleUpdate(msgFrom(1, '/avatar'));
    assert.ok(!withId.sent.some((s) => s.method === 'setMyProfilePhoto'), 'не админу команда недоступна');
    await withId.botHandler.handleUpdate(msgFrom(999, '/avatar'));
    const up = withId.sent.find((s) => s.method === 'setMyProfilePhoto');
    assert.deepEqual(up.body, { photo: { type: 'static', photo: 'attach://avatar' } });
    assert.deepEqual(up.files, ['avatar']);
    assert.match(withId.sent.at(-1).body.text, /Аватарка бота обновлена/);
  } finally {
    withId.server.close();
    noPhoto.server.close();
  }
});

test('админка: вход по ссылке из /admin, доступ только админам, модерация, обращения, возврат', async () => {
  const cfg = { ...config, adminUrl: 'https://admin.example' };
  const { db, sent, botHandler, server, port } = await setup({ cfg });
  const base = `http://127.0.0.1:${port}`;
  const msg = (from, text, id = 1) => botHandler.handleUpdate({ update_id: id, message: { message_id: id, chat: { id: from, type: 'private' }, from: { id: from, first_name: 'U' + from }, text } });
  const lastTo = (chat) => sent.filter((s) => s.method === 'sendMessage' && s.body.chat_id === chat).at(-1)?.body;
  // fetch не даёт поменять Host, поэтому запросы «на поддомен» через http.get
  const onHost = (path) =>
    new Promise((resolve, reject) => {
      http.get({ port, path, headers: { host: 'admin.example' } }, (r) => {
        let body = '';
        r.on('data', (c) => (body += c));
        r.on('end', () => resolve({ status: r.statusCode, headers: r.headers, body }));
      }).on('error', reject);
    });
  try {
    // Страница админки: на поддомене admin.… в корне и по пути /admin на любом адресе
    assert.match((await onHost('/')).body, /Админка · Comn Course/);
    let res;
    assert.match(await (await fetch(`${base}/admin`)).text(), /src="\/admin\/admin\.js\?v=[0-9a-f]{10}"/);
    assert.match(await (await fetch(`${base}/`)).text(), /<title>Comn Course<\/title>/, 'обычный адрес отдаёт мини-приложение');

    // Без входа API закрыт
    assert.equal((await fetch(`${base}/api/admin/stats`)).status, 401);
    // Не админ по /admin получает обычное приветствие, ссылки нет
    await msg(10, '/admin');
    assert.doesNotMatch(JSON.stringify(lastTo(10) || sent.filter((s) => s.body?.chat_id === 10).at(-1)), /login\?t=/);
    // Пользователь из приложения с initData, но не админ, не проходит
    const stranger = client(port, { id: 10, first_name: 'Маша' });
    assert.equal((await stranger('GET', '/api/admin/stats')).status, 401);

    await msg(999, '/admin', 2);
    const link = lastTo(999).reply_markup.inline_keyboard[0][0].url;
    assert.match(link, /^https:\/\/admin\.example\/login\?t=/);
    const t = new URL(link).searchParams.get('t');
    // Подделанная ссылка не пускает
    assert.equal((await onHost(`/login?t=${t.replace(/^999/, '998')}`)).headers.location, '/#expired');
    const login = await onHost(`/login?t=${t}`);
    assert.equal(login.status, 302);
    assert.equal(login.headers.location, '/');
    const cookie = login.headers['set-cookie'][0];
    assert.match(cookie, /cc_admin=.+; Path=\/; HttpOnly; SameSite=Strict; Max-Age=2592000; Secure/);
    // Ссылка одноразовая
    res = await fetch(`${base}/admin/login?t=${t}`, { redirect: 'manual' });
    assert.equal(res.headers.get('location'), '/admin/#expired');

    const jar = cookie.split(';')[0];
    const adm = async (method, path, body, extra = {}) => {
      const r = await fetch(`${base}/api/admin${path}`, { method, headers: { cookie: jar, 'x-admin': '1', 'content-type': 'application/json', ...extra }, body: body ? JSON.stringify(body) : undefined });
      return { status: r.status, data: await r.json() };
    };
    assert.equal((await adm('GET', '/me')).data.id, 999);

    // Данные: запрос, отклик, отзыв, жалоба, обращение, платёж
    const exec = client(port, { id: 20, first_name: 'Петя' });
    await exec('PUT', '/api/executor', { university: 'МГУ', subjects: ['Физика'] });
    const rq = (await stranger('POST', '/api/requests', { category: 'work', title: 'Решить на экзамене', subject: 'Физика' })).data;
    await exec('POST', `/api/requests/${rq.id}/responses`, { message: 'Помогу', price: 500 });
    deal(db, 10, 20);
    await stranger('POST', '/api/reviews', { target_id: 20, role: 'executor', rating: 1, text: 'Грубил' });
    await exec('POST', '/api/complaints', { target_id: 10, text: 'Просит помочь на экзамене' });
    await stranger('POST', '/api/support', { text: 'Верните звёзды', topic: 'payment' });
    db.prepare("INSERT INTO payments (user_id, product, stars, charge_id, status, created_at) VALUES (10, 'bump', 100, 'ch_adm', 'paid', ?)").run(Math.floor(Date.now() / 1000));

    const stats = (await adm('GET', '/stats')).data;
    assert.equal(stats.totals.users >= 2, true);
    assert.equal(stats.inbox.complaints, 1);
    assert.equal(stats.inbox.support, 1);
    assert.equal(stats.daily.users.length, 30);
    assert.equal(stats.daily.stars.at(-1), 100);

    assert.equal((await adm('GET', '/users?q=@test')).data.total, 0);
    assert.equal((await adm('GET', '/users?q=Маша')).data.items[0].id, 10);
    assert.equal((await adm('GET', '/users?filter=executors')).data.items[0].id, 20);
    // Несколько вузов: в списке «МГУ +1», в карточке полный список, в сводке считается каждый вуз
    await exec('PUT', '/api/executor', { universities: ['МГУ', 'МФТИ'], subjects: ['Физика'] });
    assert.equal((await adm('GET', '/users?filter=executors')).data.items[0].university, 'МГУ +1');
    assert.deepEqual((await adm('GET', '/users/20')).data.executor.universities, ['МГУ', 'МФТИ']);
    assert.deepEqual((await adm('GET', '/stats')).data.universities.map((x) => x.name).sort(), ['МГУ', 'МФТИ']);
    const card = (await adm('GET', '/users/10')).data;
    assert.equal(card.complaints_about.length, 1);
    assert.equal(card.support[0].text, 'Верните звёзды');
    assert.equal(card.payments[0].stars, 100);

    // Меняющие запросы только со страницы панели (заголовок x-admin)
    assert.equal((await adm('POST', `/requests/${rq.id}/remove`, {}, { 'x-admin': '' })).status, 403);
    // Снять запрос: закрыт, автору сообщение с причиной, сам открыть снова не может
    assert.equal((await adm('POST', `/requests/${rq.id}/remove`, { reason: 'Помощь на экзамене запрещена' })).status, 200);
    assert.match(lastTo(10).text, /Запрос снят с публикации[\s\S]*Помощь на экзамене запрещена/);
    assert.equal((await stranger('POST', `/api/requests/${rq.id}/reopen`)).status, 403);
    assert.equal((await adm('GET', '/requests?status=removed')).data.total, 1);
    await adm('POST', `/requests/${rq.id}/restore`);
    assert.equal(db.prepare('SELECT status FROM requests WHERE id = ?').get(rq.id).status, 'open');

    // Удалить отзыв
    const rv = (await adm('GET', '/reviews?rating=low')).data.items[0];
    assert.equal(rv.text, 'Грубил');
    await adm('DELETE', `/reviews/${rv.id}`);
    assert.equal((await adm('GET', '/reviews')).data.total, 0);

    // Ответить на обращение: уходит от бота, обращение больше не «без ответа»
    assert.equal((await adm('GET', '/support')).data.items[0].user_id, 10);
    assert.equal((await adm('POST', '/users/10/message', { text: 'Вернули' })).status, 200);
    assert.match(lastTo(10).text, /Ответ команды Comn Course[\s\S]*Вернули/);
    assert.equal((await adm('GET', '/support')).data.unanswered, 0);
    assert.equal((await adm('GET', '/support/10')).data.messages.length, 2);
    // Сообщение боту в чат тоже попадает во входящие
    await msg(20, 'Как поднять анкету?', 3);
    assert.equal((await adm('GET', '/support')).data.items[0].user_id, 20);

    // Возврат звёзд
    const pay = (await adm('GET', '/payments?q=10')).data.items[0];
    assert.equal((await adm('POST', `/payments/${pay.id}/refund`)).status, 200);
    assert.ok(sent.some((s) => s.method === 'refundStarPayment' && s.body.telegram_payment_charge_id === 'ch_adm'));
    assert.equal((await adm('POST', `/payments/${pay.id}/refund`)).status, 400, 'дважды не возвращаем');

    // Блокировка: жалоба разобрана, человек не может войти в приложение, админа заблокировать нельзя
    const c = (await adm('GET', '/complaints')).data.items[0];
    await adm('POST', '/users/10/ban', { banned: true, reason: 'экзамены' });
    await adm('POST', `/complaints/${c.id}/resolve`, { resolved: true });
    assert.equal((await adm('GET', '/complaints')).data.total, 0);
    assert.equal((await stranger('GET', '/api/me')).status, 403);
    assert.equal((await adm('GET', '/users/10')).data.user.ban_reason, 'экзамены');
    assert.equal((await adm('POST', '/users/999/ban', { banned: true })).status, 400);
    await adm('POST', '/users/10/ban', { banned: false });
    assert.equal((await stranger('GET', '/api/me')).status, 200);

    // Журнал действий
    const log = (await adm('GET', '/log')).data.items.map((r) => r.action);
    for (const a of ['login', 'remove_request', 'restore_request', 'delete_review', 'reply', 'refund', 'ban', 'unban', 'resolve_complaint']) assert.ok(log.includes(a), a);

    // «Выйти везде» обнуляет все сессии; админа убрали из ADMIN_IDS — доступ пропадает сразу
    await new Promise((r) => setTimeout(r, 1100));
    res = await fetch(`${base}/api/admin/logout`, { method: 'POST', headers: { cookie: jar, 'content-type': 'application/json' }, body: '{"all":true}' });
    assert.match(res.headers.get('set-cookie'), /Max-Age=0/);
    assert.equal((await adm('GET', '/me')).status, 401);
    cfg.adminIds = [];
    assert.equal((await adm('GET', '/me')).status, 401);
  } finally {
    server.close();
  }
});

test('админка: воронка заказчиков, исполнителей и запросов', async () => {
  const cfg = { ...config, devAuth: true };
  const { db, botHandler, server, port } = await setup({ cfg });
  const adm = async (path) => {
    const r = await fetch(`http://127.0.0.1:${port}/api/admin${path}`, { headers: { 'x-dev-admin': '999' } });
    return { status: r.status, data: await r.json() };
  };
  try {
    // Пришёл через бота и приложение не открыл
    await botHandler.handleUpdate({ update_id: 1, message: { message_id: 1, chat: { id: 5, type: 'private' }, from: { id: 5, first_name: 'Бот' }, text: '/start vk_test' } });
    assert.equal(db.prepare('SELECT app_opened_at FROM users WHERE id = 5').get().app_opened_at, null);
    // Открыл, но ничего не сделал
    const idle = client(port, { id: 6, first_name: 'Зашёл' });
    await idle('GET', '/api/me');
    assert.ok(db.prepare('SELECT app_opened_at FROM users WHERE id = 6').get().app_opened_at);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM activity_days WHERE user_id = 6').get().c, 1);
    await idle('GET', '/api/me');
    assert.equal(db.prepare('SELECT COUNT(*) c FROM activity_days WHERE user_id = 6').get().c, 1, 'один день пишется один раз');

    // Заказчик: запрос → отклик → «Написать» → закрыл, выбрав исполнителя → отзыв. Второй заказчик: запрос без откликов
    const cust = client(port, { id: 10, first_name: 'Маша' });
    const lonely = client(port, { id: 11, first_name: 'Оля' });
    const exec = client(port, { id: 20, first_name: 'Петя' });
    const exec2 = client(port, { id: 21, first_name: 'Вася' });
    await exec('PUT', '/api/executor', { university: 'МГУ', subjects: ['Физика'] });
    await exec2('PUT', '/api/executor', { university: 'МГУ', subjects: ['Физика'] });
    const rq = (await cust('POST', '/api/requests', { category: 'work', title: 'Контрольная', subject: 'Физика' })).data;
    const rq2 = (await lonely('POST', '/api/requests', { category: 'work', title: 'Курсовая', subject: 'Физика' })).data;
    db.prepare('UPDATE requests SET created_at = created_at - 2 * 86400 WHERE id = ?').run(rq2.id);
    await exec('POST', `/api/requests/${rq.id}/responses`, { message: 'Помогу', price: 500 });
    await cust('POST', '/api/contact', { user_id: 20, request_id: rq.id });
    await cust('POST', `/api/requests/${rq.id}/close`, { executor_id: 20 });
    await cust('POST', '/api/reviews', { target_id: 20, role: 'executor', rating: 5, text: 'Супер' });
    // Исполнителю 21 написали из каталога, без отклика и без запроса
    await idle('POST', '/api/contact', { user_id: 21 });

    assert.equal((await client(port, { id: 10, first_name: 'Маша' })('GET', '/api/admin/funnel')).status, 401);
    const f = (await adm('/funnel?period=7')).data;
    const counts = (steps) => Object.fromEntries(steps.map((s) => [s.key, s.count]));
    assert.equal(f.came, 6);
    assert.deepEqual(counts(f.customer), { came: 6, opened: 5, request: 2, response: 1, contact: 1, review: 1 });
    assert.deepEqual(counts(f.executor), { came: 6, opened: 5, profile: 2, responded: 1, contact: 1, review: 1 });
    assert.equal(f.side.direct, 1);
    assert.equal(f.side.exec_contacted_no_response, 1);
    assert.deepEqual(counts(f.requests.steps), { created: 2, response: 1, contact: 1, chosen: 1, review: 1 }, 'отзыв только после закрытия с выбранным исполнителем');
    assert.equal(f.requests.waiting, 1, 'запрос Оли висит без откликов больше суток');
    assert.equal(f.requests.within_day, 1);
    assert.equal(f.weeks.length, 8);
    assert.equal(f.weeks.at(-1).came, 6);
    assert.equal(f.weeks.at(-1).request, 2);
    assert.ok(f.sources.some((s) => s.id === 'tag:vk_test'));

    // Фильтр по источнику: только пришедшие по метке
    const vk = (await adm('/funnel?period=30&source=tag:vk_test')).data;
    assert.deepEqual(counts(vk.customer), { came: 1, opened: 0, request: 0, response: 0, contact: 0, review: 0 });
    assert.equal(vk.requests.total, 0);
    assert.equal((await adm('/funnel?source=nope')).status, 400);
  } finally {
    server.close();
  }
});

test('«Отклики»: мои запросы по последнему отклику, запросы без откликов тоже видны, закрытые внизу', async () => {
  const { db, server, port } = await setup();
  try {
    const cust = client(port, { id: 70, first_name: 'Заказчик' });
    const ex1 = client(port, { id: 71, first_name: 'Первый' });
    const ex2 = client(port, { id: 72, first_name: 'Второй' });
    for (const x of [ex1, ex2]) await x('PUT', '/api/executor', { university: 'МГУ', subjects: ['Физика'] });
    const mk = async (title) => { const d = (await cust('POST', '/api/requests', { category: 'work', title, subject: 'Физика' })).data; return d.id ?? d.request?.id; };
    const a = await mk('Запрос А'), b = await mk('Запрос Б'), c = await mk('Запрос В');
    db.prepare('UPDATE requests SET created_at = ? WHERE id = ?').run(1000, a);
    db.prepare('UPDATE requests SET created_at = ? WHERE id = ?').run(2000, b);
    db.prepare('UPDATE requests SET created_at = ? WHERE id = ?').run(3000, c);
    const inbox = async () => (await cust('GET', '/api/requests?scope=inbox')).data.items.map((x) => [x.id, x.responses_count]);
    assert.deepEqual(await inbox(), [[c, 0], [b, 0], [a, 0]], 'без откликов: по времени публикации');
    await ex1('POST', `/api/requests/${a}/responses`, { message: 'Помогу' });
    db.prepare('UPDATE responses SET created_at = 5000 WHERE request_id = ?').run(a);
    await ex2('POST', `/api/requests/${b}/responses`, { message: 'И я' });
    db.prepare('UPDATE responses SET created_at = 4000 WHERE request_id = ?').run(b);
    assert.deepEqual(await inbox(), [[a, 1], [b, 1], [c, 0]], 'наверху запрос с самым свежим откликом');
    await ex2('POST', `/api/requests/${c}/responses`, { message: 'Могу' });
    const items = (await cust('GET', '/api/requests?scope=inbox')).data.items;
    assert.equal(items[0].id, c, 'новый отклик поднимает запрос в топ');
    assert.equal(items[0].responses_new, 1);
    assert.ok(items[0].last_response_at > 5000);
    assert.equal((await ex1('GET', '/api/requests?scope=inbox')).data.items.length, 0, 'чужие запросы не видны');
    // Мои отклики: по времени моего отклика
    db.prepare('UPDATE responses SET created_at = 100 WHERE request_id = ? AND executor_id = 72').run(c);
    assert.deepEqual((await ex2('GET', '/api/requests?scope=responded')).data.items.map((x) => x.id), [b, c]);
    // Закрытые в обеих вкладках внизу, под открытыми, даже со свежим откликом; внутри групп порядок тот же
    const order = async () => (await inbox()).map(([id]) => id);
    assert.deepEqual(await order(), [a, b, c]);
    await cust('POST', `/api/requests/${a}/close`, {});
    assert.deepEqual(await order(), [b, c, a], 'закрытый запрос уходит вниз');
    await cust('POST', `/api/requests/${b}/close`, {});
    assert.deepEqual(await order(), [c, a, b], 'закрытые между собой тоже по последнему отклику');
    assert.deepEqual((await ex2('GET', '/api/requests?scope=responded')).data.items.map((x) => x.id), [c, b], 'в «Моих откликах» закрытый тоже внизу');
    // Кнопки «Мои запросы» в ленте больше нет: всё, что она показывала, есть тут, закрытые запросы тоже
    const ids = (list) => list.map((x) => x.id).sort((x, y) => x - y);
    assert.deepEqual(ids((await cust('GET', '/api/requests?scope=inbox')).data.items), ids((await cust('GET', '/api/requests?scope=mine')).data.items), 'те же запросы, что в «Моих запросах»');
  } finally {
    server.close();
  }
});

test('отклик можно отозвать, пока заказчик не выбрал тебя исполнителем', async () => {
  const { db, sent, server, port } = await setup();
  try {
    const cust = client(port, { id: 80, first_name: 'Заказчик' });
    const ex = client(port, { id: 81, first_name: 'Исполнитель' });
    const other = client(port, { id: 82, first_name: 'Чужой' });
    await ex('PUT', '/api/executor', { university: 'МГУ', subjects: ['Физика'] });
    const mk = async (title) => { const d = (await cust('POST', '/api/requests', { category: 'work', title, subject: 'Физика' })).data; return d.id ?? d.request?.id; };
    const a = await mk('Запрос А');
    await ex('POST', `/api/requests/${a}/responses`, { message: 'Помогу' });
    assert.equal((await other('DELETE', `/api/requests/${a}/responses`)).status, 404, 'чужой отклик не удалить');
    assert.equal((await ex('DELETE', `/api/requests/${a}/responses`)).status, 200);
    assert.equal((await cust('GET', `/api/requests/${a}`)).data.responses.length, 0, 'у заказчика отклик пропал');
    assert.equal((await ex('GET', '/api/requests?scope=responded')).data.items.length, 0, 'и из «Моих откликов»');
    const notes = () => sent.filter((m) => m.body?.chat_id === 80 && textOf(m).includes('Новый отклик')).length;
    assert.equal(notes(), 1);
    assert.equal((await ex('POST', `/api/requests/${a}/responses`, { message: 'Передумал' })).status, 200, 'можно откликнуться заново');
    assert.equal(notes(), 1, 'повторный отклик после отзыва не шлёт заказчику второе уведомление');
    // Отозванные считаются в суточный лимит
    for (let i = 0; i < 29; i++) db.prepare('INSERT INTO response_withdrawals (request_id, executor_id, response_created_at, created_at) VALUES (?, 81, ?, ?)').run(a, Math.floor(Date.now() / 1000), Math.floor(Date.now() / 1000));
    const b = await mk('Запрос Б');
    assert.equal((await ex('POST', `/api/requests/${b}/responses`, { message: 'Ещё' })).status, 429, 'лимит учитывает отозванные');
    db.prepare('DELETE FROM response_withdrawals WHERE executor_id = 81').run();
    // Выбран исполнителем: отозвать нельзя
    await cust('POST', `/api/requests/${a}/close`, { executor_id: 81 });
    assert.equal((await ex('DELETE', `/api/requests/${a}/responses`)).status, 400);
  } finally {
    server.close();
  }
});

test('запуск: плашка «собираем первых авторов» одна для всех, ссылка на общий чат', async () => {
  const { server, port } = await setup({ cfg: { ...config, launchBanner: true, communityUrl: 'https://t.me/comncourse_chat' } });
  try {
    const masha = client(port, { id: 10, first_name: 'Маша' });
    const petya = client(port, { id: 20, first_name: 'Петя' });
    const launch = { banner: true, community_url: 'https://t.me/comncourse_chat', invite_url: '' };
    assert.deepEqual((await masha('GET', '/api/me')).data.launch, launch);
    await petya('PUT', '/api/executor', { university: 'МГУ', subjects: ['Физика'] });
    assert.deepEqual((await petya('GET', '/api/me')).data.launch, launch, 'и у исполнителя та же');
  } finally {
    server.close();
  }
});

test('своего вуза у пользователя нет: вуз только у запроса и в анкете, новичок видит всё', async () => {
  const { db, sent, server, port } = await setup();
  try {
    const masha = client(port, { id: 10, first_name: 'Маша' });
    const petya = client(port, { id: 20, first_name: 'Петя' });
    const vasya = client(port, { id: 30, first_name: 'Вася' });
    const userUni = (id) => db.prepare('SELECT university FROM users WHERE id = ?').get(id).university;
    assert.equal((await masha('PUT', '/api/me', { university: 'МГУ' })).status, 404, 'свой вуз больше не сохраняется');
    assert.equal('university' in (await masha('GET', '/api/me')).data.user, false);

    // Анкета и запрос не записывают вуз человеку
    await petya('PUT', '/api/executor', { universities: ['МФТИ'], subjects: ['Физика'] });
    await vasya('PUT', '/api/executor', { universities: ['МГУ'], subjects: ['Физика'] });
    sent.length = 0;
    const anyUni = (await masha('POST', '/api/requests', { category: 'exam', title: 'Билеты', subject: 'Физика' })).data.id;
    assert.deepEqual(['20', '30'].filter((id) => sent.some((x) => String(x.body?.chat_id) === id)), ['20', '30'], 'без вуза пуш всем по предмету');
    const mgu = (await masha('POST', '/api/requests', { category: 'exam', title: 'Ещё билеты', subject: 'Физика', university: 'МГУ' })).data.id;
    assert.equal(userUni(10), null);
    assert.equal(userUni(20), null);
    assert.equal('university' in (await masha('GET', '/api/users/20')).data.user, false);

    // Каталог не подстраивается под вуз из запросов: у Маши тот же порядок, что у новичка
    const order = async (who) => (await who('GET', '/api/executors')).data.items.map((x) => x.user.id);
    assert.deepEqual(await order(masha), await order(client(port, { id: 40, first_name: 'Новичок' })));

    // Запрос без вуза адресован всем: виден и при фильтре по вузу, и при «Моих вузах» исполнителя
    let r = await petya('GET', '/api/requests?scope=feed&university=' + encodeURIComponent('МФТИ'));
    assert.deepEqual(r.data.items.map((x) => x.id), [anyUni]);
    r = await vasya('GET', '/api/requests?scope=feed&university=' + encodeURIComponent('МФТИ|МГУ'));
    assert.deepEqual(r.data.items.map((x) => x.id).sort(), [anyUni, mgu].sort());
    r = await vasya('GET', '/api/requests?scope=feed');
    assert.equal(r.data.items.length, 2, 'без фильтров видно всё');
  } finally {
    server.close();
  }
});

test('несколько вузов в анкете: каталог, пуши, «Мой вуз», старые анкеты', async () => {
  const { sent, server, port } = await setup();
  try {
    const customer = client(port, { id: 10, first_name: 'Маша' });
    const exec = client(port, { id: 20, first_name: 'Петя' });
    assert.equal((await exec('PUT', '/api/executor', { universities: [], subjects: ['Физика'] })).status, 400, 'хотя бы один вуз');
    assert.equal((await exec('PUT', '/api/executor', { universities: ['А', 'Б', 'В', 'Г', 'Д', 'Е'], subjects: ['Физика'] })).status, 400, 'не больше 5');
    let r = await exec('PUT', '/api/executor', { universities: ['НИУ ВШЭ', 'МФТИ', 'НИУ ВШЭ'], subjects: ['Физика'] });
    assert.equal(r.status, 200);
    assert.deepEqual(r.data.executor.universities, ['НИУ ВШЭ', 'МФТИ'], 'без повторов, порядок сохраняется');
    assert.equal(r.data.executor.university, 'НИУ ВШЭ', 'первый вуз основной');
    assert.equal((await exec('GET', '/api/me')).data.league.university, 'НИУ ВШЭ', 'лига по основному вузу');

    // Поиск исполнителей находит по любому вузу анкеты
    for (const uni of ['НИУ ВШЭ', 'МФТИ']) {
      r = await customer('GET', '/api/executors?university=' + encodeURIComponent(uni));
      assert.deepEqual(r.data.items.map((x) => x.user.id), [20], uni);
    }
    assert.equal((await customer('GET', '/api/executors?university=' + encodeURIComponent('МГУ'))).data.items.length, 0);

    // Пуш о новом запросе приходит из любого вуза анкеты
    sent.length = 0;
    await customer('POST', '/api/requests', { category: 'exam', title: 'Билеты', subject: 'Физика', university: 'МФТИ' });
    assert.ok(sent.some((s) => s.body?.chat_id === 20), 'запрос из второго вуза');
    sent.length = 0;
    await customer('POST', '/api/requests', { category: 'exam', title: 'Билеты', subject: 'Физика', university: 'МГУ' });
    assert.ok(!sent.some((s) => s.body?.chat_id === 20), 'чужой вуз');

    // «Мои вузы» в ленте: клиент шлёт все вузы анкеты через «|»
    r = await exec('GET', '/api/requests?scope=feed&university=' + encodeURIComponent('НИУ ВШЭ|МФТИ'));
    assert.deepEqual(r.data.items.map((x) => x.university), ['МФТИ']);

    // Старый клиент с одним university по-прежнему работает
    r = await exec('PUT', '/api/executor', { university: 'МГУ', subjects: ['Физика'] });
    assert.deepEqual(r.data.executor.universities, ['МГУ']);
  } finally {
    server.close();
  }
});

test('миграция: старые анкеты получают список из своего вуза', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const os = await import('node:os');
  const path = await import('node:path');
  const file = path.join(os.tmpdir(), `comn-unis-${process.pid}-${Date.now()}.db`);
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY, first_name TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL);
    CREATE TABLE executor_profiles (user_id INTEGER PRIMARY KEY, university TEXT NOT NULL, subjects TEXT NOT NULL DEFAULT '[]', work_types TEXT NOT NULL DEFAULT '[]',
      about TEXT NOT NULL DEFAULT '', price_from INTEGER, notify_new INTEGER NOT NULL DEFAULT 1, published_until INTEGER NOT NULL DEFAULT 0,
      bumped_until INTEGER NOT NULL DEFAULT 0, trial_used INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    INSERT INTO users (id, created_at, last_seen_at) VALUES (1, 0, 0), (2, 0, 0);
    INSERT INTO executor_profiles (user_id, university, created_at, updated_at) VALUES (1, 'НИУ ВШЭ', 0, 0), (2, '', 0, 0);`);
  old.close();
  const db = openDb(file);
  const rows = db.prepare('SELECT user_id, university, universities FROM executor_profiles ORDER BY user_id').all();
  assert.deepEqual(rows.map((r) => [r.university, JSON.parse(r.universities)]), [['НИУ ВШЭ', ['НИУ ВШЭ']], ['', []]]);
  db.close();
  openDb(file).close(); // повторный запуск ничего не ломает
  const fs = await import('node:fs');
  for (const f of [file, file + '-wal', file + '-shm']) fs.rmSync(f, { force: true });
});

test('виды работ: каждый в одном разделе, прежние названия становятся нынешними', async () => {
  const { CATEGORIES, WORK_TYPES, kindName, kindCategory } = await import('../src/catalog.js');
  assert.deepEqual(CATEGORIES.map((c) => c.title), ['Учёба и репетиторство', 'Помощь с экзаменом', 'Задания и поручения']);
  assert.equal(new Set(WORK_TYPES).size, WORK_TYPES.length, 'вид работы не повторяется в другом разделе');
  assert.ok(WORK_TYPES.every((k) => !k.includes('|')), 'через «|» виды работ стоят в фильтре');
  for (const c of CATEGORIES) {
    for (const k of [...c.types, c.other]) assert.deepEqual([kindCategory(k), kindName(k)], [c.id, k]);
    assert.equal(kindName('Другое', c.id), c.other);
  }
  const was = ['Решение задач', 'Контрольная', 'Лабораторная', 'Курсовая', 'Реферат или эссе', 'Диплом / ВКР', 'Чертёж', 'Код / программа', 'Презентация',
    'Разбор темы', 'Подготовка к экзамену', 'Репетиторство', 'Проверка работы'];
  assert.deepEqual(was.map((k) => `${kindCategory(kindName(k))}: ${kindName(k)}`), [
    'work: Решение задач', 'exam: Контрольная / тест', 'work: Лабораторная', 'work: Курсовая', 'work: Реферат / эссе', 'work: Диплом / ВКР', 'work: Чертёж',
    'work: Код / программа', 'work: Презентация', 'study: Объяснить тему', 'study: Подготовка к экзамену', 'study: Репетитор', 'study: Проверить работу',
  ]);
  assert.deepEqual([' эссе', 'отчет по практике', 'Набор текста', ''].map((k) => kindName(k)), ['Реферат / эссе', 'Отчёт по практике', 'Набор текста', '']);
});

test('виды работ: запрос стоит в разделе своего вида, «Другое» находит всё, чего нет в списке', async () => {
  const { server, port, sent } = await setup();
  try {
    const cust = client(port, { id: 1, first_name: 'Маша', username: 'masha' });
    const exec = client(port, { id: 2, first_name: 'Петя', username: 'petya' });
    await exec('PUT', '/api/executor', { university: 'НИУ ВШЭ', subjects: ['Физика'] });
    const mk = async (category, work_type, title) => {
      const { id } = (await cust('POST', '/api/requests', { category, work_type, title, subject: 'Физика' })).data;
      const r = (await cust('GET', `/api/requests/${id}`)).data.request;
      return [r.category, r.work_type];
    };
    assert.deepEqual(await mk('exam', 'Пересдача', 'пересдача'), ['exam', 'Пересдача']);
    assert.deepEqual(await mk('exam', 'Другое (экзамены)', 'допуск'), ['exam', 'Другое (экзамены)']);
    assert.deepEqual(await mk('study', 'Другое (учёба)', 'конспект'), ['study', 'Другое (учёба)']);
    // Страница, открытая до обновления: прежние названия, запрос без вида работы, свой вариант
    assert.deepEqual(await mk('work', 'Контрольная', 'контрольная'), ['exam', 'Контрольная / тест']);
    assert.deepEqual(await mk('exam', '', 'без вида'), ['exam', '']);
    assert.deepEqual(await mk('work', 'Набор текста', 'набор'), ['work', 'Набор текста']);

    const feed = async (params) => (await exec('GET', '/api/requests?' + new URLSearchParams({ scope: 'feed', ...params }))).data.items.map((r) => r.title).sort();
    assert.equal((await feed({})).length, 6);
    assert.deepEqual(await feed({ kinds: 'Пересдача' }), ['пересдача']);
    assert.deepEqual(await feed({ kinds: 'Другое (экзамены)' }), ['без вида', 'допуск']);
    assert.deepEqual(await feed({ kinds: 'Другое (учёба)' }), ['конспект']);
    assert.deepEqual(await feed({ kinds: 'Пересдача|Другое (задания)' }), ['набор', 'пересдача']);
    assert.deepEqual(await feed({ kinds: 'Экзамен' }), []);
    assert.deepEqual(await feed({ work_type: 'Контрольная' }), ['контрольная'], 'фильтр со страницы, открытой до обновления');
    assert.deepEqual(await feed({ category: 'exam' }), ['без вида', 'допуск', 'контрольная', 'пересдача']);
    assert.deepEqual(await feed({ category: 'work', work_type: 'Контрольная' }), ['контрольная'], 'прежний раздел не мешает найти вид работы');

    // Бот пишет исполнителю вид работы, а вместо «Другого» и пустого вида название раздела
    const push = (title) => textOf(sent.find((m) => m.body?.chat_id === 2 && textOf(m).includes(`<b>${title}</b>`)));
    assert.match(push('пересдача'), /Физика · Пересдача/);
    assert.match(push('допуск'), /Физика · Помощь с экзаменом/);
    assert.match(push('без вида'), /Физика · Помощь с экзаменом/);
    assert.match(push('набор'), /Физика · Набор текста/);
  } finally {
    server.close();
  }
});

test('виды работ: анкета хранит все отметки, каталог фильтрует по нескольким', async () => {
  const { server, port } = await setup();
  try {
    const { WORK_TYPES } = await import('../src/catalog.js');
    const save = async (id, work_types) => (await client(port, { id, first_name: 'Имя' + id, username: 'user' + id })('PUT', '/api/executor', { university: 'МГУ', subjects: ['Физика'], work_types })).data.executor.work_types;
    assert.deepEqual(await save(1, WORK_TYPES), WORK_TYPES, 'можно отметить все виды сразу');
    assert.deepEqual(await save(2, ['Разбор темы', 'Объяснить тему', 'Реферат или эссе', 'Набор текста']), ['Объяснить тему', 'Реферат / эссе', 'Набор текста']);
    assert.deepEqual(await save(3, ['Зачёт', 'Другое (экзамены)']), ['Зачёт', 'Другое (экзамены)']);
    assert.deepEqual(await save(4, []), []);
    const find = async (params) => (await client(port, { id: 9, first_name: 'Гость' })('GET', '/api/executors?' + new URLSearchParams(params))).data.items.map((x) => x.user.id).sort();
    assert.deepEqual(await find({}), [1, 2, 3, 4]);
    assert.deepEqual(await find({ kinds: 'Зачёт' }), [1, 3]);
    assert.deepEqual(await find({ kinds: 'Зачёт|Объяснить тему' }), [1, 2, 3]);
    assert.deepEqual(await find({ kinds: 'Другое (экзамены)' }), [1, 3]);
    assert.deepEqual(await find({ kinds: 'Другое (задания)' }), [1, 2], 'свой вариант из старой анкеты тоже «Другое»');
    assert.deepEqual(await find({ work_type: 'Разбор темы' }), [1, 2], 'фильтр со страницы, открытой до обновления');
  } finally {
    server.close();
  }
});

test('миграция: старые анкеты и запросы один раз переезжают в новые разделы, слова людей не меняются', async () => {
  const os = await import('node:os');
  const path = await import('node:path');
  const fs = await import('node:fs');
  const file = path.join(os.tmpdir(), `comn-kinds-${process.pid}-${Date.now()}.db`);
  let db = openDb(file);
  // База до обновления: переноса ещё не было, названия прежние
  db.exec(`DELETE FROM meta WHERE key = 'kinds_before';
    INSERT INTO users (id, created_at, last_seen_at) VALUES (1, 0, 0), (2, 0, 0), (3, 0, 0), (4, 0, 0);`);
  const profile = db.prepare("INSERT INTO executor_profiles (user_id, university, work_types, created_at, updated_at) VALUES (?, 'МГУ', ?, 5, 5)");
  profile.run(1, JSON.stringify(['Подготовка к экзамену', 'Контрольная', 'Разбор темы', 'эссе', 'Реферат или эссе', 'Набор текста']));
  profile.run(2, JSON.stringify(['Курсовая', 'Решение задач']));
  profile.run(3, '[]');
  profile.run(4, 'null');
  const request = db.prepare("INSERT INTO requests (customer_id, category, work_type, title, created_at) VALUES (1, ?, ?, 'x', 5)");
  for (const r of [['exam', 'Подготовка к экзамену'], ['work', 'Контрольная'], ['work', 'Проверка работы'], ['exam', 'Решение задач'], ['work', 'Курсовая'], ['exam', ''], ['study', 'Набор текста'], ['study', 'другое']]) request.run(...r);
  db.close();

  const rows = () => [
    db.prepare('SELECT category, work_type FROM requests ORDER BY id').all().map((r) => `${r.category}: ${r.work_type}`),
    db.prepare('SELECT work_types FROM executor_profiles ORDER BY user_id').all().map((p) => JSON.parse(p.work_types)),
  ];
  db = openDb(file);
  assert.deepEqual(rows(), [
    ['study: Подготовка к экзамену', 'exam: Контрольная / тест', 'study: Проверить работу', 'work: Решение задач', 'work: Курсовая', 'exam: ', 'study: Набор текста', 'study: Другое (учёба)'],
    [['Подготовка к экзамену', 'Контрольная / тест', 'Объяснить тему', 'Реферат / эссе', 'Набор текста'], ['Курсовая', 'Решение задач'], [], null],
  ]);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM requests WHERE updated_at IS NOT NULL').get().c, 0, 'запрос не помечается изменённым');
  assert.equal(db.prepare('SELECT SUM(updated_at) AS s FROM executor_profiles').get().s, 20, 'место анкеты в каталоге прежнее');
  // Что было, осталось в базе: по этой записи всё можно вернуть
  const before = JSON.parse(db.prepare("SELECT value FROM meta WHERE key = 'kinds_before'").get().value);
  assert.deepEqual(before.requests.map((r) => r.slice(1)), [['exam', 'Подготовка к экзамену'], ['work', 'Контрольная'], ['work', 'Проверка работы'], ['exam', 'Решение задач'], ['study', 'другое']]);
  assert.deepEqual(before.profiles.map((p) => p[0]), [1]);
  // Второй запуск ничего не трогает
  db.prepare("UPDATE requests SET work_type = 'Контрольная' WHERE id = 5").run();
  db.close();
  db = openDb(file);
  assert.equal(rows()[0][4], 'work: Контрольная');
  db.close();
  for (const f of [file, file + '-wal', file + '-shm']) fs.rmSync(f, { force: true });
});

test('отметки интерфейса на аккаунте: онбординг один раз, перенос со старого устройства, только известные ключи', async () => {
  const { server, port, db } = await setup();
  try {
    const masha = client(port, { id: 10, first_name: 'Маша' });
    assert.deepEqual((await masha('GET', '/api/me')).data.flags, {}, 'новый аккаунт: онбординг ещё не показан');
    let r = await masha('PUT', '/api/me/flags', { flags: { onboarded: true, hacked: true } });
    assert.deepEqual(r.data.flags, { onboarded: 1 });
    await masha('PUT', '/api/me/flags', { flags: { launchHidden: 1 } });
    assert.deepEqual((await masha('GET', '/api/me')).data.flags, { onboarded: 1, launchHidden: 1 });
    // Старый аккаунт: отметки с устройства переносятся один раз, legacy снимается
    db.prepare(`UPDATE users SET ui_flags = '{"legacy":1}' WHERE id = 10`).run();
    r = await masha('PUT', '/api/me/flags', { flags: { warned: 1 }, migrated: true });
    assert.deepEqual(r.data.flags, { warned: 1 });
    // Обнулённый аккаунт начинает с чистого листа
    db.prepare('DELETE FROM users WHERE id = 10').run();
    assert.deepEqual((await masha('GET', '/api/me')).data.flags, {});
  } finally {
    server.close();
  }
});

test('статус заказчика: лестница, средняя с одним знаком, без сделок и отзывов не растёт', async () => {
  const { customerLevel, CUSTOMER_LEVELS } = await import('../src/leagues.js');
  assert.deepEqual(CUSTOMER_LEVELS.map((l) => l.key), ['newbie', 'reliable', 'verified']);
  const key = (o) => customerLevel(o).key;
  assert.equal(key({}), 'newbie');
  assert.equal(key({ deals: 5, reviews: 0 }), 'newbie', 'без отзывов статус не растёт');
  assert.equal(key({ deals: 0, reviews: 4, avg: 5 }), 'newbie', 'без закрытых запросов тоже');
  assert.equal(key({ deals: 1, reviews: 1, avg: 4 }), 'reliable');
  assert.equal(key({ deals: 1, reviews: 1, avg: 3.9 }), 'newbie');
  assert.equal(key({ deals: 3, reviews: 3, avg: 4.46 }), 'verified', '4,46 показывается как 4,5 и проходит');
  assert.equal(key({ deals: 3, reviews: 3, avg: 4.44 }), 'reliable');
  assert.equal(key({ deals: 9, reviews: 9, avg: 3.5 }), 'newbie', 'упала средняя: статус опускается');
  const l = customerLevel({ deals: 2, reviews: 2, avg: 5 });
  assert.deepEqual([l.title, l.rank, l.avg, l.next], ['Надёжный', 1, 5, { key: 'verified', title: 'Проверенный', deals: 3, reviews: 3, avg: 4.5 }]);
  assert.equal(customerLevel({ deals: 3, reviews: 3, avg: 5 }).next, null);
});

test('статус заказчика: сделки и отзывы исполнителей, заблокированные не в счёт, значок виден у запроса', async () => {
  const { db, server, port } = await setup();
  try {
    const cust = client(port, { id: 60, first_name: 'Заказчик' });
    const [e1, e2, e3, e4] = [61, 62, 63, 64].map((id) => client(port, { id, first_name: 'Исп' + id }));
    for (const x of [e1, e2, e3, e4]) await x('PUT', '/api/executor', { university: 'МГУ', subjects: ['Физика'] });
    const level = async () => (await cust('GET', '/api/me')).data.customer_level;
    const newRequest = async (n) => {
      const r = (await cust('POST', '/api/requests', { category: 'work', title: 'Задача ' + n, subject: 'Физика' })).data;
      return r.id ?? r.request?.id;
    };
    // Сделка: исполнитель откликнулся, заказчик закрыл запрос и выбрал его, исполнитель оценил заказчика
    const deal = async (x, id, rating) => {
      const reqId = await newRequest(id);
      await x('POST', `/api/requests/${reqId}/responses`, { message: 'Помогу' });
      assert.equal((await cust('POST', `/api/requests/${reqId}/close`, { executor_id: id })).status, 200);
      if (rating) assert.equal((await x('POST', '/api/reviews', { target_id: 60, role: 'customer', rating, text: 'Отзыв ' + id })).status, 200);
    };

    let me = (await cust('GET', '/api/me')).data;
    assert.deepEqual([me.customer_level.key, me.customer_level.deals, me.customer_level.reviews, me.customer_level.avg], ['newbie', 0, 0, null]);
    assert.deepEqual(me.customer_levels.map((l) => l.key), ['newbie', 'reliable', 'verified']);
    assert.deepEqual(me.reviews, { executor: [], customer: [] });

    await deal(e1, 61, 5);
    let l = await level();
    assert.deepEqual([l.key, l.deals, l.reviews, l.avg, l.next.key], ['reliable', 1, 1, 5, 'verified']);
    assert.equal((await e1('GET', '/api/me')).data.stats.done, 1, 'у исполнителя закрыт с ним один запрос');

    // Закрыл без выбранного исполнителя: это не сделка
    const lone = await newRequest('без исполнителя');
    await cust('POST', `/api/requests/${lone}/close`, {});
    // Отклик и переписка ещё не сделка: оценить нельзя. Сделка без отзыва считается
    const open = await newRequest('открытый');
    await e2('POST', `/api/requests/${open}/responses`, { message: 'И я помогу' });
    assert.equal((await e2('POST', '/api/reviews', { target_id: 60, role: 'customer', rating: 5 })).status, 403);
    await deal(e2, 62, 0);
    await deal(e3, 63, 4);
    l = await level();
    assert.deepEqual([l.key, l.deals, l.reviews, l.avg], ['reliable', 3, 2, 4.5], 'для Проверенного не хватает третьего отзыва');

    // Четвёртая сделка, но оценка 1: средняя 3,3 ниже порога Надёжного, статус опускается до Новичка
    await deal(e4, 64, 1);
    l = await level();
    assert.deepEqual([l.key, l.deals, l.reviews, l.avg], ['newbie', 4, 3, 3.3]);
    // Исполнитель передумал и поставил 5: средняя 4,7, все условия Проверенного выполнены
    await e4('POST', '/api/reviews', { target_id: 60, role: 'customer', rating: 5 });
    l = await level();
    assert.deepEqual([l.key, l.deals, l.reviews, l.avg, l.next], ['verified', 4, 3, 4.7, null]);

    // Заблокированный исполнитель: ни его сделка, ни его отзыв не считаются
    db.prepare('UPDATE users SET is_banned = 1 WHERE id = 64').run();
    l = await level();
    assert.deepEqual([l.key, l.deals, l.reviews], ['reliable', 3, 2]);
    me = (await cust('GET', '/api/me')).data;
    // Список в профиле сходится с рейтингом рядом (отзыв заблокированного может удалить админ), статус его не считает
    assert.equal(me.reviews.customer.length, me.ratings.customer.count);
    assert.ok(me.reviews.customer.every((r) => r.rating >= 1 && 'text' in r && r.created_at > 0));

    // Статус виден в чужом профиле и исполнителю на экране запроса, рядом с заказчиком
    assert.equal((await e2('GET', '/api/users/60')).data.customer_level.key, 'reliable');
    const view = (await e2('GET', `/api/requests/${open}`)).data;
    assert.deepEqual([view.request.customer.level.key, view.request.customer.level.title], ['reliable', 'Надёжный']);
  } finally {
    server.close();
  }
});

test('анкета по контексту: «Написать» из анкеты заказчика записывается как обращение к заказчику, бот даёт ссылки в нужной роли', async () => {
  const { server, port, sent } = await setup();
  try {
    // У Лены есть анкета исполнителя, но Олег открыл её как заказчика (из её запроса) и пишет из этой анкеты
    const lena = client(port, { id: 70, first_name: 'Лена', username: 'lena' });
    const oleg = client(port, { id: 71, first_name: 'Олег', username: 'oleg' });
    await lena('PUT', '/api/executor', { university: 'НИУ ВШЭ', subjects: ['Физика'] });
    await oleg('PUT', '/api/executor', { university: 'НИУ ВШЭ', subjects: ['Химия'] });
    sent.length = 0;
    await oleg('POST', '/api/contact', { user_id: 70, as: 'customer' });
    let items = (await lena('GET', '/api/contacts')).data.items;
    assert.deepEqual(items.map((c) => [c.user.id, c.role]), [[71, 'customer']], 'Лене писали как заказчику');
    const toLena = sent.find((m) => m.method === 'sendMessage' && m.body.chat_id === 70);
    assert.equal(appUrl(toLena.body, 1), 'https://app.example/#user/71/executor', 'Олег для Лены исполнитель');

    // Без пометки обращение к человеку с анкетой идёт ему как исполнителю
    sent.length = 0;
    await lena('POST', '/api/contact', { user_id: 71 });
    items = (await oleg('GET', '/api/contacts')).data.items;
    assert.deepEqual(items.map((c) => [c.user.id, c.role]), [[70, 'executor']]);
    const toOleg = sent.find((m) => m.method === 'sendMessage' && m.body.chat_id === 71);
    assert.equal(appUrl(toOleg.body, 1), 'https://app.example/#user/70/customer', 'Лена для Олега заказчик');
  } finally {
    server.close();
  }
});

test('архив закрытых запросов: обе стороны сделки, оценки друг другу, заблокированные и удалённые анкеты', async () => {
  const { server, port, db } = await setup();
  try {
    const cust = client(port, { id: 80, first_name: 'Ира' });
    const ex = client(port, { id: 81, first_name: 'Гоша' });
    const ex2 = client(port, { id: 82, first_name: 'Дима' });
    await cust('GET', '/api/me');
    await ex('PUT', '/api/executor', { university: 'НИУ ВШЭ', subjects: ['Физика'] });
    await ex2('PUT', '/api/executor', { university: 'НИУ ВШЭ', subjects: ['Химия'] });
    // Открытый запрос и закрытый без выбранного исполнителя в архив не попадают
    await cust('POST', '/api/requests', { category: 'work', title: 'Открытый', subject: 'Физика' });
    db.prepare("INSERT INTO requests (customer_id, category, title, status, created_at, closed_at) VALUES (80, 'work', 'Без исполнителя', 'closed', 1, 1)").run();
    const older = deal(db, 80, 81, 3600);
    const newer = deal(db, 80, 82);
    db.prepare("UPDATE requests SET title = 'Лабораторная' WHERE id = ?").run(newer);

    let d = (await cust('GET', '/api/me/deals?role=customer')).data;
    assert.equal(d.role, 'customer');
    assert.deepEqual(d.items.map((x) => [x.request.id, x.request.title, x.user.id, x.can_rate, x.my_review, x.their_review]), [
      [newer, 'Лабораторная', 82, true, null, null],
      [older, 'Сделка', 81, true, null, null],
    ], 'свежие сверху, только с выбранным исполнителем');
    assert.ok(d.items[0].request.closed_at > 0 && d.items[0].rating.count === 0);
    assert.deepEqual((await ex('GET', '/api/me/deals?role=executor')).data.items.map((x) => [x.request.id, x.user.id, x.can_rate]), [[older, 80, true]]);
    assert.deepEqual((await ex('GET', '/api/me/deals?role=customer')).data.items, [], 'у Гоши как заказчика сделок нет');

    // Оценили друг друга: у каждого своя оценка и та, что поставили ему
    await cust('POST', '/api/reviews', { target_id: 81, role: 'executor', rating: 5, text: 'Спасибо' });
    await ex('POST', '/api/reviews', { target_id: 80, role: 'customer', rating: 4 });
    d = (await cust('GET', '/api/me/deals?role=customer')).data;
    assert.deepEqual([d.items[1].my_review, d.items[1].their_review], [{ rating: 5, text: 'Спасибо' }, { rating: 4, text: '' }]);
    assert.deepEqual(d.items[1].rating, { count: 1, avg: 5 }, 'рейтинг второго участника в его роли');
    const e = (await ex('GET', '/api/me/deals?role=executor')).data.items[0];
    assert.deepEqual([e.my_review, e.their_review], [{ rating: 4, text: '' }, { rating: 5, text: 'Спасибо' }]);

    // Анкету исполнителя удалили: сделка в архиве, но оценить его как исполнителя уже нельзя
    db.prepare('DELETE FROM executor_profiles WHERE user_id = 82').run();
    d = (await cust('GET', '/api/me/deals?role=customer')).data;
    assert.equal(d.items[0].can_rate, false);
    // Заблокированного в архиве нет, как и в счётчике на плитке
    db.prepare('UPDATE users SET is_banned = 1 WHERE id = 82').run();
    d = (await cust('GET', '/api/me/deals?role=customer')).data;
    assert.deepEqual(d.items.map((x) => x.user.id), [81]);
    assert.equal((await cust('GET', '/api/me')).data.stats.closed, 1);
  } finally {
    server.close();
  }
});

test('все отзывы: в профиле последние, на отдельной странице все, отзывы о заказчике видят только исполнители', async () => {
  const { server, port, db } = await setup();
  try {
    const ex = client(port, { id: 90, first_name: 'Рита' });
    await ex('PUT', '/api/executor', { university: 'НИУ ВШЭ', subjects: ['Физика'] });
    // Шесть заказчиков, у каждого сделка с Ритой и отзыв о ней; Рита оценила первого как заказчика
    for (let i = 1; i <= 6; i++) {
      const c = client(port, { id: 90 + i, first_name: 'Заказчик ' + i });
      await c('GET', '/api/me');
      deal(db, 90 + i, 90);
      await c('POST', '/api/reviews', { target_id: 90, role: 'executor', rating: i === 1 ? 3 : 5, text: 'Отзыв ' + i });
    }
    await ex('POST', '/api/reviews', { target_id: 91, role: 'customer', rating: 5, text: 'Всё понятно' });

    assert.equal((await ex('GET', '/api/me')).data.reviews.executor.length, 3, 'в своём профиле последние три');
    const viewer = client(port, { id: 91, first_name: 'Заказчик 1' });
    assert.equal((await viewer('GET', '/api/users/90')).data.reviews.executor.length, 4, 'в анкете на один больше: свой отзыв стоит в плашке');
    let r = (await viewer('GET', '/api/users/90/reviews?role=executor')).data;
    assert.deepEqual([r.role, r.is_me, r.user.id, r.rating.count, r.items.length], ['executor', false, 90, 6, 6]);
    assert.deepEqual(r.items.map((x) => x.text), ['Отзыв 6', 'Отзыв 5', 'Отзыв 4', 'Отзыв 3', 'Отзыв 2', 'Отзыв 1'], 'свежие сверху');

    // Отзывы о заказчике: исполнитель и сам заказчик видят, другой заказчик нет
    assert.equal((await ex('GET', '/api/users/91/reviews?role=customer')).data.items.length, 1);
    r = (await viewer('GET', '/api/users/91/reviews?role=customer')).data;
    assert.deepEqual([r.is_me, r.items.length, r.rating.count], [true, 1, 1]);
    const other = client(port, { id: 92, first_name: 'Заказчик 2' });
    r = (await other('GET', '/api/users/91/reviews?role=customer')).data;
    assert.deepEqual([r.items, r.rating.count], [null, 1], 'число видно, тексты нет');
    // У кого нет анкеты исполнителя, отзывов об исполнителе нет
    assert.deepEqual((await ex('GET', '/api/users/91/reviews?role=executor')).data.items, []);
    assert.equal((await ex('GET', '/api/users/12345/reviews?role=executor')).status, 404);
  } finally {
    server.close();
  }
});

test('закрытая личка: анкету и запрос не опубликовать, пока чат не открыть; бот предупреждает один раз', async () => {
  const chats = {
    50: { id: 50, first_name: 'Аня', has_private_forwards: true }, // нет юзернейма, ссылка на аккаунт закрыта
    51: { id: 51, first_name: 'Боря', username: 'borya', has_private_forwards: true }, // юзернейм есть: чат открывается
    52: { id: 52, first_name: 'Вера' }, // ссылка на аккаунт открыта
  };
  const { db, sent, app, server, port } = await setup({ chats });
  const msgsTo = (id) => sent.filter((m) => m.method === 'sendMessage' && m.body.chat_id === id);
  const warnsTo = (id) => msgsTo(id).filter((m) => /Тебе не смогут написать/.test(m.body.text));
  const asks = (id) => sent.filter((m) => m.method === 'getChat' && m.body.chat_id === id).length;
  const stale = (id, ago = 3600) => db.prepare('UPDATE users SET privacy_checked_at = ? WHERE id = ?').run(Math.floor(Date.now() / 1000) - ago, id);
  const count = (sql) => db.prepare(sql).get().c;
  // Аня открыла приложение минуту назад: данные запуска с тех пор не меняются
  const launched = String(Math.floor(Date.now() / 1000) - 60);
  const form = { universities: ['МГУ'], subjects: ['Физика'] };
  const req = { category: 'work', title: 'Разобрать билеты', subject: 'Физика' };
  try {
    const anya = client(port, { id: 50, first_name: 'Аня' }, { auth_date: launched });
    const borya = client(port, { id: 51, first_name: 'Боря', username: 'borya' });
    const vera = client(port, { id: 52, first_name: 'Вера' });

    // Аня открыла приложение: сверка с Telegram нашла закрытую личку, бот прислал инструкцию
    await anya('GET', '/api/me');
    await app.profilesIdle();
    assert.equal(warnsTo(50).length, 1);
    const warn = warnsTo(50)[0].body;
    assert.match(warn.text, /Пока это так, анкету и запрос не опубликовать/);
    assert.match(warn.text, /Настройки → Имя пользователя/);
    assert.match(warn.text, /Настройки → Конфиденциальность → Пересылка сообщений → «Все»/);
    assert.equal(appUrl(warn), 'https://app.example/#privacy');

    // Перед формой анкеты или запроса приложение спрашивает, откроется ли чат: закрытую личку сверяем с Telegram заново
    stale(50, 10);
    const c0 = asks(50);
    assert.equal((await anya('GET', '/api/me/chat')).data.user.can_open_chat, false);
    assert.equal(asks(50), c0 + 1);

    // Анкету не опубликовать и в обход формы: 409 с code chat_closed, анкеты нет. Запрос тоже. Второй раз бот не пишет
    let r = await anya('PUT', '/api/executor', form);
    assert.deepEqual([r.status, r.data.code, r.data.user.can_open_chat], [409, 'chat_closed', false]);
    assert.match(r.data.error, /^Анкету не опубликовать, пока тебе не смогут написать/);
    r = await anya('POST', '/api/requests', req);
    assert.deepEqual([r.status, r.data.code], [409, 'chat_closed']);
    assert.match(r.data.error, /^Запрос не опубликовать/);
    assert.equal(count('SELECT COUNT(*) AS c FROM executor_profiles WHERE user_id = 50'), 0);
    assert.equal(count('SELECT COUNT(*) AS c FROM requests WHERE customer_id = 50'), 0);
    assert.equal(warnsTo(50).length, 1);

    // С юзернеймом или открытой ссылкой на аккаунт публикуется как раньше, и бот молчит
    assert.equal((await borya('PUT', '/api/executor', form)).status, 200);
    assert.equal((await vera('POST', '/api/requests', req)).status, 200);
    await app.profilesIdle();
    assert.equal(warnsTo(51).length + warnsTo(52).length, 0);
    // Открытую личку, сверенную недавно, перед формой Telegram не спрашиваем
    const vAsks = asks(52);
    assert.equal((await vera('GET', '/api/me/chat')).data.user.can_open_chat, true);
    assert.equal(asks(52), vAsks);

    // Вера нажала «Написать» Ане: Ане «начни разговор» и под ним «Как открыть личку»
    await vera('POST', '/api/contact', { user_id: 50 });
    const rows = msgsTo(50).at(-1).body.reply_markup.inline_keyboard;
    assert.deepEqual([rows.at(-1)[0].text, rows.at(-1)[0].web_app.url], ['Как открыть личку', 'https://app.example/#privacy']);
    // У Бори юзернейм: такой кнопки нет
    await vera('POST', '/api/contact', { user_id: 51 });
    assert.ok(!JSON.stringify(msgsTo(51)).includes('#privacy'));

    // «Проверить», пока Аня ничего не поменяла: закрыто. Чаще раза в 3 секунды Telegram не спрашиваем
    stale(50);
    const before = asks(50);
    assert.equal((await anya('POST', '/api/me/recheck')).data.user.can_open_chat, false);
    assert.equal((await anya('POST', '/api/me/recheck')).data.user.can_open_chat, false);
    assert.equal(asks(50), before + 1);

    // Закрытую личку сверяем раз в минуту, остальных раз в 10 минут
    stale(50, 120);
    stale(52, 120);
    const [a0, v0] = [asks(50), asks(52)];
    await anya('GET', '/api/me');
    await vera('GET', '/api/me');
    await app.profilesIdle();
    assert.deepEqual([asks(50) - a0, asks(52) - v0], [1, 0]);

    // Аня задала юзернейм: ни перезаходить, ни писать боту не нужно, следующая же проверка его видит
    chats[50] = { ...chats[50], username: 'anya_k' };
    stale(50, 10);
    r = (await anya('GET', '/api/me/chat')).data.user;
    assert.deepEqual([r.can_open_chat, r.username], [true, 'anya_k']);
    // и анкета с запросом публикуются
    r = await anya('PUT', '/api/executor', form);
    assert.deepEqual([r.status, r.data.executor.subjects[0], r.data.user.can_open_chat], [200, 'Физика', true]);
    r = await anya('POST', '/api/requests', req);
    assert.equal(r.status, 200);
    const reqId = r.data.id;
    // Приложение всё присылает данные запуска без юзернейма, но они старше сверки и его не стирают
    r = (await anya('GET', '/api/me')).data.user;
    assert.deepEqual([r.can_open_chat, r.username], [true, 'anya_k']);
    assert.equal((await vera('GET', '/api/users/50')).data.user.can_open_chat, true);

    // Юзернейм убрала снова: правку анкеты и скрытие пускаем, а вернуть анкету в каталог и открыть запрос снова нельзя
    chats[50] = { id: 50, first_name: 'Аня', has_private_forwards: true };
    stale(50);
    assert.equal((await anya('PUT', '/api/executor', { ...form, about: 'Физика 1 курса' })).status, 200);
    assert.equal((await anya('PUT', '/api/executor/visibility', { hidden: true })).status, 200);
    r = await anya('PUT', '/api/executor/visibility', { hidden: false });
    assert.deepEqual([r.status, r.data.code], [409, 'chat_closed']);
    assert.equal(count('SELECT is_hidden AS c FROM executor_profiles WHERE user_id = 50'), 1);
    assert.equal((await anya('POST', `/api/requests/${reqId}/close`, {})).status, 200);
    r = await anya('POST', `/api/requests/${reqId}/reopen`);
    assert.deepEqual([r.status, r.data.code], [409, 'chat_closed']);
    assert.equal(db.prepare('SELECT status FROM requests WHERE id = ?').get(reqId).status, 'closed');
    // Предупреждение бот уже присылал: не повторяет
    assert.equal(warnsTo(50).length, 1);

    // Перезапуск приложения со свежими данными берёт их
    const relaunched = client(port, { id: 50, first_name: 'Анна', username: 'anna_k' }, { auth_date: String(Math.floor(Date.now() / 1000) + 5) });
    r = (await relaunched('GET', '/api/me')).data.user;
    assert.deepEqual([r.name, r.username], ['Анна', 'anna_k']);
  } finally {
    server.close();
  }
});

test('закрытая личка: шторка и запрет только без юзернейма и с закрытой ссылкой на аккаунт, остальных не держим', async () => {
  const chats = {
    70: { id: 70, first_name: 'Юля', username: 'yulia', has_private_forwards: true }, // юзернейм есть, ссылка закрыта
    71: { id: 71, first_name: 'Зоя' }, // юзернейма нет, ссылка открыта: has_private_forwards не приходит
    72: { id: 72, first_name: 'Ира', has_private_forwards: false }, // юзернейма нет, ссылка открыта явно
    // 73: Telegram его не отдаёт (бота не запускал): так и не сверили
    74: { id: 74, first_name: 'Кира', has_private_forwards: true }, // нет юзернейма и ссылка закрыта: держим только его
    75: { id: 75, first_name: 'Лена', has_private_forwards: true }, // только что задала юзернейм, а getChat ещё отдаёт прежнее
  };
  // 76: Telegram отвечает дольше 2,5 секунды: ждать его не заставляем, решаем по базе
  Object.defineProperty(chats, 76, { enumerable: true, get: () => new Promise((ok) => setTimeout(() => ok({ id: 76, first_name: 'Маша', has_private_forwards: true }), 2800)) });
  const { db, sent, app, server, port } = await setup({ chats });
  const warnsTo = (id) => sent.filter((m) => m.method === 'sendMessage' && m.body.chat_id === id && /Тебе не смогут написать/.test(m.body.text)).length;
  const stale = (id, ago = 3600) => db.prepare('UPDATE users SET privacy_checked_at = ? WHERE id = ?').run(Math.floor(Date.now() / 1000) - ago, id);
  const form = { universities: ['МГУ'], subjects: ['Физика'] };
  const req = { category: 'work', title: 'Разобрать билеты', subject: 'Физика' };
  const who = {
    70: client(port, { id: 70, first_name: 'Юля', username: 'yulia' }),
    71: client(port, { id: 71, first_name: 'Зоя' }),
    72: client(port, { id: 72, first_name: 'Ира' }),
    73: client(port, { id: 73, first_name: 'Оля' }),
    74: client(port, { id: 74, first_name: 'Кира' }),
    75: client(port, { id: 75, first_name: 'Лена', username: 'lena_new' }),
  };
  try {
    // Все открыли приложение, сверка с Telegram прошла
    for (const c of Object.values(who)) await c('GET', '/api/me');
    await app.profilesIdle();
    const open = async (id) => (await who[id]('GET', '/api/me/chat')).data.user.can_open_chat;
    assert.deepEqual([70, 71, 72, 73, 75].map((id) => db.prepare('SELECT private_forwards AS p FROM users WHERE id = ?').get(id).p), [1, 0, 0, null, 1]);

    // Перед формой: чат открывается у всех, кроме Киры
    for (const id of [70, 71, 72, 73, 74, 75]) stale(id);
    assert.deepEqual(await Promise.all([70, 71, 72, 73, 74, 75].map(open)), [true, true, true, true, false, true]);
    // С юзернеймом Telegram перед формой не ждём, даже если он медлит и отдаёт прежние данные без юзернейма
    Object.defineProperty(chats, 70, { enumerable: true, configurable: true, get: () => new Promise((ok) => setTimeout(() => ok({ id: 70, first_name: 'Юля', has_private_forwards: true }), 1500)) });
    stale(70);
    const t1 = Date.now();
    assert.equal(await open(70), true);
    assert.ok(Date.now() - t1 < 1000, 'с юзернеймом Telegram не ждём');
    // Фоновая сверка стёрла юзернейм в базе, но приложение открыто с ним: по-прежнему пускаем
    await app.profilesIdle();
    assert.equal(db.prepare('SELECT username FROM users WHERE id = 70').get().username, null);
    assert.equal(await open(70), true);

    // Публикация: анкета и запрос проходят у всех, кроме Киры
    for (const id of [70, 71, 72, 73, 75]) {
      assert.equal((await who[id]('PUT', '/api/executor', form)).status, 200, `анкета ${id}`);
      assert.equal((await who[id]('POST', '/api/requests', req)).status, 200, `запрос ${id}`);
    }
    assert.equal((await who[74]('PUT', '/api/executor', form)).status, 409);
    assert.equal((await who[74]('POST', '/api/requests', req)).status, 409);

    // Лена: getChat пока не видит её юзернейм, но приложение открыто уже с ним. Её не держат, «Проверить» и профиль
    // показывают, что чат открывается, и бот не пишет ей «Тебе не смогут написать»
    let r = (await who[75]('GET', '/api/me')).data.user;
    assert.deepEqual([r.can_open_chat, r.has_username, r.username], [true, true, 'lena_new']);
    assert.equal((await who[75]('POST', '/api/me/recheck')).data.user.can_open_chat, true);

    // Бот предупредил только Киру
    await app.profilesIdle();
    assert.deepEqual([70, 71, 72, 73, 74, 75].map(warnsTo), [0, 0, 0, 0, 1, 0]);

    // Маша: Telegram медлит. Первую публикацию не держим, а когда он ответил, что личка закрыта, бот предупреждает
    const masha = client(port, { id: 76, first_name: 'Маша' });
    const t0 = Date.now();
    assert.equal((await masha('POST', '/api/requests', req)).status, 200);
    assert.ok(Date.now() - t0 < 2800, 'не ждём Telegram дольше 2,5 секунды');
    await app.profilesIdle();
    assert.equal(db.prepare('SELECT private_forwards AS p FROM users WHERE id = 76').get().p, 1);
    assert.equal(warnsTo(76), 1);
  } finally {
    server.close();
  }
});

test('закрытая личка: тех, кто был таким ещё до правила, бот предупреждает сам и один раз', async () => {
  const chats = {
    60: { id: 60, first_name: 'Гоша', has_private_forwards: true }, // так и не открыл
    61: { id: 61, first_name: 'Дина', username: 'dina', has_private_forwards: true }, // по базе закрыта, а юзернейм уже задала
  };
  const { db, sent, app, server } = await setup({ chats });
  const t = Math.floor(Date.now() / 1000);
  const add = (id, checkedAgo, { username = null, banned = 0 } = {}) =>
    db.prepare(`INSERT INTO users (id, first_name, username, private_forwards, privacy_checked_at, is_banned, created_at, last_seen_at)
      VALUES (?, 'X', ?, 1, ?, ?, ?, ?)`).run(id, username, t - checkedAgo, banned, t - 86400, t - 86400);
  add(60, 7200);
  add(61, 7200);
  add(62, 600); // сверяли 10 минут назад: предупреждаем без новой сверки
  add(63, 7200, { username: 'zhenya' }); // юзернейм есть, чат открывается
  add(64, 7200, { banned: 1 }); // заблокирован
  db.prepare(`INSERT INTO executor_profiles (user_id, university, universities, subjects, created_at, updated_at)
    VALUES (60, 'МГУ', '["МГУ"]', '["Физика"]', ?, ?)`).run(t, t);
  const warnsTo = (id) => sent.filter((m) => m.method === 'sendMessage' && m.body.chat_id === id && /Тебе не смогут написать/.test(m.body.text)).length;
  const asks = (id) => sent.filter((m) => m.method === 'getChat' && m.body.chat_id === id).length;
  try {
    assert.equal(await app.warnClosedChats(), 3);
    assert.deepEqual([60, 61, 62, 63, 64].map(warnsTo), [1, 0, 1, 0, 0]);
    assert.deepEqual([60, 61, 62].map(asks), [1, 1, 0]);
    const text = (id) => sent.find((m) => m.method === 'sendMessage' && m.body.chat_id === id).body.text;
    assert.match(text(60), /Твоя анкета в каталоге, но заказчики не смогут тебе написать/);
    assert.match(text(62), /Пока это так, анкету и запрос не опубликовать/);
    // Второй проход никого не трогает: предупреждённым не повторяем, а у Дины теперь юзернейм
    assert.equal(await app.warnClosedChats(), 0);
    assert.deepEqual([60, 61, 62].map(warnsTo), [1, 0, 1]);
  } finally {
    server.close();
  }
});

test('срок: дата из старой записи словами', () => {
  const dec18 = Date.parse('2026-12-18T09:00:00Z') / 1000;
  assert.equal(parseDeadlineText('20 декабря', dec18), '2026-12-20');
  assert.equal(parseDeadlineText('сегодня, 18 декабря', dec18), '2026-12-18');
  assert.equal(parseDeadlineText('5 января', dec18), '2027-01-05', 'без года: ближайшая такая дата после публикации');
  assert.equal(parseDeadlineText('5 января 2028', dec18), '2028-01-05');
  assert.equal(parseDeadlineText('до пятницы', dec18), null);
  assert.equal(parseDeadlineText('31 февраля', dec18), null);
  assert.equal(fmtDate('2026-12-20', '2026-12-18'), '20 декабря');
  assert.equal(fmtDate('2027-01-05', '2026-12-18'), '5 января 2027');
});

test('срок запроса: обязателен, после него запрос уходит из ленты, бот спрашивает, как всё сложилось', async () => {
  const { db, sent, app, botHandler, server, port } = await setup();
  try {
    const masha = client(port, { id: 10, first_name: 'Маша', username: 'masha' });
    const petya = client(port, { id: 20, first_name: 'Петя', username: 'petya' });
    const olya = client(port, { id: 30, first_name: 'Оля', username: 'olya' });
    await petya('PUT', '/api/executor', { university: 'НИУ ВШЭ', subjects: ['Физика'] });
    await olya('PUT', '/api/executor', { university: 'МФТИ', subjects: ['Физика'] });
    const day = { hour: 12 };
    const base = { category: 'work', title: 'Задачи по физике', subject: 'Физика' };

    // Без срока, в прошлом и дальше трёх месяцев не опубликовать
    let r = await masha('POST', '/api/requests', { ...base, deadline_date: '' });
    assert.equal(r.status, 400);
    assert.match(r.data.error, /Выбери срок/);
    assert.equal((await masha('POST', '/api/requests', { ...base, deadline_date: addDays(mskDate(), -1) })).status, 400);
    assert.equal((await masha('POST', '/api/requests', { ...base, deadline_date: addDays(mskDate(), 93) })).status, 400);
    assert.equal((await masha('POST', '/api/requests', { ...base, deadline_date: '2026-02-30' })).status, 400);
    // Старое приложение присылает срок словами: тоже годится
    r = await masha('POST', '/api/requests', { ...base, deadline: fmtDate(addDays(mskDate(), 2)) });
    assert.equal(r.status, 200);
    assert.equal((await masha('GET', `/api/requests/${r.data.id}`)).data.request.deadline_date, addDays(mskDate(), 2));

    sent.length = 0;
    const id = (await masha('POST', '/api/requests', { ...base, deadline_date: inDays(3) })).data.id;
    r = await masha('GET', `/api/requests/${id}`);
    assert.equal(r.data.request.deadline_date, inDays(3));
    assert.equal(r.data.request.deadline, fmtDate(inDays(3)));
    assert.match(textOf(sent.find((s) => s.body?.chat_id === 20)), new RegExp(`срок: до ${fmtDate(inDays(3))}`), 'срок в уведомлении исполнителю');
    await petya('POST', `/api/requests/${id}/responses`, { message: 'Решу', price: 1500 });
    await masha('POST', '/api/contact', { user_id: 30, request_id: id });

    // Срок прошёл: запрос уходит из ленты, откликнуться нельзя
    db.prepare('UPDATE requests SET deadline_date = ? WHERE id = ?').run(addDays(mskDate(), -1), id);
    sent.length = 0;
    assert.equal(app.tick({ hour: 23 }), 0, 'ночью из ленты убирает, но не пишет');
    assert.equal(db.prepare('SELECT status FROM requests WHERE id = ?').get(id).status, 'expired');
    assert.ok(!(await olya('GET', '/api/requests')).data.items.some((x) => x.id === id), 'в ленте его нет');
    r = await olya('POST', `/api/requests/${id}/responses`, { message: 'Я!' });
    assert.equal(r.status, 400);
    assert.match(r.data.error, /Срок по запросу вышел/);
    r = await masha('GET', `/api/requests/${id}`);
    assert.equal(r.data.request.status, 'expired');
    assert.ok(r.data.request.expired_at);

    // Днём один вопрос с кнопками прямо в чате
    assert.equal(app.tick(day), 1);
    const ask = sent.find((s) => s.method === 'sendMessage' && s.body.chat_id === 10).body;
    assert.match(ask.text, /Срок по запросу вышел<\/b>\n\n«Задачи по физике», срок был .+\. Запрос убран из ленты/);
    const kb = ask.reply_markup.inline_keyboard;
    assert.deepEqual(kb.map((row) => row.map((b) => b.callback_data)), [[`dl:${id}:deal`], [`dl:${id}:more`, `dl:${id}:no`]]);
    assert.equal(app.tick(day), 0, 'второй раз не спрашиваем');

    const press = async (from, data) => {
      sent.length = 0;
      await botHandler.handleUpdate({ update_id: 1, callback_query: { id: 'cq', from: { id: from, first_name: 'X' }, data, message: { message_id: 77, chat: { id: from } } } });
      return { answer: sent.find((s) => s.method === 'answerCallbackQuery')?.body, edit: sent.find((s) => s.method === 'editMessageText')?.body };
    };
    // Чужой человек кнопкой ничего не сделает
    let p = await press(30, `dl:${id}:no`);
    assert.equal(p.answer.text, 'Запрос не найден');
    assert.equal(p.edit, undefined);
    assert.equal(db.prepare('SELECT status FROM requests WHERE id = ?').get(id).status, 'expired');

    // «Договорились» → кто откликнулся и кому писали
    p = await press(10, `dl:${id}:deal`);
    assert.match(p.edit.text, /С кем договорились\?/);
    assert.equal(p.edit.message_id, 77, 'то же сообщение меняется на месте');
    const names = p.edit.reply_markup.inline_keyboard.map((row) => row[0].text);
    assert.deepEqual(names, ['Петя · 1\u00a0500 ₽', 'Оля', 'С кем-то не отсюда', '← Назад']);
    assert.equal((await press(10, `dl:${id}:w:999`)).answer.text, 'Этот человек не связан с запросом');
    p = await press(10, `dl:${id}:w:20`);
    assert.match(p.edit.text, /Запрос закрыт<\/b>\n\nИсполнитель: <a href="tg:\/\/user\?id=20">Петя<\/a>/);
    assert.equal(p.edit.reply_markup.inline_keyboard[0][0].web_app.url, 'https://app.example/#user/20/review/executor');
    assert.match(textOf(sent.find((s) => s.method === 'sendMessage' && s.body.chat_id === 20)), /Тебя выбрали исполнителем/);
    const closed = db.prepare('SELECT status, chosen_executor_id FROM requests WHERE id = ?').get(id);
    assert.deepEqual({ ...closed }, { status: 'closed', chosen_executor_id: 20 });
    assert.equal((await masha('POST', '/api/reviews', { target_id: 20, role: 'executor', rating: 5 })).status, 200, 'сделка есть: можно оценить');
    // Старое сообщение после закрытия ничего не ломает
    assert.equal((await press(10, `dl:${id}:more`)).answer.text, 'Запрос уже закрыт');

    // «Ещё нужен» → +неделя: запрос снова в ленте с новым сроком
    const id2 = (await masha('POST', '/api/requests', { ...base, title: 'Лабы', deadline_date: inDays(1) })).data.id;
    db.prepare("UPDATE requests SET deadline_date = ?, status = 'expired', expired_at = 1 WHERE id = ?").run(addDays(mskDate(), -2), id2);
    p = await press(10, `dl:${id2}:deal`);
    assert.deepEqual(p.edit.reply_markup.inline_keyboard.map((row) => row[0].text), ['С кем-то не отсюда', '← Назад'], 'откликов нет: только «не отсюда»');
    p = await press(10, `dl:${id2}:more`);
    assert.deepEqual(p.edit.reply_markup.inline_keyboard[0].map((b) => b.callback_data), [`dl:${id2}:x:3`, `dl:${id2}:x:7`, `dl:${id2}:x:14`]);
    assert.equal(p.edit.reply_markup.inline_keyboard[1][0].web_app.url, `https://app.example/#request/${id2}/edit`);
    p = await press(10, `dl:${id2}:x:7`);
    assert.match(p.edit.text, new RegExp(`Новый срок: ${fmtDate(inDays(7))}`));
    let row = db.prepare('SELECT * FROM requests WHERE id = ?').get(id2);
    assert.equal(row.status, 'open');
    assert.equal(row.deadline_date, inDays(7));
    assert.equal(row.deadline_asked, 0, 'после нового срока спросим снова');
    assert.ok((await olya('GET', '/api/requests')).data.items.some((x) => x.id === id2), 'снова в ленте');
    // «Уже не нужен»
    db.prepare("UPDATE requests SET status = 'expired' WHERE id = ?").run(id2);
    p = await press(10, `dl:${id2}:no`);
    assert.match(p.edit.text, /Запрос закрыт/);
    row = db.prepare('SELECT * FROM requests WHERE id = ?').get(id2);
    assert.equal(row.status, 'closed');
    assert.equal(row.chosen_executor_id, null);

    // Открыть снова после срока можно только с новой датой; пока срок не прошёл, он остаётся прежним
    assert.equal((await masha('POST', `/api/requests/${id2}/reopen`, {})).status, 200);
    assert.equal(db.prepare('SELECT deadline_date FROM requests WHERE id = ?').get(id2).deadline_date, inDays(7));
    db.prepare("UPDATE requests SET status = 'closed', deadline_date = ? WHERE id = ?").run(addDays(mskDate(), -1), id2);
    r = await masha('POST', `/api/requests/${id2}/reopen`, {});
    assert.equal(r.status, 400);
    assert.equal(r.data.code, 'deadline_required');
    assert.equal((await masha('POST', `/api/requests/${id2}/reopen`, { deadline_date: inDays(5) })).status, 200);
    assert.equal(db.prepare('SELECT deadline_date FROM requests WHERE id = ?').get(id2).deadline_date, inDays(5));

    // Перенести срок из приложения и правкой формы
    db.prepare("UPDATE requests SET status = 'expired', deadline_date = ? WHERE id = ?").run(addDays(mskDate(), -1), id2);
    r = await masha('POST', `/api/requests/${id2}/extend`, { deadline_date: inDays(10) });
    assert.equal(r.status, 200);
    assert.equal(r.data.deadline_date, inDays(10));
    assert.equal(db.prepare('SELECT status FROM requests WHERE id = ?').get(id2).status, 'open');
    db.prepare("UPDATE requests SET status = 'expired', deadline_date = ? WHERE id = ?").run(addDays(mskDate(), -1), id2);
    assert.equal((await masha('PUT', `/api/requests/${id2}`, { ...base, title: 'Лабы' })).status, 200, 'правка без новой даты: срок прежний');
    assert.equal(db.prepare('SELECT status FROM requests WHERE id = ?').get(id2).status, 'expired');
    assert.equal((await masha('PUT', `/api/requests/${id2}`, { ...base, title: 'Лабы', deadline_date: inDays(4) })).status, 200);
    assert.equal(db.prepare('SELECT status FROM requests WHERE id = ?').get(id2).status, 'open', 'новая дата в форме возвращает запрос в ленту');
    assert.equal((await olya('POST', `/api/requests/${id2}/extend`, { deadline_date: inDays(4) })).status, 404, 'чужой запрос');

    // Месяц без ответа: запрос закрывается сам, без сообщений
    db.prepare("UPDATE requests SET status = 'expired', expired_at = ?, deadline_asked = 1 WHERE id = ?").run(Math.floor(Date.now() / 1000) - 31 * 86400, id2);
    sent.length = 0;
    app.tick(day);
    assert.equal(db.prepare('SELECT status FROM requests WHERE id = ?').get(id2).status, 'closed');
    assert.equal(sent.filter((s) => s.method === 'sendMessage').length, 0);
  } finally {
    server.close();
  }
});

test('совет «пока без откликов»: один раз, через сутки, не чаще раза в день на человека', async () => {
  const { db, sent, app, server, port } = await setup();
  try {
    const masha = client(port, { id: 10, first_name: 'Маша', username: 'masha' });
    const day = { hour: 12 };
    const mk = async (extra) => (await masha('POST', '/api/requests', { category: 'work', title: 'Задачи', subject: 'Физика', ...extra })).data.id;
    const a = await mk({ university: 'МГУ', deadline_date: inDays(7) });
    const b = await mk({ budget: 2000, deadline_date: inDays(7) });
    const soon = await mk({ deadline_date: inDays(1) });
    assert.equal(app.tick(day), 0, 'сутки ещё не прошли');
    db.prepare('UPDATE requests SET created_at = created_at - 25*3600').run();
    sent.length = 0;
    assert.equal(app.tick(day), 1, 'два запроса ждут совета, но человеку не больше одного напоминания в сутки');
    const msg = sent.find((s) => s.method === 'sendMessage').body;
    assert.match(msg.text, /Пока без откликов<\/b>\n\nНа запрос «Задачи» за сутки никто не откликнулся\. Обычно помогает одно из этого:\n• указать бюджет: с ценой откликаются охотнее\n• показать запрос всем вузам, а не только МГУ\n• поднять запрос в топ ленты/);
    assert.equal(appUrl(msg), `https://app.example/#request/${a}/edit`);
    assert.equal(db.prepare('SELECT hint_asked FROM requests WHERE id = ?').get(soon).hint_asked, 1, 'до срока меньше двух дней: совет не нужен');
    db.prepare('UPDATE users SET nudged_at = nudged_at - 21*3600').run();
    sent.length = 0;
    assert.equal(app.tick(day), 1);
    const msgB = sent.find((s) => s.method === 'sendMessage').body;
    assert.ok(!/бюджет/.test(msgB.text) && !/вузам/.test(msgB.text), 'бюджет и вуз уже не советуем');
    assert.equal(appUrl(msgB), `https://app.example/#request/${b}/edit`);
    db.prepare('UPDATE users SET nudged_at = 0').run();
    assert.equal(app.tick(day), 0, 'каждому запросу один раз');
  } finally {
    server.close();
  }
});

test('«Главная»: кто поможет, порядок каталога, а среди тех, о ком нет отзывов, раньше люди с фото', async () => {
  const { db, server, port } = await setup();
  try {
    const t = Math.floor(Date.now() / 1000);
    const exec = async (id, first_name, extra = {}) => {
      const c = client(port, { id, first_name, ...extra });
      assert.equal((await c('PUT', '/api/executor', { universities: ['МГУ'], subjects: ['Физика'] })).status, 200);
      return c;
    };
    const review = (target, rating) => db.prepare("INSERT INTO reviews (author_id, target_id, role, rating, created_at, updated_at) VALUES (10, ?, 'executor', ?, ?, ?)").run(target, rating, t, t);
    const masha = client(port, { id: 10, first_name: 'Маша' });
    const home = async (who) => (await who('GET', '/api/home')).data;
    assert.deepEqual(await home(masha), { people: [], requests: { total: 0, items: [] }, feed: null }, 'новичок в пустом приложении');

    await exec(20, 'Без фото');
    await exec(21, 'С фото', { photo_url: 'https://t.me/i/userpic/320/one.jpg' });
    await exec(22, 'Тройка'), review(22, 3);
    const olya = await exec(23, 'Пятёрка');
    review(23, 5);
    await exec(24, 'В топе'), review(24, 2);
    db.prepare('UPDATE executor_profiles SET bumped_until = ?, bump_stars = 50 WHERE user_id = 24').run(t + 3600);
    const hidden = await exec(25, 'Скрыта');
    await hidden('PUT', '/api/executor/visibility', { hidden: true });
    await exec(26, 'Заблокирован');
    db.prepare('UPDATE users SET is_banned = 1 WHERE id = 26').run();
    const ids = async (who) => (await home(who)).people.map((x) => x.user.id);
    assert.deepEqual(await ids(masha), [24, 23, 21, 20, 22], 'топ, оценка от 4, с фото, без фото, оценка ниже 4');
    assert.deepEqual(await ids(olya), [24, 21, 20, 22], 'себя среди помощников нет');
    const [first] = (await home(masha)).people;
    assert.deepEqual(first, (await masha('GET', '/api/executors')).data.items.find((x) => x.user.id === 24), 'та же карточка, что в каталоге');

    for (let id = 30; id < 40; id++) await exec(id, 'Ещё ' + id);
    assert.equal((await home(masha)).people.length, 10, 'лиц не больше десяти, остальные в каталоге');
    assert.equal((await masha('GET', '/api/me')).data.catalog.categories.every((c) => c.home), true, 'у каждого раздела есть примеры под названием');
  } finally {
    server.close();
  }
});

test('«Главная»: незакрытые запросы с лицами откликнувшихся, новые отклики остаются новыми', async () => {
  const { db, server, port } = await setup();
  try {
    const masha = client(port, { id: 10, first_name: 'Маша' });
    const mk = async (title) => (await masha('POST', '/api/requests', { category: 'exam', work_type: 'Экзамен', title, subject: 'Физика' })).data.id;
    const mine = async () => (await masha('GET', '/api/home')).data.requests;
    const a = await mk('Билеты');
    let r = await mine();
    assert.equal(r.total, 1);
    assert.deepEqual([r.items[0].id, r.items[0].responses_count, r.items[0].responders], [a, 0, []], 'откликов пока нет');

    for (const id of [20, 21, 22, 23, 24]) {
      const c = client(port, { id, first_name: 'Помощник ' + id });
      await c('PUT', '/api/executor', { universities: ['МГУ'], subjects: ['Физика'] });
      assert.equal((await c('POST', `/api/requests/${a}/responses`, { message: 'Помогу' })).status, 200);
    }
    db.prepare('UPDATE users SET is_banned = 1 WHERE id = 24').run();
    for (const time of ['в первый раз', 'и во второй']) {
      r = await mine();
      assert.deepEqual(r.items[0].responders.map((u) => u.id), [23, 22, 21], 'три лица, свежие первыми, без заблокированного');
      assert.equal(r.items[0].responses_new, 4, `«Главная» показала их ${time}, а просмотренными отклики не стали`);
    }
    await masha('GET', '/api/requests/' + a);
    assert.equal((await mine()).items[0].responses_new, 0, 'открыл сам запрос: новых больше нет');

    // Вышедший срок ждёт ответа и остаётся на «Главной», закрытый уходит. На экране два запроса, в total все
    const [closed, late, last] = [await mk('Закрыт'), await mk('Срок вышел'), await mk('Ещё один')];
    await masha('POST', `/api/requests/${closed}/close`, { executor_id: null });
    db.prepare("UPDATE requests SET status = 'expired', expired_at = 1, created_at = created_at - 60 WHERE id = ?").run(late);
    db.prepare('UPDATE requests SET created_at = created_at + 60 WHERE id = ?').run(last);
    r = await mine();
    assert.equal(r.total, 3);
    assert.deepEqual(r.items.map((x) => x.id), [last, a]);
    await masha('POST', `/api/requests/${last}/close`, { executor_id: null });
    r = await mine();
    assert.deepEqual(r.items.map((x) => [x.id, x.status]), [[a, 'open'], [late, 'expired']]);
  } finally {
    server.close();
  }
});

test('«Главная»: исполнителю новые запросы по предметам и вузам анкеты, без своих и без тех, где отклик уже есть', async () => {
  const { server, port } = await setup();
  try {
    const masha = client(port, { id: 10, first_name: 'Маша' });
    const petya = client(port, { id: 20, first_name: 'Петя' });
    await petya('PUT', '/api/executor', { universities: ['НИУ ВШЭ', 'МФТИ'], subjects: ['Физика', 'Химия'] });
    const mk = async (who, subject, university = '') => (await who('POST', '/api/requests', { category: 'work', work_type: 'Решение задач', title: `${subject} ${university}`, subject, university })).data.id;
    const feed = async (who) => (await who('GET', '/api/home')).data.feed;
    assert.deepEqual(await feed(petya), { total: 0, items: [] }, 'подходящих пока нет');

    const second = await mk(masha, 'Физика', 'МФТИ');
    const any = await mk(masha, 'Химия');
    await mk(masha, 'Физика', 'МГУ');
    await mk(masha, 'История');
    await mk(petya, 'Физика', 'НИУ ВШЭ');
    let r = await feed(petya);
    assert.equal(r.total, 2);
    assert.deepEqual(r.items.map((x) => x.id), [any, second], 'второй вуз анкеты и запрос без вуза, свежие первыми');
    // Те же запросы, что в ленте с фильтрами «Мои предметы» и «Мои вузы»: туда ведёт «Все»
    const list = await petya('GET', '/api/requests?scope=feed&my_subjects=1&university=' + encodeURIComponent('НИУ ВШЭ|МФТИ'));
    assert.deepEqual(list.data.items, r.items);

    await petya('POST', `/api/requests/${any}/responses`, { message: 'Помогу' });
    r = await feed(petya);
    assert.deepEqual([r.total, r.items.map((x) => x.id)], [2, [second]], 'откликнулся: запрос уходит с «Главной», но в ленте он есть');
    await mk(masha, 'Физика'), await mk(masha, 'Химия', 'НИУ ВШЭ');
    r = await feed(petya);
    assert.deepEqual([r.total, r.items.length], [4, 2], 'на экране два, остальные в ленте');
    assert.equal(await feed(masha), null, 'без анкеты новых запросов нет');
  } finally {
    server.close();
  }
});
