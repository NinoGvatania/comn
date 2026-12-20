import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { escapeHtml } from './telegram.js';
import { affiliateTerms, findAffiliateLinks, fmtNum, fromNano, monthsText, plural, SHARE_TEXT } from './affiliate.js';
import { rulesList } from './rules.js';

// Картинки бота лежат в public/bot: обложку приветствия Telegram забирает оттуда по ссылке
const BOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public/bot');

const PAID_TITLES = { placement: 'размещение анкеты', bump: 'анкета в топе', request_bump: 'запрос в топе' };
const num = (n) => Number(n).toLocaleString('ru-RU');

export function createBotHandler({ db, bot, app, config, log = console }) {
  const isAdmin = (id) => config.adminIds.includes(id);
  const reply = (chatId, text, extra = {}) => bot.safe('sendMessage', { chat_id: chatId, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...extra });
  // Ряды кнопок под сообщением: пустые кнопки и ряды пропускаются
  const keyboard = (...rows) => {
    const kb = rows.map((r) => (r || []).filter(Boolean)).filter((r) => r.length);
    return kb.length ? { reply_markup: { inline_keyboard: kb } } : {};
  };
  // Окно «Поделиться» в Telegram с партнёрской ссылкой и готовым текстом
  const shareUrl = (link) => `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(SHARE_TEXT)}`;
  const earnButton = (main = false) => [app.appButton('Мои приглашения', 'earn', main)];
  // Текст сообщения с партнёрской ссылкой: в самом тексте, в подписи или под словом-ссылкой
  const affiliateTextIn = (msg) => {
    const hidden = [...(msg.entities || []), ...(msg.caption_entities || [])].filter((e) => e.type === 'text_link' && e.url).map((e) => e.url);
    const all = [msg.text, msg.caption, ...hidden].filter(Boolean).join('\n');
    return findAffiliateLinks(all).length ? all : null;
  };

  async function handleUpdate(update) {
    try {
      if (update.pre_checkout_query) return await onPreCheckout(update.pre_checkout_query);
      if (update.callback_query) return await onButton(update.callback_query);
      const msg = update.message;
      if (!msg || !msg.from) return;
      const isNew = !app.getUser(msg.from.id);
      app.upsertUser(msg.from);
      if (msg.successful_payment) return await onPaid(msg);
      if (typeof msg.text === 'string' && msg.text.startsWith('/')) return await onCommand(msg, { isNew });
      if (msg.chat.type !== 'private') return;
      // Прислали или переслали партнёрскую ссылку: запоминаем её как ссылку этого человека
      const affText = affiliateTerms(config).enabled ? affiliateTextIn(msg) : null;
      if (affText) return await onAffiliateLink(msg, affText);
      return await onMessage(msg);
    } catch (e) {
      log.error?.('[bot] update failed', e);
    }
  }

  // Кнопки прямо в чате (без открытия приложения): сейчас только под сообщением «Срок по запросу вышел».
  // Ответ меняет это же сообщение на месте и показывает короткую всплывашку
  async function onButton(cq) {
    const data = String(cq.data || '');
    let res = {};
    if (data.startsWith('dl:')) res = await app.onDeadlineButton(cq.from, data);
    await bot.safe('answerCallbackQuery', { callback_query_id: cq.id, ...(res.toast ? { text: res.toast } : {}) });
    if (res.view && cq.message) {
      const rows = res.view.rows.map((r) => (r || []).filter(Boolean)).filter((r) => r.length);
      await bot.safe('editMessageText', {
        chat_id: cq.message.chat.id,
        message_id: cq.message.message_id,
        text: res.view.text,
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        reply_markup: { inline_keyboard: rows },
      });
    }
  }

  async function onPreCheckout(pq) {
    let ok = false;
    try {
      const p = JSON.parse(pq.invoice_payload);
      ok = p.u === pq.from.id && pq.currency === 'XTR' && pq.total_amount === p.s && !app.checkPromotion(pq.from.id, p.p, p.r, p.s);
    } catch {}
    await bot.safe('answerPreCheckoutQuery', ok ? { pre_checkout_query_id: pq.id, ok: true } : { pre_checkout_query_id: pq.id, ok: false, error_message: 'Не получилось оформить оплату. Открой приложение и попробуй ещё раз.' });
  }

  async function onPaid(msg) {
    const res = app.applyPayment(msg.from.id, msg.successful_payment);
    if (!res) return;
    const { product, until } = res;
    const paid = msg.successful_payment.total_amount;
    const toRequest = product === 'request_bump' && res.request_id;
    const date = until ? new Date(until * 1000).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) : '';
    const lines = [
      `✅ <b>Оплачено: ${PAID_TITLES[product] || escapeHtml(product)}</b>`,
      '',
      res.stars && res.stars !== paid ? `Ставка: ${num(res.stars)} ⭐ (доплата ${num(paid)} ⭐)` : `Ставка: ${num(paid)} ⭐`,
      ...(date ? [`В топе до ${date} по Москве`] : []),
      '',
      'Что-то не так? Напиши сюда, разберёмся.',
    ];
    await reply(msg.chat.id, lines.join('\n'), keyboard([app.appButton(toRequest ? 'Открыть запрос' : 'Открыть профиль', toRequest ? `request/${res.request_id}` : 'profile')]));
  }

  // Приветствие с обложкой. Картинку Telegram забирает по ссылке один раз, дальше шлём её по file_id.
  // Если картинки нет или она не отправилась, приветствие уходит обычным текстом.
  let welcomeVer;
  const welcomePhoto = () => {
    if (welcomeVer === undefined) {
      try {
        welcomeVer = crypto.createHash('sha1').update(fs.readFileSync(path.join(BOT_DIR, 'welcome.png'))).digest('hex').slice(0, 10);
      } catch {
        welcomeVer = null;
      }
    }
    if (!welcomeVer || !config.webappUrl.startsWith('https://')) return null;
    const key = `welcome_photo_${welcomeVer}`;
    return { key, photo: app.metaGet(key) || `${config.webappUrl}/bot/welcome.png?v=${welcomeVer}` };
  };
  // text(cover): на обложке уже написано, что такое Comn Course, поэтому подпись под ней короче
  async function sendWelcome(chatId, text, markup) {
    const w = welcomePhoto();
    if (w) {
      const res = await bot.safe('sendPhoto', { chat_id: chatId, photo: w.photo, caption: text(true), parse_mode: 'HTML', ...markup });
      const fileId = res?.photo?.at?.(-1)?.file_id;
      if (fileId && fileId !== w.photo) app.metaSet(w.key, fileId);
      if (res) return res;
    }
    return reply(chatId, text(false), markup);
  }

  async function onStart(msg) {
    const aff = affiliateTerms(config);
    const name = escapeHtml((msg.from.first_name || '').trim());
    const text = (cover) => [
      `<b>Привет${name ? ', ' + name : ''}!</b>${cover ? '' : ' Это Comn Course: студенты помогают студентам.'}`,
      '',
      '<b>Нужна помощь с учёбой?</b>',
      'Опиши задачу, и откликнутся те, кто уже сдал этот предмет в твоём вузе.',
      '',
      '<b>Разбираешься в предмете?</b>',
      'Заполни анкету исполнителя и получай запросы по своим предметам.',
      '',
      'Всё бесплатно и без комиссии: о цене и сроках договариваетесь напрямую в личке Telegram.',
    ].join('\n');
    await sendWelcome(msg.chat.id, text, keyboard([app.appButton('Открыть Comn Course')], aff.enabled ? [app.appButton(`Звёзды за друзей: ${fmtNum(aff.percent)}%`, 'earn', false)] : null));
  }

  // Обычное сообщение боту (не команда) читает команда: человеку не нужно знать про /support.
  // Текст уходит админам цитатой, фото, файл или голосовое пересылаются как есть.
  const SUPPORT_OK = '✉️ <b>Сообщение у команды Comn Course</b>\n\nОтветим здесь или в личке. Исполнителям и заказчикам пиши напрямую: кнопка «Написать» в приложении и под уведомлениями.';
  async function passToTeam(msg, text, { topic = '' } = {}) {
    const user = app.getUser(msg.from.id) || msg.from;
    if (!config.adminIds.length) return reply(msg.chat.id, 'Команда сейчас не на связи. Попробуй написать позже.');
    if (!app.supportAllowed(user.id)) return reply(msg.chat.id, 'Сообщений слишком много подряд. Предыдущие уже у команды: ответим здесь или в личке.');
    const media = msg.photo || msg.document || msg.video || msg.voice || msg.video_note || msg.audio;
    let ok = false;
    if (media) {
      const kind = msg.photo ? 'фото' : msg.document ? 'файл' : msg.video || msg.video_note ? 'видео' : msg.voice ? 'голосовое' : 'аудио';
      app.admin.logSupport(user.id, 'in', `[${kind}]${text ? ' ' + text : ''}`, { topic });
      for (const admin of config.adminIds) {
        await reply(admin, app.supportHead(user, 'из чата с ботом', topic) + app.supportFoot(user));
        ok = !!(await bot.safe('forwardMessage', { chat_id: admin, from_chat_id: msg.chat.id, message_id: msg.message_id })) || ok;
      }
    } else ok = await app.toSupport(user, text, { via: 'из чата с ботом', topic });
    return reply(msg.chat.id, ok ? SUPPORT_OK : 'Не получилось передать сообщение. Попробуй ещё раз чуть позже.');
  }
  async function onMessage(msg) {
    const text = (msg.text || msg.caption || '').trim();
    const media = msg.photo || msg.document || msg.video || msg.voice || msg.video_note || msg.audio;
    // стикер, гифка или пустое сообщение: показываем, с чего начать
    if ((!text && !media) || isAdmin(msg.from.id)) return onStart(msg);
    return passToTeam(msg, text);
  }

  // Партнёрская программа Telegram: как получить ссылку и сколько платит Telegram.
  // Если ссылка уже сохранена, показываем её и кнопку «Поделиться».
  async function onEarn(msg) {
    const t = affiliateTerms(config);
    if (!t.enabled) return reply(msg.chat.id, 'Партнёрская программа пока не запущена. Мы напишем, когда она заработает.');
    const botName = t.bot ? '@' + t.bot : 'бота';
    const link = app.affiliateLinkOf(msg.from.id);
    const how = link
      ? `<b>Твоя ссылка</b>\n${escapeHtml(link)}\n\nОтправь её однокурсникам, в чат группы или в свой канал. Я напишу, когда по ней придёт новый человек и когда Telegram начислит звёзды.`
      : `<b>Как получить ссылку</b>\n` +
        `1. Открой профиль ${botName}: кнопка ниже или название бота вверху чата.\n` +
        `2. Нажми «Партнёрская программа», затем «Участвовать». Если пункта нет, обнови Telegram.\n` +
        `3. Скопируй ссылку и пришли её мне сюда, в чат. Я её запомню: в приложении ей можно будет поделиться в одно нажатие, и я буду писать о каждом приглашённом.\n` +
        `4. Отправь ссылку однокурсникам, в чат группы или в свой канал.`;
    const text =
      `💫 <b>Звёзды за друзей</b>\n\n` +
      `Зови друзей по своей партнёрской ссылке. Когда приглашённый поднимает анкету или запрос в топ, Telegram сам переводит тебе <b>${fmtNum(t.percent)}%</b> его ставки. ` +
      `${t.months ? `Так ${monthsText(t.months)} с момента, как друг впервые открыл бота.` : 'Без ограничения по сроку.'}\n` +
      `Например: ставка друга ${num(t.example.bid)} ⭐, тебе ${fmtNum(t.example.reward)} ⭐.\n\n` +
      `${how}\n` +
      `<blockquote>Засчитываются только те, кто впервые открыл бота по твоей ссылке. Звёзды приходят на баланс Telegram (Настройки → Мои звёзды), потратить их можно через 21 день. Не рассылай ссылку незнакомым: за спам Telegram ограничивает аккаунт.</blockquote>`;
    const main = link ? { text: '📤 Поделиться ссылкой', url: shareUrl(link), style: 'primary' } : t.join_url ? { text: '🔗 Получить ссылку', url: t.join_url, style: 'primary' } : null;
    return reply(msg.chat.id, text, keyboard([main], earnButton(!main)));
  }

  // Человек прислал боту свою партнёрскую ссылку (вставил или переслал из профиля бота)
  async function onAffiliateLink(msg, raw) {
    // Пересланное сообщение другого человека: ссылка в нём, скорее всего, не его
    const o = msg.forward_origin;
    if (o?.type === 'user' && o.sender_user?.id !== msg.from.id) {
      return reply(msg.chat.id, 'Это ссылка из чужого сообщения. Сохранять её как твою не буду: звёзды по ней получает её владелец. Свою ссылку можно получить здесь: /earn');
    }
    let res;
    try {
      res = app.saveAffiliateLink(msg.from.id, raw);
    } catch (e) {
      if (!e.status) throw e;
      return reply(msg.chat.id, escapeHtml(e.message));
    }
    const text = res.fresh
      ? `✅ <b>Ссылка сохранена</b>\n${escapeHtml(res.url)}\n\nТеперь в приложении ей можно поделиться в одно нажатие. Я напишу, когда по ней придёт новый человек и когда Telegram начислит звёзды.`
      : `✅ <b>Эта ссылка уже сохранена</b>\n${escapeHtml(res.url)}`;
    return reply(msg.chat.id, text, keyboard([{ text: '📤 Поделиться ссылкой', url: shareUrl(res.url), style: 'primary' }], earnButton()));
  }

  async function onCommand(msg, { isNew = false } = {}) {
    const [cmdRaw, ...args] = msg.text.trim().split(/\s+/);
    const cmd = cmdRaw.split('@')[0].toLowerCase();
    const from = msg.from.id;
    switch (cmd) {
      case '/start':
        // Параметр первого /start: партнёрская ссылка _tgr_…, метка рекламы. Запоминаем только у новых
        if (isNew && args[0]) app.trackStart(from, args[0]);
        if (args[0] === 'earn') return onEarn(msg);
        return onStart(msg);
      case '/app':
        return onStart(msg);
      case '/earn':
      case '/ref':
      case '/invite':
      case '/partner':
        return onEarn(msg);
      case '/help':
        return reply(
          msg.chat.id,
          [
            '<b>Как пользоваться Comn Course</b>',
            '',
            'Всё происходит в приложении: открой его кнопкой под этим сообщением или кнопкой «Открыть» рядом с полем ввода.',
            '',
            '• Нужна помощь: опиши задачу, исполнители откликнутся сами.',
            '• Хочешь помогать: заполни анкету и получай запросы.',
            '• Вопрос к команде: просто напиши его сюда обычным сообщением.',
            '',
            ...(affiliateTerms(config).enabled ? ['/earn: звёзды за приглашённых друзей'] : []),
            '/terms: правила',
            '/paysupport: проблема с оплатой',
          ].join('\n'),
          keyboard([app.appButton('Открыть Comn Course')]),
        );
      case '/support':
      case '/paysupport': {
        const pay = cmd === '/paysupport';
        const text = msg.text.trim().replace(/^\S+\s*/, '');
        if (text) return passToTeam(msg, text, { topic: pay ? 'payment' : '' });
        return reply(msg.chat.id, pay
          ? '✍️ <b>Опиши, что случилось с оплатой</b>\n\nНапиши следующим сообщением, когда была оплата и что не включилось. Если продвижение не сработало, вернём звёзды.'
          : '✍️ <b>Напиши вопрос следующим сообщением</b>\n\nВсё, что ты отправишь в этот чат, прочитает команда. Ответим здесь или в личке.');
      }
      case '/terms':
        return reply(msg.chat.id, `<b>Правила Comn Course</b>\n\n${rulesList(config).map((t, i) => `${i + 1}. ${escapeHtml(t)}`).join('\n\n')}`);
      // ---- админ ----
      // Вход в веб-админку: одноразовая ссылка на 10 минут
      case '/admin': {
        if (!isAdmin(from)) return onStart(msg);
        const link = app.admin.loginLink(from);
        if (!link || !link.startsWith('http')) return reply(msg.chat.id, 'Адрес админки не задан: укажи ADMIN_URL (или WEBAPP_URL) в .env');
        const https = link.startsWith('https://');
        return reply(
          msg.chat.id,
          `🛠 <b>Админка Comn Course</b>\n\nСсылка для входа работает 10 минут и один раз. После входа браузер запомнит тебя на 30 дней.${https ? '' : `\n\n${escapeHtml(link)}`}`,
          https ? keyboard([{ text: 'Войти в админку', url: link, style: 'primary' }]) : {},
        );
      }
      case '/refund': {
        if (!isAdmin(from)) return;
        const chargeId = args[0];
        const p = chargeId && db.prepare('SELECT * FROM payments WHERE charge_id = ?').get(chargeId);
        if (!p) return reply(msg.chat.id, 'Использование: /refund &lt;charge_id&gt; (список: /payments &lt;user_id&gt;)');
        try {
          await app.admin.refundPayment(p, { adminId: from });
          return reply(msg.chat.id, `Возвращено ${p.stars} ⭐ пользователю ${p.user_id}`);
        } catch (e) {
          return reply(msg.chat.id, e.message === 'Уже возвращено' ? 'Уже возвращено' : `Ошибка возврата: ${escapeHtml(e.message)}`);
        }
      }
      case '/payments': {
        if (!isAdmin(from)) return;
        const uid = Number(args[0]);
        const rows = db.prepare(`SELECT * FROM payments ${uid ? 'WHERE user_id = ?' : ''} ORDER BY id DESC LIMIT 20`).all(...(uid ? [uid] : []));
        const affOf = (p) => (p.affiliate_nanostars != null ? ` · партнёру ${p.affiliate_user_id || p.affiliate_chat_id}: ${fmtNum(fromNano(p.affiliate_nanostars))}⭐` : '');
        return reply(msg.chat.id, rows.length ? rows.map((p) => `${new Date(p.created_at * 1000).toISOString().slice(0, 16)} · ${p.user_id} · ${p.product} · ${p.stars}⭐ · ${p.status}${affOf(p)}\n<code>${p.charge_id}</code>`).join('\n\n') : 'Платежей нет');
      }
      // Ответить человеку на обращение от имени команды: /reply 123456 текст
      case '/reply': {
        if (!isAdmin(from)) return;
        const uid = Number(args[0]);
        const text = msg.text.trim().replace(/^\S+\s+\S+\s*/, '');
        if (!uid || !text) return reply(msg.chat.id, 'Использование: /reply &lt;user_id&gt; текст ответа');
        const ok = await app.admin.sendReply(uid, text, { adminId: from });
        return reply(msg.chat.id, ok ? `Ответ отправлен пользователю ${uid}` : `Не получилось: пользователь ${uid} не открывал бота или заблокировал его`);
      }
      // Поставить боту аватарку из репозитория (public/bot/avatar.jpg). Описание, картинку над ним
      // и скриншоты мини-приложения владелец заполняет сам в @BotFather: файлы лежат в deploy/brand.
      case '/avatar': {
        if (!isAdmin(from)) return;
        try {
          const data = fs.readFileSync(path.join(BOT_DIR, 'avatar.jpg'));
          await bot.upload('setMyProfilePhoto', { photo: { type: 'static', photo: 'attach://avatar' } }, { avatar: { data, name: 'avatar.jpg', type: 'image/jpeg' } });
          return reply(msg.chat.id, '✅ Аватарка бота обновлена. В списке чатов она сменится в течение пары минут.');
        } catch (e) {
          return reply(msg.chat.id, `⚠️ Аватарку поставить не получилось: ${escapeHtml(e.message)}\n\nЕё можно загрузить вручную в @BotFather: Edit Bot → Edit Botpic, файл deploy/brand/bot-avatar-640.png.`);
        }
      }
      case '/ban':
      case '/unban': {
        if (!isAdmin(from)) return;
        const uid = Number(args[0]);
        if (!uid) return reply(msg.chat.id, `Использование: ${cmd} &lt;user_id&gt;`);
        if (cmd === '/ban' && isAdmin(uid)) return reply(msg.chat.id, 'Админа заблокировать нельзя');
        try {
          app.admin.setBanned(uid, cmd === '/ban', { adminId: from, reason: args.slice(1).join(' ') });
        } catch (e) {
          return reply(msg.chat.id, escapeHtml(e.message));
        }
        return reply(msg.chat.id, cmd === '/ban' ? `Пользователь ${uid} заблокирован` : `Пользователь ${uid} разблокирован`);
      }
      case '/stats': {
        if (!isAdmin(from)) return;
        const day = Math.floor(Date.now() / 1000) - 86400;
        const one = (sql, ...a) => db.prepare(sql).get(...a).c;
        const lines = [
          `Пользователей: ${one('SELECT COUNT(*) c FROM users')} (за сутки новых ${one('SELECT COUNT(*) c FROM users WHERE created_at > ?', day)})`,
          `Анкет исполнителей: ${one('SELECT COUNT(*) c FROM executor_profiles')}, в топе сейчас ${one('SELECT COUNT(*) c FROM executor_profiles WHERE bumped_until > ?', day + 86400)}`,
          `Запросов в топе сейчас: ${one('SELECT COUNT(*) c FROM requests WHERE bumped_until > ?', day + 86400)}`,
          `Запросов: ${one('SELECT COUNT(*) c FROM requests')} (за сутки ${one('SELECT COUNT(*) c FROM requests WHERE created_at > ?', day)})`,
          `Откликов за сутки: ${one('SELECT COUNT(*) c FROM responses WHERE created_at > ?', day)}`,
          `Нажатий «Написать» за сутки: ${one('SELECT COUNT(*) c FROM contacts WHERE created_at > ?', day)}`,
          `Отзывов: ${one('SELECT COUNT(*) c FROM reviews')}`,
        ];
        // Партнёрская программа и источники новых пользователей
        const aff = db.prepare(`SELECT COALESCE(SUM(affiliate_nanostars), 0) AS nano, COUNT(*) AS n, COUNT(DISTINCT COALESCE(affiliate_user_id, affiliate_chat_id)) AS k
          FROM payments WHERE status = 'paid' AND affiliate_nanostars IS NOT NULL`).get();
        const gross = one("SELECT COALESCE(SUM(stars),0) c FROM payments WHERE status = 'paid'");
        lines.push(`Звёзд получено: ${gross}${aff.n ? `, из них партнёрам ${fmtNum(fromNano(aff.nano))}` : ''}`);
        const viaAff = "substr(start_param, 1, 5) = '_tgr_'";
        lines.push(`Пришли по партнёрским ссылкам: ${one(`SELECT COUNT(*) c FROM users WHERE ${viaAff}`)} (за сутки ${one(`SELECT COUNT(*) c FROM users WHERE ${viaAff} AND created_at > ?`, day)})`);
        if (aff.n) lines.push(`Партнёрские начисления: ${aff.n} ${plural(aff.n, 'платёж', 'платежа', 'платежей')}, партнёров: ${aff.k}`);
        const sources = db.prepare(`SELECT CASE WHEN ${viaAff} THEN 'партнёрские ссылки' WHEN start_param LIKE 'user%' THEN 'ссылки на профили'
            WHEN start_param LIKE 'request%' THEN 'ссылки на запросы' ELSE start_param END AS s, COUNT(*) AS c
          FROM users WHERE start_param IS NOT NULL AND created_at > ? GROUP BY s ORDER BY c DESC LIMIT 6`).all(day - 29 * 86400);
        if (sources.length) lines.push(`Откуда пришли за 30 дней: ${sources.map((r) => `${escapeHtml(r.s)} ${r.c}`).join(', ')}`);
        return reply(msg.chat.id, lines.join('\n'));
      }
      default:
        return onStart(msg);
    }
  }

  async function setup() {
    if (!config.botToken) return;
    // Юзернейм бота берём у Telegram: по нему строятся ссылка на профиль (там вступают в партнёрскую
    // программу) и проверка присланных партнёрских ссылок. BOT_USERNAME нужен, только если getMe недоступен.
    const me = await bot.safe('getMe', {});
    const names = [...new Set([me?.username, ...(me?.active_usernames || [])].filter((n) => typeof n === 'string' && n))];
    if (names.length) {
      if (config.botUsername && !names.some((n) => n.toLowerCase() === config.botUsername.toLowerCase())) {
        log.warn?.(`[bot] BOT_USERNAME=${config.botUsername}, а Telegram отвечает @${names[0]}. Используем @${names[0]}`);
      }
      config.botUsername = names[0];
      config.botAliases = names;
    }
    await bot.safe('setMyCommands', {
      commands: [
        { command: 'start', description: 'Открыть Comn Course' },
        ...(affiliateTerms(config).enabled ? [{ command: 'earn', description: 'Звёзды за друзей' }] : []),
        { command: 'help', description: 'Как это работает' },
        { command: 'terms', description: 'Правила' },
        { command: 'support', description: 'Написать команде' },
        { command: 'paysupport', description: 'Проблема с оплатой' },
      ],
    });
    if (config.webappUrl.startsWith('https://')) {
      await bot.safe('setChatMenuButton', { menu_button: { type: 'web_app', text: 'Открыть', web_app: { url: config.webappUrl + '/' } } });
    }
  }

  // Long polling: для запуска без публичного вебхука
  async function poll(signal) {
    await bot.safe('deleteWebhook', {});
    let offset = 0;
    while (!signal?.aborted) {
      try {
        const updates = await bot.call('getUpdates', { offset, timeout: 30, allowed_updates: ['message', 'pre_checkout_query', 'callback_query'] });
        for (const u of updates || []) {
          offset = u.update_id + 1;
          await handleUpdate(u);
        }
      } catch (e) {
        log.warn?.('[bot] getUpdates', e.message);
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
  }

  return { handleUpdate, setup, poll };
}
