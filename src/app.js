import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { validateInitData, escapeHtml, displayName, mention, linkName, chatUrl } from './telegram.js';
import { CATEGORIES, UNIVERSITIES, UNIVERSITY_GROUPS, SUBJECTS, SUBJECT_GROUPS, WORK_TYPES, kindName, kindCategory } from './catalog.js';
import { POINTS, LEGEND, DIAMOND, LEGEND_TOP, LEAGUES, seasonAt, prevSeason, rankByPoints, leagueInfo, CUSTOMER_LEVELS, customerLevel } from './leagues.js';
import { AFF_PREFIX, isAffiliateParam, findAffiliateLinks, affiliateTerms, toNano, fromNano, fmtNum, plural, SHARE_TEXT } from './affiliate.js';
import { rulesList } from './rules.js';
import { createAdmin } from './admin.js';
import { mskDate, mskHour, addDays, daysBetween, isIsoDate, fmtDate, parseDeadlineText, MAX_DEADLINE_DAYS } from './deadline.js';

const PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public');
const MIME = { '.woff2': 'font/woff2', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon' };

const now = () => Math.floor(Date.now() / 1000);
const DAY = 86400;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref());

// ---------- тексты сообщений бота ----------
// Каждое сообщение устроено одинаково: значок и заголовок жирным, пара строк по делу,
// слова человека цитатой, под сообщением кнопка с названием действия.
// 3000 → «3 000»
const money = (n) => Number(n).toLocaleString('ru-RU');
const cut = (text, max) => {
  const t = String(text ?? '').trim().replace(/\n{3,}/g, '\n\n');
  return t.length > max ? t.slice(0, max - 1).trimEnd() + '…' : t;
};
// Слова человека (отклик, отзыв, описание запроса) цитатой
const quote = (text, max = 300) => (String(text ?? '').trim() ? `\n<blockquote>${escapeHtml(cut(text, max))}</blockquote>` : '');
const starsLine = (n) => '★'.repeat(n) + '☆'.repeat(5 - n);
const ratingText = (r) => (r?.count ? `★ ${r.avg.toFixed(1).replace('.', ',')} · ${r.count} ${plural(r.count, 'отзыв', 'отзыва', 'отзывов')}` : '');

// extra: поля к ответу рядом с error, например code, по которому приложение понимает, что показать
class HttpError extends Error {
  constructor(status, message, extra = null) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}
const bad = (msg) => new HttpError(400, msg);

const str = (v, max, name, { required = false } = {}) => {
  const s = (v ?? '').toString().trim();
  if (required && !s) throw bad(`Заполни поле «${name}»`);
  if (s.length > max) throw bad(`Поле «${name}» длиннее ${max} символов`);
  return s;
};
const optInt = (v, name) => {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 10_000_000) throw bad(`Неверное значение «${name}»`);
  return n;
};
const strList = (v, maxItems, name) => {
  if (!Array.isArray(v)) return [];
  const list = [...new Set(v.map((x) => String(x).trim()).filter(Boolean))];
  if (list.length > maxItems) throw bad(`В поле «${name}» не больше ${maxItems} пунктов`);
  if (list.some((x) => x.length > 60)) throw bad(`Слишком длинное значение в «${name}»`);
  return list;
};

