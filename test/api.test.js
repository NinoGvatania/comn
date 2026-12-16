import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { createBotHandler } from '../src/bot.js';
import { signInitData, validateInitData } from '../src/telegram.js';

const TOKEN = '123456:TEST';
const config = {
  botToken: TOKEN, webappUrl: 'https://app.example', adminIds: [999], devAuth: false,
  prices: { bumpMinStars: 50, bumpMaxStars: 10000, bumpHours: 24, bumpPresets: [50, 100, 250, 500, 1000] },
  reviewAskAfterHours: 48,
};

function setup({ rejectSafe } = {}) {
  const db = openDb(':memory:');
  const sent = [];
  const bot = {
    async call(method, body) { sent.push({ method, body }); return method === 'createInvoiceLink' ? 'https://t.me/$invoice' : true; },
    async safe(method, body) { sent.push({ method, body }); return rejectSafe?.(method, body) ? null : true; },
  };
  const log = { warn() {}, error(e) { console.error(e); } };
  const app = createApp({ db, bot, config, log });
  const botHandler = createBotHandler({ db, bot, app, config, log });
  const server = http.createServer((req, res) => app.handleHttp(req, res));
  return new Promise((resolve) => server.listen(0, () => resolve({ db, sent, app, botHandler, server, port: server.address().port })));
}

const initFor = (user) => signInitData({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify(user), query_id: 'x' }, TOKEN);

function client(port, user) {
  const init = user ? initFor(user) : '';
  return async (method, path, body) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method, headers: { 'content-type': 'application/json', ...(init ? { authorization: 'tma ' + init } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, data: await res.json() };
  };
}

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

    // Запрос: уходит пуш исполнителю ВШЭ по матану
    sent.length = 0;
    r = await customer('POST', '/api/requests', { category: 'exam', title: 'Разобрать билеты по матану', subject: 'Математический анализ', university: 'НИУ ВШЭ', budget: 1500 });
    assert.equal(r.status, 200);
    const reqId = r.data.id;
    assert.ok(sent.some((s) => s.method === 'sendMessage' && s.body.chat_id === 20), 'исполнитель получил пуш');
    assert.ok(!sent.some((s) => s.body?.chat_id === 30), 'исполнитель другого вуза пуш не получил');
    assert.equal((await customer('POST', '/api/requests', { category: 'bad', title: 'x', subject: 'y' })).status, 400);

    // Лента исполнителя
    r = await exec('GET', '/api/requests?scope=feed&university=' + encodeURIComponent('НИУ ВШЭ'));
    assert.equal(r.data.items.length, 1);
    r = await customer('GET', '/api/requests?scope=feed');
    assert.equal(r.data.items.length, 1, 'свой запрос виден в ленте');
    assert.equal(r.data.items[0].is_mine, true, 'с пометкой «ваш запрос»');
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
    assert.ok(sent.some((s) => s.body?.chat_id === 10), 'заказчик получил уведомление');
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
    assert.equal(r.data.reachable, true);
    const toCustomer = sent.find((m) => m.body.chat_id === 10);
    assert.match(toCustomer.body.text, /tg:\/\/user\?id=20/);
    assert.deepEqual(toCustomer.body.reply_markup.inline_keyboard[0], [{ text: '✉️ Написать', url: 'tg://user?id=20' }]);
    const toExec = sent.find((m) => m.body.chat_id === 20);
    assert.match(toExec.body.text, /href="https:\/\/t\.me\/masha"/, 'у кого есть юзернейм, ссылка через t.me');
    assert.deepEqual(toExec.body.reply_markup.inline_keyboard[0], [{ text: '✉️ Написать', url: 'https://t.me/masha' }]);
    r = await exec('POST', '/api/contact', { user_id: 10 });
    assert.equal(r.data.link, 'https://t.me/masha');

    // Отзывы в обе стороны, рейтинги раздельные
    assert.equal((await customer('POST', '/api/reviews', { target_id: 20, role: 'executor', rating: 5, text: 'Супер' })).status, 200);
    assert.equal((await customer('POST', '/api/reviews', { target_id: 20, role: 'executor', rating: 4, text: 'Хорошо' })).status, 200, 'повтор обновляет');
    assert.equal((await exec('POST', '/api/reviews', { target_id: 10, role: 'customer', rating: 5 })).status, 200);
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

    // Закрытие с выбором исполнителя
    sent.length = 0;
    assert.equal((await customer('POST', `/api/requests/${reqId}/close`, { executor_id: 20 })).status, 200);
    assert.ok(sent.some((s) => s.body?.chat_id === 20));
    r = await exec('GET', '/api/requests?scope=feed');
    assert.equal(r.data.items.length, 0, 'закрытый не в ленте');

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
    await botHandler.handleUpdate({ ...paidMsg, update_id: 4 }); // дубль не применяется дважды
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

    // Жалоба уходит админу, бан работает
    sent.length = 0;
    assert.equal((await customer('POST', '/api/complaints', { target_id: 30, text: 'спам' })).status, 200);
    assert.ok(sent.some((s) => s.body?.chat_id === 999));
    await botHandler.handleUpdate({ update_id: 6, message: { message_id: 3, chat: { id: 999, type: 'private' }, from: { id: 999, first_name: 'Admin' }, text: '/ban 30' } });
    assert.equal((await exec2('GET', '/api/me')).status, 403);

    // Напоминание об отзыве через 48 ч после контакта
    db.prepare('UPDATE contacts SET created_at = created_at - 49*3600').run();
    sent.length = 0;
    const asked = app.tick();
    assert.equal(asked, 0, 'Маша уже оставила отзыв Пете, Петя оставил Маше — спрашивать некого');
    db.prepare("INSERT INTO users (id, first_name, created_at, last_seen_at) VALUES (50, 'Н', 0, 0)").run();
    db.prepare('INSERT INTO contacts (from_user, to_user, created_at) VALUES (50, 20, 0)').run();
    assert.equal(app.tick(), 1);
    assert.equal(app.tick(), 0, 'второй раз не спрашиваем');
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

