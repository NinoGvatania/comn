#!/usr/bin/env node
// Страницы вузов Comn Course: список comncourse.com/vuz/ и страница comncourse.com/vuz/<slug>/ для каждого вуза
// из каталога приложения (src/catalog.js). Тексты о вузах лежат в vuz/universities.mjs. Без зависимостей, Node 18+.
//
//   node vuz/build.mjs           собрать landing/vuz/ и обновить адреса /vuz/ в landing/sitemap.xml
//   node vuz/build.mjs --check   только проверить данные, ничего не записывать
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { UNIVERSITY_GROUPS } from '../src/catalog.js';
import { CITIES, TYPES, UNIVERSITIES } from './universities.mjs';
import { readSitemap, updateSitemap } from '../scripts/sitemap.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'landing', 'vuz');
const SITE = 'https://comncourse.com';
const BOT = 'https://t.me/ComnCourseBot';
const METRIKA_ID = '115191146';
const args = new Set(process.argv.slice(2));

const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Moscow' }).format(new Date());
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const nb = (s) => s.replace(/(^|[\s(«])([а-яёa-z]{1,2}) /giu, '$1$2\u00a0').replace(/ им\. /g, ' им.\u00a0').replace(/(?<=^|[\s(])([А-ЯЁ]\.) (?=[А-ЯЁ])/gu, '$1\u00a0'); // короткие слова и инициалы не висят в конце строки
const t2h = (s) => nb(esc(s)); // текст в html
const strip = (html) => html.replace(/<[^>]+>/g, '').replace(/&nbsp;|\u00a0/g, ' ').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const lc = (s) => (/^[А-ЯЁ][а-яё]/.test(s) ? s[0].toLowerCase() + s.slice(1) : s); // «Высшая математика» → «высшая математика», «Python» как есть
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const vo = (w) => (/^[ВвФф][^аеёиоуыэюяАЕЁИОУЫЭЮЯ]/.test(w) && !/^[А-ЯЁA-Z]{2}/.test(w) ? 'во' : 'в'); // «во Владимире», но «в ВШЭ»
const plural = (n, one, few, many) => { const a = n % 10, b = n % 100; return a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 12 || b > 14) ? few : many; };
const TR = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya' };
const translit = (s) => [...s.toLowerCase()].map((c) => TR[c] ?? c).join('').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const COLORS = { yellow: '#ffd84d', orange: '#ff9a1a', sky: '#a9cde4', pink: '#f7b9b2', lime: '#d4f05a', indigo: '#8f8eff' };
const POSTER = ['orange', 'sky', 'pink', 'lime', 'yellow'];

// ---------- проверка данных: каждый вуз каталога должен быть в universities.mjs, и наоборот ----------
const catalog = UNIVERSITY_GROUPS.flatMap((g) => g.items);
const problems = [];
const byName = new Map();
const slugs = new Set();
for (const u of UNIVERSITIES) {
  const at = `vuz/universities.mjs, «${u.name}»`;
  if (byName.has(u.name)) problems.push(`${at}: вуз записан дважды`);
  byName.set(u.name, u);
  if (!catalog.includes(u.name)) problems.push(`${at}: такого названия нет в src/catalog.js (оно должно совпадать буква в букву)`);
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(u.slug || '')) problems.push(`${at}: slug только из латиницы, цифр и дефиса`);
  else if (slugs.has(u.slug)) problems.push(`${at}: slug ${u.slug} уже занят`);
  slugs.add(u.slug);
  if (!u.short) problems.push(`${at}: не заполнено поле short`);
  if (!CITIES[u.city]) problems.push(`${at}: города «${u.city}» нет в CITIES`);
  if (!TYPES[u.type]) problems.push(`${at}: профиля «${u.type}» нет в TYPES`);
  if (u.subjects && u.subjects.length < 6) problems.push(`${at}: в subjects нужно хотя бы 6 предметов`);
  if (u.demo && (u.demo.length !== 2 || !u.demo.every(Boolean))) problems.push(`${at}: demo это [предмет, что нужно]`);
  if (u.aka && !Array.isArray(u.aka)) problems.push(`${at}: aka это список`);
}
for (const n of catalog) if (!byName.has(n)) problems.push(`В src/catalog.js есть «${n}», а в vuz/universities.mjs его нет: добавьте вуз туда (name, slug, short, city, type)`);
if (problems.length) {
  console.error(`Страницы вузов не собраны:\n- ${problems.join('\n- ')}`);
  process.exit(1);
}

