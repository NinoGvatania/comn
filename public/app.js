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
// 20 → «20», 12.5 → «12,5»
const fmtNum = (n) => String(Math.round((Number(n) || 0) * 100) / 100).replace('.', ',');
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
const avatar = (u, cls = '') => {
  if (u?.photo_url) return `<img class="avatar ${cls}" src="${esc(u.photo_url)}" alt="" />`;
  const letter = (u?.name || '?').trim()[0]?.toUpperCase() || '?';
  return `<div class="avatar ${cls}" style="background:${COLORS[Math.abs(u?.id || 0) % COLORS.length]}">${esc(letter)}</div>`;
};
const stars = (n) => `<span class="stars">${'★'.repeat(Math.round(n))}${'☆'.repeat(5 - Math.round(n))}</span>`;
// Лига исполнителя. Абитуриента (стартовую) в списках не показываем, чтобы не шуметь
const leagueBadge = (l, all = false) => (l && (all || l.rank > 0) ? `<span class="badge lvl lvl-${l.key}">${l.emoji} ${esc(l.title)}</span>` : '');
const leagueCard = (l) => {
  if (!l) return '';
  const pts = (n) => `${n} ${plural(n, 'очко', 'очка', 'очков')}`;
  const next = !l.next
    ? `Ты в топ-10 своего вуза. Удержи место до конца сезона.`
    : l.next.need_top
      ? `До ${l.next.emoji} ${esc(l.next.title)}: ${l.next.need_points ? `ещё ${pts(l.next.need_points)} и ` : ''}войти в топ-${l.next.need_top} вуза.`
      : `До ${l.next.emoji} ${esc(l.next.title)}: ещё ${pts(l.next.need_points)}.`;
  return `<div class="card level-card">
    <div class="row between"><span class="sub">Лига исполнителя</span>${leagueBadge(l, true)}</div>
    <div class="row" style="gap:16px;margin-top:10px">
      <div><div class="title" style="font-size:22px">${l.points}</div><div class="sub">${plural(l.points, 'очко', 'очка', 'очков')} в сезоне</div></div>
      ${l.place ? `<div><div class="title" style="font-size:22px">${l.place}</div><div class="sub">место в вузе</div></div>` : ''}
    </div>
    <div style="margin-top:10px">${next}</div>
    <details style="margin-top:8px"><summary class="sub">Как это работает</summary><div class="sub" style="margin-top:6px">
      +3 очка за каждого нового человека, который нажал «Написать» в этом сезоне.<br>+5 за отзыв на 5★, −5 за отзыв на 1–2★.<br>
      Лиги: 🎒 Абитуриент, 📚 Студент (15), 📋 Староста (40), 🔬 Аспирант (80), 🎓 Профессор (150). 👑 Ректор: топ-10 вуза среди Профессоров.<br>
      Сезон: ${esc(l.season.title)}, до ${fmtDate(l.season.ends_at - 1)}. В новом сезоне очки обнуляются, а лига опускается на одну.
    </div></details>
  </div>`;
};
const ratingLine = (r, empty = 'нет отзывов') =>
  r?.count ? `<span class="rating">★ <b>${r.avg}</b> · ${r.count} ${plural(r.count, 'отзыв', 'отзыва', 'отзывов')}</span>` : `<span class="rating">${empty}</span>`;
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
// Избранное: кнопка-сердечко и одно делегированное нажатие на весь экран
const HEART = '<svg viewBox="0 0 24 24"><path d="M12 20.5s-7.5-4.6-7.5-10.4A4.3 4.3 0 0 1 12 7.4a4.3 4.3 0 0 1 7.5 2.7c0 5.8-7.5 10.4-7.5 10.4Z"/></svg>';
const favBtn = (kind, id, on) =>
  `<button class="fav-btn ${on ? 'on' : ''}" data-fav="${kind}:${id}" aria-label="${on ? 'Убрать из избранного' : 'В избранное'}" aria-pressed="${on ? 'true' : 'false'}">${HEART}</button>`;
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
  const res = await fetch(path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Что-то пошло не так');
  return data;
}

// ---------- состояние ----------
const state = {
  me: null,
  reqSeg: localStorage.getItem('reqSeg') || null,
  feedFilters: {},
  execFilters: {},
  execQuery: '',
  reqQuery: '',
};
const set = (k, v) => localStorage.setItem(k, v);

async function loadMe(fresh = false) {
  state.me = await api('/api/me', { fresh });
  if (state.me.user.university && state.feedFilters.university === undefined) state.feedFilters.university = state.me.user.university;
  return state.me;
}

// ---------- роутинг ----------
const routes = [
  [/^welcome$/, renderWelcome],
  [/^(requests)?$/, renderRequests],
  [/^executors$/, renderExecutors],
  [/^my$/, renderMy],
  [/^profile$/, renderProfile],
  [/^request\/new$/, renderRequestForm],
  [/^request\/(\d+)$/, renderRequest],
  [/^request\/(\d+)\/edit$/, renderRequestForm],
  [/^favorites$/, renderFavorites],
  [/^user\/(\d+)(\/review)?$/, renderUser],
  [/^executor\/edit$/, renderExecutorForm],
  [/^payments$/, renderPayments],
  [/^earn$/, renderEarn],
];
const TABS = { requests: 'requests', '': 'requests', executors: 'executors', my: 'my', profile: 'profile' };
const go = (hash) => (location.hash = hash);
let renderSeq = 0;

async function router() {
  closeSheet();
  const hash = location.hash.replace(/^#\/?/, '');
  const seq = ++renderSeq;
  if (!hash.startsWith('request/')) state.editResponse = null;
  const tab = TABS[hash];
  $tabbar.hidden = hash === 'welcome';
  document.documentElement.dataset.screen = tab || hash.split('/')[0] || 'requests';
  for (const b of $tabbar.querySelectorAll('button')) b.classList.toggle('on', b.dataset.tab === (tab || ''));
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
        if (seq === renderSeq) $app.innerHTML = `<div class="empty"><div class="em">😕</div>${esc(e.message)}<br><br><button class="btn small" onclick="location.reload()">Обновить</button></div>`;
      }
      window.scrollTo(0, 0);
      return;
    }
  }
  go('requests');
}

$app.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-fav]');
  if (!b) return;
  e.stopPropagation();
  const [kind, id] = b.dataset.fav.split(':');
  const on = !b.classList.contains('on');
  b.classList.toggle('on', on); // сразу, без ожидания сервера
  b.setAttribute('aria-pressed', String(on));
  haptic(on ? 'medium' : 'soft');
  try {
    await api(`/api/favorites/${kind}/${id}`, { method: on ? 'POST' : 'DELETE' });
    if (on) toast(kind === 'executor' ? 'Исполнитель в избранном' : 'Запрос в избранном');
    if (location.hash === '#favorites' && !on) router();
  } catch (err) {
    b.classList.toggle('on', !on);
    b.setAttribute('aria-pressed', String(!on));
    toast(err.message);
  }
});

$tabbar.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-tab]');
  if (b) (haptic('soft'), go(b.dataset.tab));
});

// ---------- шторки (bottom sheet) ----------
function openSheet(title, html, onMount) {
  $sheetRoot.innerHTML = `<div class="sheet-bg"><div class="sheet"><div class="sheet-head"><b>${esc(title)}</b><button class="btn ghost" data-close>Закрыть</button></div>${html}</div></div>`;
  const bg = $sheetRoot.firstElementChild;
  bg.addEventListener('click', (e) => {
    if (e.target === bg || e.target.closest('[data-close]')) closeSheet();
  });
  onMount?.(bg.querySelector('.sheet'));
}
function closeSheet() {
  $sheetRoot.innerHTML = '';
}

// Выбор из списка: один или несколько вариантов, с поиском и своим значением
// Поиск без учёта регистра и «ё»
const norm = (t) => String(t).toLowerCase().replace(/ё/g, 'е');

