// Партнёрская программа Telegram (Affiliate Programs) для Comn Course.
//
// Звёзды партнёрам платит сам Telegram. Владелец бота один раз запускает программу
// в профиле бота («Изменить» → «Партнёрская программа»): процент и срок. Любой пользователь
// или канал вступает в неё в профиле бота и получает личную ссылку вида
// t.me/<бот>?start=_tgr_<код>. Кто впервые открыл бота по такой ссылке, тот «приглашённый»:
// с каждой его оплаты звёздами (у нас это ставки на продвижение) Telegram в течение срока
// программы переводит партнёру процент, вычитая его из выручки бота.
// Документация: https://core.telegram.org/api/bots/referrals, https://telegram.org/tour/affiliate-programs
//
// Наша часть: рассказать о программе (бот /earn, экран «Зарабатывай звёзды»), помочь делиться
// ссылкой, запомнить, кто кого пригласил, и сообщить партнёру о начислении. Кто получил
// комиссию, видно в транзакциях бота: getStarTransactions → source.affiliate.

// Префикс партнёрских ссылок в параметре start (конфиг клиента starref_start_param_prefixes)
export const AFF_PREFIX = '_tgr_';
export const isAffiliateParam = (p) => typeof p === 'string' && p.startsWith(AFF_PREFIX) && p.length > AFF_PREFIX.length;

const CODE_RE = /^[A-Za-z0-9_-]{1,64}$/;
const TG_HOSTS = /^(www\.)?(t\.me|telegram\.me|telegram\.dog)$/i;

// Разбор партнёрских ссылок из текста: из поля в приложении или из сообщения боту.
// Понимает t.me/<бот>?start=_tgr_<код>, t.me/<бот>?ref=<код>, tg://resolve?domain=<бот>&start=_tgr_<код>,
// ссылки без https:// и ссылки внутри текста. Возвращает все найденные: [{ bot, param, url }].
const LINK_RE = /(?:https?:\/\/)?(?:www\.)?(?:t\.me|telegram\.me|telegram\.dog)\/[^\s"'<>]+|tg:\/\/resolve\?[^\s"'<>]+/gi;

function parseOne(found) {
  // Точка или скобка после ссылки в предложении к ней не относится
  let s = found.replace(/[.,;:!?)\]]+$/, '');
  if (!/^[a-z]+:\/\//i.test(s)) s = 'https://' + s;
  let url;
  try {
    url = new URL(s);
  } catch {
    return null;
  }
  let bot;
  if (url.protocol === 'tg:') bot = url.searchParams.get('domain');
  else if (TG_HOSTS.test(url.hostname)) bot = url.pathname.split('/')[1];
  if (!bot || !/^[A-Za-z0-9_]{4,64}$/.test(bot)) return null;
  const start = url.searchParams.get('start') || url.searchParams.get('startapp') || '';
  const code = isAffiliateParam(start) ? start.slice(AFF_PREFIX.length) : url.searchParams.get('ref');
  if (!code || !CODE_RE.test(code)) return null;
  return { bot, param: AFF_PREFIX + code, url: `https://t.me/${bot}?start=${AFF_PREFIX}${code}` };
}

export function findAffiliateLinks(raw) {
  const text = String(raw ?? '');
  if (!text || text.length > 5000) return [];
  const out = [];
  for (const m of text.matchAll(LINK_RE)) {
    const link = parseOne(m[0]);
    if (link && !out.some((l) => l.param === link.param && l.bot.toLowerCase() === link.bot.toLowerCase())) out.push(link);
  }
  return out;
}

// Первая партнёрская ссылка в тексте или null
export const parseAffiliateLink = (raw) => findAffiliateLinks(String(raw ?? '').trim())[0] || null;

// Звёзды: целая часть и нано-доли (1e-9) из AffiliateInfo → одно целое число нанозвёзд
export const toNano = (amount, nano = 0) => Math.round((Number(amount) || 0) * 1e9 + (Number(nano) || 0));
// Нанозвёзды → звёзды до сотых
export const fromNano = (n) => Math.round((Number(n) || 0) / 1e7) / 100;

export const plural = (n, one, few, many) => {
  const m10 = n % 10, m100 = n % 100;
  return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20) ? few : many;
};
// 20 → «20», 12.5 → «12,5»
export const fmtNum = (n) => String(Math.round(n * 100) / 100).replace('.', ',');
// Срок программы для текста: «12 месяцев» / «бессрочно»
export const monthsText = (m) => (m > 0 ? `${m} ${plural(m, 'месяц', 'месяца', 'месяцев')}` : 'бессрочно');

// Условия программы из конфига. percent = 0 значит, что программа не запущена и раздел скрыт.
export function affiliateTerms(config) {
  const a = config.affiliate || {};
  const percent = Number(a.percent) > 0 ? Math.min(80, Number(a.percent)) : 0;
  const months = Number(a.months) > 0 ? Math.floor(Number(a.months)) : 0;
  const bot = config.botUsername || '';
  // Пример для текстов: средняя готовая ставка
  const presets = (config.prices?.bumpPresets || []).filter((n) => n >= (config.prices?.bumpMinStars || 0));
  const bid = presets.includes(250) ? 250 : presets[Math.floor(presets.length / 2)] || 250;
  return {
    enabled: percent > 0,
    percent,
    months,
    bot,
    join_url: bot ? `https://t.me/${bot}?profile` : null,
    example: { bid, reward: Math.round(bid * percent) / 100 },
  };
}

export const SHARE_TEXT = 'Comn Course: студенты помогают студентам. Найди того, кто уже сдал этот предмет в твоём вузе, или помогай сам и подрабатывай. Бесплатно, прямо в Telegram.';