// ---------- вузы в порядке каталога приложения ----------
const unis = catalog.map((name, i) => {
  const u = byName.get(name);
  const t = TYPES[u.type];
  const c = CITIES[u.city];
  return {
    ...u, t, i,
    gen: u.gen || u.short,
    prep: u.prep || u.short,
    full: u.full || u.name,
    kind: u.kind || t.kind,
    aka: u.aka || [],
    subjects: u.subjects || t.subjects,
    demo: u.demo || t.demo,
    cityGen: c.gen,
    cityPrep: c.prep,
    cityId: translit(u.city),
    color: POSTER[i % POSTER.length],
    url: `${SITE}/vuz/${u.slug}/`,
  };
});
const cityNames = [...new Set(unis.map((u) => u.city))].sort((a, b) => {
  const top = ['Москва', 'Санкт-Петербург'];
  return (top.includes(a) ? top.indexOf(a) : 9) - (top.includes(b) ? top.indexOf(b) : 9) || a.localeCompare(b, 'ru');
});
const cities = cityNames.map((name) => ({ name, id: translit(name), unis: unis.filter((u) => u.city === name) }));
const N = unis.length;
const NC = cities.length;

console.log(`Вузов: ${N}, городов: ${NC}, со своим описанием: ${unis.filter((u) => u.note).length}`);
if (args.has('--check')) process.exit(0);

// ---------- статьи журнала для блока «Полезное перед сессией» ----------
function readArticles() {
  const dir = path.join(ROOT, 'media', 'articles');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.md')).map((f) => {
    const m = fs.readFileSync(path.join(dir, f), 'utf8').replace(/\r\n/g, '\n').match(/^---\n([\s\S]*?)\n---\n/);
    const meta = {};
    if (m) for (const line of m[1].split('\n')) { const kv = line.match(/^(\w+):\s*(.*)$/); if (kv) meta[kv[1]] = kv[2].replace(/^"(.*)"$/, '$1').trim(); }
    return meta;
  }).filter((a) => a.slug && a.title && a.date && a.date <= today)
    .sort((x, y) => y.date.localeCompare(x.date) || x.slug.localeCompare(y.slug));
}
const articles = readArticles().slice(0, 3);

// ---------- иконки и общие куски ----------
const svg = (body, cls = 'ic') => `<svg class="${cls}" aria-hidden="true" viewBox="0 0 24 24">${body}</svg>`;
const ICON = {
  tg: svg('<path d="M21 3 3.5 10.2l6.8 2.9L13.2 20 21 3Z"/><path d="m10.3 13.1 4.2-4.2"/>'),
  pin: svg('<path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11Z"/><circle cx="12" cy="10" r="2.4"/>'),
  doc: svg('<path d="M14 3.5H7a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8.5Z"/><path d="M14 3.5v5h5M9 13h6M9 16.5h4"/>'),
  cal: svg('<rect x="3.5" y="5" width="17" height="15" rx="3.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/>'),
  cap: svg('<path d="M2.5 9.5 12 5l9.5 4.5L12 14z"/><path d="M6.5 11.6v4.2c3.3 2.3 7.7 2.3 11 0v-4.2"/><path d="M21.5 9.5v5"/>'),
  star: svg('<path d="M12 3.5 14.4 9l5.6.5-4.3 3.7 1.3 5.6L12 15.9l-5 2.9 1.3-5.6L4 9.5 9.6 9z"/>'),
  chat: svg('<path d="M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-4.5 3.5V17A2.5 2.5 0 0 1 4 14.5Z"/>'),
  search: svg('<circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5"/>'),
};
const SUN = '<svg class="sun" viewBox="0 0 300 300" aria-hidden="true"><g class="rays" fill="#141413">' +
  [0, 40, 80, 120, 160, 200, 240, 280, 320].map((r) => `<rect x="139" y="-6" width="22" height="92" rx="11" transform="rotate(${r} 150 150)"/>`).join('') +
  '</g><circle cx="150" cy="150" r="80" fill="#ffd84d" stroke="#141413" stroke-width="6"/><path d="M104 122a52 52 0 0 1 34-30" stroke="#fff" stroke-width="9" stroke-linecap="round" fill="none" opacity=".8"/><circle cx="128" cy="146" r="7" fill="#141413"/><circle cx="170" cy="146" r="7" fill="#141413"/><circle cx="112" cy="166" r="9" fill="#f7b9b2"/><circle cx="186" cy="166" r="9" fill="#f7b9b2"/><path d="M130 170q20 18 40 0" stroke="#141413" stroke-width="6.5" fill="none" stroke-linecap="round"/></svg>';
