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

export const config = {
  botToken: process.env.BOT_TOKEN || '',
  webappUrl: (process.env.WEBAPP_URL || '').replace(/\/$/, ''),
  port: int(process.env.PORT, 3000),
  dbPath: process.env.DB_PATH || './data/comncourse.db',
  adminIds: (process.env.ADMIN_IDS || '').split(',').map((s) => Number(s.trim())).filter(Boolean),
  useWebhook: !!process.env.USE_WEBHOOK,
  botApiBase: process.env.BOT_API_BASE || 'https://api.telegram.org',
  devAuth: process.env.DEV_AUTH === '1' && process.env.NODE_ENV !== 'production',
  prices: {
    // Всё бесплатно. Платное только продвижение: поднять анкету или запрос в топ
    bumpStars: int(process.env.BUMP_STARS, 25),
    bumpHours: int(process.env.BUMP_HOURS, 24),
    requestBumpStars: int(process.env.REQUEST_BUMP_STARS, 25),
    requestBumpHours: int(process.env.REQUEST_BUMP_HOURS, 24),
  },
  reviewAskAfterHours: int(process.env.REVIEW_ASK_AFTER_HOURS, 48),
};
