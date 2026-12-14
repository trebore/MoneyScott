import { evalExpr, rankCats, addPeriod, putOp } from './lib.js';
import { greet, fixedCity } from './greet.js';
import { CITIES } from './cities.js';

await window.tgReady; // есть только внутри Telegram, см. index.html
const tg = window.Telegram?.WebApp;
tg?.ready(); tg?.expand();
const tgv = (v) => tg?.isVersionAtLeast?.(v);
if (tgv('7.7')) tg.disableVerticalSwipes(); // не сворачиваться, когда листаешь вверх
if (tgv('6.9')) { tg.setHeaderColor('bg_color'); tg.setBackgroundColor('bg_color'); }
if (tgv('7.10')) tg.setBottomBarColor('secondary_bg_color');
const FS_KEY = 'fullscreen';
const fsWanted = () => { try { return localStorage.getItem(FS_KEY) !== '0'; } catch { return true; } };
// Во весь экран: шапки Telegram нет, остаются только маленькие «×» и «⋯» поверх (убрать их нельзя)
// Во весь экран — только на телефонах; на компьютере это растягивает окно на весь монитор 16:9
const phone = ['ios', 'android'].includes(tg?.platform);
if (phone && tgv('8.0') && fsWanted() && !tg.isFullscreen) tg.requestFullscreen();

const SYM = { RUB: '₽', KZT: '₸', USD: '$', EUR: '€', GBP: '£' };
const price = (p, cur) => p.toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 3 }) + ' ' + (SYM[cur] || cur);
const COLORS = ['#4f46e5', '#0ea5e9', '#f59e0b', '#10b981', '#ef4444', '#8b5cf6', '#ec4899', '#14b8a6', '#f97316', '#64748b'];
const EMOJI = '🍎🍽☕🍔🛒🏠🏘🔌💧🚌🚕🚗⛽✈️🌴🎳🎮🎬🎵📚🎁👖👕👟✂️💊🦷🏋📱🌐💼🧾🐱🐶🛠💳💰⏱🐷⭐📈🏦👶❤️•'.match(/\p{Extended_Pictographic}️?|•/gu);
const KIND = { exp: 'Расход', inc: 'Доход', tr: 'Перевод' };
// значок «стереть» как в калькуляторе iOS: ярлычок с крестиком
const DEL = '<svg width="30" height="22" viewBox="0 0 30 22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"><path d="M10 2h16a2.5 2.5 0 0 1 2.5 2.5v13A2.5 2.5 0 0 1 26 20H10L1.5 11z"/><path d="M14 7l8 8M22 7l-8 8"/></svg>';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmt = (c, cur) => {
  c = Math.round(c);
  return (c / 100).toLocaleString('ru-RU', { minimumFractionDigits: c % 100 ? 2 : 0, maximumFractionDigits: 2 }) + ' ' + (SYM[cur] || cur);
};
const iso = (d) => d.toLocaleDateString('en-CA');
const today = () => iso(new Date());
const dt = (s) => new Date(s + 'T00:00:00');
const dayName = (d) => d === today() ? 'Сегодня' : d === iso(new Date(Date.now() - 864e5)) ? 'Вчера'
  : dt(d).toLocaleDateString('ru-RU', { weekday: 'short', day: 'numeric', month: 'long', year: d.slice(0, 4) === today().slice(0, 4) ? undefined : 'numeric' });
const seg = (a, items, cur) => `<div class="seg">${items.map(([k, l]) => `<button data-a="${a}" data-v="${k}" class="${String(k) === String(cur) ? 'on' : ''}">${l}</button>`).join('')}</div>`;

let D, chart;
const st = {
  tab: 'entry', kind: 'exp', expr: '', acc: null, to: null, toAmt: '', date: '', note: '', showArch: false,
  feed: { q: '', f: 'all', limit: 150 },
  rep: { view: 'report', mode: 'month', off: 0, boff: 0, kind: 'exp', acc: 0, chart: 'exp', months: 12, cat: null, hide: new Set() }, // hide — статьи, снятые галочкой; до перезапуска
};

// ---------- сервер ----------
async function call(path, body = {}, opts) {
  const r = await fetch('/api/' + path, {
    method: 'POST', headers: { 'content-type': 'application/json', 'X-Init-Data': tg?.initData || '' }, body: JSON.stringify(body), ...opts,
  }).catch(() => { throw Object.assign(new Error('Нет связи с сервером'), { net: true }); });
  const d = await r.json().catch(() => ({}));
  if (d.error === 'auth' && !tg) loginPage();
  if (!r.ok) throw new Error(d.error === 'auth' ? (tg ? 'Закройте приложение и откройте его снова' : 'Войдите заново') : d.error || 'Ошибка ' + r.status);
  return d;
}
const say = (m) => (tg ? tg.showAlert(m) : alert(m));
const ask = (m, cb) => (tg ? tg.showConfirm(m, cb) : cb(confirm(m)));
// виброотклик Telegram: 'select' | 'tap' (лёгкий) | 'press' (средний, важное) | 'success' | 'error'; вне Telegram — вибрация самого телефона (на iPhone её нет)
const haptic = (t) => {
  if (t && !tg) navigator.vibrate?.(t === 'error' ? [30, 60, 30] : 10);
  const h = tg?.HapticFeedback;
  if (!t || !h || !tgv('6.1')) return;
  if (t === 'select') h.selectionChanged();
  else if (t === 'tap' || t === 'press') h.impactOccurred(t === 'tap' ? 'light' : 'medium');
  else h.notificationOccurred(t);
};
const act = async (fn) => { try { await fn(); } catch (e) { haptic('error'); say(e.message); } };
// Пока запись не дошла до сервера, повторное нажатие не создаёт вторую; кнопки записи на это время отключены (body.busy)
let busy = false;
async function once(fn) {
  if (busy) return;
  document.body.classList.toggle('busy', busy = true);
  try { return await fn(); } finally { document.body.classList.toggle('busy', busy = false); }
}
let toastT;
function toast(m, undo) {
  const t = $('#toast');
  t.textContent = m;
  if (undo) {
    const b = document.createElement('button');
    b.textContent = 'Отменить';
    b.onclick = () => { t.classList.remove('show'); haptic('tap'); undo(); };
    t.append(b);
  }
  t.classList.add('show');
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.remove('show'), undo ? 4000 : 1500);
}

let seq = 0, loading = 0, loadedAt = 0, raw = ''; // raw — последний ответ сервера, чтобы не перерисовывать экран без изменений
// quiet — фоновое обновление: не мешает вводу текста и не трогает экран, если ничего не изменилось
async function load(quiet) {
  const n = ++seq;
  loadedAt = Date.now();
  loading++;
  const d = await call('data', { tz: Intl.DateTimeFormat().resolvedOptions().timeZone }).finally(() => loading--);
  if (n !== seq) return; // уже запрошены данные новее — опоздавший ответ затёр бы их
  const s = today() + JSON.stringify(d);
  if (quiet && s === raw) return;
  raw = s;
  D = d;
  for (const o of pending.values()) D.ops = putOp(D.ops, o);
  derive();
  if (quiet && document.activeElement?.matches('#main input')) raw = ''; // экран перерисует следующее обновление
  else if (quiet) paint();
  else render();
}
// Фоновая перерисовка ждёт, пока палец поднимут: иначе кнопка подменяется под пальцем и нажатие теряется
let down = false, lift;
for (const t of ['pointerdown', 'pointerup', 'pointercancel']) document.addEventListener(t, () => {
  clearTimeout(lift);
  if (t === 'pointerdown') down = true; else lift = setTimeout(() => { down = false; }, 60); // click приходит сразу после pointerup
}, { passive: true });
const paint = () => (down ? setTimeout(paint, 60) : render());

// Операции могли добавить в чате с ботом или автоплатежом, пока приложение было свёрнуто
const refresh = () => { if (D && Date.now() - loadedAt > 2000) load(true).catch((e) => console.log('refresh', e)); };
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
tg?.onEvent?.('activated', refresh);

// Показать изменённые операции сразу, не дожидаясь полной перезагрузки данных
function setOps(ops) { D.ops = ops; raw = ''; derive(); render(); }
// правка существующей операции
async function saveOpRow(row) {
  const { id } = await call('save', { table: 'ops', row });
  const old = D.ops.find((o) => o.id === id);
  const rub = old && old.amt === row.amt && old.acc === row.acc ? old.rub : null; // как на сервере: новая сумма — новый курс
  setOps(putOp(D.ops, { ...old, ...row, id, rub }));
}

// Новая операция видна сразу, запись на сервер идёт в фоне. Ключ created — время нажатия: по нему сервер
// узнаёт повтор, поэтому при обрыве связи запись можно безопасно отправить ещё раз.
const pending = new Map(); // ключ → операция, ещё не подтверждённая сервером
let lastKey = 0;
function record(row, msg) {
  const sig = JSON.stringify(row), draft = pick(st, ['expr', 'note', 'date', 'toAmt']);
  const key = st.failed?.sig === sig ? st.failed.key : Math.max(Date.now(), lastKey + 1);
  lastKey = key; st.failed = null;
  const op = { ...row, id: key, created: key, rub: null };
  pending.set(key, op);
  Object.assign(st, { allCats: false, newCat: null, expr: '', note: '', date: '', toAmt: '' });
  setOps(putOp(D.ops, op));
  const restore = () => { if (!st.expr && !st.note && st.kind === row.kind) Object.assign(st, draft); };
  const send = () => call('save', { table: 'ops', row: { ...row, created: key } }, { keepalive: true, signal: AbortSignal.timeout?.(15000) }); // keepalive — дойдёт, даже если приложение закрыли
  const drop = (id) => D.ops.filter((o) => o.id !== id);
  const done = send()
    .catch((e) => { if (!e.net) throw e; return new Promise((r) => setTimeout(r, 1500)).then(send); })
    .then(({ id }) => {
      pending.delete(key);
      D.ops = putOp(drop(key), { ...op, id }); raw = ''; derive(); paint();
      if (loading) load(true).catch((e) => console.log('refresh', e)); // ответ, запрошенный до записи, её не содержит
      return id;
    })
    .catch((e) => {
      pending.delete(key);
      restore(); st.failed = { sig, key };
      setOps(drop(key)); haptic('error');
      load(true).catch((e) => console.log('refresh', e));
      say(`Не записано: ${e.message}. Попробуйте ещё раз — дубля не будет.`);
    });
  haptic('success');
  toast(msg, () => act(async () => {
    const id = await done;
    if (!id) return;
    await call('del', { table: 'ops', id });
    restore(); setOps(drop(id)); toast('Отменено');
  }));
}