// Кнопка в бота. Метку источника (vuz_<slug>_ask и т.п.) подставляет скрипт внизу страницы, здесь запасная
const botLink = (label, role, text, cls) => `<a class="btn ${cls}" href="${BOT}?start=${[label, role].filter(Boolean).join('_')}" data-bot="${role}" target="_blank" rel="noopener">${cls.includes('dark') ? ICON.tg : ''}${text}</a>`;
const org = { '@type': 'Organization', '@id': `${SITE}/#org`, name: 'Comn Course', url: `${SITE}/`, logo: `${SITE}/logo-512.png` };
const FACTS = `<ul class="facts">
    <li><b style="--c:var(--yellow)">0&nbsp;₽</b><span>за&nbsp;запросы, анкеты и&nbsp;отклики</span></li>
    <li><b style="--c:var(--lime)">0&nbsp;%</b><span>комиссии сервису</span></li>
    <li><b style="--c:var(--sky)">Свой вуз</b><span>те&nbsp;же преподаватели</span></li>
    <li><b style="--c:var(--pink)">Telegram</b><span>без сайтов и&nbsp;регистрации</span></li>
  </ul>`;

function head({ title, description, url, ld, label }) {
  return `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${url}">
<meta name="robots" content="index, follow, max-image-preview:large">
<meta property="og:site_name" content="Comn Course">
<meta property="og:locale" content="ru_RU">
<meta property="og:type" content="website">
<meta property="og:url" content="${url}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:image" content="${SITE}/og.png">
<meta name="twitter:card" content="summary_large_image">
<script type="application/ld+json">
${JSON.stringify(ld, null, 1)}
</script>
<link rel="preload" href="/fonts/delagothic-cyrillic.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/fonts/onest-cyrillic.woff2" as="font" type="font/woff2" crossorigin>
<link rel="icon" href="/favicon.ico" sizes="32x32">
<link rel="icon" href="/logo.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/logo-180.png">
<meta name="theme-color" content="#f5f4ef">
<link rel="stylesheet" href="/vuz/vuz.css?v=${cssVersion}">
</head>
<body>
<div class="bg" aria-hidden="true"><i style="--c:#ffb55a;--s:min(900px,150vw);top:-320px;right:-24%;opacity:.5"></i><i style="--c:#a9cde4;--s:min(860px,150vw);top:640px;left:-34%;opacity:.55"></i><i style="--c:#d4f05a;--s:min(860px,150vw);top:1700px;right:-34%;opacity:.45"></i><i style="--c:#f7b9b2;--s:min(860px,150vw);top:2800px;left:-34%;opacity:.5"></i></div>
<header class="top">
  <a class="logo" href="/"><img src="/logo.svg" alt="" width="32" height="32">Comn Course</a>
  <a class="sect" href="/vuz/">Вузы</a>
  ${botLink(label, '', `<span>Открыть<span class="w"> в Telegram</span></span>`, 'dark sm')}
</header>
`;
}

function foot(label, extra = '') {
  return `
<footer class="foot">
  <div class="wrap foot-row">
    <a class="logo" href="/"><img src="/logo.svg" alt="" width="28" height="28">Comn Course</a>
    <nav><a href="/">О сервисе</a><a href="/vuz/">Вузы</a><a href="/media/">Журнал</a></nav>
    <a class="bot" href="${BOT}?start=${label}" data-bot="" target="_blank" rel="noopener">@ComnCourseBot</a>
  </div>
  <p class="wrap copy">© ${today.slice(0, 4)}. Студенты помогают студентам.</p>
</footer>
<script>
var BOT = "${BOT}", METRIKA_ID = "${METRIKA_ID}", LABEL = "${label}";
(function () {
  /* Метка источника для бота: ${label}, ${label}_ask, ${label}_help + utm_source и utm_campaign из адреса */
  var q = new URLSearchParams(location.search);
  var clean = function (s) { return (s || "").toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 20); };
  var tail = [clean(q.get("utm_source")), clean(q.get("utm_campaign"))].filter(Boolean);
  document.querySelectorAll("a[data-bot]").forEach(function (a) {
    var role = a.getAttribute("data-bot");
    a.href = BOT + "?start=" + [LABEL, role].concat(tail).filter(Boolean).join("_").slice(0, 64);
    a.addEventListener("click", function () {
      try { if (window.ym) ym(+METRIKA_ID, "reachGoal", role ? "bot_" + role : "bot"); } catch (e) {}
    });
  });
})();${extra}
(function(m,e,t,r,i,k,a){m[i]=m[i]||function(){(m[i].a=m[i].a||[]).push(arguments)};m[i].l=1*new Date();
for (var j = 0; j < document.scripts.length; j++) {if (document.scripts[j].src === r) { return; }}
k=e.createElement(t),a=e.getElementsByTagName(t)[0],k.async=1,k.src=r,a.parentNode.insertBefore(k,a)
})(window, document, "script", "https://mc.yandex.ru/metrika/tag.js?id=" + METRIKA_ID, "ym");
ym(+METRIKA_ID, "init", { ssr: true, webvisor: true, clickmap: true, referrer: document.referrer, url: location.href, accurateTrackBounce: true, trackLinks: true });
</script>
<noscript><div><img src="https://mc.yandex.ru/watch/${METRIKA_ID}" style="position:absolute;left:-9999px" alt=""></div></noscript>
</body>
</html>
`;
}

