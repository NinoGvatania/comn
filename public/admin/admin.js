// Админка Comn Course: одна страница без сборки, разделы по адресу после #
const root = document.getElementById('root');
const modalRoot = document.getElementById('modal-root');
const tg = window.Telegram?.WebApp;

// ---------- утилиты ----------
const h = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const num = (n) => Number(n || 0).toLocaleString('ru-RU');
const fmtDate = (ts, withTime = true) =>
  ts ? new Date(ts * 1000).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: 'numeric', month: 'short', year: '2-digit', ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}) }) : '—';
const ago = (ts) => {
  if (!ts) return '—';
  const d = Date.now() / 1000 - ts;
  if (d < 60) return 'только что';
  if (d < 3600) return `${Math.floor(d / 60)} мин назад`;
  if (d < 86400) return `${Math.floor(d / 3600)} ч назад`;
  if (d < 30 * 86400) return `${Math.floor(d / 86400)} дн назад`;
  return fmtDate(ts, false);
};
const starsLine = (n) => '★'.repeat(n) + '☆'.repeat(5 - n);
const COLORS = ['#ffd84d', '#a9cde4', '#f7b9b2', '#d4f05a', '#ff9a1a', '#c9c8ff'];
const CATEGORY = { work: 'Заказать работу', exam: 'Подготовка к экзамену', study: 'Учёба и репетиторство' };

const person = (p, { big = false, link = true } = {}) => {
  if (!p) return '—';
  const letter = h((p.name || '?').trim()[0] || '?');
  const ava = p.photo
    ? `<img class="ava" src="${h(p.photo)}" alt="" loading="lazy" onerror="this.replaceWith(Object.assign(document.createElement('span'),{className:'ava',textContent:'${letter}'}))">`
    : `<span class="ava" style="--c:${COLORS[Math.abs(p.id) % COLORS.length]}">${letter}</span>`;
  const inner = `${ava}<span class="who"><div class="nm">${h(p.name)}${p.is_banned ? ' <span class="badge red">бан</span>' : ''}</div><div class="un">${p.username ? '@' + h(p.username) + ' · ' : ''}${p.id}</div></span>`;
  return link ? `<a class="person${big ? ' big' : ''}" href="#users/${p.id}">${inner}</a>` : `<span class="person${big ? ' big' : ''}">${inner}</span>`;
};

let toastTimer;
function toast(text, err = false) {
  const el = document.getElementById('toast');
  el.textContent = text;
  el.className = 'toast' + (err ? ' err' : '');
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), err ? 5000 : 2500);
}