// Остатки, частоты и история — из D.ops; можно вызывать повторно
function derive() {
  D.A = Object.fromEntries(D.accounts.map((a) => [a.id, { ...a, bal: a.init }]));
  D.accounts = D.accounts.map((a) => D.A[a.id]);
  D.C = Object.fromEntries(D.cats.map((c) => [c.id, c]));
  for (const o of D.ops) {
    D.A[o.acc].bal += o.kind === 'inc' ? o.amt : -o.amt;
    if (o.kind === 'tr') D.A[o.to_acc].bal += o.to_amt;
  }
  // cash — свободные деньги (из операций), hold — бумаги по текущей цене, bal — всего
  for (const a of D.accounts) { a.cash = a.bal; a.hold = 0; }
  for (const h of D.holdings) {
    const q = D.quotes[h.symbol], a = D.A[h.acc];
    if (q && a) a.hold += conv(h.qty * q.price * 100, q.cur, a.cur);
  }
  for (const a of D.accounts) a.bal = a.cash + a.hold;
  // частота: за 90 дней — главная, за всё время — при равенстве; счета считаются отдельно по типу операции
  const since = iso(new Date(Date.now() - 90 * 864e5));
  D.use = {}; D.useAll = {}; D.accUse = { exp: {}, inc: {}, tr: {} };
  const inc = (m, k, w) => (m[k] = (m[k] || 0) + w);
  for (const o of D.ops) {
    const w = o.date >= since ? 1000 : 1;
    if (o.cat) { inc(D.useAll, o.cat, 1); if (w > 1) inc(D.use, o.cat, 1); }
    inc(D.accUse[o.kind], o.acc, w);
  }
  const year = iso(new Date(Date.now() - 365 * 864e5));
  D.hist = { exp: [], inc: [] };
  for (const o of D.ops) if (o.cat && o.date >= year && D.hist[o.kind]) D.hist[o.kind].push({ cat: o.cat, acc: o.acc, v: inBase(o), date: o.date, note: o.note });
  if (!D.A[st.acc] || D.A[st.acc].archived) st.acc = D.A[D.user.last_acc] && !D.A[D.user.last_acc].archived ? D.user.last_acc : active()[0]?.id;
}
const active = () => D.accounts.filter((a) => !a.archived);
const counted = () => D.accounts.filter((a) => !a.archived || a.in_total); // входят в «Всего»
const nonEmpty = (a) => Math.round(a.cash) !== 0;
const conv = (c, from, to = D.user.base) => (from === to ? c : (c * (D.rates[from] || 1)) / (D.rates[to] || 1));
const inBase = (o) => (o.rub != null ? conv(o.rub, 'RUB') : conv(o.amt, D.A[o.acc].cur)); // rub — расход в валюте по курсу на дату
const catsOf = (kind) => D.cats.filter((c) => c.kind === kind && !c.archived)
  .sort((a, b) => (D.use[b.id] || 0) - (D.use[a.id] || 0) || (D.useAll[b.id] || 0) - (D.useAll[a.id] || 0) || a.name.localeCompare(b.name));
const accsOf = (kind) => active().sort((a, b) => (D.accUse[kind][b.id] || 0) - (D.accUse[kind][a.id] || 0) || a.sort - b.sort);
const curOpts = () => [...new Set(['RUB', 'KZT', 'USD', 'EUR', ...Object.keys(D.rates).sort()])].map((c) => [c, c]);

// ---------- отрисовка ----------
const PAGES = { entry, accounts, feed, reports, more, cats: catsPage, recur: recurPage, goals: goalsPage, portfolio: portfolioPage };
const SUB = ['cats', 'recur', 'goals', 'portfolio']; // подстраницы «Ещё»
const AFTER = { reports: drawCharts };
function render() {
  if (document.body.classList.contains('out')) return; // открыт экран входа
  if (chart) { chart.destroy(); chart = null; }
  const navTab = SUB.includes(st.tab) ? 'more' : st.tab;
  document.querySelectorAll('#nav button').forEach((b) => b.classList.toggle('on', b.dataset.v === navTab));
  $('#main').innerHTML = PAGES[st.tab]();
  AFTER[st.tab]?.();
  backButton();
}
const canBack = () => !$('#sheet').hidden || SUB.includes(st.tab);
const back = () => { if (!$('#sheet').hidden) closeSheet(); else { st.tab = 'more'; render(); } };
function backButton() {
  if (tg) canBack() ? tg.BackButton?.show() : tg.BackButton?.hide();
  else if (canBack() && !history.state) history.pushState(1, ''); // системное «назад» закроет окно, а не приложение
}
tg?.BackButton?.onClick(back);
if (!tg) addEventListener('popstate', () => { if (canBack()) back(); });

function opRow(o) {
  const a = D.A[o.acc], c = D.C[o.cat], t = D.A[o.to_acc];
  const title = o.kind === 'tr' ? `${esc(a.name)} → ${esc(t?.name)}` : `${esc(c?.icon)} ${esc(c?.name)}`;
  const sub = o.kind === 'tr' ? (t && t.cur !== a.cur ? `зачислено ${fmt(o.to_amt, t.cur)}` : '') : esc(a.name);
  const sign = { inc: '+', exp: '−', tr: '' }[o.kind];
  return `<button class="op${pending.has(o.id) ? ' wait' : ''}" data-a="editOp" data-v="${o.id}"><div><b>${title}</b>${sub ? `<small>${sub}</small>` : ''}${o.note ? `<em>${esc(o.note)}</em>` : ''}</div><span class="${o.kind}">${pending.has(o.id) ? '⏳ ' : ''}${sign}${fmt(o.amt, a.cur)}</span></button>`;
}
function groups(list) {
  const by = new Map();
  for (const o of list) (by.get(o.date) || by.set(o.date, []).get(o.date)).push(o);
  return [...by].map(([d, os]) => {
    const sums = (k) => { const s = {}; os.filter((o) => o.kind === k).forEach((o) => { const c = D.A[o.acc].cur; s[c] = (s[c] || 0) + o.amt; }); return Object.entries(s).map(([c, v]) => fmt(v, c)).join(', '); };
    const sp = sums('exp'), er = sums('inc');
    return `<h4>${dayName(d)}${sp ? ` · потрачено ${sp}` : ''}${er ? ` · получено ${er}` : ''}</h4>${os.map(opRow).join('')}`;
  }).join('');
}

// ----- Ввод -----
function shown() {
  if (!st.expr) return '<span class="hint">Введите сумму</span>';
  const [i, f] = st.expr.split('.');
  return Number(i || 0).toLocaleString('ru-RU') + (f !== undefined ? ',' + f : '') + ' ' + esc(SYM[D.A[st.acc]?.cur] || '');
}
function entry() {
  const k = st.kind, acc = D.A[st.acc];
  // перевести можно и с архивного счёта, если на нём есть деньги — такие идут в конце с 🗄
  const chipAccs = k === 'tr' ? [...accsOf(k), ...D.accounts.filter((a) => a.archived && nonEmpty(a))] : accsOf(k);
  const chips = chipAccs.map((a) => `<button class="chip ${a.id === st.acc ? 'on' : ''}" data-a="acc" data-v="${a.id}"><b>${a.archived ? '🗄 ' : ''}${esc(a.name)}</b><small>${fmt(a.cash, a.cur)}</small></button>`).join('');
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', '⌫']
    .map((x) => `<button class="${/\d/.test(x) ? '' : 'fn'}" data-a="key" data-v="${x}"${x === '⌫' ? ' aria-label="Стереть"' : ''}>${x === '.' ? ',' : x === '⌫' ? DEL : x}</button>`).join('');
  let bottom;
  if (k === 'tr') {
    const to = D.A[st.to], diff = acc && to && to.cur !== acc.cur;
    bottom = `<div class="form">
      <label>Зачислить на счёт<select data-in="to"><option value="">— выберите —</option>${active().filter((a) => a.id !== st.acc)
        .map((a) => `<option value="${a.id}" ${a.id === st.to ? 'selected' : ''}>${esc(a.name)} · ${fmt(a.cash, a.cur)}</option>`).join('')}</select></label>
      ${diff ? `<label>Будет зачислено, ${to.cur}<input data-in="toAmt" inputmode="decimal" value="${esc(st.toAmt)}" placeholder="по курсу ЦБ"></label>
        <small>ЦБ: 1 ${acc.cur} = ${(conv(100, acc.cur, to.cur) / 100).toFixed(4)} ${to.cur}. Пусто — посчитаю по ЦБ.</small>` : ''}
      <button class="big" data-a="saveTr">Перевести</button></div>`;
  } else {
    bottom = `<div class="cats" id="catGrid">${catGrid()}</div>`;
  }
  const recent = D.ops.filter((o) => o.kind === k && o.date >= iso(new Date(Date.now() - 2 * 864e5)));
  return `${seg('kind', Object.entries(KIND), k)}
    <div class="chips">${chips}</div>
    <div class="display" id="display">${shown()}</div>
    <div class="keypad ${k}">${keys}</div>
    <div class="row">${dateField('data-in="date"', st.date || today())}<input data-in="note" placeholder="Комментарий" value="${esc(st.note)}"></div>
    ${bottom}
    ${recent.length ? groups(recent) : '<h4>За последние дни записей нет</h4>'}`;
}
// Видно 10 самых вероятных статей + «Ещё» + «Новая» — ровно три ряда по четыре.
const SHOW_CATS = 10;
function catGrid() {
  const v = evalExpr(st.expr || '');
  const acc = D.A[st.acc];
  const list = rankCats(catsOf(st.kind), D.hist[st.kind], { acc: st.acc, v: v > 0 && acc ? conv(v * 100, acc.cur) : 0, note: st.note, today: today() })
    .sort((a, b) => (b.id === st.newCat) - (a.id === st.newCat)); // только что созданная — первой, иначе без истории она спрячется в «Ещё»
  const tile = (c) => `<button data-a="saveOp" data-v="${c.id}"><i>${esc(c.icon)}</i><span>${esc(c.name)}</span></button>`;
  const add = `<button data-a="newCat" data-v="${st.kind}"><i>＋</i><span>Новая</span></button>`;
  if (list.length <= SHOW_CATS + 1) return list.map(tile).join('') + add;
  return (st.allCats ? list : list.slice(0, SHOW_CATS)).map(tile).join('') +
    `<button data-a="allCats"><i>${st.allCats ? '▴' : '▾'}</i><span>${st.allCats ? 'Свернуть' : `Ещё ${list.length - SHOW_CATS}`}</span></button>` + add;
}
const updCats = () => { const g = $('#catGrid'); if (g) g.innerHTML = catGrid(); };
function key(x) {
  if (x === '⌫') st.expr = st.expr.slice(0, -1);
  else if (x === '.') { if (!st.expr.includes('.')) st.expr = (st.expr || '0') + '.'; }
  else if (/\.\d\d$/.test(st.expr) || st.expr.replace('.', '').length >= 12) return; // не больше 2 знаков после запятой
  else st.expr = st.expr === '0' ? x : st.expr + x;
  $('#display').innerHTML = shown();
  updCats();
}
const amount = () => { const v = evalExpr(st.expr || ''); if (!(v > 0)) throw new Error('Введите сумму'); return Math.round(v * 100); };