const finalBlock = (label, h2, p) => `<section class="final">
    ${SUN}
    <h2>${h2}</h2>
    <p>${p}</p>
    <div class="ctas">${botLink(label, 'ask', 'Мне нужна помощь', 'dark')}${botLink(label, 'help', 'Хочу помогать', '')}</div>
  </section>`;

const articleCards = () => articles.length ? `<section class="sec">
    <div class="head"><h2>Полезное перед сессией</h2><p>Статьи из&nbsp;<a href="/media/">журнала Comn Course</a>.</p></div>
    <ul class="cards">${articles.map((a) => `<li><a class="card" href="/media/${a.slug}/" style="--c:${COLORS[a.color] || COLORS.yellow}">
      <span class="pill">${esc(a.tag || 'Журнал')}</span>
      <h3>${t2h(a.title)}</h3>
      <p>${t2h(a.description || '')}</p>
    </a></li>`).join('')}</ul>
  </section>` : '';

// Ссылки на соседей: следующие по списку вузы, по кругу. Так на каждую страницу ведут ссылки с нескольких других
const around = (list, u, n) => {
  const i = list.indexOf(u);
  const rest = i < 0 ? list : [...list.slice(i + 1), ...list.slice(0, i)];
  return rest.slice(0, n);
};
const uniChips = (list) => `<ul class="unis">${list.map((x) => `<li><a href="/vuz/${x.slug}/" title="${esc(x.full)}">${esc(x.short)}</a></li>`).join('')}</ul>`;

// Название вуза в заголовке на оранжевой плашке. Короткое стоит в одну строку. Длинное на телефоне
// (а самое длинное и на компьютере) переносится по словам: «им. Баумана» и слова с дефисом не разрываются.
// --wm и --wd: ширина самого длинного неразрывного куска заголовка в em (на телефоне и на компьютере),
// по ней CSS уменьшает шрифт, если иначе строка не влезет в экран.
const ems = (s) => [...s].reduce((a, ch) => a + (/[A-ZА-ЯЁ]/.test(ch) ? 0.9 : /[a-zа-яё0-9]/.test(ch) ? 0.74 : 0.36), 0);
function markFor(gen) {
  const words = gen.split(' ');
  const groups = [];
  for (let i = 0; i < words.length; i++) {
    if (/^им\.$/.test(words[i]) && words[i + 1]) { groups.push(`${words[i]} ${words[i + 1]}`); i++; } else groups.push(words[i]);
  }
  const full = ems(gen);
  const widest = Math.max(...groups.map(ems));
  const cls = full <= 8.5 ? '' : full <= 13 ? 'm' : 'l';
  const base = ems('студентам');
  const pad = 0.8; // поля плашки и запас
  return {
    cls,
    html: groups.map((g) => (g.includes('-') ? `<span class="nw">${esc(g).replace(/ /g, '&nbsp;')}</span>` : esc(g).replace(/ /g, '&nbsp;'))).join(' '),
    wm: (Math.max(base, cls ? widest : full) + pad).toFixed(2),
    wd: (Math.max(base, cls === 'l' ? widest : full) + pad).toFixed(2),
  };
}

// Совет по профилю не повторяем, если заметка о вузе уже говорит о том же (общие пары слов)
const pairs = (s) => { const w = s.toLowerCase().replace(/[^а-яёa-z0-9 ]/g, ' ').split(/\s+/).filter((x) => x.length > 3); return new Set(w.slice(1).map((x, i) => `${w[i]} ${x}`)); };
const repeats = (note, tip) => { const a = pairs(note); return [...pairs(tip)].filter((x) => a.has(x)).length >= 2; };