test('статика отдаётся, выход за пределы public запрещён', async () => {
  const { server, port } = await setup();
  try {
    let res = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(res.status, 200);
    assert.match(await res.text(), /Comn Course/);
    res = await fetch(`http://127.0.0.1:${port}/..%2fsrc%2fconfig.js`);
    assert.equal(res.status, 404);
  } finally {
    server.close();
  }
});

test('редактирование запроса и отклика, избранное', async () => {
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

    // Избранное
    assert.equal((await customer('POST', '/api/favorites/executor/20')).status, 200);
    assert.equal((await customer('POST', '/api/favorites/executor/20')).status, 200, 'повтор не ломает');
    assert.equal((await customer('POST', '/api/favorites/executor/10')).status, 400, 'себя нельзя');
    assert.equal((await customer('POST', '/api/favorites/executor/999')).status, 404);
    assert.equal((await exec('POST', `/api/favorites/request/${id}`)).status, 200);
    assert.equal((await customer('POST', `/api/favorites/request/${id}`)).status, 400, 'свой запрос нельзя');

    r = await customer('GET', '/api/executors');
    assert.deepEqual(r.data.items.map((x) => [x.user.id, x.is_favorite]).sort(), [[20, true], [30, false]]);
    assert.equal((await customer('GET', '/api/users/20')).data.is_favorite, true);
    r = await exec('GET', '/api/requests?scope=feed');
    assert.equal(r.data.items[0].is_favorite, true);
    assert.equal((await exec('GET', `/api/requests/${id}`)).data.is_favorite, true);

    r = await customer('GET', '/api/favorites');
    assert.deepEqual(r.data.executors.map((x) => x.user.id), [20]);
    assert.equal(r.data.requests.length, 0);
    r = await exec('GET', '/api/favorites');
    assert.deepEqual(r.data.requests.map((x) => x.id), [id]);

    // Закрытый запрос остаётся в избранном, отклик по нему уже не изменить
    await customer('POST', `/api/requests/${id}/close`, {});
    assert.equal((await exec('GET', '/api/favorites')).data.requests[0].status, 'closed');
    assert.equal((await exec('PUT', `/api/requests/${id}/responses`, { message: 'ещё' })).status, 400);

    assert.equal((await customer('DELETE', '/api/favorites/executor/20')).status, 200);
    assert.equal((await customer('GET', '/api/favorites')).data.executors.length, 0);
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

test('лиги: очки за уникальные контакты и отзывы на 5★, откат на одну лигу, Ректор = топ-10 вуза', async () => {
  const { db, sent, server, port } = await setup();
  try {
    const exec = client(port, { id: 20, first_name: 'Петя', username: 'petya' });
    await exec('PUT', '/api/executor', { university: 'НИУ ВШЭ', subjects: ['Физика'] });
    let r = await exec('GET', '/api/me');
    assert.equal(r.data.league.key, 'applicant');
    assert.equal(r.data.league.points, 0);
    assert.equal(r.data.league.next.need_points, 15);

    // Один и тот же человек жмёт «Написать» много раз — это один контакт (+3)
    const c1 = client(port, { id: 11, first_name: 'А' });
    for (let i = 0; i < 3; i++) await c1('POST', '/api/contact', { user_id: 20 });
    db.prepare('UPDATE contacts SET created_at = created_at - 7200').run();
    await c1('POST', '/api/contact', { user_id: 20 });
    // Отзыв от одного человека один, повторный перезаписывает (+5)
    await c1('POST', '/api/reviews', { target_id: 20, role: 'executor', rating: 5 });
    await c1('POST', '/api/reviews', { target_id: 20, role: 'executor', rating: 5, text: 'ещё раз' });
    r = await exec('GET', '/api/me');
    assert.equal(r.data.league.points, 8);

    await client(port, { id: 12, first_name: 'Б' })('POST', '/api/contact', { user_id: 20 });
    sent.length = 0;
    const c3 = client(port, { id: 13, first_name: 'В' });
    await c3('POST', '/api/contact', { user_id: 20 });
    await c3('POST', '/api/reviews', { target_id: 20, role: 'executor', rating: 5 });
    r = await exec('GET', '/api/me');
    assert.equal(r.data.league.points, 19);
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
    await client(port, { id: 12, first_name: 'Б' })('POST', '/api/reviews', { target_id: 20, role: 'executor', rating: 1 });
    db.prepare('UPDATE users SET is_banned = 1 WHERE id = 13').run();
    r = await exec('GET', '/api/me');
    assert.equal(r.data.league.points, 6, '19 − 5 (плохой отзыв) − 3 − 5 (заблокированный)');

    // Новый сезон: всё сдвигаем на полгода назад. Прошлый сезон закончился Старостой → сейчас Студент
    const half = 200 * 86400;
    db.prepare('UPDATE users SET is_banned = 0').run();
    for (let i = 14; i < 24; i++) await client(port, { id: i, first_name: 'Г' + i })('POST', '/api/contact', { user_id: 20 });
    db.prepare('UPDATE contacts SET created_at = created_at - ?').run(half);
    db.prepare('UPDATE reviews SET created_at = created_at - ?').run(half);
    db.prepare('UPDATE executor_profiles SET created_at = created_at - ?').run(half);
    r = await exec('GET', '/api/me');
    assert.equal(r.data.league.points, 0);
    assert.equal(r.data.league.key, 'student', 'было Староста (44 очка), в новом сезоне на одну ниже');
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

test('контакт: у человека без юзернейма закрыт профиль, просим написать первым', async () => {
  // Telegram отклоняет кнопки tg://user?id для пользователей с закрытой ссылкой на аккаунт
  const blocked = new Set(['tg://user?id=31', 'tg://user?id=32']);
  const { sent, server, port } = await setup({ rejectSafe: (m, b) => (b.reply_markup?.inline_keyboard || []).flat().some((x) => blocked.has(x.url)) });
  try {
    const a = client(port, { id: 30, first_name: 'Аня', username: 'anya' });
    const b = client(port, { id: 31, first_name: 'Боря' });
    const c = client(port, { id: 32, first_name: 'Вера' });
    await a('GET', '/api/me'); await b('GET', '/api/me'); await c('GET', '/api/me');

    sent.length = 0;
    let r = await a('POST', '/api/contact', { user_id: 31 });
    assert.deepEqual(r.data, { sent_to_bot: true, reachable: false });
    const toA = sent.filter((m) => m.body.chat_id === 30).at(-1);
    assert.match(toA.body.text, /напишет тебе первым/);
    assert.doesNotMatch(toA.body.text, /tg:\/\//);
    const toB = sent.filter((m) => m.body.chat_id === 31);
    assert.equal(toB.length, 1);
    assert.match(toB[0].body.text, /напиши ему первым/);
    assert.deepEqual(toB[0].body.reply_markup.inline_keyboard[0], [{ text: '✉️ Написать', url: 'https://t.me/anya' }]);

    // У обоих нет юзернейма и закрыт профиль: подсказываем завести юзернейм
    sent.length = 0;
    r = await c('POST', '/api/contact', { user_id: 31 });
    assert.equal(r.data.reachable, false);
    assert.match(sent.find((m) => m.body.chat_id === 32 && /нельзя/.test(m.body.text)).body.text, /Имя пользователя/);
    const toB2 = sent.filter((m) => m.body.chat_id === 31).at(-1);
    assert.match(toB2.body.text, /Имя пользователя/);
    assert.doesNotMatch(toB2.body.text, /tg:\/\//);
  } finally {
    server.close();
  }
});