// ----- Счета -----
function accounts() {
  const list = active(), arch = D.accounts.filter((a) => a.archived);
  const total = counted().reduce((s, a) => s + conv(a.bal, a.cur), 0);
  const inTotal = arch.filter((a) => a.in_total);
  const row = (a) => `<button class="op" data-a="${a.hold ? 'goPortfolio' : 'editAcc'}" data-v="${a.id}"><div><b>${esc(a.name)}${a.hold ? ' 📈' : ''}</b>${a.note ? `<em>${esc(a.note)}</em>` : ''}${a.hold ? `<small>бумаги ${fmt(a.hold, a.cur)} · деньги ${fmt(a.cash, a.cur)}</small>` : ''}${a.archived && a.in_total ? '<small>входит во «Всего»</small>' : ''}</div><span class="${a.bal < 0 ? 'exp' : ''}">${fmt(a.bal, a.cur)}</span></button>`;
  const archSum = inTotal.reduce((s, a) => s + conv(a.bal, a.cur), 0);
  return `<div class="total">Всего ≈ <b>${fmt(total, D.user.base)}</b><small>по курсу ЦБ${inTotal.length ? ` · из них в архиве ${fmt(archSum, D.user.base)}` : ''}</small></div>
    ${list.map(row).join('')}
    <button class="big" data-a="newAcc">+ Счёт</button>
    <button class="big" data-a="goTr">🔁 Перевод между счетами</button>
    ${arch.length ? `<button class="more" data-a="arch">Архив (${arch.length}) ${st.showArch ? '▲' : '▼'}</button>${st.showArch ? arch.map(row).join('') : ''}` : ''}`;
}
function accForm(a) {
  const isNew = !a;
  a = a || { name: '', cur: D.user.base, note: '', init: 0, archived: 0, in_total: 0, sort: D.accounts.length, cash: 0, hold: 0 };
  form(isNew ? 'Новый счёт' : a.name, [
    { k: 'name', label: 'Название', type: 'text' },
    { k: 'cur', label: 'Валюта', type: 'select', opts: curOpts() },
    { k: 'note', label: 'Заметка', type: 'text' },
    { k: 'cash', label: a.hold ? 'Свободные деньги (без бумаг)' : 'Текущий остаток (можно с минусом)', type: 'signed' },
    { k: 'sort', label: 'Порядок в списке', type: 'int' },
    { k: 'archived', label: 'В архиве (скрыт из ввода)', type: 'check' },
    { k: 'in_total', label: 'Всё равно учитывать во «Всего» и в целях', type: 'check', show: (v) => v.archived },
  ], a, (v) => {
    if (!v.name) throw new Error('Укажите название');
    if (!Number.isFinite(v.cash)) throw new Error('Неверный остаток');
    // остаток не хранится: меняем начальный остаток так, чтобы текущий стал нужным
    return call('save', { table: 'accounts', row: { id: a.id, name: v.name, cur: v.cur, note: v.note, init: a.init + (v.cash - a.cash), sort: v.sort || 0, archived: v.archived, in_total: v.archived && v.in_total } });
  }, isNew ? null : () => call('del', { table: 'accounts', id: a.id }));
}

// ----- Лента -----
function feedList() {
  const f = st.feed, q = f.q.trim().toLowerCase();
  const list = D.ops.filter((o) => (f.f === 'all' || o.kind === f.f) && (!q || [o.note, D.C[o.cat]?.name, D.A[o.acc].name, D.A[o.to_acc]?.name, String(o.amt / 100)]
    .some((s) => s && s.toLowerCase().includes(q))));
  return (list.length ? groups(list.slice(0, f.limit)) : '<h4>Ничего не найдено</h4>') +
    (list.length > f.limit ? `<button class="more" data-a="moreFeed">Показать ещё (${list.length - f.limit})</button>` : '');
}
function feed() {
  return `<input class="search" data-in="q" placeholder="Поиск: комментарий, статья, счёт, сумма" value="${esc(st.feed.q)}">
    <div style="height:8px"></div>${seg('feedF', [['all', 'Все'], ['exp', 'Расходы'], ['inc', 'Доходы'], ['tr', 'Переводы']], st.feed.f)}
    <div id="feedList">${feedList()}</div>`;
}
function opForm(o) {
  const accOpts = D.accounts.filter((a) => !a.archived || a.id === o.acc || a.id === o.to_acc).map((a) => [a.id, `${a.name} (${a.cur})`]);
  const fields = [
    { k: 'date', label: 'Дата', type: 'date' },
    { k: 'acc', label: o.kind === 'tr' ? 'Со счёта' : 'Счёт', type: 'select', opts: accOpts },
    { k: 'amt', label: 'Сумма', type: 'money' },
  ];
  if (o.kind === 'tr') fields.push({ k: 'to_acc', label: 'На счёт', type: 'select', opts: accOpts }, { k: 'to_amt', label: 'Зачислено', type: 'money' });
  else fields.push({ k: 'cat', label: 'Статья', type: 'select', opts: D.cats.filter((c) => c.kind === o.kind && (!c.archived || c.id === o.cat)).map((c) => [c.id, `${c.icon} ${c.name}`]) });
  fields.push({ k: 'note', label: 'Комментарий', type: 'text' });
  form(KIND[o.kind], fields, o, (v) => saveOpRow({ ...pick(v, ['date', 'acc', 'amt', 'cat', 'to_acc', 'to_amt', 'note']), id: o.id, kind: o.kind }),
    async () => { await call('del', { table: 'ops', id: o.id }); setOps(D.ops.filter((x) => x.id !== o.id)); });
}
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, o[k]]));

