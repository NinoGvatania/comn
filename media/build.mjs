#!/usr/bin/env node
// Журнал Comn Course: собирает статьи из media/articles/*.md в статические страницы landing/media/
// и обновляет landing/sitemap.xml. Без зависимостей, нужен только Node 18+.
//
//   node media/build.mjs            собрать опубликованное (дата статьи не позже сегодняшней по Москве)
//   node media/build.mjs --all      собрать всё, включая статьи с будущей датой (для превью, не коммитить)
//   node media/build.mjs --check    проверить статьи и ничего не записывать
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'media', 'articles');
const OUT = path.join(ROOT, 'landing', 'media');
const SITE = 'https://comncourse.com';
const BOT = 'https://t.me/ComnCourseBot';
const METRIKA_ID = '115191146';
const args = new Set(process.argv.slice(2));

const COLORS = { yellow: '#ffd84d', orange: '#ff9a1a', sky: '#a9cde4', pink: '#f7b9b2', lime: '#d4f05a', indigo: '#8f8eff' };
const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];

const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Moscow' }).format(new Date());
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const ruDate = (d) => { const [y, m, day] = d.split('-').map(Number); return `${day} ${MONTHS[m - 1]} ${y}`; };
const nb = (s) => s.replace(/(^|[\s(«])([а-яёa-z]{1,2}) /giu, '$1$2\u00a0'); // короткие слова не висят в конце строки
const strip = (html) => html.replace(/<[^>]+>/g, '').replace(/&nbsp;|\u00a0/g, ' ').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');

// ---------- чтение статей ----------
function parse(file) {
  const raw = fs.readFileSync(path.join(SRC, file), 'utf8').replace(/\r\n/g, '\n');
  const m = raw.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!m) throw new Error(`${file}: нет блока --- с полями в начале`);
  const meta = {};
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^(\w+):\s*(.*)$/);
    if (kv) meta[kv[1]] = kv[2].replace(/^"(.*)"$/, '$1').trim();
  }
  const need = ['title', 'description', 'date', 'slug', 'tag'];
  for (const k of need) if (!meta[k]) throw new Error(`${file}: не заполнено поле ${k}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(meta.date)) throw new Error(`${file}: дата должна быть в виде 2026-12-18`);
  if (!/^[a-z0-9-]+$/.test(meta.slug)) throw new Error(`${file}: slug только из латиницы, цифр и дефиса`);
  if (meta.description.length > 170) console.warn(`! ${file}: description длиннее 170 знаков (${meta.description.length}), поисковик его обрежет`);
  meta.color = COLORS[meta.color] ? meta.color : 'yellow';
  meta.updated = meta.updated || meta.date;
  meta.file = file;
  meta.md = m[2].trim();
  return meta;
}

// ---------- markdown: заголовки ##/###, абзацы, списки, цитаты, **жирный**, *курсив*, [ссылки](url) ----------
function inline(s) {
  return nb(esc(s))
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*(?!\s)(.+?)\*/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, t, href) => {
      const ext = /^https?:/.test(href) && !href.startsWith(SITE);
      return `<a href="${href}"${ext ? ' target="_blank" rel="noopener"' : ''}>${t}</a>`;
    });
}
function render(md) {
  const blocks = md.split(/\n{2,}/);
  const out = [];
  const toc = [];
  const faq = [];
  let inFaq = false;
  let h2count = 0;
  let lastQ = null;
  for (const b of blocks) {
    const t = b.trim();
    if (!t) continue;
    let h;
    if ((h = t.match(/^## (.+)$/))) {
      h2count++;
      inFaq = /частые вопросы/i.test(h[1]);
      const id = `s${h2count}`;
      toc.push({ id, text: h[1] });
      if (h2count === 3) out.push('<!--CTA-->');
      out.push(`<h2 id="${id}">${inline(h[1])}</h2>`);
    } else if ((h = t.match(/^### (.+)$/))) {
      out.push(`<h3>${inline(h[1])}</h3>`);
      if (inFaq) { lastQ = { q: h[1], a: '' }; faq.push(lastQ); }
    } else if (/^[-*] /.test(t)) {
      out.push(`<ul>${t.split(/\n(?=[-*] )/).map((li) => `<li>${inline(li.replace(/^[-*] /, '').replace(/\n\s*/g, ' '))}</li>`).join('')}</ul>`);
    } else if (/^\d+\. /.test(t)) {
      out.push(`<ol>${t.split(/\n(?=\d+\. )/).map((li) => `<li>${inline(li.replace(/^\d+\. /, '').replace(/\n\s*/g, ' '))}</li>`).join('')}</ol>`);
    } else if (/^> /.test(t)) {
      out.push(`<aside class="note">${t.split('\n').map((l) => l.replace(/^> ?/, '')).join(' ').split(/\s*\\\\\s*/).map((p) => `<p>${inline(p)}</p>`).join('')}</aside>`);
    } else {
      const p = inline(t.replace(/\n\s*/g, ' '));
      out.push(`<p>${p}</p>`);
      if (inFaq && lastQ) lastQ.a += (lastQ.a ? ' ' : '') + strip(p);
    }
  }
  const html = out.join('\n');
  const words = strip(html).split(/\s+/).filter(Boolean).length;
  return { html, toc, faq: faq.filter((f) => f.a), words, minutes: Math.max(2, Math.round(words / 180)) };
}

// ---------- общие куски страницы ----------
const ICON_TG = '<svg class="ic" aria-hidden="true" viewBox="0 0 24 24"><path d="M21 3 3.5 10.2l6.8 2.9L13.2 20 21 3Z"/><path d="m10.3 13.1 4.2-4.2"/></svg>';
const SUN = '<svg class="sun" viewBox="0 0 300 300" aria-hidden="true"><g class="rays" fill="#141413">' +
  [0, 40, 80, 120, 160, 200, 240, 280, 320].map((r) => `<rect x="139" y="-6" width="22" height="92" rx="11" transform="rotate(${r} 150 150)"/>`).join('') +
  '</g><circle cx="150" cy="150" r="80" fill="#ffd84d" stroke="#141413" stroke-width="6"/><path d="M104 122a52 52 0 0 1 34-30" stroke="#fff" stroke-width="9" stroke-linecap="round" fill="none" opacity=".8"/><circle cx="128" cy="146" r="7" fill="#141413"/><circle cx="170" cy="146" r="7" fill="#141413"/><circle cx="112" cy="166" r="9" fill="#f7b9b2"/><circle cx="186" cy="166" r="9" fill="#f7b9b2"/><path d="M130 170q20 18 40 0" stroke="#141413" stroke-width="6.5" fill="none" stroke-linecap="round"/></svg>';
const botLink = (role, text, cls) => `<a class="btn ${cls}" href="${BOT}?start=media_${role}" data-bot="${role}" target="_blank" rel="noopener">${role === 'ask' || cls.includes('dark') ? ICON_TG : ''}${text}</a>`;

function head({ title, description, url, type, image, ld }) {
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
<meta property="og:type" content="${type}">
<meta property="og:url" content="${url}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:image" content="${image}">
<meta name="twitter:card" content="summary_large_image">
<link rel="alternate" type="application/rss+xml" title="Журнал Comn Course" href="${SITE}/media/rss.xml">
<script type="application/ld+json">
${JSON.stringify(ld, null, 1)}
</script>
<link rel="preload" href="/fonts/delagothic-cyrillic.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/fonts/onest-cyrillic.woff2" as="font" type="font/woff2" crossorigin>
<link rel="icon" href="/favicon.ico" sizes="32x32">
<link rel="icon" href="/logo.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/logo-180.png">
<meta name="theme-color" content="#f5f4ef">
<link rel="stylesheet" href="/media/media.css?v=${cssVersion}">
</head>
<body>
<div class="bg" aria-hidden="true"><i style="--c:#ffb55a;--s:min(900px,150vw);top:-320px;right:-24%;opacity:.5"></i><i style="--c:#a9cde4;--s:min(860px,150vw);top:520px;left:-34%;opacity:.55"></i><i style="--c:#f7b9b2;--s:min(860px,150vw);top:1500px;right:-34%;opacity:.5"></i></div>
<header class="top">
  <a class="logo" href="/"><img src="/logo.svg" alt="" width="32" height="32">Comn Course</a>
  <a class="sect" href="/media/">Журнал</a>
  <a class="btn dark sm" href="${BOT}?start=media" data-bot="" target="_blank" rel="noopener">${ICON_TG}<span>Открыть<span class="w"> в Telegram</span></span></a>
</header>
`;
}

