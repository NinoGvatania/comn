import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { mskDate, addDays, fmtDate, parseDeadlineText } from './deadline.js';
import { kindName, kindCategory } from './catalog.js';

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
      role TEXT NOT NULL DEFAULT 'executor', -- кому писали: исполнителю (executor) или заказчику (customer)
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

    -- Избранное: kind = executor (target_id = users.id) | request (target_id = requests.id).
    -- Из приложения убрано 20 декабря 2026 (сердечки занимали место на карточках). Таблицу с тем, что люди
    -- успели добавить, оставили на случай, если избранное вернётся; новых записей нет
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

    -- Партнёрская программа Telegram: чей код в ссылке t.me/бот?start=_tgr_<код>.
    -- code хранится вместе с префиксом, как приходит в /start. owner_id: Telegram id партнёра
    -- (пользователь или канал, у канала id отрицательный), поэтому без внешнего ключа.
    -- verified = 1: Telegram подтвердил владельца начислением, иначе ссылку просто вставил пользователь.
    CREATE TABLE IF NOT EXISTS affiliate_codes (
      code TEXT PRIMARY KEY,
      owner_id INTEGER NOT NULL,
      verified INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );

    -- Служебные значения (курсор сверки транзакций со звёздами и т. п.)
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT
    );

    CREATE TABLE IF NOT EXISTS complaints (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      author_id INTEGER NOT NULL REFERENCES users(id),
      target_id INTEGER NOT NULL REFERENCES users(id),
      request_id INTEGER,
      text TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL
    );

    -- Фото профиля, которое видит бот (getChat). Храним у себя и отдаём со своего адреса /api/avatar/:id.
    -- uid: версия фото (file_unique_id из Telegram), меняется вместе с фото; пустая строка: фото нет или оно скрыто.
    -- src: ссылка на фото из initData на момент сверки. Если человек сменил фото, ссылка в initData станет другой.
    CREATE TABLE IF NOT EXISTS avatars (
      user_id INTEGER PRIMARY KEY,
      uid TEXT NOT NULL DEFAULT '',
      src TEXT,
      small BLOB,
      big BLOB,
      updated_at INTEGER NOT NULL
    );
  `);
  // Миграции для баз, созданных до этих колонок
  const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  if (!cols('requests').includes('bumped_until')) db.exec('ALTER TABLE requests ADD COLUMN bumped_until INTEGER NOT NULL DEFAULT 0');
  if (!cols('requests').includes('updated_at')) db.exec('ALTER TABLE requests ADD COLUMN updated_at INTEGER');
  if (!cols('responses').includes('updated_at')) db.exec('ALTER TABLE responses ADD COLUMN updated_at INTEGER');
  if (!cols('requests').includes('bump_stars')) db.exec('ALTER TABLE requests ADD COLUMN bump_stars INTEGER NOT NULL DEFAULT 0');
  if (!cols('executor_profiles').includes('is_hidden')) db.exec('ALTER TABLE executor_profiles ADD COLUMN is_hidden INTEGER NOT NULL DEFAULT 0');
  if (!cols('executor_profiles').includes('bump_stars')) db.exec('ALTER TABLE executor_profiles ADD COLUMN bump_stars INTEGER NOT NULL DEFAULT 0');
  // Несколько вузов в анкете: JSON-массив. university остаётся первым (основным) вузом: по нему лиги и место в вузе.
  // Старые анкеты: список из одного их вуза, ничего не теряется
  if (!cols('executor_profiles').includes('universities')) {
    db.exec(`ALTER TABLE executor_profiles ADD COLUMN universities TEXT NOT NULL DEFAULT '[]';
      UPDATE executor_profiles SET universities = json_array(university) WHERE university != ''`);
  }
  // Роль того, кому написали. В лигу и плитку «написали» идут только обращения к исполнителю.
  // Старые записи: заказчик, если писали по его же запросу или до того, как он завёл анкету исполнителя.
  if (!cols('contacts').includes('role')) {
    db.exec(`ALTER TABLE contacts ADD COLUMN role TEXT NOT NULL DEFAULT 'executor';
      UPDATE contacts SET role = 'customer'
        WHERE request_id IN (SELECT id FROM requests WHERE customer_id = contacts.to_user)
           OR NOT EXISTS (SELECT 1 FROM executor_profiles p WHERE p.user_id = contacts.to_user AND p.created_at <= contacts.created_at);`);
  }
  // Последний отклик (responses.id), который автор запроса уже видел: всё после него новое.
  // Старые отклики считаем просмотренными, чтобы после обновления не вспыхнули метки «новый»
  if (!cols('requests').includes('responses_seen_id')) {
    db.exec(`ALTER TABLE requests ADD COLUMN responses_seen_id INTEGER NOT NULL DEFAULT 0;
      UPDATE requests SET responses_seen_id = COALESCE((SELECT MAX(id) FROM responses WHERE request_id = requests.id), 0);`);
  }
  // Напоминания бота по запросу. close_asked: заказчику через пару дней после переписки «закрой запрос и выбери,
  // кто помог». review_asked: обоим участникам сделки через пару дней после закрытия «оцените друг друга».
  // Запросы, закрытые до обновления, считаем уже напомненными, чтобы бот не написал по старым сделкам разом
  if (!cols('requests').includes('review_asked')) {
    db.exec(`ALTER TABLE requests ADD COLUMN review_asked INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE requests ADD COLUMN close_asked INTEGER NOT NULL DEFAULT 0;
      UPDATE requests SET review_asked = 1 WHERE status = 'closed';`);
  }
  // Срок запроса датой (YYYY-MM-DD по Москве, см. deadline.js). После срока запрос уходит из ленты (status = 'expired'),
  // и бот один раз спрашивает заказчика, как всё сложилось (deadline_asked). hint_asked: совет «пока без откликов» отправлен.
  // Открытым запросам без даты ставим срок из старой записи словами, иначе через 2 недели после публикации,
  // но не раньше чем через 3 дня после обновления: в день выкатки никто не получит пачку вопросов о сроке.
  // Совет «без откликов» старым запросам не шлём
  if (!cols('requests').includes('deadline_date')) {
    db.exec(`ALTER TABLE requests ADD COLUMN deadline_date TEXT;
      ALTER TABLE requests ADD COLUMN expired_at INTEGER;
      ALTER TABLE requests ADD COLUMN deadline_asked INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE requests ADD COLUMN hint_asked INTEGER NOT NULL DEFAULT 1;`);
    const today = mskDate();
    const floor = addDays(today, 3);
    const upd = db.prepare('UPDATE requests SET deadline_date = ?, deadline = ? WHERE id = ?');
    for (const r of db.prepare('SELECT id, deadline, created_at, status FROM requests').all()) {
      let d = parseDeadlineText(r.deadline, r.created_at);
      if (r.status !== 'open') {
        if (d) upd.run(d, fmtDate(d, today), r.id);
        continue;
      }
      d = d || addDays(mskDate(r.created_at), 14);
      if (d < floor) d = floor;
      upd.run(d, fmtDate(d, today), r.id);
    }
    // Новые запросы получат совет, старые нет: значение по умолчанию для новых строк задаёт INSERT
  }
  // Когда бот последний раз присылал человеку напоминание (срок, отзыв, совет): не чаще раза в сутки
  if (!cols('users').includes('nudged_at')) db.exec('ALTER TABLE users ADD COLUMN nudged_at INTEGER NOT NULL DEFAULT 0');
  if (!cols('payments').includes('request_id')) db.exec('ALTER TABLE payments ADD COLUMN request_id INTEGER');
  // Партнёрская программа
  const userCols = cols('users');
  // Параметр первого /start (или startapp): партнёрская ссылка _tgr_…, метка рекламы, ссылка на профиль
  if (!userCols.includes('start_param')) db.exec('ALTER TABLE users ADD COLUMN start_param TEXT');
  // Кто пригласил: Telegram id партнёра (пользователь или канал)
  if (!userCols.includes('referrer_id')) db.exec('ALTER TABLE users ADD COLUMN referrer_id INTEGER');
  // Своя партнёрская ссылка, которую пользователь сохранил, чтобы делиться ей из приложения
  if (!userCols.includes('affiliate_link')) db.exec('ALTER TABLE users ADD COLUMN affiliate_link TEXT');
  // Закрыта ли ссылка на аккаунт в приватности Telegram (getChat → has_private_forwards): 1/0, NULL — не проверяли
  if (!userCols.includes('private_forwards')) db.exec('ALTER TABLE users ADD COLUMN private_forwards INTEGER');
  // Когда последний раз сверяли профиль с Telegram (getChat): имя, юзернейм, приватность, фото
  if (!userCols.includes('privacy_checked_at')) db.exec('ALTER TABLE users ADD COLUMN privacy_checked_at INTEGER');
  // Когда последний раз получили от Telegram живые имя и юзернейм: ответ getChat или сообщение боту.
  // Данные запуска мини-приложения старше этого времени имя и юзернейм не перезаписывают (см. upsertUser)
  if (!userCols.includes('profile_synced_at')) db.exec('ALTER TABLE users ADD COLUMN profile_synced_at INTEGER');
  // Когда бот предупредил, что чат с человеком не открыть (нет юзернейма, закрыта ссылка на аккаунт). Один раз на человека
  if (!userCols.includes('chat_warned_at')) db.exec('ALTER TABLE users ADD COLUMN chat_warned_at INTEGER');
  // Последнее нажатие «Написать» (contacts.id), которое человек уже видел в разделе «Кто нажал»: всё после него новое
  if (!userCols.includes('contacts_seen_id')) db.exec('ALTER TABLE users ADD COLUMN contacts_seen_id INTEGER NOT NULL DEFAULT 0');
  // Отметки интерфейса на аккаунте, а не на устройстве: онбординг показан, плашки скрыты, предупреждение
  // перед «Написать» прочитано. JSON {"onboarded":1,...}. Раньше они жили в localStorage. Тем, кто уже что-то
  // делал в приложении, ставим legacy: приложение один раз перенесёт их отметки с устройства. Новые и
  // обнулённые аккаунты начинают с чистого листа, онбординг им показывается, что бы ни лежало в localStorage
  if (!userCols.includes('ui_flags')) {
    db.exec(`ALTER TABLE users ADD COLUMN ui_flags TEXT;
      UPDATE users SET ui_flags = '{"legacy":1}' WHERE
        EXISTS (SELECT 1 FROM requests WHERE customer_id = users.id) OR EXISTS (SELECT 1 FROM responses WHERE executor_id = users.id)
        OR EXISTS (SELECT 1 FROM executor_profiles WHERE user_id = users.id) OR EXISTS (SELECT 1 FROM contacts WHERE from_user = users.id)
        OR EXISTS (SELECT 1 FROM favorites WHERE user_id = users.id) OR EXISTS (SELECT 1 FROM reviews WHERE author_id = users.id);`);
  }
  // Воронка в админке. Когда человек впервые открыл мини-приложение (бот /start заводит пользователя раньше).
  // До этой колонки открытия не записывались: тем, кто уже что-то сделал в приложении, ставим дату прихода.
  if (!userCols.includes('app_opened_at')) {
    db.exec(`ALTER TABLE users ADD COLUMN app_opened_at INTEGER;
      UPDATE users SET app_opened_at = created_at WHERE
        EXISTS (SELECT 1 FROM requests WHERE customer_id = users.id) OR EXISTS (SELECT 1 FROM responses WHERE executor_id = users.id)
        OR EXISTS (SELECT 1 FROM executor_profiles WHERE user_id = users.id) OR EXISTS (SELECT 1 FROM contacts WHERE from_user = users.id)
        OR EXISTS (SELECT 1 FROM favorites WHERE user_id = users.id) OR EXISTS (SELECT 1 FROM reviews WHERE author_id = users.id);
      INSERT OR IGNORE INTO meta (key, value) VALUES ('funnel_since', CAST(strftime('%s', 'now') AS TEXT));`);
  }
  // В какие дни (по Москве) человек открывал приложение: из этого видно, кто возвращается
  db.exec(`CREATE TABLE IF NOT EXISTS activity_days (
      user_id INTEGER NOT NULL,
      day INTEGER NOT NULL,              -- номер дня по Москве: floor((unix + 3 ч) / сутки)
      PRIMARY KEY (user_id, day)
    ) WITHOUT ROWID`);
  // Отозванные отклики: по ним считается суточный лимит, и повторный отклик на тот же запрос не шлёт заказчику уведомление
  db.exec(`CREATE TABLE IF NOT EXISTS response_withdrawals (
      request_id INTEGER NOT NULL,
      executor_id INTEGER NOT NULL,
      response_created_at INTEGER NOT NULL,  -- когда был отправлен отозванный отклик
      created_at INTEGER NOT NULL
    )`);
  db.exec('CREATE INDEX IF NOT EXISTS response_withdrawals_executor ON response_withdrawals(executor_id, response_created_at)');
  db.exec('CREATE INDEX IF NOT EXISTS users_created ON users(created_at)');
  db.exec('CREATE INDEX IF NOT EXISTS responses_executor ON responses(executor_id, created_at)');
  db.exec('CREATE INDEX IF NOT EXISTS requests_customer ON requests(customer_id, created_at)');
  db.exec('CREATE INDEX IF NOT EXISTS contacts_request ON contacts(request_id)');
  db.exec('CREATE INDEX IF NOT EXISTS contacts_to ON contacts(to_user, created_at)');
  const payCols = cols('payments');
  // Когда платёж сверен с транзакциями бота в Telegram (getStarTransactions)
  if (!payCols.includes('tx_checked_at')) db.exec('ALTER TABLE payments ADD COLUMN tx_checked_at INTEGER');
  // Кто из партнёров получил комиссию с этого платежа и сколько (в нанозвёздах, 1e-9)
  if (!payCols.includes('affiliate_user_id')) db.exec('ALTER TABLE payments ADD COLUMN affiliate_user_id INTEGER');
  if (!payCols.includes('affiliate_chat_id')) db.exec('ALTER TABLE payments ADD COLUMN affiliate_chat_id INTEGER');
  if (!payCols.includes('affiliate_nanostars')) db.exec('ALTER TABLE payments ADD COLUMN affiliate_nanostars INTEGER');
  if (!payCols.includes('affiliate_permille')) db.exec('ALTER TABLE payments ADD COLUMN affiliate_permille INTEGER');
  db.exec('CREATE INDEX IF NOT EXISTS users_referrer ON users(referrer_id)');
  db.exec('CREATE INDEX IF NOT EXISTS users_start_param ON users(start_param)');
  db.exec('CREATE INDEX IF NOT EXISTS payments_affiliate ON payments(affiliate_user_id)');
  db.exec('CREATE INDEX IF NOT EXISTS affiliate_codes_owner ON affiliate_codes(owner_id)');
  moveKinds(db);
  return db;
}

// Виды работ разложены по разделам, часть названий поменялась (catalog.js). Один раз переносим старые анкеты и запросы.
// Раздел запроса ставим по его виду работы: «Подготовка к экзамену» уходит в «Учёбу и репетиторство», «Контрольная»
// в «Помощь с экзаменом». Запрос без вида работы или со своим вариантом остаётся в своём разделе, слова человека не трогаем.
// Что было до переноса, лежит в meta (kinds_before): по этой записи видно, что перенос уже был, и по ней же всё можно вернуть
function moveKinds(db) {
  if (db.prepare("SELECT 1 FROM meta WHERE key = 'kinds_before'").get()) return;
  const before = { requests: [], profiles: [] };
  const setRequest = db.prepare('UPDATE requests SET category = ?, work_type = ? WHERE id = ?');
  const setProfile = db.prepare('UPDATE executor_profiles SET work_types = ? WHERE user_id = ?');
  db.exec('BEGIN');
  try {
    for (const r of db.prepare("SELECT id, category, work_type FROM requests WHERE work_type != ''").all()) {
      const kind = kindName(r.work_type, r.category);
      const category = kindCategory(kind) || r.category;
      if (kind === r.work_type && category === r.category) continue;
      before.requests.push([r.id, r.category, r.work_type]);
      setRequest.run(category, kind, r.id);
    }
    for (const p of db.prepare('SELECT user_id, work_types FROM executor_profiles WHERE json_valid(work_types)').all()) {
      const list = JSON.parse(p.work_types);
      if (!Array.isArray(list)) continue;
      const kinds = JSON.stringify([...new Set(list.map((k) => kindName(k)))]);
      if (kinds === p.work_types) continue;
      before.profiles.push([p.user_id, p.work_types]);
      setProfile.run(kinds, p.user_id);
    }
    db.prepare("INSERT INTO meta (key, value) VALUES ('kinds_before', ?)").run(JSON.stringify(before));
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
