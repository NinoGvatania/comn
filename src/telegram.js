import crypto from 'node:crypto';

// Проверка initData из Telegram.WebApp по документации:
// https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
export function validateInitData(initData, botToken, maxAgeSec = 24 * 3600) {
  if (!initData || !botToken) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return null;
  params.delete('hash');
  const dataCheckString = [...params.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const calc = crypto.createHmac('sha256', secret).update(dataCheckString).digest('hex');
  const a = Buffer.from(calc, 'hex');
  const b = Buffer.from(hash, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  const authDate = Number(params.get('auth_date'));
  if (!authDate || Date.now() / 1000 - authDate > maxAgeSec) return null;
  try {
    const user = JSON.parse(params.get('user') || 'null');
    if (!user || !user.id) return null;
    // authDate: когда Telegram подписал данные, то есть когда открыли приложение. Имя и юзернейм в них на тот момент
    return { user, startParam: params.get('start_param') || '', authDate };
  } catch {
    return null;
  }
}

// Подпись initData (нужна только в тестах)
export function signInitData(fields, botToken) {
  const params = new URLSearchParams(fields);
  const dataCheckString = [...params.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  params.set('hash', crypto.createHmac('sha256', secret).update(dataCheckString).digest('hex'));
  return params.toString();
}

export function createBotApi({ token, base = 'https://api.telegram.org', log = console }) {
  const request = async (method, init) => {
    const res = await fetch(`${base}/bot${token}/${method}`, { method: 'POST', ...init });
    const data = await res.json().catch(() => ({ ok: false, description: `HTTP ${res.status}` }));
    if (!data.ok) {
      const err = new Error(`${method}: ${data.description}`);
      err.code = data.error_code;
      throw err;
    }
    return data.result;
  };
  const json = (method, body) => request(method, { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  // Главная кнопка в сообщениях цветная (поле style, Bot API 9.4). Уведомление важнее оформления:
  // если Telegram не примет сообщение с цветной кнопкой, шлём его с обычными и цвет больше не добавляем.
  let styles = true;
  const hasStyle = (body) => !!body?.reply_markup && JSON.stringify(body.reply_markup).includes('"style"');
  const plain = (body) => JSON.parse(JSON.stringify(body, (k, v) => (k === 'style' ? undefined : v)));

  async function call(method, body = {}) {
    if (!token) {
      log.warn?.(`[bot] BOT_TOKEN не задан, пропускаю ${method}`);
      return null;
    }
    const styled = hasStyle(body);
    if (!styled || !styles) return json(method, styled ? plain(body) : body);
    try {
      return await json(method, body);
    } catch (e) {
      if (e.code !== 400) throw e;
      const result = await json(method, plain(body)).catch(() => {
        throw e; // дело не в кнопке: отдаём первую ошибку
      });
      styles = false;
      log.warn?.(`[bot] цветные кнопки не приняты (${e.message}), дальше шлём обычные`);
      return result;
    }
  }
  // Ошибки уведомлений не должны ронять запросы пользователя
  async function safe(method, body) {
    try {
      return await call(method, body);
    } catch (e) {
      log.warn?.(`[bot] ${e.message}`);
      return null;
    }
  }
  // Метод с файлом (аватарка бота): поля и файлы уходят одной формой, на файл ссылаются как attach://имя
  async function upload(method, fields, files) {
    if (!token) return null;
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.set(k, typeof v === 'string' ? v : JSON.stringify(v));
    for (const [k, f] of Object.entries(files)) form.set(k, new Blob([f.data], { type: f.type }), f.name);
    return request(method, { body: form });
  }
  // Файл с серверов Telegram по file_path из getFile (фото профиля). null, если не скачался или слишком большой.
  // В сообщение об ошибке адрес не попадает: в нём токен бота.
  async function download(filePath, maxBytes = 2 * 1024 * 1024) {
    if (!token || !filePath) return null;
    try {
      const res = await fetch(`${base}/file/bot${token}/${filePath}`, { signal: AbortSignal.timeout(15000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      if (Number(res.headers.get('content-length')) > maxBytes) throw new Error('файл слишком большой');
      const data = Buffer.from(await res.arrayBuffer());
      return data.length && data.length <= maxBytes ? data : null;
    } catch (e) {
      log.warn?.(`[bot] download: ${e.message}`);
      return null;
    }
  }
  return { call, safe, upload, download };
}

export const escapeHtml = (s = '') =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export const displayName = (u) => [u.first_name, u.last_name].filter(Boolean).join(' ') || (u.username ? '@' + u.username : 'Пользователь');

// Ссылка на чат с человеком: по id, если ссылка на аккаунт открыта (или ещё не проверяли),
// иначе по юзернейму. Если профиль скрыт и юзернейма нет, ссылки нет (null).
export const chatUrl = (u) => {
  if (u.private_forwards !== 1) return `tg://user?id=${u.id}`;
  return u.username ? `https://t.me/${u.username}` : null;
};

export const mention = (u) => {
  const url = chatUrl(u);
  const name = escapeHtml(displayName(u));
  return url ? `<a href="${url}">${name}</a>` : `<b>${name}</b>`;
};
// То же имя для заголовка, который уже набран жирным: со ссылкой на чат, если она есть, но без своего <b>
export const linkName = (u) => {
  const url = chatUrl(u);
  const name = escapeHtml(displayName(u));
  return url ? `<a href="${url}">${name}</a>` : name;
};