function foot() {
  return `
<footer class="foot">
  <div class="wrap foot-row">
    <a class="logo" href="/"><img src="/logo.svg" alt="" width="28" height="28">Comn Course</a>
    <nav><a href="/">О сервисе</a><a href="/media/">Журнал</a><a href="/media/rss.xml">RSS</a></nav>
    <a class="bot" href="${BOT}?start=media" data-bot="" target="_blank" rel="noopener">@ComnCourseBot</a>
  </div>
  <p class="wrap copy">© ${today.slice(0, 4)}. Студенты помогают студентам.</p>
</footer>
<script>
var BOT = "${BOT}", METRIKA_ID = "${METRIKA_ID}";
(function () {
  /* Метка источника для бота: media, media_ask, media_help + utm_source и utm_campaign из адреса */
  var q = new URLSearchParams(location.search);
  var clean = function (s) { return (s || "").toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 20); };
  var tail = [clean(q.get("utm_source")), clean(q.get("utm_campaign"))].filter(Boolean);
  document.querySelectorAll("a[data-bot]").forEach(function (a) {
    var role = a.getAttribute("data-bot");
    a.href = BOT + "?start=" + ["media", role].concat(tail).filter(Boolean).join("_").slice(0, 64);
    a.addEventListener("click", function () {
      try { if (window.ym) ym(+METRIKA_ID, "reachGoal", role ? "bot_" + role : "bot"); } catch (e) {}
    });
  });
})();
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

const card = (a) => `<li><a class="card" href="/media/${a.slug}/" style="--c:${COLORS[a.color]}">
  <span class="pill">${esc(a.tag)}</span>
  <h3>${nb(esc(a.title))}</h3>
  <p>${nb(esc(a.description))}</p>
  <span class="when"><time datetime="${a.date}">${ruDate(a.date)}</time> · ${a.r.minutes} мин</span>
</a></li>`;

const org = { '@type': 'Organization', '@id': `${SITE}/#org`, name: 'Comn Course', url: `${SITE}/`, logo: `${SITE}/logo-512.png` };

// ---------- страница статьи ----------
function articlePage(a, all) {
  const url = `${SITE}/media/${a.slug}/`;
  const image = a.image ? `${SITE}${a.image}` : `${SITE}/og.png`;
  const graph = [
    {
      '@type': 'Article', '@id': `${url}#article`, mainEntityOfPage: url, headline: a.title, description: a.description,
      image, datePublished: `${a.date}T09:00:00+03:00`, dateModified: `${a.updated}T09:00:00+03:00`, inLanguage: 'ru',
      wordCount: a.r.words, articleSection: a.tag,
      author: { '@type': 'Organization', name: 'Редакция Comn Course', url: `${SITE}/media/` },
      publisher: { '@id': `${SITE}/#org` },
    },
    org,
    {
      '@type': 'BreadcrumbList', itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Comn Course', item: `${SITE}/` },
        { '@type': 'ListItem', position: 2, name: 'Журнал', item: `${SITE}/media/` },
        { '@type': 'ListItem', position: 3, name: a.title, item: url },
      ],
    },
  ];
  if (a.r.faq.length) graph.push({ '@type': 'FAQPage', mainEntity: a.r.faq.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })) });

  const cta = `<aside class="cta" style="--c:${COLORS[a.color]}">
  <b>${nb(esc(a.ctaTitle || 'Разберитесь с предметом вместе со старшекурсником'))}</b>
  <p>${nb(esc(a.ctaText || 'В Comn Course помогают студенты и выпускники вашего вуза: они сдавали тот же курс у тех же преподавателей. Опишите задачу в боте, и вам откликнутся. Бесплатно и без комиссий.'))}</p>
  ${botLink('ask', 'Найти помощь в Telegram', 'dark')}
</aside>`;
  const more = all.filter((x) => x.slug !== a.slug).slice(0, 3);
  const toc = a.r.toc.length >= 3 ? `<nav class="toc" aria-label="Содержание"><b>В статье</b><ol>${a.r.toc.map((t) => `<li><a href="#${t.id}">${inline(t.text)}</a></li>`).join('')}</ol></nav>` : '';

  return head({ title: `${a.title} — журнал Comn Course`, description: a.description, url, type: 'article', image, ld: { '@context': 'https://schema.org', '@graph': graph } }) + `
<main class="wrap">
  <nav class="crumbs" aria-label="Навигация"><a href="/">Comn Course</a><span>/</span><a href="/media/">Журнал</a></nav>
  <article class="post">
    <header class="post-head" style="--c:${COLORS[a.color]}">
      <span class="pill">${esc(a.tag)}</span>
      <h1>${nb(esc(a.title))}</h1>
      <p class="lead">${nb(esc(a.description))}</p>
      <p class="when"><time datetime="${a.date}">${ruDate(a.date)}</time> · ${a.r.minutes} мин чтения</p>
    </header>
    ${toc}
    <div class="body">
${a.r.html.replace('<!--CTA-->', cta)}
    </div>
  </article>
  <section class="final">
    ${SUN}
    <h2>Сессия ближе, чем&nbsp;кажется</h2>
    <p>Найдите старшекурсника своего вуза, который объяснит сложную тему и&nbsp;поможет подготовиться к&nbsp;экзамену.</p>
    <div class="ctas">${botLink('ask', 'Мне нужна помощь', 'dark')}${botLink('help', 'Хочу помогать', '')}</div>
  </section>
  ${more.length ? `<section class="more"><h2>Ещё в журнале</h2><ul class="cards">${more.map(card).join('\n')}</ul></section>` : ''}
</main>` + foot();
}

