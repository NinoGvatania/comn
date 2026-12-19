// Общий landing/sitemap.xml сайта comncourse.com.
// Его пишут несколько сборок: журнал (media/build.mjs) и страницы вузов (vuz/build.mjs).
// Каждая меняет только адреса своего раздела, остальные остаются как были. Главная всегда первая.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILE = path.join(ROOT, 'landing', 'sitemap.xml');
const HOME = 'https://comncourse.com/';

// Все адреса из sitemap: [{ loc, lastmod }]
export function readSitemap() {
  if (!fs.existsSync(FILE)) return [];
  const xml = fs.readFileSync(FILE, 'utf8');
  return [...xml.matchAll(/<url>\s*<loc>([^<]+)<\/loc>(?:\s*<lastmod>([^<]+)<\/lastmod>)?\s*<\/url>/g)].map(([, loc, lastmod]) => ({ loc, lastmod }));
}

// Заменить адреса, которые начинаются с prefix, на entries ([{ loc, lastmod }]).
// Раздел остаётся на своём месте в файле, новый раздел встаёт в конец.
export function updateSitemap(prefix, entries, today) {
  if (!prefix.startsWith(HOME) || prefix === HOME) throw new Error(`sitemap: раздел ${prefix} должен быть внутри ${HOME}`);
  const out = [];
  let placed = false;
  for (const e of readSitemap()) {
    if (!e.loc.startsWith(prefix)) out.push(e);
    else if (!placed) { out.push(...entries); placed = true; }
  }
  if (!placed) out.push(...entries);
  const i = out.findIndex((e) => e.loc === HOME);
  out.unshift(i >= 0 ? out.splice(i, 1)[0] : { loc: HOME, lastmod: today });
  fs.writeFileSync(FILE, `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${out.map((e) => `  <url>\n    <loc>${e.loc}</loc>\n${e.lastmod ? `    <lastmod>${e.lastmod}</lastmod>\n` : ''}  </url>`).join('\n')}
</urlset>
`);
  return out.length;
}
