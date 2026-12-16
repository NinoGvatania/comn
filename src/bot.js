import { escapeHtml, displayName } from './telegram.js';
import { affiliateTerms, findAffiliateLinks, fmtNum, fromNano, monthsText, plural, SHARE_TEXT } from './affiliate.js';

const PRODUCT_TITLES = { placement: 'размещение анкеты', bump: 'поднятие анкеты в топ', request_bump: 'поднятие запроса в топ' };

export function createBotHandler({ db, bot, app, config, log = console }) {
  const isAdmin = (id) => config.adminIds.includes(id);
  const reply = (chatId, text, extra = {}) => bot.safe('sendMessage', { chat_id: chatId, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...extra });
  // Окно «Поделиться» в Telegram с партнёрской ссылкой и готовым текстом
  const shareUrl = (link) => `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(SHARE_TEXT)}`;
  const earnButton = () => (config.webappUrl ? [{ text: 'Мои приглашения', web_app: { url: `${config.webappUrl}/#earn` } }] : null);
  // Текст сообщения с партнёрской ссылкой: в самом тексте, в подписи или под словом-ссылкой
  const affiliateTextIn = (msg) => {
    const hidden = [...(msg.entities || []), ...(msg.caption_entities || [])].filter((e) => e.type === 'text_link' && e.url).map((e) => e.url);
    const all = [msg.text, msg.caption, ...hidden].filter(Boolean).join('\n');
    return findAffiliateLinks(all).length ? all : null;
  };

  async function handleUpdate(update) {
    try {
      if (update.pre_checkout_query) return await onPreCheckout(update.pre_checkout_query);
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
      return await onStart(msg);
    } catch (e) {
      log.error?.('[bot] update failed', e);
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
    const hash = product === 'request_bump' && res.request_id ? `request/${res.request_id}` : 'profile';
    const date = until ? new Date(until * 1000).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) : '';
    await reply(msg.chat.id, `✅ Оплачено: ${PRODUCT_TITLES[product] || product}, ${msg.successful_payment.total_amount} ⭐${res.stars && res.stars !== msg.successful_payment.total_amount ? `\nТвоя ставка теперь ${res.stars} ⭐` : ''}${date ? `\nВ топе до ${date} (МСК)` : ''}\n\nЕсли что-то пошло не так, напиши /paysupport`, config.webappUrl ? { reply_markup: app.webAppButton('Открыть Comn Course', hash) } : {});
  }

  async function onStart(msg) {
    const aff = affiliateTerms(config);
    const earn = aff.enabled ? `\n\n💫 Зови друзей и получай ${fmtNum(aff.percent)}% звёзд, которые они тратят на продвижение: /earn` : '';
    const text = `Привет, ${escapeHtml(msg.from.first_name || '')}! Это <b>Comn Course</b>: студенты помогают студентам.\n\n• Нужна помощь с учёбой? Опиши запрос, и студенты из твоего вуза откликнутся.\n• Хорошо разбираешься в предмете? Заполни анкету исполнителя и бери запросы.\n\nПользоваться можно бесплатно. Договариваетесь напрямую в личке Telegram, платформа в расчётах не участвует и комиссию не берёт.${earn}`;
    await reply(msg.chat.id, text, config.webappUrl ? { reply_markup: app.webAppButton('Открыть Comn Course') } : {});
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
      `💫 <b>Зарабатывай звёзды с Comn Course</b>\n\n` +
      `Приглашай друзей по своей партнёрской ссылке. Когда приглашённый поднимает анкету или запрос в топ, Telegram сам переводит тебе <b>${fmtNum(t.percent)}%</b> его ставки. ` +
      `${t.months ? `Так ${monthsText(t.months)} с момента, как друг впервые открыл бота.` : 'Без ограничения по сроку.'} ` +
      `Например, друг поставил ${t.example.bid} ⭐, тебе придёт ${fmtNum(t.example.reward)} ⭐.\n\n` +
      `${how}\n\n` +
      `Засчитываются только те, кто впервые открыл бота по твоей ссылке. Звёзды приходят на баланс Telegram (Настройки → Мои звёзды), потратить их можно через 21 день. Не рассылай ссылку незнакомым: за спам Telegram ограничивает аккаунт.`;
    const kb = [];
    if (link) kb.push([{ text: '📤 Поделиться ссылкой', url: shareUrl(link) }]);
    else if (t.join_url) kb.push([{ text: '🔗 Получить ссылку', url: t.join_url }]);
    if (earnButton()) kb.push(earnButton());
    return reply(msg.chat.id, text, kb.length ? { reply_markup: { inline_keyboard: kb } } : {});
  }

  // Человек прислал боту свою партнёрскую ссылку (вставил или переслал из профиля бота)
  async function onAffiliateLink(msg, raw) {
    // Пересланное сообщение другого человека: ссылка в нём, скорее всего, не его
    const o = msg.forward_origin;
    if (o?.type === 'user' && o.sender_user?.id !== msg.from.id) {
      return reply(msg.chat.id, 'Это ссылка из чужого сообщения, сохранять её как твою не буду: звёзды по ней получает её владелец. Свою ссылку можно получить здесь: /earn');
    }
    let res;
    try {
      res = app.saveAffiliateLink(msg.from.id, raw);
    } catch (e) {
      if (!e.status) throw e;
      return reply(msg.chat.id, escapeHtml(e.message));
    }
    const text = res.fresh
      ? `✅ Сохранил твою партнёрскую ссылку:\n${escapeHtml(res.url)}\n\nТеперь в приложении ей можно поделиться в одно нажатие. Я напишу, когда по ней придёт новый человек и когда Telegram начислит звёзды.`
      : `✅ Эта ссылка уже сохранена:\n${escapeHtml(res.url)}`;
    const kb = [[{ text: '📤 Поделиться ссылкой', url: shareUrl(res.url) }]];
    if (earnButton()) kb.push(earnButton());
    return reply(msg.chat.id, text, { reply_markup: { inline_keyboard: kb } });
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
        return reply(msg.chat.id, `Открой приложение кнопкой в меню. Вопросы и предложения: /support\nПроблемы с оплатой: /paysupport\nПравила: /terms${affiliateTerms(config).enabled ? '\nЗвёзды за приглашённых друзей: /earn' : ''}`);
      case '/support':
      case '/paysupport':
        for (const a of config.adminIds) await reply(a, `🆘 ${cmd} от <a href="tg://user?id=${from}">${escapeHtml(displayName(msg.from))}</a> (${from}): ${escapeHtml(args.join(' ') || 'без текста')}`);
        return reply(msg.chat.id, cmd === '/paysupport'
          ? 'Мы получили обращение по оплате и ответим в личке. Если оплата прошла, а услуга не включилась, вернём звёзды.'
          : 'Сообщение передано команде. Можно добавить текст сразу после команды, например: /support не открывается профиль');
      case '/terms': {
        const aff = affiliateTerms(config);
        const affRule = aff.enabled
          ? `\n6. Партнёрская программа работает через Telegram. Вступить в неё можно в профиле бота: партнёр получает ${fmtNum(aff.percent)}% звёзд, которые приглашённые по его ссылке тратят на продвижение. Срок: ${aff.months ? monthsText(aff.months) + ' с первого запуска бота приглашённым' : 'без ограничения'}. Звёзды начисляет Telegram по своим правилам: telegram.org/tos/affiliate-program. Рассылать ссылку незнакомым и спамить ей запрещено.`
          : '';
        return reply(msg.chat.id, '<b>Правила Comn Course</b>\n\n1. Платформа помогает найти студента, который поможет разобраться с учёбой. Договорённости, сроки и оплата обсуждаются напрямую между пользователями, платформа в расчётах не участвует и комиссию не берёт.\n2. Публиковать запросы и анкеты бесплатно. Платно только продвижение: поднять свою анкету или запрос в топ. Это аукцион в звёздах Telegram: ставка от ' + config.prices.bumpMinStars + ' ⭐, кто поставил больше, тот выше. Если продвижение не включилось, напиши /paysupport, и мы вернём звёзды.\n3. Не плати 100% вперёд незнакомым людям, договаривайся о предоплате частями.\n4. Запрещены помощь во время экзамена в реальном времени, мошенничество и спам. За это блокируем.\n5. Отзывы можно оставить только тому, с кем ты связывался через приложение.' + affRule);
      }
      // ---- админ ----
      case '/refund': {
        if (!isAdmin(from)) return;
        const chargeId = args[0];
        const p = chargeId && db.prepare('SELECT * FROM payments WHERE charge_id = ?').get(chargeId);
        if (!p) return reply(msg.chat.id, 'Использование: /refund &lt;charge_id&gt; (список: /payments &lt;user_id&gt;)');
        if (p.status === 'refunded') return reply(msg.chat.id, 'Уже возвращено');
        try {
          await bot.call('refundStarPayment', { user_id: p.user_id, telegram_payment_charge_id: chargeId });
          db.prepare("UPDATE payments SET status = 'refunded' WHERE id = ?").run(p.id);
          await reply(p.user_id, `↩️ Вернули ${p.stars} ⭐ за ${PRODUCT_TITLES[p.product] || p.product}.`);
          return reply(msg.chat.id, `Возвращено ${p.stars} ⭐ пользователю ${p.user_id}`);
        } catch (e) {
          return reply(msg.chat.id, `Ошибка возврата: ${escapeHtml(e.message)}`);
        }
      }
      case '/payments': {
        if (!isAdmin(from)) return;
        const uid = Number(args[0]);
        const rows = db.prepare(`SELECT * FROM payments ${uid ? 'WHERE user_id = ?' : ''} ORDER BY id DESC LIMIT 20`).all(...(uid ? [uid] : []));
        const affOf = (p) => (p.affiliate_nanostars != null ? ` · партнёру ${p.affiliate_user_id || p.affiliate_chat_id}: ${fmtNum(fromNano(p.affiliate_nanostars))}⭐` : '');
        return reply(msg.chat.id, rows.length ? rows.map((p) => `${new Date(p.created_at * 1000).toISOString().slice(0, 16)} · ${p.user_id} · ${p.product} · ${p.stars}⭐ · ${p.status}${affOf(p)}\n<code>${p.charge_id}</code>`).join('\n\n') : 'Платежей нет');
      }
      case '/ban':
      case '/unban': {
        if (!isAdmin(from)) return;
        const uid = Number(args[0]);
        if (!uid) return reply(msg.chat.id, `Использование: ${cmd} &lt;user_id&gt;`);
        db.prepare('UPDATE users SET is_banned = ? WHERE id = ?').run(cmd === '/ban' ? 1 : 0, uid);
        if (cmd === '/ban') db.prepare("UPDATE requests SET status = 'closed' WHERE customer_id = ? AND status = 'open'").run(uid);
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
        ...(affiliateTerms(config).enabled ? [{ command: 'earn', description: 'Звёзды за приглашённых друзей' }] : []),
        { command: 'help', description: 'Помощь' },
        { command: 'terms', description: 'Правила' },
        { command: 'paysupport', description: 'Проблема с оплатой' },
        { command: 'support', description: 'Написать команде' },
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
        const updates = await bot.call('getUpdates', { offset, timeout: 30, allowed_updates: ['message', 'pre_checkout_query'] });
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
