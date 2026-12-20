import http from 'node:http';
import { config } from './config.js';
import { openDb } from './db.js';
import { createBotApi } from './telegram.js';
import { createApp } from './app.js';
import { createBotHandler } from './bot.js';

if (!config.botToken && !config.devAuth) {
  console.error('Задай BOT_TOKEN в .env (или DEV_AUTH=1 для локального просмотра без Telegram)');
  process.exit(1);
}

const db = openDb(config.dbPath);
const bot = createBotApi({ token: config.botToken, base: config.botApiBase });
const app = createApp({ db, bot, config });
const botHandler = createBotHandler({ db, bot, app, config });

const server = http.createServer((req, res) => app.handleHttp(req, res, { onWebhook: botHandler.handleUpdate }));
server.listen(config.port, () => console.log(`Comn Course слушает порт ${config.port}${config.devAuth ? ' (DEV_AUTH: вход без Telegram)' : ''}`));

if (config.botToken) {
  await botHandler.setup();
  if (config.useWebhook) {
    await bot.call('setWebhook', {
      url: `${config.webappUrl}/tg/webhook`,
      secret_token: app.webhookSecret(),
      allowed_updates: ['message', 'pre_checkout_query', 'callback_query'],
    });
    console.log('Бот: вебхук', `${config.webappUrl}/tg/webhook`);
  } else {
    console.log('Бот: long polling');
    botHandler.poll();
  }
}

setInterval(() => {
  try {
    app.tick();
  } catch (e) {
    console.error('tick', e);
  }
}, 10 * 60 * 1000).unref();

// Имена, юзернеймы и фото: Telegram о переменах не сообщает, поэтому понемногу сверяем профили сами.
// Первый проход через минуту после запуска, чтобы фото появились у всех вскоре после выкатки.
// Перед сверкой бот предупреждает тех, с кем чат не открыть и кто ещё не получал предупреждения (warnClosedChats)
const refreshProfiles = () => app.warnClosedChats().then(() => app.refreshProfiles()).catch((e) => console.error('profiles', e));
if (config.botToken) {
  setTimeout(refreshProfiles, 60 * 1000).unref();
  setInterval(refreshProfiles, 10 * 60 * 1000).unref();
}

// Партнёрская программа: кто из партнёров получил комиссию с новых платежей (getStarTransactions).
// Работает, только пока есть несверенные платежи, иначе запрос к Telegram не делается.
if (config.botToken) setInterval(() => app.syncStarTransactions(), 60 * 1000).unref();
