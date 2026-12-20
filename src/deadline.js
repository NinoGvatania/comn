// Срок запроса. Храним дату по Москве строкой YYYY-MM-DD (requests.deadline_date), а для показа
// в requests.deadline лежит та же дата словами: «20 декабря», в другом году «5 января 2027».
// Пока дата не прошла, запрос в ленте; на следующий день по Москве он уходит из ленты (статус expired).

export const MSK = 3 * 3600;
export const MAX_DEADLINE_DAYS = 92; // срок не дальше трёх месяцев
const MONTHS_GEN = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];

// Дата по Москве для момента unix (секунды)
export const mskDate = (unix = Math.floor(Date.now() / 1000)) => new Date((unix + MSK) * 1000).toISOString().slice(0, 10);
// Час по Москве (0–23)
export const mskHour = (unix = Math.floor(Date.now() / 1000)) => new Date((unix + MSK) * 1000).getUTCHours();
export const addDays = (iso, n) => {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
// Сколько дней от a до b (обе YYYY-MM-DD)
export const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);

export const isIsoDate = (s) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s || ''))) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

// «20 декабря», в другом году с годом. today: относительно какой даты решать про год
export const fmtDate = (iso, today = mskDate()) => {
  const [y, m, d] = iso.split('-').map(Number);
  return `${d} ${MONTHS_GEN[m - 1]}${String(y) !== today.slice(0, 4) ? ' ' + y : ''}`;
};

// Срок, записанный словами до этого обновления («сегодня, 20 декабря», «5 января 2027»), в дату.
// Без года берём ближайшую такую дату не раньше дня публикации. Не разобрали: null
export function parseDeadlineText(text, createdAt) {
  const m = /(\d{1,2})\s+([а-яё]+)(?:\s+(\d{4}))?/i.exec(String(text || ''));
  if (!m) return null;
  const month = MONTHS_GEN.indexOf(m[2].toLowerCase());
  const day = Number(m[1]);
  if (month < 0 || day < 1 || day > 31) return null;
  const created = mskDate(createdAt);
  let year = m[3] ? Number(m[3]) : Number(created.slice(0, 4));
  const iso = (y) => `${y}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  if (!isIsoDate(iso(year))) return null;
  if (!m[3] && iso(year) < addDays(created, -1)) year++;
  return isIsoDate(iso(year)) ? iso(year) : null;
}