// ----- Отчёты -----
function range(mode, off) {
  const n = new Date();
  if (mode === 'day') { const s = iso(new Date(n.getFullYear(), n.getMonth(), n.getDate() + off)); return [s, s, dayName(s)]; }
  if (mode === 'month') {
    const a = new Date(n.getFullYear(), n.getMonth() + off, 1);
    return [iso(a), iso(new Date(a.getFullYear(), a.getMonth() + 1, 0)), a.toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' }).replace(' г.', '')];
  }
  const y = n.getFullYear() + off;
  return [`${y}-01-01`, `${y}-12-31`, `${y} год`];
}
// статьи для галочек в отчёте: действующие и архивные, по которым есть операции
const repCats = () => [...catsOf(st.rep.kind), ...D.cats.filter((c) => c.kind === st.rep.kind && c.archived && D.useAll[c.id])];
function repCatsSheet() {
  const cats = repCats(), { hide } = st.rep;
  sheetList('Статьи в отчёте', '<div class="row"><button class="more" data-a="repCatsAll" data-v="1">Выбрать все</button><button class="more" data-a="repCatsAll" data-v="">Снять все</button></div>' +
    cats.map((c) => `<label class="check"><input type="checkbox" data-in="repCat" value="${c.id}" ${hide.has(c.id) ? '' : 'checked'}> ${c.archived ? '🗄 ' : ''}${esc(c.icon)} ${esc(c.name)}</label>`).join(''));
}
const periodNav = (title, a) => `<div class="nav-period"><button data-a="${a}" data-v="-1" aria-label="Предыдущий период">‹</button><b>${title}</b><button data-a="${a}" data-v="1" aria-label="Следующий период">›</button></div>`;

function reports() {
  const r = st.rep;
  const top = seg('repView', [['report', 'Отчёт'], ['budget', 'Бюджет'], ['charts', 'Графики']], r.view);
  if (r.view === 'budget') return top + budgetView();
  if (r.view === 'charts') return top + chartsView();

  const [from, to, title] = range(r.mode, r.off);
  const list = D.ops.filter((o) => o.kind === r.kind && o.date >= from && o.date <= to && (!r.acc || o.acc === r.acc) && !r.hide.has(o.cat));
  const cats = repCats(), on = cats.filter((c) => !r.hide.has(c.id)).length, some = on < cats.length;
  const by = {};
  let total = 0;
  for (const o of list) { const v = inBase(o); by[o.cat] = (by[o.cat] || 0) + v; total += v; }
  D.pie = Object.entries(by).sort((a, b) => b[1] - a[1]);
  const end = to < today() ? to : today();
  const days = Math.max(1, Math.round((dt(end) - dt(from)) / 864e5) + 1);
  const rows = D.pie.map(([cid, v], i) => {
    const c = D.C[cid], pct = total ? Math.round((v / total) * 100) : 0;
    const col = COLORS[i % COLORS.length];
    return `<button class="bar-row" data-a="catOps" data-v="${cid}"><div class="line"><span><i class="dot" style="background:${col}"></i>${esc(c?.icon)} ${esc(c?.name)}</span><span><span class="${r.kind}">${fmt(v, D.user.base)}</span> · ${pct}%</span></div>
      <div class="bar thin" style="width:${Math.max(pct, 1)}%;background:${col}"></div></button>`;
  }).join('');
  const accOpts = `<option value="0">Все счета</option>` + D.accounts.map((a) => `<option value="${a.id}" ${a.id === r.acc ? 'selected' : ''}>${esc(a.name)}</option>`).join('');
  return top + seg('repMode', [['day', 'День'], ['month', 'Месяц'], ['year', 'Год']], r.mode) + periodNav(title, 'repOff') +
    `<div class="row"><select class="search" data-in="repAcc">${accOpts}</select>
      <button class="search" data-a="repCats">Статьи: ${some ? `${on} из ${cats.length}` : 'все'} ▾</button></div>` +
    seg('repKind', [['exp', 'Расходы'], ['inc', 'Доходы']], r.kind) +
    `<div class="sum">${r.kind === 'exp' ? 'Всего потрачено' : 'Всего получено'}${some ? ' по выбранным статьям' : ''}: <b class="${r.kind}">${fmt(total, D.user.base)}</b>
      ${r.mode !== 'day' ? `<small>в среднем ${fmt(total / days, D.user.base)} в день</small>` : ''}</div>
    ${D.pie.length ? `<div class="card"><div class="chart-box pie"><canvas id="chart"></canvas>
      <div class="donut-c"><b>${money(total / 100)}</b><small>${r.kind === 'exp' ? 'потрачено' : 'получено'}</small></div></div>${rows}</div>` : `<h4 style="text-align:center">${on ? 'Нет операций' : 'Статьи не выбраны'}</h4>`}`;
}

function budgetView() {
  const [from, to, title] = range('month', st.rep.boff);
  const spent = {};
  D.ops.filter((o) => o.kind === 'exp' && o.date >= from && o.date <= to).forEach((o) => (spent[o.cat] = (spent[o.cat] || 0) + inBase(o)));
  const isNow = from <= today() && today() <= to;
  const left = isNow ? Math.round((dt(to) - dt(today())) / 864e5) + 1 : 0;
  let tl = 0, ts = 0;
  const rows = D.budgets.map((b) => {
    const c = D.C[b.cat], s = conv(spent[b.cat] || 0, D.user.base, b.cur), pct = Math.round((s / b.amt) * 100);
    tl += conv(b.amt, b.cur); ts += spent[b.cat] || 0;
    const rest = b.amt - s;
    return `<button class="bar-row" data-a="editBudget" data-v="${b.id}"><div class="line"><span>${esc(c?.icon)} ${esc(c?.name)}</span><span>${fmt(s, b.cur)} из ${fmt(b.amt, b.cur)}</span></div>
      <div class="bar" style="margin-top:4px;width:${Math.min(pct, 100)}%;background:${pct > 100 ? 'var(--red)' : pct > 85 ? '#f5a623' : 'var(--green)'}"></div>
      <small>${rest >= 0 ? `осталось ${fmt(rest, b.cur)}${left ? ` · ~${fmt(rest / left, b.cur)} в день` : ''}` : `перерасход ${fmt(-rest, b.cur)}`}</small></button>`;
  }).join('');
  return periodNav(title, 'budOff') +
    (D.budgets.length ? `<div class="sum">Лимиты: <b>${fmt(ts, D.user.base)}</b> из ${fmt(tl, D.user.base)}</div>${rows}` : '<h4 style="text-align:center">Бюджетов пока нет — лимит на статью в месяц</h4>') +
    '<button class="big" data-a="newBudget">+ Бюджет на статью</button>';
}
// архивная статья остаётся в списке правки, иначе при сохранении молча подставится другая
const withCur = (list, c) => (c && !list.includes(c) ? [c, ...list] : list);
function budgetForm(b) {
  const isNew = !b;
  b = b || { cat: catsOf('exp')[0]?.id, amt: null, cur: D.user.base };
  form(isNew ? 'Новый бюджет' : 'Бюджет', [
    { k: 'cat', label: 'Статья', type: 'select', opts: withCur(catsOf('exp'), D.C[b.cat]).map((c) => [c.id, `${c.icon} ${c.name}`]) },
    { k: 'amt', label: 'Лимит в месяц', type: 'money' },
    { k: 'cur', label: 'Валюта', type: 'select', opts: curOpts() },
  ], b, (v) => call('save', { table: 'budgets', row: { id: b.id, ...pick(v, ['cat', 'amt', 'cur']) } }), isNew ? null : () => call('del', { table: 'budgets', id: b.id }));
}

// ----- Графики -----
const CH = { exp: '#ff6b4a', inc: '#34c759', bal: '#2f80ed', cat: '#a66fd1' };
const monthsBack = (n) => {
  const now = new Date(), out = [];
  for (let i = n - 1; i >= 0; i--) out.push(iso(new Date(now.getFullYear(), now.getMonth() - i, 1)).slice(0, 7));
  return out;
};
const monthName = (m, long) => dt(m + '-01').toLocaleDateString('ru-RU', long ? { month: 'long', year: 'numeric' } : { month: 'short' }).replace('.', '').replace(' г', '');
const short = (v) => {
  const a = Math.abs(v), s = v < 0 ? '−' : '';
  return a >= 1e6 ? s + (a / 1e6).toLocaleString('ru-RU', { maximumFractionDigits: 1 }) + ' млн' : a >= 1e3 ? s + Math.round(a / 1e3) + ' тыс' : s + Math.round(a);
};
const money = (v) => fmt(Math.round(v) * 100, D.user.base); // на графиках — целые единицы базовой валюты, без копеек

// Ряд по месяцам для выбранного графика (в единицах базовой валюты)
function series() {
  const r = st.rep, months = monthsBack(r.months);
  const sum = (pred, m) => D.ops.filter((o) => o.date.startsWith(m) && pred(o)).reduce((s, o) => s + inBase(o), 0) / 100;
  if (r.chart === 'bal') {
    const bal = Object.fromEntries(D.accounts.map((a) => [a.id, a.init]));
    const asc = [...D.ops].reverse();
    let i = 0;
    const data = months.map((m) => {
      for (; i < asc.length && asc[i].date.slice(0, 7) <= m; i++) {
        const o = asc[i];
        bal[o.acc] += o.kind === 'inc' ? o.amt : -o.amt;
        if (o.kind === 'tr') bal[o.to_acc] += o.to_amt;
      }
      // shortcut: истории цен нет — бумаги добавлены во все месяцы по сегодняшней цене; хранить дневные снимки, если нужен честный график
      return counted().reduce((s, a) => s + conv(bal[a.id] + a.hold, a.cur), 0) / 100;
    });
    return { months, data };
  }
  if (r.chart === 'net') return { months, data: months.map((m) => sum((o) => o.kind === 'inc', m) - sum((o) => o.kind === 'exp', m)) };
  if (r.chart === 'cat') return { months, data: months.map((m) => sum((o) => o.cat === r.cat, m)) };
  return { months, data: months.map((m) => sum((o) => o.kind === r.chart, m)) };
}

function chartsView() {
  const r = st.rep;
  if (r.chart === 'cat' && !D.C[r.cat]) r.cat = catsOf('exp')[0]?.id;
  const { months, data } = (D.series = series());
  const isBal = r.chart === 'bal';
  const total = data.reduce((a, b) => a + b, 0), max = Math.max(...data), maxI = data.indexOf(max);
  const tiles = isBal
    ? [['сейчас', money(data.at(-1))], [`за ${r.months} мес`, (data.at(-1) - data[0] >= 0 ? '+' : '') + money(data.at(-1) - data[0])], ['максимум', money(max)]]
    : [[r.chart === 'net' ? 'итого' : 'всего', money(total)], ['в среднем за месяц', money(total / months.length)], [r.chart === 'net' ? 'лучший месяц' : 'больше всего', `${money(max)}<small>${monthName(months[maxI], true)}</small>`]];
  const catSel = r.chart === 'cat' ? `<div class="row"><select class="search" data-in="chartCat">${['exp', 'inc'].map((k) =>
    `<optgroup label="${k === 'exp' ? 'Расходы' : 'Доходы'}">${catsOf(k).map((c) => `<option value="${c.id}" ${c.id === r.cat ? 'selected' : ''}>${esc(c.icon)} ${esc(c.name)}</option>`).join('')}</optgroup>`).join('')}</select></div>` : '';
  return seg('chartT', [['exp', 'Расходы'], ['inc', 'Доходы'], ['net', 'Разница'], ['bal', 'Капитал'], ['cat', 'По статье']], r.chart) + catSel +
    seg('chartN', [[6, '6 мес'], [12, '12 мес'], [24, '2 года']], r.months) +
    `<div class="stats">${tiles.map(([l, v]) => `<div><small>${l}</small><b>${v}</b></div>`).join('')}</div>
    <div class="chart-box"><canvas id="chart"></canvas></div>
    <small style="text-align:center">в ${D.user.base} по текущему курсу ЦБ${isBal ? '' : ' · нажмите на столбик — операции за месяц'}</small>`;
}

function drawCharts() {
  const el = $('#chart');
  if (!el || !window.Chart) return;
  const cs = getComputedStyle(document.body), hint = cs.getPropertyValue('--hint').trim() || '#8e8e93';
  Object.assign(Chart.defaults, { color: hint, maintainAspectRatio: false });
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches; // «уменьшить движение» в настройках телефона
  if (still) Chart.defaults.animation = false;
  Chart.defaults.font.family = cs.fontFamily; Chart.defaults.font.size = 12;
  const tooltip = { backgroundColor: 'rgba(20,20,22,.92)', padding: 10, cornerRadius: 10, displayColors: false, titleFont: { weight: '600' } };
  const r = st.rep;

  if (r.view === 'report') {
    const total = D.pie.reduce((s, [, v]) => s + v, 0);
    chart = new Chart(el, {
      type: 'doughnut',
      data: { labels: D.pie.map(([c]) => `${D.C[c]?.icon} ${D.C[c]?.name}`), datasets: [{ data: D.pie.map(([, v]) => v / 100), backgroundColor: COLORS, borderWidth: 0, hoverOffset: 6 }] },
      options: {
        cutout: '68%', layout: { padding: 6 },
        animation: still ? false : { duration: 500 },
        plugins: {
          legend: { display: false },
          tooltip: { ...tooltip, callbacks: { label: (c) => `${c.label}: ${money(c.parsed)} (${Math.round((c.parsed / (total / 100)) * 100)}%)` } },
        },
        onClick: (_e, els) => { if (els[0]) A.catOps(D.pie[els[0].index][0]); },
      },
    });
    return;
  }

  const { months, data } = D.series, kind = r.chart, color = CH[kind];
  const labels = months.map((m) => monthName(m) + (r.months > 12 || m.endsWith('-01') ? ` ${m.slice(2, 4)}` : ''));
  const avg = data.reduce((a, b) => a + b, 0) / data.length;
  const scales = {
    x: { grid: { display: false }, border: { display: false } },
    y: { grid: { color: 'rgba(142,142,147,.16)' }, border: { display: false }, ticks: { callback: short, maxTicksLimit: 6 } },
  };
  const datasets = kind === 'bal'
    ? [{
      data, borderColor: color, borderWidth: 2.5, tension: 0.35, fill: true, pointRadius: 3, pointHoverRadius: 6, pointBackgroundColor: color,
      backgroundColor: (c) => {
        const a = c.chart.chartArea;
        if (!a) return 'transparent';
        const g = c.chart.ctx.createLinearGradient(0, a.top, 0, a.bottom);
        g.addColorStop(0, 'rgba(47,128,237,.35)'); g.addColorStop(1, 'rgba(47,128,237,0)');
        return g;
      },
    }]
    : [
      { type: 'bar', data, borderRadius: 6, maxBarThickness: 34, backgroundColor: kind === 'net' ? data.map((v) => (v < 0 ? CH.exp : CH.inc)) : color, order: 2 },
      ...(kind === 'net' ? [] : [{ type: 'line', label: 'в среднем', data: months.map(() => avg), borderColor: hint, borderDash: [5, 4], borderWidth: 1.5, pointRadius: 0, pointHoverRadius: 0, order: 1 }]),
    ];
  chart = new Chart(el, {
    type: kind === 'bal' ? 'line' : 'bar',
    data: { labels, datasets },
    options: {
      interaction: { mode: 'index', intersect: false },
      scales,
      plugins: {
        legend: { display: false },
        tooltip: { ...tooltip, callbacks: { title: (i) => monthName(months[i[0].dataIndex], true), label: (c) => (c.dataset.label ? `${c.dataset.label}: ` : '') + money(c.parsed.y) } },
      },
      onClick: (_e, els) => { if (els[0] && kind !== 'bal') A.monthOps(months[els[0].index]); },
    },
  });
}

// ----- Ещё -----
function more() {
  const used = [...new Set(D.accounts.map((a) => a.cur))].filter((c) => c !== 'RUB');
  return `<button class="op" data-a="go" data-v="cats"><b>🏷 Статьи</b><span>›</span></button>
    <button class="op" data-a="go" data-v="portfolio"><b>📈 Портфель (${D.holdings.length})</b><span>›</span></button>
    <button class="op" data-a="go" data-v="goals"><b>🎯 Цели (${D.goals.length})</b><span>›</span></button>
    <button class="op" data-a="go" data-v="recur"><b>🔁 Платежи и подписки (${D.recur.length})</b><span>›</span></button>
    <label class="op"><b>💱 Валюта итогов</b><select data-in="base" style="width:auto;background:var(--bg2);border:0;border-radius:8px;padding:6px">${curOpts().map(([c]) => `<option ${c === D.user.base ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
    ${phone && tgv('8.0') ? `<label class="op"><b>⛶ Во весь экран</b><input type="checkbox" data-in="fullscreen" ${tg.isFullscreen ? 'checked' : ''} style="width:22px;height:22px"></label>` : ''}
    <button class="op" data-a="export"><b>📤 Выгрузить всё в CSV (придёт в чат)</b><span>›</span></button>
    <h4>Курсы ЦБ</h4>${used.map((c) => `<div class="op"><span>1 ${c}</span><span>${(D.rates[c] || 0).toFixed(c === 'KZT' ? 4 : 2)} ₽</span></div>`).join('')}
    <h4>Ввод в чате с ботом</h4>
    <p class="hint">«2552 продукты лапша» — расход с последнего счёта<br>«1000 бизнес кредит» — со счёта, начинающегося на «кредит»<br>«+1800 подработки» — доход<br>/balance — остатки, /today — за сегодня. Под записью есть «↩️ Отменить»</p>
    <button class="op" data-a="nameForm"><b>👋 Имя профиля</b><span class="hint">${esc(D.user.name || 'не указано')} ›</span></button>
    ${D.user.name ? `<label class="op"><b>🏙 Город приветствия</b><select data-in="city" style="width:auto;background:var(--bg2);border:0;border-radius:8px;padding:6px"><option value="">Все по очереди</option>${Object.entries(CITIES).map(([c, [n]]) => `<option value="${c}" ${c === fixedCity() ? 'selected' : ''}>${n}</option>`).join('')}</select></label>` : ''}
    ${tg ? '<button class="op" data-a="web"><b>🌐 Открыть в браузере</b><span class="hint">и поставить иконку ›</span></button>' : '<button class="op" data-a="logout"><b>🚪 Выйти</b><span>›</span></button>'}`;
}

// ----- Вход в браузере -----
function loginPage() {
  if (document.body.classList.contains('out')) return;
  document.body.classList.add('out');
  $('#sheet').hidden = true;
  const how = matchMedia('(display-mode:standalone)').matches ? '' : `<p class="hint" style="margin-top:26px">Чтобы пользоваться как приложением, сначала поставьте иконку, а входите уже через неё.<br>
    iPhone: Safari → «Поделиться» → «На экран „Домой“».<br>Android и компьютер: меню Chrome → «Установить».</p>`;
  $('#main').innerHTML = `<form class="login"><img src="icon-192.png" alt=""><h1>Вход</h1>
    <p class="hint">Код пришлёт бот в Telegram. Если кнопка не сработала, напишите ему /login</p>
    <a class="big" id="botLink" target="_blank" rel="noopener" hidden>Получить код в Telegram</a>
    <input name="code" inputmode="numeric" autocomplete="one-time-code" placeholder="Код из 10 цифр" aria-label="Код из 10 цифр" required>
    <p role="alert"></p><button class="big">Войти</button>${how}</form>`;
  call('bot').then(({ name }) => { if (name) Object.assign($('#botLink'), { href: `https://t.me/${name}?start=login`, hidden: false }); }).catch(() => {});
  $('.login').onsubmit = (e) => {
    e.preventDefault();
    const err = $('.login [role=alert]');
    err.textContent = '';
    once(() => call('login', { code: e.target.code.value })).then((r) => { if (r) location.reload(); }, (x) => { haptic('error'); err.textContent = x.message; });
  };
}

function catsPage() {
  return ['exp', 'inc'].map((k) => `<h4>${k === 'exp' ? 'Расходы' : 'Доходы'}</h4><div class="cats">${D.cats.filter((c) => c.kind === k)
    .map((c) => `<button data-a="editCat" data-v="${c.id}" class="${c.archived ? 'arch' : ''}"><i>${esc(c.icon)}</i><span>${esc(c.name)}</span></button>`).join('')}
    <button data-a="newCat" data-v="${k}"><i>＋</i><span>Новая</span></button></div>`).join('') + '<small style="margin-top:10px">Блеклые — в архиве.</small>';
}
function catForm(c, kind) {
  const isNew = !c;
  c = c || { name: '', kind, icon: '•', archived: 0 };
  form(isNew ? 'Новая статья' : c.name, [
    { k: 'name', label: 'Название', type: 'text' },
    { k: 'icon', label: 'Значок', type: 'emoji' },
    { k: 'kind', label: 'Тип', type: 'select', opts: [['exp', 'Расход'], ['inc', 'Доход']] },
    { k: 'archived', label: 'В архиве', type: 'check' },
  ], c, async (v) => {
    if (!v.name) throw new Error('Укажите название');
    const { id } = await call('save', { table: 'cats', row: { id: c.id, ...pick(v, ['name', 'icon', 'kind', 'archived']) } });
    if (isNew) st.newCat = id;
  },
  isNew ? null : () => call('del', { table: 'cats', id: c.id }));
}

function recurPage() {
  // сколько спишется за 30 дней и в среднем за месяц — только расходы, переводы не тратят деньги
  const limit = iso(new Date(Date.now() + 30 * 864e5));
  let soon = 0, monthly = 0;
  for (const r of D.recur.filter((r) => r.kind === 'exp' && D.A[r.acc])) {
    const v = conv(r.amt, D.A[r.acc].cur);
    monthly += r.unit === 'd' ? (v * 30.44) / r.every : v / r.every;
    for (let d = r.next, n = 0; d <= limit && n < 62; d = addPeriod(d, r.every, r.unit), n++) soon += v;
  }
  const rows = D.recur.map((r) => {
    const a = D.A[r.acc], c = D.C[r.cat];
    const title = r.kind === 'tr' ? `${esc(a?.name)} → ${esc(D.A[r.to_acc]?.name)}` : `${esc(c?.icon)} ${esc(c?.name)} · ${esc(a?.name)}`;
    const bell = r.kind !== 'tr' && r.remind ? ' · 🔔' : '';
    return `<button class="op" data-a="editRecur" data-v="${r.id}"><div><b>${title}</b><small>${dayName(r.next)} · каждые ${r.every} ${r.unit === 'd' ? 'дн.' : 'мес.'}${bell}</small>${r.note ? `<em>${esc(r.note)}</em>` : ''}</div>
      <span class="${r.kind}">${fmt(r.amt, a?.cur)}</span></button>`;
  }).join('');
  const sum = monthly ? `<div class="sum">Регулярные расходы ≈ <b class="exp">${fmt(monthly, D.user.base)}</b> в месяц<small>за ближайшие 30 дней спишется ≈ ${fmt(soon, D.user.base)}</small></div>` : '';
  return sum + (rows || '<h4 style="text-align:center">Платежей и подписок нет</h4>') +
    '<button class="big" data-a="newRecur">+ Платёж или подписка</button><small style="margin-top:8px">Проводятся сами, когда наступает дата. 🔔 — бот напомнит за день, после 10:00.</small>';
}

function goalsPage() {
  const rows = D.goals.map((g) => {
    const ids = g.accs.split(',').map(Number).filter((id) => D.A[id]);
    const have = ids.reduce((s, id) => s + conv(D.A[id].bal, D.A[id].cur, g.cur), 0);
    const pct = Math.max(0, Math.min(100, Math.round((have / g.target) * 100)));
    const left = g.target - have;
    let plan = left <= 0 ? 'цель достигнута 🎉' : `осталось ${fmt(left, g.cur)}`;
    if (left > 0 && g.deadline) {
      const months = (dt(g.deadline) - dt(today())) / (30.44 * 864e5);
      plan += months > 0 ? ` · ~${fmt(left / Math.max(1, months), g.cur)} в месяц до ${dt(g.deadline).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' })}` : ' · срок прошёл';
    }
    return `<button class="bar-row" data-a="editGoal" data-v="${g.id}"><div class="line"><b>${esc(g.name)}</b><span>${fmt(have, g.cur)} из ${fmt(g.target, g.cur)}</span></div>
      <div class="bar" style="margin-top:4px;width:${Math.max(pct, 1)}%;background:var(--green)"></div>
      <small>${pct}% · ${plan}</small><small>${ids.map((id) => esc(D.A[id].name)).join(', ')}</small></button>`;
  }).join('');
  return (rows || '<h4 style="text-align:center">Целей пока нет</h4>') + '<button class="big" data-a="newGoal">+ Цель</button><small style="margin-top:8px">Прогресс — это сумма остатков выбранных счетов.</small>';
}
function portfolioPage() {
  const byAcc = new Map();
  for (const h of D.holdings) (byAcc.get(h.acc) || byAcc.set(h.acc, []).get(h.acc)).push(h);
  const sections = [...byAcc].filter(([aid]) => D.A[aid]).map(([aid, hs]) => {
    const a = D.A[aid];
    let pl = 0, cost = 0;
    const rows = hs.map((h) => {
      const q = D.quotes[h.symbol];
      const val = q ? h.qty * q.price * 100 : 0, share = a.hold ? (conv(val, q?.cur, a.cur) / a.hold) * 100 : 0;
      let plTxt = '';
      if (q && h.avg) {
        const p = (q.price * 100 - h.avg) * h.qty;
        pl += conv(p, q.cur, a.cur); cost += conv(h.avg * h.qty, q.cur, a.cur);
        plTxt = `<small class="${p >= 0 ? 'inc' : 'exp'}">${p >= 0 ? '+' : '−'}${fmt(Math.abs(p), q.cur)} · ${p >= 0 ? '+' : ''}${((q.price * 100 / h.avg - 1) * 100).toFixed(1)}%</small>`;
      }
      return `<button class="op" data-a="editHold" data-v="${h.id}"><div><b>${esc(h.symbol)}</b><small>${esc(q?.name || 'нет цены')}</small>
        <small>${h.qty.toLocaleString('ru-RU')} шт × ${q ? price(q.price, q.cur) : '—'} · ${Math.round(share)}%</small></div>
        <div style="text-align:right"><span>${q ? fmt(val, q.cur) : '—'}</span>${plTxt}</div></button>`;
    }).join('');
    const plLine = cost ? ` · <span class="${pl >= 0 ? 'inc' : 'exp'}">${pl >= 0 ? '+' : '−'}${fmt(Math.abs(pl), a.cur)} (${pl >= 0 ? '+' : ''}${((pl / cost) * 100).toFixed(1)}%)</span>` : '';
    return `<div class="total">${esc(a.name)}: <b>${fmt(a.bal, a.cur)}</b><small>бумаги ${fmt(a.hold, a.cur)}${plLine} · свободные деньги ${fmt(a.cash, a.cur)}</small></div>
      ${rows}<button class="more" data-a="editAcc" data-v="${a.id}">⚙ Свободные деньги и настройки счёта</button>`;
  }).join('');
  const upd = Object.values(D.quotes).map((q) => q.updated);
  const when = upd.length ? new Date(Math.min(...upd)).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
  return (sections || '<h4 style="text-align:center">Бумаг пока нет</h4>') +
    '<button class="big" data-a="newHold">+ Бумага</button><button class="ghost" data-a="refreshPrices">↻ Обновить цены</button>' +
    `<small style="text-align:center">${when ? `Цены Yahoo Finance от ${when}, задержка ~15 мин. ` : ''}Прибыль — от средней цены покупки, в валюте бумаги.</small>`;
}
function holdForm(h) {
  const isNew = !h;
  const def = D.accounts.find((a) => a.hold && !a.archived) || active()[0];
  h = h || { acc: def?.id, symbol: '', qty: null, avg: null };
  const q = D.quotes[h.symbol];
  form(isNew ? 'Новая бумага' : `${h.symbol}${q ? ' · ' + price(q.price, q.cur) : ''}`, [
    { k: 'acc', label: 'Счёт', type: 'select', opts: D.accounts.filter((a) => !a.archived || a.id === h.acc).map((a) => [a.id, `${a.name} (${a.cur})`]) }, // архивный счёт бумаги — тоже, иначе при сохранении она переедет
    { k: 'symbol', label: 'Тикер Yahoo: VUAA.L — Лондон, EMIM.AS — Амстердам, VWCE.DE — Германия, VOO — США', type: 'text' },
    { k: 'qty', label: 'Количество, шт', type: 'num' },
    { k: 'avg', label: `Средняя цена покупки${q ? ', ' + q.cur : ' (в валюте котировки)'} — необязательно`, type: 'money', optional: true },
  ], h, (v) => {
    if (!(v.qty > 0)) throw new Error('Количество должно быть больше 0');
    if (!v.symbol) throw new Error('Укажите тикер');
    return call('save', { table: 'holdings', row: { id: h.id, acc: v.acc, symbol: v.symbol.toUpperCase(), qty: v.qty, avg: v.avg } });
  }, isNew ? null : () => call('del', { table: 'holdings', id: h.id }));
}
function goalForm(g) {
  const isNew = !g;
  g = g || { name: '', accs: String(st.acc || ''), target: null, cur: D.user.base, deadline: '' };
  form(isNew ? 'Новая цель' : g.name, [
    { k: 'name', label: 'Название', type: 'text' },
    { k: 'target', label: 'Сколько накопить', type: 'money' },
    { k: 'cur', label: 'Валюта', type: 'select', opts: curOpts() },
    { k: 'deadline', label: 'К какой дате (необязательно)', type: 'date', optional: true },
    { k: 'accs', label: 'Какие счета считать', type: 'accs' },
  ], g, (v) => {
    if (!v.name) throw new Error('Укажите название');
    if (!v.accs) throw new Error('Выберите хотя бы один счёт');
    return call('save', { table: 'goals', row: { id: g.id, ...pick(v, ['name', 'target', 'cur', 'deadline', 'accs']) } });
  }, isNew ? null : () => call('del', { table: 'goals', id: g.id }));
}
function recurForm(r) {
  const isNew = !r;
  r = r || { kind: 'exp', acc: st.acc, amt: null, cat: null, to_acc: null, to_amt: null, note: '', every: 1, unit: 'm', next: today(), remind: 1 };
  const accOpts = D.accounts.filter((a) => !a.archived || a.id === r.acc || a.id === r.to_acc).map((a) => [a.id, `${a.name} (${a.cur})`]);
  form(isNew ? 'Новый автоплатёж' : 'Автоплатёж', [
    { k: 'kind', label: 'Тип', type: 'select', opts: Object.entries(KIND) },
    { k: 'acc', label: 'Счёт', type: 'select', opts: accOpts },
    { k: 'amt', label: 'Сумма', type: 'money' },
    { k: 'cat', label: 'Статья', type: 'select', opts: (v) => withCur(catsOf(v.kind), r.kind === v.kind && D.C[r.cat]).map((c) => [c.id, `${c.icon} ${c.name}`]), show: (v) => v.kind !== 'tr' },
    { k: 'to_acc', label: 'На счёт', type: 'select', opts: accOpts, show: (v) => v.kind === 'tr' },
    { k: 'to_amt', label: 'Зачислить (пусто — та же сумма)', type: 'money', optional: true, show: (v) => v.kind === 'tr' },
    { k: 'every', label: 'Повторять каждые', type: 'int' },
    { k: 'unit', label: 'Период', type: 'select', opts: [['d', 'дней'], ['m', 'месяцев']] },
    { k: 'next', label: 'Следующая дата', type: 'date' },
    { k: 'note', label: 'Комментарий', type: 'text' },
    { k: 'remind', label: 'Напомнить в боте за день', type: 'check', show: (v) => v.kind !== 'tr' },
  ], r, (v) => {
    if (v.kind === 'tr') v.to_amt ??= v.amt;
    if (!(v.every > 0)) throw new Error('Период должен быть больше 0');
    return call('save', { table: 'recur', row: { id: r.id, ...pick(v, ['kind', 'acc', 'amt', 'cat', 'to_acc', 'to_amt', 'note', 'every', 'unit', 'next', 'remind']) } });
  }, isNew ? null : () => call('del', { table: 'recur', id: r.id }));
}

// ---------- универсальная форма в нижней шторке ----------
function field(f, v, all) {
  const n = `name="${f.k}"`;
  if (f.type === 'check') return `<label class="check"><input type="checkbox" ${n} ${v ? 'checked' : ''}> ${esc(f.label)}</label>`;
  let inp;
  if (f.type === 'select') {
    const opts = typeof f.opts === 'function' ? f.opts(all) : f.opts;
    inp = `<select ${n}>${opts.map(([k, l]) => `<option value="${k}" ${String(k) === String(v) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
  } else if (f.type === 'num') inp = `<input ${n} inputmode="decimal" value="${v == null ? '' : v}">`;
  else if (f.type === 'money') inp = `<input ${n} inputmode="decimal" value="${v == null ? '' : v / 100}">`;
  else if (f.type === 'signed') inp = `<input ${n} inputmode="text" value="${v == null ? '' : v / 100}">`;
  else if (f.type === 'accs') {
    const set = new Set(String(v || '').split(',').map(Number));
    return `<label>${esc(f.label)}</label>` + D.accounts.filter((a) => !a.archived || a.in_total || set.has(a.id)).map((a) =>
      `<label class="check"><input type="checkbox" name="accs" value="${a.id}" ${set.has(a.id) ? 'checked' : ''}> ${esc(a.name)} · ${fmt(a.bal, a.cur)}</label>`).join('');
  }
  else if (f.type === 'emoji') inp = `<input ${n} value="${esc(v)}"><div class="emojis">${EMOJI.map((e) => `<button type="button" data-emoji="${e}" class="${e === v ? 'on' : ''}">${e}</button>`).join('')}</div>`;
  else if (f.type === 'date') inp = dateField(n, v || '', f.optional);
  else inp = `<input ${n} type="${f.type === 'int' ? 'number' : 'text'}" value="${esc(v)}">`;
  return `<label>${esc(f.label)}${inp}</label>`;
}
function form(title, fields, vals, onSave, onDel) {
  const box = $('#sheet .sheet');
  const draw = (v) => {
    box.innerHTML = `<h3>${esc(title)}</h3>${fields.filter((f) => !f.show || f.show(v)).map((f) => field(f, v[f.k], v)).join('')}
      <button class="big" data-f="save">Сохранить</button>${onDel ? '<button class="danger" data-f="del">Удалить</button>' : ''}<button class="ghost" data-f="close">Отмена</button>`;
  };
  const read = () => {
    const v = { ...vals };
    for (const f of fields) {
      if (f.type === 'accs') { v.accs = [...box.querySelectorAll('[name="accs"]:checked')].map((e) => e.value).join(','); continue; }
      const el = box.querySelector(`[name="${f.k}"]`);
      if (!el) continue;
      const s = el.value.trim();
      if (f.type === 'money') v[f.k] = s === '' ? null : Math.round(evalExpr(s) * 100);
      else if (f.type === 'signed') v[f.k] = Math.round(Number(s.replace(/\s/g, '').replace(',', '.').replace('−', '-')) * 100);
      else if (f.type === 'int') v[f.k] = parseInt(s, 10);
      else if (f.type === 'num') v[f.k] = Number(s.replace(/\s/g, '').replace(',', '.'));
      else if (f.type === 'check') v[f.k] = el.checked;
      else if (f.type === 'select' && /^\d+$/.test(s)) v[f.k] = +s;
      else v[f.k] = s;
    }
    return v;
  };
  draw(vals);
  $('#sheet').hidden = false; box.scrollTop = 0;
  backButton();
  box.onchange = (e) => { if ((e.target.tagName === 'SELECT' || e.target.type === 'checkbox') && fields.some((f) => f.show)) draw(read()); };
  box.onclick = (e) => {
    const em = e.target.closest('[data-emoji]');
    if (em) { box.querySelector('[name="icon"]').value = em.dataset.emoji; haptic('select'); box.querySelectorAll('[data-emoji]').forEach((x) => x.classList.toggle('on', x === em)); return; }
    const b = e.target.closest('[data-f]');
    if (!b) return;
    if (b.dataset.f === 'close') return closeSheet();
    haptic(b.dataset.f === 'del' ? 'press' : 'tap');
    if (b.dataset.f === 'del') return ask('Удалить?', (ok) => ok && act(async () => { await onDel(); closeSheet(); await load(); }));
    act(async () => {
      const v = read();
      for (const f of fields) {
        if (f.type !== 'money' || (f.show && !f.show(v)) || (f.optional && v[f.k] == null)) continue;
        if (!(v[f.k] > 0)) throw new Error(`${f.label}: введите сумму`);
      }
      const ok = await once(async () => { await onSave(v); closeSheet(); haptic('success'); return true; });
      if (ok) await load();
    });
  };
}
function sheetList(title, html) {
  const box = $('#sheet .sheet');
  box.onclick = null; box.onchange = null;
  box.innerHTML = `<h3>${esc(title)}</h3>${html}<button class="ghost" data-a="closeSheet">Закрыть</button>`;
  $('#sheet').hidden = false;
  backButton();
}
function closeSheet() { $('#sheet').hidden = true; backButton(); }
$('#sheet').addEventListener('click', (e) => { if (e.target.id === 'sheet') closeSheet(); });

// ---------- выбор даты тремя барабанами, как в iOS ----------
const MON = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const ROW = 36; // высота строки барабана, как в CSS .wheel div
const dateLabel = (v) => (v ? `${+v.slice(8)} ${MON[+v.slice(5, 7) - 1]} ${v.slice(0, 4)}` : '—');
// значение лежит в скрытом поле (его читают форма и data-in), кнопка только показывает дату
const dateField = (attrs, v, clear) => `<span class="dpick"><input type="hidden" ${attrs} value="${esc(v)}"><button type="button" class="datebtn"${clear ? ' data-clear="1"' : ''}>${dateLabel(v)}</button></span>`;
function toggleWheels(btn) {
  const host = btn.closest('.row,label'), open = host.nextElementSibling?.classList.contains('wheels');
  document.querySelectorAll('.wheels').forEach((w) => w.remove());
  if (open) return;
  const inp = btn.previousElementSibling, d = dt(inp.value || today());
  let y = d.getFullYear(), m = d.getMonth(), dd = d.getDate();
  const ty = new Date().getFullYear(), years = [];
  for (let i = Math.min(ty - 10, y); i <= Math.max(ty + 5, y); i++) years.push(i);
  const box = document.createElement('div');
  box.className = 'wheels';
  host.after(box);
  const days = () => new Date(y, m + 1, 0).getDate();
  const write = (v) => { inp.value = v; btn.textContent = dateLabel(v); inp.dispatchEvent(new Event('input', { bubbles: true })); };
  const set = () => { dd = Math.min(dd, days()); write(`${y}-${String(m + 1).padStart(2, '0')}-${String(dd).padStart(2, '0')}`); };
  // наклон строк по расстоянию от центра — эффект барабана
  const tilt = (w) => [...w.children].forEach((c, i) => { const o = i - w.scrollTop / ROW; c.style.transform = `rotateX(${-o * 20}deg)`; c.style.opacity = Math.max(0.25, 1 - Math.abs(o) * 0.3); });
  const wheel = (items, idx, pick) => {
    const w = document.createElement('div');
    w.className = 'wheel';
    w.fill = (list) => { w.innerHTML = list.map((t) => `<div>${t}</div>`).join(''); };
    w.fill(items);
    box.append(w);
    w.scrollTop = idx * ROW;
    tilt(w);
    let t;
    w.onscroll = () => { tilt(w); clearTimeout(t); t = setTimeout(() => { const i = Math.min(Math.round(w.scrollTop / ROW), w.children.length - 1); if (i !== idx) { idx = i; haptic('select'); pick(i); } }, 120); };
    w.onclick = (e) => { const i = [...w.children].indexOf(e.target); if (i >= 0) w.scrollTo({ top: i * ROW, behavior: 'smooth' }); };
    return w;
  };
  const range = (n) => Array.from({ length: n }, (_, i) => i + 1);
  const dayW = wheel(range(days()), dd - 1, (i) => { dd = i + 1; set(); });
  const redays = () => { if (dayW.children.length !== days()) { dayW.fill(range(days())); dd = Math.min(dd, days()); dayW.scrollTop = (dd - 1) * ROW; tilt(dayW); } set(); };
  wheel(MON, m, (i) => { m = i; redays(); });
  wheel(years, years.indexOf(y), (i) => { y = years[i]; redays(); });
  if (btn.dataset.clear) {
    const c = document.createElement('button');
    c.className = 'more'; c.textContent = 'Убрать дату';
    c.onclick = () => { write(''); box.remove(); };
    box.append(c);
  }
  if (!inp.value) set();
  box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}
document.addEventListener('click', (e) => { const b = e.target.closest('.datebtn'); if (b) { e.preventDefault(); toggleWheels(b); } });
document.addEventListener('touchstart', () => {}, { passive: true }); // без этого iOS не показывает :active (вспышку кнопок)

// ---------- действия ----------
const A = {
  tab: (v) => { st.tab = v; render(); scrollTo(0, 0); if (v === 'reports') refresh(); },
  go: (v) => A.tab(v),
  goTr: () => { st.kind = 'tr'; A.tab('entry'); },
  kind: (v) => { st.kind = v; st.acc = accsOf(v)[0]?.id ?? st.acc; if (st.to === st.acc) st.to = null; render(); },
  acc: (v) => { st.acc = +v; if (st.to === st.acc) st.to = null; render(); },
  key,
  allCats: () => { st.allCats = !st.allCats; updCats(); },
  saveOp: (cid) => {
    if (!(evalExpr(st.expr) > 0)) { // второе касание сразу после записи — не ошибка
      if (Date.now() - lastKey > 700) { haptic('error'); toast('Сначала введите сумму'); }
      return;
    }
    const c = D.C[cid], amt = amount();
    record({ date: st.date || today(), kind: st.kind, acc: st.acc, amt, cat: +cid, note: st.note }, `${c.icon} ${c.name} · ${fmt(amt, D.A[st.acc].cur)}`);
  },
  saveTr: () => act(async () => {
    const amt = amount(), from = D.A[st.acc], to = D.A[st.to];
    if (!to) throw new Error('Выберите счёт зачисления');
    let toAmt = amt;
    if (to.cur !== from.cur) {
      toAmt = st.toAmt.trim() ? Math.round(evalExpr(st.toAmt) * 100) : Math.round(conv(amt, from.cur, to.cur));
      if (!(toAmt > 0)) throw new Error('Неверная сумма зачисления');
    }
    record({ date: st.date || today(), kind: 'tr', acc: st.acc, amt, to_acc: st.to, to_amt: toAmt, note: st.note }, `🔁 Перевод · ${fmt(amt, from.cur)}`);
  }),
  editOp: (id) => { const o = D.ops.find((o) => o.id === +id); !o || pending.has(o.id) ? toast('Ещё сохраняется…') : opForm(o); },
  editAcc: (id) => accForm(D.A[id]),
  newAcc: () => accForm(null),
  arch: () => { st.showArch = !st.showArch; render(); },
  moreFeed: () => { st.feed.limit += 300; $('#feedList').innerHTML = feedList(); },
  feedF: (v) => { st.feed.f = v; render(); },
  repView: (v) => { st.rep.view = v; render(); },
  repMode: (v) => { st.rep.mode = v; st.rep.off = 0; render(); },
  repOff: (v) => { st.rep.off += +v; render(); },
  budOff: (v) => { st.rep.boff += +v; render(); },
  repKind: (v) => { st.rep.kind = v; render(); },
  repCats: repCatsSheet,
  repCatsAll: (all) => {
    for (const c of repCats()) all ? st.rep.hide.delete(c.id) : st.rep.hide.add(c.id);
    render(); repCatsSheet();
  },
  chartT: (v) => { st.rep.chart = v; render(); },
  catOps: (cid) => {
    const r = st.rep, [from, to, title] = range(r.mode, r.off);
    const list = D.ops.filter((o) => o.kind === r.kind && o.cat === +cid && o.date >= from && o.date <= to && (!r.acc || o.acc === r.acc));
    sheetList(`${D.C[cid]?.icon} ${D.C[cid]?.name} · ${title}`,
      `<button class="big" data-a="catChart" data-v="${cid}">📊 Динамика статьи по месяцам</button>${groups(list)}`);
  },
  catChart: (cid) => { closeSheet(); Object.assign(st.rep, { view: 'charts', chart: 'cat', cat: +cid }); render(); scrollTo(0, 0); },
  chartN: (v) => { st.rep.months = +v; render(); },
  monthOps: (m) => {
    const r = st.rep;
    const pred = r.chart === 'cat' ? (o) => o.cat === r.cat : r.chart === 'net' ? (o) => o.kind !== 'tr' : (o) => o.kind === r.chart;
    const list = D.ops.filter((o) => o.date.startsWith(m) && pred(o));
    const tot = list.reduce((s, o) => s + (o.kind === 'inc' ? 1 : -1) * inBase(o), 0);
    const what = r.chart === 'cat' ? `${D.C[r.cat]?.icon} ${D.C[r.cat]?.name}` : { exp: 'Расходы', inc: 'Доходы', net: 'Доходы и расходы' }[r.chart];
    sheetList(`${what} · ${monthName(m, true)}`, `<div class="sum"><b class="${tot < 0 ? 'exp' : 'inc'}">${fmt(Math.abs(tot), D.user.base)}</b><small>${list.length} операций</small></div>${groups(list)}`);
  },
  retry: () => { $('#main').innerHTML = '<p class="hint">Загрузка…</p>'; start(); },
  closeSheet,
  web: () => tg.openLink(location.origin + '/'),
  logout: () => ask('Выйти на этом устройстве?', (ok) => ok && act(async () => { await call('logout'); keepName(''); location.reload(); })),
  nameForm,
  newBudget: () => budgetForm(null),
  editBudget: (id) => budgetForm(D.budgets.find((b) => b.id === +id)),
  editCat: (id) => catForm(D.C[id]),
  newCat: (k) => catForm(null, k),
  newRecur: () => recurForm(null),
  newGoal: () => goalForm(null),
  goPortfolio: () => A.tab('portfolio'),
  newHold: () => holdForm(null),
  editHold: (id) => holdForm(D.holdings.find((h) => h.id === +id)),
  refreshPrices: () => act(async () => {
    const r = await call('prices');
    await load();
    haptic(r.failed ? 'error' : 'success');
    toast(r.failed ? `Не обновились: ${r.failed}` : 'Цены обновлены');
  }),
  editGoal: (id) => goalForm(D.goals.find((g) => g.id === +id)),
  editRecur: (id) => recurForm(D.recur.find((r) => r.id === +id)),
  export: () => act(async () => { const r = await call('export'); if (!r.ok) throw new Error(r.error || 'не отправилось'); haptic('success'); toast('Файл отправлен в чат'); }),
};
// какой отклик даёт кнопка data-a; кого нет в списке — без вибрации
const HAP = {
  select: 'tab go goTr kind acc key allCats arch feedF repView repMode repOff budOff repKind repCats repCatsAll chartT chartN',
  tap: 'refreshPrices export', // у записи операции свой отклик — в record()
};
const HAP_OF = Object.fromEntries(Object.entries(HAP).flatMap(([t, l]) => l.split(' ').map((a) => [a, t])));
const IN = {
  date: (v) => (st.date = v),
  note: (v) => { st.note = v; updCats(); },
  toAmt: (v) => (st.toAmt = v),
  to: (v) => { st.to = +v || null; st.toAmt = ''; render(); },
  q: (v) => { st.feed.q = v; st.feed.limit = 150; $('#feedList').innerHTML = feedList(); },
  repAcc: (v) => { st.rep.acc = +v; render(); },
  repCat: (v) => { const { hide } = st.rep; hide.delete(+v) || hide.add(+v); render(); },
  chartCat: (v) => { st.rep.cat = +v; render(); },
  fullscreen: () => {
    const on = !tg.isFullscreen;
    try { localStorage.setItem(FS_KEY, on ? '1' : '0'); } catch {}
    on ? tg.requestFullscreen() : tg.exitFullscreen();
  },
  city: (v) => { try { localStorage.setItem('city', v); } catch {} greet(D.user.name); },
  base: (v) => act(async () => { await call('settings', { base: v }); await load(); }),
};
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-a]');
  if (el && A[el.dataset.a]) {
    if (el.closest('#sheet') && el.dataset.a === 'editOp') closeSheet();
    haptic(HAP_OF[el.dataset.a]);
    A[el.dataset.a](el.dataset.v, el);
  }
});
document.addEventListener('input', (e) => {
  const k = e.target.dataset?.in;
  if (!k || !IN[k]) return;
  if (e.target.tagName === 'SELECT' || e.target.type === 'checkbox') haptic('select'); // фильтры и переключатели
  IN[k](e.target.value);
});

