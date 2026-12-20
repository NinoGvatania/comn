import fs from 'node:fs';
import path from 'node:path';

// Минимальная загрузка .env без зависимостей
const envPath = path.resolve(process.cwd(), '.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const int = (v, d) => (v === undefined || v === '' ? d : Number.parseInt(v, 10));
const num = (v, d) => (v === undefined || v === '' ? d : Number.parseFloat(String(v).replace(',', '.')));

export const config = {
  botToken: process.env.BOT_TOKEN || '',
  webappUrl: (process.env.WEBAPP_URL || '').replace(/\/$/, ''),
  // Адрес веб-админки, например https://admin.comncourse.com. Пусто: WEBAPP_URL/admin
  adminUrl: (process.env.ADMIN_URL || '').replace(/\/$/, ''),
  port: int(process.env.PORT, 3000),
  dbPath: process.env.DB_PATH || './data/comncourse.db',
  adminIds: (process.env.ADMIN_IDS || '').split(',').map((s) => Number(s.trim())).filter(Boolean),
  useWebhook: !!process.env.USE_WEBHOOK,
  botApiBase: process.env.BOT_API_BASE || 'https://api.telegram.org',
  devAuth: process.env.DEV_AUTH === '1' && process.env.NODE_ENV !== 'production',
  prices: {
    // Всё бесплатно. Платное только продвижение в топ, и оно работает как аукцион:
    // пользователь сам выбирает ставку (от минимума), кто поставил больше, тот выше.
    bumpMinStars: int(process.env.BUMP_MIN_STARS, 50),
    // Потолок одного платежа: Telegram не принимает счёт в звёздах больше 10 000
    bumpMaxStars: int(process.env.BUMP_MAX_STARS, 10000),
    bumpHours: int(process.env.BUMP_HOURS, 24),
    bumpPresets: (process.env.BUMP_PRESETS || '50,100,250,500,1000').split(',').map((s) => Number.parseInt(s, 10)).filter((n) => n > 0),
  },
  reviewAskAfterHours: int(process.env.REVIEW_ASK_AFTER_HOURS, 72),
  // Юзернейм бота без @. При запуске бот всё равно спрашивает его у Telegram (getMe) и берёт оттуда,
  // это значение нужно, только если getMe недоступен. botAliases: все активные юзернеймы бота.
  botUsername: (process.env.BOT_USERNAME || '').trim().replace(/^@/, ''),
  botAliases: [],
  // Партнёрская программа Telegram: её запускает владелец бота в профиле бота
  // («Изменить» → «Партнёрская программа»), звёзды партнёрам платит Telegram.
  // Здесь те же процент и срок, чтобы бот и приложение показывали верные условия.
  // AFFILIATE_PERCENT=0 скрывает раздел, если программа не запущена.
  // Плашка «Мы только запускаемся, собираем первых авторов» в приложении. LAUNCH_BANNER=0 убирает её
  launchBanner: process.env.LAUNCH_BANNER !== '0',
  // Общий чат Comn Course в Telegram, например https://t.me/comncourse_chat. Пусто: кнопки чата нет
  communityUrl: /^https:\/\/t\.me\/[A-Za-z0-9_+\/-]+$/.test((process.env.COMMUNITY_URL || '').trim()) ? process.env.COMMUNITY_URL.trim() : '',
  affiliate: {
    percent: num(process.env.AFFILIATE_PERCENT, 20),
    months: int(process.env.AFFILIATE_MONTHS, 12), // 0 = бессрочно
  },
};
