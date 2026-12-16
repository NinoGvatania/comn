import { escapeHtml, displayName } from './telegram.js';

const PRODUCT_TITLES = { placement: 'размещение анкеты', bump: 'поднятие в топ' };

export function createBotHandler({ db, bot, app, config, log = console }) {
  const isAdmin = (id) => config.adminIds.includes(id);
  const reply = (chatId, text, extra = {}) => bot.safe('sendMessage', { chat_id: chatId, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...extra });

  async function handleUpdate(update) {
    try {
      if (update.pre_checkout_query) return await onPreCheckout(update.pre_checkout_query);
      const msg = update.message;
      if (!msg || !msg.from) return;
      app.upsertUser(msg.from);
      if (msg.successful_payment) return await onPaid(msg);
      if (typeof msg.text === 'string' && msg.text.startsWith('/')) return await onCommand(msg);
      if (msg.chat.type === 'private') return await onStart(msg);
    } catch (e) {
      log.error?.('[bot] update failed', e);
    }
  }

  async function onPreCheckout(pq) {
    let ok = false;
    try {
      const p = JSON.parse(pq.invoice_payload);
      const hasProfile = db.prepare('SELECT 1 FROM executor_profiles WHERE user_id = ?').get(pq.from.id);
      ok = p.u === pq.from.id && ['placement', 'bump'].includes(p.p) && pq.currency === 'XTR' && !!hasProfile;
    } catch {}
    await bot.safe('answerPreCheckoutQuery', ok ? { pre_checkout_query_id: pq.id, ok: true } : { pre_checkout_query_id: pq.id, ok: false, error_message: 'Не получилось оформить оплату. Открой приложение и попробуй ещё раз.' });
  }

  async function onPaid(msg) {
    const product = app.applyPayment(msg.from.id, msg.successful_payment);
    if (!product) return;
    const ex = db.prepare('SELECT * FROM executor_profiles WHERE user_id = ?').get(msg.from.id);
    const until = product === 'placement' ? ex?.published_until : ex?.bumped_until;
    const date = until ? new Date(until * 1000).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) : '';
    await reply(msg.chat.id, `✅ Оплачено: ${PRODUCT_TITLES[product] || product}, ${msg.successful_payment.total_amount} ⭐${date ? `\nДействует до ${date} (МСК)` : ''}\n\nЕсли что-то пошло не так, напиши /paysupport`, config.webappUrl ? { reply_markup: app.webAppButton('Открыть Comn Contact', 'profile') } : {});
  }

  async function onStart(msg) {
    const text = `Привет, ${escapeHtml(msg.from.first_name || '')}! Это <b>Comn Contact</b>: студенты помогают студентам.\n\n• Нужна помощь с учёбой? Опиши запрос, и студенты из твоего вуза откликнутся.\n• Хорошо разбираешься в предмете? Заполни анкету исполнителя и бери запросы.\n\nДоговариваетесь напрямую в личке Telegram, платформа комиссию не берёт.`;
    await reply(msg.chat.id, text, config.webappUrl ? { reply_markup: app.webAppButton('Открыть Comn Contact') } : {});
  }

  async function onCommand(msg) {
    const [cmdRaw, ...args] = msg.text.trim().split(/\s+/);
    const cmd = cmdRaw.split('@')[0].toLowerCase();
    const from = msg.from.id;
    switch (cmd) {
      case '/start':
      case '/app':
        return onStart(msg);
      case '/help':
        return reply(msg.chat.id, 'Открой приложение кнопкой в меню. Вопросы и предложения: /support\nПроблемы с оплатой: /paysupport\nПравила: /terms');
      case '/support':
      case '/paysupport':
        for (const a of config.adminIds) await reply(a, `🆘 ${cmd} от <a href="tg://user?id=${from}">${escapeHtml(displayName(msg.from))}</a> (${from}): ${escapeHtml(args.join(' ') || 'без текста')}`);
        return reply(msg.chat.id, cmd === '/paysupport'
          ? 'Мы получили обращение по оплате и ответим в личке. Если оплата прошла, а услуга не включилась, вернём звёзды.'
          : 'Сообщение передано команде. Можно добавить текст сразу после команды, например: /support не открывается профиль');
      case '/terms':
        return reply(msg.chat.id, '<b>Правила Comn Contact</b>\n\n1. Платформа помогает найти студента, который поможет разобраться с учёбой. Договорённости, сроки и оплата обсуждаются напрямую между пользователями, платформа в расчётах не участвует и комиссию не берёт.\n2. Платные услуги (размещение анкеты и поднятие в топ) оплачиваются звёздами Telegram. Если услуга не включилась, напиши /paysupport, и мы вернём звёзды.\n3. Не плати 100% вперёд незнакомым людям, договаривайся о предоплате частями.\n4. Запрещены помощь во время экзамена в реальном времени, мошенничество и спам. За это блокируем.\n5. Отзывы можно оставить только тому, с кем ты связывался через приложение.');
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
        return reply(msg.chat.id, rows.length ? rows.map((p) => `${new Date(p.created_at * 1000).toISOString().slice(0, 16)} · ${p.user_id} · ${p.product} · ${p.stars}⭐ · ${p.status}\n<code>${p.charge_id}</code>`).join('\n\n') : 'Платежей нет');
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
          `Анкет исполнителей: ${one('SELECT COUNT(*) c FROM executor_profiles')}, в каталоге ${one('SELECT COUNT(*) c FROM executor_profiles WHERE published_until > ?', day + 86400)}`,
          `Запросов: ${one('SELECT COUNT(*) c FROM requests')} (за сутки ${one('SELECT COUNT(*) c FROM requests WHERE created_at > ?', day)})`,
          `Откликов за сутки: ${one('SELECT COUNT(*) c FROM responses WHERE created_at > ?', day)}`,
          `Нажатий «Написать» за сутки: ${one('SELECT COUNT(*) c FROM contacts WHERE created_at > ?', day)}`,
          `Отзывов: ${one('SELECT COUNT(*) c FROM reviews')}`,
          `Звёзд получено: ${one("SELECT COALESCE(SUM(stars),0) c FROM payments WHERE status = 'paid'")}`,
        ];
        return reply(msg.chat.id, lines.join('\n'));
      }
      default:
        return onStart(msg);
    }
  }

  async function setup() {
    if (!config.botToken) return;
    await bot.safe('setMyCommands', {
      commands: [
        { command: 'start', description: 'Открыть Comn Contact' },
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