// ---------- главная журнала ----------
function indexPage(list) {
  const url = `${SITE}/media/`;
  const description = 'Как сдать сессию, подготовиться к экзамену и разобраться в сложном предмете. Советы студентов и выпускников, которые уже прошли этот путь.';
  const ld = {
    '@context': 'https://schema.org', '@graph': [
      { '@type': 'Blog', '@id': `${url}#blog`, url, name: 'Журнал Comn Course', description, inLanguage: 'ru', publisher: { '@id': `${SITE}/#org` },
        blogPost: list.map((a) => ({ '@type': 'BlogPosting', headline: a.title, url: `${SITE}/media/${a.slug}/`, datePublished: a.date })) },
      org,
    ],
  };
  return head({ title: 'Журнал Comn Course: как сдать сессию и не сойти с ума', description, url, type: 'website', image: `${SITE}/og.png`, ld }) + `
<main class="wrap">
  <section class="intro">
    <h1>Журнал о&nbsp;том, как&nbsp;<mark>сдать сессию</mark></h1>
    <p class="lead">Экзамены, пересдачи, сложные предметы и&nbsp;подготовка без паники. Пишем по&nbsp;опыту студентов, которые уже это прошли.</p>
  </section>
  ${list.length ? `<ul class="cards">${list.map(card).join('\n')}</ul>` : '<p class="lead">Первые статьи скоро появятся.</p>'}
  <section class="final">
    ${SUN}
    <h2>Нужна помощь с&nbsp;предметом?</h2>
    <p>Старшекурсники и&nbsp;выпускники вашего вуза помогут разобраться в&nbsp;теме и&nbsp;подготовиться к&nbsp;экзамену. Всё в&nbsp;Telegram.</p>
    <div class="ctas">${botLink('ask', 'Мне нужна помощь', 'dark')}${botLink('help', 'Хочу помогать', '')}</div>
  </section>
</main>` + foot();
}

