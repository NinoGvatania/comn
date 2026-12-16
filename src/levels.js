// Статусы (геймификация). Считаются на лету из контактов и отзывов, ничего не хранится.
// Защита от накрутки:
//  - контакт засчитывается один раз от каждого человека (уникальные from_user);
//  - отзыв один от каждого человека в каждой роли (UNIQUE author_id, target_id, role),
//    и оставить его можно только тому, с кем связывался через приложение;
//  - контакты и отзывы от заблокированных аккаунтов не считаются;
//  - для высоких статусов нужен ещё и средний рейтинг, так что накрученные плохие отзывы не помогут.

export const EXECUTOR_LEVELS = [
  { key: 'newbie', title: 'Новичок', emoji: '🌱', contacts: 0, reviews: 0, avg: 0 },
  { key: 'verified', title: 'Проверенный', emoji: '✅', contacts: 3, reviews: 1, avg: 4 },
  { key: 'reliable', title: 'Надёжный', emoji: '🔥', contacts: 10, reviews: 5, avg: 4.5 },
  { key: 'legend', title: 'Легенда вуза', emoji: '👑', contacts: 30, reviews: 15, avg: 4.7 },
];

export const CUSTOMER_LEVELS = [
  { key: 'newbie', title: 'Новый заказчик', emoji: '🌱', contacts: 0, reviews: 0, avg: 0 },
  { key: 'verified', title: 'Проверенный заказчик', emoji: '✅', contacts: 0, reviews: 1, avg: 4 },
  { key: 'reliable', title: 'Надёжный заказчик', emoji: '🤝', contacts: 0, reviews: 5, avg: 4.5 },
];

const meets = (lvl, s) => s.contacts >= lvl.contacts && s.reviews >= lvl.reviews && (lvl.avg === 0 || (s.avg ?? 0) >= lvl.avg);

// stats: { contacts, reviews, avg }
export function levelFor(levels, stats) {
  let i = 0;
  while (i + 1 < levels.length && meets(levels[i + 1], stats)) i++;
  const cur = levels[i];
  const nxt = levels[i + 1];
  return {
    key: cur.key,
    title: cur.title,
    emoji: cur.emoji,
    rank: i,
    next: nxt
      ? {
          title: nxt.title,
          emoji: nxt.emoji,
          need: {
            contacts: Math.max(0, nxt.contacts - stats.contacts),
            reviews: Math.max(0, nxt.reviews - stats.reviews),
            avg: nxt.avg && (stats.avg ?? 0) < nxt.avg ? nxt.avg : null,
          },
        }
      : null,
  };
}
