// Comn Course Mini App: без сборки, без фреймворков
const tg = window.Telegram?.WebApp;
const $app = document.getElementById('app');
const $tabbar = document.getElementById('tabbar');
const $sheetRoot = document.getElementById('sheet-root');
const $toast = document.getElementById('toast');

// ---------- утилиты ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const plural = (n, one, few, many) => {
  const m10 = n % 10, m100 = n % 100;
  return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20) ? few : many;
};
const fmtDate = (ts) => new Date(ts * 1000).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
// 20 → «20», 12.5 → «12,5», 1500 → «1 500»
const fmtNum = (n) => (Math.round((Number(n) || 0) * 100) / 100).toLocaleString('ru-RU', { maximumFractionDigits: 2 });
// Примерная ширина строки в шрифте заголовков, в em. По ней длинные числа и имена ужимаются, а не вылезают за край
const displayEm = (s) =>
  [...String(s)].reduce((w, ch) => w + (/\d/.test(ch) ? 0.84 : /[\s\u00a0\u202f]/.test(ch) ? 0.2 : /[,.:;!'|]/.test(ch) ? 0.3 : ch === '\ufe0f' ? 0 : /[ЖЩШЮМЫФжщшюмыфMWmw]/.test(ch) ? 1.06 : /\p{Extended_Pictographic}/u.test(ch) ? 1.3 : 0.76), 0);
// Счётчик в плитке: до тысячи как есть, дальше коротко, как в Telegram: 1,2K, 12K. Цифры всегда одного размера
const fmtCount = (v) => {
  const n = Math.max(0, Math.floor(Number(v) || 0));
  if (n < 1000) return fmtNum(n);
  if (n < 10_000) return `${fmtNum(Math.floor(n / 100) / 10)}K`;
  if (n < 1_000_000) return `${fmtNum(Math.floor(n / 1000))}K`;
  return `${fmtNum(Math.floor(n / 100_000) / 10)}M`;
};
// Ряд плиток с точными числами: поровну в одну строку, а если число не влезает в свою долю, плитки встают
// друг под другом во всю ширину. Шрифт цифр не меняется. --tile: самая широкая плитка (число 24px + поля)
const tileVar = (nums) => `--tile:${Math.ceil(Math.max(...nums.map(displayEm)) * 24 + 32)}px`;
// Имя в шапке профиля: самое длинное слово должно влезть в строку целиком, без переноса посреди слова
const nameW = (name) => Math.max(1, ...String(name).split(/\s+/).flatMap((w) => w.split(/(?<=-)/)).map(displayEm)).toFixed(2);
const fmtDateTime = (ts) => new Date(ts * 1000).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
const ago = (ts) => {
  const s = Date.now() / 1000 - ts;
  if (s < 60) return 'только что';
  if (s < 3600) return `${Math.floor(s / 60)} мин назад`;
  if (s < 86400) return `${Math.floor(s / 3600)} ч назад`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)} ${plural(Math.floor(s / 86400), 'день', 'дня', 'дней')} назад`;
  return fmtDate(ts);
};
const COLORS = ['#5d5cf2', '#ff5220', '#ff9a1a', '#6fa8cc', '#e8857c', '#3b3b4f', '#8a6cf0', '#e0663a'];
// Под фото всегда буква в цветном круге: пока фото грузится или если не загрузилось, аватарка не пустая.
// Своё фото (/api/avatar/…) есть в двух размерах: большой нужен только в шапке профиля.
const avatar = (u, cls = '') => {
  const letter = (u?.name || '?').trim()[0]?.toUpperCase() || '?';
  const big = cls === 'lg';
  const url = u?.photo_url || '';
  const src = big && url.startsWith('/api/avatar/') ? `${url}&big=1` : url;
  const img = src ? `<img src="${esc(src)}" alt=""${big ? '' : ' loading="lazy"'} decoding="async" />` : '';
  return `<span class="avatar ${cls}" style="--ava:${COLORS[Math.abs(u?.id || 0) % COLORS.length]}">${esc(letter)}${img}</span>`;
};
// Фото загрузилось: прячем букву и круг под ним, иначе по краю виден цветной ободок. Не загрузилось: убираем, остаётся буква
document.addEventListener('load', (e) => {
  if (e.target.tagName === 'IMG' && e.target.parentNode?.classList?.contains('avatar')) e.target.parentNode.classList.add('has-photo');
}, true);
document.addEventListener('error', (e) => {
  if (e.target.tagName === 'IMG' && e.target.parentNode?.classList?.contains('avatar')) e.target.remove();
}, true);
const stars = (n) => `<span class="stars">${'★'.repeat(Math.round(n))}${'☆'.repeat(5 - Math.round(n))}</span>`;
// Рейтинг всегда с одним знаком: 5,0 и 4,9 читаются как оценка и стоят ровно в списке
const fmtRating = (v) => Number(v).toFixed(1).replace('.', ',');
// Линейные иконки интерфейса (сетка 24×24, обводка)
// Самолётик (ICON.send) только на кнопках, которые открывают чат в Telegram: «Написать», «Написать заказчику».
// На остальных кнопках, в том числе «Откликнуться» и «Попросить написать мне», его нет, чтобы не обманывать
const ICON = {
  flame: '<svg viewBox="0 0 24 24"><path d="M12.5 2.5c.4 3.4 5.5 5.6 5.5 11a6 6 0 0 1-12 0c0-2.6 1.2-4.4 2.6-5.6.1 1.8.9 3 2 3.6-.2-3.7.4-6.4 1.9-9Z"/></svg>',
  send: '<svg viewBox="0 0 24 24"><path d="M21 3 3.5 10.2l6.8 2.9L13.2 20 21 3Z"/><path d="m10.3 13.1 4.2-4.2"/></svg>',
  uni: '<svg viewBox="0 0 24 24"><path d="M3 9.5 12 5l9 4.5-9 4.5z"/><path d="M6.5 11.3v4.4c3.2 2.4 7.8 2.4 11 0v-4.4"/></svg>',
  clock: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  pencil: '<svg viewBox="0 0 24 24"><path d="M4 20l1.2-4.6L15.6 5a2 2 0 0 1 2.8 0l.6.6a2 2 0 0 1 0 2.8L8.6 18.8z"/><path d="m13.8 6.8 3.4 3.4"/></svg>',
  lock: '<svg viewBox="0 0 24 24"><rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"/></svg>',
  calendar: '<svg viewBox="0 0 24 24"><rect x="3.5" y="5" width="17" height="15" rx="3.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg>',
  reset: '<svg viewBox="0 0 24 24"><path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3"/><path d="M4.5 4.5v4h4"/></svg>',
  inbox: '<svg viewBox="0 0 24 24"><path d="M4 13.5 6.6 6A2 2 0 0 1 8.5 4.6h7a2 2 0 0 1 1.9 1.4L20 13.5V18a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-4.5Zm0 0h4.5l1.5 2.5h4l1.5-2.5H20"/></svg>',
  chat: '<svg viewBox="0 0 24 24"><path d="M20 12a7.5 7.5 0 0 1-11 6.6L4 20l1.4-4.6A7.5 7.5 0 1 1 20 12Z"/><path d="M8.5 12h.01M12 12h.01M15.5 12h.01"/></svg>',
  hourglass: '<svg viewBox="0 0 24 24"><path d="M7 3.5h10M7 20.5h10M8 3.5c0 4.5 8 4.5 8 8.5s-8 4-8 8.5M16 3.5c0 4.5-8 4.5-8 8.5s8 4 8 8.5"/></svg>',
  search: '<svg viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5"/></svg>',
  heart: '<svg viewBox="0 0 24 24"><path d="M12 20.5s-7.5-4.6-7.5-10.4A4.3 4.3 0 0 1 12 7.4a4.3 4.3 0 0 1 7.5 2.7c0 5.8-7.5 10.4-7.5 10.4Z"/></svg>',
  star: '<svg viewBox="0 0 24 24"><path d="M12 3.5 14.4 9l5.6.5-4.3 3.7 1.3 5.6L12 15.9l-5 2.9 1.3-5.6L4 9.5 9.6 9z"/></svg>',
  alert: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5v5M12 16h.01"/></svg>',
  hand: '<svg viewBox="0 0 24 24"><path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V11m0-1V4a1.5 1.5 0 0 1 3 0v7m0-5.5a1.5 1.5 0 0 1 3 0V13m0-4a1.5 1.5 0 0 1 3 0v5.5a7 7 0 0 1-7 7h-.5a7 7 0 0 1-5.6-2.8L4 15.5a1.6 1.6 0 0 1 2.4-2.1L8 15"/></svg>',
  arrow: '<svg viewBox="0 0 24 24"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
  check: '<svg viewBox="0 0 24 24"><path d="m5.5 12.5 4.2 4.2 8.8-9.2"/></svg>',
  cap: '<svg viewBox="0 0 24 24"><path d="M2.5 9.5 12 5l9.5 4.5L12 14z"/><path d="M6.5 11.6v4.2c3.3 2.3 7.7 2.3 11 0v-4.2"/><path d="M21.5 9.5v5"/></svg>',
  book: '<svg viewBox="0 0 24 24"><path d="M4 5.5c3-1 5.5-.6 8 1.2 2.5-1.8 5-2.2 8-1.2V19c-3-1-5.5-.6-8 1.2-2.5-1.8-5-2.2-8-1.2z"/><path d="M12 6.7v13.5"/></svg>',
  // лист запроса, как на вкладке «Запросы», и карточка-анкета
  doc: '<svg viewBox="0 0 24 24"><path d="M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Zm3 5h8M8 12h8M8 15h5"/></svg>',
  card: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="3"/><circle cx="9" cy="11" r="2.3"/><path d="M5.7 16.2c.7-1.5 1.9-2.3 3.3-2.3s2.6.8 3.3 2.3M14.5 10h4M14.5 13.5h3"/></svg>',
};

// ---------- лиги исполнителей ----------
// Порядок, названия и пороги берём с сервера (/api/me → leagues), тут только запасной вариант
const LEAGUE_KEYS = ['applicant', 'student', 'headman', 'postgrad', 'professor', 'rector'];
const LEAGUE_FALLBACK = [['applicant', 'Студент', 0], ['student', 'Бакалавр', 15], ['headman', 'Магистр', 40], ['postgrad', 'Доктор', 80], ['professor', 'Профессор', 150], ['rector', 'Ректор', 150]].map(([key, title, points]) => ({ key, title, points }));
const leagueList = () => state.me?.leagues?.list || LEAGUE_FALLBACK;
const leagueTop = () => state.me?.leagues?.top || 10;
// Родительный падеж: «До Профессора»
const LEAGUE_GEN = { applicant: 'Студента', student: 'Бакалавра', headman: 'Магистра', postgrad: 'Доктора', professor: 'Профессора', rector: 'Ректора' };
// Линейные значки лиг: те же предметы, что нарисованы на аватарке
const LEAGUE_ICONS = {
  applicant: '<path d="M4 20l1.2-4.6L15.6 5a2 2 0 0 1 2.8 0l.6.6a2 2 0 0 1 0 2.8L8.6 18.8z"/><path d="m13.8 6.8 3.4 3.4"/>',
  student: '<path d="M4 5.5c3-1 5.5-.6 8 1.2 2.5-1.8 5-2.2 8-1.2V19c-3-1-5.5-.6-8 1.2-2.5-1.8-5-2.2-8-1.2z"/><path d="M12 6.7v13.5"/>',
  headman: '<path d="M12 3.5 14.4 9l5.6.5-4.3 3.7 1.3 5.6L12 15.9l-5 2.9 1.3-5.6L4 9.5 9.6 9z"/>',
  postgrad: '<circle cx="12" cy="12" r="2.2"/><ellipse cx="12" cy="12" rx="9" ry="3.6"/><ellipse cx="12" cy="12" rx="9" ry="3.6" transform="rotate(60 12 12)"/><ellipse cx="12" cy="12" rx="9" ry="3.6" transform="rotate(120 12 12)"/>',
  professor: '<path d="M2.5 9.5 12 5l9.5 4.5L12 14z"/><path d="M6.5 11.6v4.2c3.3 2.3 7.7 2.3 11 0v-4.2"/><path d="M21.5 9.5v5"/>',
  rector: '<path d="M4.5 18.5 3 8l5.2 4.2L12 5.5l3.8 6.7L21 8l-1.5 10.5z"/><path d="M4.5 18.5h15"/>',
};
const leagueIcon = (key) => `<svg class="lvl-ico" viewBox="0 0 24 24" aria-hidden="true">${LEAGUE_ICONS[key] || ''}</svg>`;
const leagueDot = (key) => `<span class="lg-dot">${leagueIcon(key)}</span>`;
// Лига в строке под именем (каталог, отклики): значок и название, без плашки
const leagueTag = (l) => (l ? `<span class="lg-tag lg-${l.key}">${leagueDot(l.key)}${esc(l.title)}</span>` : '');
// Плашка лиги в шапке профиля: нажатие открывает «Как работают лиги»

// Наклейки: плоские заливки и чернильный контур, без градиентов.
// Один и тот же предмет рисуется в эмблеме лиги (64×64) и на аватарке (184×184).
const INK = 'stroke="#141413" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"';
const STAR5 = 'M32 8 36.5 18.9 48.2 19.8 39.2 27.4 42 38.8 32 32.6 22 38.8 24.8 27.4 15.8 19.8 27.5 18.9Z';
const ART = {
  pencil: `<g transform="rotate(-45 32 32)"><path d="M12 27H8.5A3.5 3.5 0 0 0 5 30.5v3A3.5 3.5 0 0 0 8.5 37H12Z" fill="#f7b9b2" ${INK}/><rect x="12" y="27" width="5.5" height="10" fill="#d8d2c4" ${INK}/><rect x="17.5" y="27" width="28.5" height="10" fill="#ffd84d" ${INK}/><path d="M18.6 33.6H45" stroke="#e0a400" stroke-width="2.4"/><path d="M46 27 58 32 46 37Z" fill="#f3d2b0" ${INK}/><path d="M54 30.3 58 32 54 33.7Z" fill="#141413" ${INK}/></g>`,
  books: `<rect x="11" y="40" width="42" height="11" rx="2.5" fill="#5d5cf2" ${INK}/><rect x="15.5" y="42.7" width="35" height="5.6" fill="#fff" stroke="#141413" stroke-width="1.4"/><rect x="8" y="29" width="40" height="11" rx="2.5" fill="#ff9a1a" ${INK}/><rect x="12.5" y="31.7" width="33" height="5.6" fill="#fff" stroke="#141413" stroke-width="1.4"/><g transform="rotate(-7 33 24)"><rect x="14" y="18" width="38" height="11" rx="2.5" fill="#d4f05a" ${INK}/><rect x="18.5" y="20.7" width="31" height="5.6" fill="#fff" stroke="#141413" stroke-width="1.4"/></g>`,
  medal: `<path d="M25 33 19 56l6.5-3.5 4 5.5L33 38Z" fill="#ff5220" ${INK}/><path d="m39 33 6 23-6.5-3.5-4 5.5L31 38Z" fill="#5d5cf2" ${INK}/><path d="${STAR5}" fill="#ffd84d" ${INK}/><path d="M26.5 21.5 28.5 18.8" stroke="#fff" stroke-width="2.4" stroke-linecap="round" opacity=".8"/>`,
  atom: `<g fill="none" stroke="#141413" stroke-width="6.4"><ellipse cx="32" cy="32" rx="25" ry="9.5"/><ellipse cx="32" cy="32" rx="25" ry="9.5" transform="rotate(60 32 32)"/><ellipse cx="32" cy="32" rx="25" ry="9.5" transform="rotate(120 32 32)"/></g><g fill="none" stroke="#5d5cf2" stroke-width="2.6"><ellipse cx="32" cy="32" rx="25" ry="9.5"/><ellipse cx="32" cy="32" rx="25" ry="9.5" transform="rotate(60 32 32)"/><ellipse cx="32" cy="32" rx="25" ry="9.5" transform="rotate(120 32 32)"/></g><circle cx="32" cy="32" r="6.5" fill="#d4f05a" ${INK}/><circle cx="53.6" cy="27.3" r="3.6" fill="#ff9a1a" ${INK}/><circle cx="19.5" cy="10.4" r="3" fill="#ff5220" ${INK}/>`,
  cap: `<g transform="rotate(-8 32 32)"><path d="M17 31v9.5q15 8.5 30 0V31" fill="#2e2d40" ${INK}/><path d="M5 26 32 14.5 59 26 32 37.5Z" fill="#3e3d57" ${INK}/><path d="M13.5 25.6 32 17.7l13.5 5.8" fill="none" stroke="#8f8eff" stroke-width="2" stroke-linecap="round"/><path d="M32 26 50 30.5V43" fill="none" stroke="#141413" stroke-width="4.6" stroke-linecap="round" stroke-linejoin="round"/><path d="M32 26 50 30.5V43" fill="none" stroke="#ff9a1a" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/><path d="M46.5 42h7l-1.2 9.5h-4.6Z" fill="#ff9a1a" ${INK}/><circle cx="32" cy="26" r="3" fill="#ff9a1a" ${INK}/></g>`,
  crown: `<path d="M14 45 10 21l12.5 10.5L32 14l9.5 17.5L54 21l-4 24Z" fill="#ffd84d" ${INK}/><path d="M18.5 40.5 16.8 28.5" stroke="#fff" stroke-width="2.4" stroke-linecap="round" opacity=".8"/><path d="M13.5 44h37v7q-18.5 4-37 0Z" fill="#ff5220" ${INK}/><circle cx="10" cy="20" r="3.4" fill="#5d5cf2" ${INK}/><circle cx="32" cy="12.5" r="3.8" fill="#ff5220" ${INK}/><circle cx="54" cy="20" r="3.4" fill="#5d5cf2" ${INK}/><circle cx="22" cy="48" r="2.2" fill="#d4f05a" stroke="#141413" stroke-width="1.4"/><circle cx="32" cy="48.9" r="2.4" fill="#a9cde4" stroke="#141413" stroke-width="1.4"/><circle cx="42" cy="48" r="2.2" fill="#d4f05a" stroke="#141413" stroke-width="1.4"/>`,
};
const LEAGUE_ART = { applicant: 'pencil', student: 'books', headman: 'medal', postgrad: 'atom', professor: 'cap', rector: 'crown' };
const emblem = (key) => `<svg class="emblem" viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="31" fill="var(--lg-tint)"/>${ART[LEAGUE_ART[key]] || ''}</svg>`;

// Оформление аватарки по лиге. Система координат 184×184, аватарка: круг (92, 92), r = 52.
// Чтобы предмет не висел в воздухе: он заходит на круг или уходит за него (слой back),
// а на аватарку падает плоская тень от предмета (обрезана по кругу).
const SHADE = 'fill="#141413" fill-opacity=".24"';
const clipAva = (id, body) => `<defs><clipPath id="${id}"><circle cx="92" cy="92" r="52"/></clipPath></defs><g clip-path="url(#${id})">${body}</g>`;
const sparkle = (x, y, s) => `<path d="M${x} ${y - s}Q${x} ${y} ${x + s} ${y}Q${x} ${y} ${x} ${y + s}Q${x} ${y} ${x - s} ${y}Q${x} ${y} ${x} ${y - s}Z" fill="#ffd84d" stroke="#141413" stroke-width="1.8" stroke-linejoin="round"/>`;
const PENCIL_LONG = `<path d="M16 -9H6.5A6.5 6.5 0 0 0 0 -2.5v5A6.5 6.5 0 0 0 6.5 9H16Z" fill="#f7b9b2" ${INK}/><rect x="16" y="-9" width="11" height="18" fill="#d8d2c4" ${INK}/><path d="M20 -9v18M23.5 -9v18" stroke="#141413" stroke-width="1.6"/><rect x="27" y="-9" width="149" height="18" fill="#ffd84d" ${INK}/><path d="M28.2 3.2H175" stroke="#e0a400" stroke-width="3.6"/><path d="M176 -9 200 0 176 9Z" fill="#f3d2b0" ${INK}/><path d="M192 -3 200 0 192 3Z" fill="#141413" ${INK}/>`;
const ORBIT = (w, color, extra = '') => `<ellipse cx="92" cy="92" rx="82" ry="25" fill="none" stroke="${color}" stroke-width="${w}"${extra}/>`;
// Тень предмета на аватарке: та же фигура, сдвинутая вниз-вправо и обрезанная по кругу
const shadowOf = (transform, shape) => `<g transform="${transform}" ${SHADE}>${shape}</g>`;
const BOOKS_SHAPE = '<path d="M11 40h42v11H11zM8 29h40v11H8z"/><path d="M14 18h38v11H14z" transform="rotate(-7 33 24)"/>';
const CAP_SHAPE = '<path d="M17 31v9.5q15 8.5 30 0V31Z"/>';
const BAND_SHAPE = '<path d="M13.5 44h37v7q-18.5 4-37 0Z"/>';
const AVA_DECOR = {
  // карандаш заткнут за аватарку: видны ластик снизу слева и грифель сверху справа
  applicant: () => ({
    back: `<g transform="translate(92 96) rotate(-34) translate(-100 0)">${PENCIL_LONG}</g>`,
  }),
  // стопка книг стоит у аватарки и заходит на неё, на аватарку падает тень, под книгами тень на «полу»
  student: (id) => ({
    front: `<ellipse cx="52" cy="152.5" rx="35" ry="3.6" fill="#141413" fill-opacity=".13"/>${clipAva(id, shadowOf('translate(63 154) scale(1.38) translate(-30 -51)', BOOKS_SHAPE))}<g transform="translate(57 151) scale(1.38) translate(-30 -51)">${ART.books}</g>`,
  }),
  // значок старосты приколот к краю аватарки
  headman: (id) => ({
    front: `${clipAva(id, shadowOf('translate(126 128) scale(1.3) translate(-32 -25)', `<path d="${STAR5}"/>`))}<g transform="translate(122 123) scale(1.3) translate(-32 -25)">${ART.medal}</g>`,
  }),
  // орбита: задняя половина за аватаркой, передняя перед ней, электроны на разных слоях
  postgrad: (id) => ({
    back: `<g transform="rotate(-22 92 92)">${ORBIT(9, '#141413')}${ORBIT(4.6, '#5d5cf2')}<circle cx="169" cy="83.5" r="6" fill="#ff9a1a" ${INK}/></g>`,
    front: `<defs><clipPath id="${id}-h"><rect x="0" y="92" width="184" height="92"/></clipPath></defs>${clipAva(id, `<g transform="translate(2 6) rotate(-22 92 92)"><g clip-path="url(#${id}-h)">${ORBIT(8, '#141413', ' stroke-opacity=".24"')}</g></g>`)}<g transform="rotate(-22 92 92)"><g clip-path="url(#${id}-h)">${ORBIT(9, '#141413')}${ORBIT(4.6, '#5d5cf2')}</g><circle cx="21" cy="104.5" r="8" fill="#d4f05a" ${INK}/></g>`,
  }),
  // шапочка надета на голову: околыш заходит на верх аватарки, под ним тень
  professor: (id) => ({
    front: `${clipAva(id, shadowOf('translate(92 64) rotate(-9) scale(2.15) translate(-32 -45)', CAP_SHAPE))}<g transform="translate(90 59) rotate(-9) scale(2.15) translate(-32 -45)">${ART.cap.replace('<g transform="rotate(-8 32 32)">', '<g>')}</g>`,
  }),
  // корона съехала набок: основание сидит на макушке, видна задняя стенка, на аватарку падает тень
  rector: (id) => ({
    front: `${clipAva(id, shadowOf('translate(117 61) rotate(30) scale(1.42) translate(-32 -48)', BAND_SHAPE))}<g transform="translate(114 56) rotate(30) scale(1.42) translate(-32 -48)"><g class="crown"><path d="M11.8 31Q32 22.5 52.2 31l-.9 6.5Q32 30 12.7 37.5Z" fill="#e8a100" ${INK}/>${ART.crown}</g></g><g class="spark">${sparkle(162, 96, 6)}${sparkle(44, 38, 5)}</g>`,
  }),
};
let decorSeq = 0;
const leagueAvatar = (u, l, size = 'lg') => {
  const make = l && AVA_DECOR[l.key];
  if (!make) return avatar(u, size === 'lg' ? 'lg' : '');
  const d = make(`ava${++decorSeq}`);
  const svg = (part, cls) => (part ? `<svg class="decor ${cls}" viewBox="0 0 184 184" aria-hidden="true">${part}</svg>` : '');
  return `<div class="league-ava ${size} lvl-${l.key}">${svg(d.back, 'back')}${avatar(u, size === 'lg' ? 'lg' : '')}${svg(d.front, 'front')}</div>`;
};
// В списках оформление аватарки только у Профессора и Ректора: остальным хватает значка лиги
const listAvatar = (u, l) => (l && (l.key === 'rector' || l.key === 'professor') ? leagueAvatar(u, l, 'sm') : avatar(u));

const pointsWord = (n) => plural(Math.abs(n), 'очко', 'очка', 'очков');
// Блок «Лига исполнителя» в профиле
// compact: версия для анкеты, которую видят другие: без цели «до следующей лиги» и сезона
const leagueCard = (l, { compact = false, mine = !compact } = {}) => {
  if (!l) return '';
  const list = leagueList();
  const idx = Math.max(0, list.findIndex((x) => x.key === l.key));
  const nextL = list[idx + 1];
  const cur = list[idx];
  // путь по лигам: пройденные ступени цветные, будущие пунктиром
  const nodes = list
    .map((x, i) => {
      const st = i < idx ? 'done' : i === idx ? 'cur' : '';
      const label = x.key === 'rector' ? `топ-${leagueTop()}` : x.points;
      return `<span class="node ${st} lg-${x.key}" title="${esc(x.title)}">${leagueIcon(x.key)}</span>`;
    })
    .join('');
  const labels = list.map((x, i) => `<span class="${i === idx ? 'cur' : ''}">${x.key === 'rector' ? `топ-${leagueTop()}` : x.points}</span>`).join('');
  const path = `<div class="lc-path"><div class="track"><i style="width:${(idx / (list.length - 1)) * 100}%"></i></div><div class="nodes">${nodes}</div><div class="labels">${labels}</div></div>`;

  let next = '';
  if (compact) {
    // в анкете цель «до следующей лиги» не нужна
  } else if (!l.next) {
    next = `<div class="lc-next"><div class="head"><b>Ты в топ-${leagueTop()} своего вуза</b></div><div class="hint" style="margin-top:6px">Удержи место до конца сезона: Ректоров в вузе не больше ${leagueTop()}, места пересчитываются по очкам.</div></div>`;
  } else {
    const need = l.next.need_points;
    const goal = nextL ? nextL.points : cur.points;
    const from = l.next.need_top ? 0 : cur.points;
    const pct = goal > from ? Math.min(100, Math.max(0, ((l.points - from) / (goal - from)) * 100)) : 100;
    const gen = LEAGUE_GEN[nextL?.key] || esc(l.next.title);
    // Очки дают только отзывы: сколько отзывов на 5★ закроют разрыв
    const reviews = Math.ceil(need / (state.me?.leagues?.points?.review5 || 5));
    const how = need > 0 ? `Это ${reviews} ${plural(reviews, 'отзыв', 'отзыва', 'отзывов')} на 5★.` : '';
    if (l.next.need_top) {
      const pts = need > 0 ? `ещё ${need} ${pointsWord(need)} и ` : '';
      next = `<div class="lc-next"><div class="head"><span>До <b>${gen}</b></span><span class="pts">${l.place ? `сейчас <b>${l.place}-е</b> место` : ''}</span></div>
        ${need > 0 ? `<div class="lc-bar lg-${l.key}"><i style="width:${pct}%"></i></div>` : '<div style="height:6px"></div>'}
        <div class="hint">Нужно ${pts}войти в топ-${l.next.need_top} вуза среди Профессоров. ${how}</div></div>`;
    } else {
      next = `<div class="lc-next"><div class="head"><span>До <b>${gen}</b> ещё ${need} ${pointsWord(need)}</span><span class="pts"><b>${l.points}</b> / ${goal}</span></div>
        <div class="lc-bar lg-${l.key}"><i style="width:${pct}%"></i></div><div class="hint">${how}</div></div>`;
    }
  }
  return `<section class="card league-card lg-${l.key}${compact ? ' compact' : ''}"${mine ? ' data-mine' : ''}>
    <div class="lc-top"><span class="lbl">Лига исполнителя</span>${compact ? '' : `<span class="season">${ICON.clock}сезон до ${fmtDate(l.season.ends_at - 1)}</span>`}</div>
    <div class="lc-hero">${emblem(l.key)}
      <div class="grow"><div class="lc-title" style="--w:${(l.title.length * 0.75).toFixed(2)}">${esc(l.title)}</div><div class="lc-sub"><b>${l.points}</b> ${pointsWord(l.points)}<span class="hide-xs"> в сезоне</span></div></div>
      ${l.place ? `<div class="lc-place"><b>${l.place}</b><span>место<br>в вузе</span></div>` : ''}
    </div>
    ${l.carried ? '<div class="lc-carried">Лига сохранена с прошлого сезона</div>' : ''}
    ${path}
    ${next}
    <button class="lc-how chev-r" data-how="${l.key}">Как работают лиги</button>
  </section>`;
};

// Наклейка-вспышка с процентом для рекламной плашки «Звёзды за друзей»
const BURST = Array.from({ length: 24 }, (_, i) => {
  const a = (Math.PI * i) / 12 - Math.PI / 2;
  const r = i % 2 ? 24.6 : 30;
  return `${i ? 'L' : 'M'}${(32 + r * Math.cos(a)).toFixed(1)} ${(32 + r * Math.sin(a)).toFixed(1)}`;
}).join('') + 'Z';
const percentSticker = (text) =>
  `<svg class="burst" viewBox="0 0 64 64" aria-hidden="true"><path d="${BURST}" fill="#ffd84d" ${INK}/><text x="32" y="32" dy=".36em" text-anchor="middle" style="font-size:${text.length > 3 ? 11.5 : 14.5}px">${esc(text)}</text></svg>`;

// Шторка «Как работают лиги»: очки, лестница лиг, сезон. Открывается из профиля и по плашке лиги
function leagueSheet(currentKey, { mine = false, season = null } = {}) {
  const list = leagueList();
  const P = state.me?.leagues?.points || { review5: 5, reviewLow: -5 };
  const s = season || state.me?.league?.season;
  const sign = (n) => (n > 0 ? '+' + n : '−' + Math.abs(n));
  const rows = list
    .map((x, i) => {
      const req = i === 0 ? 'старт' : x.key === 'rector' ? `топ-${leagueTop()} вуза` : `от ${x.points} очков`;
      const here = x.key === currentKey;
      return `<div class="info-row lg-${x.key} ${here ? 'cur' : ''}">${emblem(x.key)}<div class="t">${esc(x.title)}${x.key === 'rector' ? `<small>${x.points} очков и топ-${leagueTop()} вуза среди Профессоров</small>` : ''}${here ? `<small>${mine ? 'ты здесь' : 'сейчас здесь'}</small>` : ''}</div><div class="r">${req}</div></div>`;
    })
    .join('');
  openSheet(
    'Как работают лиги',
    `<p class="how-intro">Лига показывает заказчикам, как исполнителя оценивают те, кому он уже помог. Очки дают только отзывы, они копятся в течение сезона.</p>
     <div class="opt-head">Очки</div>
     <div class="info-list">
       <div class="info-row"><span class="pt plus">${sign(P.review5)}</span><div class="t">Отзыв на 5★<small>от заказчика, который закрыл запрос в приложении и выбрал тебя</small></div></div>
       <div class="info-row"><span class="pt zero">0</span><div class="t">Отзыв на 3–4★</div></div>
       <div class="info-row"><span class="pt minus">${sign(P.reviewLow)}</span><div class="t">Отзыв на 1–2★</div></div>
     </div>
     <div class="opt-head">Лиги</div>
     <div class="info-list">${rows}</div>
     <div class="opt-head">Сезон</div>
     <div class="info-list">
       ${s ? `<div class="info-row"><span class="info-ic">${ICON.calendar}</span><div class="t">${esc(s.title)}<small>до ${fmtDate(s.ends_at - 1)} включительно</small></div></div>` : ''}
       <div class="info-row"><span class="info-ic">${ICON.reset}</span><div class="t">В новом сезоне очки обнуляются<small>а лига опускается на одну ступень, но не ниже той, что дают новые очки</small></div></div>
     </div>`,
  );
}

const ratingLine = (r, empty = 'нет отзывов') =>
  r?.count ? `<span class="rating"><span class="st">★</span><b>${fmtRating(r.avg)}</b> · ${r.count} ${plural(r.count, 'отзыв', 'отзыва', 'отзывов')}</span>` : empty ? `<span class="rating">${empty}</span>` : '';
const haptic = (t = 'light') => tg?.HapticFeedback?.impactOccurred?.(t);
// Похоже на партнёрскую ссылку Telegram (t.me/бот?start=_tgr_…, ?ref=…). Точно проверяет сервер
const looksLikeAffLink = (s) => /(?:t\.me|telegram\.(?:me|dog))\/\w{4,}\S*?[?&](?:start(?:app)?=_tgr_|ref=)[\w-]+|tg:\/\/resolve\?\S*?(?:start=_tgr_|ref=)[\w-]+/i.test(String(s || ''));
// Ссылки t.me открываем внутри Telegram, мини-приложение при этом не закрывается
const openTg = (url) => (tg?.openTelegramLink ? tg.openTelegramLink(url) : window.open(url, '_blank'));
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = Object.assign(document.createElement('textarea'), { value: text });
    ta.style.cssText = 'position:fixed;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {}
    ta.remove();
    return ok;
  }
}
let toastTimer;
const toast = (text) => {
  $toast.textContent = text;
  $toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($toast.hidden = true), 2600);
};
const catTitle = (id) => state.me?.catalog.categories.find((c) => c.id === id)?.title || id;

// ---------- API ----------
const devUser = new URLSearchParams(location.search).get('dev') || localStorage.getItem('devUser') || '1';
// GET-ответы держим в памяти: при переключении вкладок экран рисуется сразу,
// а данные тихо обновляются. Любое изменение (POST/PUT/DELETE) сбрасывает кэш.
const cache = new Map();
const CACHE_MS = 20_000;
async function api(path, { method = 'GET', body, fresh = false } = {}) {
  if (method === 'GET' && !fresh) {
    const hit = cache.get(path);
    if (hit && Date.now() - hit.t < CACHE_MS) return hit.data;
  }
  if (method !== 'GET') cache.clear();
  const data = await apiFetch(path, method, body);
  if (method === 'GET') cache.set(path, { t: Date.now(), data });
  return data;
}
async function apiFetch(path, method, body) {
  const headers = { 'content-type': 'application/json' };
  if (tg?.initData) headers.authorization = 'tma ' + tg.initData;
  else headers['x-dev-user'] = devUser;
  let res;
  try {
    res = await fetch(path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  } catch {
    throw new Error('Нет связи с сервером. Проверь интернет и попробуй ещё раз.');
  }
  const data = await res.json().catch(() => ({}));
  // code: что именно не так, если сервер сказал (например, 'chat_closed'); data: весь ответ
  if (!res.ok) throw Object.assign(new Error(data.error || 'Что-то пошло не так'), { status: res.status, code: data.code, data });
  return data;
}

// ---------- состояние ----------
const state = {
  me: null,
  inboxSeg: localStorage.getItem('inboxSeg') === 'responded' ? 'responded' : 'incoming',
  // Вкладка профиля: executor или customer. Пока человек сам не выбирал, решает анкета (см. renderProfile)
  profileSeg: ['executor', 'customer'].includes(localStorage.getItem('profileSeg')) ? localStorage.getItem('profileSeg') : null,
  feedFilters: {},
  execFilters: {},
  execQuery: '',
  reqQuery: '',
};
const set = (k, v) => localStorage.setItem(k, v);
// Отметки интерфейса хранятся на аккаунте: онбординг один раз на аккаунт, на любом устройстве
const flag = (k) => !!state.me?.flags?.[k];
const setFlag = (k) => {
  if (flag(k)) return;
  state.me.flags = { ...state.me.flags, [k]: 1 };
  apiFetch('/api/me/flags', 'PUT', { flags: { [k]: 1 } }).catch(() => {});
};
// Старые аккаунты: один раз переносим отметки, которые раньше лежали в localStorage этого устройства
const FLAG_KEYS = ['onboarded', 'launchHidden', 'launchReqHidden', 'warned'];
async function migrateFlags() {
  if (!state.me.flags?.legacy) return;
  const flags = Object.fromEntries(FLAG_KEYS.filter((k) => localStorage.getItem(k)).map((k) => [k, 1]));
  try {
    state.me.flags = (await apiFetch('/api/me/flags', 'PUT', { flags, migrated: true })).flags;
  } catch {}
}

async function loadMe(fresh = false) {
  state.me = await api('/api/me', { fresh });
  // «Мои вузы» включается с первого входа только у исполнителя (вузы из анкеты). У остальных своего вуза нет:
  // новичок сразу видит всю ленту, без фильтров
  if (myUnisOf(state.me).length && state.feedFilters.my_uni === undefined) state.feedFilters.my_uni = '1';
  // Исполнитель с первого входа видит ленту по своим предметам из анкеты. Снял фильтр: больше не ставим
  if (state.me.executor?.subjects.length && state.feedFilters.my_subjects === undefined) state.feedFilters.my_subjects = '1';
  return state.me;
}

// ---------- роутинг ----------
const routes = [
  [/^welcome$/, renderWelcome],
  // Без адреса (кнопка «Открыть Comn Course» в боте, кнопка меню) открывается первая вкладка: «Главная»
  [/^(home)?$/, renderHome],
  [/^requests$/, renderRequests],
  [/^my$/, renderMy],
  [/^profile$/, renderProfile],
  // Каталог исполнителей: «Смотреть всех» на «Главной»
  [/^executors$/, renderExecutors],
  // Своё: «Моя анкета» с «Главной» и из каталога, «Мои запросы» с кнопки на «Запросах»
  [/^executor$/, renderMyExecutor],
  [/^my-requests$/, renderMyRequests],
  // …/new/<раздел>: раздел уже выбран на «Главной»
  [/^request\/new(?:\/(\w+))?$/, ([, section], alive) => renderRequestForm([], alive, section)],
  // …/write/<id>: «Написать» из сообщения бота о новом отклике, сразу открывает чат с исполнителем.
  // …/respond: страница запроса и поверх шторка отклика
  [/^request\/(\d+)(?:\/write\/(\d+)|\/(respond))?$/, renderRequest],
  [/^request\/(\d+)\/edit$/, renderRequestForm],
  [/^user\/(\d+)(?:\/(review|executor|customer))?(?:\/(executor|customer|reviews))?$/, renderUser],
  [/^reviews\/(\d+)\/(executor|customer)$/, renderReviews],
  [/^closed\/(executor|customer)$/, renderClosed],
  [/^executor\/edit$/, renderExecutorForm],
  // «Проверить» и «Как открыть личку» в сообщениях бота: профиль и поверх инструкция
  [/^privacy$/, renderPrivacy],
  [/^payments$/, renderPayments],
  [/^contacts$/, renderContacts],
  [/^earn$/, renderEarn],
  [/^rules$/, renderRules],
];
const TABS = { requests: 'requests', '': 'home', home: 'home', my: 'my', profile: 'profile', privacy: 'profile' };
// Экраны внутри вкладки: внизу горит их вкладка, а сверху кнопка «Назад». Новый запрос с «Главной» открыт с разделом
// (request/new/<раздел>), с «Запросов» без него
const PARENT_TAB = { executors: 'home', executor: 'home', 'executor/edit': 'home', 'my-requests': 'requests', 'request/new': 'requests' };
const parentTab = (hash) => PARENT_TAB[hash] || (hash.startsWith('request/new/') ? 'home' : '');
const go = (hash) => (location.hash = hash);
let renderSeq = 0;

async function router() {
  closeSheet();
  const hash = location.hash.replace(/^#\/?/, '');
  const seq = ++renderSeq;
  const tab = TABS[hash];
  $tabbar.hidden = hash === 'welcome';
  document.documentElement.dataset.screen = tab || hash.split('/')[0];
  for (const b of $tabbar.querySelectorAll('button')) b.classList.toggle('on', b.dataset.tab === (tab || parentTab(hash)));
  if (tg) {
    if (tab !== undefined || hash === 'welcome') tg.BackButton.hide();
    else tg.BackButton.show();
  }
  for (const [re, fn] of routes) {
    const m = hash.match(re);
    if (m) {
      try {
        $app.innerHTML = skeleton(4);
        await fn(m, () => seq === renderSeq);
      } catch (e) {
        if (seq === renderSeq) {
          // Запрос или человек не нашёлся: обновлять страницу бесполезно, предлагаем вернуться в ленту
          $app.innerHTML = e.status === 404
            ? emptyState({ icon: 'search', color: 'var(--c-sky)', title: esc(e.message), text: 'Возможно, ссылка устарела.', actions: ['<button class="btn small" data-href="requests">К ленте запросов</button>'], center: true })
            : emptyState({ icon: 'alert', color: 'var(--c-pink)', title: 'Не получилось загрузить', text: esc(e.message), actions: ['<button class="btn small" data-retry>Попробовать ещё раз</button>'], center: true });
          bindHrefs();
          $app.querySelector('[data-retry]')?.addEventListener('click', router);
        }
      }
      growAll($app);
      window.scrollTo(0, 0);
      loadMe().then(paintTabs, () => {});
      return;
    }
  }
  go('home');
}

// Плашка лиги и строка «Как работают лиги» открывают шторку с правилами
$app.addEventListener('click', (e) => {
  const b = e.target.closest('[data-how]');
  if (!b) return;
  e.stopPropagation();
  haptic('soft');
  leagueSheet(b.dataset.how, { mine: !!b.closest('.league-card[data-mine]') });
});

// «Как исправить» у предупреждения о закрытой личке открывает инструкцию
$app.addEventListener('click', (e) => {
  if (!e.target.closest('[data-privacy]')) return;
  e.stopPropagation();
  haptic('soft');
  privacySheet();
});

$tabbar.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-tab]');
  if (!b) return;
  haptic('soft');
  // Пришли новые отклики: «Отклики» открываются сразу на них
  if (b.dataset.tab === 'my' && state.me?.stats?.requests_new) (state.inboxSeg = 'incoming'), set('inboxSeg', 'incoming');
  go(b.dataset.tab);
});
// Точка на вкладке «Отклики», пока есть новые отклики на мои запросы. Без числа, как и на переключателе внутри
function paintTabs() {
  const tab = $tabbar.querySelector('[data-tab="my"]');
  let mark = tab.querySelector('.new-dot');
  if (!state.me?.stats?.requests_new) return mark?.remove();
  if (!mark) (mark = document.createElement('span')), (mark.className = 'new-dot'), mark.setAttribute('role', 'img'), mark.setAttribute('aria-label', 'есть новые отклики'), tab.append(mark);
}

// ---------- шторки (bottom sheet) ----------
function openSheet(title, html, onMount) {
  $sheetRoot.innerHTML = `<div class="sheet-bg"><div class="sheet"><div class="sheet-head"><b>${esc(title)}</b><button class="btn ghost" data-close>Закрыть</button></div>${html}</div></div>`;
  const bg = $sheetRoot.firstElementChild;
  bg.addEventListener('click', (e) => {
    if (e.target === bg || e.target.closest('[data-close]')) closeSheet();
  });
  onMount?.(bg.querySelector('.sheet'));
  growAll(bg);
}
function closeSheet() {
  $sheetRoot.innerHTML = '';
}

// Выбор из списка: один или несколько вариантов, с поиском и своим значением
// Поиск без учёта регистра и «ё»
const norm = (t) => String(t).toLowerCase().replace(/ё/g, 'е');

// max: сколько можно выбрать в multi (сверх лимита подсказка, выбор не меняется)
// noneLabel: подпись кнопки «без выбора». Для фильтров это «Все вузы», «Все предметы», а не безликое «Любой»
function pickFrom({ title, options, selected, multi = false, max = 0, allowCustom = true, allowNone = false, noneLabel = 'Любой', onDone }) {
  let sel = new Set(multi ? selected || [] : selected ? [selected] : []);
  let filter = '';
  // Для больших справочников (предметы, вузы) показываем группы, как на Автор24
  const cat = state.me?.catalog;
  const same = (a) => a && a.length === options.length && a.every((x, i) => x === options[i]);
  const groups = !cat ? null : same(cat.subjects) ? cat.subject_groups : same(cat.universities) ? cat.university_groups : null;
  const all = () => [...new Set([...options, ...sel])];
  const big = options.length > 30;
  openSheet(
    title,
    `<div class="pick-search"><input type="search" placeholder="${allowCustom ? 'Поиск или своё значение' : 'Поиск'}" data-q /></div>
     <div data-list></div>
     ${allowNone || multi ? `<div class="row pick-foot">${allowNone ? `<button class="btn soft grow" data-none>${esc(noneLabel)}</button>` : ''}${multi ? '<button class="btn grow" data-done>Готово</button>' : ''}</div>` : ''}`,
    (sheet) => {
      // Шапка, поиск и кнопки стоят на месте, прокручивается только список
      sheet.classList.add('pick');
      const list = sheet.querySelector('[data-list]');
      const btn = (o) => `<button data-v="${esc(o)}" class="${sel.has(o) ? 'on' : ''}"><span>${esc(o)}</span><span class="check"></span></button>`;
      const block = (head, items) => (items.length ? `${head ? `<div class="opt-head">${esc(head)}</div>` : ''}<div class="opt-list">${items.map(btn).join('')}</div>` : '');
      const draw = () => {
        const f = norm(filter);
        if (!f) {
          const picked = [...sel];
          if (groups) {
            list.innerHTML = (picked.length ? block('Выбрано', picked) : '') + groups.map((g) => block(g.title, g.items)).join('');
          } else if (big && picked.length) {
            list.innerHTML = block('Выбрано', picked) + block('Все', options.filter((o) => !sel.has(o)));
          } else {
            list.innerHTML = block('', all());
          }
          return;
        }
        // Сначала то, что начинается с запроса, потом совпадения в середине
        const hits = all().filter((o) => norm(o).includes(f));
        hits.sort((a, b) => Number(!norm(a).startsWith(f)) - Number(!norm(b).startsWith(f)));
        const custom = allowCustom && !all().some((o) => norm(o) === f) ? `<div class="opt-list"><button data-v="${esc(filter)}"><span>Добавить «${esc(filter)}»</span><span class="add">${ICON.plus}</span></button></div>` : '';
        list.innerHTML = block('', hits) + custom || '<div class="empty">Ничего не найдено</div>';
      };
      draw();
      sheet.querySelector('[data-q]').addEventListener('input', (e) => ((filter = e.target.value.trim()), draw(), (list.scrollTop = 0)));
      list.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-v]');
        if (!b) return;
        const v = b.dataset.v;
        haptic('soft');
        if (!multi) {
          closeSheet();
          return onDone(v);
        }
        if (max && !sel.has(v) && sel.size >= max) return toast(`Можно выбрать не больше ${max}`);
        sel.has(v) ? sel.delete(v) : sel.add(v);
        if (!options.includes(v) && sel.has(v)) options = [...options, v];
        filter = '';
        sheet.querySelector('[data-q]').value = '';
        draw();
      });
      sheet.querySelector('[data-done]')?.addEventListener('click', () => (closeSheet(), onDone([...sel])));
      sheet.querySelector('[data-none]')?.addEventListener('click', () => (closeSheet(), onDone(multi ? [] : '')));
    },
  );
}

// ---------- виды работ по разделам ----------
// Одни и те же плашки в анкете («С чем помогаю»), в новом запросе и в фильтрах («Что нужно»). Разделы приходят
// из каталога (src/catalog.js): types это виды работ, other это «Другое». В базе у «Другого» пометка раздела
// («Другое (экзамены)»), а под заголовком раздела пишем просто «Другое»
const kindsOf = (c) => [...c.types, c.other];
const isOther = (v) => state.me.catalog.categories.some((c) => c.other === v);
const kindText = (v) => (isOther(v) ? 'Другое' : v);
// Свои варианты, которые люди вписали до появления разделов. Стоят в «Заданиях и поручениях», новых не вписать
const ownKinds = (list) => list.filter((v) => !state.me.catalog.categories.some((c) => kindsOf(c).includes(v)));
// Отмеченное по разделам, в порядке каталога: [{ …раздел, picked: ['Пересдача', …], all: отмечен весь раздел }]
const byCategory = (list) => state.me.catalog.categories
  .map((c) => {
    const picked = kindsOf(c).filter((v) => list.includes(v));
    return { ...c, all: picked.length === kindsOf(c).length, picked: c.id === 'work' ? [...picked, ...ownKinds(list)] : picked };
  })
  .filter((c) => c.picked.length);
// Фильтр словами: у раздела, выбранного целиком, его название
const kindWords = (list) => byCategory(list).flatMap((c) => (c.all ? [c.title] : c.picked));

// Все разделы в одном окне, отметить можно сколько угодно. «Все» отмечает раздел целиком. Свой вариант из старой
// анкеты стоит плашкой с крестиком: его можно только снять.
// voice: чьими словами подписан раздел, заказчика (ask) или исполнителя (give). noneLabel: кнопка «без фильтра»
function pickKinds({ title, selected, voice = 'ask', noneLabel = '', onDone }) {
  const cats = state.me.catalog.categories;
  const sel = new Set(selected);
  const full = (c) => kindsOf(c).every((v) => sel.has(v));
  openSheet(
    title,
    `<div data-list></div>
     <div class="row pick-foot">${noneLabel ? `<button class="btn soft grow" data-none>${esc(noneLabel)}</button>` : ''}<button class="btn grow" data-done>Готово</button></div>`,
    (sheet) => {
      sheet.classList.add('pick', 'kinds');
      const list = sheet.querySelector('[data-list]');
      const chip = (v) => `<button class="chip${sel.has(v) ? ' on' : ''}" data-v="${esc(v)}">${esc(kindText(v))}</button>`;
      const own = (v) => `<button class="chip on" data-v="${esc(v)}">${esc(v)} ✕</button>`;
      const draw = () => {
        list.innerHTML = cats.map((c) => `<section class="card kind"><div class="kind-head"><b>${esc(c.title)}</b><span>${esc(c[voice])}</span></div>
          <div class="chips"><button class="chip all${full(c) ? ' on' : ''}" data-all="${c.id}">Все</button>${kindsOf(c).map(chip).join('')}${c.id === 'work' ? ownKinds([...sel]).map(own).join('') : ''}</div></section>`).join('');
      };
      draw();
      list.addEventListener('click', (e) => {
        const b = e.target.closest('button');
        if (!b) return;
        haptic('soft');
        const cat = cats.find((c) => c.id === b.dataset.all);
        const on = cat ? !full(cat) : !sel.has(b.dataset.v);
        for (const v of cat ? kindsOf(cat) : [b.dataset.v]) on ? sel.add(v) : sel.delete(v);
        draw();
      });
      sheet.querySelector('[data-done]').addEventListener('click', () => (closeSheet(), onDone([...sel])));
      sheet.querySelector('[data-none]')?.addEventListener('click', () => (closeSheet(), onDone([])));
    },
  );
}

// Перед переходом в личку: предупреждение один раз
// as: в какой роли открыт тот, кому пишут (из анкеты заказчика пишут ему как заказчику)
async function contact(userId, requestId, as) {
  const doIt = async () => {
    try {
      const r = await api('/api/contact', { method: 'POST', body: { user_id: userId, request_id: requestId, as } });
      if (r.link) {
        if (tg?.openTelegramLink) tg.openTelegramLink(r.link);
        else window.open(r.link, '_blank');
      } else if (r.sent_to_bot) {
        toast('Кнопка для чата ждёт тебя в переписке с ботом');
        setTimeout(() => tg?.close?.(), 1800);
      } else if (r.unreachable) {
        openSheet('Тебе напишут',
          `<p class="sub">У этого человека скрыт профиль в настройках приватности Telegram и нет юзернейма, поэтому открыть чат отсюда нельзя.</p>
           <p class="sub">Бот уже передал, что ты хочешь связаться. Жди сообщение в личке.</p>
           <button class="btn block" data-ok>Понятно</button>`,
          (s) => s.querySelector('[data-ok]').addEventListener('click', closeSheet));
      }
    } catch (e) {
      toast(e.message);
    }
  };
  if (flag('warned')) return doIt();
  openSheet(
    'Перед тем как написать',
    `<div class="warn">Платформа не участвует в расчётах. Не плати 100% вперёд незнакомым людям: договаривайтесь о предоплате частями или оплате по готовности.</div>
     <p class="sub">Если тебя обманули, нажми «Пожаловаться» в профиле пользователя, и мы его заблокируем.</p>
     <button class="btn block" data-ok>Понятно, написать</button>`,
    (s) => s.querySelector('[data-ok]').addEventListener('click', () => (setFlag('warned'), closeSheet(), doIt())),
  );
}

// ---------- закрытая личка ----------
// Чат с человеком открывается по юзернейму или по ссылке на аккаунт (tg://user?id). Если юзернейма нет, а в приватности
// Telegram закрыта ссылка на аккаунт (пункт «Пересылка сообщений»), «Написать» у других чат с ним не откроет:
// сервер отдаёт user.can_open_chat = false. Анкету и запрос тогда не создать: перед формой приложение сверяется
// с Telegram (openChatFirst) и вместо формы показывает шторку с инструкцией. Поменял настройки и вернулся: проверка
// проходит сама, и открывается форма. Сервер вдобавок не пускает публикацию (409, code 'chat_closed', chatGate).
// Мини-макеты экранов Telegram нарисованы вёрсткой, как в «Как получить ссылку»
const CLOSED_WHY = 'Кнопка «Написать» у других не откроет чат с тобой: в Telegram у тебя нет юзернейма и закрыта ссылка на аккаунт.';

// gate: 'Анкету' или 'Запрос', когда это шторка перед формой (before) или при публикации. onOpen: что сделать, когда
// личка открылась (открыть форму, опубликовать). onDismiss: шторку закрыли, не исправив. Без gate это просто
// инструкция: из «Кто нажал «Написать»», «Как меня видят другие» или сообщения бота
let chatOpenHook = null;
function privacySheet({ gate = '', before = false, onOpen = null, onDismiss = null } = {}) {
  const mock = (body) => `<div class="tg-mock">${body}</div>`;
  const check = !gate ? 'Проверить' : before ? 'Проверить и продолжить' : 'Проверить и опубликовать';
  const head = !gate ? 'Сейчас тебе не смогут написать' : `${gate} пока не ${before ? 'создать' : 'опубликовать'}`;
  chatOpenHook = onOpen;
  openSheet(
    gate ? 'Сначала открой личку' : 'Как открыть личку',
    `<div class="closed-note"><b>${head}</b>${CLOSED_WHY} Исправь одно из двух, это минута.</div>
     <div class="fix-way">
       <div class="fix-head"><span class="step-n">1</span><b>Задай юзернейм</b><span class="badge ok">чат откроется сразу</span></div>
       <p class="sub">Открой <b>Настройки → Имя пользователя</b> (на iPhone сначала нажми «Изм.»), придумай имя латиницей и нажми «Готово».</p>
       ${mock('<div class="tg-row">Номер телефона</div><div class="tg-row hot">Имя пользователя<span>@…</span></div><div class="tg-row">О себе</div>')}
     </div>
     <div class="fix-way">
       <div class="fix-head"><span class="step-n">2</span><b>Или открой ссылку на аккаунт</b></div>
       <p class="sub">Открой <b>Настройки → Конфиденциальность → Пересылка сообщений</b> и выбери «Все».</p>
       ${mock(`<div class="tg-title">Пересылка сообщений</div><div class="tg-row hot">Все${ICON.check}</div><div class="tg-row">Мои контакты</div><div class="tg-row">Никто</div>`)}
     </div>
     <p class="sub fix-foot" data-note>Как поменяешь, возвращайся сюда: приложение проверит само. Ничего перезапускать не нужно.</p>
     <button class="btn block" data-check data-label="${check}" data-again="${gate ? check : 'Проверить ещё раз'}">${check}</button>`,
    (s) => {
      s.querySelector('[data-check]').addEventListener('click', () => (haptic('soft'), recheckChat()));
      const bg = s.parentElement;
      if (onDismiss) bg.addEventListener('click', (e) => (e.target === bg || e.target.closest('[data-close]')) && onDismiss());
      // Пока шторка открыта и приложение на экране, сверяемся сами раз в 10 секунд, до 3 минут: Telegram может
      // отдать новые настройки не сразу, и снова нажимать «Проверить» не нужно
      const started = Date.now();
      const poll = setInterval(() => {
        if (!s.isConnected || Date.now() - started > 180_000) return clearInterval(poll);
        if (!document.hidden) recheckChat({ silent: true });
      }, 10_000);
    },
  );
}

// Перед формой анкеты или запроса: откроется ли чат со мной, по свежим данным Telegram. Закрыт: вместо формы шторка
// с инструкцией, а когда личка откроется, форма откроется сама. Закрыл шторку: возвращаемся, откуда пришли.
// what: 'Анкету' или 'Запрос', title: заголовок страницы под шторкой
const leavePage = () => (history.length > 1 ? history.back() : go('home'));
async function openChatFirst(what, title, alive) {
  // С юзернеймом чат открывается при любой приватности: форма сразу, без проверки
  if (state.me?.user?.has_username) return true;
  let u = null;
  try {
    u = (await api('/api/me/chat', { fresh: true })).user;
  } catch {}
  if (!alive()) return false;
  if (u && state.me) state.me.user = { ...state.me.user, ...u };
  if (!u || u.can_open_chat) return true; // сервер не ответил: пускаем, публикацию он всё равно проверит
  recheckedAt = Date.now(); // сервер только что сверился с Telegram
  $app.innerHTML = `<h1>${title}</h1>`;
  privacySheet({ gate: what, before: true, onOpen: () => router(), onDismiss: leavePage });
  return false;
}

// Публикация упёрлась в закрытую личку (сервер ответил code 'chat_closed'): вместо тоста инструкция, а когда личка
// откроется, retry публикует снова. false: ошибка другая, пусть её покажет вызывающий
function chatGate(err, what, retry) {
  if (err?.code !== 'chat_closed') return false;
  if (err.data?.user && state.me) state.me.user = { ...state.me.user, ...err.data.user };
  recheckedAt = Date.now(); // сервер только что сверился с Telegram
  tg?.HapticFeedback?.notificationOccurred?.('warning');
  privacySheet({ gate: what, onOpen: retry });
  return true;
}

// Личка открылась: предупреждения больше не нужны. «Как меня видят другие» перерисовываем,
// а на остальных экранах только убираем плашки (data-closed-ui): там бывают формы, и введённое не должно пропасть
function onChatOpened() {
  const route = location.hash.replace(/^#/, '');
  if (new RegExp(`^user/${state.me?.user?.id}(/|$)`).test(route)) router();
  else document.querySelectorAll('[data-closed-ui]').forEach((el) => el.remove());
}

// Сверить настройки Telegram сейчас же: «Проверить» в инструкции, возврат в приложение, раз в 10 секунд, пока открыта
// инструкция. Личка открылась: если шторка открыта перед формой или из публикации, идём дальше сами (форма,
// публикация), иначе «Готово» и предупреждения пропадают. Нет: тихие проверки молчат, а «Проверить» просит подождать,
// потому что Telegram может ещё минуту отдавать прежние настройки. Одновременно идёт только одна проверка
let rechecking = null;
let recheckedAt = 0;
function recheckChat({ silent = false } = {}) {
  if (rechecking) return rechecking;
  if (silent && Date.now() - recheckedAt < 9_000) return Promise.resolve(false);
  recheckedAt = Date.now();
  // Тихие проверки кнопку не трогают: иначе она мигала бы «Проверяем…» каждые 10 секунд
  const busy = silent ? null : $sheetRoot.querySelector('[data-check]');
  if (busy) (busy.disabled = true), (busy.textContent = 'Проверяем…');
  rechecking = (async () => {
    let u;
    try {
      u = (await api('/api/me/recheck', { method: 'POST' })).user;
    } catch (e) {
      if (!silent) toast(e.message);
    }
    if (u && state.me) state.me.user = { ...state.me.user, ...u };
    // Инструкцию могли открыть или закрыть, пока шла проверка: смотрим, что на экране сейчас
    const btn = $sheetRoot.querySelector('[data-check]');
    const note = $sheetRoot.querySelector('[data-note]');
    if (u?.can_open_chat) {
      tg?.HapticFeedback?.notificationOccurred?.('success');
      const hook = btn ? chatOpenHook : null;
      chatOpenHook = null;
      if (btn) closeSheet();
      if (hook) (toast('Готово: теперь тебе смогут написать'), hook());
      else (toast('Готово: теперь тебе смогут написать'), onChatOpened());
      return true;
    }
    if (busy?.isConnected) (busy.disabled = false), (busy.textContent = u ? busy.dataset.again : busy.dataset.label);
    if (u && !silent && note) {
      tg?.HapticFeedback?.notificationOccurred?.('warning');
      note.classList.add('warn');
      note.textContent = 'Пока Telegram показывает прежние настройки. Если уже поменял, подожди минуту: мы проверим ещё раз сами.';
    }
    return false;
  })().finally(() => (rechecking = null));
  return rechecking;
}

// Кнопки бота «Проверить» и «Как открыть личку» (#privacy): сначала сверяемся с Telegram. Личка уже открыта:
// профиль и «Готово», иначе профиль и поверх инструкция. Адрес меняем на профиль, чтобы «назад» не открывал её снова
async function renderPrivacy(m, alive) {
  recheckedAt = Date.now();
  try {
    state.me.user = { ...state.me.user, ...(await api('/api/me/recheck', { method: 'POST' })).user };
  } catch {}
  if (!alive()) return;
  history.replaceState(null, '', '#profile');
  await renderProfile(m, alive);
  if (!alive()) return;
  if (state.me.user.can_open_chat) toast('Готово: тебе смогут написать');
  else privacySheet();
}

// Вернулись в приложение (ходили в настройки Telegram): пока личка закрыта, сверяемся сами, без «Проверить»
function onReturnChat() {
  if (!document.hidden && state.me?.user && !state.me.user.can_open_chat) recheckChat({ silent: true });
}
tg?.onEvent?.('activated', onReturnChat);
document.addEventListener('visibilitychange', onReturnChat);

function reviewSheet({ target, role, existing, onDone }) {
  let rating = existing?.rating || 0;
  openSheet(
    role === 'executor' ? 'Отзыв об исполнителе' : 'Отзыв о заказчике',
    `<div class="row" style="margin-bottom:6px">${avatar(target)}<div><b>${esc(target.name)}</b><div class="sub">${role === 'executor' ? 'как исполнитель' : 'как заказчик'}</div></div></div>
     ${rateStars(rating)}
     <label class="field"><span>${REVIEW_SIDE[role].ask}</span>
     <textarea data-t maxlength="1500" placeholder="Поделись впечатлением">${esc(existing?.text || '')}</textarea></label>
     <button class="btn block" data-send>Отправить</button>`,
    (s) => {
      s.querySelector('[data-stars]').addEventListener('click', (e) => {
        const b = e.target.closest('[data-s]');
        if (b) ((rating = Number(b.dataset.s)), haptic('soft'), paintStars(s, rating));
      });
      s.querySelector('[data-send]').addEventListener('click', async (e) => {
        if (!rating) return toast('Поставь оценку');
        e.target.disabled = true;
        try {
          await api('/api/reviews', { method: 'POST', body: { target_id: target.id, role, rating, text: s.querySelector('[data-t]').value } });
          closeSheet();
          tg?.HapticFeedback?.notificationOccurred?.('success');
          toast('Спасибо за отзыв!');
          onDone?.();
        } catch (err) {
          e.target.disabled = false;
          toast(err.message);
        }
      });
    },
  );
}

function complaintSheet(target, requestId) {
  openSheet(
    'Пожаловаться',
    `<p class="sub">Расскажи, что случилось: обман, спам, оскорбления. Мы проверим и заблокируем нарушителя.</p>
     <textarea data-t maxlength="1500" placeholder="Что произошло?"></textarea>
     <button class="btn block" style="margin-top:12px" data-send>Отправить жалобу</button>`,
    (s) =>
      s.querySelector('[data-send]').addEventListener('click', async () => {
        const text = s.querySelector('[data-t]').value.trim();
        if (!text) return toast('Опиши, что случилось');
        try {
          await api('/api/complaints', { method: 'POST', body: { target_id: target.id, request_id: requestId, text } });
          closeSheet();
          toast('Жалоба отправлена');
        } catch (e) {
          toast(e.message);
        }
      }),
  );
}

async function buy(product, extra = {}) {
  try {
    const { link } = await api('/api/invoice', { method: 'POST', body: { product, ...extra } });
    if (!tg?.openInvoice) return toast('Оплата работает только внутри Telegram');
    tg.openInvoice(link, async (status) => {
      if (status === 'paid') {
        tg.HapticFeedback?.notificationOccurred?.('success');
        toast('Оплачено! Обновляю…');
        // Бот получает платёж параллельно, дадим ему секунду
        setTimeout(async () => (cache.clear(), await loadMe(true), router()), 1500);
      } else if (status === 'failed') toast('Оплата не прошла');
    });
  } catch (e) {
    toast(e.message);
  }
}

// Плашка активного продвижения: ставка, место, сколько осталось
const leftText = (until) => {
  const m = Math.max(0, Math.round((until - Date.now() / 1000) / 60));
  if (m < 60) return `${m} мин`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h} ч${h < 10 && m % 60 ? ` ${m % 60} мин` : ''}` : `${Math.floor(h / 24)} д ${h % 24} ч`;
};
// Компактная плашка активного продвижения: «Топ · 50 ⭐ · 1 из 2 · 23 ч»
const promoPlate = (stars, until, rank) =>
  `<div class="promo-pill"><b>Топ</b><span>${fmtNum(stars)} ⭐</span>${rank ? `<span>${rank.place} из ${rank.total}</span>` : ''}<span>${leftText(until)}</span></div>`;

// Ставка на продвижение: аукцион, кто поставил больше, тот выше
async function bidSheet(product, extra = {}) {
  let info;
  try {
    const qs = new URLSearchParams({ product, ...extra }).toString();
    info = await api('/api/promo?' + qs);
  } catch (e) {
    return toast(e.message);
  }
  const { min, max, hours, presets, mine, top, to_first: toFirst } = info;
  const what = product === 'bump' ? 'анкету' : 'запрос';
  let amount = Math.max(min, toFirst);
  const status = mine
    ? `Твоя ставка ${fmtNum(mine.stars)} ⭐, в топе до ${fmtDateTime(mine.until)}. Доплата прибавится к ставке и продлит топ на ${hours} ч с момента оплаты.`
    : `Ставка действует ${hours} ч. Чья ставка больше, тот и выше.`;
  const lead = top
    ? mine && mine.stars > top
      ? `Твоя ставка сейчас первая. Следующая за ней: ${fmtNum(top)} ⭐.`
      : `Первое место сейчас: ${fmtNum(top)} ⭐. Чтобы его занять, ${mine ? 'доплати' : 'поставь'} от ${fmtNum(toFirst)} ⭐.`
    : mine
      ? 'Твоя ставка сейчас единственная: первое место твоё.'
      : 'Ставок пока нет: первое место даст любая ставка.';
  openSheet(
    `Поднять ${what} в топ`,
    `<p class="sub" style="margin:0 0 6px">${status}</p>
     <div class="warn" style="margin:8px 0 12px">${lead}</div>
     <div class="chips" data-presets style="margin-bottom:12px">${[...new Set([...(toFirst > min && !presets.includes(toFirst) ? [toFirst] : []), ...presets])]
       .sort((a, b) => a - b)
       .map((n) => `<button class="chip" data-v="${n}">${fmtNum(n)} ⭐${n === toFirst && top && !(mine && mine.stars > top) ? ' · первое место' : ''}</button>`)
       .join('')}</div>
     <label class="field"><span>Своя сумма, от ${fmtNum(min)} до ${fmtNum(max)} ⭐</span><input type="number" inputmode="numeric" min="${min}" max="${max}" step="1" data-amount value="${amount}" /></label>
     <button class="btn block" data-pay></button>`,
    (s) => {
      const input = s.querySelector('[data-amount]');
      const pay = s.querySelector('[data-pay]');
      const sync = () => {
        const n = Number(input.value);
        s.querySelectorAll('[data-v]').forEach((b) => b.classList.toggle('on', Number(b.dataset.v) === n));
        const ok = Number.isInteger(n) && n >= min && n <= max;
        pay.disabled = !ok;
        pay.innerHTML = ok ? `${ICON.flame}Поставить ${fmtNum(n)} ⭐` : n < min ? `Минимум ${fmtNum(min)} ⭐` : `Максимум ${fmtNum(max)} ⭐ за раз`;
      };
      s.querySelectorAll('[data-v]').forEach((b) => b.addEventListener('click', () => ((input.value = b.dataset.v), sync())));
      input.addEventListener('input', sync);
      pay.addEventListener('click', () => {
        closeSheet();
        buy(product, { ...extra, stars: Number(input.value) });
      });
      sync();
    },
  );
}

// Сразу после публикации: запрос уже в ленте бесплатно, а кому срочно, тот может поднять его в топ.
// Та же карточка «Нужно быстрее?», что на странице запроса, с кнопкой внутри. Отдельного «Не сейчас» нет:
// шторку закрывает «Закрыть» в шапке, как все шторки приложения
function publishedSheet(r) {
  const { bumpMinStars, bumpHours } = state.me.config.prices;
  openSheet(
    'Запрос опубликован',
    `<p class="sub" style="margin:0 0 14px">Он уже в ленте, это бесплатно. Бот напишет, когда кто-то откликнется.</p>
     <div class="card"><b>Нужно быстрее?</b><p class="sub" style="margin:6px 0 12px">Подними запрос в топ ленты на ${bumpHours} ч, и его первым увидят исполнители.</p>
     <button class="btn block" data-up>${ICON.flame}Поднять в топ от ${fmtNum(bumpMinStars)} ⭐</button></div>`,
    (s) => s.querySelector('[data-up]').addEventListener('click', () => (closeSheet(), bidSheet('request_bump', { request_id: r.id }))),
  );
}

// Выбор даты: быстрые варианты и календарь
const MONTHS = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'];
const dayStart = (dt) => new Date(dt.getFullYear(), dt.getMonth(), dt.getDate());
const addDays = (dt, n) => new Date(dt.getFullYear(), dt.getMonth(), dt.getDate() + n);
const sameDay = (a, b) => a && b && a.getTime() === b.getTime();
const fmtDay = (dt) => {
  const today = dayStart(new Date());
  const s = dt.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', ...(dt.getFullYear() !== today.getFullYear() ? { year: 'numeric' } : {}) });
  if (sameDay(dt, today)) return 'сегодня, ' + s;
  if (sameDay(dt, addDays(today, 1))) return 'завтра, ' + s;
  return s;
};
// Дата для сервера: YYYY-MM-DD по календарю телефона, и обратно
const isoDay = (dt) => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
const fromIso = (s) => (s ? new Date(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) : null);
// Срок запроса не дальше трёх месяцев (сервер проверяет то же)
const MAX_DEADLINE_DAYS = 92;
// required: «Без срока» нет, вместо неё совет брать дату с запасом (срок запроса обязателен)
function pickDate({ selected, onDone, required = false }) {
  const today = dayStart(new Date());
  const last = required ? addDays(today, MAX_DEADLINE_DAYS) : null;
  let view = new Date((selected || today).getFullYear(), (selected || today).getMonth(), 1);
  const quick = [['Сегодня', today], ['Завтра', addDays(today, 1)], ['Через 3 дня', addDays(today, 3)], ['Через неделю', addDays(today, 7)]];
  openSheet('Срок', '<div data-cal></div>', (sheet) => {
    const box = sheet.querySelector('[data-cal]');
    const draw = () => {
      const first = (view.getDay() + 6) % 7; // понедельник первый
      const days = new Date(view.getFullYear(), view.getMonth() + 1, 0).getDate();
      const cells = Array.from({ length: first }, () => '<span></span>');
      for (let i = 1; i <= days; i++) {
        const dt = new Date(view.getFullYear(), view.getMonth(), i);
        const cls = [sameDay(dt, selected) && 'on', sameDay(dt, today) && 'today'].filter(Boolean).join(' ');
        cells.push(`<button class="${cls}" data-day="${i}" ${dt < today || (last && dt > last) ? 'disabled' : ''}>${i}</button>`);
      }
      const canPrev = view > new Date(today.getFullYear(), today.getMonth(), 1);
      const canNext = !last || view < new Date(last.getFullYear(), last.getMonth(), 1);
      box.innerHTML = `
        <div class="chips" style="margin-bottom:14px">${quick.map(([t, dt], i) => `<button class="chip ${sameDay(dt, selected) ? 'on' : ''}" data-q="${i}">${t}</button>`).join('')}</div>
        <div class="cal card">
          <div class="cal-head"><button class="icon-btn" data-m="-1" ${canPrev ? '' : 'disabled'} aria-label="Назад"><svg viewBox="0 0 24 24"><path d="m14 6-6 6 6 6"/></svg></button>
            <b>${MONTHS[view.getMonth()]} ${view.getFullYear() !== today.getFullYear() ? view.getFullYear() : ''}</b>
            <button class="icon-btn" data-m="1" ${canNext ? '' : 'disabled'} aria-label="Вперёд"><svg viewBox="0 0 24 24"><path d="m10 6 6 6-6 6"/></svg></button></div>
          <div class="cal-grid cal-wd">${['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'].map((w) => `<span>${w}</span>`).join('')}</div>
          <div class="cal-grid">${cells.join('')}</div>
        </div>
        ${required
          ? '<p class="sub" style="margin:12px 2px 0;text-align:center">Не знаешь точно? Ставь дату с запасом,<br>перенести срок можно в один тап.</p>'
          : '<button class="btn soft block" style="margin-top:12px" data-none>Без срока</button>'}`;
      box.querySelectorAll('[data-m]').forEach((b) => b.addEventListener('click', () => ((view = new Date(view.getFullYear(), view.getMonth() + +b.dataset.m, 1)), draw())));
      const done = (dt) => (haptic('light'), closeSheet(), onDone(dt));
      box.querySelectorAll('[data-day]').forEach((b) => b.addEventListener('click', () => done(new Date(view.getFullYear(), view.getMonth(), +b.dataset.day))));
      box.querySelectorAll('[data-q]').forEach((b) => b.addEventListener('click', () => done(quick[b.dataset.q][1])));
      box.querySelector('[data-none]')?.addEventListener('click', () => done(null));
    };
    draw();
  });
}

const skeleton = (n = 3) => Array.from({ length: n }, () => '<div class="card skel"><i style="width:45%"></i><i style="width:85%;height:16px"></i><i style="width:60%"></i></div>').join('');

// ---------- экраны ----------
// Первое открытие: несколько листаемых слайдов «как это работает». Ничего публиковать не заставляем:
// в конце можно просто открыть «Главную», а запрос или анкету оставить когда захочется
const ONB_SLIDES = [
  {
    color: 'var(--c-sky)', icon: 'search', title: 'Смотри, кто уже помогает',
    points: [
      ['uni', 'Анкеты студентов из разных вузов: предметы, цены и отзывы.'],
      ['star', 'Лиги показывают, кому чаще ставят пятёрки.'],
      ['send', 'Понравился человек? Нажми «Написать», и откроется чат в Telegram.'],
    ],
  },
  {
    color: 'var(--c-pink)', icon: 'hand', title: 'Или опиши задачу',
    points: [
      ['pencil', 'Оставь запрос: предмет, срок и бюджет.'],
      ['inbox', 'Исполнители откликнутся сами, выбирай по отзывам.'],
      ['heart', 'Бесплатно и без комиссии: обо всём договариваетесь напрямую.'],
    ],
  },
  {
    color: 'var(--c-yellow)', icon: 'cap', title: 'Разбираешься в предмете?',
    points: [
      ['book', 'Заполни анкету, и тебе будут приходить запросы по твоим предметам.'],
      ['flame', 'Мы только запускаемся: стань одним из первых исполнителей в своём вузе.'],
      ['reset', 'Роли можно совмещать: у заказчика и исполнителя свой рейтинг.'],
    ],
  },
];
function renderWelcome() {
  const poster = `
    <div class="onb-slide poster">
      <svg class="sun" viewBox="0 0 300 300" aria-hidden="true"><g fill="#141413">${Array.from({ length: 9 }, (_, i) => `<rect x="139" y="-6" width="22" height="92" rx="11" transform="rotate(${i * 40 + 8} 150 150)" />`).join('')}</g><circle cx="150" cy="150" r="80" fill="#ffd84d" stroke="#141413" stroke-width="6" /><path d="M104 122a52 52 0 0 1 34-30" stroke="#fff" stroke-width="9" stroke-linecap="round" fill="none" opacity=".8" /><circle cx="128" cy="146" r="7" fill="#141413" /><circle cx="170" cy="146" r="7" fill="#141413" /><circle cx="112" cy="166" r="9" fill="#f7b9b2" /><circle cx="186" cy="166" r="9" fill="#f7b9b2" /><path d="M130 170q20 18 40 0" stroke="#141413" stroke-width="6.5" fill="none" stroke-linecap="round" /></svg>
      <h1>Студенты помогают студентам</h1>
      <p>Находи тех, кто уже сдал этот предмет в&nbsp;твоём вузе.</p>
      <div class="tags"><span>взаимопомощь</span><span>comn course</span></div>
    </div>`;
  const slides = [poster, ...ONB_SLIDES.map((x) => `
    <div class="onb-slide onb-card" style="--onb:${x.color}">
      ${sticker(x.icon, '#fff')}
      <h1>${x.title}</h1>
      <ul>${x.points.map(([ic, t]) => `<li><span class="ic">${ICON[ic] || ''}</span><span>${t}</span></li>`).join('')}</ul>
      <span class="deco" aria-hidden="true">${ICON[x.icon]}</span>
    </div>`)];
  const last = slides.length - 1;
  $app.innerHTML = `
    <div class="onb">
      <div class="onb-track" data-track>${slides.join('')}</div>
      <div class="onb-dots">${slides.map((_, i) => `<i data-dot="${i}"></i>`).join('')}</div>
      <div class="onb-foot">
        <button class="btn block" data-next>Дальше</button>
        <button class="btn block soft" data-skip>Пропустить</button>
        <button class="btn block soft" data-done hidden>Заполнить анкету</button>
      </div>
    </div>`;
  const track = $app.querySelector('[data-track]');
  const next = $app.querySelector('[data-next]');
  const form = $app.querySelector('[data-done]');
  const skip = $app.querySelector('[data-skip]');
  let cur = -1;
  const paint = () => {
    const i = Math.round(track.scrollLeft / track.clientWidth);
    if (i === cur) return;
    cur = i;
    $app.querySelectorAll('[data-dot]').forEach((d) => d.classList.toggle('on', Number(d.dataset.dot) === i));
    next.textContent = i === last ? 'Найти помощь' : 'Дальше';
    form.hidden = i !== last;
    skip.hidden = i === last;
  };
  track.addEventListener('scroll', paint, { passive: true });
  paint();
  const finish = (to = 'home') => (setFlag('onboarded'), go(to));
  next.addEventListener('click', () => (cur === last ? finish() : track.scrollTo({ left: (cur + 1) * track.clientWidth, behavior: 'smooth' })));
  skip.addEventListener('click', () => finish());
  form.addEventListener('click', (e) => (e.stopPropagation(), finish('executor/edit')));
  $app.querySelectorAll('[data-dot]').forEach((d) => d.addEventListener('click', () => track.scrollTo({ left: Number(d.dataset.dot) * track.clientWidth, behavior: 'smooth' })));
}

// Срок раньше сохранялся со словом «сегодня» или «завтра», и назавтра оно уже врало: показываем только дату
const fmtDeadline = (s) => String(s || '').replace(/^(сегодня|завтра),\s*/i, '');
// Вид работы для карточки. «Другое» само ничего не говорит, поэтому вместо него раздел («Помощь с экзаменом»)
const reqKind = (r) => (r.work_type && !isOther(r.work_type) ? r.work_type : catTitle(r.category));
// Факты под заголовком: вуз и срок. У каждого своя иконка, на новую строку факт уходит целиком
// Срок в карточке: «до 23 декабря», а последние два дня выделены: «сегодня последний день», «до завтра».
// hot: срочно (выделяем цветом). Старые запросы без даты показывают срок словами, как его записали
const daysLeft = (r) => (r.deadline_date ? Math.round((fromIso(r.deadline_date) - dayStart(new Date())) / 864e5) : null);
const dayMonth = (dt) => dt.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', ...(dt.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) });
const deadlineInfo = (r) => {
  const n = daysLeft(r);
  if (r.status === 'expired') return { text: 'срок вышел' };
  if (n === null) return { text: fmtDeadline(r.deadline) };
  if (r.status === 'open' && n <= 0) return { text: 'сегодня последний день', hot: true };
  if (r.status === 'open' && n === 1) return { text: 'до завтра', hot: true };
  return { text: 'до ' + dayMonth(fromIso(r.deadline_date)) };
};
// Сколько прошло после срока: «вышел вчера», «вышел 3 дня назад»
const lateText = (r) => {
  const n = -daysLeft(r);
  return n <= 1 ? 'вышел вчера' : `вышел ${n} ${plural(n, 'день', 'дня', 'дней')} назад`;
};
const reqFacts = (r) => {
  const dl = deadlineInfo(r);
  return [[ICON.uni, r.university || 'Любой вуз'], [ICON.calendar, dl.text, dl.hot]]
    .filter(([, v]) => v)
    .map(([ic, v, hot]) => `<span>${ic}<span${hot ? ' class="hot"' : ''}>${esc(v)}</span></span>`)
    .join('');
};
const responsesWord = (n) => `${n} ${plural(n, 'отклик', 'отклика', 'откликов')}`;
// Отклики в нижней строке карточки: число жирным, а пока их нет, спокойная подпись
// fresh: сколько из них автор ещё не видел, оранжевой меткой рядом
const responsesMark = (n, fresh = 0) =>
  n ? `<span class="resp-mark"><b class="price">${responsesWord(n)}</b>${fresh ? `<span class="badge new">+${fmtCount(fresh)}</span>` : ''}</span>` : '<span class="sub nowrap">нет откликов</span>';
// Карточка запроса. В ленте сверху маленькой спокойной строкой заказчик (аватар и имя, без рейтинга: главное
// в карточке сам запрос), справа в углу его статус, если он Надёжный или Проверенный: запрос от проверенного
// заказчика, значок в кружке, как лига у исполнителя. Строку заказчика отделяет линия, как цену внизу.
// Ниже вид работы и предмет с меткой «Топ» или «Закрыт», задача и факты, внизу цена крупно
// и «Откликнуться»: кнопка открывает шторку с формой отклика прямо поверх ленты (responseSheet).
// В «Моих запросах» (showCustomer: false) заказчика нет, это ты сам: внизу цена и число откликов.
// when: время справа от предмета (в «Моих запросах» это время последнего отклика)
const requestCard = (r, { showCustomer = true, when = 0 } = {}) => {
  const c = showCustomer ? r.customer : null;
  const price = r.budget ? `<b class="price">до ${fmtNum(r.budget)} ₽</b>` : '<span class="sub">цена договорная</span>';
  const action = !showCustomer || r.is_mine
    ? responsesMark(r.responses_count, r.responses_new)
    : r.i_responded
      ? '<span class="badge ok">Отклик отправлен</span>'
      : r.status === 'open' ? `<button class="btn small" data-respond-to="${r.id}">Откликнуться</button>` : '';
  return `
  <div class="card tap req-card${!showCustomer && r.responses_new ? ' is-new' : ''}" data-href="request/${r.id}">
    ${c ? `<div class="req-cust">${avatar(c, 'sm')}<span class="nm ellipsis">${esc(c.name)}</span>${r.is_mine ? '<span class="badge mine">Твой запрос</span>' : clTag(c.level)}</div>` : ''}
    <div class="row between req-top"><span class="ellipsis"><b>${esc(reqKind(r))}</b>${r.subject ? ` · ${esc(r.subject)}` : ''}</span><span class="row" style="gap:6px;flex:none">${when ? `<span class="nowrap">${ago(when)}</span>` : ''}${r.is_bumped && r.status === 'open' ? `<span class="badge top">${ICON.flame}Топ</span>` : ''}${r.status === 'closed' && showCustomer ? '<span class="badge grey">Закрыт</span>' : ''}${r.status === 'expired' ? '<span class="badge late">Срок вышел</span>' : ''}</span></div>
    <div class="title">${esc(r.title)}</div>
    <div class="req-facts">${reqFacts(r)}</div>
    <div class="row between req-bottom">${price}${action}</div>
  </div>`;
};

// Шапка ленты, каталога и «Откликов» (.list-head) прибита к экрану (position: fixed), чтобы на iOS резиновая
// прокрутка тянула только контент. Как только экран нарисовал шапку, сразу за ней встаёт распорка той же высоты:
// она держит место в потоке, и карточки начинаются под шапкой. Высоту распорки ведём за шапкой (появились чипы
// фильтров, догрузился шрифт). Отступ под последним элементом шапки (поиск, чипы, переключатель) переезжает
// в распорку: фон шапки кончается вместе с её содержимым, и мягкий переход под ней ложится на карточки, как раньше
const pinned = { head: null, space: null, gap: 0 };
const fitHead = () => pinned.head && (pinned.space.style.height = pinned.head.getBoundingClientRect().height + pinned.gap + 'px');
const headObserver = new ResizeObserver(fitHead);
new MutationObserver(() => {
  const head = $app.querySelector(':scope > .list-head');
  if (head === pinned.head) return;
  if (pinned.head) headObserver.unobserve(pinned.head);
  pinned.head = head;
  if (!head) return;
  const last = head.lastElementChild;
  pinned.gap = last ? parseFloat(getComputedStyle(last).marginBottom) || 0 : 0;
  if (last) last.style.marginBottom = '0';
  head.insertAdjacentHTML('afterend', '<div class="list-head-space"></div>');
  pinned.space = head.nextElementSibling;
  fitHead();
  headObserver.observe(head);
}).observe($app, { childList: true });

function bindHrefs(root = $app) {
  root.querySelectorAll('[data-href]').forEach((el) =>
    el.addEventListener('click', (e) => {
      if (e.target.closest('button:not([data-href]), a')) return;
      if (e.target.closest('[data-href]') !== el) return; // у вложенной ссылки свой обработчик
      // Плитка «отклики» в профиле открывает «Отклики» сразу на «Моих откликах»
      if (el.dataset.inbox) (state.inboxSeg = el.dataset.inbox), set('inboxSeg', el.dataset.inbox);
      go(el.dataset.href);
    }),
  );
}

// «Откликнуться» в карточке запроса: шторка с формой прямо поверх ленты или «Главной». Отправил: вместо кнопки
// «Отклик отправлен», а экран остаётся на том же месте
const bindRespond = (root, items) =>
  root.querySelectorAll('[data-respond-to]').forEach((b) =>
    b.addEventListener('click', () => {
      const r = items.find((x) => x.id === Number(b.dataset.respondTo));
      if (!r) return;
      haptic('soft');
      responseSheet(r, { onDone: () => b.isConnected && (b.outerHTML = '<span class="badge ok">Отклик отправлен</span>') });
    }),
  );

// Наклейка пустого экрана: плоский цвет, чернильный контур и линейная иконка
const sticker = (icon, color = 'var(--c-yellow)') => `<div class="em" style="--em:${color}">${ICON[icon] || ''}</div>`;
// Пустой экран: наклейка, заголовок, пояснение и не больше двух действий
const emptyState = ({ icon, color, title = '', text = '', actions = [], center = false }) =>
  `<div class="empty${center ? ' center' : ''}">${sticker(icon, color)}${title ? `<b>${title}</b>` : ''}${text ? `<p>${text}</p>` : ''}${actions.length ? `<div class="empty-actions">${actions.join('')}</div>` : ''}</div>`;
// Платформа только запускается: плашка первой в списке. В каталоге исполнителей зовём стать первым автором
// (у кого анкета уже есть, этой кнопки нет), в «Запросах» зовём оставить один из первых запросов.
// Пока каталог пуст, плашка каталога стоит и на «Главной», на месте лиц.
// Вторая кнопка в обеих сразу открывает «Поделиться» в Telegram: ссылка на бота и короткий текст, без наград.
// Крестик прячет эту плашку на аккаунте
const LAUNCH = {
  executors: {
    hide: 'launchHidden',
    title: 'Ищем первых наставников',
    text: 'Заполни анкету и стань первым в своём вузе или позови однокурсников, которые хорошо знают свои предметы.',
    main: () => (state.me.executor ? '' : '<button class="btn small" data-href="executor/edit">Стать исполнителем</button>'),
    invite: 'Позвать друзей',
    share: 'Comn Course: студенты помогают студентам с учёбой. Мы только запускаемся и собираем первых исполнителей, присоединяйся!',
  },
  requests: {
    hide: 'launchReqHidden',
    title: 'Собираем первые запросы',
    text: 'Нужна помощь с учёбой? Опиши задачу, и студенты откликнутся. Знаешь, кому она нужна? Поделись с ним Comn Course.',
    main: () => '<button class="btn small" data-href="request/new">Создать запрос</button>',
    invite: 'Поделиться',
    share: 'Comn Course: опиши задачу по учёбе, и откликнутся студенты, которые уже сдали этот предмет. Бесплатно и без комиссии.',
  },
};
const launchCard = (kind = 'executors') => {
  const l = state.me.launch;
  const k = LAUNCH[kind];
  if (!l?.banner || flag(k.hide)) return '';
  const main = k.main();
  const invite = l.invite_url ? `<button class="btn small${main ? ' soft' : ''}" data-invite>${k.invite}</button>` : '';
  if (!main && !invite) return '';
  return `<div class="launch-card" data-kind="${kind}">
    <button class="launch-x" data-launch-x aria-label="Скрыть">✕</button>
    <div class="launch-title">${k.title}</div>
    <div class="launch-text">${k.text}</div>
    <div class="launch-foot">${main}${invite}</div>
  </div>`;
};
const bindLaunch = (root) => {
  const card = root.querySelector('.launch-card');
  const k = card && LAUNCH[card.dataset.kind];
  card?.querySelector('[data-launch-x]').addEventListener('click', () => {
    setFlag(k.hide);
    card.remove();
  });
  card?.querySelector('[data-invite]')?.addEventListener('click', () =>
    openTg(`https://t.me/share/url?url=${encodeURIComponent(state.me.launch.invite_url)}&text=${encodeURIComponent(k.share)}`));
  root.querySelectorAll('[data-community]').forEach((b) => b.addEventListener('click', () => openTg(state.me.launch.community_url)));
};
// Поля ввода растут вместе с текстом: без уголка для растягивания и без прокрутки внутри поля
const grow = (t) => {
  t.style.height = 'auto';
  t.style.height = Math.min(t.scrollHeight + 2, Math.round(window.innerHeight * 0.45)) + 'px';
};
const growAll = (root) => root.querySelectorAll('textarea').forEach(grow);
document.addEventListener('input', (e) => e.target.matches?.('textarea') && grow(e.target));
// Стрелка «дальше» в строках выбора: та же, что в меню профиля
const CHEV = '<i class="chev-r"></i>';
const filterIcon = (active) => `<button class="icon-btn" data-filters aria-label="Фильтры"><svg viewBox="0 0 24 24"><path d="M4 6h16M7 12h10M10 18h4"/></svg>${active ? '<span class="dot"></span>' : ''}</button>`;

// Шторка фильтров: поля задаются списком, общий код для запросов и исполнителей не нужен
// multi: значение поля — список через «|», выбирать можно несколько. top: блок над полями (быстрые фильтры).
// quick: { key, label, values } — быстрый фильтр, который подменяет поле («Мои предметы» вместо списка предметов).
// Пока он включён, в поле написано его название; выбрал значения руками, и быстрый фильтр снимается
const splitMulti = (v) => String(v || '').split('|').filter(Boolean);
// Вузы анкеты (первый основной). Старый ответ сервера без списка: один вуз
const unisOf = (ex) => (ex?.universities?.length ? ex.universities : ex?.university ? [ex.university] : []);
// Компактно для карточек: «НИУ ВШЭ +1». Длинное название обрезается многоточием, а «+N» видно всегда
const unisShort = (ex) => {
  const l = unisOf(ex);
  return l.length ? `<span class="ellipsis">${esc(l[0])}</span>${l.length > 1 ? `<span class="uni-more">+${l.length - 1}</span>` : ''}` : '';
};
// Шапка профиля: «НИУ ВШЭ +1» текстом; без анкеты вуза нет
const uniHead = (ex) => { const l = unisOf(ex); return l.length ? l[0] + (l.length > 1 ? ` +${l.length - 1}` : '') : ''; };
// Для фраз после «в»: «НИУ ВШЭ», «НИУ ВШЭ и МФТИ», «3 вузах из анкеты»
const unisText = (ex) => { const l = unisOf(ex); return l.length > 2 ? `${l.length} вузах из анкеты` : l.join(' и '); };
// «Мой вуз» в ленте: вузы из анкеты исполнителя. Своего вуза у пользователя нет,
// поэтому без анкеты быстрого фильтра по вузу нет и лента сразу показывает всё
const myUnisOf = (me) => unisOf(me.executor);
// Поле фильтра ленты: { key, title, any: подпись «без фильтра», options или kinds: виды работ по разделам, quick: быстрый фильтр }.
// Значения лежат в f[key] через «|»
const quickOn = (x, f) => !!(x.quick && f[x.quick.key]);
const filterWords = (x, f) => (x.kinds ? kindWords(splitMulti(f[x.key])) : splitMulti(f[x.key]));
function pickFilter(x, f, done) {
  const opts = {
    title: x.title, noneLabel: x.any, selected: quickOn(x, f) ? x.quick.values() : splitMulti(f[x.key]),
    onDone: (v) => {
      f[x.key] = v.join('|');
      if (x.quick) f[x.quick.key] = '';
      done();
    },
  };
  if (x.kinds) pickKinds(opts);
  else pickFrom({ ...opts, options: x.options, multi: true, allowCustom: false, allowNone: true });
}
function filterSheet({ fields, draft, top = () => '', extra = () => '', onExtra, onApply, onReset }) {
  const d = { ...draft };
  const shown = (x) => (quickOn(x, d) ? x.quick.label : filterWords(x, d).join(', '));
  const draw = (s) => {
    s.innerHTML = top(d) + fields.map((x) => `<label class="field"><span>${x.title}</span><button class="picker" data-p="${x.key}"><span class="val ${shown(x) ? '' : 'ph'}">${esc(shown(x) || x.any)}</span>${CHEV}</button></label>`).join('') +
      extra(d) +
      `<div class="row" style="margin-top:14px"><button class="btn soft grow" data-reset>Сбросить</button><button class="btn grow" data-apply>Применить</button></div>`;
    s.querySelectorAll('[data-p]').forEach((b) =>
      b.addEventListener('click', (e) => {
        e.preventDefault();
        pickFilter(fields.find((ff) => ff.key === b.dataset.p), d, reopen);
      }),
    );
    onExtra?.(s, d, () => draw(s));
    s.querySelector('[data-reset]').addEventListener('click', () => (closeSheet(), onReset()));
    s.querySelector('[data-apply]').addEventListener('click', () => (closeSheet(), onApply(d)));
  };
  const reopen = () => openSheet('Фильтры', '<div data-body></div>', (s) => draw(s.querySelector('[data-body]')));
  reopen();
}

// ---------- «Главная» ----------
// Первый экран подстраивается под человека, чтобы наверху было то, что ему сейчас нужно. Новичку это «Что нужно?»:
// нажал на раздел, и открывается новый запрос, где он уже выбран. У кого есть незакрытый запрос, тому сверху он и лица
// откликнувшихся. Исполнителю сверху новые запросы по его предметам и вузам. Остальное ниже: разделы маленькими
// плитками, «Кто поможет» и строка про анкету. Все данные приходят одним запросом, /api/home

// Наклейки разделов в сетке 64×64, как эмблемы лиг: лампочка (понять тему), лист с пятёркой (сдать),
// лист с карандашом (сделать)
const WANT_ART = {
  study: `<path d="M32 6c-10.5 0-18 7.7-18 17.3 0 6.3 3.3 10.6 6.5 14.2 2 2.3 3 4.5 3 7.5h17c0-3 1-5.2 3-7.5 3.2-3.6 6.5-7.9 6.5-14.2C50 13.7 42.5 6 32 6Z" fill="#ffd84d" ${INK}/><path d="M22 23c0-5 3.6-8.8 8.5-9.3" stroke="#fff" stroke-width="3.2" stroke-linecap="round" fill="none"/><path d="M27.5 44V31.5l4.5 3.5 4.5-3.5V44" fill="none" stroke="#141413" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/><path d="M23.5 45h17v5.5a3 3 0 0 1-3 3h-11a3 3 0 0 1-3-3Z" fill="#fff" ${INK}/><path d="M24 49.3h16" stroke="#141413" stroke-width="1.8"/><path d="M28.5 53.5h7c0 2.6-1.4 4.2-3.5 4.2s-3.5-1.6-3.5-4.2Z" fill="#141413"/>`,
  exam: `<g transform="rotate(-6 32 32)"><rect x="13" y="7" width="38" height="50" rx="5" fill="#fff" ${INK}/><path d="M20 47h24M20 51.5h15" stroke="#c9c6ba" stroke-width="2.4" stroke-linecap="round"/><path d="M39.5 14.5H27.2L25.6 27c1.9-1.7 4-2.5 6.3-2.5 4 0 6.7 2.6 6.7 6.3 0 4-3 6.7-7.2 6.7-3.2 0-5.7-1.5-7-4.2" fill="none" stroke="#ff5220" stroke-width="4.6" stroke-linecap="round" stroke-linejoin="round"/></g><circle cx="49" cy="48" r="9.5" fill="#d4f05a" ${INK}/><path d="m44.8 48.2 3 3 5.4-5.8" fill="none" stroke="#141413" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>`,
  work: `<g transform="rotate(5 30 34)"><rect x="9" y="9" width="37" height="48" rx="5" fill="#fff" ${INK}/><path d="M16.5 19.5h22M16.5 27h22M16.5 34.5h14M16.5 42h9" stroke="#8f8eff" stroke-width="2.8" stroke-linecap="round"/></g><g transform="translate(41 38) rotate(-52)"><path d="M17 -5.5h4.3a3 3 0 0 1 3 3v5a3 3 0 0 1-3 3H17Z" fill="#f7b9b2" ${INK}/><rect x="-13" y="-5.5" width="30" height="11" fill="#ff9a1a" ${INK}/><path d="M-12 2H16" stroke="#d97700" stroke-width="2.2"/><path d="M-13 -5.5-24 0l11 5.5Z" fill="#f3d2b0" ${INK}/><path d="M-20.3 -1.85-24 0l3.7 1.85Z" fill="#141413" ${INK}/></g>`,
};
const wantArt = (id) => `<svg class="want-art" viewBox="0 0 64 64" aria-hidden="true">${WANT_ART[id] || ''}</svg>`;
// Разделы крупными карточками: первое, что видит новичок
const wantCards = () => `<div class="want-cards">${state.me.catalog.categories.map((c) =>
  `<button class="want want-${c.id}" data-href="request/new/${c.id}"><span class="grow"><b>${esc(c.title)}</b><span>${esc(c.home)}</span></span>${wantArt(c.id)}</button>`).join('')}</div>`;
// Они же тремя плитками в ряд, когда сверху уже стоит своё. «с» и «и» переносятся вместе со следующим словом
// («Помощь / с экзаменом»), кроме длинного: вместе с ними оно в плитку не влезет
const tileTitle = (t) => esc(t).replace(/ (\S) (\S{1,10})$/, ' $1&nbsp;$2');
const wantTiles = () => `<div class="want-tiles">${state.me.catalog.categories.map((c) =>
  `<button class="want want-${c.id}" data-href="request/new/${c.id}">${wantArt(c.id)}<b>${tileTitle(c.title)}</b></button>`).join('')}</div>`;

// Заголовок блока и справа ссылка: «Смотреть всех», «Все 12». Верхний блок экрана h1, остальные h2
const homeHead = (title, { tag = 'h2', link = '', attrs = '' } = {}) =>
  `<div class="home-head"><${tag}>${title}</${tag}>${link ? `<button ${attrs}>${link}</button>` : ''}</div>`;

// Строка про анкету: нет её, «Разместить анкету», есть, «Моя анкета» с рейтингом и видна ли она в каталоге
const homeProfile = () => {
  const { user, executor: ex, league, ratings } = state.me;
  return ex
    ? `<button class="card home-row" data-href="executor">${listAvatar(user, league)}<span class="grow"><b>Моя анкета</b><span class="ln">${ratingLine(ratings.executor, 'пока без отзывов')}${ex.is_hidden ? '<span class="badge grey">Скрыта</span>' : '<span class="badge ok">В каталоге</span>'}</span></span>${CHEV}</button>`
    : `<button class="card home-row" data-href="executor/edit"><span class="ic">${ICON.cap}</span><span class="grow"><b>Разместить анкету</b><span>Получай запросы по своим предметам</span></span>${CHEV}</button>`;
};

// Кто поможет: лица из каталога в один ряд, листается вбок, нажатие открывает анкету. Предметов два, если вместе
// они встают в две строки, иначе один. list: null, пока не загрузились. Каталог пуст: вместо лиц плашка запуска
// «Ищем первых наставников», она сама зовёт заполнить анкету, и строка «Разместить анкету» под ней не нужна
const faceSubjects = ([a = '', b]) => (b && (a + b).length <= 32 ? `${a}, ${b}` : a);
const faceCard = (x) => `<button class="face" data-href="user/${x.user.id}/executor">${listAvatar(x.user, x.league)}<b class="ellipsis">${esc(x.user.name)}</b>${ratingLine(x.rating, 'пока без отзывов')}<span class="subj">${esc(faceSubjects(x.executor.subjects))}</span></button>`;
const homePeople = (list) =>
  list && !list.length
    ? launchCard('executors') || homeProfile()
    : `${homeHead('Кто поможет', { link: 'Смотреть всех', attrs: 'data-href="executors"' })}
      <div class="faces">${list ? list.map(faceCard).join('') : '<div class="face skel"><i></i><i></i><i></i></div>'.repeat(3)}</div>
      ${homeProfile()}`;

// Свой незакрытый запрос. Есть отклики: лица откликнувшихся, сколько откликов и сколько из них новых. Нет: бот напишет.
// Вышел срок: тот же вопрос, что в сообщении бота и на странице запроса, где на него отвечают
const homeRequest = (r) => {
  const late = r.status === 'expired';
  const n = r.responses_count;
  const left = late
    ? '<span class="sub">Как всё сложилось?</span>'
    : n
      ? `<span class="row"><span class="heap" aria-hidden="true">${r.responders.map((u) => avatar(u, 'xs')).join('')}</span><span class="heap-text"><b>${responsesWord(n)}</b>${r.responses_new ? `<span class="new-count">${r.responses_new} ${plural(r.responses_new, 'новый', 'новых', 'новых')}</span>` : ''}</span></span>`
      : '<span class="sub">Бот напишет, когда кто-то откликнется</span>';
  return `<div class="card tap req-card" data-href="request/${r.id}">
    <div class="row between req-top"><span class="ellipsis"><b>${esc(reqKind(r))}</b>${r.subject ? ` · ${esc(r.subject)}` : ''}</span>${late ? '<span class="badge late">Срок вышел</span>' : ''}</div>
    <div class="title">${esc(r.title)}</div>
    <div class="req-facts">${reqFacts(r)}</div>
    <div class="row between req-bottom">${left}${late || n ? `<button class="btn small" data-href="request/${r.id}">${late ? 'Ответить' : 'Выбрать'}</button>` : ''}</div>
  </div>`;
};
const homeRequests = ({ total, items }, tag) =>
  `${homeHead(items.length > 1 ? 'Твои запросы' : 'Твой запрос', { tag, link: total > items.length ? `Все ${total}` : '', attrs: 'data-href="my-requests"' })}
  <div class="list-gap">${items.map(homeRequest).join('')}</div>`;

// Исполнителю: новые запросы по предметам и вузам из анкеты, без тех, на которые он уже откликнулся.
// data-feed открывает «Запросы»: mine с теми же фильтрами, all без них
const homeFeed = ({ total, items }, tag) => {
  const ex = state.me.executor;
  const head = homeHead('Новые запросы', { tag, link: items.length && total > items.length ? (total < 100 ? `Все ${total}` : 'Все') : '', attrs: 'data-feed="mine"' });
  if (items.length) return `${head}<div class="list-gap">${items.map((r) => requestCard({ ...r, customer: null }, { when: r.created_at })).join('')}</div>`;
  return `${head}<div class="card home-quiet"><b>${total ? 'На всех подходящих запросах уже есть твой отклик' : 'По твоим предметам пока тихо'}</b>
    <p class="sub">${ex?.notify_new && !ex.is_hidden ? 'Бот напишет, как только появится новый запрос.' : 'Новые запросы появятся здесь.'}</p>
    <button class="btn small soft" data-feed="all">Показать все запросы</button></div>`;
};

async function renderHome(_, alive) {
  const bind = (root, feed) => {
    bindHrefs(root);
    bindLaunch(root);
    bindRespond(root, feed?.items || []);
    root.querySelectorAll('[data-feed]').forEach((b) => b.addEventListener('click', () => {
      const on = b.dataset.feed === 'mine' ? '1' : '';
      state.feedFilters = { my_subjects: on, my_uni: on };
      state.reqQuery = '';
      go('requests');
    }));
    // Скрыл плашку запуска: на её месте строка «Разместить анкету»
    root.querySelector('[data-launch-x]')?.addEventListener('click', () => router());
  };
  const paint = ({ people, requests, feed }) => {
    const mine = requests.items.length > 0;
    // Верхний блок: сначала то, что ждёт ответа (отклики на свой запрос, вышедший срок), потом новые запросы исполнителю
    const top = [];
    if (mine) top.push((tag) => homeRequests(requests, tag));
    if (feed) top.push((tag) => homeFeed(feed, tag));
    if (mine && feed && !requests.items.some((r) => r.responses_count || r.status === 'expired')) top.reverse();
    const own = top.map((block, i) => block(i ? 'h2' : 'h1')).join('');
    const more = homeHead(mine ? 'Нужно что-то ещё?' : 'Нужна помощь?', feed ? { link: 'Исполнители', attrs: 'data-href="executors"' } : {}) + wantTiles();
    $app.innerHTML = `<div class="home">${
      feed ? own + homeProfile() + more
      : mine ? own + more + homePeople(people)
      : `${homeHead('Что нужно?', { tag: 'h1' })}${wantCards()}<div data-people>${homePeople(people)}</div>`}</div>`;
    bind($app, feed);
  };
  // Новичку ждать нечего: разделы на экране сразу, догружаются только лица. Не загрузились: экран рабочий и без них
  if (!state.me.executor && !state.me.stats.requests) {
    paint({ people: null, requests: { total: 0, items: [] }, feed: null });
    const box = $app.querySelector('[data-people]');
    const fill = (html) => ((box.innerHTML = html), bind(box));
    api('/api/home').then(
      (h) => alive() && (h.feed || h.requests.total ? paint(h) : fill(homePeople(h.people))),
      () => alive() && fill(homeProfile()),
    );
    return;
  }
  const h = await api('/api/home');
  if (alive()) paint(h);
}

// Плавающие кнопки каталога исполнителей и «Запросов» устроены одинаково. Пока своего нет, кнопка создаёт:
// «Заполнить анкету», «Новый запрос». Как только своё появилось, она ведёт к нему: «Моя анкета», «Мои запросы»,
// а новый запрос создаёт отдельный плюсик рядом (анкета одна, ей плюсик не нужен). Новые отклики отмечены
// только в «Откликах», на кнопках точек нет
const fabCreate = (label, href) => `<button class="btn fab" data-href="${href}"><span class="plus">${ICON.plus}</span>${label}</button>`;
const fabMine = (label, icon, href) => `<button class="btn fab mine" data-href="${href}"><span class="ic">${ICON[icon]}</span>${label}</button>`;
const fabs = (...btns) => `<div class="fabs">${btns.join('')}</div>`;
const fabPlus = (href, label) => `<button class="btn fab round" data-href="${href}" aria-label="${label}"><span class="plus">${ICON.plus}</span></button>`;

async function renderRequests(_, alive) {
  const me = state.me;
  const f = state.feedFilters;
  // Быстрые фильтры «Мои предметы» и «Мой вуз» берутся из анкеты исполнителя и стоят у него с первого входа.
  // Выбрал предметы или вузы руками: быстрый фильтр снимается, а в ленте плашки с самими названиями
  const myUnis = myUnisOf(me);
  const myUni = myUnis.join('|');
  const myUniLabel = myUnis.length > 1 ? 'Мои вузы' : 'Мой вуз';
  const inMyUni = myUnis.length > 1 ? 'в твоих вузах' : 'в твоём вузе';
  const mySubjects = me.executor?.subjects || [];
  if (!myUni) f.my_uni = '';
  if (!mySubjects.length) f.my_subjects = '';
  const chipsFor = ['my_subjects', 'my_uni', 'university', 'subject', 'kinds'].filter((k) => f[k]);
  const fields = [
    { key: 'university', title: 'Вузы', any: 'Все вузы', options: me.catalog.universities, quick: { key: 'my_uni', label: myUniLabel, values: () => myUnis } },
    { key: 'subject', title: 'Предметы', any: 'Все предметы', options: me.catalog.subjects, quick: { key: 'my_subjects', label: 'Мои предметы', values: () => mySubjects } },
    { key: 'kinds', title: 'Что нужно', any: 'Любая помощь', kinds: true },
  ];
  // Одна плашка на поле: «Мои предметы», «Матанализ +2», «НИУ ВШЭ +1». Нажал на плашку: открывается этот фильтр,
  // крестик снимает его целиком
  // Длинное название («Финансовый университет при Правительстве РФ») обрезается многоточием, «+2» остаётся видно
  const chipList = fields.map((x) => {
    if (quickOn(x, f)) return { key: x.key, text: x.quick.label };
    const words = filterWords(x, f);
    return words.length ? { key: x.key, text: words[0], more: words.length - 1 } : null;
  }).filter(Boolean);
  $app.innerHTML = `
    <div class="list-head">
    <div class="search"><input type="search" placeholder="Поиск по запросам" value="${esc(state.reqQuery)}" data-q />${filterIcon(chipsFor.length)}</div>
    ${chipList.length ? `<div class="chips scroll">${chipList.map((c) => `<span class="chip on fchip"><button data-open="${c.key}"><span class="t">${esc(c.text)}</span>${c.more ? `<span class="n">+${c.more}</span>` : ''}</button><button class="x" data-clear="${c.key}" aria-label="Убрать фильтр">✕</button></span>`).join('')}</div>` : ''}</div>
    <div data-list class="list-gap">${skeleton()}</div>
    ${me.stats.requests ? fabs(fabMine('Мои запросы', 'doc', 'my-requests'), fabPlus('request/new', 'Новый запрос')) : fabs(fabCreate('Новый запрос', 'request/new'))}`;
  bindHrefs($app.querySelector('.fabs'));
  bindHrefs($app.querySelector('.search'));
  $app.querySelectorAll('[data-clear]').forEach((b) => b.addEventListener('click', () => {
    const x = fields.find((ff) => ff.key === b.dataset.clear);
    f[x.key] = '';
    if (x.quick) f[x.quick.key] = '';
    router();
  }));
  $app.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', () => (haptic('soft'), pickFilter(fields.find((ff) => ff.key === b.dataset.open), f, router))));
  let t;
  $app.querySelector('[data-q]').addEventListener('input', (e) => {
    clearTimeout(t);
    t = setTimeout(() => ((state.reqQuery = e.target.value), load()), 300);
  });
  $app.querySelector('[data-filters]').addEventListener('click', () =>
    filterSheet({
      draft: f,
      top: (d) => (mySubjects.length || myUni) ? `<div class="field"><span>Быстрые фильтры</span><div class="chips quick">${
        myUni ? `<button class="chip${d.my_uni ? ' on' : ''}" data-quick="my_uni">${d.my_uni ? '✓ ' : ''}${myUniLabel}</button>` : ''}${
        mySubjects.length ? `<button class="chip${d.my_subjects ? ' on' : ''}" data-quick="my_subjects">${d.my_subjects ? '✓ ' : ''}Мои предметы</button>` : ''}</div></div>` : '',
      onExtra: (s, d, redraw) => s.querySelectorAll('[data-quick]').forEach((b) => b.addEventListener('click', () => {
        haptic('soft');
        const k = b.dataset.quick;
        d[k] = d[k] ? '' : '1';
        // Включил быстрый фильтр: выбранные руками значения того же поля больше не нужны
        if (d[k]) d[k === 'my_subjects' ? 'subject' : 'university'] = '';
        redraw();
      })),
      fields,
      onApply: (d) => (Object.assign(f, d), router()),
      onReset: () => {
        for (const k of Object.keys(f)) f[k] = '';
        router();
      },
    }),
  );

  async function load() {
    // «Мой вуз» уходит на сервер обычным фильтром по вузу
    const { my_uni: mu, ...rest } = f;
    const qs = new URLSearchParams(Object.entries({ scope: 'feed', ...rest, university: mu ? myUni : f.university, q: state.reqQuery }).filter(([, v]) => v));
    const { items } = await api('/api/requests?' + qs);
    if (!alive()) return;
    const list = $app.querySelector('[data-list]');
    // Своих запросов в ленте нет: они во вкладке «Отклики», в «Мне откликнулись»
    // Плашка запуска стоит первой в ленте, кроме поиска. Пустую ленту она тоже открывает: запросов пока мало
    const launch = state.reqQuery ? '' : launchCard('requests');
    if (items.length) list.innerHTML = launch + items.map((r) => requestCard(r)).join('');
    else if (state.reqQuery || chipsFor.length) {
      // чаще всего мешают фильтры по своему вузу и своим предметам, которые стоят с первого входа
      const onlyDefault = !state.reqQuery && chipsFor.every((k) => k === 'my_uni' || k === 'my_subjects');
      const mineOn = chipsFor.includes('my_subjects');
      const where = [mineOn ? 'по твоим предметам' : '', f.my_uni ? inMyUni : ''].filter(Boolean).join(' ');
      list.innerHTML = launch + emptyState({
        icon: 'inbox', center: true,
        title: !onlyDefault ? 'Ничего не нашлось' : mineOn ? 'По твоим предметам пока тихо' : `${inMyUni[0].toUpperCase() + inMyUni.slice(1)} пока тихо`,
        text: onlyDefault
          ? `Открытых запросов ${where} сейчас нет.${me.executor?.notify_new && mineOn ? ' Бот напишет, как только появится подходящий.' : ''}`
          : 'Попробуй убрать часть фильтров или изменить поиск.',
        actions: [`<button class="btn small" data-reset-all>${onlyDefault ? 'Показать все запросы' : 'Сбросить фильтры'}</button>`],
      });
      list.querySelector('[data-reset-all]').addEventListener('click', () => {
        for (const k of Object.keys(f)) f[k] = '';
        state.reqQuery = '';
        router();
      });
    } else {
      list.innerHTML = launch + emptyState({
        icon: 'inbox', center: true,
        title: 'Открытых запросов пока нет',
        text: me.executor ? 'Бот напишет, когда появится запрос по твоим предметам.' : 'Заполни анкету исполнителя, и бот напишет, когда появится запрос по твоим предметам.',
        actions: me.executor ? [] : ['<button class="btn small" data-href="executor/edit">Заполнить анкету</button>'],
      });
    }
    bindLaunch(list);
    bindHrefs(list);
    bindRespond(list, items);
  }
  await load();
}

// Над откликом в «Откликах»: к какому запросу он пришёл. Цитата, как ответ на сообщение в Telegram: предмет
// или вид помощи и название запроса. Нажатие открывает запрос
const replyQuote = (rq) =>
  `<div class="rq-quote" data-href="request/${rq.id}"><div class="grow"><div class="rq-k">${esc(rq.subject || reqKind(rq))}</div><div class="rq-t">${esc(rq.title)}</div></div>${rq.status === 'expired' ? '<span class="badge late">Срок вышел</span>' : rq.status !== 'open' ? '<span class="badge grey">Закрыт</span>' : ''}<i class="chev-r"></i></div>`;

// Свой отклик в «Моих откликах»: к какому запросу, своё сообщение справа, как исходящее в Telegram, с ценой и
// галочками (✓ отправлен, ✓✓ заказчик видел), внизу кому (заказчик открывается в своей роли) и что с откликом
const myResponseCard = (x) => {
  const c = x.customer;
  const ticks = `<span class="rc-ticks${x.is_seen ? ' seen' : ''}" role="img" aria-label="${x.is_seen ? 'заказчик видел' : 'отправлен'}">${TICKS[x.is_seen ? 'seen' : 'sent']}</span>`;
  const status = x.is_chosen ? '<span class="badge ok">Тебя выбрали</span>'
    : x.request.status === 'expired' ? '<span class="sub nowrap">срок вышел</span>'
    : x.request.status !== 'open' ? '<span class="sub nowrap">запрос закрыт</span>'
    : `<span class="sub nowrap">${x.is_seen ? 'заказчик видел' : 'отправлен'}</span>`;
  return `<div class="card rc rc-mine">
    ${replyQuote(x.request)}
    <div class="rc-bubble out"><div class="rc-text">${esc(x.message)}</div>
      <div class="rc-row"><span class="rc-price"><span>Цена</span><b>${x.price ? `${fmtNum(x.price)}&nbsp;₽` : 'договорная'}</b></span><span class="rc-time">${x.updated_at ? 'изменён ' : ''}${msgTime(x.created_at)}${ticks}</span></div>
    </div>
    <div class="row between req-bottom">
      <div class="row grow rc-to" data-href="user/${c.id}/customer" style="gap:8px">${avatar(c, 'sm')}<span class="ellipsis sub">${esc(c.name)}</span></div>
      ${status}
    </div>
  </div>`;
};

// «Отклики»: сами отклики, как сообщения. «Мне откликнулись»: кто откликнулся, на какой запрос, что написал и за сколько,
// и «Написать». «Мои отклики»: мои отклики на чужие запросы. Свежие сверху, на закрытые запросы внизу (порядок задаёт
// сервер). По запросам те же отклики собраны в «Моих запросах» на вкладке «Запросы»
async function renderMy(_, alive) {
  const seg = state.inboxSeg === 'responded' ? 'responded' : 'incoming';
  const fresh = state.me?.stats?.requests_new || 0;
  // Переключатель в шапке, как поиск в ленте: при прокрутке остаётся сверху на фоне экрана, карточки уходят под него
  $app.innerHTML = `
    <div class="list-head"><div class="seg"><button data-seg="incoming">Мне откликнулись${fresh ? '<span class="new-dot" role="img" aria-label="есть новые отклики"></span>' : ''}</button><button data-seg="responded">Мои отклики</button></div></div>
    <div data-list class="list-gap">${skeleton()}</div>`;
  $app.querySelectorAll('[data-seg]').forEach((b) => {
    b.classList.toggle('on', b.dataset.seg === seg);
    b.addEventListener('click', () => ((state.inboxSeg = b.dataset.seg), set('inboxSeg', b.dataset.seg), router()));
  });
  const list = $app.querySelector('[data-list]');
  if (seg === 'incoming') {
    const { items } = await api('/api/responses/incoming', { fresh: true });
    if (!alive()) return;
    list.innerHTML = items.length
      ? items.map((x) => responseCard(x, { chosen: x.is_chosen, quote: replyQuote(x.request) })).join('')
      : state.me.stats.requests
        ? emptyState({ icon: 'hourglass', color: 'var(--c-sky)', center: true, title: 'Откликов пока нет', text: 'Бот напишет, как только кто-то откликнется на твой запрос.', actions: ['<button class="btn small soft" data-href="my-requests">Мои запросы</button>'] })
        : emptyState({ icon: 'pencil', color: 'var(--c-lime)', center: true, title: 'Здесь будут отклики', text: 'Опиши задачу во вкладке «Запросы», и студенты откликнутся. Это бесплатно.', actions: ['<button class="btn small" data-href="request/new">Создать запрос</button>'] });
    list.querySelectorAll('[data-contact]').forEach((b) => b.addEventListener('click', () => contact(Number(b.dataset.contact), Number(b.closest('[data-req]').dataset.req))));
    // Открыв список, автор увидел новые отклики целиком: сервер записал их в просмотренные, гасим точки.
    // Метки «новый» на карточках остаются, пока он на этом экране
    if (items.some((x) => x.is_new)) {
      for (const k of cache.keys()) if (k === '/api/me' || k === '/api/home' || k.startsWith('/api/requests?')) cache.delete(k);
      if (state.me?.stats) state.me.stats.requests_new = 0;
      $app.querySelector('.seg .new-dot')?.remove();
      paintTabs();
    }
  } else {
    const { items } = await api('/api/responses/mine', { fresh: true });
    if (!alive()) return;
    list.innerHTML = items.length
      ? items.map(myResponseCard).join('')
      : emptyState({ icon: 'chat', center: true, title: 'Откликов пока нет', text: 'Найди в ленте запрос по своему предмету и откликнись: заказчик получит уведомление.', actions: ['<button class="btn small" data-href="requests">Открыть ленту</button>'] });
  }
  bindHrefs(list);
}

// «Мои запросы» с кнопки на вкладке «Запросы»: все свои запросы, и с откликами, и без. Здесь отклики собраны
// по запросам: в карточке цена и число откликов. Только открытые, наверху запрос, на который откликнулись
// последним. Нажатие открывает запрос со всеми откликами, кнопка внизу создаёт новый
async function renderMyRequests(_, alive) {
  $app.innerHTML = `<h1>Мои запросы</h1><div data-list>${skeleton()}</div>${fabs(fabCreate('Новый запрос', 'request/new'))}`;
  bindHrefs($app.querySelector('.fabs'));
  const { items } = await api('/api/requests?scope=inbox', { fresh: true });
  if (!alive()) return;
  const list = $app.querySelector('[data-list]');
  // Здесь просто запросы с числом откликов: новые отклики отмечены только в «Откликах», без точек и обводки
  const card = (r) => requestCard({ ...r, responses_new: 0 }, { showCustomer: false, when: r.last_response_at || r.created_at });
  // Открытые и со сроком вышедшим (их надо продлить или закрыть): закрытые с выбранным исполнителем лежат в профиле, в архиве «N запросов закрыто»
  const open = items.filter((r) => r.status !== 'closed');
  list.innerHTML = open.length
    ? `<div class="list-gap">${open.map(card).join('')}</div>`
    : emptyState({ icon: 'pencil', color: 'var(--c-lime)', center: true, title: items.length ? 'Открытых запросов нет' : 'Запросов пока нет', text: 'Опиши задачу, и студенты, которые разбираются в предмете, откликнутся. Это бесплатно.', actions: ['<button class="btn small" data-href="request/new">Создать запрос</button>'] });
  bindHrefs(list);
}

// «Моя анкета» с «Главной» и с кнопки в каталоге: всё про свою анкету в одном месте. Как её видят заказчики
// в каталоге, продвижение в топ за звёзды, новые запросы от бота, правка и «Скрыть из каталога».
// В профиле от исполнителя остались только рейтинг, лига и отзывы
async function renderMyExecutor(_, alive) {
  const me = await loadMe();
  if (!alive()) return;
  const ex = me.executor;
  if (!ex) return history.replaceState(null, '', '#executor/edit'), router();
  const u = me.user;
  const p = me.config.prices;
  const promo = ex.is_hidden
    ? `<b>Анкета скрыта</b><p class="sub" style="margin:6px 0 12px">Её нет в каталоге, и новые запросы не приходят. Откликаться на запросы можно.</p>
       <button class="btn block" data-hide="0">Вернуть в каталог</button>`
    : `<div class="row between"><b>${ex.is_bumped ? 'Анкета в топе' : 'Подними анкету в топ'}</b>${ex.is_bumped ? '' : `<span class="badge top">${ICON.flame}от ${fmtNum(p.bumpMinStars)} ⭐</span>`}</div>
       ${ex.is_bumped ? promoPlate(ex.bump_stars, ex.bumped_until, ex.bump_rank) : `<p class="sub" style="margin:6px 0 12px">Анкета видна заказчикам бесплатно. Подними её в топ, чтобы показываться выше. Это аукцион: чья ставка больше, тот и выше.</p>`}
       <button class="btn block ${ex.is_bumped ? 'soft' : ''}" data-buy="bump">${ICON.flame}${ex.is_bumped ? 'Поднять ставку' : 'Поднять в топ'}</button>`;
  $app.innerHTML = `<h1>Моя анкета</h1>
    <div class="row between my-ex-label"><span class="sub">Так её видят заказчики</span>${ex.is_hidden ? '<span class="badge grey">Скрыта</span>' : '<span class="badge ok">В каталоге</span>'}</div>
    ${executorCard({ user: u, executor: ex, rating: me.ratings.executor, league: me.league }, { preview: true })}
    <div class="card" style="margin-top:12px">${promo}</div>
    <label class="card switch notify-card${ex.is_hidden ? ' off' : ''}"><span class="grow"><b>Присылать новые запросы</b><span class="sub">${ex.is_hidden ? 'на паузе, пока анкета скрыта' : `по твоим предметам${unisOf(ex).length ? ` в ${esc(unisText(ex))}` : ''}`}</span></span><input type="checkbox" data-notify ${ex.notify_new ? 'checked' : ''} ${ex.is_hidden ? 'disabled' : ''} /></label>
    <div class="stack" style="margin-top:12px">
      <button class="btn block outline" data-href="executor/edit">${ICON.pencil}Редактировать анкету</button>
      ${ex.is_hidden ? '' : '<button class="btn block soft" data-hide="1">Скрыть из каталога</button>'}
    </div>`;
  bindHrefs();
  $app.querySelector('[data-buy]')?.addEventListener('click', () => bidSheet('bump'));
  $app.querySelector('[data-notify]')?.addEventListener('change', async (e) => {
    const on = e.target.checked;
    haptic(on ? 'medium' : 'soft');
    try {
      await api('/api/executor/notify', { method: 'PUT', body: { on } });
      toast(on ? 'Бот пришлёт новые запросы по твоим предметам' : 'Новые запросы больше не придут');
      loadMe(true);
    } catch (err) {
      e.target.checked = !on;
      toast(err.message);
    }
  });
  $app.querySelectorAll('[data-hide]').forEach((btn) => btn.addEventListener('click', async () => {
    const hidden = btn.dataset.hide === '1';
    btn.disabled = true;
    try {
      await api('/api/executor/visibility', { method: 'PUT', body: { hidden } });
      toast(hidden ? 'Анкета скрыта из каталога' : 'Анкета снова в каталоге');
      router();
    } catch (err) {
      btn.disabled = false;
      // Вернуть в каталог значит опубликовать: с закрытой личкой сначала инструкция, потом возвращаем сами
      if (!chatGate(err, 'Анкету', () => $app.querySelector('[data-hide="0"]')?.click())) toast(err.message);
    }
  }));
}

// section: раздел, выбранный на «Главной». Тогда в форме виден только он, а остальные открывает «Другой раздел»
async function renderRequestForm([, editId] = [], alive = () => true, section = '') {
  const me = state.me;
  // Новый запрос с закрытой личкой не заполнить: сначала шторка с инструкцией, форма откроется после исправления
  if (!editId && !(await openChatFirst('Запрос', 'Новый запрос', alive))) return;
  const d = { category: '', title: '', description: '', subject: '', work_type: '', university: '', deadline: '', budget: '' };
  if (editId) {
    const data = await api('/api/requests/' + editId);
    if (!alive()) return;
    if (!data.is_owner) return go('request/' + editId);
    const r = data.request;
    Object.assign(d, { category: r.category, title: r.title, description: r.description, subject: r.subject, work_type: r.work_type, university: r.university, deadline: r.deadline, budget: r.budget ?? '' });
    d.deadlineDate = fromIso(r.deadline_date);
    d.expired = r.status === 'expired';
  }
  let only = me.catalog.categories.some((c) => c.id === section);
  if (only) d.category = section;
  let need = ''; // нажали «Опубликовать», а поле не заполнено: 'kind' (раздел и вид работы) или 'date' (срок). Оно подсвечено
  // Раздел раскрывается на месте: внутри его виды работ, нужен один. Вид работы, вписанный своими словами ещё
  // до появления разделов, стоит последней плашкой, пока его не сменили
  const catCard = (c) => {
    const on = d.category === c.id;
    const kinds = [...kindsOf(c), ...ownKinds(d.work_type ? [d.work_type] : [])];
    return `<div class="cat${on ? ' on' : ''}${need === 'kind' && (on || !d.category) ? ' need' : ''}">
        <button class="cat-head" data-cat="${c.id}"><b>${esc(c.title)}</b><span class="sub">${esc(c.ask[0].toUpperCase() + c.ask.slice(1))}${on ? '' : `: ${esc(c.hint)}`}</span></button>
        ${on ? `<div class="chips">${kinds.map((v) => `<button class="chip${d.work_type === v ? ' on' : ''}" data-kind="${esc(v)}">${esc(kindText(v))}</button>`).join('')}</div>` : ''}
      </div>`;
  };
  const draw = () => {
    const example = me.catalog.categories.find((c) => c.id === d.category)?.example || 'разобрать билеты по матану';
    $app.innerHTML = `<h1>${editId ? 'Редактировать запрос' : 'Новый запрос'}</h1>
      ${only ? '<div class="field-head"><span>Что нужно</span><button data-all-cats>Другой раздел</button></div>' : '<label class="field"><span>Что нужно</span></label>'}
      <div class="cat-grid" style="margin-bottom:14px">${me.catalog.categories.filter((c) => !only || c.id === d.category).map(catCard).join('')}</div>
      <label class="field"><span>Коротко о задаче</span><input type="text" data-k="title" maxlength="120" placeholder="${isOther(d.work_type) ? 'Напиши, что именно нужно' : `Например: ${esc(example)}`}" value="${esc(d.title)}" /></label>
      <label class="field"><span>Предмет</span><button class="picker" data-pick="subject"><span class="val ${d.subject ? '' : 'ph'}">${esc(d.subject || 'Выбери предмет')}</span>${CHEV}</button></label>
      <label class="field"><span>Вуз (необязательно)</span><button class="picker" data-pick="university"><span class="val ${d.university ? '' : 'ph'}">${esc(d.university || 'Любой вуз')}</span>${CHEV}</button>
        <div class="field-hint" style="margin:7px 4px 0">${d.university ? 'Бот сразу напишет исполнителям из этого вуза, а в ленте запрос увидят все.' : 'Без вуза бот напишет всем исполнителям по этому предмету.'}</div></label>
      <label class="field"><span>Подробности</span><textarea data-k="description" maxlength="3000" placeholder="Тема, преподаватель, требования, что уже есть">${esc(d.description)}</textarea></label>
      <div class="row"><label class="field grow${need === 'date' ? ' need' : ''}"><span>Срок <span class="req-star">*</span></span><button class="picker" data-date><span class="val ${d.deadlineDate ? '' : 'ph'}">${esc(d.deadlineDate ? fmtDay(d.deadlineDate) : 'Выбери дату')}</span><svg class="cal-ic" viewBox="0 0 24 24"><rect x="3.5" y="5" width="17" height="15" rx="4"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg></button></label>
      <label class="field grow"><span>Бюджет, ₽</span><input type="number" inputmode="numeric" data-k="budget" min="0" placeholder="договорная" value="${esc(d.budget)}" /></label></div>
      <p class="sub">${editId && d.expired
        ? 'Срок вышел, и запрос скрыт из ленты. Выбери новую дату, и он вернётся в ленту.'
        : 'До этой даты запрос будет в ленте. Потом он уйдёт из ленты сам, а бот один раз спросит, нужен ли он ещё.'}</p>
      ${editId ? '<p class="sub">Исполнители, которые уже откликнулись, увидят обновлённый запрос.</p>' : '<p class="sub">Запрос увидят исполнители, они откликнутся, а ты выберешь, кому написать. Платформа не берёт комиссию.</p>'}
      <button class="btn block" data-save>${editId ? 'Сохранить' : 'Опубликовать'}</button>`;
    $app.querySelectorAll('[data-k]').forEach((i) => i.addEventListener('input', () => (d[i.dataset.k] = i.value)));
    $app.querySelector('[data-all-cats]')?.addEventListener('click', () => (haptic('soft'), (only = false), draw()));
    $app.querySelectorAll('[data-cat]').forEach((b) => b.addEventListener('click', () => {
      if (d.category === b.dataset.cat) return;
      haptic('soft');
      // Другой раздел: вид работы из прежнего сюда не относится
      (d.category = b.dataset.cat), (d.work_type = ''), (need = '');
      draw();
    }));
    $app.querySelectorAll('[data-kind]').forEach((b) => b.addEventListener('click', () => (haptic('soft'), (d.work_type = b.dataset.kind), (need = ''), draw())));
    $app.querySelector('[data-date]').addEventListener('click', (e) => {
      e.preventDefault();
      pickDate({ selected: d.deadlineDate, required: true, onDone: (dt) => ((d.deadlineDate = dt), (need = ''), draw()) });
    });
    $app.querySelectorAll('[data-pick]').forEach((b) =>
      b.addEventListener('click', (e) => {
        e.preventDefault();
        const k = b.dataset.pick;
        const opts = { subject: me.catalog.subjects, university: me.catalog.universities }[k];
        pickFrom({ title: { subject: 'Предмет', university: 'Вуз' }[k], options: opts, selected: d[k], allowNone: k !== 'subject', ...(k === 'university' ? { noneLabel: 'Любой вуз' } : {}), onDone: (v) => ((d[k] = v), draw()) });
      }),
    );
    $app.querySelector('[data-save]').addEventListener('click', (e) => save(e.currentTarget));
  };
  const ask = (field, text) => {
    need = field;
    draw();
    $app.querySelector('.need')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    toast(text);
  };
  // Закрытая личка: публикацию не пускает сервер, тогда инструкция, а как личка откроется, публикуем снова сами
  const save = async (btn) => {
    if (!d.category) return ask('kind', 'Выбери, что нужно');
    if (!d.work_type) return ask('kind', 'Выбери вид работы');
    if (!d.title.trim()) return toast('Опиши задачу коротко');
    if (!d.subject) return toast('Выбери предмет');
    // Срок обязателен. У старого запроса с прошедшим сроком дату можно не трогать: сервер оставит прежнюю
    if (!d.deadlineDate) return ask('date', 'Выбери срок: до какого числа нужна помощь');
    btn.disabled = true;
    try {
      const { deadlineDate, expired, deadline, ...body } = d;
      body.deadline_date = isoDay(deadlineDate);
      if (editId) {
        await api('/api/requests/' + editId, { method: 'PUT', body });
        tg?.HapticFeedback?.notificationOccurred?.('success');
        toast('Запрос сохранён');
        history.replaceState(null, '', '#request/' + editId);
        return router();
      }
      const { id } = await api('/api/requests', { method: 'POST', body });
      tg?.HapticFeedback?.notificationOccurred?.('success');
      state.justPublished = id; // на странице запроса шторка «Запрос опубликован» сразу предложит поднять его в топ
      history.replaceState(null, '', '#request/' + id);
      router();
    } catch (err) {
      btn.disabled = false;
      if (!chatGate(err, 'Запрос', () => save($app.querySelector('[data-save]') || btn))) toast(err.message);
    }
  };
  draw();
}

// Время в углу пузыря, как в Telegram: сегодня «14:32», вчера «вчера, 14:32», раньше «16 дек, 14:32»
const msgTime = (ts) => {
  const d = new Date(ts * 1000);
  const hm = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  const today = new Date().setHours(0, 0, 0, 0);
  if (d >= today) return hm;
  if (d >= today - 864e5) return `вчера, ${hm}`;
  const day = new Date(today).getFullYear() === d.getFullYear() ? d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' }).replace('.', '') : d.toLocaleDateString('ru-RU');
  return `${day}, ${hm}`;
};
// Галочки у своего отклика, как у сообщения в Telegram: одна, пока заказчик не открывал запрос, две, когда открыл
const TICKS = {
  sent: '<svg viewBox="0 0 16 11"><path d="m1.6 5.9 3.2 3.2 6.4-7"/></svg>',
  seen: '<svg viewBox="0 0 16 11"><path d="m1.2 5.9 3.2 3.2 6.4-7M8.3 8.6l.5.5 6.4-7"/></svg>',
};

// Отклик как сообщение в Telegram. Шапка автора (аватар, имя, «Топ», лига, рейтинг, вуз) открывает его профиль,
// под ней пузырь с его словами и временем, плашка с ценой и кнопки. Карточка одна на обе стороны: заказчик
// видит «Написать», а автор у своего отклика «Редактировать» и «Отозвать» и галочки: ✓ отправлен, ✓✓ заказчик видел
// quote: в «Откликах» над карточкой цитата, к какому запросу пришёл отклик (replyQuote)
const responseCard = (x, { mine = false, chosen = false, open = true, quote = '' } = {}) => {
  const e = x.executor;
  const p = e.profile || {};
  const ticks = mine ? `<span class="rc-ticks${x.is_seen ? ' seen' : ''}" role="img" aria-label="${x.is_seen ? 'заказчик видел' : 'отправлен'}">${TICKS[x.is_seen ? 'seen' : 'sent']}</span>` : '';
  const time = `${x.updated_at ? 'изменён ' : ''}${msgTime(x.created_at)}`;
  const actions = mine
    ? (open ? `<button class="btn small soft grow" data-edit-resp>${ICON.pencil}Редактировать</button>` : '') + (chosen ? '' : `<button class="btn small outline${open ? '' : ' grow'}" data-del-resp>Отозвать</button>`)
    : `<button class="btn small grow" data-contact="${e.id}">${ICON.send}<span>Написать<span class="hide-xs"> в Telegram</span></span></button>`;
  return `<div class="card rc${x.is_new ? ' is-new' : ''}"${x.request ? ` data-req="${x.request.id}"` : ''}>${quote}
    <div class="ex-head rc-head" data-href="user/${e.id}/executor">${listAvatar(e, e.league)}
      <div class="grow">
        <div class="ex-name"><span class="ex-nm">${esc(e.name)}</span>${mine ? '<span class="me">это ты</span>' : ''}${x.is_new ? '<span class="badge new">новый</span>' : ''}${chosen ? '<span class="badge ok">выбран</span>' : ''}</div>
        <div class="ex-meta">${p.is_bumped ? `<span class="badge top">${ICON.flame}Топ</span>` : ''}${leagueTag(e.league)}${ratingLine(e.rating)}${unisOf(p).length ? `<span class="sub uni-line rc-uni">${unisShort(p)}</span>` : ''}</div>
      </div><i class="chev-r"></i>
    </div>
    <div class="rc-bubble"><div class="rc-text">${esc(x.message)}</div>
      <div class="rc-row"><span class="rc-price"><span>Цена</span><b>${x.price ? `${fmtNum(x.price)}&nbsp;₽` : 'договорная'}</b></span><span class="rc-time">${time}${ticks}</span></div>
    </div>
    ${actions ? `<div class="rc-actions">${actions}</div>` : ''}
  </div>`;
};

// Без анкеты исполнителя откликнуться нельзя: вместо формы подсказка. На странице запроса и в шторке отклика
const NEED_PROFILE = '<div class="card"><b>Чтобы откликнуться, заполни анкету исполнителя</b><p class="sub">Вуз, предметы и пару слов о себе. Это минута.</p><button class="btn block" data-href="executor/edit">Заполнить анкету</button></div>';

// Отклик в отдельной шторке: её открывает «Откликнуться» в ленте и на странице запроса, а «Редактировать» у своего
// отклика открывает её же с его текстом и ценой (mine). Сверху цитатой запрос, на который отвечаешь, как над откликом
// в «Откликах», ниже только сообщение заказчику, цена и кнопка: искать форму глазами на странице больше не нужно.
// Написанное, но не отправленное лежит в черновике: закрыл шторку нечаянно, открыл снова, и текст на месте.
// onDone: отклик отправлен или сохранён
const respDrafts = new Map();
function responseSheet(r, { mine = null, onDone } = {}) {
  const quote = `<div class="rq-quote static"><div class="grow"><div class="rq-k">${esc(r.subject || reqKind(r))}</div><div class="rq-t">${esc(r.title)}</div></div></div>`;
  if (!mine && !state.me.executor) return openSheet('Отклик на запрос', quote + NEED_PROFILE, (s) => bindHrefs(s));
  const draft = respDrafts.get(r.id) || { message: mine?.message || '', price: mine?.price ?? '' };
  openSheet(
    mine ? 'Изменить отклик' : 'Отклик на запрос',
    `${quote}
     <label class="field"><span>Сообщение заказчику</span><textarea data-msg maxlength="1000" placeholder="Как поможешь, когда сможешь, был ли у тебя этот преподаватель">${esc(draft.message)}</textarea></label>
     <label class="field"><span>Твоя цена, ₽ (необязательно)</span><input type="number" inputmode="numeric" data-price min="0" value="${esc(draft.price)}" placeholder="${r.budget ? 'бюджет до ' + fmtNum(r.budget) : 'по договорённости'}" /></label>
     <button class="btn block" data-send>${mine ? 'Сохранить' : 'Отправить отклик'}</button>`,
    (s) => {
      const msg = s.querySelector('[data-msg]');
      const price = s.querySelector('[data-price]');
      const send = s.querySelector('[data-send]');
      s.addEventListener('input', () => respDrafts.set(r.id, { message: msg.value, price: price.value }));
      // На компьютере курсор сразу в поле. На телефоне клавиатура закрыла бы полшторки, а поле и так на виду
      if (matchMedia('(pointer: fine)').matches) msg.focus();
      send.addEventListener('click', async () => {
        const message = msg.value.trim();
        if (!message) return (toast('Напиши пару слов заказчику'), msg.focus());
        send.disabled = true;
        try {
          await api(`/api/requests/${r.id}/responses`, { method: mine ? 'PUT' : 'POST', body: { message, price: price.value } });
        } catch (err) {
          send.disabled = false;
          return toast(err.message);
        }
        respDrafts.delete(r.id);
        // Пока отклик уходил, шторку могли закрыть и открыть другую: её не трогаем
        if (s.isConnected) closeSheet();
        tg?.HapticFeedback?.notificationOccurred?.('success');
        toast(mine ? 'Отклик изменён' : 'Отклик отправлен');
        onDone?.();
      });
    },
  );
}

async function renderRequest([, id, writeTo, respondNow], alive) {
  const data = await api('/api/requests/' + id);
  if (!alive()) return;
  const r = data.request;
  const fact = (k, v) => `<div class="fact"><span>${k}</span><b>${v}</b></div>`;
  const expired = r.status === 'expired';
  const statusBadge = r.status === 'open' ? '<span class="badge ok">Открыт</span>' : expired ? '<span class="badge late">Срок вышел</span>' : '<span class="badge grey">Закрыт</span>';
  const deadlineFact = r.deadline_date
    ? `${esc(dayMonth(fromIso(r.deadline_date)))}${expired ? `<span class="late-note">${lateText(r)}</span>` : ''}`
    : r.deadline ? esc(fmtDeadline(r.deadline)) : 'без срока';
  // Свой запрос со вышедшим сроком: плашка с тремя ответами, как в сообщении бота
  const latePlate = data.is_owner && expired ? `<div class="card late-plate">
      <div class="head"><span class="ic">${ICON.calendar}</span><div><b>Запрос скрыт из ленты</b><div class="sub">Срок вышел, новые исполнители его не видят. Как всё сложилось?</div></div></div>
      <div class="acts"><button class="btn" data-close-req>🤝 Договорились</button><button class="btn soft" data-extend>Перенести срок</button><button class="btn outline" data-not-needed>Не нужен</button></div>
    </div>` : '';
  const info = `${latePlate}<div class="card req-info">
      <div class="row between"><span class="badge">${esc(catTitle(r.category))}</span>${statusBadge}</div>
      <div class="title">${esc(r.title)}</div>
      <div class="chips">${[r.subject, isOther(r.work_type) ? '' : r.work_type].filter(Boolean).map((x) => `<span class="chip accent">${esc(x)}</span>`).join('')}</div>
      ${r.description ? `<div class="req-desc">${esc(r.description)}</div>` : ''}
      <div class="facts">${fact('Бюджет', r.budget ? `до&nbsp;${fmtNum(r.budget)}&nbsp;₽` : 'договорной')}${fact('Срок', deadlineFact)}</div>
      <div class="foot">${[r.university || 'Любой вуз', 'опубликован ' + ago(r.created_at), r.updated_at ? 'изменён ' + ago(r.updated_at) : ''].filter(Boolean).map(esc).join(' · ')}</div>
      ${data.is_owner ? `<div class="req-actions">
        <button class="btn small soft" data-href="request/${r.id}/edit">${ICON.pencil}Редактировать</button>
        ${r.status === 'open' ? '<button class="btn small outline" data-close-req>Закрыть запрос</button>' : expired ? '' : '<button class="btn small soft" data-reopen>Открыть снова</button>'}
      </div>` : ''}
    </div>`;

  if (data.is_owner) {
    const resp = data.responses;
    // Открыв запрос, автор увидел новые отклики: метки в профиле, в ленте и в «Моих» должны пропасть
    const seen = resp.filter((x) => x.is_new).length;
    if (seen) {
      for (const k of cache.keys()) if (k === '/api/me' || k === '/api/home' || k.startsWith('/api/requests?') || k.startsWith('/api/responses')) cache.delete(k);
      if (state.me?.stats) state.me.stats.requests_new = Math.max(0, (state.me.stats.requests_new || 0) - seen);
      paintTabs();
    }
    $app.innerHTML = `${info}
      <h2>Отклики${resp.length ? `<span class="n">${resp.length}</span>` : ''}</h2>
      <div class="list-gap">${
        resp.length
          ? resp.map((x) => responseCard(x, { chosen: data.chosen_executor_id === x.executor.id })).join('')
          : emptyState({ icon: 'hourglass', color: 'var(--c-sky)', title: 'Откликов пока нет', text: 'Бот напишет, как только кто-то откликнется.' })
      }</div>
      ${r.status === 'open' ? `<div class="card" style="margin-top:16px">
        <b>${r.is_bumped ? 'Запрос в топе' : 'Нужно быстрее?'}</b>
        ${r.is_bumped ? `<div>${promoPlate(r.bump_stars, r.bumped_until, r.bump_rank)}</div>` : `<p class="sub" style="margin:6px 0 10px">Подними запрос в топ ленты, и его увидит больше исполнителей. Это аукцион: ставка от ${fmtNum(state.me.config.prices.bumpMinStars)} ⭐, чья ставка больше, тот и выше. Публикация остаётся бесплатной.</p>`}
        <button class="btn block ${r.is_bumped ? 'soft' : ''}" data-bump-req>${ICON.flame}${r.is_bumped ? 'Поднять ставку' : 'Поднять в топ'}</button>
      </div>` : ''}`;
    $app.querySelectorAll('[data-contact]').forEach((b) => b.addEventListener('click', () => contact(Number(b.dataset.contact), r.id)));
    $app.querySelector('[data-bump-req]')?.addEventListener('click', () => bidSheet('request_bump', { request_id: r.id }));
    if (state.justPublished === r.id) {
      state.justPublished = null;
      if (r.status === 'open' && !r.is_bumped) publishedSheet(r);
      else toast('Запрос опубликован');
    }
    // Открыть снова значит опубликовать: с закрытой личкой сначала инструкция, потом открываем сами.
    // Если срок уже прошёл, сначала календарь: без нового срока запрос не открыть
    const reopenWith = async (date) => {
      try {
        await api(`/api/requests/${r.id}/reopen`, { method: 'POST', body: date ? { deadline_date: isoDay(date) } : {} });
        router();
      } catch (err) {
        if (err.code === 'deadline_required') pickDate({ required: true, onDone: (dt) => dt && reopenWith(dt) });
        else if (!chatGate(err, 'Запрос', () => reopenWith(date))) toast(err.message);
      }
    };
    $app.querySelector('[data-reopen]')?.addEventListener('click', () => reopenWith(null));
    // Плашка «Срок вышел»: перенести срок (запрос вернётся в ленту) или закрыть без выбора
    const extendTo = async (dt) => {
      try {
        await api(`/api/requests/${r.id}/extend`, { method: 'POST', body: { deadline_date: isoDay(dt) } });
        tg?.HapticFeedback?.notificationOccurred?.('success');
        toast(`Новый срок: ${dayMonth(dt)}. Запрос снова в ленте`);
        router();
      } catch (err) {
        if (!chatGate(err, 'Запрос', () => extendTo(dt))) toast(err.message);
      }
    };
    $app.querySelector('[data-extend]')?.addEventListener('click', () => pickDate({ required: true, onDone: (dt) => dt && extendTo(dt) }));
    $app.querySelector('[data-not-needed]')?.addEventListener('click', async (e) => {
      e.currentTarget.disabled = true;
      await api(`/api/requests/${r.id}/close`, { method: 'POST', body: { executor_id: null } });
      toast('Запрос закрыт');
      router();
    });
    $app.querySelector('[data-close-req]')?.addEventListener('click', () => {
      const opts = resp.map((x) => x.executor);
      openSheet(
        'Закрыть запрос',
        `<p class="sub">Кто помог с задачей? Исполнитель получит уведомление, и вы сможете оценить друг друга.</p>
         <div class="opt-list">${opts.map((u) => `<button data-u="${u.id}"><span class="row">${avatar(u)}<span>${esc(u.name)}</span></span>${CHEV}</button>`).join('')}
         <button data-u=""><span>Никто, просто закрыть</span>${CHEV}</button></div>`,
        (s) =>
          s.querySelectorAll('[data-u]').forEach((b) =>
            b.addEventListener('click', async () => {
              const uid = b.dataset.u ? Number(b.dataset.u) : null;
              await api(`/api/requests/${r.id}/close`, { method: 'POST', body: { executor_id: uid } });
              closeSheet();
              if (uid) {
                const u = opts.find((o) => o.id === uid);
                reviewSheet({ target: u, role: 'executor', onDone: router });
                router();
              } else router();
            }),
          ),
      );
    });
    // Метка «новый» видна, пока автор на этом экране. Сервер уже записал отклики в просмотренные, но экран
    // ещё 20 секунд берёт данные из кэша: снимаем метку и там, иначе при повторном открытии она вернётся
    if (seen) for (const x of resp) x.is_new = false;
    // Пришли по «Написать» из сообщения бота: сразу открываем чат, как кнопка на карточке отклика.
    // Адрес без /write, чтобы чат не открылся снова, когда человек вернётся в приложение
    if (writeTo) {
      history.replaceState(null, '', '#request/' + r.id);
      if (resp.some((x) => x.executor.id === Number(writeTo))) contact(Number(writeTo), r.id);
      else toast('Этот отклик уже отозван');
    }
    bindHrefs();
    return;
  }

  // Смотрит исполнитель
  const c = r.customer;
  let action;
  if (data.my_response) {
    // Свой отклик той же карточкой, какой его видит заказчик, только вместо «Написать» правка и отзыв
    const mr = data.my_response;
    const chosen = data.chosen_executor_id === state.me.user.id;
    action = `<h2>Твой отклик</h2>${responseCard(mr, { mine: true, chosen, open: r.status === 'open' })}
      <p class="sub rc-hint">${chosen ? 'Заказчик выбрал тебя исполнителем. Договоритесь о деталях в личке.' : `${mr.is_seen ? 'Заказчик видел отклик.' : 'Заказчик получил уведомление.'} Если он напишет, ответь ему в личке, или напиши первым.`}</p>
      <button class="btn block soft" data-contact>${ICON.send}Написать заказчику</button>`;
  } else if (r.status === 'expired') {
    action = emptyState({ icon: 'hourglass', color: 'var(--c-yellow)', title: 'Срок вышел', text: 'Запрос убран из ленты. Если заказчик перенесёт срок, он появится снова.', actions: ['<button class="btn small soft" data-href="requests">К ленте запросов</button>'] });
  } else if (r.status !== 'open') {
    action = emptyState({ icon: 'lock', color: 'var(--c-sky)', title: 'Запрос закрыт', text: 'Заказчик уже нашёл помощь или снял запрос.', actions: ['<button class="btn small soft" data-href="requests">К ленте запросов</button>'] });
  } else if (!data.has_executor_profile) {
    action = NEED_PROFILE;
  } else {
    // Форма отклика в шторке, как из ленты: на странице одна кнопка
    action = '<button class="btn block" data-respond>Откликнуться</button>';
  }
  // Кто выложил запрос: имя, под ним одной строкой статус со значком и рейтинг, как лига и рейтинг в карточке исполнителя
  $app.innerHTML = `${info}
    <div class="card tap" data-href="user/${c.id}/customer" style="margin-top:10px"><div class="row">${avatar(c)}<div class="grow"><div class="title ellipsis">${esc(c.name)}</div><div class="ex-meta">${clTag(c.level)}${ratingLine(c.rating, 'отзывов пока нет')}</div></div><span class="chev-r"></span></div></div>
    <div style="margin-top:12px">${action}</div>`;
  $app.querySelector('[data-contact]')?.addEventListener('click', () => contact(c.id, r.id));
  // «Откликнуться» и «Редактировать» открывают одну и ту же шторку. Отправил или сохранил: страница рисуется
  // заново, и на ней уже карточка твоего отклика
  $app.querySelector('[data-respond]')?.addEventListener('click', () => (haptic('soft'), responseSheet(r, { onDone: router })));
  $app.querySelector('[data-edit-resp]')?.addEventListener('click', () => (haptic('soft'), responseSheet(r, { mine: data.my_response, onDone: router })));
  // Отозвать отклик: сначала шторка с подтверждением, чтобы не удалить случайно
  $app.querySelector('[data-del-resp]')?.addEventListener('click', () =>
    openSheet(
      'Отозвать отклик?',
      `<p class="sub">Заказчик больше не увидит твой отклик. Если передумаешь, откликнешься заново, пока запрос открыт.</p>
       <div class="row" style="margin-top:14px"><button class="btn soft grow" data-no>Оставить</button><button class="btn grow" data-yes>Отозвать</button></div>`,
      (sh) => {
        sh.querySelector('[data-no]').addEventListener('click', closeSheet);
        sh.querySelector('[data-yes]').addEventListener('click', async (e) => {
          e.target.disabled = true;
          try {
            await api(`/api/requests/${r.id}/responses`, { method: 'DELETE' });
            for (const k of cache.keys()) if (k.startsWith('/api/requests')) cache.delete(k);
            closeSheet();
            toast('Отклик отозван');
            router();
          } catch (err) {
            e.target.disabled = false;
            toast(err.message);
          }
        });
      },
    ),
  );
  // Старая ссылка …/respond: страница запроса и сразу поверх шторка отклика, если откликнуться можно.
  // Адрес без /respond, чтобы при возврате страница открылась как обычно
  if (respondNow) {
    history.replaceState(null, '', '#request/' + r.id);
    if ($app.querySelector('[data-respond]')) responseSheet(r, { onDone: router });
  }
  bindHrefs();
}

// Карточка исполнителя: имя, а справа в углу «Топ», если анкета поднята. Лига и рейтинг строкой ниже во всю
// ширину. Имя и строка с лигой всегда в одну строку: длинное обрезается многоточием. Цена и «Написать» внизу.
// Своя анкета стоит в общем списке на своём месте, с пометкой «это ты»
// preview: своя анкета на экране «Моя анкета», как её видят заказчики: внизу только цена, кнопки ниже карточки
const executorCard = (x, { preview = false } = {}) => {
  const ex = x.executor;
  const mine = x.user.id === state.me.user.id;
  const subj = ex.subjects.slice(0, 5).map((s) => `<span class="chip">${esc(s)}</span>`).join('') + (ex.subjects.length > 5 ? `<span class="chip">+${ex.subjects.length - 5}</span>` : '');
  return `
  <div class="card tap ex-card" data-href="user/${x.user.id}/executor">
    <div class="ex-head">${listAvatar(x.user, x.league)}
      <div class="grow">
        <div class="ex-title"><div class="ex-name"><span class="ex-nm">${esc(x.user.name)}</span>${mine ? '<span class="me">это ты</span>' : ''}</div>${ex.is_bumped ? `<span class="badge top">${ICON.flame}Топ</span>` : ''}</div>
        <div class="ex-meta">${ex.is_hidden ? '<span class="badge grey">скрыта</span>' : ''}${leagueTag(x.league)}${ratingLine(x.rating, '')}</div>
      </div>
    </div>
    <div class="ex-uni" title="${esc(unisOf(ex).join(', '))}">${ICON.uni}${unisShort(ex)}</div>
    <div class="chips">${subj}</div>
    ${ex.about ? `<div class="ex-about">${esc(ex.about)}</div>` : ''}
    <div class="ex-foot">
      <span class="ex-price">${ex.price_from ? `от <b>${fmtNum(ex.price_from)} ₽</b>` : 'цена договорная'}</span>
      ${preview ? '' : mine ? '<button class="btn small soft" data-href="executor">Моя анкета</button>' : `<button class="btn small" data-contact="${x.user.id}">${ICON.send}Написать</button>`}
    </div>
  </div>`;
};

async function renderExecutors(_, alive) {
  const me = state.me;
  const f = state.execFilters;
  const active = ['university', 'subject', 'kinds', 'min_rating'].filter((k) => f[k]).length;
  const kinds = kindWords(splitMulti(f.kinds));
  $app.innerHTML = `
    <div class="list-head">
    <div class="search"><input type="search" placeholder="Поиск по имени, предмету" value="${esc(state.execQuery)}" data-q />
    <button class="icon-btn" data-filters><svg viewBox="0 0 24 24"><path d="M4 6h16M7 12h10M10 18h4"/></svg>${active ? '<span class="dot"></span>' : ''}</button></div>
    ${active ? `<div class="chips scroll">${['university', 'subject'].filter((k) => f[k]).map((k) => `<button class="chip on" data-clear="${k}"><span class="t">${esc(f[k])}</span> ✕</button>`).join('')}${kinds.length ? `<button class="chip on" data-clear="kinds"><span class="t">${esc(kinds[0])}</span>${kinds.length > 1 ? `<span class="n">+${kinds.length - 1}</span>` : ''} ✕</button>` : ''}${f.min_rating ? '<button class="chip on" data-clear="min_rating">★ 4+ ✕</button>' : ''}</div>` : ''}</div>
    <div data-list class="list-gap">${skeleton()}</div>
    ${fabs(me.executor ? fabMine('Моя анкета', 'card', 'executor') : fabCreate('Заполнить анкету', 'executor/edit'))}`;
  bindHrefs($app.querySelector('.fabs'));
  let t;
  $app.querySelector('[data-q]').addEventListener('input', (e) => {
    clearTimeout(t);
    t = setTimeout(() => ((state.execQuery = e.target.value), load()), 300);
  });
  $app.querySelectorAll('[data-clear]').forEach((b) => b.addEventListener('click', () => (delete f[b.dataset.clear], router())));
  $app.querySelector('[data-filters]').addEventListener('click', () => filtersSheet());

  function filtersSheet() {
    const d = { ...f };
    const draw = (s) => {
      s.innerHTML = `
        <label class="field"><span>Вуз</span><button class="picker" data-p="university"><span class="val ${d.university ? '' : 'ph'}">${esc(d.university || 'Все вузы')}</span>${CHEV}</button></label>
        <label class="field"><span>Предмет</span><button class="picker" data-p="subject"><span class="val ${d.subject ? '' : 'ph'}">${esc(d.subject || 'Все предметы')}</span>${CHEV}</button></label>
        <label class="field"><span>Что нужно</span><button class="picker" data-p="kinds"><span class="val ${d.kinds ? '' : 'ph'}">${esc(kindWords(splitMulti(d.kinds)).join(', ') || 'Любая помощь')}</span>${CHEV}</button></label>
        <div class="card switch"><span><span class="stars">★</span> Рейтинг 4 и выше</span><input type="checkbox" data-r ${d.min_rating ? 'checked' : ''} /></div>
        <div class="row" style="margin-top:14px"><button class="btn soft grow" data-reset>Сбросить</button><button class="btn grow" data-apply>Применить</button></div>`;
      s.querySelectorAll('[data-p]').forEach((b) =>
        b.addEventListener('click', (e) => {
          e.preventDefault();
          const k = b.dataset.p;
          if (k === 'kinds') {
            return pickKinds({ title: 'Что нужно', noneLabel: 'Любая помощь', selected: splitMulti(d.kinds), onDone: (v) => ((d.kinds = v.join('|')), filtersSheetWith(d)) });
          }
          pickFrom({
            title: { university: 'Вуз', subject: 'Предмет' }[k],
            options: { university: me.catalog.universities, subject: me.catalog.subjects }[k],
            selected: d[k], allowCustom: false, allowNone: true, noneLabel: { university: 'Все вузы', subject: 'Все предметы' }[k],
            onDone: (v) => {
              d[k] = v;
              filtersSheetWith(d);
            },
          });
        }),
      );
      s.querySelector('[data-r]').addEventListener('change', (e) => (d.min_rating = e.target.checked ? 4 : 0));
      s.querySelector('[data-reset]').addEventListener('click', () => {
        for (const k of Object.keys(f)) delete f[k];
        closeSheet();
        router();
      });
      s.querySelector('[data-apply]').addEventListener('click', () => {
        Object.assign(f, d);
        closeSheet();
        router();
      });
    };
    const filtersSheetWith = (dd) => openSheet('Фильтры', '<div data-body></div>', (s) => draw(s.querySelector('[data-body]'), Object.assign(d, dd)));
    filtersSheetWith(d);
  }

  async function load() {
    const qs = new URLSearchParams(Object.entries({ ...f, q: state.execQuery }).filter(([, v]) => v));
    const { items } = await api('/api/executors?' + qs);
    if (!alive()) return;
    const list = $app.querySelector('[data-list]');
    const filtered = active || state.execQuery;
    if (!items.length) {
      // Выбран только вуз, и в нём никого: это не промах фильтра, авторы там просто ещё не появились.
      // Стать первым автором зовём только в своём вузе, в чужом предлагаем оставить запрос или смотреть все вузы
      const uniOnly = f.university && active === 1 && !state.execQuery;
      const ownUni = uniOnly && myUnisOf(me).includes(f.university);
      const inviteFirst = ownUni && !me.executor;
      list.innerHTML = emptyState({
        icon: uniOnly ? 'uni' : 'search', color: 'var(--c-sky)', center: true,
        title: uniOnly ? (ownUni ? 'В твоём вузе пока нет исполнителей' : 'В этом вузе пока нет исполнителей') : filtered ? 'Никого не нашлось' : 'Исполнителей пока нет',
        text: uniOnly
          ? `Мы только запускаемся и собираем первых исполнителей. ${inviteFirst ? 'Стань первым или оставь запрос: исполнители из других вузов тоже откликаются.' : ownUni ? 'Позови однокурсников, которые хорошо знают свои предметы.' : 'Оставь запрос: исполнители из других вузов тоже откликаются.'}`
          : filtered ? 'Попробуй убрать часть фильтров или оставь запрос: исполнители откликнутся сами.' : 'Мы только запускаемся. Оставь запрос, и студенты, которые разбираются в предмете, откликнутся сами.',
        actions: [
          '<button class="btn small" data-href="request/new">Оставить запрос</button>',
          uniOnly ? (inviteFirst ? '<button class="btn small soft" data-href="executor/edit">Стать первым исполнителем</button>' : '<button class="btn small soft" data-reset-all>Все вузы</button>')
            : filtered ? '<button class="btn small soft" data-reset-all>Сбросить фильтры</button>' : me.executor ? '' : '<button class="btn small soft" data-href="executor/edit">Стать исполнителем</button>',
        ],
      });
      list.querySelector('[data-reset-all]')?.addEventListener('click', () => {
        for (const k of Object.keys(f)) delete f[k];
        state.execQuery = '';
        router();
      });
    } else {
      // Плашка запуска стоит первой в списке, только без фильтров и поиска: в пустом списке о запуске уже говорит
      // пустой экран, а при поиске она только мешает
      list.innerHTML = (filtered ? '' : launchCard()) + items.map((x) => executorCard(x)).join('');
      bindLaunch(list);
    }
    list.querySelectorAll('[data-contact]').forEach((b) => b.addEventListener('click', () => contact(Number(b.dataset.contact))));
    bindHrefs(list);
  }
  await load();
}

// Плитки с цифрами профиля, по ряду на роль. Ряд заказчика: рейтинг и запросы (в своём профиле под числом
// «+2 отклика», если пришли новые отклики). Ряд исполнителя: рейтинг и сколько запросов закрыли в приложении,
// выбрав его; в своём профиле третьей плиткой отклики, то есть сколько раз он сам откликнулся на чужие запросы.
// Чья цифра, видно по подписи на плитке рейтинга
const reviewsWord = (n) => `${n} ${plural(n, 'отзыв', 'отзыва', 'отзывов')}`;
// href: переход на другой экран, rev: прокрутка к отзывам этой стороны в анкете,
// inbox: «Отклики» откроются сразу на этой половине (incoming или responded)
const tileAttrs = ({ href, rev, inbox } = {}) =>
  `class="stat${href || rev ? ' tap' : ''}"${href ? ` data-href="${href}"` : ''}${inbox ? ` data-inbox="${inbox}"` : ''}${rev ? ` data-rev="${rev}" role="button"` : ''}`;
const ratingTile = (r, label, opts) =>
  `<div ${tileAttrs(opts)}><div class="num${r.avg != null ? '' : ' none'}">${r.avg != null ? `${fmtRating(r.avg)}<small>★</small>` : '—'}</div><div class="lbl">${label}<span>${r.count ? reviewsWord(r.count) : 'нет отзывов'}</span></div></div>`;
// Плитка-счётчик. fresh: что пришло нового («+2 отклика»), стоит акцентом вместо обычной второй строки
const countTile = (n, word, sub, { fresh = '', ...opts } = {}) =>
  `<div ${tileAttrs(opts)}><div class="num${n ? '' : ' none'}">${fmtCount(n)}</div><div class="lbl">${word}<span${fresh ? ' class="fresh"' : ''}>${fresh || sub}</span></div></div>`;
// own: свой профиль (плитки ведут на экраны, видно новое), иначе чужая анкета (рейтинги прокручивают к отзывам)
// Две плитки роли: рейтинг и сколько запросов закрыто в приложении. У заказчика его запросы, закрытые с выбранным
// исполнителем, у исполнителя те, где выбрали его. В своём профиле рейтинг ведёт на все отзывы, а закрытые запросы
// в архив этой роли; в чужом рейтинг прокручивает к отзывам, а закрытые не нажимаются
const closedTileWord = (n) => plural(n, 'запрос закрыт', 'запроса закрыто', 'запросов закрыто');
const customerTiles = ({ ratings, stats, uid, own = false }) => [
  ratingTile(ratings.customer, 'заказчик', own ? { href: `reviews/${uid}/customer` } : { rev: 'customer' }),
  countTile(stats.closed || 0, closedTileWord(stats.closed || 0), 'в&nbsp;приложении', own ? { href: 'closed/customer' } : {}),
];
const executorTiles = ({ ratings, stats, uid, own = false }) => {
  const done = stats.done || 0;
  return [
    ratingTile(ratings.executor, 'исполнитель', own ? { href: `reviews/${uid}/executor` } : { rev: 'executor' }),
    countTile(done, closedTileWord(done), 'в&nbsp;приложении', own ? { href: 'closed/executor' } : {}),
  ];
};
// Метка нового в строке меню. Сколько всего, видно на плитках наверху профиля, тут не повторяем
const menuNew = (fresh = 0) => (fresh ? `<span class="badge new">+${fmtCount(fresh)}</span>` : '');

// Звёзды, которыми ставят оценку: наклейки с контуром, как значки лиг
const RATE_STAR = '<svg viewBox="0 0 32 32" aria-hidden="true"><path d="M16 3.6 19.6 11.6 28.4 12.6 21.9 18.5 23.6 27.1 16 22.8 8.4 27.1 10.1 18.5 3.6 12.6 12.4 11.6Z"/></svg>';
const rateStars = (rating) =>
  `<div class="rate-stars" data-stars>${[1, 2, 3, 4, 5].map((i) => `<button type="button" data-s="${i}" class="${i <= rating ? 'on' : ''}" aria-label="${i} из 5">${RATE_STAR}</button>`).join('')}</div>`;
// Перекрасить звёзды на месте: новые «приклеиваются» по очереди
const paintStars = (box, rating) =>
  box.querySelectorAll('[data-s]').forEach((b) => {
    const on = Number(b.dataset.s) <= rating;
    b.classList.toggle('pop', on && !b.classList.contains('on'));
    b.classList.toggle('on', on);
  });
const RATING_WORD = ['Поставь оценку', 'Плохо', 'Так себе', 'Нормально', 'Хорошо', 'Отлично'];
const REVIEW_SIDE = {
  executor: { title: 'Отзывы об исполнителе', hint: 'как прошла помощь, уложились ли в срок', ask: 'Как прошла помощь? Уложились в срок?' },
  customer: { title: 'Отзывы о заказчике', hint: 'понятна ли была задача, всё ли в порядке с оплатой', ask: 'Задача была понятной? С оплатой всё в порядке?' },
};
// Сколько отзывов видно в блоке профиля; все на отдельной странице «Показать все отзывы»
const REVIEWS_SHOWN = 3;

// Отзыв в списке: автор, звёзды и дата, текст. Длинный свёрнут до пяти строк, «Читать полностью» раскрывает
const reviewRow = (r) => {
  const long = r.text.length > 260;
  return `<div class="review"><div class="head">${avatar(r.author, 'xs')}<div class="grow"><div class="who ellipsis">${esc(r.author.name)}</div><div class="when">${stars(r.rating)} · ${fmtDate(r.created_at)}</div></div></div>${
    r.text ? `<div class="txt${long ? ' clamp' : ''}">${esc(r.text)}</div>${long ? '<button class="rv-full" data-full>Читать полностью</button>' : ''}` : ''
  }</div>`;
};
// «Читать полностью»: раскрыть длинный отзыв на месте. Вешается один раз на контейнер, который не перерисовывается
const bindFull = (root) =>
  root.addEventListener('click', (e) => {
    const b = e.target.closest('[data-full]');
    if (b?.isConnected) (b.previousElementSibling?.classList.remove('clamp'), b.remove());
  });
// Сводка над отзывами: средняя крупно, звёзды и сколько всего. Без отзывов подсказка, откуда они берутся
const reviewsSummary = (r, emptyHint) =>
  r.count
    ? `<div class="rv-num">${fmtRating(r.avg)}</div><div><div class="stars">${'★'.repeat(Math.round(r.avg))}<span>${'★'.repeat(5 - Math.round(r.avg))}</span></div><div class="rv-cnt">${reviewsWord(r.count)}</div></div>`
    : `<div><div class="rv-none">Отзывов пока нет</div><div class="rv-cnt">${emptyHint}</div></div>`;
// Блок отзывов о человеке в одной роли: сводка, последние три и «Показать все отзывы» на отдельную страницу.
// Один и тот же в своём профиле (под каждой вкладкой) и в чужом (в роли, в которой он открыт).
// mid: плашка оценки в чужом профиле; skipAuthor: свой отзыв уже стоит в плашке, в списке его не повторяем.
// list === null: тексты скрыты (отзывы о заказчике видят только исполнители), тогда и на страницу не ведём
const reviewsCard = ({ uid, role, rating, list, emptyHint, mid = '', skipAuthor = null, note = '' }) => {
  const shown = (list || []).filter((x) => x.author.id !== skipAuthor).slice(0, REVIEWS_SHOWN);
  const more = list !== null && rating.count > shown.length + (skipAuthor ? 1 : 0);
  return `<div class="card rv-card"><div class="rv-sum">${reviewsSummary(rating, emptyHint)}</div>${mid}
    ${shown.length ? `<div class="rv-list">${shown.map(reviewRow).join('')}</div>` : ''}
    ${more ? `<button class="rv-more go" data-href="reviews/${uid}/${role}">Показать все отзывы</button>` : ''}${note}</div>`;
};

async function renderUser([, id, tab, side], alive) {
  let d = await api('/api/users/' + id);
  if (!alive()) return;
  const meId = state.me.user.id;
  // Анкета по контексту: человек открыт в одной роли. Из каталога и откликов он исполнитель,
  // из запроса заказчик. Роль приходит в ссылке: user/1/customer, user/1/customer/reviews (сразу к отзывам),
  // user/1/review/customer (из уведомления «оцени заказчика»). Без роли исполнитель, если есть анкета
  const want = tab === 'review' ? side : tab;
  const role = want === 'customer' || !d.executor ? 'customer' : 'executor';
  const toReviews = tab === 'review' || side === 'reviews';
  // Блок отзывов этой роли и черновик отзыва
  const rv = { role, draft: {} };
  const draftOf = (role) => (rv.draft[role] ||= { open: false, rating: 0, text: '' });
  const startDraft = (role, rating) => {
    const mine = d.my_reviews[role];
    Object.assign(draftOf(role), { open: true, rating: rating ?? mine?.rating ?? 0, text: mine?.text || '' });
  };
  // Оценить можно только после сделки и только в своей роли: заказчик исполнителя, исполнитель заказчика
  const canRate = (role) => !!d.can_review?.[role];
  if (tab === 'review' && canRate(rv.role)) startDraft(rv.role);

  // Плашка «оцени и напиши отзыв»: приглашение, свой отзыв или поле, если человек уже ставит оценку
  const rateBox = (role) => {
    if (d.is_me) return '';
    if (!canRate(role))
      return `<div class="rv-lock"><span class="lock">${ICON.lock}</span><span>${role === 'executor' ? 'Оценить исполнителя можно, когда закроешь свой запрос в приложении и выберешь его' : 'Оценить заказчика можно, когда он закроет запрос в приложении и выберет тебя'}</span></div>`;
    const S = REVIEW_SIDE[role];
    const mine = d.my_reviews[role];
    const dr = draftOf(role);
    const me = avatar(state.me.user, 'xs');
    if (dr.open)
      return `<div class="rv-rate open">${me}<b class="rv-title" data-word>${RATING_WORD[dr.rating]}</b>${rateStars(dr.rating)}
        <textarea data-t maxlength="1500" rows="3" placeholder="${S.ask}" aria-label="Текст отзыва">${esc(dr.text)}</textarea>
        <div class="rv-actions"><button class="btn ghost small" data-cancel>Отмена</button><button class="btn small grow" data-send>${mine ? 'Сохранить' : 'Отправить'}</button></div></div>`;
    if (mine)
      return `<div class="rv-rate">${me}<b class="rv-title">Твой отзыв</b>${rateStars(mine.rating)}
        ${mine.text ? `<p class="rv-mine">${esc(mine.text)}</p>` : ''}<button class="btn ghost small" data-edit>${ICON.pencil}Изменить</button></div>`;
    return `<div class="rv-rate">${me}<b class="rv-title">Оцени и напиши отзыв</b><span class="rv-hint">${S.hint}</span>${rateStars(0)}</div>`;
  };
  const reviewsHtml = () => {
    const role = rv.role;
    const list = d.reviews[role]; // null: тексты отзывов о заказчике видят только исполнители и он сам
    const mine = !d.is_me && d.my_reviews[role];
    const note = list === null ? `<div class="rv-note">Отзывы о заказчике видят только исполнители.${!d.is_me && canRate(role) ? ' Твой отзыв увидят они и сам заказчик.' : ''}</div>` : '';
    return `<h2>${REVIEW_SIDE[role].title}</h2>${reviewsCard({
      uid: d.user.id,
      role,
      rating: d.ratings[role],
      list,
      emptyHint: d.is_me ? 'появятся после первых закрытых запросов' : canRate(role) ? 'твой будет первым' : 'их оставляют после закрытых в приложении запросов',
      mid: rateBox(role),
      skipAuthor: mine ? meId : null,
      note,
    })}`;
  };

  const paint = () => {
    const u = d.user;
    // анкета, лига и «Топ» только у исполнителя; у заказчика значок статуса
    const ex = role === 'executor' ? d.executor : null;
    // В шапке коротко: основной вуз и «+N», все вузы списком в карточке анкеты
    const unis = unisOf(ex);
    const where = uniHead(d.executor);
    const chips = ex ? (ex.is_bumped ? [`<span class="badge top">${ICON.flame}Топ</span>`] : []) : [clBadge(d.customer_level, true)].filter(Boolean);
    const tiles = (ex ? executorTiles : customerTiles)({ ratings: d.ratings, stats: d.stats, uid: u.id });
    $app.innerHTML = `
    <div class="profile-head">${leagueAvatar(u, ex ? d.league : null)}<div class="name" style="--w:${nameW(u.name)}">${esc(u.name)}</div>
      <div class="sub meta">${[u.username ? '@' + esc(u.username) : '', where ? esc(where) : ''].filter(Boolean).join(' · ')}</div>
      ${chips.length ? `<div class="chips">${chips.join('')}</div>` : ''}</div>
    <div class="stat-row" style="margin-top:16px">${tiles.join('')}</div>
    ${ex ? '' : `<p class="sub since">В Comn Course с ${fmtDate(u.created_at)}</p>`}
    ${ex && d.league ? `<div style="margin-top:10px">${leagueCard(d.league, { compact: true, mine: d.is_me })}</div>` : ''}
    ${ex ? `<div class="card info-card" style="margin-top:10px">
        ${unis.length > 1 ? `<div class="k">Вузы</div><div class="v chips">${unis.map((s) => `<span class="chip">${esc(s)}</span>`).join('')}</div>` : ''}
        <div class="k">Предметы</div><div class="v chips">${ex.subjects.map((s) => `<span class="chip accent">${esc(s)}</span>`).join('')}</div>
        ${byCategory(ex.work_types).map((c) => `<div class="k">${esc(c.title)}</div><div class="v chips">${c.picked.map((s) => `<span class="chip">${esc(kindText(s))}</span>`).join('')}</div>`).join('')}
        ${ex.about ? `<div class="k">О себе</div><div class="v" style="white-space:pre-wrap">${esc(ex.about)}</div>` : ''}
        <div class="k">Цена</div><div class="v">${ex.price_from ? `от ${fmtNum(ex.price_from)} ₽` : 'по договорённости'}</div>
        <div class="foot">В Comn Course с ${fmtDate(u.created_at)}</div>
      </div>` : ''}
    ${d.is_me ? `<p class="sub" style="text-align:center;margin-top:14px">${ex ? 'Так твою анкету видят заказчики' : 'Так тебя видят исполнители, когда открывают твой запрос'}. У них здесь кнопка «${u.can_open_chat ? 'Написать в Telegram' : 'Попросить написать мне'}»${u.can_open_chat ? '.' : ': чат с тобой по ней не откроется. <a data-privacy>Как исправить</a>'}</p>` : ''}
    ${!d.is_me ? `<button class="btn block" style="margin-top:12px" data-contact>${u.can_open_chat ? `${ICON.send}Написать в Telegram` : 'Попросить написать мне'}</button>
      ${u.can_open_chat ? '' : '<p class="sub" style="text-align:center;margin-top:8px">У этого человека скрыт профиль в Telegram, поэтому чат отсюда не открыть. Мы сообщим ему, и он напишет тебе первым.</p>'}` : ex ? '<button class="btn block soft" style="margin-top:10px" data-href="executor/edit">Редактировать анкету</button>' : ''}
    <section class="rv" data-reviews>${reviewsHtml()}</section>
    ${!d.is_me ? '<button class="btn danger block" style="margin-top:18px" data-complain>Пожаловаться</button>' : ''}`;
    $app.querySelector('[data-contact]')?.addEventListener('click', () => contact(u.id, undefined, role));
    $app.querySelector('[data-complain]')?.addEventListener('click', () => complaintSheet(u));
    bindHrefs();
    bindReviews();
  };

  // Блок отзывов перерисовывается отдельно: страница не прыгает, когда переключают сторону или раскрывают список
  const bindReviews = () => {
    const box = $app.querySelector('[data-reviews]');
    const redraw = () => ((box.innerHTML = reviewsHtml()), growAll(box));
    const toBlock = () => box.scrollIntoView({ behavior: 'smooth', block: 'start' });
    // плитки рейтинга наверху ведут к отзывам своей стороны
    $app.querySelectorAll('[data-rev]').forEach((t) =>
      t.addEventListener('click', () => {
        haptic('soft');
        rv.role = t.dataset.rev;
        redraw();
        toBlock();
      }),
    );
    box.addEventListener('input', (e) => {
      if (e.target.matches('[data-t]')) draftOf(rv.role).text = e.target.value;
    });
    box.addEventListener('click', async (e) => {
      const hit = (sel) => e.target.closest(sel);
      const role = rv.role;
      const dr = draftOf(role);
      let b;
      if ((b = hit('[data-s]'))) {
        haptic('soft');
        const n = Number(b.dataset.s);
        if (!dr.open) {
          // первая звезда раскрывает поле отзыва прямо в плашке
          startDraft(role, n);
          redraw();
          paintStars(box, 0);
          paintStars(box, n);
          box.querySelector('.rv-rate').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        } else {
          dr.rating = n;
          paintStars(box, n);
          box.querySelector('[data-word]').textContent = RATING_WORD[n];
        }
      } else if (hit('[data-edit]')) {
        startDraft(role);
        redraw();
      } else if (hit('[data-cancel]')) {
        rv.draft[role] = null;
        redraw();
      } else if ((b = hit('[data-send]'))) {
        if (!dr.rating) return toast('Поставь оценку');
        b.disabled = true;
        try {
          await api('/api/reviews', { method: 'POST', body: { target_id: d.user.id, role, rating: dr.rating, text: dr.text } });
          const fresh = await api('/api/users/' + id);
          if (!alive()) return;
          d = fresh;
          rv.draft[role] = null;
          tg?.HapticFeedback?.notificationOccurred?.('success');
          toast('Спасибо за отзыв!');
          // оценка меняет рейтинг и лигу наверху: рисуем страницу заново на том же месте
          const y = window.scrollY;
          paint();
          window.scrollTo(0, y);
        } catch (err) {
          b.disabled = false;
          toast(err.message);
        }
      } else if ((b = hit('[data-full]'))) {
        b.previousElementSibling.classList.remove('clamp');
        b.remove();
      }
    });
  };

  paint();
  // Пришли по ссылке на отзывы (из своего профиля или из уведомления «оцени»): показываем блок сразу.
  // Роутер после отрисовки прокручивает страницу наверх, поэтому ждём следующий кадр
  if (toReviews) setTimeout(() => alive() && $app.querySelector('[data-reviews]')?.scrollIntoView({ block: 'start' }), 60);
}

// Все отзывы о человеке в одной роли: страница с кнопки «Показать все отзывы» и с плитки рейтинга в своём профиле.
// У чужого сверху карточка, чьи это отзывы (нажатие открывает его в этой роли)
async function renderReviews([, id, role], alive) {
  const d = await api(`/api/users/${id}/reviews?role=${role}`);
  if (!alive()) return;
  const who = d.is_me
    ? ''
    : `<div class="card tap rv-who" data-href="user/${d.user.id}/${role}"><div class="row">${avatar(d.user)}<div class="grow"><b class="ellipsis">${esc(d.user.name)}</b><div class="sub">${role === 'executor' ? 'исполнитель' : 'заказчик'}</div></div><span class="chev-r"></span></div></div>`;
  const items = d.items || [];
  $app.innerHTML = `<div data-rv-page><h1>${REVIEW_SIDE[role].title}</h1>${who}
    <div class="card rv-card"><div class="rv-sum">${reviewsSummary(d.rating, d.is_me ? 'появятся после первых закрытых запросов' : 'их оставляют после закрытых в приложении запросов')}</div>
      ${items.length ? `<div class="rv-list">${items.map(reviewRow).join('')}</div>` : ''}
      ${d.items === null ? '<div class="rv-note">Отзывы о заказчике видят только исполнители.</div>' : ''}</div></div>`;
  bindHrefs();
  bindFull($app.querySelector('[data-rv-page]'));
}

// Архив закрытых запросов с плитки «N запросов закрыто» в своём профиле: где ты исполнитель (closed/executor) или
// заказчик (closed/customer). В карточке запрос, второй участник и ваши оценки друг другу. Здесь же можно оценить,
// если ещё не оценил, или поправить свою оценку
async function renderClosed([, role], alive) {
  const d = await api('/api/me/deals?role=' + role, { fresh: true });
  if (!alive()) return;
  const asExec = role === 'executor';
  const other = asExec ? 'customer' : 'executor'; // в какой роли второй участник
  const head = `<h1>Закрытые запросы</h1><p class="sub" style="margin:-4px 0 14px">${
    asExec ? 'Где ты исполнитель: заказчик закрыл запрос в приложении и выбрал тебя.' : 'Твои запросы, закрытые в приложении, и кто помог.'
  } Здесь же вы оцениваете друг друга.</p>`;
  if (!d.items.length) {
    $app.innerHTML =
      head +
      emptyState({
        icon: 'check',
        color: 'var(--c-lime)',
        title: 'Пока пусто',
        text: asExec ? 'Когда заказчик закроет запрос в приложении и выберет тебя, запрос появится здесь.' : 'Когда закроешь запрос в приложении и выберешь, кто помог, он появится здесь.',
        actions: [asExec ? '<button class="btn small soft" data-href="requests">К ленте запросов</button>' : '<button class="btn small soft" data-href="my">К моим запросам</button>'],
      });
    bindHrefs();
    return;
  }
  const rateWord = asExec ? 'Оценить заказчика' : 'Оценить исполнителя';
  const card = (x, i) => {
    const mine = x.my_review
      ? `${stars(x.my_review.rating)}<button class="btn ghost small" data-rate="${i}">${ICON.pencil}Изменить</button>`
      : x.can_rate
        ? `<button class="btn small" data-rate="${i}">${rateWord}</button>`
        : '<span class="sub">анкеты исполнителя больше нет</span>';
    const theirs = x.their_review ? stars(x.their_review.rating) : `<span class="sub">${asExec ? 'заказчик' : 'исполнитель'} ещё не оценил</span>`;
    return `<div class="card deal">
      <div class="deal-row tap" data-href="request/${x.request.id}"><div class="grow"><div class="title">${esc(x.request.title)}</div>
        <div class="sub">${[x.request.subject ? esc(x.request.subject) : '', `закрыт ${fmtDate(x.request.closed_at)}`].filter(Boolean).join(' · ')}</div></div><span class="chev-r"></span></div>
      <div class="deal-row tap" data-href="user/${x.user.id}/${other}">${avatar(x.user)}<div class="grow" style="min-width:0"><div class="who ellipsis">${esc(x.user.name)}</div>
        <div class="sub">${asExec ? 'заказчик' : 'исполнитель'} · ${ratingLine(x.rating, 'отзывов пока нет')}</div></div><span class="chev-r"></span></div>
      <div class="deal-rv">
        <div class="deal-line"><span class="k">Твоя оценка</span>${mine}</div>
        <div class="deal-line"><span class="k">${asExec ? 'Заказчик тебе' : 'Исполнитель тебе'}</span>${theirs}</div>
        ${x.their_review?.text ? `<div class="deal-txt">${esc(x.their_review.text)}</div>` : ''}
      </div></div>`;
  };
  $app.innerHTML = `${head}<div class="list-gap">${d.items.map(card).join('')}</div>`;
  bindHrefs();
  $app.querySelectorAll('[data-rate]').forEach((b) =>
    b.addEventListener('click', () => {
      const x = d.items[Number(b.dataset.rate)];
      haptic('soft');
      // после отправки перерисовываем архив: оценка встанет в карточку
      reviewSheet({ target: x.user, role: other, existing: x.my_review, onDone: () => alive() && router() });
    }),
  );
}

// ---------- статус заказчика ----------
// Лестница и условия на сервере (leagues.js → CUSTOMER_LEVELS), здесь только как её показать.
// Запасной вариант, пока /api/me не ответил
const CL_FALLBACK = [['newbie', 'Новичок', 0, 0, 0], ['reliable', 'Надёжный', 1, 1, 4], ['verified', 'Проверенный', 3, 3, 4.5]].map(([key, title, deals, reviews, avg]) => ({ key, title, deals, reviews, avg }));
const clLevels = () => state.me?.customer_levels || CL_FALLBACK;
// Родительный падеж: «До Надёжного»
const CL_GEN = { newbie: 'Новичка', reliable: 'Надёжного', verified: 'Проверенного' };
// Линейные значки статусов: росток, галочка, щит с галочкой
const CL_ICONS = {
  newbie: '<path d="M12 20v-7.5"/><path d="M12 13.5c-.3-3.8-2.6-6-6.5-6 0 3.8 2.5 6 6.5 6Z"/><path d="M12 11.5c.3-3.2 2.4-5 5.8-5 0 3.2-2.3 5-5.8 5Z"/>',
  reliable: '<path d="m5.5 12.5 4.2 4.2 8.8-9.2"/>',
  verified: '<path d="M12 3.5 19 6v5.5c0 4.5-3 7.6-7 9-4-1.4-7-4.5-7-9V6Z"/><path d="m8.8 12 2.3 2.3 4.3-4.6"/>',
};
const clIcon = (key) => `<svg class="lvl-ico" viewBox="0 0 24 24" aria-hidden="true">${CL_ICONS[key] || ''}</svg>`;
// Наклейка статуса, как эмблема лиги: волнистая печать цвета статуса с чернильным контуром
const SEAL = (() => {
  const P = (a, r) => `${(32 + r * Math.cos(a)).toFixed(2)} ${(32 + r * Math.sin(a)).toFixed(2)}`;
  const n = 14;
  let d = `M${P(-Math.PI / 2, 22.5)}`;
  for (let i = 0; i < n; i++) {
    const a0 = -Math.PI / 2 + (2 * Math.PI * i) / n;
    const a1 = a0 + (2 * Math.PI) / n;
    d += `Q${P((a0 + a1) / 2, 28.2)} ${P(a1, 22.5)}`;
  }
  return d + 'Z';
})();
const CL_ART = {
  newbie: `<path d="M32 44.5V31.5" fill="none" ${INK}/><path d="M32 33.6c-.6-6.4-4.6-9.8-11-9.8 0 6.3 4.3 9.8 11 9.8Z" fill="#c9ea4a" ${INK}/><path d="M32 31c.6-5.6 4.4-8.6 10.2-8.6 0 5.6-4 8.6-10.2 8.6Z" fill="#c9ea4a" ${INK}/>`,
  reliable: `<path d="m22.5 32.5 6.5 6.5 12.5-13.5" fill="none" stroke="#141413" stroke-width="4.6" stroke-linecap="round" stroke-linejoin="round"/>`,
  verified: `<circle cx="32" cy="32" r="13.5" fill="#fff" ${INK}/><path d="m25.4 32.4 4.7 4.7 8.7-9.5" fill="none" stroke="#141413" stroke-width="3.8" stroke-linecap="round" stroke-linejoin="round"/>`,
};
const clEmblem = (key, cls = 'emblem') =>
  `<svg class="${cls} cl-${key}" viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="31" fill="var(--lg-tint)"/><path d="${SEAL}" fill="var(--lg)" ${INK}/>${CL_ART[key] || ''}</svg>`;
// Значок статуса заказчика: только у Надёжного и Проверенного. full: «Надёжный заказчик» для шапки анкеты,
// где рядом нет слова «заказчик»
const clBadge = (l, full = false) =>
  l && l.rank > 0 ? `<span class="badge cl-badge cl-${l.key}">${clIcon(l.key)}${esc(l.title)}${full ? ' заказчик' : ''}</span>` : '';
// Статус заказчика в строке рядом с именем, так же, как лига исполнителя (leagueTag): кружок цвета статуса
// со значком и название, без плашки. Только у Надёжного и Проверенного
const clTag = (l) => (l && l.rank > 0 ? `<span class="lg-tag cl-${l.key}"><span class="lg-dot">${clIcon(l.key)}</span>${esc(l.title)}</span>` : '');
// Неразрывный пробел: число не отрывается от слова на узком экране
const closedWord = (n) => `${n}\u00a0${plural(n, 'закрытый запрос', 'закрытых запроса', 'закрытых запросов')}`;

// Сколько сделано до следующего статуса. Шаги: закрытые с исполнителем запросы и отзывы, средняя отдельным условием.
// to: до какого статуса считать (по умолчанию до следующего)
const clProgress = (cl, to = cl.next) => {
  if (!to) return null;
  const d = Math.min(cl.deals, to.deals);
  const r = Math.min(cl.reviews, to.reviews);
  return {
    d, r, total: to.deals + to.reviews, done: d + r, dLeft: to.deals - d, rLeft: to.reviews - r,
    // средняя ниже порога: видно, только когда отзывы уже есть
    avgLow: to.avg > 0 && cl.reviews > 0 && (cl.avg ?? 0) < to.avg,
  };
};
// Что осталось и как это получить, одной-двумя фразами
const clHint = (cl, p, to = cl.next) => {
  const left = [p.dLeft ? closedWord(p.dLeft) : '', p.rLeft ? `${p.rLeft}\u00a0${plural(p.rLeft, 'отзыв', 'отзыва', 'отзывов')}` : ''].filter(Boolean).join(' и ');
  const how = p.dLeft
    ? 'Закрой запрос и выбери, кто помог: вы сможете оценить друг друга.'
    : p.rLeft
      ? 'Отзыв оставляет исполнитель, которого ты выбрал, закрывая запрос.'
      : '';
  const avg = p.avgLow ? `Средняя оценка нужна от ${fmtRating(to.avg)}★, сейчас ${fmtRating(cl.avg)}★.` : '';
  return [left ? `Осталось: ${left}.` : '', avg, how].filter(Boolean).join(' ');
};
const clSub = (cl) =>
  !cl.next
    ? 'исполнители видят значок у твоих запросов'
    : cl.deals || cl.reviews
      ? `${closedWord(cl.deals)} · ${cl.reviews}\u00a0${plural(cl.reviews, 'отзыв', 'отзыва', 'отзывов')}`
      : 'растёт с закрытыми запросами и отзывами';

const clHowLabel = (cl) => (cl.next ? 'Как получить статус' : 'Как работает статус');

// Карточка статуса, как карточка лиги: наклейка, название статуса, путь из трёх ступеней и цель с полосой
const clCard = (cl) => {
  const list = clLevels();
  const idx = cl.rank;
  const p = clProgress(cl);
  const nodes = list.map((x, i) => `<span class="node ${i < idx ? 'done' : i === idx ? 'cur' : ''} cl-${x.key}" title="${esc(x.title)}">${clIcon(x.key)}</span>`).join('');
  const labels = list.map((x, i) => `<span class="${i === idx ? 'cur' : ''}">${esc(x.title)}</span>`).join('');
  const next = p
    ? `<div class="lc-next"><div class="head"><span>До <b>${CL_GEN[cl.next.key]}</b></span><span class="pts"><b>${p.done}</b> / ${p.total}</span></div>
        <div class="lc-bar"><i style="width:${(p.done / p.total) * 100}%"></i></div><div class="hint">${clHint(cl, p)}</div></div>`
    : `<div class="lc-next"><div class="head"><b>Ты Проверенный заказчик</b></div><div class="hint" style="margin-top:6px">Статус держится, пока средняя оценка от ${fmtRating(list.at(-1).avg)}★.</div></div>`;
  return `<section class="card league-card cl-card cl-${cl.key}">
    <div class="lc-top"><span class="lbl">Статус заказчика</span></div>
    <div class="lc-hero">${clEmblem(cl.key)}
      <div class="grow"><div class="lc-title" style="--w:${(cl.title.length * 0.75).toFixed(2)}">${esc(cl.title)}</div><div class="lc-sub">${clSub(cl)}</div></div>
    </div>
    <div class="lc-path cl-path"><div class="track"><i style="width:${(idx / (list.length - 1)) * 100}%"></i></div><div class="nodes">${nodes}</div><div class="labels">${labels}</div></div>
    ${next}
    <button class="lc-how chev-r" data-cl-how>${clHowLabel(cl)}</button>
  </section>`;
};

// Шторка «Как получить статус»: ступени, условия, что считается
function customerLevelSheet(currentKey) {
  const list = clLevels();
  const cond = (x) =>
    x.deals
      ? `${closedWord(x.deals)} и ${x.reviews} ${plural(x.reviews, 'отзыв', 'отзыва', 'отзывов')}, средняя от ${fmtRating(x.avg)}★`
      : 'с первым запросом';
  const rows = list
    .map((x) => `<div class="info-row cl-${x.key} ${x.key === currentKey ? 'cur' : ''}">${clEmblem(x.key)}<div class="t">${esc(x.title)}<small>${x.key === currentKey ? 'ты здесь · ' : ''}${cond(x)}</small></div></div>`)
    .join('');
  openSheet(
    'Статус заказчика',
    `<p class="how-intro">Статус показывает исполнителям, что с тобой спокойно работать. Надёжных и проверенных заказчиков видно по значку у запроса.</p>
     <div class="opt-head">Статусы</div>
     <div class="info-list">${rows}</div>
     <div class="opt-head">Что считается</div>
     <div class="info-list">
       <div class="info-row"><span class="info-ic">${ICON.check}</span><div class="t">Закрытый запрос<small>ты закрыл запрос и выбрал, кто помог. После этого вы можете оценить друг друга</small></div></div>
       <div class="info-row"><span class="info-ic">${ICON.star}</span><div class="t">Отзыв исполнителя<small>его оставляет исполнитель, которого ты выбрал, закрывая запрос. Оценить друг друга можете только вы двое</small></div></div>
       <div class="info-row"><span class="info-ic">${ICON.reset}</span><div class="t">Без сезонов<small>статус не сгорает, но опустится, если средняя оценка станет ниже порога</small></div></div>
     </div>`,
  );
}

// Отзывы о себе под вкладкой своей роли: тот же блок, что видят другие в анкете, только без плашки оценки
const myReviews = (me, role) =>
  `<h2>${REVIEW_SIDE[role].title}</h2>${reviewsCard({
    uid: me.user.id,
    role,
    rating: me.ratings[role],
    list: me.reviews?.[role] || [],
    emptyHint: role === 'executor' ? 'их оставляют заказчики, которые закрыли запрос в приложении и выбрали тебя' : 'их оставляют исполнители, которых ты выбрал, закрывая запрос',
  })}`;

// Свой профиль делится на две роли переключателем «Исполнитель / Заказчик», как «Отклики». Шапка и «Пригласи друзей»
// над переключателем, меню «Ещё» под вкладкой: они общие. Переключатель закрепляется наверху, когда до него долистали.
// Выбранная вкладка запоминается; пока человек не выбирал, открывается «Исполнитель», если есть анкета
async function renderProfile(_, alive) {
  const me = await loadMe();
  if (!alive()) return;
  const u = me.user;
  const ex = me.executor;
  let seg = state.profileSeg || (ex ? 'executor' : 'customer');
  const aff = me.affiliate;
  // Вход в партнёрку: рекламная плашка в духе афиши с приветствия, чтобы на неё хотелось нажать.
  // Что ссылка уже принесла, стоит меткой рядом с кнопкой; подробности на самом экране партнёрки
  const affStat = aff && [
    aff.earned ? `${fmtNum(aff.earned)} ⭐` : '',
    aff.invited ? `${aff.earned ? '' : plural(aff.invited, 'пришёл ', 'пришло ', 'пришло ')}${aff.invited} ${plural(aff.invited, 'друг', 'друга', 'друзей')}` : '',
  ].filter(Boolean);
  const affBlock = aff
    ? `<div class="card tap earn-card" data-href="earn">
        ${percentSticker(fmtNum(aff.percent) + '%')}
        <div class="earn-card-title">Пригласи друзей</div>
        <div class="earn-card-text">Telegram переведёт тебе ${fmtNum(aff.percent)}% от всего, что друзья потратят на продвижение.</div>
        <div class="earn-card-foot${affStat.length ? ' has-stat' : ''}"><span class="btn small">${affStat.length ? 'Позвать ещё' : 'Позвать друзей'}${ICON.arrow}</span>${
          affStat.length ? `<span class="earn-card-stat">${affStat.map((x) => `<span>${x}</span>`).join('')}</span>` : ''
        }</div>
      </div>`
    : '';
  $app.innerHTML = `
    <div class="profile-head">${leagueAvatar(u, me.league)}<div class="name" style="--w:${nameW(u.name)}">${esc(u.name)}</div><div class="sub meta">${[u.username ? '@' + esc(u.username) : '', uniHead(me.executor) ? esc(uniHead(me.executor)) : ''].filter(Boolean).join(' · ')}</div></div>
    ${affBlock ? `<div style="margin-top:14px">${affBlock}</div>` : ''}
    <div class="pf-anchor" data-pf-anchor></div>
    <div class="pf-switch" data-pf-switch><div class="seg">
      <button data-pf="executor">Исполнитель</button>
      <button data-pf="customer">Заказчик</button>
    </div></div><div class="pf-space"></div>
    <div class="pf-body" data-pf-body></div>`;
  bindHrefs();
  const body = $app.querySelector('[data-pf-body]');
  bindFull(body);

  // В профиле только репутация: рейтинг, закрытые запросы, лига или статус заказчика, отзывы. Своё лежит на вкладках:
  // анкета с продвижением в «Моей анкете» на «Главной», запросы в «Моих запросах» на «Запросах».
  // Роль открывается целевым действием: исполнитель анкетой, заказчик первым запросом. До этого во вкладке только
  // карточка: вместо картинки статусы, которые откроются, что здесь появится и кнопка. Цифр, статуса и отзывов нет:
  // Студентом становишься с анкетой, Новичком с первым запросом
  const startCard = (role) => {
    const isEx = role === 'executor';
    const stickers = (isEx ? leagueList() : clLevels())
      .map((x) => `<span class="st-s${isEx ? ` lg-${x.key}` : ''}" title="${esc(x.title)}">${isEx ? emblem(x.key) : clEmblem(x.key)}</span>`)
      .join('');
    const L = isEx
      ? { title: 'Профиль исполнителя откроется после анкеты', text: 'Заполни анкету, и заказчики найдут тебя в каталоге. Здесь появятся рейтинг, лига от Студента до Ректора и отзывы.', btn: '<button class="btn small" data-href="executor/edit">Заполнить анкету</button>' }
      : { title: 'Профиль заказчика откроется после первого запроса', text: 'Опиши задачу, и исполнители откликнутся. С первым запросом станешь Новичком, дальше Надёжным и Проверенным.', btn: '<button class="btn small" data-href="request/new">Создать запрос</button>' };
    return `<div class="card pf-locked"><div class="empty"><div class="st-hero${isEx ? ' many' : ''}">${stickers}</div><b>${L.title}</b><p>${L.text}</p><div class="empty-actions">${L.btn}</div></div></div>`;
  };

  // Вкладка «Исполнитель»: рейтинг и закрытые запросы, лига, последние отзывы. Анкета в «Моей анкете»
  const executorTab = () =>
    !ex
      ? startCard('executor')
      : `<div class="stat-row">${executorTiles({ ratings: me.ratings, stats: me.stats, uid: u.id, own: true }).join('')}</div>
      ${me.league ? `<div style="margin-top:10px">${leagueCard(me.league)}</div>` : ''}
      ${myReviews(me, 'executor')}`;

  // Вкладка «Заказчик»: рейтинг и закрытые запросы, статус заказчика, последние отзывы. Запросы в «Моих запросах»
  const customerTab = () =>
    !me.stats.requests
      ? startCard('customer')
      : `<div class="stat-row">${customerTiles({ ratings: me.ratings, stats: me.stats, uid: u.id, own: true }).join('')}</div>
    ${me.customer_level ? `<div style="margin-top:10px">${clCard(me.customer_level)}</div>` : ''}
    ${myReviews(me, 'customer')}`;

  // Общее меню под вкладкой
  const menu = `<h2>Ещё</h2>
    <div class="menu">
      ${ex || me.stats.inbox ? `<button class="chev" data-href="contacts"><span class="grow">Кто нажал «Написать»</span>${menuNew(me.stats.inbox_new)}</button>` : ''}
      <button class="chev" data-href="user/${u.id}/${seg === 'executor' && ex ? 'executor' : 'customer'}">Как меня видят другие</button>
      <button class="chev" data-href="payments">История оплат</button>
      ${me.launch?.community_url ? '<button class="chev" data-community><span class="grow">Чат Comn Course</span></button>' : ''}
      <button class="chev" data-href="welcome">Как это работает</button>
      <button class="chev" data-support>Написать команде</button>
      <button class="chev" data-href="rules">Правила</button>
    </div>
    <p class="sub" style="text-align:center;margin-top:16px">Comn Course · студенты для студентов</p>`;

  const paint = () => {
    for (const b of $app.querySelectorAll('[data-pf]')) b.classList.toggle('on', b.dataset.pf === seg);
    body.innerHTML = (seg === 'executor' ? executorTab() : customerTab()) + menu;
    bindHrefs(body);
    bindLaunch(body);
    body.querySelector('[data-support]').addEventListener('click', () => supportSheet());
    body.querySelectorAll('[data-cl-how]').forEach((b) => b.addEventListener('click', () => (haptic('soft'), customerLevelSheet(me.customer_level?.key))));
  };
  paint();
  $app.querySelectorAll('[data-pf]').forEach((b) =>
    b.addEventListener('click', () => {
      if (b.dataset.pf === seg) return;
      haptic('soft');
      const anchor = $app.querySelector('[data-pf-anchor]');
      const sw = $app.querySelector('[data-pf-switch]');
      const stuck = sw.classList.contains('stuck');
      seg = state.profileSeg = b.dataset.pf;
      set('profileSeg', seg);
      paint();
      // Переключатель закреплён наверху: другая вкладка открывается с начала, а переключатель остаётся на месте
      if (stuck) window.scrollTo(0, anchor.getBoundingClientRect().bottom + window.scrollY - parseFloat(getComputedStyle(sw).top));
      pfStuck();
    }),
  );
  pfStuck();
}
// Закреплённый переключатель профиля: когда он доходит до верха, над ним появляется фон, как у шапки «Откликов»,
// иначе под системной панелью Telegram просвечивала бы шапка профиля
// Закреплённый он прибит к экрану (fixed, см. style.css), а распорка .pf-space за ним держит его место в потоке
function pfStuck() {
  const anchor = $app.querySelector('[data-pf-anchor]');
  const sw = anchor?.nextElementSibling;
  if (!sw) return;
  const stuck = anchor.getBoundingClientRect().bottom <= parseFloat(getComputedStyle(sw).top) + 0.5;
  if (stuck && !sw.classList.contains('stuck')) sw.nextElementSibling.style.height = sw.getBoundingClientRect().height + 'px';
  sw.classList.toggle('stuck', stuck);
}
addEventListener('scroll', pfStuck, { passive: true });

async function renderExecutorForm(_, alive) {
  const me = state.me;
  const ex = me.executor;
  // Новую анкету с закрытой личкой не заполнить: сначала шторка с инструкцией, форма откроется после исправления
  if (!ex && !(await openChatFirst('Анкету', 'Стать исполнителем', alive))) return;
  const d = ex
    ? { universities: unisOf(ex), subjects: [...ex.subjects], work_types: [...ex.work_types], about: ex.about, price_from: ex.price_from ?? '', notify_new: ex.notify_new }
    : { universities: [], subjects: [], work_types: [], about: '', price_from: '', notify_new: true };
  const draw = () => {
    $app.innerHTML = `<h1>${ex ? 'Анкета исполнителя' : 'Стать исполнителем'}</h1>
      <label class="field"><span>Вузы, где можешь помочь</span><button class="picker" data-p="universities"><span class="val ${d.universities.length ? '' : 'ph'}">${esc(d.universities.join(', ') || 'Выбери вузы')}</span>${CHEV}</button>
        <div class="field-hint" style="margin:7px 4px 0">До 5 вузов. Запросы будут приходить из всех, а лига считается по первому.</div></label>
      <label class="field"><span>Предметы, в которых можешь помочь</span><button class="picker" data-p="subjects"><span class="val ${d.subjects.length ? '' : 'ph'}">${esc(d.subjects.join(', ') || 'Выбери предметы')}</span>${CHEV}</button></label>
      <label class="field"><span>С чем помогаю</span><button class="picker" data-p="work_types">${d.work_types.length
        ? `<span class="kind-rows">${byCategory(d.work_types).map((c) => `<span><i>${esc(c.short)}</i><span>${esc(c.all ? 'Всё' : c.picked.map(kindText).join(', '))}</span></span>`).join('')}</span>`
        : '<span class="val ph">Выбери, с чем помогаешь</span>'}${CHEV}</button></label>
      <label class="field"><span>О себе</span><textarea data-k="about" maxlength="1500" placeholder="Курс, факультет, какие экзамены уже позади, как обычно помогаешь">${esc(d.about)}</textarea></label>
      <label class="field"><span>Цена от, ₽ (необязательно)</span><input type="number" inputmode="numeric" min="0" data-k="price_from" value="${esc(d.price_from)}" placeholder="по договорённости" /></label>
      <div class="card switch" style="margin-bottom:14px"><span>Присылать новые запросы по моим предметам и вузам</span><input type="checkbox" data-n ${d.notify_new ? 'checked' : ''} /></div>
      <button class="btn block" data-save>${ex ? 'Сохранить' : 'Опубликовать анкету'}</button>`;
    $app.querySelectorAll('[data-k]').forEach((i) => i.addEventListener('input', () => (d[i.dataset.k] = i.value)));
    $app.querySelector('[data-n]').addEventListener('change', (e) => (d.notify_new = e.target.checked));
    $app.querySelectorAll('[data-p]').forEach((b) =>
      b.addEventListener('click', (e) => {
        e.preventDefault();
        const k = b.dataset.p;
        if (k === 'universities') return pickFrom({ title: 'Вузы', multi: true, max: 5, options: me.catalog.universities, selected: d.universities, onDone: (v) => ((d.universities = v), draw()) });
        if (k === 'work_types') return pickKinds({ title: 'С чем помогаю', voice: 'give', selected: d.work_types, onDone: (v) => ((d.work_types = v), draw()) });
        pickFrom({ title: 'Предметы', multi: true, options: me.catalog.subjects, selected: d.subjects, onDone: (v) => ((d.subjects = v), draw()) });
      }),
    );
    $app.querySelector('[data-save]').addEventListener('click', (e) => save(e.currentTarget));
  };
  // Закрытая личка: публикацию не пускает сервер, тогда инструкция, а как личка откроется, публикуем снова сами
  const save = async (btn) => {
    if (!d.universities.length) return toast('Выбери хотя бы один вуз');
    if (!d.subjects.length) return toast('Выбери хотя бы один предмет');
    btn.disabled = true;
    try {
      await api('/api/executor', { method: 'PUT', body: d });
      await loadMe();
      tg?.HapticFeedback?.notificationOccurred?.('success');
      toast(ex ? 'Сохранено' : 'Анкета опубликована');
      history.replaceState(null, '', '#executor');
      router();
    } catch (err) {
      btn.disabled = false;
      if (!chatGate(err, 'Анкету', () => save($app.querySelector('[data-save]') || btn))) toast(err.message);
    }
  };
  draw();
}

// Кто нажимал «Написать» в моей анкете, отклике или запросе: вся история, свежие сверху
// Где нажали: в моём запросе, в моём отклике на чужой запрос или без запроса, в анкете (каталог, ссылка)
// либо в профиле заказчика
const contactWhere = (c) =>
  c.request
    ? `${c.request.mine ? 'в твоём запросе' : 'в отклике на запрос'} «${esc(c.request.title)}»`
    : c.role === 'executor' ? 'в твоей анкете' : 'в твоём профиле';
// Под заголовком: откроется ли у людей чат с тобой по кнопке. Это зависит от твоих настроек Telegram: с юзернеймом
// чат открывается сразу, без него бот присылает человеку кнопку для чата, а без юзернейма и со скрытым профилем
// чат не открывается вовсе (у людей кнопка «Попросить написать мне», и написать первым нужно тебе)
const chatNote = (u) =>
  !u.can_open_chat
    ? ''
    : (u.has_username ? 'Кнопка сразу открывает чат с тобой в Telegram. ' : 'Юзернейма у тебя нет, поэтому бот присылает человеку кнопку для чата с тобой. ') +
      'Написал ли человек, мы не видим: если молчит, напиши первым.';
const CHAT_CLOSED = '<div class="warn" style="margin:0 0 10px" data-closed-ui>Чат с тобой по кнопке не открывается: в Telegram скрыт профиль и нет юзернейма. Мы передаём тебе, кто хочет связаться, а написать первым нужно тебе. Задай юзернейм в настройках Telegram, и чат будет открываться сразу. <a data-privacy>Как исправить</a></div>';
async function renderContacts(_, alive) {
  const [{ items, people }, me] = await Promise.all([api('/api/contacts', { fresh: true }), state.me || loadMe()]);
  if (!alive()) return;
  // Новые просмотрены: метка в профиле должна пропасть
  if (state.me?.stats) state.me.stats.contacts_new = state.me.stats.inbox_new = 0;
  // Название точное: приложение видит только нажатие кнопки, само сообщение уходит в Telegram мимо нас
  const head = `<h1>Кто нажал «Написать»</h1>`;
  const note = chatNote(me.user);
  const closed = me.user.can_open_chat ? '' : CHAT_CLOSED;
  if (!items.length) {
    $app.innerHTML = head + (closed || `<p class="sub" style="margin:-4px 0 0">${note}</p>`) + emptyState({
      icon: 'chat', color: 'var(--c-sky)', center: true, title: 'Пока никто',
      text: state.me?.executor
        ? 'Когда кто-то нажмёт «Написать» в твоей анкете или отклике, он появится здесь. Бот тоже пришлёт уведомление.'
        : 'Когда кто-то нажмёт «Написать» в твоём профиле или запросе, он появится здесь. Бот тоже пришлёт уведомление.',
      actions: state.me?.executor ? [] : ['<button class="btn small soft" data-href="executor/edit">Заполнить анкету исполнителя</button>'],
    });
    bindHrefs();
    return;
  }
  const fresh = items.filter((c) => c.is_new).length;
  // Сводка: сколько человек и сколько из них новых. Число нажатий нужно, только если кто-то нажимал не раз
  const summary = [
    `${people} ${plural(people, 'человек', 'человека', 'человек')}`,
    items.length > people ? `${items.length} ${plural(items.length, 'нажатие', 'нажатия', 'нажатий')}` : '',
    fresh ? `<b class="new-count">${fresh} ${plural(fresh, 'новое', 'новых', 'новых')}</b>` : '',
  ].filter(Boolean).join(' · ');
  // Карточка как у исполнителя в каталоге: кто и когда сверху, откуда и «Написать» в нижней строке
  $app.innerHTML = `${head}
    ${closed}<p class="sub" style="margin:-4px 0 12px">${[note, summary].filter(Boolean).join('<br>')}</p>
    <div class="list-gap">${items.map((c) => `
      <div class="card tap contact-item${c.is_new ? ' is-new' : ''}" data-href="user/${c.user.id}/${c.role === 'executor' ? 'customer' : 'executor'}">
        <div class="ex-head">${avatar(c.user)}<div class="grow" style="min-width:0">
          <div class="ex-name"><span class="ex-nm">${esc(c.user.name)}</span>${c.is_new ? '<span class="badge new">новое</span>' : ''}</div>
          <div class="sub ellipsis">${[c.user.username ? '@' + esc(c.user.username) : '', ago(c.created_at)].filter(Boolean).join(' · ')}</div>
        </div></div>
        <div class="ex-foot">
          <span class="sub contact-where">${c.request ? `<span class="link" role="link" data-href="request/${c.request.id}">${contactWhere(c)}</span>` : contactWhere(c)}</span>
          <button class="btn small soft" data-contact="${c.user.id}" data-as="${c.role === 'executor' ? 'customer' : 'executor'}">${ICON.send}Написать</button>
        </div>
      </div>`).join('')}</div>`;
  $app.querySelectorAll('[data-contact]').forEach((b) => b.addEventListener('click', () => contact(Number(b.dataset.contact), undefined, b.dataset.as)));
  bindHrefs();
}

async function renderPayments(_, alive) {
  const { items } = await api('/api/payments');
  if (!alive()) return;
  const names = { placement: 'Размещение анкеты', bump: 'Анкета в топе', request_bump: 'Запрос в топе' };
  $app.innerHTML = `<h1>История оплат</h1>${
    items.length
      ? `<div class="menu">${items.map((p) => `<div class="row between" style="padding:12px 14px;gap:12px"><div><div>${names[p.product] || esc(p.product)}</div><div class="sub">${fmtDateTime(p.created_at)}${p.status === 'refunded' ? ' · звёзды вернули' : ''}</div></div><b class="nowrap${p.status === 'refunded' ? ' muted' : ''}">${p.status === 'refunded' ? '<s>' : ''}−${fmtNum(p.stars)} ⭐${p.status === 'refunded' ? '</s>' : ''}</b></div>`).join('')}</div>`
      : emptyState({ icon: 'star', title: 'Оплат пока не было', text: 'Пользоваться Comn Course можно бесплатно. Звёзды нужны только для продвижения в топ.' })
  }<div class="card help-card"><div class="grow"><b>Оплата прошла, а продвижение не включилось?</b><div class="sub">Напиши нам, и мы вернём звёзды.</div></div><button class="btn small soft" data-support>Написать</button></div>`;
  $app.querySelector('[data-support]').addEventListener('click', () => supportSheet('payment'));
}

// Написать команде прямо из приложения: сообщение уходит админам, отвечают в личке Telegram
function supportSheet(topic = '') {
  openSheet(
    'Написать команде',
    `<p class="sub">${topic === 'payment' ? 'Опиши, что случилось с оплатой: когда она была и что не включилось.' : 'Вопрос, идея или проблема: читаем всё.'} Ответим в личке Telegram.</p>
     <textarea data-t maxlength="1500" placeholder="${topic === 'payment' ? 'Например: звёзды списались, а анкета в топ не поднялась' : 'Напиши сообщение'}"></textarea>
     <button class="btn block" style="margin-top:12px" data-send>Отправить</button>`,
    (s) =>
      s.querySelector('[data-send]').addEventListener('click', async (e) => {
        const text = s.querySelector('[data-t]').value.trim();
        if (!text) return toast('Напиши пару слов');
        e.target.disabled = true;
        try {
          await api('/api/support', { method: 'POST', body: { text, topic } });
          closeSheet();
          tg?.HapticFeedback?.notificationOccurred?.('success');
          toast('Передали команде. Ответим в личке');
        } catch (err) {
          e.target.disabled = false;
          toast(err.message);
        }
      }),
  );
}

// Правила: тот же текст, что бот присылает по /terms
async function renderRules(_, alive) {
  const { title, items } = await api('/api/rules');
  if (!alive()) return;
  $app.innerHTML = `<h1>${esc(title)}</h1>
    <div class="card steps">${items.map((t, i) => `<div class="step"><span class="step-n">${i + 1}</span><div class="grow rule">${esc(t)}</div></div>`).join('')}</div>
    <div class="card help-card"><div class="grow"><b>Остались вопросы?</b><div class="sub">Напиши нам, ответим в личке Telegram.</div></div><button class="btn small soft" data-support>Написать</button></div>`;
  $app.querySelector('[data-support]').addEventListener('click', () => supportSheet());
}

// Партнёрская программа Telegram: звёзды за приглашённых друзей
async function renderEarn(_, alive) {
  const d = await api('/api/affiliate');
  if (!alive()) return;
  if (!d.enabled) {
    $app.innerHTML = `<h1>Звёзды за друзей</h1>${emptyState({ icon: 'star', center: true, title: 'Скоро запустим', text: 'Партнёрская программа пока не работает. Бот напишет, когда она заработает.' })}`;
    return;
  }
  const pct = fmtNum(d.percent);
  const s = d.stats;
  const names = { bump: 'Анкета в топе', request_bump: 'Запрос в топе' };
  const term = d.months ? `${d.months} ${plural(d.months, 'месяц', 'месяца', 'месяцев')} после того, как друг пришёл` : 'без ограничения по сроку';
  $app.innerHTML = `
    <h1>Звёзды за друзей</h1>
    <div class="earn-hero">
      <div class="earn-big">${pct}%</div>
      <div class="earn-lead">со ставок приглашённых друзей на продвижение, ${term}</div>
      <div class="earn-ex">Ставка друга ${d.example.bid} ⭐, тебе ${fmtNum(d.example.reward)} ⭐</div>
    </div>
    <div class="stat-row fit" style="margin:12px 0;${tileVar([`${fmtNum(s.earned)} ⭐`, fmtNum(s.invited)])}">
      <div class="stat"><div class="num">${fmtNum(s.earned)} ⭐</div><div class="lbl">начислил Telegram</div></div>
      <div class="stat"><div class="num">${fmtNum(s.invited)}</div><div class="lbl">${plural(s.invited, 'приглашённый', 'приглашённых', 'приглашённых')}${s.executors ? `, из них ${s.executors} ${plural(s.executors, 'исполнитель', 'исполнителя', 'исполнителей')}` : ''}</div></div>
    </div>
    <h2>Как начать</h2>
    <div class="card steps">
      <div class="step"><span class="step-n${d.link ? ' done' : ''}">${d.link ? '✓' : '1'}</span><div class="grow">
        <b>Вступи в партнёрскую программу</b>
        ${d.link ? '' : `<div class="sub">В профиле бота нажми «Партнёрская программа», затем «Участвовать». Telegram выдаст личную ссылку. Если пункта нет, обнови Telegram.</div>
        ${d.join_url ? '<button class="btn small" data-join>Открыть профиль бота</button>' : ''}`}
      </div></div>
      <div class="step"><span class="step-n${d.link ? ' done' : ''}">${d.link ? '✓' : '2'}</span><div class="grow">
        <div class="row between"><b data-title>${d.link ? 'Ссылка сохранена' : 'Вставь ссылку сюда'}</b>${d.link ? '<button class="btn ghost small" data-replace>Заменить</button>' : ''}</div>
        ${d.link
          ? `<div class="link-pill" data-pill>${esc(d.link.replace(/^https?:\/\//, ''))}</div>`
          : '<div class="sub">Скопируй ссылку в профиле бота, вернись и нажми «Вставить»: она сохранится сама. Или просто перешли её боту в чат.</div>'}
        <div class="link-box" data-linkbox ${d.link ? 'hidden' : ''}>
          <div class="link-field">
            <input type="text" data-link inputmode="url" enterkeyhint="done" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="t.me/${esc(d.bot || 'bot')}?start=_tgr_…" aria-label="Партнёрская ссылка" />
            <button class="btn small" data-paste>Вставить</button>
          </div>
          <div class="field-hint" data-hint></div>
        </div>
      </div></div>
      <div class="step"><span class="step-n">3</span><div class="grow">
        <b>Позови однокурсников</b>
        <div class="sub">Отправь ссылку в чат группы или потока, друзьям или в свой канал.${d.link ? '' : ' Кнопки заработают, когда сохранишь ссылку.'}</div>
        <div class="row" style="flex-wrap:wrap;gap:8px">
          <button class="btn small" data-share ${d.link ? '' : 'disabled'}>Поделиться</button>
          <button class="btn small soft" data-copy ${d.link ? '' : 'disabled'}>Скопировать</button>
        </div>
      </div></div>
    </div>
    ${d.recent.length ? `<h2>Начисления</h2><div class="menu">${d.recent.map((p) => `<div class="row between" style="padding:12px 14px"><div><div>${names[p.product] || 'Оплата звёздами'}</div><div class="sub">${fmtDateTime(p.created_at)}${p.refunded ? ' · платёж вернули' : ''}</div></div><b class="${p.refunded ? 'muted' : ''}">${p.refunded ? '<s>' : ''}+${fmtNum(p.stars)} ⭐${p.refunded ? '</s>' : ''}</b></div>`).join('')}</div>` : ''}
    <h2>Важно знать</h2>
    <div class="card sub earn-rules">
      <p>Засчитываются только те, кто впервые открыл Comn Course по твоей ссылке.</p>
      <p>Звёзды начисляет сам Telegram на твой баланс: Настройки → Мои звёзды. Потратить их можно через 21 день. Если платёж вернут, Telegram может списать начисление.</p>
      <p>Ведёшь канал? При вступлении выбери его получателем, и звёзды пойдут на баланс канала.</p>
      <p>Не рассылай ссылку незнакомым и не спамь в чужих чатах: за это Telegram ограничивает аккаунт.</p>
    </div>`;
  state.earnLink = d.link || null;
  $app.querySelector('[data-join]')?.addEventListener('click', () => {
    haptic();
    joinGuide(d);
  });
  // Ссылку сохраняем сами, как только она оказалась в поле: кнопкой «Вставить», вставкой или вводом
  const input = $app.querySelector('[data-link]');
  const $hint = $app.querySelector('[data-hint]');
  const hint = (text, bad = false) => {
    $hint.textContent = text || '';
    $hint.classList.toggle('bad', bad);
  };
  let saving = false;
  let typingTimer;
  const save = async (raw) => {
    clearTimeout(typingTimer);
    if (saving || !input.isConnected) return;
    saving = true;
    hint('Сохраняю…');
    try {
      await api('/api/affiliate', { method: 'PUT', body: { link: raw } });
      tg?.HapticFeedback?.notificationOccurred?.('success');
      toast('Ссылка сохранена');
      input.blur();
      router();
    } catch (err) {
      tg?.HapticFeedback?.notificationOccurred?.('error');
      hint(err.message, true);
    } finally {
      saving = false;
    }
  };
  const NOT_LINK = 'Это не партнёрская ссылка. Скопируй её в профиле бота: «Партнёрская программа».';
  input.addEventListener('paste', () =>
    setTimeout(() => {
      const v = input.value.trim();
      if (looksLikeAffLink(v)) save(v);
      else if (v) hint(NOT_LINK, true);
    }),
  );
  input.addEventListener('input', () => {
    hint('');
    clearTimeout(typingTimer);
    typingTimer = setTimeout(() => looksLikeAffLink(input.value) && save(input.value.trim()), 600);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    if (input.value.trim()) save(input.value.trim());
  });
  // «Вставить»: читаем буфер (на iOS появится пузырёк «Вставить», его нужно нажать).
  // Где буфер недоступен (Android, часть компьютеров), ставим курсор в поле и подсказываем
  $app.querySelector('[data-paste]').addEventListener('click', async () => {
    haptic();
    const manual = () => {
      input.focus();
      hint('Нажми на поле, подержи палец и выбери «Вставить»');
    };
    if (!navigator.clipboard?.readText) return manual();
    let done = false;
    // На Android чтение буфера иногда просто не отвечает: не ждём дольше секунды
    const slow = /android/i.test(tg?.platform || navigator.userAgent) ? setTimeout(() => done || manual(), 1000) : 0;
    let text = '';
    try {
      text = ((await navigator.clipboard.readText()) || '').trim();
    } catch {}
    done = true;
    clearTimeout(slow);
    if (!input.isConnected) return;
    if (!text) return manual();
    if (!looksLikeAffLink(text)) return hint(NOT_LINK, true);
    input.value = text;
    save(text);
  });
  $app.querySelector('[data-replace]')?.addEventListener('click', (e) => {
    e.currentTarget.hidden = true;
    $app.querySelector('[data-pill]').hidden = true;
    $app.querySelector('[data-title]').textContent = 'Вставь новую ссылку';
    $app.querySelector('[data-linkbox]').hidden = false;
    input.focus();
  });
  $app.querySelector('[data-share]').addEventListener('click', () => {
    haptic();
    openTg(`https://t.me/share/url?url=${encodeURIComponent(d.link)}&text=${encodeURIComponent(d.share_text)}`);
  });
  $app.querySelector('[data-copy]').addEventListener('click', async () => toast((await copyText(d.link)) ? 'Ссылка скопирована' : 'Не получилось скопировать, выдели ссылку в поле выше'));
}

// Прямой ссылки на экран партнёрки бота у Telegram нет: ведём в профиль бота
// и заранее показываем, куда там нажать. Картинки нарисованы вёрсткой, чтобы не зависеть от языка и темы
function joinGuide(d) {
  const mock = (body) => `<div class="tg-mock">${body}</div>`;
  const step = (n, text, pic) => `<div class="guide-step"><span class="step-n">${n}</span><div class="grow"><div>${text}</div>${pic}</div></div>`;
  openSheet(
    'Как получить ссылку',
    `<p class="sub" style="margin:0 0 12px">Ссылку выдаёт сам Telegram, это 3 нажатия.</p>
     ${step(1, 'В профиле бота нажми <b>«Партнёрская программа»</b>', mock(`<div class="tg-row">Уведомления</div><div class="tg-row hot">⭐ Партнёрская программа<span>${fmtNum(d.percent)}%</span></div><div class="tg-row">Поделиться</div>`))}
     ${step(2, 'Нажми <b>«Участвовать»</b>', mock(`<div class="tg-title">${fmtNum(d.percent)}% с каждой оплаты</div><div class="tg-btn hot">Участвовать</div>`))}
     ${step(3, 'Нажми <b>«Копировать»</b>, вернись сюда и нажми <b>«Вставить»</b>', mock(`<div class="tg-link">t.me/${esc(d.bot || 'bot')}?start=_tgr_…</div><div class="tg-btn hot">Копировать</div>`))}
     <p class="sub" style="margin:4px 0 12px">Нет пункта «Партнёрская программа»? Обнови Telegram.</p>
     <button class="btn block" data-go>Открыть профиль бота</button>`,
    (sh) =>
      sh.querySelector('[data-go]').addEventListener('click', () => {
        closeSheet();
        state.earnJoinOpened = true; // когда вернётся в приложение, подсветим «Вставить»
        openTg(d.join_url);
      }),
  );
}

// Вернулись в приложение (свернули его ради профиля бота или чата с ботом).
// На экране партнёрки проверяем, не сохранилась ли ссылка (например, её переслали боту),
// а если человек ходил за ссылкой, подсвечиваем кнопку «Вставить».
let lastReturn = 0;
async function onAppReturn() {
  if (document.hidden || location.hash !== '#earn' || Date.now() - lastReturn < 1500) return;
  lastReturn = Date.now();
  let d;
  try {
    d = await api('/api/affiliate', { fresh: true });
  } catch {
    return;
  }
  if (location.hash !== '#earn' || !d.enabled) return;
  if ((d.link || null) !== state.earnLink) {
    if (d.link) toast('Ссылка сохранена');
    return router();
  }
  const b = !d.link && state.earnJoinOpened && $app.querySelector('[data-paste]');
  if (!b) return;
  b.classList.remove('pulse');
  void b.offsetWidth; // перезапуск анимации
  b.classList.add('pulse');
  b.scrollIntoView({ block: 'center', behavior: 'smooth' });
}
tg?.onEvent?.('activated', onAppReturn);
document.addEventListener('visibilitychange', onAppReturn);

// На телефоне, пока открыта клавиатура, прячем таббар и плавающую кнопку: иначе они висят над клавиатурой
if (matchMedia('(pointer: coarse)').matches) {
  const isField = (el) => !!el?.matches?.('input:not([type=checkbox]):not([type=radio]):not([type=range]), textarea');
  const sync = () => document.documentElement.classList.toggle('typing', isField(document.activeElement));
  document.addEventListener('focusin', sync);
  document.addEventListener('focusout', () => setTimeout(sync, 60));
}

// ---------- старт ----------
async function boot() {
  // Telegram открывает приложение с параметрами запуска в адресе. Без своего адреса: #tgWebAppData=…,
  // с адресом из кнопки бота (#request/45): #request/45?tgWebAppData=…. telegram-web-app.js их уже прочитал
  // и сохранил. Отрезаем параметры и оставляем адрес экрана: иначе онбординг не срабатывал, а кнопки бота
  // («Оценить», «Посмотреть и откликнуться») открывали главную, потому что роутер не узнавал адрес
  const tgAt = location.hash.indexOf('tgWebApp');
  if (tgAt >= 0) {
    const route = location.hash.slice(0, tgAt).replace(/[?&]+$/, '');
    history.replaceState(null, '', location.pathname + location.search + (route.length > 1 ? route : ''));
  }
  // вне Telegram (браузер, ?dev=1) берём тему системы
  if (!tg?.initData && matchMedia('(prefers-color-scheme: dark)').matches) document.documentElement.classList.add('dark');
  if (tg) {
    tg.ready();
    tg.expand();
    // На телефоне открываемся на весь экран, на компьютере оставляем обычное окно
    if (['ios', 'android'].includes(tg.platform) && tg.isVersionAtLeast?.('8.0')) {
      tg.requestFullscreen?.();
      tg.disableVerticalSwipes?.();
    }
    if (tg.colorScheme === 'dark') document.documentElement.classList.add('dark');
    tg.onEvent?.('themeChanged', () => document.documentElement.classList.toggle('dark', tg.colorScheme === 'dark'));
    const paint = () => {
      const c = tg.colorScheme === 'dark' ? '#1c1b19' : '#f5f4ef';
      tg.setHeaderColor?.(c);
      tg.setBackgroundColor?.(c);
      tg.setBottomBarColor?.(c);
    };
    paint();
    tg.onEvent?.('themeChanged', paint);
    tg.BackButton.onClick(() => (history.length > 1 ? history.back() : go('home')));
  }
  try {
    await loadMe();
    await migrateFlags();
  } catch (e) {
    // 401 и 403 (не из Telegram, блокировка) повтором не лечатся, а обрыв связи лечится
    $app.innerHTML = emptyState({
      icon: e.status ? 'lock' : 'alert', color: e.status ? 'var(--c-sky)' : 'var(--c-pink)', center: true,
      title: e.status ? esc(e.message) : 'Не получилось загрузить', text: e.status ? '' : esc(e.message),
      actions: e.status ? [] : ['<button class="btn small" onclick="location.reload()">Попробовать ещё раз</button>'],
    });
    return;
  }
  // Диплинк: t.me/бот/app?startapp=user_123 или request_45
  const sp = tg?.initDataUnsafe?.start_param || '';
  const m = sp.match(/^(user|request)_(\d+)$/);
  if (m && !location.hash) history.replaceState(null, '', `#${m[1]}/${m[2]}`);
  else if (sp === 'earn' && !location.hash) history.replaceState(null, '', '#earn');
  else if (!location.hash && !flag('onboarded') && !state.me.executor) history.replaceState(null, '', '#welcome');
  window.addEventListener('hashchange', router);
  router();
}
boot();
