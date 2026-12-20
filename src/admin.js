import crypto from 'node:crypto';
import { escapeHtml, validateInitData, displayName } from './telegram.js';
import { fromNano } from './affiliate.js';

// ---------- Админка ----------
// Веб-панель для команды: сводка, пользователи, запросы, отзывы, жалобы, платежи, обращения, журнал действий.
// Открывается на своём адресе (ADMIN_URL, например https://admin.comncourse.com) или по пути /admin.
// Пароля нет: админ пишет боту /admin и получает одноразовую ссылку на 10 минут. По ней ставится cookie
// на 30 дней. Доступ проверяется на каждом запросе по ADMIN_IDS: кого убрали из списка, тот сразу теряет доступ.
// Из Telegram (мини-приложение) панель пускает и по подписи initData.

const now = () => Math.floor(Date.now() / 1000);
const DAY = 86400;
const LOGIN_TTL = 10 * 60;
const SESSION_TTL = 30 * DAY;
const COOKIE = 'cc_admin';

const PRODUCT_TITLES = { placement: 'размещение анкеты', bump: 'поднятие анкеты в топ', request_bump: 'поднятие запроса в топ' };
const num = (n) => Number(n).toLocaleString('ru-RU');

class AdminError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const bad = (m) => new AdminError(400, m);