// ---------- страница вуза ----------
function uniPage(u) {
  const { t } = u;
  const label = `vuz_${u.slug}`;
  const s = u.subjects;
  const title = (`Помощь студентам ${u.gen} с учёбой и экзаменами — Comn Course`.length <= 70)
    ? `Помощь студентам ${u.gen} с учёбой и экзаменами — Comn Course`
    : `Помощь студентам ${u.gen} с учёбой — Comn Course`;
  // Описание для выдачи: до 160 знаков, поэтому предметов столько, сколько влезет
  const tails = ['Контрольные, курсовые, подготовка к экзаменам. Бесплатно, в Telegram.', 'Курсовые и подготовка к экзаменам. Бесплатно, в Telegram.'];
  const description = tails.flatMap((tail) => [3, 2, 1].map((k) => `Помощь студентам ${u.gen} от старшекурсников: ${s.slice(0, k).map(lc).join(', ')}. ${tail}`))
    .find((d) => d.length <= 160) || `Помощь студентам ${u.gen} от старшекурсников. ${tails[1]}`;
  const names = [u.short, ...u.aka].filter((v, i, a) => v && v !== u.full && a.indexOf(v) === i);
  const mark = markFor(u.gen);

  const faq = [
    [`Кто помогает студентам ${u.gen}?`,
      `Старшекурсники и выпускники: в первую очередь из ${u.gen}, а ещё студенты других вузов, которые хорошо знают предмет. У каждого исполнителя есть анкета с предметами, отзывы и лига от Студента до Ректора, так что видно, кому доверяют.`],
    ['Сколько стоит помощь?',
      'Разместить запрос, получить отклики и переписываться бесплатно, комиссии нет. Цену самой помощи вы обсуждаете с исполнителем напрямую. Не плати всю сумму вперёд незнакомому человеку: договаривайтесь о предоплате частями или об оплате по готовности.'],
    ['Можно найти помощь с рефератом, курсовой или контрольной?',
      'Да, для этого в приложении есть раздел «Задания и поручения»: опиши задание, предмет и срок. Сам Comn Course работы не пишет: это площадка, где студенты договариваются друг с другом напрямую.'],
    ['Помогают ли во время экзамена?',
      'Нет, помощь на экзамене в реальном времени запрещена правилами сервиса. Зато до экзамена можно разобрать билеты, порешать задачи прошлых лет и устроить пробный экзамен: для этого есть разделы «Учёба и репетиторство» и «Помощь с экзаменом».'],
    [`Что делать, если исполнителей из ${u.gen} пока мало?`,
      `При создании запроса выбери «Любой вуз»: тогда бот напишет всем исполнителям по этому предмету. Базовые курсы, например ${lc(s[0])} или ${lc(s[1])}, во многих вузах похожи.`],
    ['Как связаться с исполнителем?',
      'Открой его отклик или анкету и нажми «Написать»: переписка идёт в Telegram. Перед тем как договариваться, посмотри отзывы и лигу исполнителя.'],
  ];

  const sameCity = around(unis.filter((x) => x.city === u.city), u, 12);
  const cityCount = unis.filter((x) => x.city === u.city).length;
  const sameType = around(unis.filter((x) => x.type === u.type && x.city !== u.city), u, 8);

  const graph = [
    {
      '@type': 'WebPage', '@id': `${u.url}#page`, url: u.url, name: title.replace(/ — Comn Course$/, ''), description, inLanguage: 'ru',
      isPartOf: { '@id': `${SITE}/#site` }, publisher: { '@id': `${SITE}/#org` }, about: { '@id': `${u.url}#vuz` }, breadcrumb: { '@id': `${u.url}#crumbs` },
    },
    {
      '@type': 'CollegeOrUniversity', '@id': `${u.url}#vuz`, name: u.full, alternateName: names,
      address: { '@type': 'PostalAddress', addressLocality: u.city, addressCountry: 'RU' },
    },
    {
      '@type': 'BreadcrumbList', '@id': `${u.url}#crumbs`, itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Comn Course', item: `${SITE}/` },
        { '@type': 'ListItem', position: 2, name: 'Вузы', item: `${SITE}/vuz/` },
        { '@type': 'ListItem', position: 3, name: u.short, item: u.url },
      ],
    },
    { '@type': 'FAQPage', '@id': `${u.url}#faq`, mainEntity: faq.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })) },
    org,
  ];

  return head({ title, description, url: u.url, ld: { '@context': 'https://schema.org', '@graph': graph }, label }) + `
<main class="wrap">
  <nav class="crumbs" aria-label="Навигация"><a href="/">Comn Course</a><span>/</span><a href="/vuz/">Вузы</a><span>/</span><span>${esc(u.short)}</span></nav>

  <section class="hero">
    <div class="hero-copy">
      <span class="kicker">${ICON.pin}${esc(u.city)} · ${esc(u.kind)}</span>
      <h1${mark.cls === 'l' ? ' class="l"' : ''} style="--wm:${mark.wm};--wd:${mark.wd}">Помощь студентам <mark${mark.cls ? ` class="${mark.cls}"` : ''}>${mark.html}</mark> с&nbsp;учёбой</h1>
      <p class="lead">${t2h(`${cap(s[0])}, ${lc(s[1])}, ${lc(s[2])} или любой другой предмет: опиши задачу, и бот сразу перешлёт её старшекурсникам и выпускникам ${u.gen}, которые помогают по этому предмету.`)}</p>
      <div class="ctas">${botLink(label, 'ask', 'Мне нужна помощь', 'dark')}${botLink(label, 'help', 'Хочу помогать', '')}</div>
      <p class="fine"><span>Откроется бот в&nbsp;Telegram.</span> <span>Бесплатно и&nbsp;без&nbsp;комиссий.</span></p>
    </div>
    <div class="poster" style="--c:var(--${u.color})" aria-hidden="true">
      ${SUN}
      <div class="tags"><span>взаимопомощь</span><span>${esc(u.short)}</span></div>
      <div class="stack">
        <div class="pcard"><div class="meta">${esc(u.demo[0])} · ${esc(u.short)}</div><div class="t">${t2h(u.demo[1])}</div><div class="chips"><span class="chip on">2 курс</span><span class="chip">до пятницы</span></div></div>
        <div class="pcard reply"><span class="ava" style="--a:#5d5cf2">А</span><div><div class="who"><b>Артём</b><span class="lgt lg-professor">${ICON.cap}Профессор</span></div><p>Сдавал у этого преподавателя.</p></div></div>
        <div class="pcard reply"><span class="ava" style="--a:#ff5220">М</span><div><div class="who"><b>Мария</b><span class="lgt lg-headman">${ICON.star}Магистр</span></div><p>Могу сегодня вечером.</p></div></div>
      </div>
    </div>
  </section>
  ${FACTS}

  <section class="sec" id="razdely">
    <div class="head"><h2>С&nbsp;чем помогают студентам ${esc(u.gen)}</h2><p>${t2h(`В Comn Course три раздела для запросов. Выбери нужный, укажи ${u.short} и предмет.`)}</p></div>
    <ul class="svc">
      <li style="--c:var(--lime)"><span class="ico">${ICON.cap}</span><h3>Учёба и&nbsp;репетиторство</h3><p>${t2h('Объяснить сложную тему, подготовиться к экзамену, позаниматься по предмету весь семестр или проверить решение перед сдачей.')}</p></li>
      <li style="--c:var(--sky)"><span class="ico">${ICON.cal}</span><h3>Помощь с&nbsp;экзаменом</h3><p>${t2h(`${t.exam}. Готовиться лучше с тем, кто уже сдавал этот экзамен.`)}</p></li>
      <li style="--c:var(--yellow)"><span class="ico">${ICON.doc}</span><h3>Задания и&nbsp;поручения</h3><p>${t2h(`${t.works}. Опиши задание и срок, а цену обсудите с исполнителем.`)}</p></li>
    </ul>
    <h3 class="subj-h">Например, по&nbsp;таким предметам</h3>
    <ul class="subj">${s.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
  </section>

  <section class="sec about">
    <div class="about-text">
      <h2>Почему лучше искать среди своих</h2>
      <p><b>${t2h(u.full)}</b>${names.length ? ` (${t2h(names.join(', '))})` : ''} — ${t2h(`${u.kind} ${vo(u.cityPrep)} ${u.cityPrep}.`)}</p>
      <p>${t2h(u.note || `Основные направления: ${t.areas}.`)}</p>
      ${u.note && repeats(u.note, t.tip) ? '' : `<p>${t2h(t.tip)}</p>`}
    </div>
    <ul class="why">
      <li><span class="ico" style="--k:var(--yellow)">${ICON.cap}</span><div><b>Те же преподаватели</b><p>${t2h(`Старшекурсники ${u.gen} сдавали те же предметы у тех же преподавателей и знают, что спрашивают на экзамене.`)}</p></div></li>
      <li><span class="ico" style="--k:var(--pink)">${ICON.star}</span><div><b>Отзывы и&nbsp;лиги</b><p>${t2h('Оценки ставят только те, кто работал с исполнителем. По ним он растёт в лигах от Студента до Ректора.')}</p></div></li>
      <li><span class="ico" style="--k:var(--sky)">${ICON.chat}</span><div><b>Напрямую и&nbsp;без комиссии</b><p>${t2h('Договариваетесь в личке Telegram. Сервис не берёт комиссию и не участвует в расчётах.')}</p></div></li>
    </ul>
  </section>

  <section class="sec">
    <div class="head"><h2>Как получить помощь</h2><p>Три шага, и&nbsp;все в&nbsp;Telegram.</p></div>
    <ol class="steps">
      <li style="--c:var(--yellow)"><span class="n">1</span><h3>Опиши задачу</h3><p>${t2h(`Укажи ${u.short}, предмет и что нужно: решить задачу, подготовиться к экзамену или позаниматься.`)}</p></li>
      <li style="--c:var(--pink)"><span class="n">2</span><h3>Получи отклики</h3><p>${t2h(`Бот сразу напишет исполнителям из ${u.gen}, а в ленте запрос увидят все.`)}</p></li>
      <li class="dark" style="--c:var(--indigo)"><span class="n">3</span><h3>Договорись напрямую</h3><p>${t2h('Обсудите цену и сроки в личке Telegram. Комиссии нет.')}</p></li>
    </ol>
  </section>

  <section class="sec join">
    <div>
      <h2>Учишься ${vo(u.prep)}&nbsp;${esc(u.prep)}? <em>Помогай младшим курсам</em></h2>
      <p>${t2h(`Заполни анкету: укажи предметы, которые хорошо знаешь, и бот будет присылать запросы студентов ${u.gen}. Цену назначаешь сам, комиссии нет. Мы только запустились и ищем первых исполнителей в каждом вузе, а десять лучших в вузе получают лигу Ректор.`)}</p>
    </div>
    ${botLink(label, 'help', 'Хочу помогать', 'sunny')}
  </section>

  <section class="sec">
    <div class="head"><h2>Частые вопросы</h2></div>
    <div class="faq">${faq.map(([q, a]) => `<details><summary>${t2h(q)}</summary><p>${t2h(a)}</p></details>`).join('')}</div>
  </section>

  <section class="sec links">
    ${sameCity.length ? `<h2>${t2h(`Другие вузы ${u.cityGen}`)}</h2>${uniChips(sameCity)}${cityCount > sameCity.length + 1 ? `<p class="more-link"><a href="/vuz/#${u.cityId}">${t2h(`Все вузы ${u.cityGen}: ${cityCount}`)}</a></p>` : ''}` : ''}
    ${sameType.length ? `<h2>Похожие вузы в&nbsp;других городах</h2>${uniChips(sameType)}` : ''}
    <p class="more-link"><a href="/vuz/">Все ${N} ${plural(N, 'вуз', 'вуза', 'вузов')}</a></p>
  </section>

  ${articleCards()}

  ${finalBlock(label, 'Сессия ближе, чем&nbsp;кажется', t2h(`Найди старшекурсника ${u.gen}, который объяснит сложную тему и поможет подготовиться к экзамену.`))}
</main>` + foot(label);
}