function rss(list) {
  const items = list.map((a) => `  <item>
    <title>${esc(a.title)}</title>
    <link>${SITE}/media/${a.slug}/</link>
    <guid>${SITE}/media/${a.slug}/</guid>
    <pubDate>${new Date(`${a.date}T09:00:00+03:00`).toUTCString()}</pubDate>
    <description>${esc(a.description)}</description>
  </item>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
<channel>
  <title>Журнал Comn Course</title>
  <link>${SITE}/media/</link>
  <description>Как сдать сессию, подготовиться к экзамену и разобраться в сложном предмете</description>
  <language>ru</language>
${items}
</channel>
</rss>
`;
}

function sitemap(list) {
  const home = fs.readFileSync(path.join(ROOT, 'landing', 'sitemap.xml'), 'utf8').match(/<loc>https:\/\/comncourse\.com\/<\/loc>\s*<lastmod>([\d-]+)<\/lastmod>/);
  const urls = [[`${SITE}/`, home ? home[1] : today], [`${SITE}/media/`, list[0]?.date || today], ...list.map((a) => [`${SITE}/media/${a.slug}/`, a.updated])];
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map(([u, d]) => `  <url>\n    <loc>${u}</loc>\n    <lastmod>${d}</lastmod>\n  </url>`).join('\n')}
</urlset>
`;
}

// ---------- сборка ----------
const css = fs.readFileSync(path.join(ROOT, 'media', 'media.css'), 'utf8');
let cssVersion = 0;
for (const ch of css) cssVersion = (cssVersion * 31 + ch.charCodeAt(0)) >>> 0;
cssVersion = cssVersion.toString(36);

const all = fs.readdirSync(SRC).filter((f) => f.endsWith('.md')).map(parse);
const slugs = new Set();
for (const a of all) { if (slugs.has(a.slug)) throw new Error(`повторяется slug ${a.slug}`); slugs.add(a.slug); a.r = render(a.md); }
const list = all.filter((a) => args.has('--all') || a.date <= today).sort((x, y) => y.date.localeCompare(x.date) || x.slug.localeCompare(y.slug));
const queued = all.filter((a) => !list.includes(a)).sort((x, y) => x.date.localeCompare(y.date));

console.log(`Опубликовано: ${list.length}${queued.length ? `, ждут своей даты: ${queued.map((a) => `${a.date} ${a.slug}`).join(', ')}` : ''}`);
for (const a of all) if (a.r.words < 600) console.warn(`! ${a.file}: всего ${a.r.words} слов, для поиска мало`);
if (args.has('--check')) process.exit(0);

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'media.css'), css);
fs.writeFileSync(path.join(OUT, 'index.html'), indexPage(list));
fs.writeFileSync(path.join(OUT, 'rss.xml'), rss(list));
for (const a of list) {
  fs.mkdirSync(path.join(OUT, a.slug), { recursive: true });
  fs.writeFileSync(path.join(OUT, a.slug, 'index.html'), articlePage(a, list));
}
fs.writeFileSync(path.join(ROOT, 'landing', 'sitemap.xml'), sitemap(list));
console.log(`Записано в landing/media/ и landing/sitemap.xml`);