export function createApp({ db, bot, config, log = console }) {
  const q = (sql) => db.prepare(sql);

  // Поднятия, купленные до аукциона, остались со ставкой 0. Считаем их ставкой реально
  // оплаченную сумму за последнюю неделю, но не меньше минимальной ставки.
  {
    const t = now();
    const min = config.prices.bumpMinStars;
    const paid = (sql, ...a) => q(sql).get(...a).s || 0;
    for (const ex of q('SELECT user_id FROM executor_profiles WHERE bumped_until > ? AND bump_stars < ?').all(t, min)) {
      const s = paid("SELECT SUM(stars) AS s FROM payments WHERE user_id = ? AND product = 'bump' AND status = 'paid' AND created_at > ?", ex.user_id, t - 7 * DAY);
      q('UPDATE executor_profiles SET bump_stars = ? WHERE user_id = ?').run(Math.max(min, s), ex.user_id);
    }
    for (const r of q('SELECT id FROM requests WHERE bumped_until > ? AND bump_stars < ?').all(t, min)) {
      const s = paid("SELECT SUM(stars) AS s FROM payments WHERE request_id = ? AND product = 'request_bump' AND status = 'paid' AND created_at > ?", r.id, t - 7 * DAY);
      q('UPDATE requests SET bump_stars = ? WHERE id = ?').run(Math.max(min, s), r.id);
    }
  }

  // Место в топе: 1 + сколько активных ставок больше твоей
  const bumpPlace = (table, idCol, id, stars, t = now()) => {
    const extra = table === 'requests' ? " AND status = 'open'" : '';
    const above = q(`SELECT COUNT(*) AS c FROM ${table} WHERE bumped_until > ? AND bump_stars > ? AND ${idCol} != ?${extra}`).get(t, stars, id).c;
    const total = q(`SELECT COUNT(*) AS c FROM ${table} WHERE bumped_until > ?${extra}`).get(t).c;
    return { place: above + 1, total };
  };

  // ---------- пользователи ----------
  // fromInitData: данные пришли из мини-приложения. Ссылка на фото там есть, только если фото разрешает показать
  // приватность Telegram, поэтому её отсутствие значит «фото нет» и старую не держим.
  // В сообщениях боту ссылки на фото не бывает вовсе: там прежнюю оставляем.
  // Данные запуска мини-приложения не меняются, пока оно открыто. Человек свернул приложение, задал в Telegram
  // юзернейм и вернулся, а приложение всё присылает старые. Поэтому имя и юзернейм из них берём, только если
  // после запуска (authDate) живых от Telegram не приходило: ответа getChat или сообщения боту (profile_synced_at)
  const upsertUser = (u, { fromInitData = false, authDate = 0 } = {}) => {
    const t = now();
    const photo = /^https:\/\//.test(u.photo_url || '') ? u.photo_url : null;
    const keep = fromInitData && authDate > 0 ? `COALESCE(users.profile_synced_at, 0) > ${Math.floor(Number(authDate))}` : '0';
    const col = (c) => `${c} = CASE WHEN ${keep} THEN users.${c} ELSE excluded.${c} END`;
    q(`INSERT INTO users (id, username, first_name, last_name, photo_url, created_at, last_seen_at, profile_synced_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET ${col('username')}, ${col('first_name')}, ${col('last_name')},
         photo_url=${fromInitData ? 'excluded.photo_url' : 'COALESCE(excluded.photo_url, users.photo_url)'}, last_seen_at=excluded.last_seen_at
         ${fromInitData ? '' : ', profile_synced_at = excluded.profile_synced_at'}`).run(
      u.id, u.username || null, u.first_name || '', u.last_name || '', photo, t, t, fromInitData ? null : t,
    );
    return q('SELECT * FROM users WHERE id = ?').get(u.id);
  };
  const getUser = (id) => q('SELECT * FROM users WHERE id = ?').get(id);

  // ---------- профиль из Telegram: имя, юзернейм, приватность, фото ----------
  // Telegram не сообщает боту, что человек сменил имя или фото, поэтому сверяемся сами через getChat:
  // когда человек открывает приложение (не чаще раза в PROFILE_TTL, а сменил фото — сразу), когда кто-то
  // открывает его анкету, и в фоне по тем, кого дольше всех не сверяли (refreshProfiles).
  // Фото храним у себя и отдаём со своего адреса: серверы Telegram с телефона открываются не всегда быстро,
  // а пока фото не загрузилось, на месте аватарки было пусто. Адрес с версией фото кэшируется навсегда.
  const PROFILE_TTL = 10 * 60;
  const SWEEP_TTL = 6 * 3600;
  // Чат с человеком не открыть: нет юзернейма и в приватности закрыта ссылка на аккаунт (chatUrl → null).
  // Таких сверяем раз в минуту: поменял настройки в Telegram, и предупреждение в приложении быстро пропадает
  const CLOSED_TTL = 60;
  const chatClosed = (u) => !chatUrl(u);
  const isStale = (u, ttl = chatClosed(u) ? CLOSED_TTL : PROFILE_TTL) => !u.privacy_checked_at || u.privacy_checked_at < now() - ttl;
  const setPrivate = (id, pf) => q('UPDATE users SET private_forwards = ?, privacy_checked_at = ? WHERE id = ?').run(pf, now(), id);

  // Картинка ли это и какая: по первым байтам, а не по словам сервера
  const imageType = (b) => {
    if (!b || b.length < 12) return null;
    if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
    if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
    const tag = (i) => String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]);
    return tag(0) === 'RIFF' && tag(8) === 'WEBP' ? 'image/webp' : null;
  };
  const fetchPhoto = async (fileId) => {
    const file = fileId ? await bot.safe('getFile', { file_id: fileId }) : null;
    const data = file?.file_path ? await bot.download?.(file.file_path) : null;
    return imageType(data) ? data : null;
  };
  const saveAvatar = (userId, uid, src, small = null, big = null) =>
    q(`INSERT INTO avatars (user_id, uid, src, small, big, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET uid = excluded.uid, src = excluded.src, small = excluded.small, big = excluded.big, updated_at = excluded.updated_at`)
      .run(userId, uid, src, small, big, now());

  // Фото, которое видит бот. Качаем, только если оно сменилось: 160 px для списков и 320 px для профиля
  async function syncPhoto(u, photo) {
    const cur = q('SELECT uid, src FROM avatars WHERE user_id = ?').get(u.id);
    const src = u.photo_url || null;
    if (!photo) {
      if (!cur || cur.uid || cur.src !== src) saveAvatar(u.id, '', src);
      return;
    }
    const uid = String(photo.big_file_unique_id || photo.small_file_unique_id || '');
    if (!uid) return;
    if (cur?.uid === uid) {
      if (cur.src !== src) q('UPDATE avatars SET src = ? WHERE user_id = ?').run(src, u.id);
      return;
    }
    // Размеры 160 и 320 есть в getUserProfilePhotos; если он ничего не отдал, берём 160 и 640 из getChat
    const list = await bot.safe('getUserProfilePhotos', { user_id: u.id, limit: 1 });
    const sizes = Array.isArray(list?.photos?.[0]) ? [...list.photos[0]].sort((a, b) => a.width - b.width) : [];
    const pick = (w) => (sizes.find((x) => x.width >= w) || sizes.at(-1))?.file_id;
    const smallId = pick(150) || photo.small_file_id;
    const bigId = pick(300) || photo.big_file_id;
    const [small, big] = await Promise.all([fetchPhoto(smallId), bigId && bigId !== smallId ? fetchPhoto(bigId) : null]);
    if (!small && !big) return; // не скачалось: попробуем при следующей сверке, а пока остаётся прежнее
    saveAvatar(u.id, uid, src, small || big, big || small);
  }

  async function syncProfile(id) {
    const prev = getUser(id);
    const chat = await bot.safe('getChat', { chat_id: id });
    if (!chat || typeof chat !== 'object') {
      // Бот человека не видит (не запускал бота или заблокировал его): попробуем позже, а пока остаётся что есть
      q('UPDATE users SET privacy_checked_at = ? WHERE id = ?').run(now(), id);
      return getUser(id);
    }
    q('UPDATE users SET private_forwards = ?, privacy_checked_at = ?, profile_synced_at = ?, username = ? WHERE id = ?').run(chat.has_private_forwards ? 1 : 0, now(), now(), chat.username || null, id);
    if (typeof chat.first_name === 'string' && chat.first_name) q('UPDATE users SET first_name = ?, last_name = ? WHERE id = ?').run(chat.first_name, chat.last_name || '', id);
    const u = getUser(id);
    // Предупреждаем один раз на человека и только если юзернейма не было и до сверки: сразу после того, как человек
    // задал юзернейм, getChat до минуты может отдавать прежние данные, и бот зря написал бы «Тебе не смогут написать»
    if (chatClosed(u) && !prev?.username) warnChatClosed(u);
    await syncPhoto(u, chat.photo || null);
    return u;
  }
  // Одна сверка на человека за раз: параллельные просьбы ждут ту же
  const profileSyncs = new Map();
  const refreshProfile = (id) => {
    if (!profileSyncs.has(id)) {
      const p = syncProfile(id)
        .catch((e) => (log.error?.(e), getUser(id)))
        .finally(() => profileSyncs.delete(id));
      profileSyncs.set(id, p);
    }
    return profileSyncs.get(id);
  };
  // Сверить в фоне, если давно не сверяли или если точно знаем, что профиль сменился
  const touchProfile = (u, changed = false) => {
    if (config.botToken && u && (changed || isStale(u))) refreshProfile(u.id);
  };
  // Фоновая сверка раз в 10 минут (server.js): сначала те, чьё фото ещё не забирали, потом кого дольше всех не сверяли.
  // По одному человеку за раз, и новый проход не начинается, пока не кончился прежний
  let sweeping = false;
  async function refreshProfiles(limit = 100) {
    if (!config.botToken || sweeping) return 0;
    sweeping = true;
    try {
      const ids = q(`SELECT u.id FROM users u LEFT JOIN avatars a ON a.user_id = u.id
          WHERE u.is_banned = 0 AND COALESCE(u.privacy_checked_at, 0) < ?
          ORDER BY a.user_id IS NULL DESC, COALESCE(u.privacy_checked_at, 0) LIMIT ?`).all(now() - SWEEP_TTL, limit).map((r) => r.id);
      for (const id of ids) await refreshProfile(id);
      return ids.length;
    } finally {
      sweeping = false;
    }
  }
  // Тех, с кем чат не открыть ещё с тех пор, как правила не было, бот обходит сам (server.js, перед фоновой сверкой),
  // по limit человек за проход. Сверенных меньше часа назад предупреждаем сразу, остальных сначала сверяем:
  // вдруг уже поменяли настройки. Кого Telegram не отдал, предупреждаем по прежним данным: повторов не будет
  async function warnClosedChats(limit = 50) {
    if (!config.botToken) return 0;
    const rows = q(`SELECT * FROM users WHERE is_banned = 0 AND chat_warned_at IS NULL AND private_forwards = 1
        AND COALESCE(username, '') = '' ORDER BY id LIMIT ?`).all(limit);
    for (const row of rows) {
      const u = isStale(row, 3600) ? await refreshProfile(row.id) : row;
      if (u && chatClosed(u)) await warnChatClosed(u);
    }
    return rows.length;
  }
  // Для тестов: дождаться сверок, запущенных в фоне
  const profilesIdle = () => Promise.all([...profileSyncs.values()]);

  // Адрес фото для приложения: свой, с версией, если фото сверили с Telegram и в initData оно с тех пор не менялось.
  // Иначе ссылка из initData, как раньше. Фото отдаём без входа (картинке заголовок не передать),
  // но только по ссылке из приложения: в ней подпись.
  const avatarKey = crypto.createHash('sha256').update('ava:' + (config.botToken || 'dev')).digest();
  const avatarSig = (id) => crypto.createHmac('sha256', avatarKey).update(String(id)).digest('base64url').slice(0, 16);
  const avatarStmt = db.prepare('SELECT uid, src FROM avatars WHERE user_id = ?');
  const photoOf = (u) => {
    const a = avatarStmt.get(u.id);
    if (!a || a.src !== (u.photo_url || null)) return u.photo_url || null;
    return a.uid ? `/api/avatar/${u.id}?v=${encodeURIComponent(a.uid)}&s=${avatarSig(u.id)}` : null;
  };
  const serveAvatar = (req, res, id, params) => {
    const sig = Buffer.from(params.get('s') || '');
    const want = Buffer.from(avatarSig(id));
    const signed = sig.length === want.length && crypto.timingSafeEqual(sig, want);
    const row = signed ? q('SELECT uid, small, big FROM avatars WHERE user_id = ?').get(id) : null;
    const data = row?.uid ? (params.has('big') ? row.big || row.small : row.small || row.big) : null;
    if (!data) {
      res.writeHead(signed ? 404 : 403, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
      return res.end();
    }
    // Адрес с нынешней версией фото не устареет никогда. По старому отдаём новое фото, но без долгого кэша
    res.writeHead(200, {
      'content-type': imageType(data) || 'application/octet-stream',
      'content-length': data.length,
      'cache-control': params.get('v') === row.uid ? 'public, max-age=31536000, immutable' : 'no-cache',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'",
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  };

  const ratingOf = (userId, role) => {
    const r = q('SELECT COUNT(*) AS count, AVG(rating) AS avg FROM reviews WHERE target_id = ? AND role = ?').get(userId, role);
    return { count: r.count, avg: r.count ? Math.round(r.avg * 10) / 10 : null };
  };
  // Сколько человек нажали «Написать» этому человеку (раздел «Кто нажал „Написать“»). Заблокированные не считаются.
  // since: только нажатия новее этого contacts.id (то, что человек ещё не видел)
  const contactsCount = (userId, { since = 0 } = {}) =>
    q(`SELECT COUNT(DISTINCT c.from_user) AS c FROM contacts c JOIN users a ON a.id = c.from_user
       WHERE c.to_user = ? AND a.is_banned = 0 AND c.id > ?`).get(userId, since).c;
  // Сколько раз человек откликнулся на чужие запросы как исполнитель. Отозванные отклики удалены, их тут нет
  // Сколько запросов закрыли через приложение, выбрав человека исполнителем. Заблокированные заказчики не в счёт
  const doneCount = (userId) => q(`SELECT COUNT(*) AS c FROM requests rq JOIN users c ON c.id = rq.customer_id
    WHERE rq.chosen_executor_id = ? AND rq.status = 'closed' AND c.is_banned = 0`).get(userId).c;
  // У заказчика: его запросы, закрытые в приложении с выбранным исполнителем (они же сделки в статусе заказчика)
  const closedCount = (userId) => q(`SELECT COUNT(*) AS c FROM requests rq JOIN users e ON e.id = rq.chosen_executor_id
    WHERE rq.customer_id = ? AND rq.status = 'closed' AND e.is_banned = 0`).get(userId).c;
  // Сделка: запрос, который заказчик закрыл через приложение и выбрал, кто помог. Оценить друг друга могут только
  // её участники: заказчик исполнителя, исполнитель заказчика. Свой отзыв можно поправить, даже если он остался
  // с тех пор, когда хватало переписки
  const hasDeal = (customerId, executorId) =>
    !!q("SELECT 1 FROM requests WHERE customer_id = ? AND chosen_executor_id = ? AND status = 'closed' LIMIT 1").get(customerId, executorId);
  const canReview = (authorId, targetId, role) =>
    authorId !== targetId &&
    (!!q('SELECT 1 FROM reviews WHERE author_id = ? AND target_id = ? AND role = ?').get(authorId, targetId, role) ||
      (role === 'executor' ? hasDeal(authorId, targetId) : hasDeal(targetId, authorId)));
  // Новые отклики на запросы человека: пришли после того, как он последний раз открывал этот запрос
  const responsesNew = (userId) => q(`SELECT COUNT(*) AS c FROM responses r JOIN requests rq ON rq.id = r.request_id
    JOIN users a ON a.id = r.executor_id WHERE rq.customer_id = ? AND r.id > rq.responses_seen_id AND a.is_banned = 0`).get(userId).c;
  // Цифры профиля: как исполнитель (отклики и запросы, закрытые с ним через приложение) и запросы как заказчика,
  // у своего профиля ещё и что пришло нового
  const statsOf = (u, own = false) => {
    // плитки профиля: done — закрыто с ним как с исполнителем, closed — его запросы, закрытые как у заказчика
    const out = { done: doneCount(u.id), closed: closedCount(u.id) };
    if (!own) return out;
    const seen = u.contacts_seen_id || 0;
    return {
      ...out,
      inbox: contactsCount(u.id),
      inbox_new: contactsCount(u.id, { since: seen }),
      requests_new: responsesNew(u.id),
      // Свои запросы, сколько всего: с первым запросом кнопка «Новый запрос» становится «Мои запросы» с плюсиком,
      // и в профиле открывается вкладка «Заказчик»
      requests: q('SELECT COUNT(*) AS c FROM requests WHERE customer_id = ?').get(u.id).c,
    };
  };
  // Статус заказчика (см. leagues.js): сделки, то есть свои запросы, закрытые с выбранным исполнителем,
  // и отзывы исполнителей о нём. Заблокированные не считаются ни там, ни там
  const customerLevelOf = (userId) => {
    const deals = closedCount(userId);
    const r = q(`SELECT COUNT(*) AS n, AVG(r.rating) AS avg FROM reviews r JOIN users a ON a.id = r.author_id
      WHERE r.target_id = ? AND r.role = 'customer' AND a.is_banned = 0`).get(userId);
    return customerLevel({ deals, reviews: r.n, avg: r.n ? r.avg : null });
  };
  // Отзывы о человеке в одной из ролей, свежие сверху: в блоке профиля последние, на отдельной странице все.
  // Те же, что считает рейтинг рядом (ratingOf), чтобы число отзывов и список сходились
  const reviewsList = (userId, role, limit) =>
    q(`SELECT r.rating, r.text, r.updated_at, u.id, u.first_name, u.last_name, u.username, u.photo_url
       FROM reviews r JOIN users u ON u.id = r.author_id WHERE r.target_id = ? AND r.role = ?
       ORDER BY r.updated_at DESC, r.id DESC LIMIT ?`)
      .all(userId, role, limit)
      .map((r) => ({ rating: r.rating, text: r.text, created_at: r.updated_at, author: publicUser(r) }));
  // Сколько отзывов видно в блоке профиля; остальные на отдельной странице
  const REVIEWS_IN_PROFILE = 3;

  // ---------- лиги исполнителей (см. leagues.js) ----------
  // Очки всех исполнителей вуза за сезон одним запросом
  const POINTS_SQL = `
    SELECT p.user_id,
      ${POINTS.review5} * (SELECT COUNT(*) FROM reviews r JOIN users a ON a.id = r.author_id
         WHERE r.target_id = p.user_id AND r.role = 'executor' AND r.rating = 5 AND a.is_banned = 0 AND r.created_at >= :start AND r.created_at < :end)
      + ${POINTS.reviewLow} * (SELECT COUNT(*) FROM reviews r JOIN users a ON a.id = r.author_id
         WHERE r.target_id = p.user_id AND r.role = 'executor' AND r.rating <= 2 AND a.is_banned = 0 AND r.created_at >= :start AND r.created_at < :end)
      AS pts
    FROM executor_profiles p JOIN users u ON u.id = p.user_id`;
  const seasonPoints = (userId, season) =>
    Math.max(0, q(`${POINTS_SQL} WHERE p.user_id = :uid`).get({ uid: userId, start: season.start, end: season.end })?.pts || 0);
  // Рейтинг вуза за сезон: [{ user_id, pts }] по убыванию. Кэш на минуту, чтобы каталог не пересчитывал на каждой карточке
  const boardCache = new Map();
  const universityBoard = (university, season) => {
    const key = `${university}|${season.id}`;
    const hit = boardCache.get(key);
    if (hit && hit.at > Date.now() - 60_000) return hit.rows;
    const rows = q(`${POINTS_SQL} WHERE p.university = :uni AND u.is_banned = 0 ORDER BY pts DESC, p.created_at ASC`)
      .all({ uni: university, start: season.start, end: season.end })
      .map((r) => ({ user_id: r.user_id, pts: Math.max(0, r.pts) }));
    boardCache.set(key, { at: Date.now(), rows });
    return rows;
  };
  const resetBoards = () => boardCache.clear();
  const isLegend = (ex, season, pts) => {
    if (pts < LEAGUES[LEGEND].points) return false;
    const top = universityBoard(ex.university, season).filter((r) => r.pts >= LEAGUES[LEGEND].points).slice(0, LEGEND_TOP);
    return top.some((r) => r.user_id === ex.user_id);
  };
  // Итоговая лига за прошедший сезон: считается один раз и запоминается
  const finalRank = (ex, season) => {
    if (season.end <= ex.created_at) return 0;
    const saved = q('SELECT rank FROM league_history WHERE user_id = ? AND season = ?').get(ex.user_id, season.id);
    if (saved) return saved.rank;
    const carry = Math.max(0, finalRank(ex, prevSeason(season)) - 1);
    const pts = seasonPoints(ex.user_id, season);
    const rank = Math.max(carry, isLegend(ex, season, pts) ? LEGEND : rankByPoints(pts));
    q('INSERT OR REPLACE INTO league_history (user_id, season, rank, points) VALUES (?, ?, ?, ?)').run(ex.user_id, season.id, rank, pts);
    return rank;
  };
  // Текущая лига исполнителя (null, если анкеты нет)
  const leagueOf = (userId, ex = getExecutor(userId)) => {
    if (!ex) return null;
    const season = seasonAt(now());
    const pts0 = seasonPoints(userId, season);
    // Кэш рейтинга вуза устарел, если в нём другие очки этого исполнителя
    const cached = universityBoard(ex.university, season).find((r) => r.user_id === userId);
    if (cached && cached.pts !== pts0) boardCache.delete(`${ex.university}|${season.id}`);
    const carry = Math.max(0, finalRank(ex, prevSeason(season)) - 1);
    const pts = pts0;
    const rank = Math.max(carry, isLegend(ex, season, pts) ? LEGEND : rankByPoints(pts));
    const place = universityBoard(ex.university, season).findIndex((r) => r.user_id === userId) + 1;
    return leagueInfo(rank, pts, season, { place: place || null, university: ex.university, carried: carry > rankByPoints(pts) && rank === carry });
  };

  const publicUser = (u) => u && {
    id: u.id,
    name: displayName(u),
    username: u.username,
    photo_url: photoOf(u),
    has_username: !!u.username,
    can_open_chat: !!chatUrl(u),
  };

  // Вузы анкеты: первый основной. Старые строки без списка: один их вуз
  const unisOf = (p) => {
    let list = [];
    try { list = JSON.parse(p.universities || '[]'); } catch {}
    return list.length ? list : p.university ? [p.university] : [];
  };
  // Условие «в анкете есть этот вуз» для SQL
  const HAS_UNI = 'EXISTS (SELECT 1 FROM json_each(p.universities) WHERE value = ?)';
  const marks = (list) => list.map(() => '?').join(', ');

  // Фильтр «Что нужно» в ленте и каталоге: виды работ через «|», «Другое» с пометкой раздела («Зачёт|Другое (экзамены)»).
  // work_type: один вид работы, его присылают страницы, открытые до обновления
  const kindsOf = (query) => [...new Set(String(query.kinds || query.work_type || '').split('|').map((k) => kindName(k)).filter(Boolean))].slice(0, 60);
  const WORK_OTHER = CATEGORIES.find((c) => c.id === 'work').other;
  // Вид работы в сообщении бота. «Другое» само ничего не говорит, поэтому вместо него раздел, как и в карточке запроса
  const kindTitle = ({ category, workType }) => {
    const c = CATEGORIES.find((x) => x.id === category);
    return workType && workType !== c.other ? workType : c.title;
  };

  const executorRow = (p, t = now()) => p && {
    university: p.university,
    universities: unisOf(p),
    subjects: JSON.parse(p.subjects),
    work_types: JSON.parse(p.work_types),
    about: p.about,
    price_from: p.price_from,
    notify_new: !!p.notify_new,
    bumped_until: p.bumped_until,
    bump_stars: p.bumped_until > t ? p.bump_stars : 0,
    is_published: !p.is_hidden, // размещение бесплатное; исполнитель может сам скрыть анкету
    is_hidden: !!p.is_hidden,
    is_bumped: p.bumped_until > t,
  };
  const getExecutor = (userId) => q('SELECT * FROM executor_profiles WHERE user_id = ?').get(userId);

  // Связаны ли двое через отклик или нажатие «Написать»: только тогда можно оставить отзыв
  const areConnected = (a, b) => {
    const c = q('SELECT 1 FROM contacts WHERE (from_user = ? AND to_user = ?) OR (from_user = ? AND to_user = ?) LIMIT 1').get(a, b, b, a);
    if (c) return true;
    const r = q(`SELECT 1 FROM responses r JOIN requests rq ON rq.id = r.request_id
                 WHERE (r.executor_id = ? AND rq.customer_id = ?) OR (r.executor_id = ? AND rq.customer_id = ?) LIMIT 1`).get(a, b, b, a);
    return !!r;
  };

  // Поздравляем с переходом в новую лигу
  const notifyLeagueUp = (userId, before, after) => {
    if (!after || after.rank <= before.rank) return;
    const tail = after.rank === LEGEND ? `Ты в топ-${LEGEND_TOP} своего вуза в этом сезоне.` : after.next ? `Следующая ступень: ${after.next.emoji} ${after.next.title}.` : '';
    notify(userId, `${after.emoji} <b>Новая лига: ${after.title}</b>\n\nВ этом сезоне у тебя ${after.points} ${plural(after.points, 'очко', 'очка', 'очков')}. ${tail}`.trim(), [appButton('Посмотреть лигу', 'profile')]);
  };

  // Кнопка, которая открывает экран мини-приложения. Главная кнопка сообщения цветная (style: primary),
  // второстепенная обычная. Без WEBAPP_URL кнопки нет.
  const appButton = (text, hash = '', main = true) =>
    config.webappUrl ? { text, web_app: { url: `${config.webappUrl}/${hash ? '#' + hash : ''}` }, ...(main ? { style: 'primary' } : {}) } : null;
  const webAppButton = (text, hash = '') => ({ inline_keyboard: [[appButton(text, hash)].filter(Boolean)] });

  // Сообщение от бота. rows: ряды кнопок под ним (пустые ряды и кнопки пропускаются)
  const notify = (chatId, text, ...rows) => {
    const kb = rows.map((r) => (r || []).filter(Boolean)).filter((r) => r.length);
    return bot.safe('sendMessage', {
      chat_id: chatId,
      text,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      ...(kb.length ? { reply_markup: { inline_keyboard: kb } } : {}),
    });
  };

  // Уведомление с кнопкой «Написать» человеку person. Если Telegram всё же отклонил кнопку по id
  // (BUTTON_USER_PRIVACY_RESTRICTED: приватность поменяли после проверки), запоминаем это и шлём fallback.
  // Возвращает true, если чат с person можно открыть.
  const notifyWithChat = async (chatId, person, text, fallback, ...rows) => {
    const url = chatUrl(person);
    if (url && await notify(chatId, text, [{ text: '✉️ Написать', url, style: 'primary' }], ...rows)) return true;
    if (url && !url.startsWith('tg:')) return true; // t.me-ссылка рабочая, сообщение не дошло по другой причине
    if (url) setPrivate(person.id, 1);
    if (url && person.username) return notifyWithChat(chatId, { ...person, private_forwards: 1 }, text, fallback, ...rows);
    await notify(chatId, fallback, ...rows);
    return false;
  };

  // Как открыть личку, если чат с человеком не открыть: одно из двух. С юзернеймом чат открывается прямо
  // из приложения, с открытой ссылкой на аккаунт через кнопку бота. Те же шаги с картинками в приложении
  // (privacySheet в public/app.js): кнопка «Как открыть личку» ведёт туда (#privacy)
  const CHAT_FIX = 'Исправь одно из двух:\n'
    + '• задай юзернейм: <b>Настройки → Имя пользователя</b> (на iPhone сначала «Изм.»);\n'
    + '• или открой ссылку на аккаунт: <b>Настройки → Конфиденциальность → Пересылка сообщений → «Все»</b>.';
  const fixButton = (text = 'Как открыть личку', main = false) => appButton(text, 'privacy', main);
  // Чат с человеком не открыть: бот один раз (chat_warned_at) объясняет, в чём дело и как исправить. Пишем всем таким:
  // кого сверили при открытии приложения или в фоне (syncProfile), кто пробует опубликовать анкету или запрос
  // (requireOpenChat) и тем, кто был таким ещё до этого правила (warnClosedChats). Опубликованные анкеты не прячем
  const warnChatClosed = (u) => {
    if (u.is_banned || !q('UPDATE users SET chat_warned_at = ? WHERE id = ? AND chat_warned_at IS NULL').run(now(), u.id).changes) return null;
    const ex = getExecutor(u.id);
    const why = ex && !ex.is_hidden
      ? 'Твоя анкета в каталоге, но заказчики не смогут тебе написать: кнопка «Написать» не откроет чат с тобой. В Telegram у тебя нет юзернейма и закрыта ссылка на аккаунт.'
      : 'Кнопка «Написать» у других не откроет чат с тобой: в Telegram у тебя нет юзернейма и закрыта ссылка на аккаунт. Пока это так, анкету и запрос не опубликовать.';
    return notify(u.id, `🔒 <b>Тебе не смогут написать</b>\n\n${why}\n\n${CHAT_FIX}`, [fixButton('Проверить', true)]);
  };

  // Юзернейм из данных запуска (initData): их подписал Telegram, когда человек открыл приложение, и юзернейм там
  // всегда нынешний. getChat сразу после смены юзернейма может до минуты отдавать прежние данные и стереть его в базе.
  // Юзернейм есть хоть по одному из двух: чат с человеком открывается, предупреждать и не пускать не за что
  const withLaunch = (u, user) => (u && !u.username && user?.launch_username ? { ...u, username: user.launch_username } : u);

  // Откроется ли чат с человеком, по свежим данным Telegram. Не пускаем только того, у кого нет юзернейма И закрыта
  // ссылка на аккаунт. С юзернеймом чат открывается при любой приватности: Telegram не спрашиваем вовсе. Без юзернейма
  // сверяем открытого, если не сверяли дольше PROFILE_TTL, закрытого, если дольше 3 секунд (вдруг только что поменял
  // настройки), и всегда, если не сверяли ни разу. Так новый юзернейм или открытая ссылка на аккаунт подтягиваются сами:
  // ни перезаходить, ни писать боту не нужно. Telegram не ответил за 2,5 секунды или ответил ошибкой: решаем по базе,
  // а кого ни разу не удалось сверить, не держим (private_forwards пуст, чат считается открытым)
  const freshChat = async (user) => {
    let me = withLaunch(getUser(user.id), user);
    if (me.username || !config.botToken || !isStale(me, chatClosed(me) ? 3 : PROFILE_TTL)) return me;
    return withLaunch((await Promise.race([refreshProfile(user.id), sleep(2500)])) || getUser(user.id), user);
  };
  // Опубликовать анкету или запрос можно, только если чат с человеком открывается: иначе «Написать» у других
  // ничего не откроет. Приложение не пускает в форму заранее (GET /api/me/chat), а это последняя проверка
  // при публикации. Нельзя: 409 с code 'chat_closed', и приложение показывает инструкцию
  const requireOpenChat = async (user, what) => {
    if (!config.botToken) return user;
    const me = await freshChat(user);
    if (!chatClosed(me)) return me;
    warnChatClosed(me);
    throw new HttpError(409, `${what} не опубликовать, пока тебе не смогут написать: в Telegram у тебя нет юзернейма и закрыта ссылка на аккаунт. Как исправить, смотри в профиле.`, { code: 'chat_closed', user: publicUser(me) });
  };

  // ---------- аутентификация ----------
  const auth = (req) => {
    const header = req.headers['authorization'] || '';
    const initData = header.startsWith('tma ') ? header.slice(4) : '';
    const valid = initData ? validateInitData(initData, config.botToken) : null;
    let tgUser = valid?.user || null;
    if (!tgUser && config.devAuth) {
      const devId = Number(req.headers['x-dev-user'] || 1);
      tgUser = { id: devId, first_name: `Тест ${devId}`, username: `test${devId}` };
    }
    if (!tgUser) throw new HttpError(401, 'Открой приложение из Telegram');
    const before = getUser(tgUser.id);
    const user = upsertUser(tgUser, { fromInitData: !!valid, authDate: valid?.authDate });
    if (user.is_banned) throw new HttpError(403, 'Аккаунт заблокирован');
    // Юзернейм из подписанных данных запуска: проверке лички (withLaunch) он нужен, даже если getChat его ещё не видит
    user.launch_username = (valid && tgUser.username) || null;
    // Имя и юзернейм только что пришли из Telegram. Другая ссылка на фото значит, что фото сменили: сверяемся сразу
    touchProfile(user, !!before && (before.photo_url || null) !== (user.photo_url || null));
    if (!before && valid?.startParam) trackStart(user.id, valid.startParam);
    markOpened(user);
    return user;
  };

  // Для воронки в админке: первое открытие приложения и дни, когда человек заходил
  const markOpened = (user) => {
    const t = now();
    if (!user.app_opened_at) q('UPDATE users SET app_opened_at = ? WHERE id = ? AND app_opened_at IS NULL').run(t, user.id);
    q('INSERT OR IGNORE INTO activity_days (user_id, day) VALUES (?, ?)').run(user.id, Math.floor((t + 3 * 3600) / 86400));
  };

  // ---------- партнёрская программа Telegram (см. affiliate.js) ----------
  // Откуда пришёл новый пользователь: параметр первого /start в боте или startapp в мини-приложении.
  // Если это известная нам партнёрская ссылка, сразу запоминаем пригласившего и радуем его.
  const trackStart = (userId, raw) => {
    const param = String(raw ?? '').trim();
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(param)) return;
    if (!q('UPDATE users SET start_param = ? WHERE id = ? AND start_param IS NULL').run(param, userId).changes) return;
    if (!isAffiliateParam(param)) return;
    const owner = q('SELECT owner_id FROM affiliate_codes WHERE code = ?').get(param)?.owner_id;
    if (!owner || owner === userId) return;
    q('UPDATE users SET referrer_id = ? WHERE id = ? AND referrer_id IS NULL').run(owner, userId);
    const terms = affiliateTerms(config);
    if (owner > 0 && terms.enabled) {
      notify(owner, `🎉 <b>По твоей ссылке пришёл новый человек</b>\n\nКогда он поднимет анкету или запрос в топ, Telegram переведёт тебе ${fmtNum(terms.percent)}% его ставки.`, [appButton('Мои приглашения', 'earn')]);
    }
  };

  // Привязать код партнёрской ссылки к владельцу. Ссылку, которую уже сохранил другой,
  // вставка не перебивает; подтверждение от Telegram (начисление комиссии) перебивает всё.
  const setAffiliateCode = (code, ownerId, verified = false) => {
    const cur = q('SELECT owner_id, verified FROM affiliate_codes WHERE code = ?').get(code);
    if (cur && cur.owner_id !== ownerId && !verified) return false;
    if (cur && cur.owner_id === ownerId && (cur.verified || !verified)) return true;
    // Telegram показал, что ссылка не того, кто её сохранил: убираем её у него, чтобы не раздавал чужую
    if (cur && cur.owner_id !== ownerId && getUser(cur.owner_id)?.affiliate_link?.endsWith(`?start=${code}`)) {
      q('UPDATE users SET affiliate_link = NULL WHERE id = ?').run(cur.owner_id);
    }
    q(`INSERT INTO affiliate_codes (code, owner_id, verified, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(code) DO UPDATE SET owner_id = excluded.owner_id, verified = excluded.verified`).run(code, ownerId, verified ? 1 : 0, now());
    // Все, кто пришёл по этой ссылке, приглашены её владельцем
    q('UPDATE users SET referrer_id = ? WHERE start_param = ? AND id != ?').run(ownerId, code, ownerId);
    return true;
  };

  // Сколько человек пригласил пользователь и сколько звёзд ему начислил Telegram
  const affiliateStats = (userId) => {
    const inv = q(`SELECT COUNT(*) AS invited, COALESCE(SUM(EXISTS (SELECT 1 FROM executor_profiles p WHERE p.user_id = u.id)), 0) AS executors
                   FROM users u WHERE u.referrer_id = ? AND u.id != ?`).get(userId, userId);
    const earn = q(`SELECT COALESCE(SUM(affiliate_nanostars), 0) AS nano, COUNT(DISTINCT user_id) AS payers
                    FROM payments WHERE affiliate_user_id = ? AND status = 'paid'`).get(userId);
    return { invited: inv.invited, executors: inv.executors, payers: earn.payers, earned: fromNano(earn.nano) };
  };

  // Карточка в профиле: условия и итоги (null, если программа не запущена)
  const affiliateCard = (userId) => {
    const t = affiliateTerms(config);
    if (!t.enabled) return null;
    const s = affiliateStats(userId);
    return { percent: t.percent, months: t.months, earned: s.earned, invited: s.invited };
  };

  // Ссылку партнёра можно узнать и без него: первое же начисление от Telegram подтверждает,
  // чей код у приглашённого (см. applyStarTransaction). Если человек ещё не сохранил ссылку сам,
  // сохраняем подтверждённую. Пустая строка в affiliate_link значит «удалил сам», её не трогаем.
  const adoptAffiliateLink = (userId) => {
    if (!config.botUsername) return null;
    const code = q('SELECT code FROM affiliate_codes WHERE owner_id = ? AND verified = 1 ORDER BY created_at DESC LIMIT 1').get(userId)?.code;
    if (!code) return null;
    const url = `https://t.me/${config.botUsername}?start=${code}`;
    return q('UPDATE users SET affiliate_link = ? WHERE id = ? AND affiliate_link IS NULL').run(url, userId).changes ? url : null;
  };
  const affiliateLinkOf = (userId) => getUser(userId)?.affiliate_link || adoptAffiliateLink(userId) || null;

  // Ссылка на нашего бота? У бота может быть несколько юзернеймов (основной и купленные на Fragment)
  const isOurBot = (name) => {
    const ours = [config.botUsername, ...(config.botAliases || [])].filter(Boolean).map((n) => n.toLowerCase());
    return !ours.length || ours.includes(String(name).toLowerCase());
  };

  // Сохранить партнёрскую ссылку из текста: из поля в приложении или из сообщения боту.
  // Возвращает { url, fresh }, при ошибке бросает HttpError с текстом для человека.
  const saveAffiliateLink = (userId, raw) => {
    if (!affiliateTerms(config).enabled) throw bad('Партнёрская программа сейчас не работает');
    const botName = config.botUsername;
    const links = findAffiliateLinks(raw);
    if (!links.length) throw bad(`Это не похоже на партнёрскую ссылку. Она выглядит так: t.me/${botName || 'бот'}?start=${AFF_PREFIX}…`);
    const link = links.find((l) => isOurBot(l.bot));
    if (!link) throw bad(`Это ссылка на другого бота. Нужна ссылка на @${botName}: открой его профиль и нажми «Партнёрская программа»`);
    const url = `https://t.me/${botName || link.bot}?start=${link.param}`;
    const fresh = getUser(userId)?.affiliate_link !== url;
    // Не даём собирать чужие ссылки из публичных постов: неподтверждённых ссылок у одного человека не больше пяти
    const claimed = q('SELECT COUNT(*) AS c FROM affiliate_codes WHERE owner_id = ? AND verified = 0 AND code != ?').get(userId, link.param).c;
    if (claimed >= 5) throw new HttpError(429, 'Сохранено уже много разных ссылок. Если нужна ещё одна, напиши команде');
    if (!setAffiliateCode(link.param, userId)) throw new HttpError(409, 'Эту ссылку уже сохранил другой человек. Возьми свою в профиле бота: «Партнёрская программа»');
    q('UPDATE users SET affiliate_link = ? WHERE id = ?').run(url, userId);
    return { url, fresh };
  };

  // Экран «Зарабатывай звёзды»
  const affiliateInfo = (user) => {
    const t = affiliateTerms(config);
    if (!t.enabled) return { enabled: false };
    const recent = q(`SELECT product, affiliate_nanostars AS nano, status, created_at FROM payments
                      WHERE affiliate_user_id = ? ORDER BY created_at DESC LIMIT 30`).all(user.id)
      .map((p) => ({ product: p.product, stars: fromNano(p.nano), refunded: p.status === 'refunded', created_at: p.created_at }));
    return { ...t, link: affiliateLinkOf(user.id), share_text: SHARE_TEXT, stats: affiliateStats(user.id), recent };
  };

  // ---------- админка (см. admin.js) ----------
  const admin = createAdmin({ db, bot, config, getUser, photoOf, log });

  // ---------- API ----------
  const routes = [];
  const route = (method, pattern, handler) => {
    const keys = [];
    const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => (keys.push(k), '(\\d+)')) + '$');
    routes.push({ method, re, keys, handler });
  };

  // Платформа только запускается: в приложении плашка «собираем первых авторов» и вход в общий чат.
  // Своего вуза у пользователя нет (вуз есть только у запроса и в анкете исполнителя), поэтому плашка общая для всех
  const launchInfo = () => {
    // Ссылка «Позвать друзей»: на бота с меткой friend, в админке такие новички видны отдельным источником
    const inviteUrl = config.botUsername ? `https://t.me/${config.botUsername}?start=friend` : '';
    return { banner: config.launchBanner, community_url: config.communityUrl, invite_url: inviteUrl };
  };

  // Отметки интерфейса на аккаунте (см. ui_flags в db.js). Ставятся только известные ключи и только «да»
  const UI_FLAGS = ['onboarded', 'launchHidden', 'launchReqHidden', 'warned'];
  const flagsOf = (user) => {
    try {
      return JSON.parse(user.ui_flags || '{}') || {};
    } catch {
      return {};
    }
  };
  route('PUT', '/api/me/flags', ({ user, body }) => {
    const flags = flagsOf(getUser(user.id));
    for (const k of UI_FLAGS) if (body?.flags?.[k]) flags[k] = 1;
    // Перенос с устройства сделан один раз: дальше localStorage не читаем
    if (body?.migrated) delete flags.legacy;
    q('UPDATE users SET ui_flags = ? WHERE id = ?').run(JSON.stringify(flags), user.id);
    return { flags };
  });

  route('GET', '/api/me', ({ user }) => {
    const ex = getExecutor(user.id);
    return {
      // Своего вуза у пользователя нет: новичок видит всех без фильтров, вузы есть только у запросов и в анкете исполнителя
      user: publicUser(withLaunch(user, user)),
      executor: ex && { ...executorRow(ex), ...(ex.bumped_until > now() ? { bump_rank: bumpPlace('executor_profiles', 'user_id', user.id, ex.bump_stars) } : {}) },
      ratings: { executor: ratingOf(user.id, 'executor'), customer: ratingOf(user.id, 'customer') },
      stats: statsOf(user, true),
      league: leagueOf(user.id, ex),
      customer_level: customerLevelOf(user.id),
      // Лестница статусов заказчика: шторка «Как получить статус» рисуется по ней
      customer_levels: CUSTOMER_LEVELS,
      // Последние отзывы о себе: в профиле под вкладками «Исполнитель» и «Заказчик»
      reviews: { executor: ex ? reviewsList(user.id, 'executor', REVIEWS_IN_PROFILE) : [], customer: reviewsList(user.id, 'customer', REVIEWS_IN_PROFILE) },
      flags: flagsOf(user),
      // Лестница лиг и правила очков: экран «Как работают лиги» рисуется по ним
      leagues: { list: LEAGUES.map(({ key, title, points }) => ({ key, title, points })), top: LEGEND_TOP, points: POINTS },
      affiliate: affiliateCard(user.id),
      launch: launchInfo(),
      config: {
        prices: config.prices,
        is_admin: config.adminIds.includes(user.id),
      },
      catalog: { categories: CATEGORIES, universities: UNIVERSITIES, university_groups: UNIVERSITY_GROUPS, subjects: SUBJECTS, subject_groups: SUBJECT_GROUPS, work_types: WORK_TYPES },
    };
  });

  // Создать или обновить анкету исполнителя
  route('PUT', '/api/executor', async ({ user, body }) => {
    // Вузов может быть несколько; старые клиенты присылают один university
    const rawUnis = Array.isArray(body.universities) ? body.universities : [body.university];
    const universities = [...new Set(rawUnis.map((x) => str(x, 120, 'Вуз')).filter(Boolean))];
    if (universities.length > 5) throw bad('Вузов в анкете не больше 5');
    if (!universities.length) throw bad('Выбери хотя бы один вуз');
    const university = universities[0];
    const subjects = strList(body.subjects, 15, 'Предметы');
    if (!subjects.length) throw bad('Выбери хотя бы один предмет');
    // Страница, открытая до обновления, присылает прежние названия видов работ: записываем нынешние
    const workTypes = [...new Set(strList(body.work_types, 40, 'С чем помогаю').map((k) => kindName(k)))];
    const about = str(body.about, 1500, 'О себе');
    const priceFrom = optInt(body.price_from, 'Цена от');
    const notifyNew = body.notify_new === false ? 0 : 1;
    // Новую анкету публикуем, только если чат с человеком открывается. Правку опубликованной не проверяем
    let ex = getExecutor(user.id);
    let me = user;
    if (!ex) {
      me = await requireOpenChat(user, 'Анкету');
      ex = getExecutor(user.id); // пока сверялись с Telegram, анкету могло создать второе нажатие
    }
    const t = now();
    if (!ex) {
      q(`INSERT INTO executor_profiles (user_id, university, universities, subjects, work_types, about, price_from, notify_new, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        user.id, university, JSON.stringify(universities), JSON.stringify(subjects), JSON.stringify(workTypes), about, priceFrom, notifyNew, t, t,
      );
    } else {
      q(`UPDATE executor_profiles SET university=?, universities=?, subjects=?, work_types=?, about=?, price_from=?, notify_new=?, updated_at=? WHERE user_id=?`).run(
        university, JSON.stringify(universities), JSON.stringify(subjects), JSON.stringify(workTypes), about, priceFrom, notifyNew, t, user.id,
      );
    }
    return { executor: executorRow(getExecutor(user.id)), user: publicUser(me) };
  });

  // Перед формой анкеты или запроса: откроется ли чат со мной. Закрыт: приложение вместо формы показывает инструкцию
  route('GET', '/api/me/chat', async ({ user }) => ({ user: publicUser(await freshChat(user)) }));

  // «Проверить» в инструкции «Как открыть личку»: сверяем настройки Telegram сейчас же. Чаще раза в 3 секунды
  // Telegram не спрашиваем. Telegram может ещё минуту отдавать прежние настройки: тогда приложение просит подождать
  route('POST', '/api/me/recheck', async ({ user }) => {
    // Свежая строка, а не та, что прочитали при входе: вход сам запускает сверку, и пока читали запрос, она могла пройти
    let me = withLaunch(getUser(user.id), user);
    if (config.botToken && !me.username && !(me.privacy_checked_at > now() - 3)) me = withLaunch((await Promise.race([refreshProfile(user.id), sleep(4000)])) || getUser(user.id), user);
    return { user: publicUser(me) };
  });

  // Присылать ли новые запросы по моим предметам и вузу: переключатель прямо в карточке анкеты
  route('PUT', '/api/executor/notify', ({ user, body }) => {
    if (!getExecutor(user.id)) throw new HttpError(404, 'Анкеты пока нет');
    q('UPDATE executor_profiles SET notify_new = ? WHERE user_id = ?').run(body.on ? 1 : 0, user.id);
    return { executor: executorRow(getExecutor(user.id)) };
  });

  // Скрыть анкету из каталога или вернуть. Скрытая не видна в каталоге, пуши о новых запросах не приходят
  route('PUT', '/api/executor/visibility', async ({ user, body }) => {
    const ex = getExecutor(user.id);
    if (!ex) throw new HttpError(404, 'Анкеты пока нет');
    // Вернуть скрытую анкету в каталог значит опубликовать её снова: та же проверка, что при публикации
    if (!body.hidden && ex.is_hidden) await requireOpenChat(user, 'Анкету');
    q('UPDATE executor_profiles SET is_hidden = ? WHERE user_id = ?').run(body.hidden ? 1 : 0, user.id);
    return { executor: executorRow(getExecutor(user.id)) };
  });

  // Анкеты каталога по условиям where: поднятые в топ первыми (чья ставка больше, тот и выше), дальше по рейтингу
  const catalogRows = (where, args, limit = 100) => {
    const t = now();
    return q(`SELECT u.*, p.*, p.user_id AS uid, p.created_at AS p_created_at,
        (SELECT AVG(rating) FROM reviews r WHERE r.target_id = p.user_id AND r.role = 'executor') AS avg_rating,
        (SELECT COUNT(*) FROM reviews r WHERE r.target_id = p.user_id AND r.role = 'executor') AS reviews_count
      FROM executor_profiles p JOIN users u ON u.id = p.user_id
      WHERE ${['u.is_banned = 0', 'p.is_hidden = 0', ...where].join(' AND ')}
      ORDER BY (CASE WHEN p.bumped_until > ${t} THEN p.bump_stars ELSE 0 END) DESC, (p.bumped_until > ${t}) DESC,
        COALESCE(avg_rating, 0) DESC, reviews_count DESC, p.updated_at DESC
      LIMIT ${limit}`).all(...args);
  };
  const catalogCard = (r) => ({
    user: publicUser({ ...r, id: r.uid }),
    executor: executorRow(r),
    rating: { avg: r.avg_rating ? Math.round(r.avg_rating * 10) / 10 : null, count: r.reviews_count },
    league: leagueOf(r.uid, { ...r, user_id: r.uid, created_at: r.p_created_at }),
  });

  // Каталог исполнителей. Своя анкета стоит в общем списке на своём месте, как её видят другие:
  // с теми же фильтрами и сортировкой, скрытой её нет. Наверх она не закрепляется
  route('GET', '/api/executors', ({ query }) => {
    const where = [];
    const args = [];
    if (query.university) (where.push(HAS_UNI), args.push(query.university));
    if (query.subject) (where.push('EXISTS (SELECT 1 FROM json_each(p.subjects) WHERE value = ?)'), args.push(query.subject));
    const kinds = kindsOf(query);
    if (kinds.length) {
      // Свои варианты, вписанные до появления разделов, стоят в «Заданиях и поручениях», поэтому их находит «Другое» этого раздела
      const own = kinds.includes(WORK_OTHER);
      where.push(`EXISTS (SELECT 1 FROM json_each(p.work_types) WHERE value IN (${marks(kinds)})${own ? ` OR value NOT IN (${marks(WORK_TYPES)})` : ''})`);
      args.push(...kinds, ...(own ? WORK_TYPES : []));
    }
    if (query.q) {
      const like = `%${String(query.q).toLowerCase().slice(0, 60)}%`;
      where.push("(lower(u.first_name || ' ' || u.last_name) LIKE ? OR lower(p.about) LIKE ? OR lower(p.subjects) LIKE ?)");
      args.push(like, like, like);
    }
    const minRating = Number(query.min_rating) || 0;
    return { items: catalogRows(where, args).filter((r) => !minRating || (r.avg_rating || 0) >= minRating).map(catalogCard) };
  });

  // Публичный профиль
  route('GET', '/api/users/:id', async ({ user, params }) => {
    let target = getUser(params.id);
    if (!target) throw new HttpError(404, 'Пользователь не найден');
    // Анкету открыли, а с Telegram давно не сверялись: сверяем сейчас, чтобы имя и фото были свежими.
    // Ждём не дольше полутора секунд, иначе свежее покажем при следующем открытии.
    if (config.botToken && isStale(target)) target = (await Promise.race([refreshProfile(target.id), sleep(1500)])) || getUser(target.id);
    const ex = getExecutor(target.id);
    const viewerIsExecutor = !!getExecutor(user.id);
    // свой отзыв стоит в плашке оценки, поэтому берём на один больше, чем видно в блоке
    const reviewsOf = (role) => reviewsList(target.id, role, REVIEWS_IN_PROFILE + 1);
    const my = (role) => q('SELECT rating, text FROM reviews WHERE author_id = ? AND target_id = ? AND role = ?').get(user.id, target.id, role) || null;
    return {
      user: { ...publicUser(target), created_at: target.created_at },
      executor: executorRow(ex),
      stats: statsOf(target),
      league: leagueOf(target.id, ex),
      customer_level: customerLevelOf(target.id),
      ratings: { executor: ratingOf(target.id, 'executor'), customer: ratingOf(target.id, 'customer') },
      reviews: {
        executor: ex ? reviewsOf('executor') : [],
        // Отзывы о заказчике видят только исполнители и он сам
        customer: viewerIsExecutor || user.id === target.id ? reviewsOf('customer') : null,
      },
      // Оценить можно только после сделки, в своей роли: заказчик исполнителя, исполнитель заказчика
      can_review: { executor: !!ex && canReview(user.id, target.id, 'executor'), customer: canReview(user.id, target.id, 'customer') },
      my_reviews: { executor: my('executor'), customer: my('customer') },
      is_me: user.id === target.id,
    };
  });

  // Все отзывы о человеке в одной роли: отдельная страница из блока отзывов. Правила те же, что в анкете:
  // отзывы о заказчике видят только исполнители и он сам
  route('GET', '/api/users/:id/reviews', ({ user, params, query }) => {
    const target = getUser(params.id);
    if (!target) throw new HttpError(404, 'Пользователь не найден');
    const role = query.role === 'customer' ? 'customer' : 'executor';
    const isMe = user.id === target.id;
    const hidden = role === 'customer' && !isMe && !getExecutor(user.id);
    return {
      user: publicUser(target),
      role,
      is_me: isMe,
      rating: ratingOf(target.id, role),
      items: hidden ? null : role === 'executor' && !getExecutor(target.id) ? [] : reviewsList(target.id, role, 500),
    };
  });

  // Архив сделок: запросы, закрытые в приложении с выбранным исполнителем, где человек исполнитель (role=executor)
  // или заказчик (role=customer). В каждой второй участник, своя оценка ему и та, что он поставил в ответ.
  // Сделки с заблокированными не показываем, как и в счётчиках на плитках
  route('GET', '/api/me/deals', ({ user, query }) => {
    const asExec = query.role === 'executor';
    const otherRole = asExec ? 'customer' : 'executor';
    const rows = q(`SELECT o.*, rq.id AS rq_id, rq.title AS rq_title, rq.subject AS rq_subject, rq.category AS rq_category, rq.closed_at AS rq_closed_at
      FROM requests rq JOIN users o ON o.id = ${asExec ? 'rq.customer_id' : 'rq.chosen_executor_id'}
      WHERE ${asExec ? 'rq.chosen_executor_id' : 'rq.customer_id'} = ? AND rq.status = 'closed' AND rq.chosen_executor_id IS NOT NULL
        AND o.is_banned = 0
      ORDER BY rq.closed_at DESC, rq.id DESC LIMIT 200`).all(user.id);
    const reviewBy = (authorId, targetId, role) => q('SELECT rating, text FROM reviews WHERE author_id = ? AND target_id = ? AND role = ?').get(authorId, targetId, role) || null;
    return {
      role: asExec ? 'executor' : 'customer',
      items: rows.map((o) => ({
        request: { id: o.rq_id, title: o.rq_title, subject: o.rq_subject, category: o.rq_category, closed_at: o.rq_closed_at },
        user: publicUser(o),
        rating: ratingOf(o.id, otherRole),
        // оценить исполнителя можно, пока у него есть анкета; заказчика всегда
        can_rate: otherRole === 'customer' || !!getExecutor(o.id),
        my_review: reviewBy(user.id, o.id, otherRole),
        their_review: reviewBy(o.id, user.id, asExec ? 'executor' : 'customer'),
      })),
    };
  });

  // ---------- запросы ----------
  const requestRow = (r) => ({
    id: r.id,
    category: r.category,
    title: r.title,
    description: r.description,
    subject: r.subject,
    work_type: r.work_type,
    university: r.university,
    deadline: r.deadline,
    deadline_date: r.deadline_date || null,
    budget: r.budget,
    status: r.status,
    expired_at: r.expired_at || null,
    created_at: r.created_at,
    updated_at: r.updated_at || null,
    bumped_until: r.bumped_until,
    bump_stars: r.bumped_until > now() ? r.bump_stars : 0,
    is_bumped: r.bumped_until > now(),
    responses_count: r.responses_count ?? undefined,
    customer: r.c_id ? { ...publicUser({ id: r.c_id, first_name: r.c_first, last_name: r.c_last, username: r.c_username, photo_url: r.c_photo }), rating: ratingOf(r.c_id, 'customer'), level: levelBadge(r.c_id) } : undefined,
  });
  // Статус заказчика для карточки в ленте: «Надёжный» или «Проверенный» в правом углу строки заказчика.
  // Только ключ, название и ступень, без счётчиков до следующего статуса
  const levelBadge = (userId) => {
    const l = customerLevelOf(userId);
    return { key: l.key, title: l.title, rank: l.rank };
  };

  // Сдвиг запроса в ленте (секунды) по отзывам о заказчике.
  // Средняя с поправкой на малое число отзывов: (сумма + 4·2) / (n + 2), то есть без отзывов = 4.
  // Сдвиг = 24 ч × (средняя − 4) + до 24 ч за количество (2,4 ч за отзыв, максимум 10), если средняя ≥ 4.
  // Итого от −72 ч (всё на 1★) до +48 ч (10+ отзывов на 5★).
  const CUSTOMER_BOOST_SQL = `(3600 * (
      24 * ((COALESCE(cs.s, 0) + 8.0) / (COALESCE(cs.n, 0) + 2) - 4)
      + CASE WHEN (COALESCE(cs.s, 0) + 8.0) / (COALESCE(cs.n, 0) + 2) >= 4 THEN 2.4 * MIN(COALESCE(cs.n, 0), 10) ELSE 0 END))`;

  const REQ_SELECT = `SELECT rq.*, u.id AS c_id, u.first_name AS c_first, u.last_name AS c_last, u.username AS c_username, u.photo_url AS c_photo,
      (SELECT COUNT(*) FROM responses r WHERE r.request_id = rq.id) AS responses_count,
      (SELECT COUNT(*) FROM responses r JOIN users a ON a.id = r.executor_id
        WHERE r.request_id = rq.id AND r.id > rq.responses_seen_id AND a.is_banned = 0) AS responses_new
    FROM requests rq JOIN users u ON u.id = rq.customer_id`;
  // Сколько откликов автор запроса ещё не видел: показываем только ему самому
  const withNew = (r, row) => ({ ...row, responses_new: r.responses_new });

  // Мои запросы, и с откликами, и без. Открытые сверху, закрытые всегда под ними. В каждой группе наверху тот,
  // на который откликнулись последним; запрос без откликов стоит по времени публикации.
  // Отклики заблокированных не двигают запрос вверх
  const inboxRows = (userId) =>
    q(`SELECT * FROM (${REQ_SELECT.replace(' FROM requests rq', `,
          (SELECT MAX(r.created_at) FROM responses r JOIN users a ON a.id = r.executor_id
            WHERE r.request_id = rq.id AND a.is_banned = 0) AS last_response_at
        FROM requests rq`)} WHERE rq.customer_id = ?) ORDER BY status = 'closed', COALESCE(last_response_at, created_at) DESC, id DESC LIMIT 100`).all(userId);
  const inboxItem = (r) => ({ ...withNew(r, requestRow(r)), last_response_at: r.last_response_at || null });

  // Лента: открытые запросы других людей по фильтрам query. Своих запросов в ленте нет совсем: они в «Моих запросах»
  const feedRows = (user, query) => {
    const where = ["rq.status = 'open'", 'u.is_banned = 0', 'rq.customer_id != ?'];
    const args = [user.id];
    // «Другое» раздела: ещё и запросы этого раздела без вида работы или со своим вариантом, вписанным раньше
    const kinds = kindsOf(query);
    if (kinds.length) {
      const parts = [`rq.work_type IN (${marks(kinds)})`];
      args.push(...kinds);
      for (const c of CATEGORIES.filter((x) => kinds.includes(x.other))) {
        parts.push(`(rq.category = ? AND rq.work_type NOT IN (${marks(WORK_TYPES)}))`);
        args.push(c.id, ...WORK_TYPES);
      }
      where.push(`(${parts.join(' OR ')})`);
    } else if (query.category) {
      // Раздел отдельно присылают страницы, открытые до обновления. С видом работы он не нужен: вид стоит в одном разделе
      where.push('rq.category = ?');
      args.push(String(query.category));
    }
    // Вузов и предметов может быть несколько: «НИУ ВШЭ|МФТИ».
    // Запрос без вуза адресован всем, поэтому он виден при любом фильтре по вузу, в том числе «Мои вузы»
    for (const k of ['university', 'subject']) {
      const list = [...new Set(String(query[k] || '').split('|').map((x) => x.trim()).filter(Boolean))].slice(0, 30);
      if (!list.length) continue;
      const inList = `rq.${k} IN (${marks(list)})`;
      where.push(k === 'university' ? `(${inList} OR rq.university = '')` : inList);
      args.push(...list);
    }
    // «Мои предметы»: только предметы из моей анкеты исполнителя (фильтр ленты по умолчанию)
    if (query.my_subjects) (where.push('rq.subject IN (SELECT value FROM executor_profiles p, json_each(p.subjects) WHERE p.user_id = ?)'), args.push(user.id));
    if (query.q) {
      const like = `%${String(query.q).toLowerCase().slice(0, 60)}%`;
      where.push('(lower(rq.title) LIKE ? OR lower(rq.description) LIKE ? OR lower(rq.subject) LIKE ?)');
      args.push(like, like, like);
    }
    // Органика: свежесть + рейтинг заказчика. Хороший заказчик «молодит» запрос до 48 ч, плохой «старит».
    // Платные ставки аукциона всегда выше органики.
    return q(`${REQ_SELECT}
      LEFT JOIN (SELECT r.target_id, COUNT(*) AS n, SUM(r.rating) AS s FROM reviews r JOIN users a ON a.id = r.author_id
                 WHERE r.role = 'customer' AND a.is_banned = 0 GROUP BY r.target_id) cs ON cs.target_id = rq.customer_id
      WHERE ${where.join(' AND ')}
      ORDER BY (CASE WHEN rq.bumped_until > ${now()} THEN rq.bump_stars ELSE 0 END) DESC, (rq.bumped_until > ${now()}) DESC,
        rq.created_at + ${CUSTOMER_BOOST_SQL} DESC, rq.id DESC LIMIT 100`).all(...args);
  };
  // Запросы, на которые человек уже откликнулся: вместо «Откликнуться» там «Отклик отправлен»
  const respondedIds = (userId) => new Set(q('SELECT request_id FROM responses WHERE executor_id = ?').all(userId).map((r) => r.request_id));

  route('GET', '/api/requests', ({ user, query }) => {
    if (query.scope === 'mine') {
      return { items: q(`${REQ_SELECT} WHERE rq.customer_id = ? ORDER BY rq.status = 'closed', rq.created_at DESC LIMIT 100`).all(user.id).map((r) => withNew(r, requestRow(r))) };
    }
    // «Мои запросы»: отклики собраны по запросам
    if (query.scope === 'inbox') return { items: inboxRows(user.id).map(inboxItem) };
    // «Мои» → «Мои отклики»: запросы, на которые я откликнулся. Открытые сверху, закрытые под ними;
    // в каждой группе по времени моего отклика, свежие сверху
    if (query.scope === 'responded') {
      return {
        items: q(`${REQ_SELECT.replace(' FROM requests rq', ', me.created_at AS my_response_at FROM requests rq')} JOIN responses me ON me.request_id = rq.id AND me.executor_id = ? ORDER BY rq.status = 'open' DESC, me.created_at DESC, me.id DESC LIMIT 100`)
          .all(user.id)
          .map((r) => ({ ...requestRow(r), my_response_at: r.my_response_at })),
      };
    }
    const responded = respondedIds(user.id);
    return { items: feedRows(user, query).map((r) => ({ ...requestRow(r), i_responded: responded.has(r.id) })) };
  });

  // «Главная»: весь первый экран одним запросом. Новые отклики при этом остаются новыми: просмотренными их
  // делают только «Отклики» и сам запрос.
  // people: кто поможет. Порядок каталога, без своей анкеты. Здесь важны лица, поэтому среди тех, о ком ещё нет
  // отзывов, раньше стоят люди с фото, а с оценкой ниже 4 последними (поднятых в топ это не касается).
  // requests: мои незакрытые запросы, responders: лица откликнувшихся, свежие первыми.
  // feed: исполнителю новые запросы по предметам и вузам из его анкеты, то есть лента с её первыми фильтрами, без тех,
  // на которые он уже откликнулся. total: сколько всего в такой ленте. Без анкеты feed пуст (null)
  const HOME = { people: 10, requests: 2, responders: 3, feed: 2 };
  route('GET', '/api/home', ({ user }) => {
    const ex = getExecutor(user.id);
    const place = (x) => (x.executor.is_bumped ? 0 : x.rating.count ? (x.rating.avg >= 4 ? 1 : 4) : x.user.photo_url ? 2 : 3);
    const people = catalogRows(['p.user_id != ?'], [user.id], 40).map(catalogCard).sort((a, b) => place(a) - place(b)).slice(0, HOME.people);
    const mine = inboxRows(user.id).filter((r) => r.status !== 'closed');
    const responders = (id) => q(`SELECT u.* FROM responses r JOIN users u ON u.id = r.executor_id
      WHERE r.request_id = ? AND u.is_banned = 0 ORDER BY r.id DESC LIMIT ${HOME.responders}`).all(id).map(publicUser);
    const feed = ex && feedRows(user, { my_subjects: 1, university: unisOf(ex).join('|') });
    const responded = respondedIds(user.id);
    return {
      people,
      requests: { total: mine.length, items: mine.slice(0, HOME.requests).map((r) => ({ ...inboxItem(r), responders: responders(r.id) })) },
      feed: feed ? { total: feed.length, items: feed.filter((r) => !responded.has(r.id)).slice(0, HOME.feed).map((r) => ({ ...requestRow(r), i_responded: false })) } : null,
    };
  });

  // «Отклики» → «Мне откликнулись»: сами отклики на мои запросы, кто и к какому запросу, свежие сверху.
  // Отклики на закрытые запросы внизу. Новый, пока автор его не видел; от заблокированных не показываем.
  // Список показывает отклики целиком, поэтому, открыв его, автор их увидел: метки «новый» и точка на вкладке гаснут,
  // а у исполнителя на отклике две галочки. По запросам те же отклики собраны в «Моих запросах»
  route('GET', '/api/responses/incoming', ({ user }) => {
    const items = q(`SELECT r.id, r.message, r.price, r.created_at, r.updated_at, r.executor_id,
          rq.id AS rid, rq.title, rq.subject, rq.category, rq.work_type, rq.university, rq.status, rq.responses_seen_id, rq.chosen_executor_id,
          u.first_name, u.last_name, u.username, u.photo_url, u.private_forwards
        FROM responses r JOIN requests rq ON rq.id = r.request_id JOIN users u ON u.id = r.executor_id
        WHERE rq.customer_id = ? AND u.is_banned = 0 ORDER BY rq.status = 'open' DESC, r.created_at DESC, r.id DESC LIMIT 100`)
      .all(user.id)
      .map((x) => ({
        ...responseView(x, { ...x, id: x.executor_id }),
        is_new: x.id > x.responses_seen_id,
        is_chosen: x.chosen_executor_id === x.executor_id,
        request: { id: x.rid, title: x.title, subject: x.subject, category: x.category, work_type: x.work_type, university: x.university, status: x.status },
      }));
    if (items.some((x) => x.is_new)) {
      q(`UPDATE requests SET responses_seen_id = (SELECT COALESCE(MAX(id), 0) FROM responses WHERE request_id = requests.id)
         WHERE customer_id = ?`).run(user.id);
    }
    return { items };
  });

  // «Отклики» → «Мои отклики»: мои отклики на чужие запросы, к какому запросу и кому, свежие сверху, закрытые внизу.
  // is_seen: заказчик уже видел отклик (две галочки), is_chosen: заказчик выбрал меня, закрывая запрос
  route('GET', '/api/responses/mine', ({ user }) => ({
    items: q(`SELECT r.id, r.message, r.price, r.created_at, r.updated_at,
          rq.id AS rid, rq.title, rq.subject, rq.category, rq.work_type, rq.university, rq.status, rq.responses_seen_id, rq.chosen_executor_id,
          u.id AS cid, u.first_name, u.last_name, u.username, u.photo_url, u.private_forwards
        FROM responses r JOIN requests rq ON rq.id = r.request_id JOIN users u ON u.id = rq.customer_id
        WHERE r.executor_id = ? ORDER BY rq.status = 'open' DESC, r.created_at DESC, r.id DESC LIMIT 100`)
      .all(user.id)
      .map((x) => ({
        id: x.id, message: x.message, price: x.price, created_at: x.created_at, updated_at: x.updated_at || null,
        is_seen: x.id <= x.responses_seen_id,
        is_chosen: x.chosen_executor_id === user.id,
        request: { id: x.rid, title: x.title, subject: x.subject, category: x.category, work_type: x.work_type, university: x.university, status: x.status },
        customer: { ...publicUser({ ...x, id: x.cid }), rating: ratingOf(x.cid, 'customer'), level: customerLevelOf(x.cid) },
      })),
  }));

  const requestFields = (body) => {
    const category = str(body.category, 20, 'Раздел', { required: true });
    if (!CATEGORIES.some((c) => c.id === category)) throw bad('Неизвестный раздел');
    const workType = kindName(str(body.work_type, 60, 'Вид работы'), category);
    return {
      // Вид работы живёт в одном разделе. Страница, открытая до обновления, может прислать его с другим
      category: kindCategory(workType) || category,
      title: str(body.title, 120, 'Что нужно', { required: true }),
      description: str(body.description, 3000, 'Подробности'),
      subject: str(body.subject, 60, 'Предмет', { required: true }),
      workType,
      university: str(body.university, 120, 'Вуз'),
      budget: optInt(body.budget, 'Бюджет'),
    };
  };
  // Срок обязателен: дата YYYY-MM-DD от сегодня (по Москве) до трёх месяцев вперёд. Старое приложение может прислать
  // только срок словами («20 декабря»): разбираем его. keep: дата, которую можно оставить как есть (при правке; её же берём, если дату не прислали)
  const deadlineField = (body, keep = null) => {
    let d = body.deadline_date ? String(body.deadline_date) : parseDeadlineText(body.deadline, now()) || keep;
    if (!d) throw bad('Выбери срок: до какого числа нужна помощь');
    if (!isIsoDate(d)) throw bad('Неверная дата срока');
    if (d === keep) return d;
    const today = mskDate();
    if (d < today) throw bad('Срок уже прошёл, выбери дату позже');
    if (daysBetween(today, d) > MAX_DEADLINE_DAYS) throw bad('Срок не дальше трёх месяцев. Если нужно позже, поставь дату с запасом и потом перенеси');
    return d;
  };

  route('POST', '/api/requests', async ({ user, body }) => {
    const { category, title, description, subject, workType, university, budget } = requestFields(body);
    const deadlineDate = deadlineField(body);
    const deadline = fmtDate(deadlineDate);
    const recent = q('SELECT COUNT(*) AS c FROM requests WHERE customer_id = ? AND created_at > ?').get(user.id, now() - DAY).c;
    if (recent >= 10) throw new HttpError(429, 'Не больше 10 запросов в сутки');
    // Запрос публикуем, только если исполнители смогут написать заказчику
    await requireOpenChat(user, 'Запрос');
    const t = now();
    const { lastInsertRowid: id } = q(`INSERT INTO requests (customer_id, category, title, description, subject, work_type, university, deadline, deadline_date, hint_asked, budget, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`).run(user.id, category, title, description, subject, workType, university, deadline, deadlineDate, budget, t);

    // Пуш исполнителям того же вуза с этим предметом
    const targets = q(`SELECT p.user_id FROM executor_profiles p JOIN users u ON u.id = p.user_id
       WHERE p.notify_new = 1 AND p.is_hidden = 0 AND u.is_banned = 0 AND p.user_id != ?
         AND EXISTS (SELECT 1 FROM json_each(p.subjects) WHERE value = ?)
         AND (? = '' OR ${HAS_UNI})
       ORDER BY (CASE WHEN p.bumped_until > CAST(strftime('%s','now') AS INTEGER) THEN p.bump_stars ELSE 0 END) DESC, p.bumped_until DESC LIMIT 50`).all(user.id, subject, university, university);
    const terms = [budget ? `Бюджет: до ${money(budget)} ₽` : 'Цена договорная', `срок: до ${escapeHtml(deadline)}`].filter(Boolean).join(' · ');
    const text = `🆕 <b>Новый запрос по твоему предмету</b>\n\n<b>${escapeHtml(title)}</b>\n${[subject, kindTitle({ category, workType }), university].filter(Boolean).map(escapeHtml).join(' · ')}\n${terms}${quote(description, 220)}`;
    for (const tgt of targets) notify(tgt.user_id, text, [appButton('Посмотреть и откликнуться', `request/${id}`)]);
    return { id: Number(id) };
  });

  // Отклик как сообщение: в приложении одна карточка на обе стороны (у заказчика в списке откликов и у автора
  // на экране запроса), поэтому и данные у них одни: текст, цена, время и шапка исполнителя (лига, рейтинг, анкета)
  const responseView = (x, u) => ({
    id: x.id, message: x.message, price: x.price, created_at: x.created_at, updated_at: x.updated_at || null,
    executor: { ...publicUser(u), rating: ratingOf(u.id, 'executor'), league: leagueOf(u.id), profile: executorRow(getExecutor(u.id)) },
  });
  // Та же карточка в сообщении бота заказчику, насколько позволяет Telegram: шапка исполнителя (имя, «Топ», лига,
  // рейтинг, вуз), его слова цитатой (длинные сворачиваются), цена. «Написать» открывает приложение и сразу чат,
  // как кнопка на карточке: так нажатие засчитывается, и через пару дней бот позовёт обоих оценить друг друга
  const responseNote = (title, r, u, message, price) => {
    const ex = getExecutor(u.id);
    const league = leagueOf(u.id, ex);
    // вузы как на карточке: первый из анкеты и «+N» за остальные
    const unis = ex ? unisOf(ex) : [];
    const head = [
      `<b>${escapeHtml(displayName(u))}</b>${ex?.bumped_until > now() ? ' · 🔥 Топ' : ''}`,
      [league && `${league.emoji} ${league.title}`, ratingText(ratingOf(u.id, 'executor')) || 'нет отзывов'].filter(Boolean).join(' · '),
      unis.length && `🏛 ${escapeHtml(unis[0])}${unis.length > 1 ? ` +${unis.length - 1}` : ''}`,
    ].filter(Boolean).join('\n');
    const said = `<blockquote${message.length > 280 ? ' expandable' : ''}>${escapeHtml(cut(message, 1000))}</blockquote>`;
    return [
      `${title}\nна запрос «${escapeHtml(r.title)}»\n\n${head}\n${said}\nЦена: ${price ? `<b>${money(price)} ₽</b>` : 'договорная'}`,
      [appButton('✉️ Написать', `request/${r.id}/write/${u.id}`), appButton('Открыть', `request/${r.id}`, false)],
    ];
  };

  route('GET', '/api/requests/:id', ({ user, params }) => {
    const r = q(`${REQ_SELECT} WHERE rq.id = ?`).get(params.id);
    if (!r) throw new HttpError(404, 'Запрос не найден');
    const isOwner = r.customer_id === user.id;
    const out = { request: requestRow(r), is_owner: isOwner, chosen_executor_id: r.chosen_executor_id };
    if (isOwner) {
      if (r.bumped_until > now() && r.status === 'open') out.request.bump_rank = bumpPlace('requests', 'id', r.id, r.bump_stars);
      out.responses = q(`SELECT r.*, u.id AS uid, u.first_name, u.last_name, u.username, u.photo_url, u.private_forwards FROM responses r
          JOIN users u ON u.id = r.executor_id WHERE r.request_id = ? ORDER BY r.created_at ASC`)
        .all(r.id)
        .map((x) => ({ ...responseView(x, { ...x, id: x.uid }), is_new: x.id > r.responses_seen_id }));
      // Автор открыл запрос: все отклики на нём теперь просмотрены
      q('UPDATE requests SET responses_seen_id = (SELECT COALESCE(MAX(id), 0) FROM responses WHERE request_id = ?) WHERE id = ?').run(r.id, r.id);
    } else {
      // Свой отклик исполнитель видит той же карточкой, что заказчик. is_seen: заказчик открыл запрос уже после
      // отклика, в карточке это две галочки, как у прочитанного сообщения в Telegram
      const mine = q('SELECT * FROM responses WHERE request_id = ? AND executor_id = ?').get(r.id, user.id);
      out.my_response = mine ? { ...responseView(mine, user), is_seen: mine.id <= r.responses_seen_id } : null;
      out.has_executor_profile = !!getExecutor(user.id);
      // Статус заказчика рядом с его именем: исполнитель видит, что заказчик проверенный
      out.request.customer.level = customerLevelOf(r.customer_id);
    }
    return out;
  });

  // Редактирование своего запроса. Пуш исполнителям повторно не шлём.
  route('PUT', '/api/requests/:id', ({ user, params, body }) => {
    const r = q('SELECT * FROM requests WHERE id = ?').get(params.id);
    if (!r || r.customer_id !== user.id) throw new HttpError(404, 'Запрос не найден');
    const f = requestFields(body);
    const d = deadlineField(body, r.deadline_date);
    q(`UPDATE requests SET category=?, title=?, description=?, subject=?, work_type=?, university=?, deadline=?, deadline_date=?, budget=?, updated_at=? WHERE id=?`).run(
      f.category, f.title, f.description, f.subject, f.workType, f.university, fmtDate(d), d, f.budget, now(), r.id,
    );
    // Срок вышел, а в форме поставили новую дату: запрос возвращается в ленту
    if (r.status === 'expired' && d >= mskDate()) setDeadline(r, d);
    return { ok: true };
  });

  route('POST', '/api/requests/:id/close', ({ user, params, body }) => {
    const r = q('SELECT * FROM requests WHERE id = ?').get(params.id);
    if (!r || r.customer_id !== user.id) throw new HttpError(404, 'Запрос не найден');
    const chosen = body.executor_id ? Number(body.executor_id) : null;
    if (chosen && !q('SELECT 1 FROM responses WHERE request_id = ? AND executor_id = ?').get(r.id, chosen) && !areConnected(user.id, chosen))
      throw bad('Этот исполнитель не связан с запросом');
    closeRequest(r, user, chosen);
    return { ok: true };
  });

  // Закрыть запрос (из приложения или кнопкой в чате бота). chosen: кто помог, ему уходит «Тебя выбрали»
  function closeRequest(r, user, chosen) {
    q("UPDATE requests SET status = 'closed', chosen_executor_id = ?, closed_at = ?, expired_at = NULL WHERE id = ?").run(chosen, now(), r.id);
    if (chosen) {
      // Исполнителя сразу зовём оценить заказчика; если отзыв уже есть, просто сообщаем
      const reviewed = q("SELECT 1 FROM reviews WHERE author_id = ? AND target_id = ? AND role = 'customer'").get(chosen, user.id);
      notify(
        chosen,
        `🤝 <b>Тебя выбрали исполнителем</b>\n\nЗапрос «${escapeHtml(r.title)}» закрыт. Заказчик: ${mention(user)}.${reviewed ? '' : '\n\nКогда закончите работу, оцени заказчика: отзыв увидят другие исполнители.'}`,
        [reviewed ? appButton('Профиль заказчика', `user/${user.id}/customer`) : appButton('Оценить заказчика', `user/${user.id}/review/customer`)],
      );
    }
  }

  // Новый срок: запрос снова в ленте, и после этого срока бот снова спросит, как всё сложилось
  function setDeadline(r, d) {
    q("UPDATE requests SET deadline = ?, deadline_date = ?, status = 'open', expired_at = NULL, closed_at = NULL, deadline_asked = 0 WHERE id = ?").run(fmtDate(d), d, r.id);
  }

  // «Перенести срок» на плашке «Срок вышел» и в календаре: та же проверка даты, что в форме
  route('POST', '/api/requests/:id/extend', async ({ user, params, body }) => {
    const r = q('SELECT * FROM requests WHERE id = ?').get(params.id);
    if (!r || r.customer_id !== user.id) throw new HttpError(404, 'Запрос не найден');
    if (r.moderated) throw new HttpError(403, 'Запрос снят модератором. Если это ошибка, напиши команде');
    if (r.status === 'closed') throw bad('Запрос закрыт. Открой его снова');
    const d = deadlineField(body);
    if (r.status === 'expired') await requireOpenChat(user, 'Запрос');
    setDeadline(r, d);
    return { ok: true, deadline: fmtDate(d), deadline_date: d };
  });

  route('POST', '/api/requests/:id/reopen', async ({ user, params, body }) => {
    const r = q('SELECT * FROM requests WHERE id = ?').get(params.id);
    if (!r || r.customer_id !== user.id) throw new HttpError(404, 'Запрос не найден');
    if (r.moderated) throw new HttpError(403, 'Запрос снят модератором. Если это ошибка, напиши команде');
    // Срок уже прошёл или его не было: открыть можно только с новой датой (code: приложение покажет календарь)
    const keep = r.deadline_date && r.deadline_date >= mskDate() ? r.deadline_date : null;
    if (!keep && !body.deadline_date) throw new HttpError(400, 'Выбери новый срок', { code: 'deadline_required' });
    const d = body.deadline_date ? deadlineField(body, keep) : keep;
    // Открыть запрос снова значит опубликовать его: та же проверка, что при публикации
    await requireOpenChat(user, 'Запрос');
    // после следующего закрытия «Как всё прошло?» придёт снова тем, кто ещё не оценил (могут выбрать другого исполнителя)
    setDeadline(r, d);
    q('UPDATE requests SET review_asked = 0 WHERE id = ?').run(r.id);
    return { ok: true };
  });

  route('POST', '/api/requests/:id/responses', ({ user, params, body }) => {
    const r = q('SELECT * FROM requests WHERE id = ?').get(params.id);
    if (!r) throw new HttpError(404, 'Запрос не найден');
    if (r.status === 'expired') throw bad('Срок по запросу вышел, откликаться уже поздно');
    if (r.status !== 'open') throw bad('Запрос уже закрыт');
    if (r.customer_id === user.id) throw bad('Нельзя откликнуться на свой запрос');
    if (!getExecutor(user.id)) throw bad('Сначала заполни анкету исполнителя в профиле');
    const message = str(body.message, 1000, 'Сообщение', { required: true });
    const price = optInt(body.price, 'Цена');
    // Отозванные за сутки тоже в счёте, иначе «откликнулся, отозвал» обходит лимит
    const dayCount = q(`SELECT (SELECT COUNT(*) FROM responses WHERE executor_id = :u AND created_at > :t)
      + (SELECT COUNT(*) FROM response_withdrawals WHERE executor_id = :u AND response_created_at > :t) AS c`).get({ u: user.id, t: now() - DAY }).c;
    if (dayCount >= 30) throw new HttpError(429, 'Не больше 30 откликов в сутки');
    try {
      q('INSERT INTO responses (request_id, executor_id, message, price, created_at) VALUES (?, ?, ?, ?, ?)').run(r.id, user.id, message, price, now());
    } catch (e) {
      if (String(e.message).includes('UNIQUE')) throw bad('Отклик на этот запрос уже отправлен');
      throw e;
    }
    // Повторный отклик после отзыва: заказчику уже приходило уведомление по этому запросу, второй раз не шлём
    if (q('SELECT 1 FROM response_withdrawals WHERE request_id = ? AND executor_id = ?').get(r.id, user.id)) return { ok: true };
    notify(r.customer_id, ...responseNote('📩 <b>Новый отклик</b>', r, user, message, price));
    return { ok: true };
  });

  // Изменить свой отклик, пока запрос открыт
  route('PUT', '/api/requests/:id/responses', ({ user, params, body }) => {
    const r = q('SELECT * FROM requests WHERE id = ?').get(params.id);
    if (!r) throw new HttpError(404, 'Запрос не найден');
    const mine = q('SELECT * FROM responses WHERE request_id = ? AND executor_id = ?').get(r.id, user.id);
    if (!mine) throw new HttpError(404, 'Отклик не найден');
    if (r.status !== 'open') throw bad('Запрос уже закрыт');
    const message = str(body.message, 1000, 'Сообщение', { required: true });
    const price = optInt(body.price, 'Цена');
    q('UPDATE responses SET message = ?, price = ?, updated_at = ? WHERE id = ?').run(message, price, now(), mine.id);
    if (message !== mine.message || price !== mine.price) notify(r.customer_id, ...responseNote('✏️ <b>Отклик изменён</b>', r, user, message, price));
    return { ok: true };
  });

  // Отозвать свой отклик: он пропадает у заказчика и из «Моих откликов». Нельзя, если заказчик уже выбрал тебя исполнителем
  route('DELETE', '/api/requests/:id/responses', ({ user, params }) => {
    const r = q('SELECT * FROM requests WHERE id = ?').get(params.id);
    if (!r) throw new HttpError(404, 'Запрос не найден');
    const mine = q('SELECT * FROM responses WHERE request_id = ? AND executor_id = ?').get(r.id, user.id);
    if (!mine) throw new HttpError(404, 'Отклик не найден');
    if (r.chosen_executor_id === user.id) throw bad('Заказчик уже выбрал тебя исполнителем, отклик нельзя отозвать');
    q('INSERT INTO response_withdrawals (request_id, executor_id, response_created_at, created_at) VALUES (?, ?, ?, ?)').run(r.id, user.id, mine.created_at, now());
    q('DELETE FROM responses WHERE id = ?').run(mine.id);
    return { ok: true };
  });

  // ---------- связь ----------
  // Кто нажимал «Написать» мне: вся история, свежие сверху. Открыл раздел — всё помечается просмотренным
  route('GET', '/api/contacts', ({ user }) => {
    const seen = user.contacts_seen_id || 0;
    const items = q(`
      SELECT a.*, c.id AS contact_id, c.role AS contact_role, c.created_at AS contact_at, c.request_id AS contact_request, rq.title AS request_title, rq.customer_id AS request_customer
      FROM contacts c JOIN users a ON a.id = c.from_user LEFT JOIN requests rq ON rq.id = c.request_id
      WHERE c.to_user = ? AND a.is_banned = 0
      ORDER BY c.created_at DESC, c.id DESC LIMIT 300`).all(user.id).map((r) => ({
      id: r.contact_id,
      user: publicUser(r),
      role: r.contact_role,
      // mine: нажали в моём запросе; иначе в моём отклике на чужой запрос
      request: r.contact_request && r.request_title != null ? { id: r.contact_request, title: r.request_title, mine: r.request_customer === user.id } : null,
      created_at: r.contact_at,
      is_new: r.contact_id > seen,
    }));
    q('UPDATE users SET contacts_seen_id = (SELECT COALESCE(MAX(id), 0) FROM contacts WHERE to_user = ?) WHERE id = ?').run(user.id, user.id);
    return { items, people: new Set(items.map((i) => i.user.id)).size };
  });

  route('POST', '/api/contact', async ({ user, body }) => {
    let target = getUser(Number(body.user_id));
    if (!target || target.id === user.id) throw bad('Некому писать');
    const requestId = body.request_id ? Number(body.request_id) : null;
    const reqRow = requestId ? q('SELECT * FROM requests WHERE id = ?').get(requestId) : null;
    const recent = q('SELECT 1 FROM contacts WHERE from_user = ? AND to_user = ? AND created_at > ?').get(user.id, target.id, now() - 3600);
    // Пишут заказчику, если это его запрос или у него нет анкеты исполнителя. В плитку «написали» в анкете
    // идут только обращения к исполнителю. Очков лиги нажатия не дают: лига растёт только от отзывов.
    // as: 'customer', если пишут из анкеты, открытой в роли заказчика (из запроса), даже когда у него есть анкета исполнителя
    const role = (reqRow && reqRow.customer_id === target.id) || !getExecutor(target.id) || body.as === 'customer' ? 'customer' : 'executor';
    if (!recent) q('INSERT INTO contacts (from_user, to_user, request_id, role, created_at) VALUES (?, ?, ?, ?, ?)').run(user.id, target.id, reqRow ? reqRow.id : null, role, now());

    // Свежие настройки приватности обоих: от них зависит, какую ссылку можно дать
    [target, user] = await Promise.all([refreshProfile(target.id), refreshProfile(user.id)]);
    const name = (u) => `<b>${escapeHtml(displayName(u))}</b>`;
    // Анкета открывается в той роли, в которой человек участвует в этом контакте: к кому обратились как
    // к исполнителю, тот исполнитель, а написавший ему заказчик (и наоборот)
    const roleOf = (u) => (u.id === target.id ? role : role === 'executor' ? 'customer' : 'executor');
    const profile = (u) => [appButton('Профиль', `user/${u.id}/${roleOf(u)}`, false)];

    // В мини-приложении чат открывается только по t.me-ссылке (она работает при любой приватности).
    // Без юзернейма шлём кнопку по id в бота, а если профиль скрыт, предупреждаем, что напишут с той стороны.
    let reachable = true;
    if (!target.username) {
      reachable = await notifyWithChat(user.id, target,
        `✉️ <b>Открой чат</b>\n\n${mention(target)} уже знает, что ты хочешь связаться. Нажми «Написать», чтобы открыть личный чат.`,
        `🔒 <b>Чат отсюда не открыть</b>\n\nУ ${name(target)} скрыт профиль в настройках приватности Telegram и нет юзернейма. Бот уже передал, что ты хочешь связаться: жди сообщение в личке.`,
        profile(target));
    }
    if (!recent) {
      const about = reqRow ? `\nпо запросу «${escapeHtml(reqRow.title)}»` : '';
      const head = (who) => `👋 <b>${who} хочет связаться с тобой</b>${about}\n\n`;
      const text = head(linkName(user)) + (reachable
        ? 'Сообщение, скорее всего, уже ждёт тебя в личке.'
        : 'У тебя скрыт профиль в Telegram, поэтому открыть чат с тобой не получается. Начни разговор: нажми «Написать».');
      const fallback = head(escapeHtml(displayName(user))) + (reachable
        ? 'Ссылки на чат нет: профиль в Telegram скрыт. Жди сообщение в личке.'
        : 'Но у вас обоих скрыт профиль в Telegram, поэтому открыть чат не получится. Чтобы связаться, одному из вас нужно задать юзернейм в настройках Telegram.');
      // Чат с ним самим не открыть: под сообщением ещё и «Как открыть личку», чтобы в следующий раз писали сразу
      await notifyWithChat(target.id, user, text, fallback, profile(user), reachable ? null : [fixButton()]);
    }
    if (target.username) return { link: `https://t.me/${target.username}` };
    return reachable ? { sent_to_bot: true } : { unreachable: true };
  });

  route('POST', '/api/reviews', ({ user, body }) => {
    const targetId = Number(body.target_id);
    const role = body.role === 'customer' ? 'customer' : body.role === 'executor' ? 'executor' : null;
    if (!role) throw bad('Неизвестная роль');
    const rating = Number(body.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw bad('Оценка от 1 до 5');
    const text = str(body.text, 1500, 'Отзыв');
    if (targetId === user.id) throw bad('Нельзя оценить себя');
    const target = getUser(targetId);
    if (!target) throw new HttpError(404, 'Пользователь не найден');
    if (role === 'executor' && !getExecutor(targetId)) throw bad('У пользователя нет анкеты исполнителя');
    if (!canReview(user.id, targetId, role))
      throw new HttpError(403, role === 'executor'
        ? 'Оценить исполнителя можно, когда закроешь запрос в приложении и выберешь его'
        : 'Оценить заказчика можно, когда он закроет запрос в приложении и выберет тебя');
    const t = now();
    const existed = q('SELECT 1 FROM reviews WHERE author_id = ? AND target_id = ? AND role = ?').get(user.id, targetId, role);
    const before = role === 'executor' ? leagueOf(targetId) : null;
    q(`INSERT INTO reviews (author_id, target_id, role, rating, text, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(author_id, target_id, role) DO UPDATE SET rating=excluded.rating, text=excluded.text, updated_at=excluded.updated_at`).run(
      user.id, targetId, role, rating, text, t, t,
    );
    if (before) (resetBoards(), notifyLeagueUp(targetId, before, leagueOf(targetId)));
    if (!existed) {
      // Автор отзыва был в этой паре другой стороной: на добрый отзыв предлагаем ответить своей оценкой
      const back = role === 'executor' ? 'customer' : 'executor';
      const canBack = rating >= 4 && (back === 'customer' || getExecutor(user.id)) && canReview(targetId, user.id, back)
        && !q('SELECT 1 FROM reviews WHERE author_id = ? AND target_id = ? AND role = ?').get(targetId, user.id, back);
      notify(
        targetId,
        `⭐ <b>Новый отзыв о тебе как о${role === 'executor' ? 'б исполнителе' : ' заказчике'}</b>\n\n${starsLine(rating)} · ${escapeHtml(displayName(user))}${quote(text)}`,
        [appButton('Посмотреть отзыв', `user/${targetId}/${role}/reviews`)],
        canBack ? [appButton(back === 'customer' ? 'Оценить заказчика в ответ' : 'Оценить исполнителя в ответ', `user/${user.id}/review/${back}`, false)] : null,
      );
    }
    return { ok: true };
  });

  route('POST', '/api/complaints', ({ user, body }) => {
    const targetId = Number(body.target_id);
    const target = getUser(targetId);
    if (!target || targetId === user.id) throw bad('На кого жалоба?');
    const text = str(body.text, 1500, 'Жалоба', { required: true });
    const requestId = body.request_id ? Number(body.request_id) : null;
    q('INSERT INTO complaints (author_id, target_id, request_id, text, created_at) VALUES (?, ?, ?, ?, ?)').run(user.id, targetId, requestId, text, now());
    for (const admin of config.adminIds) {
      bot.safe('sendMessage', {
        chat_id: admin,
        parse_mode: 'HTML',
        text: `🚩 <b>Жалоба</b>\n\nОт: ${mention(user)} (<code>${user.id}</code>)\nНа: ${mention(target)} (<code>${target.id}</code>)${requestId ? `\nЗапрос: #${requestId}` : ''}${quote(text, 1500)}\n\nЗаблокировать: <code>/ban ${target.id}</code>`,
      });
    }
    return { ok: true };
  });

  // ---------- сообщения команде ----------
  // Из приложения («Написать команде») и из чата с ботом. Уходят админам, отвечают человеку в личке
  // или командой /reply. Не больше шести в час от одного человека.
  const supportLog = new Map();
  const supportAllowed = (userId) => {
    const t = Date.now();
    const recent = (supportLog.get(userId) || []).filter((x) => x > t - 3600_000);
    if (recent.length >= 6) return false;
    supportLog.set(userId, [...recent, t]);
    return true;
  };
  const supportHead = (user, via, topic) =>
    `🆘 <b>${topic === 'payment' ? 'Вопрос по оплате' : 'Сообщение команде'}</b> · ${via}\nОт: ${mention(user)}${user.username ? ` @${escapeHtml(user.username)}` : ''} (<code>${user.id}</code>)`;
  const supportFoot = (user) => `\n\nОтветить: <code>/reply ${user.id} </code>`;
  // true, если сообщение дошло хотя бы до одного админа
  const toSupport = async (user, text, { via = 'из приложения', topic = '' } = {}) => {
    // Сообщение остаётся во «Входящих» админки, даже если до чата админов не дошло
    admin.logSupport(user.id, 'in', text, { topic });
    let ok = false;
    for (const admin of config.adminIds) {
      const sent = await bot.safe('sendMessage', { chat_id: admin, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, text: `${supportHead(user, via, topic)}${quote(text, 3000)}${supportFoot(user)}` });
      ok = ok || !!sent;
    }
    return ok;
  };

  route('POST', '/api/support', async ({ user, body }) => {
    const text = str(body.text, 1500, 'Сообщение', { required: true });
    if (!supportAllowed(user.id)) throw new HttpError(429, 'Слишком много сообщений подряд. Предыдущие уже у команды');
    if (!(await toSupport(user, text, { topic: body.topic === 'payment' ? 'payment' : '' }))) throw new HttpError(503, 'Не получилось передать сообщение. Напиши его боту в чат');
    return { ok: true };
  });

  // Правила: тот же список, что бот присылает по /terms
  route('GET', '/api/rules', () => ({ title: 'Правила', items: rulesList(config) }));

  // ---------- оплата звёздами ----------
  // Платформа бесплатная. За звёзды можно только поднять в топ свою анкету или свой запрос.
  // Продвижение работает как аукцион: ставка от минимума, среди поднятых выше тот, чья ставка больше.
  // Ставка действует bumpHours часов. Доплата, пока продвижение идёт, прибавляется к ставке
  // и снова отсчитывает bumpHours от момента оплаты.
  const PRODUCTS = {
    bump: {
      title: (s) => `Анкета в топе: ставка ${s} ⭐`,
      description: () => `Анкета ${config.prices.bumpHours} ч стоит в каталоге выше всех, кто поставил меньше, и первой получает пуш о новых запросах.`,
    },
    request_bump: {
      title: (s) => `Запрос в топе: ставка ${s} ⭐`,
      description: () => `Запрос ${config.prices.bumpHours} ч стоит в ленте выше всех, кто поставил меньше. Его увидит больше исполнителей.`,
    },
  };

  const parseStars = (v) => {
    const n = Number(v);
    return Number.isInteger(n) ? n : NaN;
  };

  // Можно ли сделать ставку. Возвращает текст ошибки или null. Нужна и боту в pre_checkout_query.
  const checkPromotion = (userId, product, requestId, stars) => {
    if (!PRODUCTS[product]) return 'Неизвестная услуга';
    const { bumpMinStars: min, bumpMaxStars: max } = config.prices;
    if (stars !== undefined) {
      const n = parseStars(stars);
      if (!(n >= min)) return `Минимальная ставка ${min} ⭐`;
      if (n > max) return `Максимальная ставка за один раз ${max} ⭐`;
    }
    if (product === 'bump' && !getExecutor(userId)) return 'Сначала заполни анкету исполнителя';
    if (product === 'bump' && getExecutor(userId).is_hidden) return 'Анкета скрыта из каталога. Сначала верни её';
    if (product === 'request_bump') {
      const r = q('SELECT customer_id, status FROM requests WHERE id = ?').get(Number(requestId) || 0);
      if (!r || r.customer_id !== userId) return 'Запрос не найден';
      if (r.status !== 'open') return 'Поднять можно только открытый запрос';
    }
    return null;
  };

  // Состояние аукциона для окна ставки: своя ставка, лучшая чужая, сколько доплатить до первого места
  route('GET', '/api/promo', ({ user, query }) => {
    const product = query.product;
    const err = checkPromotion(user.id, product, query.request_id);
    if (err) throw bad(err);
    const t = now();
    let mine, top;
    if (product === 'bump') {
      const ex = getExecutor(user.id);
      mine = ex.bumped_until > t ? { stars: ex.bump_stars, until: ex.bumped_until } : null;
      top = q('SELECT MAX(bump_stars) AS m FROM executor_profiles WHERE bumped_until > ? AND user_id != ?').get(t, user.id).m || 0;
    } else {
      const r = q('SELECT * FROM requests WHERE id = ?').get(Number(query.request_id));
      mine = r.bumped_until > t ? { stars: r.bump_stars, until: r.bumped_until } : null;
      top = q("SELECT MAX(bump_stars) AS m FROM requests WHERE bumped_until > ? AND status = 'open' AND id != ?").get(t, r.id).m || 0;
    }
    const { bumpMinStars: min, bumpMaxStars: max, bumpHours: hours, bumpPresets } = config.prices;
    // Сколько доплатить, чтобы встать первым (строго выше лучшей чужой ставки)
    const toFirst = Math.min(max, Math.max(min, top + 1 - (mine?.stars || 0)));
    const presets = [...new Set(bumpPresets.filter((n) => n >= min && n <= max))].sort((a, b) => a - b);
    return { min, max, hours, presets, mine, top, to_first: toFirst };
  });

  route('POST', '/api/invoice', async ({ user, body }) => {
    const stars = parseStars(body.stars ?? config.prices.bumpMinStars);
    const err = checkPromotion(user.id, body.product, body.request_id, stars);
    if (err) throw bad(err);
    const p = PRODUCTS[body.product];
    const payload = JSON.stringify({ u: user.id, p: body.product, s: stars, ...(body.product === 'request_bump' ? { r: Number(body.request_id) } : {}), n: crypto.randomBytes(4).toString('hex') });
    const link = await bot.call('createInvoiceLink', {
      title: p.title(stars),
      description: p.description(),
      payload,
      currency: 'XTR',
      prices: [{ label: p.title(stars), amount: stars }],
    });
    if (!link) throw new HttpError(503, 'Оплата недоступна: бот не настроен');
    return { link };
  });

  // Применение успешного платежа (вызывается из обработчика апдейтов бота).
  // Возвращает { product, until, stars } или null, если платёж уже учтён.
  const applyPayment = (fromId, sp) => {
    let payload;
    try {
      payload = JSON.parse(sp.invoice_payload);
    } catch {
      return null;
    }
    if (q('SELECT 1 FROM payments WHERE charge_id = ?').get(sp.telegram_payment_charge_id)) return null; // уже учтён
    const t = now();
    const paid = sp.total_amount;
    const requestId = payload.p === 'request_bump' ? Number(payload.r) || null : null;
    q('INSERT INTO payments (user_id, product, request_id, stars, charge_id, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(fromId, payload.p, requestId, paid, sp.telegram_payment_charge_id, t);
    if (!PRODUCTS[payload.p]) return { product: payload.p, until: 0 };
    const until = t + config.prices.bumpHours * 3600;
    let stars = 0;
    if (payload.p === 'bump') {
      const ex = getExecutor(fromId);
      if (ex) {
        stars = (ex.bumped_until > t ? ex.bump_stars : 0) + paid;
        q('UPDATE executor_profiles SET bumped_until = ?, bump_stars = ? WHERE user_id = ?').run(until, stars, fromId);
      }
    } else if (payload.p === 'request_bump') {
      const r = q('SELECT bumped_until, bump_stars FROM requests WHERE id = ? AND customer_id = ?').get(requestId, fromId);
      if (r) {
        stars = (r.bumped_until > t ? r.bump_stars : 0) + paid;
        q('UPDATE requests SET bumped_until = ?, bump_stars = ? WHERE id = ?').run(until, stars, requestId);
      }
    }
    return { product: payload.p, until: stars ? until : 0, stars, request_id: requestId };
  };

  route('GET', '/api/payments', ({ user }) => ({
    items: q('SELECT product, request_id, stars, status, created_at FROM payments WHERE user_id = ? ORDER BY created_at DESC LIMIT 100').all(user.id),
  }));

  // ---------- партнёрская программа: экран и сверка начислений ----------
  route('GET', '/api/affiliate', ({ user }) => affiliateInfo(user));

  // Сохранить свою партнёрскую ссылку (из профиля бота), чтобы делиться ей в одно нажатие
  // и видеть, кто по ней пришёл. То же самое бот делает со ссылкой, присланной ему в чат.
  // Пустая ссылка удаляет сохранённую (пустая строка: подтверждённую от Telegram обратно не подставляем).
  route('PUT', '/api/affiliate', ({ user, body }) => {
    if (!affiliateTerms(config).enabled) throw bad('Партнёрская программа сейчас не работает');
    const raw = str(body.link, 500, 'Ссылка');
    if (raw) saveAffiliateLink(user.id, raw);
    else q("UPDATE users SET affiliate_link = '' WHERE id = ?").run(user.id);
    return affiliateInfo(getUser(user.id));
  });

  // Сверка наших платежей с транзакциями бота в Telegram. У оплаты от приглашённого
  // в source.affiliate написано, какой партнёр получил комиссию и сколько. Отсюда узнаём,
  // кто кого пригласил, и сообщаем партнёру о начислении.
  const metaGet = (key) => q('SELECT value FROM meta WHERE key = ?').get(key)?.value;
  const metaSet = (key, value) => q('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value));

  // Процент в текстах берём из настроек. Если Telegram по факту платит партнёрам другой,
  // показываем фактический и один раз предупреждаем админов, чтобы поправили .env.
  const checkAffiliateRate = (permille) => {
    const a = config.affiliate;
    if (!a || !(Number(a.percent) > 0) || !(permille > 0)) return;
    const pct = permille / 10;
    if (Math.abs(pct - Number(a.percent)) < 0.05) return;
    const was = a.percent;
    a.percent = pct;
    if (metaGet('affiliate_rate_warned') === String(permille)) return;
    metaSet('affiliate_rate_warned', permille);
    for (const admin of config.adminIds) {
      bot.safe('sendMessage', {
        chat_id: admin,
        text: `⚠️ Telegram начисляет партнёрам ${fmtNum(pct)}%, а в настройках бота было ${fmtNum(was)}%. Бот и приложение уже показывают ${fmtNum(pct)}%. Чтобы так осталось после перезапуска, поставь AFFILIATE_PERCENT=${pct} в .env.`,
      });
    }
  };

  const applyStarTransaction = (p, tx, t) => {
    const aff = tx.source?.affiliate;
    const affUser = aff?.affiliate_user || null;
    const affChat = aff?.affiliate_chat || null;
    const nano = aff ? toNano(aff.amount, aff.nanostar_amount) : null;
    q(`UPDATE payments SET tx_checked_at = ?, affiliate_user_id = ?, affiliate_chat_id = ?, affiliate_nanostars = ?, affiliate_permille = ? WHERE id = ?`)
      .run(t, affUser?.id ?? null, affChat?.id ?? null, nano, aff?.commission_per_mille ?? null, p.id);
    const ownerId = affUser?.id ?? affChat?.id;
    if (!ownerId) return;
    checkAffiliateRate(aff.commission_per_mille);
    // Плательщик пришёл по ссылке этого партнёра: запоминаем и подтверждаем код его ссылки
    q('UPDATE users SET referrer_id = ? WHERE id = ?').run(ownerId, p.user_id);
    const payer = getUser(p.user_id);
    if (isAffiliateParam(payer?.start_param)) setAffiliateCode(payer.start_param, ownerId, true);
    // Теперь мы знаем ссылку партнёра: сохраняем её за него, если он ещё не вставил свою
    const adopted = affUser && !affUser.is_bot ? adoptAffiliateLink(affUser.id) : null;
    // Сообщаем партнёру-человеку о свежем начислении (боту и каналу писать некуда)
    if (affUser && !affUser.is_bot && p.status === 'paid' && nano > 0 && p.created_at > t - 2 * DAY) {
      const what = p.product === 'request_bump' ? 'поднял запрос в топ' : 'поднял анкету в топ';
      const pct = aff.commission_per_mille ? ` ${fmtNum(aff.commission_per_mille / 10)}%` : '';
      notify(
        affUser.id,
        `💫 <b>+${fmtNum(fromNano(nano))} ⭐ по партнёрской программе</b>\n\nЧеловек, который пришёл по твоей ссылке, ${what}, и Telegram начислил тебе${pct} его ставки.\n\nЗвёзды уже на балансе: Настройки → Мои звёзды. Потратить их можно через 21 день.` +
          (adopted ? `\n\nТвоя партнёрская ссылка теперь сохранена в приложении: делись ей в одно нажатие и смотри, кто по ней пришёл.` : ''),
        [appButton('Мои приглашения', 'earn')],
      );
    }
  };

  let syncing = null;
  async function runStarSync() {
    const t = now();
    const pending = q("SELECT * FROM payments WHERE tx_checked_at IS NULL AND charge_id IS NOT NULL AND created_at > ? ORDER BY id").all(t - 30 * DAY);
    if (!pending.length) return 0;
    const want = new Map(pending.map((p) => [p.charge_id, p]));
    const oldest = Math.min(...pending.map((p) => p.created_at));
    // Порядок выдачи getStarTransactions документация не уточняет: определяем по датам.
    // Если старые идут первыми, запоминаем, докуда дочитали, чтобы не листать всё заново.
    const PAGE = 100;
    let order = metaGet('star_tx_order');
    let offset = order === 'asc' ? Math.max(0, Number(metaGet('star_tx_offset') || 0) - PAGE) : 0;
    let matched = 0;
    for (let page = 0; page < 50 && want.size; page++) {
      const res = await bot.call('getStarTransactions', { offset, limit: PAGE });
      const txs = Array.isArray(res?.transactions) ? res.transactions : [];
      if (!order && txs.length > 1 && txs[0].date !== txs.at(-1).date) {
        order = txs[0].date < txs.at(-1).date ? 'asc' : 'desc';
        metaSet('star_tx_order', order);
      }
      for (const tx of txs) {
        // Возврат имеет тот же id, что и платёж, но у него receiver вместо source
        const p = tx?.source?.type === 'user' ? want.get(tx.id) : null;
        if (!p) continue;
        want.delete(tx.id);
        applyStarTransaction(p, tx, t);
        matched++;
      }
      if (order === 'asc') metaSet('star_tx_offset', offset + txs.length);
      if (txs.length < PAGE) break;
      if (order === 'desc' && txs.at(-1).date < oldest - DAY) break;
      offset += txs.length;
    }
    // Что не нашлось за трое суток, больше не ищем
    for (const p of want.values()) if (p.created_at < t - 3 * DAY) q('UPDATE payments SET tx_checked_at = ? WHERE id = ?').run(t, p.id);
    return matched;
  }
  // Один запуск за раз. После ошибки API ждём дольше (2, 4, 8… до 60 минут), чтобы не шуметь в логах
  let syncFails = 0;
  let syncPauseUntil = 0;
  const syncStarTransactions = () => {
    if (syncing) return syncing;
    if (Date.now() < syncPauseUntil) return Promise.resolve(0);
    syncing = runStarSync()
      .then((n) => ((syncFails = 0), n))
      .catch((e) => {
        syncFails++;
        syncPauseUntil = Date.now() + Math.min(60, 2 ** syncFails) * 60_000;
        log.warn?.(`[stars] сверка транзакций: ${e.message}`);
        return 0;
      })
      .finally(() => (syncing = null));
    return syncing;
  };

  // ---------- HTTP ----------
  const readBody = (req) =>
    new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > 64 * 1024) {
          reject(new HttpError(413, 'Слишком большой запрос'));
          req.destroy();
        } else chunks.push(c);
      });
      req.on('end', () => {
        if (!chunks.length) return resolve({});
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch {
          reject(bad('Неверный JSON'));
        }
      });
      req.on('error', reject);
    });

  const send = (res, status, data, headers = {}) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
    res.end(JSON.stringify(data));
  };

  const serveStatic = (res, pathname) => {
    const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
    const file = path.resolve(PUBLIC_DIR, rel);
    if (!file.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      return res.end('Not found');
    }
    if (rel === 'index.html' || rel === 'admin/index.html') {
      // Ссылки на app.js и style.css с хешем содержимого: Telegram держит старые файлы в кэше,
      // и после деплоя люди видели старую версию. Новый хеш = новый адрес = свежий файл.
      const ver = (f) => crypto.createHash('sha1').update(fs.readFileSync(path.join(PUBLIC_DIR, f))).digest('hex').slice(0, 10);
      const html = fs.readFileSync(file, 'utf8').replace(/(src|href)="(\/?)((?:admin\/)?(?:app|admin)\.js|(?:admin\/)?(?:style|admin)\.css)"/g, (_, a, slash, f) => `${a}="${slash}${f}?v=${ver(f)}"`);
      // Админку нельзя встроить в чужую страницу и проиндексировать
      const adminHeaders = rel.startsWith('admin/') ? { 'x-frame-options': 'DENY', 'x-robots-tag': 'noindex, nofollow', 'referrer-policy': 'no-referrer' } : {};
      res.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-store', ...adminHeaders });
      return res.end(html);
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'public, max-age=300' });
    fs.createReadStream(file).pipe(res);
  };

  async function handleHttp(req, res, { onWebhook } = {}) {
    const url = new URL(req.url, 'http://x');
    try {
      if (url.pathname === '/health') return send(res, 200, { ok: true });
      if (url.pathname === '/tg/webhook' && req.method === 'POST') {
        if (req.headers['x-telegram-bot-api-secret-token'] !== webhookSecret()) return send(res, 401, { ok: false });
        const update = await readBody(req);
        send(res, 200, { ok: true });
        return onWebhook?.(update);
      }
      const ava = /^\/api\/avatar\/(\d{1,15})$/.exec(url.pathname);
      if (ava && (req.method === 'GET' || req.method === 'HEAD')) return serveAvatar(req, res, Number(ava[1]), url.searchParams);
      if (await admin.handle(req, res, url, readBody)) return;
      if (!url.pathname.startsWith('/api/')) {
        // Админка: корень поддомена admin.… или путь /admin
        const adminPage = url.pathname === '/admin' || url.pathname === '/admin/' || (url.pathname === '/' && admin.isAdminHost(req));
        return serveStatic(res, adminPage ? '/admin/index.html' : url.pathname);
      }
      const r = routes.find((x) => x.method === req.method && x.re.test(url.pathname));
      if (!r) throw new HttpError(404, 'Не найдено');
      const m = url.pathname.match(r.re);
      const params = Object.fromEntries(r.keys.map((k, i) => [k, Number(m[i + 1])]));
      const user = auth(req);
      const body = ['POST', 'PUT'].includes(req.method) ? await readBody(req) : {};
      const result = await r.handler({ user, params, body, query: Object.fromEntries(url.searchParams) });
      send(res, 200, result);
    } catch (e) {
      if (!(e instanceof HttpError)) log.error?.(e);
      send(res, e.status || 500, e instanceof HttpError ? { ...e.extra, error: e.message } : { error: 'Ошибка сервера' });
    }
  }

  const webhookSecret = () => crypto.createHash('sha256').update('wh:' + config.botToken).digest('hex').slice(0, 48);

  // ---------- срок запроса и напоминания бота ----------
  // Раз в несколько минут:
  // 1) запрос, у которого прошёл срок, уходит из ленты (status = 'expired'); через 30 дней без ответа закрывается сам;
  // 2) заказчику один раз «Срок вышел, как всё сложилось?» с кнопками прямо в чате: договорились, ещё нужен, не нужен;
  // 3) сделка закрыта 3 дня назад, а отзыва нет: одно напоминание тем, кто ещё не оценил;
  // 4) сутки без откликов: один совет на запрос, как получить отклики.
  // Напоминания (2–4) приходят не чаще раза в сутки на человека и только с 10:00 до 21:00 по Москве.
  // Что не отправили из-за лимита, уйдёт следующим проходом. Возвращает число отправленных напоминаний.
  const NUDGE_GAP = 20 * 3600;
  const canNudge = (userId) => (getUser(userId)?.nudged_at || 0) < now() - NUDGE_GAP;
  const nudged = (userId) => q('UPDATE users SET nudged_at = ? WHERE id = ?').run(now(), userId);
  const quietHours = (hour) => {
    const h = hour ?? mskHour();
    return h < 10 || h >= 21;
  };

  // Кто мог помочь по запросу: откликнулись или переписывались с заказчиком по нему. Для кнопок «С кем договорились?»
  const dealCandidates = (r) =>
    q(`SELECT u.*, (SELECT price FROM responses WHERE request_id = :r AND executor_id = u.id) AS price,
        (SELECT MIN(created_at) FROM (SELECT created_at FROM responses WHERE request_id = :r AND executor_id = u.id
           UNION ALL SELECT created_at FROM contacts WHERE request_id = :r AND (from_user = u.id OR to_user = u.id))) AS first_at
       FROM users u WHERE u.id != :c AND u.is_banned = 0 AND (
         EXISTS (SELECT 1 FROM responses WHERE request_id = :r AND executor_id = u.id)
         OR EXISTS (SELECT 1 FROM contacts WHERE request_id = :r AND ((from_user = u.id AND to_user = :c) OR (from_user = :c AND to_user = u.id))))
       ORDER BY first_at LIMIT 6`).all({ r: r.id, c: r.customer_id });

  // Сообщение «Срок вышел» и все его состояния: кнопки меняют это же сообщение на месте.
  // Серые кнопки работают в чате (callback dl:<запрос>:<действие>), синие открывают приложение
  const cb = (text, data) => ({ text, callback_data: data });
  const deadlineViews = {
    ask(r) {
      const can = dealCandidates(r).length > 0;
      return {
        text: `📅 <b>Срок по запросу вышел</b>\n\n«${escapeHtml(r.title)}», срок был ${escapeHtml(r.deadline)}. Запрос убран из ленты, чтобы исполнители не откликались зря.\n\nКак всё сложилось?`,
        rows: [can ? [cb('🤝 Договорились', `dl:${r.id}:deal`)] : null, [cb('📅 Ещё нужен', `dl:${r.id}:more`), cb('Уже не нужен', `dl:${r.id}:no`)]],
      };
    },
    deal(r) {
      const people = dealCandidates(r);
      return {
        text: '🤝 <b>С кем договорились?</b>\n\nОтметь человека: он получит уведомление, и вы сможете оценить друг друга.',
        rows: [
          ...people.map((u) => [cb(cut(`${displayName(u)}${u.price ? ` · ${money(u.price)} ₽` : ''}`, 60), `dl:${r.id}:w:${u.id}`)]),
          [cb('С кем-то не отсюда', `dl:${r.id}:other`)],
          [cb('← Назад', `dl:${r.id}:back`)],
        ],
      };
    },
    more(r) {
      return {
        text: '📅 <b>На когда перенести?</b>\n\nЗапрос вернётся в ленту, отклики и переписка сохранятся.',
        rows: [
          [cb('+3 дня', `dl:${r.id}:x:3`), cb('+неделя', `dl:${r.id}:x:7`), cb('+2 недели', `dl:${r.id}:x:14`)],
          [appButton('Выбрать дату', `request/${r.id}/edit`, false)],
          [cb('← Назад', `dl:${r.id}:back`)],
        ],
      };
    },
    extended: (r) => ({
      text: `✅ <b>Новый срок: ${escapeHtml(r.deadline)}</b>\n\nЗапрос «${escapeHtml(r.title)}» снова в ленте.`,
      rows: [[appButton('Открыть запрос', `request/${r.id}`, false)]],
    }),
    chosen: (r, u) => ({
      text: `✅ <b>Запрос закрыт</b>\n\nИсполнитель: ${mention(u)}. Пара слов о том, как прошло, поможет другим студентам выбрать.`,
      rows: [[appButton('Оценить исполнителя', `user/${u.id}/review/executor`)]],
    }),
    closed: () => ({
      text: '👌 <b>Запрос закрыт</b>\n\nЕсли понадобится снова, его можно открыть в профиле: «Ещё» → «История запросов».',
      rows: [],
    }),
  };
  const markup = (rows) => ({ inline_keyboard: rows.map((r) => (r || []).filter(Boolean)).filter((r) => r.length) });

  // Нажатие серой кнопки под сообщением «Срок вышел». Возвращает { toast } для всплывашки и { view } для нового
  // вида сообщения (или ничего, если сообщение менять не надо)
  async function onDeadlineButton(from, data) {
    const [, id, action, arg] = String(data).split(':');
    const r = q('SELECT * FROM requests WHERE id = ?').get(Number(id));
    const user = getUser(from.id);
    if (!r || !user || r.customer_id !== user.id) return { toast: 'Запрос не найден' };
    if (user.is_banned) return { toast: 'Аккаунт заблокирован' };
    if (r.moderated) return { toast: 'Запрос снят модератором', view: deadlineViews.closed(r) };
    // Сообщение устарело: запрос уже закрыли или перенесли в приложении
    if (r.status === 'closed') return { toast: 'Запрос уже закрыт', view: deadlineViews.closed(r) };
    if (action === 'back') return { view: deadlineViews.ask(r) };
    if (action === 'deal') return { view: deadlineViews.deal(r) };
    if (action === 'more') return { view: deadlineViews.more(r) };
    if (action === 'x') {
      const days = Number(arg);
      if (![3, 7, 14].includes(days)) return { toast: 'Не получилось' };
      const d = addDays(mskDate(), days);
      try {
        await requireOpenChat(user, 'Запрос');
      } catch (e) {
        return { toast: e.message };
      }
      setDeadline(r, d);
      return { toast: 'Срок перенесён', view: deadlineViews.extended({ ...r, deadline: fmtDate(d) }) };
    }
    if (action === 'w') {
      const chosen = getUser(Number(arg));
      if (!chosen || !dealCandidates(r).some((u) => u.id === chosen.id)) return { toast: 'Этот человек не связан с запросом' };
      closeRequest(r, user, chosen.id);
      return { toast: 'Запрос закрыт', view: deadlineViews.chosen(r, chosen) };
    }
    if (action === 'other' || action === 'no') {
      closeRequest(r, user, null);
      return { toast: 'Запрос закрыт', view: deadlineViews.closed(r) };
    }
    return {};
  }

  // hour: час по Москве (для тестов), по умолчанию текущий
  function tick({ hour } = {}) {
    const t = now();
    const today = mskDate(t);
    let asked = 0;
    // Срок прошёл: из ленты. Продвижение не сгорает: перенесёт срок, пока ставка действует, и запрос снова в топе
    q("UPDATE requests SET status = 'expired', expired_at = ? WHERE status = 'open' AND deadline_date IS NOT NULL AND deadline_date < ?").run(t, today);
    // Месяц без ответа: закрываем молча
    q("UPDATE requests SET status = 'closed', closed_at = ? WHERE status = 'expired' AND expired_at < ?").run(t, t - 30 * DAY);
    if (quietHours(hour)) return asked;

    // Срок вышел: один вопрос на запрос
    for (const r of q(`SELECT rq.* FROM requests rq JOIN users u ON u.id = rq.customer_id
        WHERE rq.status = 'expired' AND rq.deadline_asked = 0 AND u.is_banned = 0 ORDER BY rq.expired_at LIMIT 50`).all()) {
      if (!canNudge(r.customer_id)) continue;
      q('UPDATE requests SET deadline_asked = 1 WHERE id = ?').run(r.id);
      const v = deadlineViews.ask(r);
      notify(r.customer_id, v.text, ...v.rows);
      nudged(r.customer_id);
      asked++;
    }

    // Сделка закрыта 3 дня назад: одно напоминание об отзыве тем, кто ещё не оценил
    for (const r of q(`SELECT * FROM requests WHERE status = 'closed' AND chosen_executor_id IS NOT NULL AND review_asked = 0
        AND closed_at < ? LIMIT 50`).all(t - config.reviewAskAfterHours * 3600)) {
      const cust = getUser(r.customer_id);
      const exec = getUser(r.chosen_executor_id);
      if (!cust || !exec || cust.is_banned || exec.is_banned) {
        q('UPDATE requests SET review_asked = 1 WHERE id = ?').run(r.id);
        continue;
      }
      const due = [[cust, exec, 'executor'], [exec, cust, 'customer']].filter(([me, other, side]) =>
        !(side === 'executor' && !getExecutor(exec.id)) && !q('SELECT 1 FROM reviews WHERE author_id = ? AND target_id = ? AND role = ?').get(me.id, other.id, side));
      // Кому сегодня уже писали, тот получит завтра: сделку не отмечаем, пока не дойдёт до обоих
      if (due.some(([me]) => !canNudge(me.id))) continue;
      q('UPDATE requests SET review_asked = 1 WHERE id = ?').run(r.id);
      for (const [me, other, side] of due) {
        notify(
          me.id,
          side === 'executor'
            ? `⭐ <b>Пара слов об исполнителе?</b>\n\nВы договорились по запросу «${escapeHtml(r.title)}». Исполнитель: ${mention(other)}.\n\nЕсли работа готова, оцени исполнителя: это полминуты, а другим будет проще выбирать.`
            : `⭐ <b>Как прошло с заказчиком?</b>\n\nЗапрос «${escapeHtml(r.title)}», заказчик: ${mention(other)}.\n\nОтзывы о заказчиках видят только исполнители, а за отзывы о тебе растёт лига. Оставь отзыв, и ответный обычно приходит быстрее.`,
          [appButton(side === 'executor' ? 'Оценить исполнителя' : 'Оценить заказчика', `user/${other.id}/review/${side}`)],
        );
        nudged(me.id);
        asked++;
      }
    }

    // Сутки без откликов: совет. Если до срока меньше двух дней, не советуем вовсе
    for (const r of q(`SELECT rq.* FROM requests rq JOIN users u ON u.id = rq.customer_id
        WHERE rq.status = 'open' AND rq.hint_asked = 0 AND rq.created_at < ? AND u.is_banned = 0
          AND NOT EXISTS (SELECT 1 FROM responses WHERE request_id = rq.id) LIMIT 50`).all(t - DAY)) {
      if (!r.deadline_date || r.deadline_date <= addDays(today, 1)) {
        q('UPDATE requests SET hint_asked = 1 WHERE id = ?').run(r.id);
        continue;
      }
      if (!canNudge(r.customer_id)) continue;
      q('UPDATE requests SET hint_asked = 1 WHERE id = ?').run(r.id);
      const tips = [
        !r.budget && 'указать бюджет: с ценой откликаются охотнее',
        r.university && `показать запрос всем вузам, а не только ${escapeHtml(r.university)}`,
        r.bumped_until <= t && 'поднять запрос в топ ленты',
      ].filter(Boolean);
      const body = tips.length
        ? `Обычно помогает одно из этого:\n${tips.map((x) => `• ${x}`).join('\n')}`
        : 'Многие исполнители заходят вечером, отклики ещё могут прийти. Подробности в описании тоже помогают.';
      notify(
        r.customer_id,
        `💡 <b>Пока без откликов</b>\n\nНа запрос «${escapeHtml(r.title)}» за сутки никто не откликнулся. ${body}`,
        [appButton('Изменить запрос', `request/${r.id}/edit`)],
        r.bumped_until <= t ? [appButton('Поднять в топ', `request/${r.id}`, false)] : null,
      );
      nudged(r.customer_id);
      asked++;
    }
    return asked;
  }

  return { handleHttp, applyPayment, checkPromotion, tick, onDeadlineButton, refreshProfiles, warnClosedChats, profilesIdle, webhookSecret, upsertUser, getUser, notify, appButton, webAppButton, trackStart, syncStarTransactions, saveAffiliateLink, affiliateLinkOf, toSupport, supportAllowed, supportHead, supportFoot, metaGet, metaSet, admin };
}