export function createAdmin({ db, bot, config, getUser, photoOf = () => null, log = console }) {
  const q = (sql) => db.prepare(sql);
  const isAdmin = (id) => config.adminIds.includes(Number(id));

  db.exec(`
    -- Переписка с командой: входящие от людей (in) и ответы команды (out)
    CREATE TABLE IF NOT EXISTS support_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      direction TEXT NOT NULL,           -- in | out
      text TEXT NOT NULL DEFAULT '',
      topic TEXT NOT NULL DEFAULT '',    -- payment: вопрос по оплате
      admin_id INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS support_user ON support_messages(user_id, id);
    -- Что делали админы: кто, что, с кем
    CREATE TABLE IF NOT EXISTS admin_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      admin_id INTEGER NOT NULL,
      action TEXT NOT NULL,
      target TEXT NOT NULL DEFAULT '',
      details TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL
    );
  `);
  const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  // Жалоба разобрана: когда и кем
  if (!cols('complaints').includes('resolved_at')) db.exec('ALTER TABLE complaints ADD COLUMN resolved_at INTEGER');
  if (!cols('complaints').includes('resolved_by')) db.exec('ALTER TABLE complaints ADD COLUMN resolved_by INTEGER');
  // Запрос снят модератором: автор не может открыть его снова
  if (!cols('requests').includes('moderated')) db.exec('ALTER TABLE requests ADD COLUMN moderated INTEGER NOT NULL DEFAULT 0');
  // Причина блокировки и когда заблокировали
  if (!cols('users').includes('ban_reason')) db.exec('ALTER TABLE users ADD COLUMN ban_reason TEXT');
  if (!cols('users').includes('banned_at')) db.exec('ALTER TABLE users ADD COLUMN banned_at INTEGER');

  const audit = (adminId, action, target = '', details = '') =>
    q('INSERT INTO admin_log (admin_id, action, target, details, created_at) VALUES (?, ?, ?, ?, ?)').run(adminId || 0, action, String(target), String(details || '').slice(0, 500), now());

  // ---------- общие действия (ими пользуются и команды бота) ----------
  const logSupport = (userId, direction, text, { topic = '', adminId = null } = {}) =>
    q('INSERT INTO support_messages (user_id, direction, text, topic, admin_id, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(userId, direction, String(text || '').slice(0, 4000), topic, adminId, now());

  const setBanned = (userId, banned, { adminId = 0, reason = '' } = {}) => {
    const u = getUser(userId);
    if (!u) throw new AdminError(404, 'Пользователь не найден');
    q('UPDATE users SET is_banned = ?, ban_reason = ?, banned_at = ? WHERE id = ?').run(banned ? 1 : 0, banned ? reason || null : null, banned ? now() : null, userId);
    let closed = 0;
    if (banned) closed = q("UPDATE requests SET status = 'closed', closed_at = ? WHERE customer_id = ? AND status IN ('open', 'expired')").run(now(), userId).changes;
    audit(adminId, banned ? 'ban' : 'unban', userId, reason);
    return { ok: true, closed };
  };

  const refundPayment = async (p, { adminId = 0 } = {}) => {
    if (!p) throw new AdminError(404, 'Платёж не найден');
    if (p.status === 'refunded') throw bad('Уже возвращено');
    try {
      await bot.call('refundStarPayment', { user_id: p.user_id, telegram_payment_charge_id: p.charge_id });
    } catch (e) {
      throw new AdminError(502, `Telegram не принял возврат: ${e.message}`);
    }
    q("UPDATE payments SET status = 'refunded' WHERE id = ?").run(p.id);
    await bot.safe('sendMessage', {
      chat_id: p.user_id,
      parse_mode: 'HTML',
      text: `↩️ <b>Вернули ${num(p.stars)} ⭐</b>\n\nЗа ${PRODUCT_TITLES[p.product] || escapeHtml(p.product)}. Звёзды уже на твоём балансе в Telegram.`,
    });
    audit(adminId, 'refund', p.user_id, `${p.stars} ⭐ · ${p.charge_id}`);
    return { ok: true };
  };

  const sendReply = async (userId, text, { adminId = 0 } = {}) => {
    const sent = await bot.safe('sendMessage', {
      chat_id: userId,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      text: `💬 <b>Ответ команды Comn Course</b>\n\n${escapeHtml(text)}\n\n<i>Чтобы ответить, просто напиши сюда.</i>`,
    });
    if (sent) {
      logSupport(userId, 'out', text, { adminId });
      audit(adminId, 'reply', userId, text.slice(0, 120));
    }
    return !!sent;
  };

  // ---------- вход ----------
  const key = crypto.createHash('sha256').update('admin:' + (config.botToken || 'dev')).digest();
  const sign = (s) => crypto.createHmac('sha256', key).update(s).digest('base64url');
  const sameSig = (a, b) => {
    const x = Buffer.from(a || '');
    const y = Buffer.from(b || '');
    return x.length === y.length && crypto.timingSafeEqual(x, y);
  };
  const metaGet = (k) => q('SELECT value FROM meta WHERE key = ?').get(k)?.value;
  const metaSet = (k, v) => q('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, String(v));
  // «Выйти везде»: сессии, выданные раньше этой отметки, недействительны
  const sessionsAfter = () => Number(metaGet('admin_sessions_after') || 0);

  const adminBase = () => (config.adminUrl || (config.webappUrl ? config.webappUrl + '/admin' : '')).replace(/\/$/, '');
  // Одноразовая ссылка для входа: id.срок.случайное.подпись
  const loginLink = (adminId) => {
    if (!isAdmin(adminId)) return null;
    const body = `${adminId}.${now() + LOGIN_TTL}.${crypto.randomBytes(9).toString('base64url')}`;
    return `${adminBase()}/login?t=${body}.${sign('l.' + body)}`;
  };
  const useLoginToken = (t) => {
    const [id, exp, nonce, sig] = String(t || '').split('.');
    const body = `${id}.${exp}.${nonce}`;
    if (!sig || !sameSig(sig, sign('l.' + body))) return null;
    if (Number(exp) < now() || !isAdmin(id)) return null;
    // Ссылка работает один раз
    if (metaGet('admin_login_' + nonce)) return null;
    metaSet('admin_login_' + nonce, now());
    q("DELETE FROM meta WHERE key LIKE 'admin_login_%' AND CAST(value AS INTEGER) < ?").run(now() - 2 * LOGIN_TTL);
    return Number(id);
  };
  const sessionToken = (adminId) => {
    const body = `${adminId}.${now()}.${now() + SESSION_TTL}`;
    return `${body}.${sign('s.' + body)}`;
  };
  const sessionAdmin = (t) => {
    const [id, iat, exp, sig] = String(t || '').split('.');
    if (!sig || !sameSig(sig, sign(`s.${id}.${iat}.${exp}`))) return null;
    if (Number(exp) < now() || Number(iat) < sessionsAfter() || !isAdmin(id)) return null;
    return Number(id);
  };
  const cookieOf = (req, name) => {
    for (const part of String(req.headers.cookie || '').split(';')) {
      const [k, ...v] = part.trim().split('=');
      if (k === name) return decodeURIComponent(v.join('='));
    }
    return null;
  };
  const secure = () => (config.adminUrl || config.webappUrl || '').startsWith('https://');
  const setCookie = (value, maxAge) =>
    `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure() ? '; Secure' : ''}`;

  // Кто открыл панель: по cookie или по initData мини-приложения. null, если не админ
  const whoIs = (req) => {
    const fromCookie = sessionAdmin(cookieOf(req, COOKIE));
    if (fromCookie) return fromCookie;
    const header = req.headers['authorization'] || '';
    if (header.startsWith('tma ')) {
      const id = validateInitData(header.slice(4), config.botToken)?.user?.id;
      if (id && isAdmin(id)) return id;
    }
    if (config.devAuth && req.headers['x-dev-admin']) {
      const id = Number(req.headers['x-dev-admin']);
      if (isAdmin(id)) return id;
    }
    return null;
  };

  // Панель на своём поддомене (admin.…): там корень сайта и есть админка
  const adminHost = (() => {
    try {
      const u = new URL(config.adminUrl || 'http://x');
      return config.adminUrl && (u.pathname === '/' || u.pathname === '') ? u.host : null;
    } catch {
      return null;
    }
  })();
  const isAdminHost = (req) => {
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase();
    return (adminHost && host === adminHost.toLowerCase()) || host.startsWith('admin.');
  };

  // ---------- данные ----------
  const pageOf = (query) => {
    const limit = Math.min(Math.max(Number(query.limit) || 50, 1), 200);
    const offset = Math.max(Number(query.offset) || 0, 0);
    return { limit, offset };
  };
  const like = (s) => `%${String(s).replace(/[\\%_]/g, (c) => '\\' + c)}%`;
  const person = (u) =>
    u
      ? { id: u.id, name: displayName(u), username: u.username || null, photo: photoOf(u), is_banned: !!u.is_banned }
      : null;
  const personById = (id) => person(getUser(id)) || { id, name: `id ${id}`, username: null, photo: null, is_banned: false };

  const routes = [];
  const route = (method, pattern, handler) => {
    const keys = [];
    const re = new RegExp('^/api/admin' + pattern.replace(/:(\w+)/g, (_, k) => (keys.push(k), '(-?\\d+)')) + '$');
    routes.push({ method, re, keys, handler });
  };

  route('GET', '/me', ({ admin }) => ({ id: admin, user: personById(admin), admins: config.adminIds.map(personById) }));

  // Сводка: итоги, сегодня, 30 дней по дням
  route('GET', '/stats', () => {
    const t = now();
    const day = t - DAY;
    const one = (sql, ...a) => q(sql).get(...a).c;
    const totals = {
      users: one('SELECT COUNT(*) c FROM users'),
      banned: one('SELECT COUNT(*) c FROM users WHERE is_banned = 1'),
      executors: one('SELECT COUNT(*) c FROM executor_profiles'),
      executors_visible: one('SELECT COUNT(*) c FROM executor_profiles p JOIN users u ON u.id = p.user_id WHERE p.is_hidden = 0 AND u.is_banned = 0'),
      requests: one('SELECT COUNT(*) c FROM requests'),
      requests_open: one("SELECT COUNT(*) c FROM requests WHERE status = 'open'"),
      responses: one('SELECT COUNT(*) c FROM responses'),
      contacts: one('SELECT COUNT(*) c FROM contacts'),
      reviews: one('SELECT COUNT(*) c FROM reviews'),
      stars: one("SELECT COALESCE(SUM(stars), 0) c FROM payments WHERE status = 'paid'"),
      refunded: one("SELECT COALESCE(SUM(stars), 0) c FROM payments WHERE status = 'refunded'"),
      affiliate_stars: fromNano(one("SELECT COALESCE(SUM(affiliate_nanostars), 0) c FROM payments WHERE status = 'paid'")),
      bumped_executors: one('SELECT COUNT(*) c FROM executor_profiles WHERE bumped_until > ?', t),
      bumped_requests: one("SELECT COUNT(*) c FROM requests WHERE bumped_until > ? AND status = 'open'", t),
    };
    const today = {
      users: one('SELECT COUNT(*) c FROM users WHERE created_at > ?', day),
      active: one('SELECT COUNT(*) c FROM users WHERE last_seen_at > ?', day),
      requests: one('SELECT COUNT(*) c FROM requests WHERE created_at > ?', day),
      responses: one('SELECT COUNT(*) c FROM responses WHERE created_at > ?', day),
      contacts: one('SELECT COUNT(*) c FROM contacts WHERE created_at > ?', day),
      stars: one("SELECT COALESCE(SUM(stars), 0) c FROM payments WHERE status = 'paid' AND created_at > ?", day),
    };
    const inbox = {
      complaints: one('SELECT COUNT(*) c FROM complaints WHERE resolved_at IS NULL'),
      support: unansweredCount(),
    };
    // По дням (по Москве), последние 30
    const days = 30;
    const msk = 3 * 3600;
    const start = Math.floor((t + msk) / DAY) * DAY - msk - (days - 1) * DAY;
    const series = (table, extra = '', expr = 'COUNT(*)') => {
      const rows = q(`SELECT CAST((created_at + ${msk}) / ${DAY} AS INTEGER) AS d, ${expr} AS c FROM ${table} WHERE created_at >= ? ${extra} GROUP BY d`).all(start);
      const map = new Map(rows.map((r) => [r.d, r.c]));
      const first = Math.floor((start + msk) / DAY);
      return Array.from({ length: days }, (_, i) => map.get(first + i) || 0);
    };
    const labels = Array.from({ length: days }, (_, i) => new Date((start + i * DAY + msk) * 1000).toISOString().slice(5, 10));
    const sources = q(`SELECT CASE WHEN substr(start_param, 1, 5) = '_tgr_' THEN 'партнёрские ссылки' WHEN start_param LIKE 'user%' THEN 'ссылки на профили'
        WHEN start_param LIKE 'request%' THEN 'ссылки на запросы' ELSE start_param END AS s, COUNT(*) AS c
      FROM users WHERE start_param IS NOT NULL AND created_at > ? GROUP BY s ORDER BY c DESC LIMIT 8`).all(t - 30 * DAY);
    const universities = q(`SELECT j.value AS name, COUNT(*) AS c FROM executor_profiles p, json_each(p.universities) j GROUP BY j.value ORDER BY c DESC LIMIT 8`).all();
    return {
      totals,
      today,
      inbox,
      daily: {
        labels,
        users: series('users'),
        requests: series('requests'),
        contacts: series('contacts'),
        stars: series('payments', "AND status = 'paid'", 'SUM(stars)'),
      },
      sources,
      universities,
    };
  });

  // ---------- воронка ----------
  // Когорта: люди, которые пришли за период, и что они успели сделать до сегодня. Шаги вложенные:
  // на шаге считаем тех, кто прошёл его и все предыдущие, поэтому разница между шагами и есть отвал.
  const MSK = 3 * 3600;
  const SOURCE_SQL = {
    none: 'u.start_param IS NULL',
    partner: "substr(u.start_param, 1, 5) = '_tgr_'",
    links: "(u.start_param LIKE 'user%' OR u.start_param LIKE 'request%')",
  };
  const sourceWhere = (source) => {
    if (!source || source === 'all') return { sql: '', args: [] };
    if (SOURCE_SQL[source]) return { sql: ' AND ' + SOURCE_SQL[source], args: [] };
    if (source.startsWith('tag:')) return { sql: ' AND u.start_param = ?', args: [source.slice(4)] };
    throw bad('Неизвестный источник');
  };
  const median = (xs) => {
    if (!xs.length) return null;
    const a = [...xs].sort((x, y) => x - y);
    const m = a.length >> 1;
    return Math.round(a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2);
  };
  // steps: [{ key, title, at(row) → время шага или null }]
  const funnelOf = (rows, steps) => {
    const out = steps.map((st) => ({ key: st.key, title: st.title, hint: st.hint || '', count: 0, waits: [] }));
    for (const r of rows) {
      let prev = null;
      for (let i = 0; i < steps.length; i++) {
        const at = steps[i].at(r);
        if (at == null) break;
        out[i].count++;
        // Время до шага считаем, только если шаг шёл после предыдущего (написать из каталога можно и до отклика)
        if (i > 0 && prev != null && at >= prev) out[i].waits.push(at - prev);
        prev = Math.max(at, prev ?? at);
      }
    }
    return out.map(({ waits, ...st }) => ({ ...st, wait: median(waits) }));
  };

  route('GET', '/funnel', ({ query }) => {
    const t = now();
    const PERIODS = { 7: 7, 30: 30, 90: 90 };
    const period = query.period === 'all' ? 'all' : PERIODS[query.period] ? String(query.period) : '30';
    const from = period === 'all' ? 0 : t - PERIODS[period] * DAY;
    const src = sourceWhere(String(query.source || 'all'));
    // По неделям: последние 8 недель, неделя с понедельника по Москве
    const dayNo = (ts) => Math.floor((ts + MSK) / DAY);
    const weekStart = (ts) => {
      const d = dayNo(ts);
      return (d - ((d + 3) % 7)) * DAY - MSK; // 1 января 1970 был четверг
    };
    const weeksFrom = weekStart(t) - 7 * 7 * DAY;
    const rows = q(`SELECT u.id, u.created_at, u.app_opened_at,
        (SELECT MIN(created_at) FROM requests WHERE customer_id = u.id) AS req_at,
        (SELECT MIN(rs.created_at) FROM responses rs JOIN requests r ON r.id = rs.request_id WHERE r.customer_id = u.id) AS got_resp_at,
        (SELECT MIN(c.created_at) FROM contacts c JOIN requests r ON r.id = c.request_id WHERE r.customer_id = u.id) AS req_contact_at,
        (SELECT MIN(created_at) FROM reviews WHERE author_id = u.id AND role = 'executor') AS rated_exec_at,
        (SELECT MIN(created_at) FROM contacts WHERE from_user = u.id AND request_id IS NULL AND role = 'executor') AS direct_at,
        p.created_at AS profile_at,
        (SELECT MIN(created_at) FROM responses WHERE executor_id = u.id) AS responded_at,
        (SELECT MIN(created_at) FROM contacts WHERE (to_user = u.id AND role = 'executor') OR (from_user = u.id AND role = 'customer')) AS exec_contact_at,
        (SELECT MIN(created_at) FROM reviews WHERE target_id = u.id AND role = 'executor') AS got_review_at,
        (SELECT COUNT(*) FROM activity_days a WHERE a.user_id = u.id) AS active_days
      FROM users u LEFT JOIN executor_profiles p ON p.user_id = u.id
      WHERE u.created_at >= ?${src.sql}`).all(Math.min(from, weeksFrom), ...src.args);
    const cohort = rows.filter((r) => r.created_at >= from);

    const opened = (r) => r.app_opened_at ?? null;
    const customerSteps = [
      { key: 'came', title: 'Пришли', hint: 'запустили бота или приложение', at: (r) => r.created_at },
      { key: 'opened', title: 'Открыли приложение', at: opened },
      { key: 'request', title: 'Создали запрос', at: (r) => r.req_at },
      { key: 'response', title: 'Получили отклик', at: (r) => r.got_resp_at },
      { key: 'contact', title: 'Связались', hint: 'кто-то нажал «Написать» по запросу', at: (r) => r.req_contact_at },
      { key: 'review', title: 'Оценили исполнителя', at: (r) => r.rated_exec_at },
    ];
    const executorSteps = [
      { key: 'came', title: 'Пришли', hint: 'запустили бота или приложение', at: (r) => r.created_at },
      { key: 'opened', title: 'Открыли приложение', at: opened },
      { key: 'profile', title: 'Заполнили анкету', at: (r) => r.profile_at },
      { key: 'responded', title: 'Откликнулись на запрос', at: (r) => r.responded_at },
      { key: 'contact', title: 'С ними связались', hint: 'нажали «Написать» с той или другой стороны', at: (r) => r.exec_contact_at },
      { key: 'review', title: 'Получили отзыв', at: (r) => r.got_review_at },
    ];
    const isOpened = (r) => r.app_opened_at != null;
    const side = {
      // Написали исполнителю прямо из каталога, без своего запроса
      direct: cohort.filter((r) => isOpened(r) && r.direct_at && !r.req_at).length,
      // Исполнителю написали, хотя он не откликался: нашли в каталоге
      exec_contacted_no_response: cohort.filter((r) => r.profile_at && r.exec_contact_at && !r.responded_at).length,
      opened: cohort.filter(isOpened).length,
      returned: cohort.filter((r) => isOpened(r) && r.active_days >= 2).length,
    };

    // Запросы за период: что с ними стало
    const reqs = q(`SELECT r.id, r.created_at, r.closed_at, r.status, r.chosen_executor_id, r.moderated,
        (SELECT MIN(created_at) FROM responses WHERE request_id = r.id) AS first_resp_at,
        (SELECT COUNT(*) FROM responses WHERE request_id = r.id) AS responses,
        (SELECT MIN(created_at) FROM contacts WHERE request_id = r.id) AS contact_at,
        (SELECT MIN(v.created_at) FROM reviews v WHERE v.author_id = r.customer_id AND v.role = 'executor'
           AND v.target_id IN (SELECT executor_id FROM responses WHERE request_id = r.id)) AS review_at
      FROM requests r JOIN users u ON u.id = r.customer_id
      WHERE r.created_at >= ?${src.sql}`).all(from, ...src.args);
    const requestSteps = [
      { key: 'created', title: 'Опубликованы', at: (r) => r.created_at },
      { key: 'response', title: 'Есть отклик', at: (r) => r.first_resp_at },
      { key: 'contact', title: 'Был контакт', hint: 'нажали «Написать» по запросу', at: (r) => r.contact_at },
      { key: 'chosen', title: 'Выбран исполнитель', at: (r) => (r.chosen_executor_id ? r.closed_at ?? r.contact_at ?? r.first_resp_at : null) },
      { key: 'review', title: 'Заказчик оценил', at: (r) => r.review_at },
    ];
    const answered = reqs.filter((r) => r.first_resp_at);
    const requestStats = {
      within_day: answered.filter((r) => r.first_resp_at - r.created_at <= DAY).length,
      first_response: median(answered.map((r) => r.first_resp_at - r.created_at)),
      avg_responses: answered.length ? Math.round((answered.reduce((a, r) => a + r.responses, 0) / answered.length) * 10) / 10 : 0,
      // Открытые, висят больше суток и без единого отклика: им нужна помощь
      waiting: reqs.filter((r) => r.status === 'open' && !r.first_resp_at && t - r.created_at > DAY).length,
      closed_no_choice: reqs.filter((r) => r.status === 'closed' && !r.chosen_executor_id && !r.moderated).length,
    };

    // По неделям: доля пришедших, дошедших до ключевых шагов
    const weeks = [];
    for (let i = 0; i < 8; i++) {
      const ws = weeksFrom + i * 7 * DAY;
      const list = rows.filter((r) => r.created_at >= ws && r.created_at < ws + 7 * DAY);
      const c = funnelOf(list, customerSteps).map((s) => s.count);
      const e = funnelOf(list, executorSteps).map((s) => s.count);
      weeks.push({
        start: ws,
        came: list.length,
        opened: c[1],
        request: c[2],
        response: c[3],
        contact: c[4],
        profile: e[2],
        responded: e[3],
        exec_contact: e[4],
      });
    }

    // Источники за период, чтобы выбрать в фильтре
    const sources = q(`SELECT CASE WHEN start_param IS NULL THEN 'none' WHEN substr(start_param, 1, 5) = '_tgr_' THEN 'partner'
          WHEN start_param LIKE 'user%' OR start_param LIKE 'request%' THEN 'links' ELSE 'tag:' || start_param END AS id, COUNT(*) AS c
        FROM users WHERE created_at >= ? GROUP BY id ORDER BY c DESC LIMIT 20`).all(from);
    const tracked = Number(metaGet('funnel_since') || 0);
    return {
      period,
      from,
      came: cohort.length,
      customer: funnelOf(cohort, customerSteps),
      executor: funnelOf(cohort, executorSteps),
      requests: { total: reqs.length, steps: funnelOf(reqs, requestSteps), ...requestStats },
      side,
      weeks,
      sources,
      // С какого момента пишутся открытия приложения и дни заходов. До этого: только по действиям
      tracked_since: tracked && tracked > from ? tracked : null,
    };
  });

  // Пользователи: поиск по id, имени, нику; фильтры
  route('GET', '/users', ({ query }) => {
    const { limit, offset } = pageOf(query);
    const where = [];
    const args = [];
    const s = String(query.q || '').trim().replace(/^@/, '');
    if (s) {
      if (/^-?\d+$/.test(s)) {
        where.push('u.id = ?');
        args.push(Number(s));
      } else {
        where.push("(u.first_name || ' ' || u.last_name LIKE ? ESCAPE '\\' OR u.username LIKE ? ESCAPE '\\')");
        args.push(like(s), like(s));
      }
    }
    if (query.filter === 'banned') where.push('u.is_banned = 1');
    if (query.filter === 'executors') where.push('p.user_id IS NOT NULL');
    if (query.filter === 'new') where.push(`u.created_at > ${now() - 7 * DAY}`);
    const order = query.sort === 'seen' ? 'u.last_seen_at DESC' : 'u.created_at DESC';
    const sql = `FROM users u LEFT JOIN executor_profiles p ON p.user_id = u.id ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`;
    const total = q(`SELECT COUNT(*) c ${sql}`).get(...args).c;
    const rows = q(`SELECT u.*, p.user_id IS NOT NULL AS is_executor, p.university AS exec_university, p.universities AS exec_universities,
        (SELECT COUNT(*) FROM requests r WHERE r.customer_id = u.id) AS requests,
        (SELECT COUNT(*) FROM complaints c WHERE c.target_id = u.id) AS complaints
      ${sql} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...args, limit, offset);
    return {
      total,
      items: rows.map((u) => ({
        ...person(u),
        // Несколько вузов в анкете: «НИУ ВШЭ +1»
        university: (() => {
          const l = JSON.parse(u.exec_universities || '[]');
          // Своего вуза у пользователя нет: показываем вузы анкеты исполнителя
          return l.length ? l[0] + (l.length > 1 ? ` +${l.length - 1}` : '') : u.exec_university || '';
        })(),
        is_executor: !!u.is_executor,
        requests: u.requests,
        complaints: u.complaints,
        start_param: u.start_param,
        created_at: u.created_at,
        last_seen_at: u.last_seen_at,
      })),
    };
  });

  const ratingOf = (userId, role) => {
    const r = q('SELECT COUNT(*) AS count, AVG(rating) AS avg FROM reviews WHERE target_id = ? AND role = ?').get(userId, role);
    return { count: r.count, avg: r.avg ? Math.round(r.avg * 10) / 10 : null };
  };
  const reviewRow = (r) => ({ ...r, author: personById(r.author_id), target: personById(r.target_id) });
  const complaintRow = (c) => ({ ...c, author: personById(c.author_id), target: personById(c.target_id), resolved_by: c.resolved_by ? personById(c.resolved_by) : null });

  route('GET', '/users/:id', ({ params }) => {
    const u = getUser(params.id);
    if (!u) throw new AdminError(404, 'Пользователь не найден');
    const p = q('SELECT * FROM executor_profiles WHERE user_id = ?').get(u.id);
    const parse = (s) => {
      try {
        return JSON.parse(s || '[]');
      } catch {
        return [];
      }
    };
    return {
      user: {
        ...person(u),
        first_name: u.first_name,
        last_name: u.last_name,
        created_at: u.created_at,
        last_seen_at: u.last_seen_at,
        start_param: u.start_param,
        referrer: u.referrer_id ? personById(u.referrer_id) : null,
        affiliate_link: u.affiliate_link || null,
        ban_reason: u.ban_reason || null,
        banned_at: u.banned_at || null,
        invited: q('SELECT COUNT(*) c FROM users WHERE referrer_id = ? AND id != ?').get(u.id, u.id).c,
      },
      executor: p
        ? {
            university: parse(p.universities).join(', ') || p.university,
            universities: parse(p.universities).length ? parse(p.universities) : [p.university].filter(Boolean),
            subjects: parse(p.subjects),
            work_types: parse(p.work_types),
            about: p.about,
            price_from: p.price_from,
            is_hidden: !!p.is_hidden,
            bumped_until: p.bumped_until,
            bump_stars: p.bump_stars,
            created_at: p.created_at,
          }
        : null,
      ratings: { executor: ratingOf(u.id, 'executor'), customer: ratingOf(u.id, 'customer') },
      stats: {
        requests: q('SELECT COUNT(*) c FROM requests WHERE customer_id = ?').get(u.id).c,
        responses: q('SELECT COUNT(*) c FROM responses WHERE executor_id = ?').get(u.id).c,
        contacts_in: q('SELECT COUNT(*) c FROM contacts WHERE to_user = ?').get(u.id).c,
        contacts_out: q('SELECT COUNT(*) c FROM contacts WHERE from_user = ?').get(u.id).c,
      },
      requests: q('SELECT id, title, category, subject, status, moderated, bumped_until, created_at FROM requests WHERE customer_id = ? ORDER BY id DESC LIMIT 30').all(u.id),
      reviews_about: q('SELECT * FROM reviews WHERE target_id = ? ORDER BY id DESC LIMIT 50').all(u.id).map(reviewRow),
      reviews_by: q('SELECT * FROM reviews WHERE author_id = ? ORDER BY id DESC LIMIT 50').all(u.id).map(reviewRow),
      complaints_about: q('SELECT * FROM complaints WHERE target_id = ? ORDER BY id DESC LIMIT 50').all(u.id).map(complaintRow),
      complaints_by: q('SELECT * FROM complaints WHERE author_id = ? ORDER BY id DESC LIMIT 50').all(u.id).map(complaintRow),
      payments: q('SELECT * FROM payments WHERE user_id = ? ORDER BY id DESC LIMIT 50').all(u.id).map(paymentRow),
      support: q('SELECT * FROM support_messages WHERE user_id = ? ORDER BY id DESC LIMIT 20').all(u.id).reverse(),
    };
  });

  route('POST', '/users/:id/ban', ({ admin, params, body }) => {
    if (isAdmin(params.id)) throw bad('Админа заблокировать нельзя');
    return setBanned(params.id, body.banned !== false, { adminId: admin, reason: String(body.reason || '').trim().slice(0, 300) });
  });

  route('POST', '/users/:id/executor-visibility', ({ admin, params, body }) => {
    const r = q('UPDATE executor_profiles SET is_hidden = ? WHERE user_id = ?').run(body.hidden ? 1 : 0, params.id);
    if (!r.changes) throw new AdminError(404, 'Анкеты нет');
    audit(admin, body.hidden ? 'hide_executor' : 'show_executor', params.id);
    return { ok: true };
  });

  route('POST', '/users/:id/message', async ({ admin, params, body }) => {
    const text = String(body.text || '').trim();
    if (!text) throw bad('Напиши текст');
    if (text.length > 3500) throw bad('Слишком длинное сообщение');
    if (!getUser(params.id)) throw new AdminError(404, 'Пользователь не найден');
    if (!(await sendReply(params.id, text, { adminId: admin }))) throw new AdminError(502, 'Не доставлено: человек не открывал бота или заблокировал его');
    return { ok: true };
  });

  // Запросы
  route('GET', '/requests', ({ query }) => {
    const { limit, offset } = pageOf(query);
    const where = [];
    const args = [];
    const s = String(query.q || '').trim();
    if (/^#?\d+$/.test(s)) {
      where.push('(rq.id = ? OR rq.customer_id = ?)');
      args.push(Number(s.replace('#', '')), Number(s.replace('#', '')));
    } else if (s) {
      where.push("(rq.title LIKE ? ESCAPE '\\' OR rq.description LIKE ? ESCAPE '\\' OR rq.subject LIKE ? ESCAPE '\\')");
      args.push(like(s), like(s), like(s));
    }
    if (query.status === 'open') where.push("rq.status = 'open'");
    if (query.status === 'expired') where.push("rq.status = 'expired'");
    if (query.status === 'closed') where.push("rq.status = 'closed' AND rq.moderated = 0");
    if (query.status === 'removed') where.push('rq.moderated = 1');
    if (query.status === 'bumped') where.push(`rq.bumped_until > ${now()}`);
    const sql = `FROM requests rq ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`;
    const total = q(`SELECT COUNT(*) c ${sql}`).get(...args).c;
    const rows = q(`SELECT rq.*, (SELECT COUNT(*) FROM responses r WHERE r.request_id = rq.id) AS responses_count
      ${sql} ORDER BY rq.id DESC LIMIT ? OFFSET ?`).all(...args, limit, offset);
    return { total, items: rows.map((r) => ({ ...r, customer: personById(r.customer_id), is_bumped: r.bumped_until > now() })) };
  });

  route('GET', '/requests/:id', ({ params }) => {
    const r = q('SELECT * FROM requests WHERE id = ?').get(params.id);
    if (!r) throw new AdminError(404, 'Запрос не найден');
    return {
      ...r,
      is_bumped: r.bumped_until > now(),
      customer: personById(r.customer_id),
      chosen: r.chosen_executor_id ? personById(r.chosen_executor_id) : null,
      responses: q('SELECT * FROM responses WHERE request_id = ? ORDER BY id').all(r.id).map((x) => ({ ...x, executor: personById(x.executor_id) })),
      complaints: q('SELECT * FROM complaints WHERE request_id = ? ORDER BY id DESC').all(r.id).map(complaintRow),
    };
  });

  // Снять запрос с публикации: закрыт, автор не откроет его снова. Автору пишем, почему
  route('POST', '/requests/:id/remove', async ({ admin, params, body }) => {
    const r = q('SELECT * FROM requests WHERE id = ?').get(params.id);
    if (!r) throw new AdminError(404, 'Запрос не найден');
    const reason = String(body.reason || '').trim().slice(0, 500);
    q("UPDATE requests SET status = 'closed', closed_at = COALESCE(closed_at, ?), moderated = 1, bumped_until = 0 WHERE id = ?").run(now(), r.id);
    audit(admin, 'remove_request', r.id, reason);
    if (body.notify !== false) {
      await bot.safe('sendMessage', {
        chat_id: r.customer_id,
        parse_mode: 'HTML',
        text: `🚫 <b>Запрос снят с публикации</b>\n\n«${escapeHtml(r.title)}» нарушает правила Comn Course.${reason ? `\n<blockquote>${escapeHtml(reason)}</blockquote>` : ''}\n\nЕсли это ошибка, просто напиши сюда.`,
      });
    }
    return { ok: true };
  });
  route('POST', '/requests/:id/restore', ({ admin, params }) => {
    const r = q('SELECT * FROM requests WHERE id = ?').get(params.id);
    if (!r) throw new AdminError(404, 'Запрос не найден');
    q("UPDATE requests SET status = 'open', closed_at = NULL, moderated = 0 WHERE id = ?").run(r.id);
    audit(admin, 'restore_request', r.id);
    return { ok: true };
  });

  // Отзывы
  route('GET', '/reviews', ({ query }) => {
    const { limit, offset } = pageOf(query);
    const where = [];
    const args = [];
    const s = String(query.q || '').trim();
    if (/^\d+$/.test(s)) {
      where.push('(author_id = ? OR target_id = ?)');
      args.push(Number(s), Number(s));
    } else if (s) {
      where.push("text LIKE ? ESCAPE '\\'");
      args.push(like(s));
    }
    if (query.rating === 'low') where.push('rating <= 2');
    if (query.rating === 'text') where.push("text != ''");
    const sql = `FROM reviews ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`;
    const total = q(`SELECT COUNT(*) c ${sql}`).get(...args).c;
    return { total, items: q(`SELECT * ${sql} ORDER BY id DESC LIMIT ? OFFSET ?`).all(...args, limit, offset).map(reviewRow) };
  });
  route('DELETE', '/reviews/:id', ({ admin, params }) => {
    const r = q('SELECT * FROM reviews WHERE id = ?').get(params.id);
    if (!r) throw new AdminError(404, 'Отзыв не найден');
    q('DELETE FROM reviews WHERE id = ?').run(r.id);
    audit(admin, 'delete_review', r.target_id, `${r.rating}★ от ${r.author_id}: ${r.text}`);
    return { ok: true };
  });

  // Жалобы
  route('GET', '/complaints', ({ query }) => {
    const { limit, offset } = pageOf(query);
    const where = query.status === 'resolved' ? 'WHERE resolved_at IS NOT NULL' : query.status === 'all' ? '' : 'WHERE resolved_at IS NULL';
    const total = q(`SELECT COUNT(*) c FROM complaints ${where}`).get().c;
    const rows = q(`SELECT c.*, (SELECT COUNT(*) FROM complaints c2 WHERE c2.target_id = c.target_id) AS target_total,
        (SELECT title FROM requests r WHERE r.id = c.request_id) AS request_title
      FROM complaints c ${where} ORDER BY c.id DESC LIMIT ? OFFSET ?`).all(limit, offset);
    return { total, items: rows.map(complaintRow) };
  });
  route('POST', '/complaints/:id/resolve', ({ admin, params, body }) => {
    const done = body.resolved !== false;
    const r = q('UPDATE complaints SET resolved_at = ?, resolved_by = ? WHERE id = ?').run(done ? now() : null, done ? admin : null, params.id);
    if (!r.changes) throw new AdminError(404, 'Жалоба не найдена');
    audit(admin, done ? 'resolve_complaint' : 'reopen_complaint', params.id);
    return { ok: true };
  });

  // Платежи
  function paymentRow(p) {
    return {
      ...p,
      affiliate_stars: p.affiliate_nanostars != null ? fromNano(p.affiliate_nanostars) : null,
      affiliate: p.affiliate_user_id ? personById(p.affiliate_user_id) : p.affiliate_chat_id ? { id: p.affiliate_chat_id, name: `канал ${p.affiliate_chat_id}` } : null,
      product_title: PRODUCT_TITLES[p.product] || p.product,
    };
  }
  route('GET', '/payments', ({ query }) => {
    const { limit, offset } = pageOf(query);
    const where = [];
    const args = [];
    const s = String(query.q || '').trim();
    if (/^\d+$/.test(s)) {
      where.push('user_id = ?');
      args.push(Number(s));
    } else if (s) {
      where.push('charge_id = ?');
      args.push(s);
    }
    if (query.status === 'paid' || query.status === 'refunded') where.push(`status = '${query.status}'`);
    const sql = `FROM payments ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`;
    const sum = q(`SELECT COUNT(*) c, COALESCE(SUM(stars), 0) s ${sql}`).get(...args);
    const rows = q(`SELECT * ${sql} ORDER BY id DESC LIMIT ? OFFSET ?`).all(...args, limit, offset);
    return { total: sum.c, stars: sum.s, items: rows.map((p) => ({ ...paymentRow(p), user: personById(p.user_id) })) };
  });
  route('POST', '/payments/:id/refund', ({ admin, params }) => refundPayment(q('SELECT * FROM payments WHERE id = ?').get(params.id), { adminId: admin }));

  // Обращения в команду: по человеку, сначала те, кому ещё не ответили
  function unansweredCount() {
    return q(`SELECT COUNT(*) c FROM (SELECT user_id, MAX(id) AS last FROM support_messages GROUP BY user_id) t
      JOIN support_messages m ON m.id = t.last WHERE m.direction = 'in'`).get().c;
  }
  route('GET', '/support', ({ query }) => {
    const { limit, offset } = pageOf(query);
    const rows = q(`SELECT m.*, t.n FROM (SELECT user_id, MAX(id) AS last, COUNT(*) AS n FROM support_messages GROUP BY user_id) t
      JOIN support_messages m ON m.id = t.last
      ${query.filter === 'all' ? '' : "WHERE m.direction = 'in'"}
      ORDER BY m.id DESC LIMIT ? OFFSET ?`).all(limit, offset);
    return { unanswered: unansweredCount(), items: rows.map((m) => ({ ...m, user: personById(m.user_id), answered: m.direction === 'out' })) };
  });
  route('GET', '/support/:id', ({ params }) => ({
    user: personById(params.id),
    messages: q('SELECT * FROM support_messages WHERE user_id = ? ORDER BY id DESC LIMIT 200').all(params.id).reverse().map((m) => ({ ...m, admin: m.admin_id ? personById(m.admin_id) : null })),
  }));
  // Отметить, что ответ не нужен (например, ответили в личке)
  route('POST', '/support/:id/done', ({ admin, params }) => {
    logSupport(params.id, 'out', '', { adminId: admin });
    audit(admin, 'support_done', params.id);
    return { ok: true };
  });

  // Журнал действий админов
  route('GET', '/log', ({ query }) => {
    const { limit, offset } = pageOf(query);
    return { items: q('SELECT * FROM admin_log ORDER BY id DESC LIMIT ? OFFSET ?').all(limit, offset).map((r) => ({ ...r, admin: personById(r.admin_id) })) };
  });

  // ---------- HTTP ----------
  const json = (res, status, data, headers = {}) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
    res.end(JSON.stringify(data));
  };
  const redirect = (res, to, headers = {}) => {
    res.writeHead(302, { location: to, 'cache-control': 'no-store', ...headers });
    res.end();
  };

  // Страница входа по ссылке из бота
  function handleLogin(req, res, url, base) {
    const id = useLoginToken(url.searchParams.get('t'));
    if (!id) return redirect(res, `${base}/#expired`);
    audit(id, 'login');
    return redirect(res, `${base}/`, { 'set-cookie': setCookie(sessionToken(id), SESSION_TTL) });
  }

  // true, если запрос обработан админкой
  async function handle(req, res, url, readBody) {
    const onHost = isAdminHost(req);
    const p = url.pathname;
    const base = onHost ? '' : '/admin';
    if (req.method === 'GET' && (p === '/admin/login' || (onHost && p === '/login'))) {
      handleLogin(req, res, url, base);
      return true;
    }
    if (!p.startsWith('/api/admin/')) return false;
    try {
      if (p === '/api/admin/logout' && req.method === 'POST') {
        const admin = whoIs(req);
        const body = await readBody(req).catch(() => ({}));
        if (admin && body.all) {
          metaSet('admin_sessions_after', now() + 1);
          audit(admin, 'logout_all');
        }
        json(res, 200, { ok: true }, { 'set-cookie': setCookie('', 0) });
        return true;
      }
      const admin = whoIs(req);
      if (!admin) throw new AdminError(401, 'Нужно войти: напиши боту /admin');
      // Защита от подделки запросов с чужих сайтов: меняющие запросы только из нашей страницы
      if (req.method !== 'GET' && req.headers['x-admin'] !== '1') throw new AdminError(403, 'Запрос не из панели');
      const r = routes.find((x) => x.method === req.method && x.re.test(p));
      if (!r) throw new AdminError(404, 'Не найдено');
      const m = p.match(r.re);
      const params = Object.fromEntries(r.keys.map((k, i) => [k, Number(m[i + 1])]));
      const body = ['POST', 'PUT', 'DELETE'].includes(req.method) ? await readBody(req) : {};
      json(res, 200, await r.handler({ admin, params, body, query: Object.fromEntries(url.searchParams) }));
    } catch (e) {
      if (!e.status) log.error?.('[admin]', e);
      json(res, e.status || 500, { error: e.status ? e.message : 'Ошибка сервера' });
    }
    return true;
  }

  return { handle, isAdminHost, loginLink, logSupport, setBanned, refundPayment, sendReply, audit, adminBase };
}