function pickFrom({ title, options, selected, multi = false, allowCustom = true, allowNone = false, onDone }) {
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
     ${allowNone || multi ? `<div class="row pick-foot">${allowNone ? '<button class="btn soft grow" data-none>Любой</button>' : ''}${multi ? '<button class="btn grow" data-done>Готово</button>' : ''}</div>` : ''}`,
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
        const custom = allowCustom && !all().some((o) => norm(o) === f) ? `<div class="opt-list"><button data-v="${esc(filter)}"><span>Добавить «${esc(filter)}»</span><span>＋</span></button></div>` : '';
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

// Перед переходом в личку: предупреждение один раз
async function contact(userId, requestId) {
  const doIt = async () => {
    try {
      const r = await api('/api/contact', { method: 'POST', body: { user_id: userId, request_id: requestId } });
      if (r.link) {
        if (tg?.openTelegramLink) tg.openTelegramLink(r.link);
        else window.open(r.link, '_blank');
      } else if (r.sent_to_bot) {
        toast('У пользователя нет юзернейма. Мы прислали ссылку на него в чат с ботом');
        setTimeout(() => tg?.close?.(), 1800);
      } else if (r.unreachable) {
        openSheet('Он напишет первым',
          `<p class="sub">У этого человека скрыт профиль в настройках приватности Telegram и нет юзернейма, поэтому открыть с ним чат отсюда нельзя.</p>
           <p class="sub">Мы отправили ему уведомление, что ты хочешь связаться. Он напишет тебе первым в личку.</p>
           <button class="btn block" data-ok>Понятно</button>`,
          (s) => s.querySelector('[data-ok]').addEventListener('click', closeSheet));
      }
    } catch (e) {
      toast(e.message);
    }
  };
  if (localStorage.getItem('warned')) return doIt();
  openSheet(
    'Перед тем как написать',
    `<div class="warn">Платформа не участвует в расчётах. Не плати 100% вперёд незнакомым людям: договаривайтесь о предоплате частями или оплате по готовности.</div>
     <p class="sub">Если тебя обманули, нажми «Пожаловаться» в профиле пользователя, и мы его заблокируем.</p>
     <button class="btn block" data-ok>Понятно, написать</button>`,
    (s) => s.querySelector('[data-ok]').addEventListener('click', () => (set('warned', '1'), closeSheet(), doIt())),
  );
}

function reviewSheet({ target, role, existing, onDone }) {
  let rating = existing?.rating || 0;
  openSheet(
    role === 'executor' ? 'Отзыв об исполнителе' : 'Отзыв о заказчике',
    `<div class="row" style="margin-bottom:6px">${avatar(target)}<div><b>${esc(target.name)}</b><div class="sub">${role === 'executor' ? 'как исполнитель' : 'как заказчик'}</div></div></div>
     <div class="star-input">${[1, 2, 3, 4, 5].map((i) => `<button data-s="${i}">★</button>`).join('')}</div>
     <label class="field"><span>${role === 'executor' ? 'Как помог? Уложился в срок?' : 'Чётко поставил задачу? Заплатил как договорились?'}</span>
     <textarea data-t maxlength="1500" placeholder="Поделись впечатлением">${esc(existing?.text || '')}</textarea></label>
     <button class="btn block" data-send>Отправить</button>`,
    (s) => {
      const paint = () => s.querySelectorAll('[data-s]').forEach((b) => b.classList.toggle('on', Number(b.dataset.s) <= rating));
      paint();
      s.querySelector('.star-input').addEventListener('click', (e) => {
        const b = e.target.closest('[data-s]');
        if (b) ((rating = Number(b.dataset.s)), haptic('soft'), paint());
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
const promoPlate = (stars, until, rank) => `
  <div class="promo-plate">
    <div><div class="num">${stars} ⭐</div><div class="lbl">ставка</div></div>
    <div><div class="num">${rank ? `${rank.place}<small> из ${rank.total}</small>` : '—'}</div><div class="lbl">место в топе</div></div>
    <div><div class="num">${leftText(until)}</div><div class="lbl">до ${new Date(until * 1000).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}</div></div>
  </div>`;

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
    ? `Твоя ставка ${mine.stars} ⭐, в топе до ${fmtDateTime(mine.until)}. Доплата прибавится к ставке и продлит топ на ${hours} ч с момента оплаты.`
    : `Ставка действует ${hours} ч. Среди поднятых выше тот, кто поставил больше.`;
  const lead = top
    ? mine && mine.stars > top
      ? `Ты сейчас первый. Ближайшая ставка ${top} ⭐.`
      : `Сейчас первое место: ${top} ⭐. Чтобы встать первым, ${mine ? 'доплати' : 'поставь'} от ${toFirst} ⭐.`
    : mine
      ? 'Ты сейчас первый, других ставок нет.'
      : 'Ставок пока нет, любая ставка поставит тебя первым.';
  openSheet(
    `Поднять ${what} в топ`,
    `<p class="sub" style="margin:0 0 6px">${status}</p>
     <div class="warn" style="margin:8px 0 12px">${lead}</div>
     <div class="chips" data-presets style="margin-bottom:12px">${[...new Set([...(toFirst > min && !presets.includes(toFirst) ? [toFirst] : []), ...presets])]
       .sort((a, b) => a - b)
       .map((n) => `<button class="chip" data-v="${n}">${n} ⭐${n === toFirst && top && !(mine && mine.stars > top) ? ' · первое место' : ''}</button>`)
       .join('')}</div>
     <label class="field"><span>Своя сумма, от ${min} до ${max} ⭐</span><input type="number" inputmode="numeric" min="${min}" max="${max}" step="1" data-amount value="${amount}" /></label>
     <button class="btn block" data-pay></button>`,
    (s) => {
      const input = s.querySelector('[data-amount]');
      const pay = s.querySelector('[data-pay]');
      const sync = () => {
        const n = Number(input.value);
        s.querySelectorAll('[data-v]').forEach((b) => b.classList.toggle('on', Number(b.dataset.v) === n));
        const ok = Number.isInteger(n) && n >= min && n <= max;
        pay.disabled = !ok;
        pay.textContent = ok ? `🔥 Поставить ${n} ⭐` : n < min ? `Минимум ${min} ⭐` : `Максимум ${max} ⭐ за раз`;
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
function pickDate({ selected, onDone }) {
  const today = dayStart(new Date());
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
        cells.push(`<button class="${cls}" data-day="${i}" ${dt < today ? 'disabled' : ''}>${i}</button>`);
      }
      const canPrev = view > new Date(today.getFullYear(), today.getMonth(), 1);
      box.innerHTML = `
        <div class="chips" style="margin-bottom:14px">${quick.map(([t, dt], i) => `<button class="chip ${sameDay(dt, selected) ? 'on' : ''}" data-q="${i}">${t}</button>`).join('')}</div>
        <div class="cal card">
          <div class="cal-head"><button class="icon-btn" data-m="-1" ${canPrev ? '' : 'disabled'} aria-label="Назад"><svg viewBox="0 0 24 24"><path d="m14 6-6 6 6 6"/></svg></button>
            <b>${MONTHS[view.getMonth()]} ${view.getFullYear() !== today.getFullYear() ? view.getFullYear() : ''}</b>
            <button class="icon-btn" data-m="1" aria-label="Вперёд"><svg viewBox="0 0 24 24"><path d="m10 6 6 6-6 6"/></svg></button></div>
          <div class="cal-grid cal-wd">${['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'].map((w) => `<span>${w}</span>`).join('')}</div>
          <div class="cal-grid">${cells.join('')}</div>
        </div>
        <button class="btn soft block" style="margin-top:12px" data-none>Без срока</button>`;
      box.querySelectorAll('[data-m]').forEach((b) => b.addEventListener('click', () => ((view = new Date(view.getFullYear(), view.getMonth() + +b.dataset.m, 1)), draw())));
      const done = (dt) => (haptic('light'), closeSheet(), onDone(dt));
      box.querySelectorAll('[data-day]').forEach((b) => b.addEventListener('click', () => done(new Date(view.getFullYear(), view.getMonth(), +b.dataset.day))));
      box.querySelectorAll('[data-q]').forEach((b) => b.addEventListener('click', () => done(quick[b.dataset.q][1])));
      box.querySelector('[data-none]').addEventListener('click', () => done(null));
    };
    draw();
  });
}

const skeleton = (n = 3) => Array.from({ length: n }, () => '<div class="card skel"><i style="width:45%"></i><i style="width:85%;height:16px"></i><i style="width:60%"></i></div>').join('');

// ---------- экраны ----------
function renderWelcome() {
  $app.innerHTML = `
    <div class="poster">
      <svg class="sun" viewBox="0 0 300 300" aria-hidden="true"><g fill="#0e0e13" opacity=".9">${Array.from({ length: 9 }, (_, i) => `<rect x="138" y="-10" width="24" height="95" rx="4" transform="rotate(${i * 40} 150 150)" />`).join('')}</g><circle cx="150" cy="150" r="78" fill="#ff9a1a" /><circle cx="150" cy="150" r="78" fill="url(#g)" /><defs><radialGradient id="g" cx=".35" cy=".3"><stop offset="0" stop-color="#ffd27a" /><stop offset="1" stop-color="#ff5220" /></radialGradient></defs><circle cx="128" cy="140" r="6" fill="#0e0e13" /><circle cx="168" cy="140" r="6" fill="#0e0e13" /><path d="M128 166q20 16 40 0" stroke="#0e0e13" stroke-width="6" fill="none" stroke-linecap="round" /></svg>
      <h1>Студенты помогают студентам</h1>
      <p>Находи тех, кто уже сдал этот предмет в&nbsp;твоём вузе.</p>
      <div class="tags"><span>взаимопомощь</span><span>comn course</span></div>
    </div>
    <div class="stack" style="margin-top:14px">
      <button class="cat role" data-role="customer"><span class="ic" style="--g:linear-gradient(135deg,#ff9a1a,#ff5220)">🙋</span><span><b>Мне нужна помощь</b><span class="sub">Опиши задачу, и студенты откликнутся. Бесплатно.</span></span></button>
      <button class="cat role" data-role="executor"><span class="ic" style="--g:linear-gradient(135deg,#a9cde4,#5d5cf2)">🎓</span><span><b>Хочу помогать</b><span class="sub">Заполни анкету, получай запросы из своего вуза.</span></span></button>
    </div>
    <p class="sub" style="text-align:center;margin-top:18px">Роли можно совмещать: у заказчика и исполнителя свой рейтинг и свои отзывы.</p>`;
  $app.querySelectorAll('[data-role]').forEach((b) =>
    b.addEventListener('click', () => {
      set('onboarded', '1');
      if (b.dataset.role === 'executor') {
        go('executor/edit');
      } else {
        state.reqSeg = 'mine';
        set('reqSeg', 'mine');
        go('request/new');
      }
    }),
  );
}

const requestCard = (r, { showCustomer = true } = {}) => `
  <div class="card tap req-card" data-href="request/${r.id}">
    <div class="row between req-top"><span class="ellipsis">${esc(catTitle(r.category))}${r.subject ? ' · ' + esc(r.subject) : ''}</span><span class="row" style="gap:6px;flex:none">${r.is_bumped && r.status === 'open' ? '<span class="badge top">топ</span>' : ''}${r.status === 'closed' && showCustomer ? '<span class="badge grey">закрыт</span>' : ''}<span>${ago(r.created_at)}</span>${r.is_favorite !== undefined ? favBtn('request', r.id, r.is_favorite) : ''}</span></div>
    <div class="title">${esc(r.title)}</div>
    <div class="req-meta">${[r.university, r.deadline ? 'срок: ' + r.deadline : '', r.work_type].filter(Boolean).map(esc).join(' · ')}</div>
    <div class="row between req-bottom">
      ${showCustomer && r.customer ? `<div class="row grow" style="gap:8px">${avatar(r.customer, 'sm')}<span class="ellipsis sub">${esc(r.customer.name)}</span></div>` : `<span class="${r.status === 'open' ? 'badge ok' : 'badge grey'}">${r.status === 'open' ? 'открыт' : 'закрыт'}</span>`}
      ${showCustomer && r.is_mine ? `<span class="row" style="gap:8px;flex:none"><span class="badge mine">ваш запрос</span><b class="price">${r.responses_count} ${plural(r.responses_count, 'отклик', 'отклика', 'откликов')}</b></span>` : showCustomer ? (r.i_responded ? '<span class="sub">✓ ты откликнулся</span>' : r.budget ? `<b class="price">до ${r.budget} ₽</b>` : '<span class="sub">договорная</span>') : `<b class="price">${r.responses_count} ${plural(r.responses_count, 'отклик', 'отклика', 'откликов')}</b>`}
    </div>
  </div>`;

function bindHrefs(root = $app) {
  root.querySelectorAll('[data-href]').forEach((el) =>
    el.addEventListener('click', (e) => {
      if (e.target.closest('button:not([data-href]), a')) return;
      go(el.dataset.href);
    }),
  );
}

const emptyBlock = (em, html) => `<div class="empty center"><div class="em">${em}</div>${html}</div>`;
const filterIcon = (active) => `<button class="icon-btn" data-filters aria-label="Фильтры"><svg viewBox="0 0 24 24"><path d="M4 6h16M7 12h10M10 18h4"/></svg>${active ? '<span class="dot"></span>' : ''}</button>`;

// Шторка фильтров: поля задаются списком, общий код для запросов и исполнителей не нужен
function filterSheet({ fields, draft, extra = () => '', onExtra, onApply, onReset }) {
  const d = { ...draft };
  const draw = (s) => {
    s.innerHTML = fields.map((x) => `<label class="field"><span>${x.title}</span><button class="picker" data-p="${x.key}"><span class="val ${d[x.key] ? '' : 'ph'}">${esc(d[x.key] ? (x.label ? x.label(d[x.key]) : d[x.key]) : x.any)}</span><span>›</span></button></label>`).join('') +
      extra(d) +
      `<div class="row" style="margin-top:14px"><button class="btn soft grow" data-reset>Сбросить</button><button class="btn grow" data-apply>Применить</button></div>`;
    s.querySelectorAll('[data-p]').forEach((b) =>
      b.addEventListener('click', (e) => {
        e.preventDefault();
        const x = fields.find((ff) => ff.key === b.dataset.p);
        pickFrom({
          title: x.title, options: x.options.map((o) => (x.label ? x.label(o) : o)),
          selected: d[x.key] ? (x.label ? x.label(d[x.key]) : d[x.key]) : '', allowCustom: false, allowNone: true,
          onDone: (v) => ((d[x.key] = x.unlabel ? x.unlabel(v) : v), reopen()),
        });
      }),
    );
    onExtra?.(s, d);
    s.querySelector('[data-reset]').addEventListener('click', () => (closeSheet(), onReset()));
    s.querySelector('[data-apply]').addEventListener('click', () => (closeSheet(), onApply(d)));
  };
  const reopen = () => openSheet('Фильтры', '<div data-body></div>', (s) => draw(s.querySelector('[data-body]')));
  reopen();
}

async function renderRequests(_, alive) {
  const me = state.me;
  const f = state.feedFilters;
  const cats = me.catalog.categories;
  const catLabel = (id) => cats.find((c) => c.id === id)?.title || id;
  const chipsFor = ['university', 'subject', 'category', 'work_type'].filter((k) => f[k]);
  $app.innerHTML = `
    <div class="search"><input type="search" placeholder="Поиск по запросам" value="${esc(state.reqQuery)}" data-q />${filterIcon(chipsFor.length)}</div>
    ${chipsFor.length ? `<div class="chips scroll" style="margin-bottom:12px">${chipsFor.map((k) => `<button class="chip on" data-clear="${k}">${esc(k === 'category' ? catLabel(f[k]) : f[k])} ✕</button>`).join('')}</div>` : ''}
    <div data-list class="list-gap">${skeleton()}</div>
    <button class="btn fab" data-new>＋ Новый запрос</button>`;
  $app.querySelector('[data-new]').addEventListener('click', () => go('request/new'));
  $app.querySelectorAll('[data-clear]').forEach((b) => b.addEventListener('click', () => ((f[b.dataset.clear] = ''), router())));
  let t;
  $app.querySelector('[data-q]').addEventListener('input', (e) => {
    clearTimeout(t);
    t = setTimeout(() => ((state.reqQuery = e.target.value), load()), 300);
  });
  $app.querySelector('[data-filters]').addEventListener('click', () =>
    filterSheet({
      draft: f,
      fields: [
        { key: 'university', title: 'Вуз', any: 'Все вузы', options: me.catalog.universities },
        { key: 'subject', title: 'Предмет', any: 'Все предметы', options: me.catalog.subjects },
        { key: 'category', title: 'Категория', any: 'Все категории', options: cats.map((c) => c.id), label: catLabel, unlabel: (v) => cats.find((c) => c.title === v)?.id || '' },
        { key: 'work_type', title: 'Тип работы', any: 'Все типы', options: me.catalog.work_types },
      ],
      onApply: (d) => (Object.assign(f, d), router()),
      onReset: () => {
        for (const k of Object.keys(f)) f[k] = '';
        router();
      },
    }),
  );

  async function load() {
    const qs = new URLSearchParams(Object.entries({ scope: 'feed', ...f, q: state.reqQuery }).filter(([, v]) => v));
    const { items } = await api('/api/requests?' + qs);
    if (!alive()) return;
    const list = $app.querySelector('[data-list]');
    list.innerHTML = items.length
      ? items.map((r) => requestCard(r)).join('')
      : emptyBlock('📭', `Пока нет открытых запросов${chipsFor.length || state.reqQuery ? ' по этим фильтрам' : ''}.${me.executor ? '' : '<br><br><button class="btn small" data-href="executor/edit">Заполнить анкету исполнителя</button><br><span class="sub">Пришлём пуш, когда появится запрос по твоим предметам</span>'}`);
    bindHrefs(list);
  }
  await load();
}

// «Мои»: свои запросы и свои отклики
async function renderMy(_, alive) {
  const seg = state.reqSeg === 'responded' ? 'responded' : 'mine';
  $app.innerHTML = `
    <div class="seg"><button data-seg="mine">Мои запросы</button><button data-seg="responded">Мои отклики</button></div>
    <div data-list class="list-gap">${skeleton()}</div>
    <button class="btn fab" data-new>＋ Новый запрос</button>`;
  $app.querySelectorAll('[data-seg]').forEach((b) => {
    b.classList.toggle('on', b.dataset.seg === seg);
    b.addEventListener('click', () => ((state.reqSeg = b.dataset.seg), set('reqSeg', b.dataset.seg), router()));
  });
  $app.querySelector('[data-new]').addEventListener('click', () => go('request/new'));
  const { items } = await api('/api/requests?scope=' + seg);
  if (!alive()) return;
  const list = $app.querySelector('[data-list]');
  list.innerHTML = items.length
    ? items.map((r) => requestCard(r, { showCustomer: seg !== 'mine' })).join('')
    : seg === 'mine'
      ? emptyBlock('✍️', 'Ты ещё ничего не просил.<br>Опиши задачу, и студенты откликнутся.')
      : emptyBlock('🤝', 'Ты пока ни на что не откликался.<br><br><button class="btn small" data-href="requests">Открыть ленту</button>');
  bindHrefs(list);
}

async function renderRequestForm([, editId] = [], alive = () => true) {
  const me = state.me;
  const d = { category: 'work', title: '', description: '', subject: '', work_type: '', university: me.user.university || '', deadline: '', budget: '' };
  if (editId) {
    const data = await api('/api/requests/' + editId);
    if (!alive()) return;
    if (!data.is_owner) return go('request/' + editId);
    const r = data.request;
    Object.assign(d, { category: r.category, title: r.title, description: r.description, subject: r.subject, work_type: r.work_type, university: r.university, deadline: r.deadline, budget: r.budget ?? '' });
  }
  const draw = () => {
    $app.innerHTML = `<h1>${editId ? 'Редактировать запрос' : 'Новый запрос'}</h1>
      <label class="field"><span>Что нужно</span></label>
      <div class="cat-grid" style="margin-bottom:14px">${me.catalog.categories.map((c) => `<button class="cat ${d.category === c.id ? 'on' : ''}" data-cat="${c.id}"><b>${esc(c.title)}</b><span class="sub">${esc(c.hint)}</span></button>`).join('')}</div>
      <label class="field"><span>Коротко о задаче</span><input type="text" data-k="title" maxlength="120" placeholder="Например: разобрать билеты по матану" value="${esc(d.title)}" /></label>
      <label class="field"><span>Предмет</span><button class="picker" data-pick="subject"><span class="val ${d.subject ? '' : 'ph'}">${esc(d.subject || 'Выбери предмет')}</span><span>›</span></button></label>
      <label class="field"><span>Тип работы</span><button class="picker" data-pick="work_type"><span class="val ${d.work_type ? '' : 'ph'}">${esc(d.work_type || 'Не важно')}</span><span>›</span></button></label>
      <label class="field"><span>Вуз (исполнители из него увидят запрос первыми)</span><button class="picker" data-pick="university"><span class="val ${d.university ? '' : 'ph'}">${esc(d.university || 'Выбери вуз')}</span><span>›</span></button></label>
      <label class="field"><span>Подробности</span><textarea data-k="description" maxlength="3000" placeholder="Тема, преподаватель, требования, что уже есть">${esc(d.description)}</textarea></label>
      <div class="row"><label class="field grow"><span>Срок</span><button class="picker" data-date><span class="val ${d.deadline ? '' : 'ph'}">${esc(d.deadline || 'Без срока')}</span><svg class="cal-ic" viewBox="0 0 24 24"><rect x="3.5" y="5" width="17" height="15" rx="4"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg></button></label>
      <label class="field grow"><span>Бюджет, ₽</span><input type="number" inputmode="numeric" data-k="budget" min="0" placeholder="договорная" value="${esc(d.budget)}" /></label></div>
      ${editId ? '<p class="sub">Исполнители, которые уже откликнулись, увидят обновлённый запрос.</p>' : '<p class="sub">Запрос увидят исполнители, они откликнутся, а ты выберешь, кому написать. Платформа не берёт комиссию.</p>'}
      <button class="btn block" data-save>${editId ? 'Сохранить' : 'Опубликовать'}</button>`;
    $app.querySelectorAll('[data-k]').forEach((i) => i.addEventListener('input', () => (d[i.dataset.k] = i.value)));
    $app.querySelectorAll('[data-cat]').forEach((b) => b.addEventListener('click', () => ((d.category = b.dataset.cat), draw())));
    $app.querySelector('[data-date]').addEventListener('click', (e) => {
      e.preventDefault();
      pickDate({ selected: d.deadlineDate, onDone: (dt) => ((d.deadlineDate = dt), (d.deadline = dt ? fmtDay(dt) : ''), draw()) });
    });
    $app.querySelectorAll('[data-pick]').forEach((b) =>
      b.addEventListener('click', (e) => {
        e.preventDefault();
        const k = b.dataset.pick;
        const opts = { subject: me.catalog.subjects, work_type: me.catalog.work_types, university: me.catalog.universities }[k];
        pickFrom({ title: { subject: 'Предмет', work_type: 'Тип работы', university: 'Вуз' }[k], options: opts, selected: d[k], allowNone: k === 'work_type', onDone: (v) => ((d[k] = v), draw()) });
      }),
    );
    $app.querySelector('[data-save]').addEventListener('click', async (e) => {
      if (!d.title.trim()) return toast('Опиши задачу коротко');
      if (!d.subject) return toast('Выбери предмет');
      e.target.disabled = true;
      try {
        const { deadlineDate, ...body } = d;
        if (editId) {
          await api('/api/requests/' + editId, { method: 'PUT', body });
          tg?.HapticFeedback?.notificationOccurred?.('success');
          toast('Запрос сохранён');
          history.replaceState(null, '', '#request/' + editId);
          return router();
        }
        const { id } = await api('/api/requests', { method: 'POST', body });
        tg?.HapticFeedback?.notificationOccurred?.('success');
        state.reqSeg = 'mine';
        set('reqSeg', 'mine');
        if (d.university) state.me.user.university = d.university;
        toast('Запрос опубликован');
        history.replaceState(null, '', '#request/' + id);
        router();
      } catch (err) {
        e.target.disabled = false;
        toast(err.message);
      }
    });
  };
  draw();
}

async function renderRequest([, id], alive) {
  const data = await api('/api/requests/' + id);
  if (!alive()) return;
  const r = data.request;
  const info = `<div class="card">
      <div class="row between"><span class="badge">${esc(catTitle(r.category))}</span><span class="row" style="gap:6px"><span class="${r.status === 'open' ? 'badge ok' : 'badge grey'}">${r.status === 'open' ? 'Открыт' : 'Закрыт'}</span>${data.is_owner ? '' : favBtn('request', r.id, data.is_favorite)}</span></div>
      <div class="title" style="font-size:19px;margin:10px 0 8px">${esc(r.title)}</div>
      <div class="chips" style="margin-bottom:10px">${[r.subject, r.work_type].filter(Boolean).map((x) => `<span class="chip accent">${esc(x)}</span>`).join('')}</div>
      ${r.description ? `<div style="white-space:pre-wrap;margin-bottom:10px">${esc(r.description)}</div>` : ''}
      <div class="sub">${[r.university, r.deadline ? 'Срок: ' + r.deadline : '', r.budget ? 'Бюджет до ' + r.budget + ' ₽' : 'Бюджет по договорённости', 'опубликован ' + ago(r.created_at), r.updated_at ? 'изменён ' + ago(r.updated_at) : ''].filter(Boolean).map(esc).join('<br>')}</div>
    </div>`;

  if (data.is_owner) {
    const resp = data.responses;
    $app.innerHTML = `${info}
      <h2>Отклики · ${resp.length}</h2>
      <div class="list-gap">${
        resp.length
          ? resp
              .map(
                (x) => `<div class="card">
          <div class="row tap" data-href="user/${x.executor.id}">${avatar(x.executor)}<div class="grow"><div class="title ellipsis">${esc(x.executor.name)}</div>${ratingLine(x.executor.rating, 'новый исполнитель')} ${leagueBadge(x.executor.league)}<div class="sub ellipsis">${esc(x.executor.profile?.university || '')}</div></div>${x.price ? `<b>${x.price} ₽</b>` : ''}</div>
          <div style="white-space:pre-wrap;margin:10px 0">${esc(x.message)}</div>${x.updated_at ? `<div class="sub" style="margin:-4px 0 10px">изменён ${ago(x.updated_at)}</div>` : ''}
          <div class="row"><button class="btn small grow" data-contact="${x.executor.id}">Написать в Telegram</button><button class="btn small soft" data-href="user/${x.executor.id}">Профиль</button></div>
          ${data.chosen_executor_id === x.executor.id ? '<div class="badge ok" style="margin-top:8px">Выбран исполнителем</div>' : ''}
        </div>`,
              )
              .join('')
          : '<div class="empty"><div class="em">⏳</div>Откликов пока нет. Пришлём уведомление в чат с ботом, как только кто-то откликнется.</div>'
      }</div>
      ${r.status === 'open' ? `<div class="card" style="margin-top:16px">
        <b>${r.is_bumped ? '🔥 Запрос в топе' : 'Нужно быстрее?'}</b>
        ${r.is_bumped ? promoPlate(r.bump_stars, r.bumped_until, r.bump_rank) : `<p class="sub" style="margin:6px 0 10px">Подними запрос в топ ленты, и его увидит больше исполнителей. Это аукцион: ставка от ${state.me.config.prices.bumpMinStars} ⭐, кто поставил больше, тот выше. Публикация остаётся бесплатной.</p>`}
        <button class="btn block ${r.is_bumped ? 'soft' : ''}" data-bump-req>🔥 ${r.is_bumped ? 'Поднять ставку' : 'Поднять в топ'}</button>
      </div>` : ''}
      <div class="stack" style="margin-top:16px">
        <button class="btn block soft" data-href="request/${r.id}/edit">Редактировать запрос</button>
        ${r.status === 'open' ? `<button class="btn block outline" data-close-req>Закрыть запрос</button>` : `<button class="btn block soft" data-reopen>Открыть снова</button>`}
      </div>`;
    $app.querySelectorAll('[data-contact]').forEach((b) => b.addEventListener('click', () => contact(Number(b.dataset.contact), r.id)));
    $app.querySelector('[data-bump-req]')?.addEventListener('click', () => bidSheet('request_bump', { request_id: r.id }));
    $app.querySelector('[data-reopen]')?.addEventListener('click', async () => {
      await api(`/api/requests/${r.id}/reopen`, { method: 'POST' });
      router();
    });
    $app.querySelector('[data-close-req]')?.addEventListener('click', () => {
      const opts = resp.map((x) => x.executor);
      openSheet(
        'Закрыть запрос',
        `<p class="sub">Кто помог с задачей? Он получит уведомление, и вы сможете оценить друг друга.</p>
         <div class="opt-list">${opts.map((u) => `<button data-u="${u.id}"><span class="row">${avatar(u)}<span>${esc(u.name)}</span></span><span>›</span></button>`).join('')}
         <button data-u=""><span>Никто / решил сам</span><span>›</span></button></div>`,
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
    bindHrefs();
    return;
  }

  // Смотрит исполнитель
  const c = r.customer;
  let action;
  const editing = data.my_response && state.editResponse === r.id && r.status === 'open';
  const responseForm = (mr) => `<h2>${mr ? 'Изменить отклик' : 'Твой отклик'}</h2>
      <label class="field"><span>Сообщение заказчику</span><textarea data-msg maxlength="1000" placeholder="Как поможешь, когда сможешь, был ли у тебя этот преподаватель">${esc(mr?.message || '')}</textarea></label>
      <label class="field"><span>Твоя цена, ₽ (необязательно)</span><input type="number" inputmode="numeric" data-price min="0" value="${esc(mr?.price ?? '')}" placeholder="${r.budget ? 'бюджет до ' + r.budget : 'по договорённости'}" /></label>
      ${mr ? '<div class="row"><button class="btn soft grow" data-cancel-edit>Отмена</button><button class="btn grow" data-respond>Сохранить</button></div>' : '<button class="btn block" data-respond>Откликнуться</button>'}`;
  if (editing) {
    action = responseForm(data.my_response);
  } else if (data.my_response) {
    const mr = data.my_response;
    action = `<div class="card"><div class="row between"><span class="badge ok">Ты откликнулся ${ago(mr.created_at)}</span>${r.status === 'open' ? '<button class="btn ghost small" data-edit-resp>Изменить</button>' : ''}</div><div style="white-space:pre-wrap;margin-top:8px">${esc(mr.message)}</div>${mr.price ? `<div class="sub">Цена: ${mr.price} ₽</div>` : ''}${mr.updated_at ? `<div class="sub">изменён ${ago(mr.updated_at)}</div>` : ''}</div>
      <p class="sub">Заказчик получил уведомление. Если он напишет, ответь ему в личке. Можно написать первым:</p>
      <button class="btn block soft" data-contact>Написать заказчику</button>`;
  } else if (r.status !== 'open') {
    action = '<div class="empty">Запрос закрыт</div>';
  } else if (!data.has_executor_profile) {
    action = `<div class="card"><b>Чтобы откликнуться, заполни анкету исполнителя</b><p class="sub">Вуз, предметы и пару слов о себе. Это минута.</p><button class="btn block" data-href="executor/edit">Заполнить анкету</button></div>`;
  } else {
    action = responseForm(null);
  }
  $app.innerHTML = `${info}
    <div class="card tap" data-href="user/${c.id}" style="margin-top:10px"><div class="row">${avatar(c)}<div class="grow"><div class="title ellipsis">${esc(c.name)}</div><div class="sub">заказчик · ${ratingLine(c.rating, 'новый заказчик')}</div></div><span class="muted">›</span></div></div>
    <div style="margin-top:12px">${action}</div>`;
  $app.querySelector('[data-contact]')?.addEventListener('click', () => contact(c.id, r.id));
  $app.querySelector('[data-edit-resp]')?.addEventListener('click', () => ((state.editResponse = r.id), router()));
  $app.querySelector('[data-cancel-edit]')?.addEventListener('click', () => ((state.editResponse = null), router()));
  $app.querySelector('[data-respond]')?.addEventListener('click', async (e) => {
    const message = $app.querySelector('[data-msg]').value.trim();
    if (!message) return toast('Напиши пару слов заказчику');
    e.target.disabled = true;
    try {
      await api(`/api/requests/${r.id}/responses`, { method: editing ? 'PUT' : 'POST', body: { message, price: $app.querySelector('[data-price]').value } });
      tg?.HapticFeedback?.notificationOccurred?.('success');
      toast(editing ? 'Отклик изменён' : 'Отклик отправлен');
      state.editResponse = null;
      router();
    } catch (err) {
      e.target.disabled = false;
      toast(err.message);
    }
  });
  bindHrefs();
}

const executorCard = (x) => `
  <div class="card tap" data-href="user/${x.user.id}">
    <div class="row">${avatar(x.user)}<div class="grow"><div class="title ellipsis">${esc(x.user.name)}</div>${ratingLine(x.rating, 'новый исполнитель')}</div>${leagueBadge(x.league)}${x.executor.is_bumped ? '<span class="badge top">🔥 Топ</span>' : ''}${x.is_favorite !== undefined && x.user.id !== state.me.user.id ? favBtn('executor', x.user.id, x.is_favorite) : ''}</div>
    <div class="sub" style="margin:8px 0">${esc(x.executor.university)}</div>
    <div class="chips">${x.executor.subjects.slice(0, 6).map((s) => `<span class="chip">${esc(s)}</span>`).join('')}${x.executor.subjects.length > 6 ? `<span class="chip">+${x.executor.subjects.length - 6}</span>` : ''}</div>
    ${x.executor.about ? `<div class="sub" style="margin-top:8px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden">${esc(x.executor.about)}</div>` : ''}
    <div class="row" style="margin-top:12px"><button class="btn small outline grow" data-contact="${x.user.id}">Написать в Telegram</button>${x.executor.price_from ? `<span class="sub">от <b style="color:var(--text)">${x.executor.price_from} ₽</b></span>` : ''}</div>
  </div>`;

async function renderExecutors(_, alive) {
  const me = state.me;
  const f = state.execFilters;
  const active = ['university', 'subject', 'work_type', 'min_rating'].filter((k) => f[k]).length;
  $app.innerHTML = `
    <div class="search"><input type="search" placeholder="Поиск по имени, предмету" value="${esc(state.execQuery)}" data-q />
    <button class="icon-btn" data-filters><svg viewBox="0 0 24 24"><path d="M4 6h16M7 12h10M10 18h4"/></svg>${active ? '<span class="dot"></span>' : ''}</button></div>
    ${active ? `<div class="chips scroll" style="margin-bottom:12px">${['university', 'subject', 'work_type'].filter((k) => f[k]).map((k) => `<button class="chip on" data-clear="${k}">${esc(f[k])} ✕</button>`).join('')}${f.min_rating ? '<button class="chip on" data-clear="min_rating">★ 4+ ✕</button>' : ''}</div>` : ''}
    <div data-list class="list-gap">${skeleton()}</div>`;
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
        <label class="field"><span>Вуз</span><button class="picker" data-p="university"><span class="val ${d.university ? '' : 'ph'}">${esc(d.university || 'Все вузы')}</span><span>›</span></button></label>
        <label class="field"><span>Предмет</span><button class="picker" data-p="subject"><span class="val ${d.subject ? '' : 'ph'}">${esc(d.subject || 'Все предметы')}</span><span>›</span></button></label>
        <label class="field"><span>Тип работы</span><button class="picker" data-p="work_type"><span class="val ${d.work_type ? '' : 'ph'}">${esc(d.work_type || 'Все типы')}</span><span>›</span></button></label>
        <div class="card switch"><span>★ Рейтинг 4 и выше</span><input type="checkbox" data-r ${d.min_rating ? 'checked' : ''} /></div>
        <div class="row" style="margin-top:14px"><button class="btn soft grow" data-reset>Сбросить</button><button class="btn grow" data-apply>Применить</button></div>`;
      s.querySelectorAll('[data-p]').forEach((b) =>
        b.addEventListener('click', (e) => {
          e.preventDefault();
          const k = b.dataset.p;
          pickFrom({
            title: { university: 'Вуз', subject: 'Предмет', work_type: 'Тип работы' }[k],
            options: { university: me.catalog.universities, subject: me.catalog.subjects, work_type: me.catalog.work_types }[k],
            selected: d[k], allowCustom: false, allowNone: true,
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
    if (!items.length) {
      const uni = f.university || me.user.university;
      list.innerHTML = `<div class="empty center"><div class="em">🔍</div>Никого не нашли${active || state.execQuery ? ' по этим фильтрам' : ''}.
        ${uni ? `<br><br>Стань первым исполнителем из «${esc(uni)}»!` : ''}
        ${me.executor ? '' : '<br><br><button class="btn small" data-href="executor/edit">Стать исполнителем</button>'}
        <br><br><button class="btn small soft" data-href="request/new">Оставить запрос</button>
        ${me.affiliate ? `<br><br><button class="btn small soft" data-href="earn">💫 Позвать однокурсников</button><br><span class="sub">и получать ${fmtNum(me.affiliate.percent)}% их звёзд</span>` : ''}</div>`;
    } else list.innerHTML = items.map(executorCard).join('');
    list.querySelectorAll('[data-contact]').forEach((b) => b.addEventListener('click', () => contact(Number(b.dataset.contact))));
    bindHrefs(list);
  }
  await load();
}

async function renderUser([, id, review], alive) {
  const d = await api('/api/users/' + id);
  if (!alive()) return;
  const u = d.user;
  const ex = d.executor;
  const reviewsBlock = (list, role) =>
    list.length
      ? list
          .map(
            (r) => `<div class="card"><div class="row">${avatar(r.author)}<div class="grow"><div class="ellipsis"><b>${esc(r.author.name)}</b></div><div class="sub">${stars(r.rating)} · ${fmtDate(r.created_at)}</div></div></div>${r.text ? `<div style="margin-top:8px;white-space:pre-wrap">${esc(r.text)}</div>` : ''}</div>`,
          )
          .join('')
      : `<div class="card sub">Отзывов ${role === 'executor' ? 'об исполнителе' : 'о заказчике'} пока нет</div>`;
  $app.innerHTML = `
    <div class="profile-head">${avatar(u, 'lg')}<div class="name">${esc(u.name)}</div>
      ${u.username ? `<div class="sub">@${esc(u.username)}</div>` : ''}
      <div class="chips" style="margin-top:6px;justify-content:center">${ex?.is_bumped ? '<span class="badge top">🔥 Топ</span>' : ''}${ex ? '<span class="badge">Исполнитель</span>' : ''}${leagueBadge(d.league)}</div>
      ${ex && !d.is_me ? `<div class="fav-corner">${favBtn('executor', u.id, d.is_favorite)}</div>` : ''}</div>
    <div class="stat-row" style="margin-top:12px">
      <div class="stat"><div class="num">${d.ratings.executor.avg ?? '—'}</div><div class="lbl">как исполнитель · ${d.ratings.executor.count} ${plural(d.ratings.executor.count, 'отзыв', 'отзыва', 'отзывов')}</div></div>
      <div class="stat"><div class="num">${d.ratings.customer.avg ?? '—'}</div><div class="lbl">как заказчик · ${d.ratings.customer.count} ${plural(d.ratings.customer.count, 'отзыв', 'отзыва', 'отзывов')}</div></div>
    </div>
    ${ex ? `<div class="card" style="margin-top:10px">
        <div class="sub">Вуз</div><div style="margin-bottom:10px">${esc(ex.university)}</div>
        <div class="sub" style="margin-bottom:4px">Предметы</div><div class="chips" style="margin-bottom:10px">${ex.subjects.map((s) => `<span class="chip accent">${esc(s)}</span>`).join('')}</div>
        ${ex.work_types.length ? `<div class="sub" style="margin-bottom:4px">Типы работ</div><div class="chips" style="margin-bottom:10px">${ex.work_types.map((s) => `<span class="chip">${esc(s)}</span>`).join('')}</div>` : ''}
        ${ex.about ? `<div class="sub">О себе</div><div style="white-space:pre-wrap;margin-bottom:10px">${esc(ex.about)}</div>` : ''}
        ${ex.price_from ? `<div class="sub">Цена</div><div style="margin-bottom:10px">от ${ex.price_from} ₽</div>` : ''}
        <div class="sub">${d.stats.contacts ? `Написали ${d.stats.contacts} ${plural(d.stats.contacts, 'человек', 'человека', 'человек')} · ` : ''}в Comn Course с ${fmtDate(u.created_at)}</div>
      </div>` : u.university ? `<div class="card" style="margin-top:10px"><div class="sub">Вуз</div>${esc(u.university)}</div>` : ''}
    ${d.is_me ? `<p class="sub" style="text-align:center;margin-top:12px">Так твою анкету видят другие. У них здесь кнопка «${u.can_open_chat ? 'Написать в Telegram' : 'Попросить написать мне'}».</p>` : ''}
    ${!d.is_me ? `<div class="stack" style="margin-top:12px"><button class="btn block" data-contact>${u.can_open_chat ? 'Написать в Telegram' : 'Попросить написать мне'}</button>
      ${u.can_open_chat ? '' : '<p class="sub" style="text-align:center">У этого человека скрыт профиль в Telegram, поэтому чат отсюда не открыть. Мы сообщим ему, и он напишет тебе первым.</p>'}
      ${d.can_review ? `<div class="row">${ex ? `<button class="btn soft grow small" data-review="executor">${d.my_reviews.executor ? 'Изменить отзыв' : 'Оценить'} как исполнителя</button>` : ''}<button class="btn soft grow small" data-review="customer">${d.my_reviews.customer ? 'Изменить отзыв' : 'Оценить'} как заказчика</button></div>` : '<p class="sub" style="text-align:center">Оставить отзыв можно после того, как свяжетесь через приложение</p>'}</div>` : ''}
    ${ex ? `<h2>Отзывы об исполнителе</h2><div class="list-gap">${reviewsBlock(d.reviews.executor, 'executor')}</div>` : ''}
    ${d.reviews.customer ? `<h2>Отзывы о заказчике</h2><div class="list-gap">${reviewsBlock(d.reviews.customer, 'customer')}</div>` : ''}
    ${!d.is_me ? '<button class="btn danger block" style="margin-top:16px" data-complain>Пожаловаться</button>' : ''}`;
  $app.querySelector('[data-contact]')?.addEventListener('click', () => contact(u.id));
  $app.querySelector('[data-complain]')?.addEventListener('click', () => complaintSheet(u));
  $app.querySelectorAll('[data-review]').forEach((b) =>
    b.addEventListener('click', () => reviewSheet({ target: u, role: b.dataset.review, existing: d.my_reviews[b.dataset.review], onDone: router })),
  );
  if (review && d.can_review) reviewSheet({ target: u, role: ex ? 'executor' : 'customer', existing: d.my_reviews[ex ? 'executor' : 'customer'], onDone: () => go('user/' + u.id) });
}

async function renderProfile(_, alive) {
  const me = await loadMe();
  if (!alive()) return;
  const u = me.user;
  const ex = me.executor;
  const p = me.config.prices;
  const until = (ts) => fmtDateTime(ts);
  let execBlock;
  if (!ex) {
    execBlock = `<div class="card"><b>Стань исполнителем</b><p class="sub">Помогай студентам своего вуза с предметами, которые уже сдал. Заказчики пишут тебе напрямую в Telegram. Анкета бесплатная, комиссии нет.</p><button class="btn block" data-href="executor/edit">Заполнить анкету</button></div>`;
  } else {
    execBlock = `<div class="card">
      <div class="row between"><b>Анкета исполнителя</b>${ex.is_hidden ? '<span class="badge grey">Скрыта</span>' : '<span class="badge ok">В каталоге</span>'}</div>
      ${!ex.is_hidden && ex.is_bumped ? promoPlate(ex.bump_stars, ex.bumped_until, ex.bump_rank) : `<div class="sub" style="margin:6px 0 10px">${ex.is_hidden ? 'Анкета скрыта: её нет в каталоге, и новые запросы не приходят. Откликаться на запросы можно.' : `Анкета видна заказчикам бесплатно. Подними её в топ, чтобы показываться выше. Это аукцион: ставка от ${p.bumpMinStars} ⭐, кто поставил больше, тот выше.`}</div>`}
      <div class="chips" style="margin-bottom:12px">${ex.subjects.map((s) => `<span class="chip">${esc(s)}</span>`).join('')}</div>
      <div class="stack">
        ${ex.is_hidden ? '' : `<button class="btn block ${ex.is_bumped ? 'soft' : ''}" data-buy="bump">🔥 ${ex.is_bumped ? 'Поднять ставку' : 'Поднять в топ'}</button>`}
        <button class="btn block outline" data-href="executor/edit">Редактировать анкету</button>
        <button class="btn block ${ex.is_hidden ? '' : 'soft'}" data-hide="${ex.is_hidden ? '0' : '1'}">${ex.is_hidden ? 'Вернуть в каталог' : 'Скрыть из каталога'}</button>
      </div></div>`;
  }
  const aff = me.affiliate;
  const affBlock = aff
    ? `<div class="card tap earn-card" data-href="earn">
        <div class="row between"><b>💫 Звёзды за друзей</b><span class="badge top">${fmtNum(aff.percent)}%</span></div>
        <div class="sub" style="margin-top:6px">Зови однокурсников по своей ссылке: Telegram переведёт тебе ${fmtNum(aff.percent)}% звёзд, которые они потратят на продвижение.</div>
        ${aff.earned || aff.invited ? `<div class="row" style="gap:18px;margin-top:10px"><span><b>${fmtNum(aff.earned)} ⭐</b> <span class="sub">начислено</span></span><span><b>${aff.invited}</b> <span class="sub">${plural(aff.invited, 'приглашённый', 'приглашённых', 'приглашённых')}</span></span></div>` : ''}
      </div>`
    : '';
  $app.innerHTML = `
    <div class="profile-head">${avatar(u, 'lg')}<div class="name">${esc(u.name)}</div>${u.username ? `<div class="sub">@${esc(u.username)}</div>` : ''}${u.university ? `<div class="sub">${esc(u.university)}</div>` : ''}</div>
    ${!u.can_open_chat ? '<div class="warn" style="margin:10px 0">У тебя скрыт профиль в настройках приватности Telegram и нет юзернейма, поэтому написать тебе первым не смогут. Когда кто-то захочет связаться, бот пришлёт тебе кнопку, чтобы ты написал сам.</div>' : ''}
    <div class="stat-row" style="margin:12px 0">
      <div class="stat tap" data-href="user/${u.id}"><div class="num">${me.ratings.executor.avg ?? '—'}</div><div class="lbl">рейтинг исполнителя · ${me.ratings.executor.count}</div></div>
      <div class="stat tap" data-href="user/${u.id}"><div class="num">${me.ratings.customer.avg ?? '—'}</div><div class="lbl">рейтинг заказчика · ${me.ratings.customer.count}</div></div>
    </div>
    ${me.league ? `<div style="margin-bottom:10px">${leagueCard(me.league)}</div>` : ''}
    ${ex ? `<div class="stat" style="margin-bottom:10px"><div class="num">${me.stats.contacts}</div><div class="lbl">${plural(me.stats.contacts, 'человек нажал', 'человека нажали', 'человек нажали')} «Написать» в твоей анкете</div></div>` : ''}
    ${execBlock}
    ${affBlock}
    <h2>Ещё</h2>
    <div class="menu">
      <button class="chev" data-href="favorites">Избранное</button>
      <button class="chev" data-href="user/${u.id}">Как меня видят другие</button>
      <button class="chev" data-href="payments">История оплат</button>
      <button class="chev" data-cmd="support">Написать команде</button>
      <button class="chev" data-cmd="terms">Правила</button>
    </div>
    <p class="sub" style="text-align:center;margin-top:16px">Comn Course · студенты для студентов</p>`;
  $app.querySelectorAll('[data-buy]').forEach((b) => b.addEventListener('click', () => bidSheet(b.dataset.buy)));
  $app.querySelectorAll('[data-cmd]').forEach((b) =>
    b.addEventListener('click', () => {
      toast(b.dataset.cmd === 'terms' ? 'Отправь боту /terms' : 'Напиши боту /support и свой вопрос');
      setTimeout(() => tg?.close?.(), 1200);
    }),
  );
  $app.querySelector('[data-hide]')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const hidden = btn.dataset.hide === '1';
    btn.disabled = true;
    try {
      await api('/api/executor/visibility', { method: 'PUT', body: { hidden } });
      toast(hidden ? 'Анкета скрыта из каталога' : 'Анкета снова в каталоге');
      router();
    } catch (err) {
      btn.disabled = false;
      toast(err.message);
    }
  });
  bindHrefs();
}

function renderExecutorForm() {
  const me = state.me;
  const ex = me.executor;
  const d = ex
    ? { university: ex.university, subjects: [...ex.subjects], work_types: [...ex.work_types], about: ex.about, price_from: ex.price_from ?? '', notify_new: ex.notify_new }
    : { university: me.user.university || '', subjects: [], work_types: [], about: '', price_from: '', notify_new: true };
  const draw = () => {
    $app.innerHTML = `<h1>${ex ? 'Анкета исполнителя' : 'Стать исполнителем'}</h1>
      <label class="field"><span>Вуз</span><button class="picker" data-p="university"><span class="val ${d.university ? '' : 'ph'}">${esc(d.university || 'Выбери вуз')}</span><span>›</span></button></label>
      <label class="field"><span>Предметы, в которых можешь помочь</span><button class="picker" data-p="subjects"><span class="val ${d.subjects.length ? '' : 'ph'}">${esc(d.subjects.join(', ') || 'Выбери предметы')}</span><span>›</span></button></label>
      <label class="field"><span>Чем можешь помочь</span><button class="picker" data-p="work_types"><span class="val ${d.work_types.length ? '' : 'ph'}">${esc(d.work_types.join(', ') || 'Выбери типы работ')}</span><span>›</span></button></label>
      <label class="field"><span>О себе</span><textarea data-k="about" maxlength="1500" placeholder="Курс, факультет, у каких преподавателей сдавал, как обычно помогаешь">${esc(d.about)}</textarea></label>
      <label class="field"><span>Цена от, ₽ (необязательно)</span><input type="number" inputmode="numeric" min="0" data-k="price_from" value="${esc(d.price_from)}" placeholder="по договорённости" /></label>
      <div class="card switch" style="margin-bottom:14px"><span>Присылать новые запросы по моим предметам</span><input type="checkbox" data-n ${d.notify_new ? 'checked' : ''} /></div>
      <button class="btn block" data-save>${ex ? 'Сохранить' : 'Опубликовать анкету'}</button>`;
    $app.querySelectorAll('[data-k]').forEach((i) => i.addEventListener('input', () => (d[i.dataset.k] = i.value)));
    $app.querySelector('[data-n]').addEventListener('change', (e) => (d.notify_new = e.target.checked));
    $app.querySelectorAll('[data-p]').forEach((b) =>
      b.addEventListener('click', (e) => {
        e.preventDefault();
        const k = b.dataset.p;
        if (k === 'university') return pickFrom({ title: 'Вуз', options: me.catalog.universities, selected: d.university, onDone: (v) => ((d.university = v), draw()) });
        pickFrom({ title: k === 'subjects' ? 'Предметы' : 'Типы работ', multi: true, options: k === 'subjects' ? me.catalog.subjects : me.catalog.work_types, selected: d[k], onDone: (v) => ((d[k] = v), draw()) });
      }),
    );
    $app.querySelector('[data-save]').addEventListener('click', async (e) => {
      if (!d.university) return toast('Выбери вуз');
      if (!d.subjects.length) return toast('Выбери хотя бы один предмет');
      e.target.disabled = true;
      try {
        await api('/api/executor', { method: 'PUT', body: d });
        await loadMe();
        tg?.HapticFeedback?.notificationOccurred?.('success');
        toast(ex ? 'Сохранено' : 'Анкета опубликована');
        history.replaceState(null, '', '#profile');
        router();
      } catch (err) {
        e.target.disabled = false;
        toast(err.message);
      }
    });
  };
  draw();
}

async function renderFavorites(_, alive) {
  const seg = state.favSeg || 'executors';
  $app.innerHTML = `<h1>Избранное</h1>
    <div class="seg"><button data-seg="executors">Исполнители</button><button data-seg="requests">Запросы</button></div>
    <div data-list class="list-gap">${skeleton()}</div>`;
  $app.querySelectorAll('[data-seg]').forEach((b) => {
    b.classList.toggle('on', b.dataset.seg === seg);
    b.addEventListener('click', () => ((state.favSeg = b.dataset.seg), router()));
  });
  const data = await api('/api/favorites');
  if (!alive()) return;
  const list = $app.querySelector('[data-list]');
  const items = data[seg];
  if (!items.length) {
    list.innerHTML = seg === 'executors'
      ? '<div class="empty"><div class="em">🤍</div>Здесь будут исполнители, которых ты сохранишь.<br>Нажми на сердечко в карточке исполнителя.<br><br><button class="btn small soft" data-href="executors">К исполнителям</button></div>'
      : '<div class="empty"><div class="em">🤍</div>Здесь будут запросы, которые ты сохранишь из ленты.<br><br><button class="btn small soft" data-href="requests">К запросам</button></div>';
  } else if (seg === 'executors') {
    list.innerHTML = items.map(executorCard).join('');
    list.querySelectorAll('[data-contact]').forEach((b) => b.addEventListener('click', () => contact(Number(b.dataset.contact))));
  } else {
    list.innerHTML = items.map((r) => requestCard(r)).join('');
  }
  bindHrefs(list);
}

async function renderPayments(_, alive) {
  const { items } = await api('/api/payments');
  if (!alive()) return;
  const names = { placement: 'Размещение анкеты', bump: 'Анкета в топе', request_bump: 'Запрос в топе' };
  $app.innerHTML = `<h1>История оплат</h1>${
    items.length
      ? `<div class="menu">${items.map((p) => `<div class="row between" style="padding:12px 14px"><div><div>${names[p.product] || p.product}</div><div class="sub">${fmtDateTime(p.created_at)}${p.status === 'refunded' ? ' · возвращено' : ''}</div></div><b>−${p.stars} ⭐</b></div>`).join('')}</div>`
      : '<div class="empty"><div class="em">⭐</div>Оплат пока не было. Пользоваться платформой можно бесплатно, звёзды нужны только для продвижения.</div>'
  }<p class="sub" style="margin-top:14px">Если оплата прошла, а продвижение не включилось, напиши боту /paysupport, и мы вернём звёзды.</p>`;
}

// Партнёрская программа Telegram: звёзды за приглашённых друзей
async function renderEarn(_, alive) {
  const d = await api('/api/affiliate');
  if (!alive()) return;
  if (!d.enabled) {
    $app.innerHTML = `<h1>Звёзды за друзей</h1>${emptyBlock('💫', 'Партнёрская программа пока не запущена.<br>Мы напишем в боте, когда она заработает.')}`;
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
    <div class="stat-row" style="margin:12px 0">
      <div class="stat"><div class="num">${fmtNum(s.earned)} ⭐</div><div class="lbl">начислил Telegram</div></div>
      <div class="stat"><div class="num">${s.invited}</div><div class="lbl">${plural(s.invited, 'приглашённый', 'приглашённых', 'приглашённых')}${s.executors ? `, из них ${s.executors} ${plural(s.executors, 'исполнитель', 'исполнителя', 'исполнителей')}` : ''}</div></div>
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
    state.earnJoinOpened = true; // когда вернётся в приложение, подсветим «Вставить»
    openTg(d.join_url);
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
      const c = tg.colorScheme === 'dark' ? '#0b0b10' : '#eef0f6';
      tg.setHeaderColor?.(c);
      tg.setBackgroundColor?.(c);
      tg.setBottomBarColor?.(c);
    };
    paint();
    tg.onEvent?.('themeChanged', paint);
    tg.BackButton.onClick(() => (history.length > 1 ? history.back() : go('requests')));
  }
  try {
    await loadMe();
  } catch (e) {
    $app.innerHTML = `<div class="empty"><div class="em">🔒</div>${esc(e.message)}</div>`;
    return;
  }
  // Диплинк: t.me/бот/app?startapp=user_123 или request_45
  const sp = tg?.initDataUnsafe?.start_param || '';
  const m = sp.match(/^(user|request)_(\d+)$/);
  if (m && !location.hash) history.replaceState(null, '', `#${m[1]}/${m[2]}`);
  else if (sp === 'earn' && !location.hash) history.replaceState(null, '', '#earn');
  else if (!location.hash && !localStorage.getItem('onboarded') && !state.me.executor) history.replaceState(null, '', '#welcome');
  window.addEventListener('hashchange', router);
  router();
}
boot();
