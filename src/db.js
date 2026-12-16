import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY,              -- Telegram user id
      username TEXT,
      first_name TEXT NOT NULL DEFAULT '',
      last_name TEXT NOT NULL DEFAULT '',
      photo_url TEXT,
      university TEXT,
      is_banned INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      last_seen_at INTEGER NOT NULL
    );

    -- Анкета исполнителя. Размещение бесплатное: видна в каталоге сразу.
    -- published_until и trial_used остались от платного размещения и больше не используются.
    CREATE TABLE IF NOT EXISTS executor_profiles (
      user_id INTEGER PRIMARY KEY REFERENCES users(id),
      university TEXT NOT NULL,
      subjects TEXT NOT NULL DEFAULT '[]',   -- JSON-массив
      work_types TEXT NOT NULL DEFAULT '[]', -- JSON-массив
      about TEXT NOT NULL DEFAULT '',
      price_from INTEGER,
      notify_new INTEGER NOT NULL DEFAULT 1,
      published_until INTEGER NOT NULL DEFAULT 0,
      bumped_until INTEGER NOT NULL DEFAULT 0,
      trial_used INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    -- Запрос заказчика
    CREATE TABLE IF NOT EXISTS requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL REFERENCES users(id),
      category TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      subject TEXT NOT NULL DEFAULT '',
      work_type TEXT NOT NULL DEFAULT '',
      university TEXT NOT NULL DEFAULT '',
      deadline TEXT NOT NULL DEFAULT '',
      budget INTEGER,
      status TEXT NOT NULL DEFAULT 'open',   -- open | closed
      bumped_until INTEGER NOT NULL DEFAULT 0,
      chosen_executor_id INTEGER REFERENCES users(id),
      created_at INTEGER NOT NULL,
      closed_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS requests_status ON requests(status, created_at);

    -- Отклик исполнителя на запрос
    CREATE TABLE IF NOT EXISTS responses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      request_id INTEGER NOT NULL REFERENCES requests(id),
      executor_id INTEGER NOT NULL REFERENCES users(id),
      message TEXT NOT NULL DEFAULT '',
      price INTEGER,
      created_at INTEGER NOT NULL,
      UNIQUE (request_id, executor_id)
    );

    -- Нажатия «Написать». Главная метрика и основание для отзыва.
    CREATE TABLE IF NOT EXISTS contacts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      from_user INTEGER NOT NULL REFERENCES users(id),
      to_user INTEGER NOT NULL REFERENCES users(id),
      request_id INTEGER REFERENCES requests(id),
      review_asked INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS contacts_pair ON contacts(from_user, to_user);

    -- Отзывы. role = роль того, КОГО оценивают: executor | customer
    CREATE TABLE IF NOT EXISTS reviews (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      author_id INTEGER NOT NULL REFERENCES users(id),
      target_id INTEGER NOT NULL REFERENCES users(id),
      role TEXT NOT NULL,
      rating INTEGER NOT NULL,
      text TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE (author_id, target_id, role)
    );

    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      product TEXT NOT NULL,                -- bump | request_bump (placement: старые платежи)
      request_id INTEGER,
      stars INTEGER NOT NULL,
      charge_id TEXT UNIQUE,
      status TEXT NOT NULL DEFAULT 'paid',  -- paid | refunded
      created_at INTEGER NOT NULL
    );

    -- Избранное: kind = executor (target_id = users.id) | request (target_id = requests.id)
    CREATE TABLE IF NOT EXISTS favorites (
      user_id INTEGER NOT NULL REFERENCES users(id),
      kind TEXT NOT NULL,
      target_id INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, kind, target_id)
    );

    -- Итоговая лига исполнителя за прошедший сезон (кэш, см. leagues.js)
    CREATE TABLE IF NOT EXISTS league_history (
      user_id INTEGER NOT NULL REFERENCES users(id),
      season TEXT NOT NULL,
      rank INTEGER NOT NULL,
      points INTEGER NOT NULL,
      PRIMARY KEY (user_id, season)
    );

    CREATE TABLE IF NOT EXISTS complaints (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      author_id INTEGER NOT NULL REFERENCES users(id),
      target_id INTEGER NOT NULL REFERENCES users(id),
      request_id INTEGER,
      text TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL
    );
  `);
  // Миграции для баз, созданных до этих колонок
  const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  if (!cols('requests').includes('bumped_until')) db.exec('ALTER TABLE requests ADD COLUMN bumped_until INTEGER NOT NULL DEFAULT 0');
  if (!cols('requests').includes('updated_at')) db.exec('ALTER TABLE requests ADD COLUMN updated_at INTEGER');
  if (!cols('responses').includes('updated_at')) db.exec('ALTER TABLE responses ADD COLUMN updated_at INTEGER');
  if (!cols('requests').includes('bump_stars')) db.exec('ALTER TABLE requests ADD COLUMN bump_stars INTEGER NOT NULL DEFAULT 0');
  if (!cols('executor_profiles').includes('bump_stars')) db.exec('ALTER TABLE executor_profiles ADD COLUMN bump_stars INTEGER NOT NULL DEFAULT 0');
  if (!cols('payments').includes('request_id')) db.exec('ALTER TABLE payments ADD COLUMN request_id INTEGER');
  return db;
}