// Пока открыта клавиатура, нижняя панель прячется, иначе iOS поднимает её над клавиатурой
const typing = (el) => el.matches?.('input:not([type=checkbox]),select,textarea');
document.addEventListener('focusin', (e) => { if (typing(e.target)) document.body.classList.add('kb'); });
document.addEventListener('focusout', () => document.body.classList.remove('kb'));

// Имя хранится на сервере, а на телефоне — копия, чтобы поздороваться до загрузки данных. Пустое имя — без приветствия.
const NAME_KEY = 'name:' + (tg?.initDataUnsafe?.user?.id || '');
const savedName = () => { try { return localStorage.getItem(NAME_KEY) || ''; } catch { return ''; } };
const keepName = (v) => { try { localStorage.setItem(NAME_KEY, v); } catch {} };
function nameForm() {
  form('Имя профиля', [{ k: 'name', label: 'Как к вам обращаться при запуске (пусто — без приветствия)', type: 'text' }], { name: D.user.name || '' }, async (v) => {
    await call('settings', { name: v.name });
    keepName(v.name);
    if (v.name) greet(v.name);
  });
}
const start = () => load().catch((e) => { if (!document.body.classList.contains('out')) $('#main').innerHTML = `<p class="hint">${esc(e.message)}</p><button class="big" data-a="retry">Повторить</button>`; });
// графики грузятся отдельно и не задерживают запуск; пришли позже открытия отчёта — дорисовать
$('#chartjs')?.addEventListener('load', () => { if (D && st.tab === 'reports') render(); });
const known = savedName(), first = start();
if (known) greet(known, first);
first.then(() => {
  if (!D) return;
  const name = D.user.name || '';
  keepName(name);
  if (name && !known) greet(name); // первый запуск на этом устройстве: имя узнали только сейчас
});
