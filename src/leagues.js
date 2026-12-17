// Лиги исполнителей (геймификация, как в Duolingo).
//
// Очки копятся в течение сезона. Сезон = учебное полугодие, заканчивается сессией:
//   зимний: 1 августа – 31 января, летний: 1 февраля – 31 июля (время московское).
// Очки за сезон:
//   +3 за каждого нового человека, нажавшего «Написать» тебе как исполнителю (один человек = один раз за сезон;
//      обращения к тебе как к заказчику, например по твоему запросу, не считаются);
//   +5 за отзыв на 5★ о тебе как об исполнителе (один человек = один отзыв, только после контакта);
//   −5 за отзыв на 1–2★.
// Контакты и отзывы от заблокированных аккаунтов не считаются.
// Лига = максимум из «лиги по очкам» и «прошлый сезон минус одна лига».
// Ректор: топ-10 вуза за сезон среди тех, кто набрал очки Профессора.

export const POINTS = { contact: 3, review5: 5, reviewLow: -5 };

export const LEAGUES = [
  { key: 'applicant', title: 'Абитуриент', emoji: '✏️', points: 0 },
  { key: 'student', title: 'Студент', emoji: '📚', points: 15 },
  { key: 'headman', title: 'Староста', emoji: '🏅', points: 40 },
  { key: 'postgrad', title: 'Аспирант', emoji: '⚛️', points: 80 },
  { key: 'professor', title: 'Профессор', emoji: '🎓', points: 150 },
  { key: 'rector', title: 'Ректор', emoji: '👑', points: 150 }, // + топ-10 вуза
];
export const LEGEND = LEAGUES.length - 1;
export const DIAMOND = LEGEND - 1;
export const LEGEND_TOP = 10;

const MSK = 3 * 3600;
const utcTs = (y, m) => Date.UTC(y, m, 1) / 1000 - MSK; // начало месяца по Москве

// Сезон, в который попадает момент ts (секунды)
export function seasonAt(ts) {
  const d = new Date((ts + MSK) * 1000);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth(); // 0..11
  if (m >= 7) return makeSeason(y, 'winter'); // авг–дек
  if (m === 0) return makeSeason(y - 1, 'winter'); // январь
  return makeSeason(y, 'summer'); // фев–июл
}

function makeSeason(y, kind) {
  if (kind === 'winter') {
    return { id: `${y}-winter`, title: `Зимняя сессия ${y}/${String(y + 1).slice(2)}`, start: utcTs(y, 7), end: utcTs(y + 1, 1) };
  }
  return { id: `${y}-summer`, title: `Летняя сессия ${y}`, start: utcTs(y, 1), end: utcTs(y, 7) };
}

export const prevSeason = (s) => seasonAt(s.start - 1);

// Лига по очкам без учёта Ректора
export function rankByPoints(points) {
  let r = 0;
  for (let i = 1; i < LEGEND; i++) if (points >= LEAGUES[i].points) r = i;
  return r;
}

export function leagueInfo(rank, points, season, extra = {}) {
  const l = LEAGUES[rank];
  let next = null;
  if (rank < DIAMOND) {
    const n = LEAGUES[rank + 1];
    next = { key: n.key, title: n.title, emoji: n.emoji, need_points: Math.max(0, n.points - points) };
  } else if (rank === DIAMOND) {
    const n = LEAGUES[LEGEND];
    next = { key: n.key, title: n.title, emoji: n.emoji, need_points: Math.max(0, n.points - points), need_top: LEGEND_TOP };
  }
  return { key: l.key, title: l.title, emoji: l.emoji, rank, points, season: { id: season.id, title: season.title, ends_at: season.end }, next, ...extra };
}