// ---------- список вузов ----------
const SEARCH_JS = `
(function () {
  /* Поиск по списку вузов: прячет вузы и города, где нет совпадений */
  var input = document.getElementById("find");
  if (!input) return;
  var norm = function (s) { return s.toLowerCase().replace(/ё/g, "е").replace(/\\s+/g, " ").trim(); };
  var items = [].slice.call(document.querySelectorAll(".list li"));
  var groups = [].slice.call(document.querySelectorAll(".city"));
  var none = document.getElementById("none");
  var chips = document.querySelector(".cities");
  input.addEventListener("input", function () {
    var q = norm(input.value), any = false;
    items.forEach(function (li) { li.hidden = !!q && li.getAttribute("data-q").indexOf(q) < 0; });
    groups.forEach(function (g) { var vis = !!g.querySelector("li:not([hidden])"); g.hidden = !vis; any = any || vis; });
    none.hidden = any;
    if (chips) chips.hidden = !!q;
  });
})();`;

function indexPage() {
  const url = `${SITE}/vuz/`;
  const label = 'vuz';
  const title = `Помощь студентам вузов: ${N} ${plural(N, 'университет', 'университета', 'университетов')} России — Comn Course`;
  const description = `МГУ, ВШЭ, Бауманка, СПбГУ, ИТМО и ещё ${N - 5} ${plural(N - 5, 'вуз', 'вуза', 'вузов')}. Старшекурсники и выпускники помогут с экзаменами, курсовыми и сложными предметами. Бесплатно, в Telegram.`;
  const norm = (s) => s.toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();
  const ld = {
    '@context': 'https://schema.org', '@graph': [
      {
        '@type': 'CollectionPage', '@id': `${url}#page`, url, name: 'Помощь студентам вузов России', description, inLanguage: 'ru',
        isPartOf: { '@id': `${SITE}/#site` }, publisher: { '@id': `${SITE}/#org` }, breadcrumb: { '@id': `${url}#crumbs` },
      },
      {
        '@type': 'BreadcrumbList', '@id': `${url}#crumbs`, itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Comn Course', item: `${SITE}/` },
          { '@type': 'ListItem', position: 2, name: 'Вузы', item: url },
        ],
      },
      org,
    ],
  };
  const groups = cities.map((c) => `<section class="city" id="${c.id}">
    <h2>${esc(c.name)} <span>${c.unis.length}</span></h2>
    <ul class="list">${c.unis.map((u) => `<li data-q="${esc(norm([u.short, u.name, u.full, ...u.aka, u.city].join(' ')))}"><a href="/vuz/${u.slug}/"><b>${esc(u.short)}</b><span>${t2h(u.full)}</span></a></li>`).join('')}</ul>
  </section>`).join('\n  ');

  return head({ title, description, url, ld, label }) + `
<main class="wrap">
  <nav class="crumbs" aria-label="Навигация"><a href="/">Comn Course</a><span>/</span><span>Вузы</span></nav>
  <section class="intro">
    <h1>Помощь студентам <mark>${N}&nbsp;${plural(N, 'вуза', 'вузов', 'вузов')}</mark></h1>
    <p class="lead">${t2h(`${N} ${plural(N, 'вуз', 'вуза', 'вузов')} из ${NC} ${plural(NC, 'города', 'городов', 'городов')}: от МГУ и Бауманки до СВФУ в Якутске. На странице вуза есть разделы приложения, предметы и ответы на частые вопросы. Запрос оставляешь в Telegram, откликаются старшекурсники и выпускники.`)}</p>
    <label class="search">${ICON.search}<input id="find" type="search" placeholder="МГУ, Бауманка, Казань…" autocomplete="off" aria-label="Найти вуз"></label>
    <nav class="cities" aria-label="Города">${cities.filter((c) => c.unis.length > 1).map((c) => `<a href="#${c.id}">${esc(c.name)}</a>`).join('')}</nav>
  </section>
  ${groups}
  <section class="none" id="none" hidden><h2>Такого вуза пока нет в&nbsp;списке</h2><p>${t2h('В приложении можно создать запрос с вузом «Любой вуз»: тогда бот напишет всем исполнителям по предмету.')}</p>${botLink(label, 'ask', 'Оставить запрос', 'dark')}</section>
  <aside class="any"><b>Не нашёл свой вуз?</b><p>${t2h('Создай запрос с вузом «Любой вуз»: бот напишет всем исполнителям по этому предмету. А если хочешь помогать сам, укажи свой вуз в анкете.')}</p></aside>
  ${articleCards()}
  ${finalBlock(label, 'Сессия ближе, чем&nbsp;кажется', t2h('Найди старшекурсника своего вуза, который объяснит сложную тему и поможет подготовиться к экзамену.'))}
</main>` + foot(label, SEARCH_JS);
}