async function api(method, path, body) {
  const headers = { 'x-admin': '1' };
  if (body) headers['content-type'] = 'application/json';
  if (tg?.initData) headers.authorization = 'tma ' + tg.initData;
  const dev = new URLSearchParams(location.search).get('dev');
  if (dev) headers['x-dev-admin'] = dev;
  const res = await fetch('/api/admin' + path, { method, headers, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    state.me = null;
    renderLogin();
    throw Object.assign(new Error(data.error || 'Нужно войти'), { silent: true });
  }
  if (!res.ok) throw new Error(data.error || 'Ошибка ' + res.status);
  return data;
}
const fail = (e) => !e.silent && toast(e.message, true);

// Окно подтверждения. fields: [{ name, label, placeholder, type: 'textarea'|'check', value }]
function ask({ title, text = '', ok = 'Да', danger = false, fields = [] }) {
  return new Promise((resolve) => {
    modalRoot.innerHTML = `<div class="modal-bg"><form class="modal">
      <h3>${h(title)}</h3>${text ? `<p>${h(text)}</p>` : ''}
      ${fields
        .map((f) =>
          f.type === 'check'
            ? `<label class="check"><input type="checkbox" name="${f.name}" ${f.value ? 'checked' : ''}> ${h(f.label)}</label>`
            : `<textarea name="${f.name}" placeholder="${h(f.placeholder || '')}" ${f.required ? 'required' : ''}>${h(f.value || '')}</textarea>`,
        )
        .join('')}
      <div class="actions"><button type="button" class="btn" data-cancel>Отмена</button><button class="btn ${danger ? 'danger solid' : 'primary'}">${h(ok)}</button></div>
    </form></div>`;
    const form = modalRoot.querySelector('form');
    const close = (v) => {
      modalRoot.innerHTML = '';
      document.removeEventListener('keydown', esc);
      resolve(v);
    };
    const esc = (e) => e.key === 'Escape' && close(null);
    document.addEventListener('keydown', esc);
    modalRoot.querySelector('[data-cancel]').onclick = () => close(null);
    // Не onclick со значением false: оно отменило бы отправку формы по кнопке
    modalRoot.querySelector('.modal-bg').addEventListener('click', (e) => {
      if (e.target.classList.contains('modal-bg')) close(null);
    });
    form.onsubmit = (e) => {
      e.preventDefault();
      const out = {};
      for (const f of fields) {
        const el = form.elements[f.name];
        out[f.name] = f.type === 'check' ? el.checked : el.value.trim();
      }
      close(out);
    };
    (form.querySelector('textarea') || form.querySelector('button.primary, button.solid'))?.focus();
  });
}

// ---------- состояние и разделы ----------
const state = { me: null, counts: { complaints: 0, support: 0 } };
const SECTIONS = [
  ['dashboard', 'Сводка', '📊'],
  ['users', 'Пользователи', '👥'],
  ['requests', 'Запросы', '📝'],
  ['reviews', 'Отзывы', '⭐'],
  ['complaints', 'Жалобы', '🚩'],
  ['support', 'Обращения', '💬'],
  ['payments', 'Платежи', '💫'],
  ['log', 'Журнал', '🗂'],
];

function renderLogin() {
  const expired = location.hash === '#expired';
  document.title = 'Вход · Админка Comn Course';
  root.innerHTML = `<div class="login">
    <img src="/logo.svg" alt="">
    <h1>Админка Comn Course</h1>
    ${expired ? '<p class="badge red">Ссылка для входа устарела или уже использована</p>' : ''}
    <ol>
      <li>Открой бота Comn Course в Telegram.</li>
      <li>Отправь команду <code>/admin</code>.</li>
      <li>Нажми «Войти в админку». Ссылка работает 10 минут и один раз.</li>
    </ol>
    <p class="hint">Войти может только тот, чей Telegram id указан в ADMIN_IDS.</p>
  </div>`;
}

function shell(section, content) {
  const badge = (k) => (state.counts[k] ? `<span class="badge orange">${state.counts[k]}</span>` : '');
  root.innerHTML = `<div class="layout">
    <aside class="side">
      <div class="brand"><img src="/logo.svg" alt="">Админка</div>
      ${SECTIONS.map(([id, title, icon]) => `<a class="nav${id === section ? ' on' : ''}" href="#${id}"><span>${icon}</span>${title}${badge(id)}</a>`).join('')}
      <div class="side-foot">
        ${state.me ? person(state.me.user, { link: false }) : ''}
        <div class="actions"><button class="btn small" data-logout>Выйти</button><button class="btn small" data-logout-all title="Сбросить вход на всех устройствах у всех админов">Выйти везде</button></div>
      </div>
    </aside>
    <main class="main" id="main">${content}</main>
  </div>`;
  root.querySelector('[data-logout]').onclick = () => logout(false);
  root.querySelector('[data-logout-all]').onclick = () => logout(true);
  return document.getElementById('main');
}

async function logout(all) {
  if (all && !(await ask({ title: 'Выйти на всех устройствах?', text: 'Всем админам придётся заново войти через /admin в боте.', ok: 'Выйти везде', danger: true }))) return;
  await fetch('/api/admin/logout', { method: 'POST', headers: { 'content-type': 'application/json', 'x-admin': '1' }, body: JSON.stringify({ all }) });
  state.me = null;
  renderLogin();
}

// ---------- роутер ----------
async function route() {
  if (!state.me) {
    try {
      state.me = await api('GET', '/me');
    } catch (e) {
      return fail(e);
    }
  }
  const [section = 'dashboard', id] = location.hash.replace(/^#/, '').split('/');
  const view = VIEWS[section] ? section : 'dashboard';
  const main = shell(view, '<div class="hint">Загрузка…</div>');
  document.title = `${SECTIONS.find((s) => s[0] === view)[1]} · Админка Comn Course`;
  try {
    await VIEWS[view](main, id ? Number(id) : null);
  } catch (e) {
    fail(e);
    if (!e.silent) main.innerHTML = `<div class="empty">${h(e.message)}</div>`;
  }
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', route);

// Обновить счётчики в меню (новые жалобы и обращения)
async function refreshCounts() {
  try {
    const s = await api('GET', '/stats');
    state.counts = { complaints: s.inbox.complaints, support: s.inbox.support };
    return s;
  } catch (e) {
    fail(e);
    return null;
  }
}

// Список с поиском, фильтрами и «Показать ещё»
function listView(main, { title, path, filters = [], search = '', columns, row, onRow, extra = () => '', summary }) {
  const params = new URLSearchParams(sessionStorage.getItem('f:' + path) || '');
  let items = [];
  let total = 0;
  main.innerHTML = `<h1>${title}</h1>
    <div class="toolbar">
      ${search ? `<input class="input search" type="search" placeholder="${h(search)}" value="${h(params.get('q') || '')}">` : ''}
      ${filters
        .map(([key, opts]) => {
          const cur = params.get(key) ?? opts[0][0];
          return `<div class="seg" data-key="${key}">${opts.map(([v, t]) => `<button data-v="${v}" class="${v === cur ? 'on' : ''}">${t}</button>`).join('')}</div>`;
        })
        .join('')}
    </div>
    <div class="summary hint" style="margin-bottom:10px"></div>
    <div class="table-wrap"><table><thead><tr>${columns.map((c) => `<th class="${c.endsWith(' ') ? 'num' : ''}">${h(c.trim())}</th>`).join('')}</tr></thead><tbody></tbody></table><div class="more" hidden><button class="btn">Показать ещё</button></div></div>`;
  const tbody = main.querySelector('tbody');
  const more = main.querySelector('.more');
  const load = async (append = false) => {
    const qs = new URLSearchParams(params);
    qs.set('offset', append ? items.length : 0);
    sessionStorage.setItem('f:' + path, params.toString());
    const data = await api('GET', `${path}?${qs}`);
    items = append ? items.concat(data.items) : data.items;
    total = data.total ?? items.length;
    tbody.innerHTML = items.length ? items.map((it, i) => `<tr class="${onRow ? 'click' : ''}" data-i="${i}">${row(it)}</tr>`).join('') : `<tr><td colspan="${columns.length}" class="empty">Ничего не нашлось</td></tr>`;
    more.hidden = data.total == null ? data.items.length < 50 : items.length >= total;
    main.querySelector('.summary').innerHTML = summary ? summary(data) : data.total != null ? `Всего: ${num(total)}` : '';
    for (const tr of tbody.querySelectorAll('tr[data-i]')) {
      tr.onclick = (e) => {
        if (e.target.closest('a, button')) return;
        onRow?.(items[tr.dataset.i]);
      };
    }
    extra(tbody, items, () => load());
  };
  const input = main.querySelector('.search');
  let t;
  if (input)
    input.oninput = () => {
      clearTimeout(t);
      t = setTimeout(() => {
        input.value.trim() ? params.set('q', input.value.trim()) : params.delete('q');
        load().catch(fail);
      }, 300);
    };
  for (const seg of main.querySelectorAll('.seg')) {
    seg.onclick = (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      seg.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
      params.set(seg.dataset.key, b.dataset.v);
      load().catch(fail);
    };
  }
  more.querySelector('button').onclick = () => load(true).catch(fail);
  return load();
}

// Действие по кнопке: подтверждение, запрос, сообщение, обновление
async function act(fn, okText, after) {
  try {
    const res = await fn();
    if (res === false) return;
    if (okText) toast(okText);
    await after?.();
  } catch (e) {
    fail(e);
  }
}

// ---------- разделы ----------
const VIEWS = {
  async dashboard(main) {
    const s = await refreshCounts();
    if (!s) return;
    shell('dashboard', '');
    main = document.getElementById('main');
    const T = s.totals;
    const D = s.today;
    const tile = (label, value, sub = '', href = '', warn = false) =>
      `<${href ? `a href="${href}"` : 'div'} class="card tile${warn ? ' warn' : ''}"><div class="label">${label}</div><div class="value">${value}</div>${sub ? `<div class="sub">${sub}</div>` : ''}</${href ? 'a' : 'div'}>`;
    const chart = (title, data, unit = '') => {
      const max = Math.max(...data, 1);
      const sum = data.reduce((a, b) => a + b, 0);
      return `<div class="card"><div class="chart-head"><span>${title}</span><b>${num(sum)}${unit}</b></div>
        <div class="chart">${data.map((v, i) => `<div class="bar${v ? '' : ' zero'}" style="height:${Math.max(2, (v / max) * 100)}%" title="${s.daily.labels[i]}: ${num(v)}${unit}"></div>`).join('')}</div>
        <div class="chart-axis"><span>${s.daily.labels[0]}</span><span>${s.daily.labels.at(-1)}</span></div></div>`;
    };
    const barsList = (title, rows) => {
      const max = Math.max(...rows.map((r) => r.c), 1);
      return `<div class="card"><div style="margin-bottom:6px">${title}</div><div class="bars-list">${
        rows.length ? rows.map((r) => `<div class="row"><span class="clip">${h(r.s || r.name || '—')}</span><b>${num(r.c)}</b><div class="track"><i style="width:${(r.c / max) * 100}%"></i></div></div>`).join('') : '<div class="hint">Пока нет данных</div>'
      }</div></div>`;
    };
    main.innerHTML = `<h1>Сводка</h1>
      <div class="grid tiles">
        ${tile('Жалобы без ответа', num(s.inbox.complaints), 'разобрать', '#complaints', s.inbox.complaints > 0)}
        ${tile('Обращения без ответа', num(s.inbox.support), 'ответить', '#support', s.inbox.support > 0)}
        ${tile('Пользователи', num(T.users), `+${num(D.users)} за сутки · ${num(D.active)} заходили`, '#users')}
        ${tile('Исполнители', num(T.executors), `в каталоге ${num(T.executors_visible)}`)}
        ${tile('Запросы', num(T.requests), `открыто ${num(T.requests_open)} · +${num(D.requests)} за сутки`, '#requests')}
        ${tile('Отклики', num(T.responses), `+${num(D.responses)} за сутки`)}
        ${tile('Нажали «Написать»', num(T.contacts), `+${num(D.contacts)} за сутки`)}
        ${tile('Отзывы', num(T.reviews), '', '#reviews')}
        ${tile('Звёзды', num(T.stars) + ' ⭐', `+${num(D.stars)} за сутки${T.refunded ? ` · возвращено ${num(T.refunded)}` : ''}`, '#payments')}
        ${tile('В топе сейчас', num(T.bumped_executors + T.bumped_requests), `анкет ${num(T.bumped_executors)} · запросов ${num(T.bumped_requests)}`)}
        ${tile('Партнёрам', num(T.affiliate_stars) + ' ⭐', 'начислил Telegram')}
        ${tile('Заблокированы', num(T.banned), '', T.banned ? '#users' : '')}
      </div>
      <h2>За 30 дней</h2>
      <div class="grid two">
        ${chart('Новые пользователи', s.daily.users)}
        ${chart('Новые запросы', s.daily.requests)}
        ${chart('Нажатия «Написать»', s.daily.contacts)}
        ${chart('Звёзды', s.daily.stars, ' ⭐')}
      </div>
      <h2>Откуда люди</h2>
      <div class="grid two">
        ${barsList('Источники новых пользователей за 30 дней', s.sources)}
        ${barsList('Исполнители по вузам', s.universities)}
      </div>`;
  },

  async users(main, id) {
    if (id) return userCard(main, id);
    return listView(main, {
      title: 'Пользователи',
      path: '/users',
      search: 'Имя, @ник или Telegram id',
      filters: [
        ['filter', [['all', 'Все'], ['executors', 'Исполнители'], ['new', 'Новые за неделю'], ['banned', 'Заблокированы']]],
        ['sort', [['new', 'Сначала новые'], ['seen', 'Недавно заходили']]],
      ],
      columns: ['Пользователь', 'Вуз', 'Роль', 'Запросов ', 'Жалоб ', 'Пришёл', 'Заходил'],
      row: (u) => `<td>${person(u)}</td><td class="clip">${h(u.university || '—')}</td>
        <td>${u.is_executor ? '<span class="badge green">исполнитель</span>' : '<span class="hint">заказчик</span>'}</td>
        <td class="num">${num(u.requests)}</td><td class="num">${u.complaints ? `<span class="badge red">${u.complaints}</span>` : '0'}</td>
        <td class="nowrap">${fmtDate(u.created_at, false)}${u.start_param ? `<div class="hint clip">${h(u.start_param)}</div>` : ''}</td><td class="nowrap">${ago(u.last_seen_at)}</td>`,
      onRow: (u) => (location.hash = `users/${u.id}`),
    });
  },

  async requests(main, id) {
    if (id) return requestCard(main, id);
    return listView(main, {
      title: 'Запросы',
      path: '/requests',
      search: 'Текст, предмет, #номер или id заказчика',
      filters: [['status', [['all', 'Все'], ['open', 'Открытые'], ['bumped', 'В топе'], ['closed', 'Закрытые'], ['removed', 'Сняты модератором']]]],
      columns: ['#', 'Запрос', 'Заказчик', 'Откликов ', 'Статус', 'Создан'],
      row: (r) => `<td class="hint">${r.id}</td><td><div class="clip"><b>${h(r.title)}</b></div><div class="hint clip">${h([r.subject, r.university].filter(Boolean).join(' · '))}</div></td>
        <td>${person(r.customer)}</td><td class="num">${num(r.responses_count)}</td><td>${requestStatus(r)}</td><td class="nowrap">${fmtDate(r.created_at)}</td>`,
      onRow: (r) => (location.hash = `requests/${r.id}`),
    });
  },

  async reviews(main) {
    return listView(main, {
      title: 'Отзывы',
      path: '/reviews',
      search: 'Текст отзыва или id пользователя',
      filters: [['rating', [['all', 'Все'], ['low', '1–2 ★'], ['text', 'С текстом']]]],
      columns: ['Оценка', 'Кто', 'Кого', 'Отзыв', 'Когда', ''],
      row: (r) => `<td class="stars">${starsLine(r.rating)}</td><td>${person(r.author)}</td>
        <td>${person(r.target)}<div class="hint">как ${r.role === 'executor' ? 'исполнителя' : 'заказчика'}</div></td>
        <td><div class="clip">${h(r.text) || '<span class="hint">без текста</span>'}</div></td><td class="nowrap">${fmtDate(r.created_at)}</td>
        <td><button class="btn small danger" data-del="${r.id}">Удалить</button></td>`,
      extra: (tbody, items, reload) => bindReviewDelete(tbody, reload),
    });
  },

  async complaints(main) {
    return listView(main, {
      title: 'Жалобы',
      path: '/complaints',
      filters: [['status', [['open', 'Новые'], ['resolved', 'Разобранные'], ['all', 'Все']]]],
      columns: ['На кого', 'От кого', 'Жалоба', 'Когда', ''],
      row: (c) => complaintRow(c),
      extra: (tbody, items, reload) => bindComplaintActions(tbody, items, async () => (await refreshCounts(), reload())),
    });
  },

  async support(main, id) {
    if (id) return supportThread(main, id);
    return listView(main, {
      title: 'Обращения в команду',
      path: '/support',
      filters: [['filter', [['open', 'Без ответа'], ['all', 'Все']]]],
      columns: ['Кто', 'Последнее сообщение', 'Сообщений ', 'Когда'],
      row: (m) => `<td>${person(m.user)}</td><td><div class="clip">${m.topic === 'payment' ? '<span class="badge orange">оплата</span> ' : ''}${m.answered ? '<span class="hint">команда: </span>' : ''}${h(m.text) || '<span class="hint">отмечено без ответа</span>'}</div></td>
        <td class="num">${num(m.n)}</td><td class="nowrap">${ago(m.created_at)}</td>`,
      onRow: (m) => (location.hash = `support/${m.user_id}`),
      summary: (d) => `Без ответа: ${num(d.unanswered)}`,
    });
  },

  async payments(main) {
    return listView(main, {
      title: 'Платежи',
      path: '/payments',
      search: 'id пользователя или charge_id',
      filters: [['status', [['all', 'Все'], ['paid', 'Оплачены'], ['refunded', 'Возвращены']]]],
      columns: ['Когда', 'Кто', 'За что', 'Звёзд ', 'Партнёру', 'Статус', ''],
      row: (p) => paymentRow(p, true),
      extra: (tbody, items, reload) => bindRefund(tbody, items, reload),
      summary: (d) => `Платежей: ${num(d.total)} · на ${num(d.stars)} ⭐`,
    });
  },

  async log(main) {
    const ACTIONS = {
      login: 'вошёл в админку', logout_all: 'сбросил вход везде', ban: 'заблокировал', unban: 'разблокировал', refund: 'вернул звёзды',
      reply: 'ответил', support_done: 'закрыл обращение без ответа', remove_request: 'снял запрос', restore_request: 'вернул запрос',
      delete_review: 'удалил отзыв о', resolve_complaint: 'разобрал жалобу', reopen_complaint: 'вернул жалобу в новые',
      hide_executor: 'скрыл анкету', show_executor: 'вернул анкету',
    };
    const target = (r) => {
      if (!r.target) return '';
      if (/request/.test(r.action)) return `<a href="#requests/${h(r.target)}">запрос #${h(r.target)}</a>`;
      if (/complaint/.test(r.action)) return `#${h(r.target)}`;
      return `<a href="#users/${h(r.target)}">${h(r.target)}</a>`;
    };
    return listView(main, {
      title: 'Журнал действий',
      path: '/log',
      columns: ['Когда', 'Админ', 'Действие', 'Подробности'],
      row: (r) => `<td class="nowrap">${fmtDate(r.created_at)}</td><td>${person(r.admin)}</td><td>${h(ACTIONS[r.action] || r.action)} ${target(r)}</td><td><div class="clip">${h(r.details)}</div></td>`,
    });
  },
};

const requestStatus = (r) =>
  r.moderated ? '<span class="badge red">снят</span>' : r.status === 'open' ? `<span class="badge green">открыт</span>${r.is_bumped ? ' <span class="badge orange">в топе</span>' : ''}` : '<span class="badge">закрыт</span>';

const paymentRow = (p, withUser) => `<td class="nowrap">${fmtDate(p.created_at)}</td>${withUser ? `<td>${person(p.user)}</td>` : ''}
  <td>${h(p.product_title)}${p.request_id ? ` <a href="#requests/${p.request_id}">#${p.request_id}</a>` : ''}<div class="hint" style="font-size:11.5px;word-break:break-all">${h(p.charge_id || '')}</div></td>
  <td class="num"><b>${num(p.stars)}</b></td>
  <td>${p.affiliate_stars != null ? `${String(p.affiliate_stars).replace('.', ',')} ⭐${p.affiliate ? `<div class="hint">${h(p.affiliate.name)}</div>` : ''}` : '<span class="hint">—</span>'}</td>
  <td>${p.status === 'refunded' ? '<span class="badge">возвращён</span>' : '<span class="badge green">оплачен</span>'}</td>
  <td>${p.status === 'paid' ? `<button class="btn small danger" data-refund="${p.id}">Вернуть</button>` : ''}</td>`;

const complaintRow = (c, { showTarget = true } = {}) => `${showTarget ? `<td>${person(c.target)}${c.target_total > 1 ? `<div><span class="badge red">жалоб всего: ${c.target_total}</span></div>` : ''}</td>` : ''}
  <td>${person(c.author)}</td>
  <td><div class="quote">${h(c.text)}</div>${c.request_id ? `<a href="#requests/${c.request_id}" class="hint">запрос #${c.request_id}${c.request_title ? ': ' + h(c.request_title) : ''}</a>` : ''}
    ${c.resolved_at ? `<div class="hint">разобрана ${fmtDate(c.resolved_at)}${c.resolved_by ? ', ' + h(c.resolved_by.name) : ''}</div>` : ''}</td>
  <td class="nowrap">${fmtDate(c.created_at)}</td>
  <td><div class="actions">${c.resolved_at ? `<button class="btn small" data-reopen="${c.id}">В новые</button>` : `<button class="btn small primary" data-resolve="${c.id}">Разобрана</button>`}
    ${c.target && !c.target.is_banned ? `<button class="btn small danger" data-ban="${c.target.id}" data-cid="${c.id}">Заблокировать</button>` : ''}</div></td>`;

function bindComplaintActions(scope, items, reload) {
  for (const b of scope.querySelectorAll('[data-resolve], [data-reopen]')) {
    b.onclick = () => act(() => api('POST', `/complaints/${b.dataset.resolve || b.dataset.reopen}/resolve`, { resolved: !!b.dataset.resolve }), b.dataset.resolve ? 'Жалоба разобрана' : 'Жалоба снова в новых', reload);
  }
  for (const b of scope.querySelectorAll('[data-ban]')) {
    b.onclick = () => banDialog(Number(b.dataset.ban), b.dataset.cid ? Number(b.dataset.cid) : null, reload);
  }
}

async function banDialog(userId, complaintId, after) {
  const r = await ask({
    title: 'Заблокировать пользователя?',
    text: 'Он не сможет открыть приложение, его открытые запросы закроются, анкета пропадёт из каталога. Разблокировать можно в любой момент.',
    ok: 'Заблокировать',
    danger: true,
    fields: [{ name: 'reason', placeholder: 'Причина (видна только админам)' }],
  });
  if (!r) return;
  await act(async () => {
    await api('POST', `/users/${userId}/ban`, { banned: true, reason: r.reason });
    if (complaintId) await api('POST', `/complaints/${complaintId}/resolve`, { resolved: true });
  }, 'Заблокирован', after);
}

function bindReviewDelete(scope, reload) {
  for (const b of scope.querySelectorAll('[data-del]')) {
    b.onclick = async () => {
      if (!(await ask({ title: 'Удалить отзыв?', text: 'Отзыв пропадёт из профиля, рейтинг пересчитается. Вернуть его нельзя.', ok: 'Удалить', danger: true }))) return;
      act(() => api('DELETE', `/reviews/${b.dataset.del}`), 'Отзыв удалён', reload);
    };
  }
}

function bindRefund(scope, items, reload) {
  for (const b of scope.querySelectorAll('[data-refund]')) {
    b.onclick = async () => {
      const p = items.find((x) => x.id === Number(b.dataset.refund));
      if (!(await ask({ title: `Вернуть ${num(p.stars)} ⭐?`, text: `Звёзды вернутся на баланс ${p.user?.name || 'пользователя'} в Telegram, ему придёт сообщение. Отменить возврат нельзя.`, ok: 'Вернуть звёзды', danger: true }))) return;
      act(() => api('POST', `/payments/${p.id}/refund`), 'Звёзды возвращены', reload);
    };
  }
}

async function messageDialog(userId, after) {
  const r = await ask({ title: 'Написать от имени команды', text: 'Сообщение придёт от бота с подписью «Ответ команды Comn Course».', ok: 'Отправить', fields: [{ name: 'text', placeholder: 'Текст сообщения', required: true }] });
  if (!r?.text) return;
  act(() => api('POST', `/users/${userId}/message`, { text: r.text }), 'Отправлено', after);
}

// ---------- карточка пользователя ----------
async function userCard(main, id) {
  const d = await api('GET', `/users/${id}`);
  const u = d.user;
  const e = d.executor;
  const rating = (r) => (r.count ? `<span class="stars">★</span> ${String(r.avg).replace('.', ',')} · ${r.count}` : '<span class="hint">нет отзывов</span>');
  const tgLink = u.username ? `https://t.me/${u.username}` : `tg://user?id=${u.id}`;
  const table = (cols, rows) =>
    rows ? `<div class="table-wrap"><table><thead><tr>${cols.map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>` : '<div class="card hint">Пусто</div>';
  const reviewRows = (list, who) =>
    list.map((r) => `<tr><td class="stars">${starsLine(r.rating)}</td><td>${person(r[who])}<div class="hint">как ${r.role === 'executor' ? 'исполнитель' : 'заказчик'}</div></td><td><div class="clip">${h(r.text) || '<span class="hint">без текста</span>'}</div></td><td class="nowrap">${fmtDate(r.created_at)}</td><td><button class="btn small danger" data-del="${r.id}">Удалить</button></td></tr>`).join('');
  main.innerHTML = `<div class="crumbs"><a href="#users">← Пользователи</a></div>
    <h1>${person(u, { big: true, link: false })}</h1>
    <div class="actions" style="margin-bottom:18px">
      <button class="btn primary" data-msg>Написать от команды</button>
      <a class="btn" href="${h(tgLink)}" target="_blank" rel="noopener">Открыть в Telegram</a>
      <a class="btn" href="#support/${u.id}">Переписка</a>
      ${e ? `<button class="btn" data-vis>${e.is_hidden ? 'Вернуть анкету в каталог' : 'Скрыть анкету из каталога'}</button>` : ''}
      ${u.is_banned ? '<button class="btn" data-unban>Разблокировать</button>' : '<button class="btn danger" data-ban-user>Заблокировать</button>'}
    </div>
    ${u.is_banned ? `<div class="card" style="margin-bottom:12px;border-color:var(--danger)"><b style="color:var(--danger)">Заблокирован</b> ${fmtDate(u.banned_at)}${u.ban_reason ? `<div class="quote">${h(u.ban_reason)}</div>` : ''}</div>` : ''}
    <div class="grid two">
      <div class="card kv">
        <div class="k">Telegram id</div><div class="v"><code>${u.id}</code></div>
        <div class="k">Ник</div><div class="v">${u.username ? '@' + h(u.username) : '—'}</div>
        <div class="k">Пришёл</div><div class="v">${fmtDate(u.created_at)}</div>
        <div class="k">Заходил</div><div class="v">${ago(u.last_seen_at)}</div>
        <div class="k">Откуда</div><div class="v">${h(u.start_param || '—')}</div>
        <div class="k">Пригласил</div><div class="v">${u.referrer ? person(u.referrer) : '—'}</div>
        <div class="k">Привёл людей</div><div class="v">${num(u.invited)}</div>
        <div class="k">Как исполнитель</div><div class="v">${rating(d.ratings.executor)}</div>
        <div class="k">Как заказчик</div><div class="v">${rating(d.ratings.customer)}</div>
        <div class="k">Активность</div><div class="v">запросов ${d.stats.requests} · откликов ${d.stats.responses} · ему написали ${d.stats.contacts_in} · он написал ${d.stats.contacts_out}</div>
      </div>
      <div class="card">
        ${e ? `<div class="actions" style="margin-bottom:8px"><b>Анкета исполнителя</b>${e.is_hidden ? '<span class="badge">скрыта</span>' : '<span class="badge green">в каталоге</span>'}${e.bumped_until > Date.now() / 1000 ? `<span class="badge orange">в топе, ${num(e.bump_stars)} ⭐</span>` : ''}</div>
          <div class="kv"><div class="k">Вуз</div><div class="v">${h(e.university)}</div>
          <div class="k">Предметы</div><div class="v">${h(e.subjects.join(', ') || '—')}</div>
          <div class="k">Типы работ</div><div class="v">${h(e.work_types.join(', ') || '—')}</div>
          <div class="k">Цена от</div><div class="v">${e.price_from ? num(e.price_from) + ' ₽' : '—'}</div></div>
          ${e.about ? `<div class="quote">${h(e.about)}</div>` : ''}` : '<div class="hint">Анкеты исполнителя нет</div>'}
      </div>
    </div>
    <h2>Жалобы на него (${d.complaints_about.length})</h2>
    <div data-sec="ca">${table(['От кого', 'Жалоба', 'Когда', ''], d.complaints_about.map((c) => `<tr>${complaintRow(c, { showTarget: false })}</tr>`).join(''))}</div>
    <h2>Запросы (${d.requests.length})</h2>
    ${table(['#', 'Запрос', 'Статус', 'Создан'], d.requests.map((r) => `<tr class="click" onclick="location.hash='requests/${r.id}'"><td class="hint">${r.id}</td><td><b>${h(r.title)}</b><div class="hint">${h(r.subject)}</div></td><td>${requestStatus({ ...r, is_bumped: r.bumped_until > Date.now() / 1000 })}</td><td class="nowrap">${fmtDate(r.created_at)}</td></tr>`).join(''))}
    <h2>Отзывы о нём (${d.reviews_about.length})</h2>
    <div data-sec="ra">${table(['Оценка', 'Кто', 'Отзыв', 'Когда', ''], reviewRows(d.reviews_about, 'author'))}</div>
    <h2>Его отзывы (${d.reviews_by.length})</h2>
    <div data-sec="rb">${table(['Оценка', 'Кому', 'Отзыв', 'Когда', ''], reviewRows(d.reviews_by, 'target'))}</div>
    <h2>Платежи (${d.payments.length})</h2>
    <div data-sec="pay">${table(['Когда', 'За что', 'Звёзд', 'Партнёру', 'Статус', ''], d.payments.map((p) => `<tr>${paymentRow(p, false)}</tr>`).join(''))}</div>
    ${d.complaints_by.length ? `<h2>Его жалобы (${d.complaints_by.length})</h2>${table(['На кого', 'От кого', 'Жалоба', 'Когда', ''], d.complaints_by.map((c) => `<tr>${complaintRow(c)}</tr>`).join(''))}` : ''}`;
  const reload = () => userCard(main, id);
  main.querySelector('[data-msg]').onclick = () => messageDialog(u.id);
  main.querySelector('[data-ban-user]')?.addEventListener('click', () => banDialog(u.id, null, reload));
  main.querySelector('[data-unban]')?.addEventListener('click', () => act(() => api('POST', `/users/${u.id}/ban`, { banned: false }), 'Разблокирован', reload));
  main.querySelector('[data-vis]')?.addEventListener('click', () => act(() => api('POST', `/users/${u.id}/executor-visibility`, { hidden: !e.is_hidden }), e.is_hidden ? 'Анкета снова в каталоге' : 'Анкета скрыта. Человек может вернуть её сам в профиле', reload));
  bindReviewDelete(main, reload);
  bindComplaintActions(main, [], reload);
  bindRefund(main, d.payments.map((p) => ({ ...p, user: u })), reload);
}

// ---------- карточка запроса ----------
async function requestCard(main, id) {
  const r = await api('GET', `/requests/${id}`);
  main.innerHTML = `<div class="crumbs"><a href="#requests">← Запросы</a></div>
    <h1>#${r.id} ${h(r.title)} ${requestStatus(r)}</h1>
    <div class="actions" style="margin-bottom:18px">
      ${r.moderated ? '<button class="btn" data-restore>Вернуть в ленту</button>' : '<button class="btn danger" data-remove>Снять с публикации</button>'}
      <button class="btn" data-msg>Написать заказчику</button>
    </div>
    <div class="grid two">
      <div class="card kv">
        <div class="k">Заказчик</div><div class="v">${person(r.customer)}</div>
        <div class="k">Категория</div><div class="v">${h(CATEGORY[r.category] || r.category)}</div>
        <div class="k">Предмет</div><div class="v">${h(r.subject || '—')}</div>
        <div class="k">Тип работы</div><div class="v">${h(r.work_type || '—')}</div>
        <div class="k">Вуз</div><div class="v">${h(r.university || '—')}</div>
        <div class="k">Срок</div><div class="v">${h(r.deadline || '—')}</div>
        <div class="k">Бюджет</div><div class="v">${r.budget ? num(r.budget) + ' ₽' : '—'}</div>
        <div class="k">Создан</div><div class="v">${fmtDate(r.created_at)}</div>
        ${r.closed_at ? `<div class="k">Закрыт</div><div class="v">${fmtDate(r.closed_at)}</div>` : ''}
        ${r.chosen ? `<div class="k">Выбран</div><div class="v">${person(r.chosen)}</div>` : ''}
        ${r.is_bumped ? `<div class="k">В топе</div><div class="v">до ${fmtDate(r.bumped_until)}, ${num(r.bump_stars)} ⭐</div>` : ''}
      </div>
      <div class="card"><b>Описание</b><div class="quote">${h(r.description) || '<span class="hint">нет</span>'}</div></div>
    </div>
    <h2>Отклики (${r.responses.length})</h2>
    ${r.responses.length ? `<div class="table-wrap"><table><thead><tr><th>Исполнитель</th><th>Сообщение</th><th class="num">Цена</th><th>Когда</th></tr></thead><tbody>
      ${r.responses.map((x) => `<tr><td>${person(x.executor)}</td><td><div class="quote">${h(x.message)}</div></td><td class="num">${x.price ? num(x.price) + ' ₽' : '—'}</td><td class="nowrap">${fmtDate(x.created_at)}</td></tr>`).join('')}
    </tbody></table></div>` : '<div class="card hint">Откликов нет</div>'}
    ${r.complaints.length ? `<h2>Жалобы (${r.complaints.length})</h2><div class="table-wrap"><table><tbody>${r.complaints.map((c) => `<tr>${complaintRow(c)}</tr>`).join('')}</tbody></table></div>` : ''}`;
  const reload = () => requestCard(main, id);
  main.querySelector('[data-msg]').onclick = () => messageDialog(r.customer_id);
  main.querySelector('[data-restore]')?.addEventListener('click', () => act(() => api('POST', `/requests/${r.id}/restore`), 'Запрос снова в ленте', reload));
  main.querySelector('[data-remove]')?.addEventListener('click', async () => {
    const res = await ask({
      title: 'Снять запрос с публикации?',
      text: 'Запрос закроется и пропадёт из ленты, автор не сможет открыть его снова. Вернуть его можешь только ты.',
      ok: 'Снять',
      danger: true,
      fields: [
        { name: 'reason', placeholder: 'Причина (увидит автор)' },
        { name: 'notify', type: 'check', label: 'Написать автору', value: true },
      ],
    });
    if (res) act(() => api('POST', `/requests/${r.id}/remove`, res), 'Запрос снят', reload);
  });
  bindComplaintActions(main, [], reload);
}

// ---------- переписка ----------
async function supportThread(main, id) {
  const d = await api('GET', `/support/${id}`);
  main.innerHTML = `<div class="crumbs"><a href="#support">← Обращения</a></div>
    <h1>${person(d.user)}</h1>
    <div class="card">
      <div class="chat">${
        d.messages.length
          ? d.messages
              .map((m) =>
                m.direction === 'out' && !m.text
                  ? `<div class="msg done">${h(m.admin?.name || 'Команда')} отметил: ответ не нужен · ${fmtDate(m.created_at)}</div>`
                  : `<div class="msg ${m.direction}">${m.topic === 'payment' ? '<span class="badge orange">оплата</span> ' : ''}${h(m.text)}<div class="meta">${m.direction === 'out' ? h(m.admin?.name || 'Команда') + ' · ' : ''}${fmtDate(m.created_at)}</div></div>`,
              )
              .join('')
          : '<div class="hint">Сообщений пока нет</div>'
      }</div>
      <form class="reply" style="margin-top:14px">
        <textarea name="text" placeholder="Ответ придёт от бота с подписью «Ответ команды Comn Course»" required></textarea>
        <div class="actions" style="margin-top:8px;justify-content:space-between">
          <button type="button" class="btn" data-done>Ответ не нужен</button>
          <button class="btn primary">Отправить</button>
        </div>
      </form>
    </div>`;
  const chat = main.querySelector('.chat');
  chat.scrollTop = chat.scrollHeight;
  const reload = async () => (await refreshCounts(), supportThread(main, id));
  const form = main.querySelector('form');
  form.onsubmit = (e) => {
    e.preventDefault();
    const text = form.elements.text.value.trim();
    if (text) act(() => api('POST', `/users/${id}/message`, { text }), 'Отправлено', reload);
  };
  main.querySelector('[data-done]').onclick = () => act(() => api('POST', `/support/${id}/done`), 'Отмечено', reload);
}

// ---------- старт ----------
(async () => {
  if (tg?.initData) {
    tg.ready();
    tg.expand();
  }
  if (location.hash === '#expired') {
    try {
      state.me = await api('GET', '/me');
      location.hash = '';
    } catch {}
    if (!state.me) return renderLogin();
  }
  refreshCounts().then(route);
})();