// ---------- сборка ----------
const css = fs.readFileSync(path.join(ROOT, 'vuz', 'vuz.css'), 'utf8');
let cssVersion = 0;
for (const ch of css) cssVersion = (cssVersion * 31 + ch.charCodeAt(0)) >>> 0;
cssVersion = cssVersion.toString(36);

// Дата изменения для sitemap: сегодня, если страница поменялась, иначе прежняя
const prevDates = new Map(readSitemap().map((e) => [e.loc, e.lastmod]));
const sameish = (a, b) => a.replace(/\?v=[a-z0-9]+/g, '') === b.replace(/\?v=[a-z0-9]+/g, '');
const pages = [{ dir: '', url: `${SITE}/vuz/`, html: indexPage() }, ...unis.map((u) => ({ dir: u.slug, url: u.url, html: uniPage(u) }))];
for (const p of pages) {
  const file = path.join(OUT, p.dir, 'index.html');
  const old = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  p.lastmod = old !== null && sameish(old, p.html) && prevDates.get(p.url) ? prevDates.get(p.url) : today;
}

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'vuz.css'), css);
for (const p of pages) {
  fs.mkdirSync(path.join(OUT, p.dir), { recursive: true });
  fs.writeFileSync(path.join(OUT, p.dir, 'index.html'), p.html);
}
const total = updateSitemap(`${SITE}/vuz/`, pages.map((p) => ({ loc: p.url, lastmod: p.lastmod })), today);
console.log(`Записано в landing/vuz/: ${pages.length} страниц. В landing/sitemap.xml адресов: ${total}`);
