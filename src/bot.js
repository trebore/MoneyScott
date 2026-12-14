// Бот с одним «живым» сообщением: экраны меняются на месте, сообщения пользователя удаляются.
// Механики — как в мини-приложении: цифровая клавиатура, счета и статьи по частоте/сумме/комментарию.
import { parseEntry, matchCat, matchAcc, rankCats, catByNote, evalExpr, addPeriod } from '../public/lib.js';
import { hiOf } from '../public/greet.js';
import { QUOTES } from '../public/quotes.js';
import {
  tg, fmt, localDate, ensureUser, activeAccounts, catsByUsage, insertOp, getRates, conv, fixRub, loadHist, holdingsByAcc, withBalance, loginCode, logoutAll,
} from './worker.js';

const esc = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const KIND = { exp: '✏️ Расход', inc: '💵 Доход', tr: '🔁 Перевод' };
const SIGN = { exp: '−', inc: '+', tr: '' };
const SHOW_CATS = 10; // как в приложении
const NOTE = 500;     // предел комментария в приложении: длиннее там не сохранить
const b = (text, data) => ({ text, callback_data: data });
const rows = (items, n = 3) => items.reduce((r, x, i) => (i % n ? r[r.length - 1].push(x) : r.push([x]), r), []);
const MENU = [b('← Меню', 'h')];
const bar = (pct) => '▰'.repeat(Math.round(pct / 10)) + '▱'.repeat(10 - Math.round(pct / 10));
const app = (env, text) => ({ text, web_app: { url: env.APP_URL } });

const HELP = `<b>Как вводить</b>
Просто напишите: <b>2552 продукты лапша</b>
• <b>1000 бизнес кредит</b> — со счёта «Кредит…»
• <b>+1800 подработки</b> — доход
• <b>400 лапша</b> — статью угадаю по прошлым комментариям
• <b>вчера 350 кофе</b> — вчерашним днём
Или кнопками: ✏️ Расход → сумма → статья. Там же можно выбрать дату и завести новую статью.
Исправить запись: 📜 Лента → ✏️ с её номером.
Графики, портфель, настройка счетов, бюджетов, целей и платежей — в 📱 приложении.`;

// ---------- даты ----------
const DATE = /^\d{4}-\d\d-\d\d$/;
const ago = (date, n) => addPeriod(date, -n, 'd');
const dmy = (d) => d.split('-').reverse().join('.');
const dayName = (d, now) => (d === now ? 'Сегодня' : d === ago(now, 1) ? 'Вчера' : new Date(d + 'T00:00:00Z')
  .toLocaleDateString('ru-RU', { weekday: 'short', day: 'numeric', month: 'long', year: d.slice(0, 4) === now.slice(0, 4) ? undefined : 'numeric', timeZone: 'UTC' }));
// «вчера», «5.12», «05.12.2026»; без года — ближайшая прошедшая
function parseDate(text, now) {
  const word = { сегодня: 0, вчера: 1, позавчера: 2 }[text.toLowerCase()];
  if (word !== undefined) return ago(now, word);
  const m = /^(\d{1,2})[./-](\d{1,2})(?:[./-](\d{4}|\d{2}))?$/.exec(text);
  if (!m) return null;
  const at = (y) => `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  let d = at(m[3] ? m[3].padStart(4, '20') : now.slice(0, 4));
  if (!m[3] && d > now) d = at(now.slice(0, 4) - 1);
  return new Date(d + 'T00:00:00Z').toJSON()?.startsWith(d) ? d : null;
}
// период отчёта: d — день, m — месяц, y — год; off — сдвиг назад или вперёд
function range(mode, off, now) {
  if (mode === 'd') { const d = addPeriod(now, off, 'd'); return [d, d, dayName(d, now)]; }
  if (mode === 'y') { const y = +now.slice(0, 4) + off; return [`${y}-01-01`, `${y}-12-31`, `${y} год`]; }
  const from = addPeriod(now.slice(0, 8) + '01', off, 'm');
  return [from, ago(addPeriod(from, 1, 'm'), 1), new Date(from).toLocaleDateString('ru-RU', { month: 'long', year: 'numeric', timeZone: 'UTC' }).replace(' г.', '')];
}

// ---------- состояние ----------
async function load(env, uid) {
  const user = await ensureUser(env, uid);
  let ui = {};
  try { ui = JSON.parse(user.ui || '{}'); } catch {}
  return { user, ui };
}
// flash живёт один показ, в базу не пишем: в нём бывает код входа
const dump = (ui) => JSON.stringify({ ...ui, flash: undefined });
const store = (env, uid, ui) => env.DB.prepare('UPDATE users SET ui=? WHERE id=?').bind(dump(ui), uid).run();
// записать, только если состояние за это время никто не поменял
const swap = async (env, uid, old, ui) => (await env.DB.prepare('UPDATE users SET ui=? WHERE id=? AND ui IS ?').bind(dump(ui), uid, old).run()).meta.changes > 0;
const KEEP = ['mid', 'off', 'rk', 'rm', 'flash'];
const reset = (ui, s = 'home') => {
  for (const k of Object.keys(ui)) if (!KEEP.includes(k)) delete ui[k];
  ui.s = s;
};
const entering = (ui) => ui.s === 'entry' || ui.s === 'tr';

// Показать экран: правим «живое» сообщение, а если нельзя (или нужно опустить вниз) — шлём новое и удаляем старое
async function show(env, chat, ui, { text, kb }, fresh) {
  const body = { chat_id: chat, text, parse_mode: 'HTML', reply_markup: { inline_keyboard: kb }, link_preview_options: { is_disabled: true } };
  if (!fresh && ui.mid) {
    const r = await tg(env, 'editMessageText', { ...body, message_id: ui.mid });
    if (r.ok || r.error_code === 429 || /not modified/.test(r.description || '')) return; // 429 — слишком часто, новое сообщение тоже не примут
  }
  const r = await tg(env, 'sendMessage', body);
  if (!r.ok) return;
  if (ui.mid && ui.mid !== r.result.message_id) await tg(env, 'deleteMessage', { chat_id: chat, message_id: ui.mid });
  ui.mid = r.result.message_id;
}
// необязательный запрос: идёт параллельно с работой, сбой не мешает
const side = (env, method, body) => tg(env, method, body).catch((e) => console.log(method, e.message));

// ---------- входящие ----------
export async function onMessage(env, msg) {
  const uid = msg.from.id, chat = msg.chat.id, text = msg.text.trim();
  if (chat !== uid) { // в группе счета и суммы увидели бы все
    if (text.startsWith('/')) await tg(env, 'sendMessage', { chat_id: chat, text: 'Я работаю только в личном чате' });
    return;
  }
  const del = side(env, 'deleteMessage', { chat_id: chat, message_id: msg.message_id }); // в чате остаётся только сообщение бота
  const { user, ui } = await load(env, uid);
  ui.flash = ''; delete ui.last;
  const [, cmd, arg] = /^\/(\w+)(?:@\w+)?\s*(.*)$/s.exec(text) || [];
  if (cmd === 'login' || (cmd === 'start' && arg === 'login')) {
    reset(ui);
    ui.flash = `🔑 Код для входа в браузере (нажмите, чтобы скопировать):\n<code>${(await loginCode(env, uid)).replace(/^.{5}/, '$& ')}</code>\nДействует 5 минут. Никому его не сообщайте: с ним видны все ваши финансы.\nВыйти на всех устройствах: /logout`;
  } else if (cmd === 'logout') { await logoutAll(env, uid); reset(ui); ui.flash = '🔒 Вход в браузере закрыт на всех устройствах'; }
  else if (cmd === 'start' || cmd === 'menu') { reset(ui); ui.flash = hello(user); }
  else if (cmd === 'help') { reset(ui); ui.flash = HELP; }
  else if (cmd === 'find') { reset(ui, 'find'); ui.q = arg.slice(0, 100); }
  else if (SCREEN_CMD[cmd]) { reset(ui, SCREEN_CMD[cmd]); ui.off = 0; }
  else await onText(env, uid, user, ui, text, msg.date && msg.date * 1000 + (msg.message_id % 1000));
  // состояние сохраняем и при сбое Telegram: иначе осталась бы набранная сумма уже записанной операции
  try { await show(env, chat, ui, await screen(env, uid, user, ui), true); } finally { await store(env, uid, ui); await del; }
}
const SCREEN_CMD = { balance: 'accs', today: 'today', budget: 'bud' };

// приветствие, как в приложении: только если указано имя
function hello(user) {
  if (!user.name) return '';
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: user.tz, hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
  const list = QUOTES.filter((q) => !/[«→]/.test(q)); // подсказки с названиями кнопок — про приложение
  return `<b>${hiOf(hour)}, ${esc(user.name)}!</b>\n<i>${esc(list[Math.floor(Math.random() * list.length)])}</i>`;
}

export async function onCallback(env, q, n = 0) { // n — порядковый номер события у Telegram
  const uid = q.from.id, chat = q.message.chat.id, mid = q.message.message_id;
  const ack = side(env, 'answerCallbackQuery', { callback_query_id: q.id });
  if (chat !== uid) return ack;
  const { user, ui } = await load(env, uid);
  const [c, a] = (q.data || '').split(':');
  if (c === 'k' && ui.mid === mid) { await typeKey(env, uid, user, ui, a, n); await settle(env, uid, chat); return ack; }
  // двойное нажатие приходит двумя запросами: записывает тот, кто первым пометил состояние (пробел не портит JSON),
  // а опоздавший не должен стирать с экрана «✅ записано»
  if (c === 'c' || c === 'tr') {
    if (ui.s !== (c === 'c' ? 'entry' : 'tr')) return ack;
    const r = await env.DB.prepare("UPDATE users SET ui=ui||' ' WHERE id=? AND ui=?").bind(uid, user.ui).run();
    if (!r.meta.changes) return ack;
  }
  // нажали кнопку в другом (старом) сообщении — делаем живым его, прежнее удаляем
  if (ui.mid !== mid) {
    if (ui.mid) await tg(env, 'deleteMessage', { chat_id: chat, message_id: ui.mid });
    ui.mid = mid;
  }
  ui.flash = '';
  delete ui.last; // «Отменить» живёт до следующего действия
  await action(env, uid, user, ui, c, a);
  try { await show(env, chat, ui, await screen(env, uid, user, ui)); } finally { await store(env, uid, ui); await ack; }
}

// Быстрый набор: цифры приходят одновременно и не по порядку. Каждая добавляется к последнему состоянию, иначе они
// затирали бы друг друга, а сумма собирается заново по номерам нажатий. from — сумма до последних десяти нажатий.
async function typeKey(env, uid, user, ui, k, n) {
  for (let i = 0; i < 10 && entering(ui); i++) {
    const t = (ui.keys ||= { from: ui.expr || '', list: [] });
    t.list = [...t.list, [n, k]].sort((p, q) => p[0] - q[0]);
    const replay = (from, list) => { ui.expr = from; for (const [, x] of list) key(ui, x); return ui.expr; };
    if (t.list.length > 10) t.from = replay(t.from, t.list.splice(0, 1));
    replay(t.from, t.list);
    if (await swap(env, uid, user.ui, ui)) return;
    ({ user, ui } = await load(env, uid));
  }
}
// Показать последнее состояние; если за время показа набрали ещё — показать снова, чтобы на экране не осталось старое
async function settle(env, uid, chat) {
  for (let i = 0; i < 3; i++) {
    const { user, ui } = await load(env, uid), { mid } = ui;
    await show(env, chat, ui, await screen(env, uid, user, ui));
    if (ui.mid !== mid) await swap(env, uid, user.ui, ui);
    if ((await load(env, uid)).user.ui === user.ui) return;
  }
}

async function onText(env, uid, user, ui, text, created) {
  if (await answer(env, uid, user, ui, text)) return;
  const now = localDate(user.tz), past = /^(вчера|позавчера)\s+(.+)$/is.exec(text);
  const e = parseEntry(past ? past[2] : text), was = entering(ui);
  if (!e) {
    if (was) { ui.note = text.slice(0, NOTE); return; } // слова без суммы во время ввода — комментарий
    reset(ui); ui.flash = '🤔 Не понял. Пример: <b>2552 продукты лапша</b>\n/help — подсказка'; return;
  }
  const date = past ? parseDate(past[1], now) : was ? ui.date : undefined;
  if (ui.s === 'tr') { ui.expr = String(e.amt / 100); delete ui.keys; ui.date = date; if (e.rest) ui.note = e.rest.slice(0, NOTE); return; }
  const kind = ui.s === 'entry' && ui.kind === 'inc' ? 'inc' : e.kind;
  const cats = await catsByUsage(env, uid, kind), accs = await activeAccounts(env, uid);
  if (!accs.length) { reset(ui); ui.flash = 'Нет счетов — добавьте в 📱 приложении'; return; }
  const mc = matchCat(e.rest, cats);
  let note = mc ? mc.rest : e.rest;
  let acc = accs.find((a) => a.id === (was && ui.acc)) || accs.find((a) => a.id === user.last_acc) || accs[0];
  const ma = matchAcc(note, accs);
  if (ma) ({ acc, rest: note } = ma);
  note = note.slice(0, NOTE);
  let cat = mc?.cat.id, by = '';
  if (!cat && note) {
    const hit = catByNote(await loadHist(env, uid, kind), note);
    if (hit && cats.some((c) => c.id === hit.cat)) { cat = hit.cat; by = '🧠 по комментарию\n'; }
  }
  if (cat) return saveOp(env, uid, user, ui, { kind, acc: acc.id, amt: e.amt, cat, note, date, created }, by);
  // статью не поняли — открываем ввод с уже набранной суммой и подсказками статей
  reset(ui, 'entry');
  Object.assign(ui, { kind, acc: acc.id, expr: String(e.amt / 100), note, date });
}

// Бот попросил что-то написать — это ответ на его вопрос. false — похоже на новую запись («350 кофе»), её разберёт onText.
async function answer(env, uid, user, ui, text) {
  const ask = ui.s === 'op' ? ui.sub : ui.pick, e = parseEntry(text), isOp = !!e?.rest;
  if (ui.s === 'find' && !ui.q) { ui.q = text.slice(0, 100); return true; }
  if (ask === 'date') {
    const d = parseDate(text, localDate(user.tz));
    if (!d && isOp) { delete ui.pick; return false; }
    if (!d) ui.flash = '🤔 Не понял дату. Пример: <b>05.12</b>';
    else await setDate(env, uid, ui, d);
    return true;
  }
  if (ask === 'cat' && ui.s === 'entry') {
    delete ui.pick;
    if (e) return false;
    ui.newCat = await addCat(env, uid, ui.kind, text);
    return true;
  }
  if (ui.s !== 'op') return false;
  if (ask === 'note') { await patchOp(env, uid, ui, { note: text.slice(0, NOTE) }); return true; }
  if (ask !== 'amt' && ask !== 'to_amt') return false;
  if (isOp) return false;
  if (e) await patchOp(env, uid, ui, { [ask]: e.amt }); else ui.flash = '🤔 Нужна сумма, например <b>350</b>';
  return true;
}

// «🎣 Рыбалка» или просто «Рыбалка». Такая уже есть — берём её, даже из архива.
async function addCat(env, uid, kind, text) {
  const m = /^(\p{Extended_Pictographic}\S*)\s+(.+)$/su.exec(text), name = (m ? m[2] : text).slice(0, 40).trim();
  const { results } = await env.DB.prepare('SELECT id, name FROM cats WHERE uid=? AND kind=?').bind(uid, kind).all();
  const old = results.find((c) => c.name.toLowerCase() === name.toLowerCase());
  if (old) { await env.DB.prepare('UPDATE cats SET archived=0 WHERE id=?').bind(old.id).run(); return old.id; }
  return (await env.DB.prepare('INSERT INTO cats(uid,name,kind,icon) VALUES (?,?,?,?) RETURNING id').bind(uid, name, kind, m ? m[1] : '•').first()).id;
}

async function saveOp(env, uid, user, ui, o, prefix = '') {
  const id = await insertOp(env, uid, { ...o, date: o.date || localDate(user.tz) });
  const op = await opById(env, uid, id);
  reset(ui);
  ui.last = id;
  ui.flash = '✅ ' + prefix + (op.date === localDate(user.tz) ? '' : `📅 ${dmy(op.date)}\n`) + opLine(op) + (await balLine(env, op));
}

// Правка записи; у перевода «зачислено» пересчитывается вслед за суммой и счетами
async function patchOp(env, uid, ui, p) {
  const o = await own(env, 'ops', ui.op, uid);
  delete ui.sub;
  if (!o) return;
  const n = { ...o, ...p };
  if (o.kind === 'tr' && !('to_amt' in p) && ('amt' in p || 'acc' in p || 'to_acc' in p)) {
    const from = await own(env, 'accounts', n.acc, uid), to = await own(env, 'accounts', n.to_acc, uid);
    n.to_amt = from.cur === to.cur ? n.amt
      : Math.round('amt' in p ? (o.to_amt * n.amt) / o.amt : conv(n.amt, from.cur, to.cur, await getRates(env)));
  }
  if (o.kind === 'tr' && (n.acc === n.to_acc || !(n.to_amt > 0))) { ui.flash = '⚠️ Нужны два разных счёта и сумма больше нуля'; return; }
  const rub = n.amt === o.amt && n.acc === o.acc ? o.rub : null; // как в приложении: новая сумма — новый курс
  await env.DB.prepare('UPDATE ops SET date=?, acc=?, amt=?, cat=?, to_acc=?, to_amt=?, note=?, rub=? WHERE id=? AND uid=?')
    .bind(n.date, n.acc, n.amt, n.cat, n.to_acc, n.to_amt, n.note, rub, o.id, uid).run();
  if (rub == null) await fixRub(env);
  ui.flash = '✅ Исправлено';
}
async function setDate(env, uid, ui, date) {
  if (ui.s === 'op') return patchOp(env, uid, ui, { date });
  ui.date = date; delete ui.pick;
}

// ---------- кнопки ----------
function key(ui, k) {
  const e = ui.expr || '';
  if (k === 'b') ui.expr = e.slice(0, -1);
  else if (k === 'd') { if (!e.includes('.')) ui.expr = (e || '0') + '.'; }
  else if (!/\.\d\d$/.test(e) && e.replace('.', '').length < 12) ui.expr = e === '0' ? k : e + k;
}
const amountOf = (ui) => { const v = evalExpr(ui.expr || ''); return v > 0 ? Math.round(v * 100) : 0; };
const own = (env, table, id, uid) => env.DB.prepare(`SELECT * FROM ${table} WHERE id=? AND uid=?`).bind(Number(id), uid).first();

async function action(env, uid, user, ui, c, a) {
  switch (c) {
    case 'h': reset(ui); return;
    case 's': reset(ui, a); ui.off = 0; ui.rk = 'exp'; ui.rm = 'm'; return;
    case 'e': reset(ui, a === 'tr' ? 'tr' : 'entry'); ui.kind = a; return;
    case 'k': if (entering(ui)) { key(ui, a); delete ui.keys; } return;
    case 'more': ui.all = !ui.all; return;
    case 'pa': ui.pick = a === 'x' ? undefined : a; return;
    case 'sd': if (DATE.test(a)) await setDate(env, uid, ui, a); return;
    case 'sa': {
      if (!(await own(env, 'accounts', a, uid))) return;
      if (ui.pick === 'to') ui.to = Number(a); else { ui.acc = Number(a); if (ui.to === ui.acc) delete ui.to; }
      delete ui.pick; return;
    }
    case 'c': { // выбрали статью — записываем
      const amt = amountOf(ui), cat = await own(env, 'cats', a, uid);
      if (!amt) { ui.flash = '⚠️ Сначала наберите сумму'; return; }
      if (cat?.kind !== ui.kind || !(await own(env, 'accounts', ui.acc, uid))) return;
      return saveOp(env, uid, user, ui, { kind: ui.kind, acc: ui.acc, amt, cat: cat.id, note: ui.note, date: ui.date });
    }
    case 'tr': {
      const amt = amountOf(ui), from = await own(env, 'accounts', ui.acc, uid), to = await own(env, 'accounts', ui.to, uid);
      const toAmt = from && to && (from.cur === to.cur ? amt : Math.round(conv(amt, from.cur, to.cur, await getRates(env))));
      if (!toAmt || from.id === to.id) { ui.flash = '⚠️ Нужны сумма и оба счёта'; return; }
      return saveOp(env, uid, user, ui, { kind: 'tr', acc: from.id, amt, to_acc: to.id, to_amt: toAmt, note: ui.note, date: ui.date });
    }
    case 'u': case 'od': { // отменить только что записанное / удалить из ленты
      const o = await opById(env, uid, a || ui.op);
      reset(ui, c === 'u' ? 'home' : 'today');
      if (!o) return;
      if (c === 'od') ui.day = o.date;
      await env.DB.prepare('DELETE FROM ops WHERE id=? AND uid=?').bind(o.id, uid).run();
      ui.flash = (c === 'u' ? '↩️ Отменено: ' : '🗑 Удалено: ') + opLine(o);
      return;
    }
    case 'op': reset(ui, 'op'); ui.op = Number(a); return;
    case 'os': ui.sub = a; return;
    case 'oa': case 'ot': if (await own(env, 'accounts', a, uid)) await patchOp(env, uid, ui, { [c === 'oa' ? 'acc' : 'to_acc']: Number(a) }); return;
    case 'oc': {
      const o = await own(env, 'ops', ui.op, uid), cat = await own(env, 'cats', a, uid);
      if (o && cat?.kind === o.kind) await patchOp(env, uid, ui, { cat: cat.id });
      return;
    }
    case 'on': await patchOp(env, uid, ui, { note: '' }); return;
    case 'd': reset(ui, 'today'); if (DATE.test(a)) ui.day = a; return;
    case 'fq': reset(ui, 'find'); return;
    case 'ro': ui.off = (ui.off || 0) + Number(a); delete ui.cat; return;
    case 'rk': ui.rk = ui.rk === 'inc' ? 'exp' : 'inc'; delete ui.cat; return;
    case 'rm': ui.rm = a; ui.off = 0; delete ui.cat; return;
    case 'rc': ui.cat = Number(a) || undefined; return;
    default: reset(ui); // кнопка из старой версии бота
  }
}

// ---------- данные для экранов ----------
async function accounts(env, uid) {
  const all = await withBalance(env, uid);
  const hold = await holdingsByAcc(env, uid);
  for (const a of all) { a.hold = hold[a.id] || 0; a.bal = a.cash + a.hold; }
  return all;
}
// как в приложении: по частоте за 90 дней для этого типа; для переводов — плюс непустые архивные
async function accsByUse(env, uid, kind, all) {
  const { results } = await env.DB.prepare(`SELECT acc, COUNT(*) n FROM ops WHERE uid=? AND kind=? AND date>=date('now','-90 day') GROUP BY acc`).bind(uid, kind).all();
  const n = Object.fromEntries(results.map((r) => [r.acc, r.n]));
  const list = all.filter((a) => !a.archived).sort((p, q) => (n[q.id] || 0) - (n[p.id] || 0) || p.sort - q.sort);
  if (kind === 'tr') list.push(...all.filter((a) => a.archived && Math.round(a.cash) !== 0));
  return list;
}

// Операции вместе с именами счетов и статей — одним запросом: на бесплатном Cloudflare их не больше 50 за раз
const findOps = async (env, uid, tail, ...args) => (await env.DB.prepare(
  `SELECT o.*, a.name an, a.cur, c.name cn, c.icon, t.name tn, t.cur tcur FROM ops o JOIN accounts a ON a.id=o.acc
   LEFT JOIN cats c ON c.id=o.cat LEFT JOIN accounts t ON t.id=o.to_acc WHERE o.uid=? ${tail}`).bind(uid, ...args).all()).results;
const opById = async (env, uid, id) => (await findOps(env, uid, 'AND o.id=?', Number(id)))[0];

const opLine = (o) => (o.kind === 'tr'
  ? `🔁 ${esc(o.an)} → ${esc(o.tn)}  <b>${fmt(o.amt, o.cur)}</b>${o.tcur !== o.cur ? ` → ${fmt(o.to_amt, o.tcur)}` : ''}`
  : `${esc(o.icon)} ${esc(o.cn || '?')}  <b>${SIGN[o.kind]}${fmt(o.amt, o.cur)}</b> · ${esc(o.an)}`) + (o.note ? `\n💬 ${esc(o.note)}` : '');
const balLine = async (env, o) => `\n<i>Остаток ${esc(o.an)}: ${fmt((await withBalance(env, o.uid)).find((a) => a.id === o.acc).cash, o.cur)}</i>`;

// Сколько строк влезет в сообщение: Telegram не примет текст длиннее 4096 знаков, и экран не показался бы вовсе
const fit = (lines) => { let len = 0, n = 0; while (n < lines.length && (len += lines[n].length + 2) < 3300) n++; return n; };
const joined = (lines, sep = '\n') => { const n = fit(lines); return lines.slice(0, n).join(sep) + (n < lines.length ? `\n<i>…и ещё ${lines.length - n} — в 📱 приложении</i>` : ''); };
// Нумерованный список записей и кнопки правки с теми же номерами
function opList(ops, dated) {
  const all = ops.slice(0, 25).map((o, i) => `${i + 1}. ${dated ? dmy(o.date).slice(0, dated) + ' ' : ''}${opLine(o)}`), n = fit(all);
  return {
    text: all.slice(0, n).join('\n') + (ops.length > n ? `\n<i>…и ещё ${ops.length - n} — в 📱 ленте</i>` : ''),
    kb: rows(ops.slice(0, n).map((o, i) => b(`✏️ ${i + 1}`, 'op:' + o.id)), 5),
  };
}

const numpad = [
  [b('1', 'k:1'), b('2', 'k:2'), b('3', 'k:3')],
  [b('4', 'k:4'), b('5', 'k:5'), b('6', 'k:6')],
  [b('7', 'k:7'), b('8', 'k:8'), b('9', 'k:9')],
  [b(',', 'k:d'), b('0', 'k:0'), b('⌫', 'k:b')],
];
const shownAmt = (ui, cur) => {
  if (!ui.expr) return '—';
  const [i, f] = ui.expr.split('.');
  return `${Number(i || 0).toLocaleString('ru-RU')}${f !== undefined ? ',' + f : ''} ${{ RUB: '₽', KZT: '₸', USD: '$', EUR: '€', GBP: '£' }[cur] || cur}`;
};

// ---------- экраны ----------
async function screen(env, uid, user, ui) {
  const S = { home, entry, tr: transfer, accs: accsScreen, today: feedScreen, find: findScreen, op: opScreen, rep: report, bud: budgetScreen, recur: recurScreen, goals: goalsScreen };
  const r = await (S[ui.s] || home)(env, uid, user, ui);
  return ui.flash ? { ...r, text: ui.flash + '\n\n' + r.text } : r;
}

async function home(env, uid, user, ui) {
  const accs = await accounts(env, uid), rates = await getRates(env);
  const total = accs.filter((a) => !a.archived || a.in_total).reduce((s, a) => s + conv(a.bal, a.cur, user.base, rates), 0);
  const { results } = await env.DB.prepare(
    `SELECT a.cur, SUM(o.amt) s FROM ops o JOIN accounts a ON a.id=o.acc WHERE o.uid=? AND o.kind='exp' AND o.date=? GROUP BY a.cur`).bind(uid, localDate(user.tz)).all();
  const spent = results.map((r) => fmt(r.s, r.cur)).join(' · ') || 'ничего';
  return {
    text: `<b>💰 Всего ≈ ${fmt(total, user.base)}</b>\nСегодня потрачено: ${spent}\n\n<i>Напишите «2552 лапша» или выберите действие</i>`,
    kb: [
      ...(ui.last ? [[b('↩️ Отменить', 'u:' + ui.last), b('✏️ Изменить', 'op:' + ui.last)]] : []),
      [b('✏️ Расход', 'e:exp'), b('💵 Доход', 'e:inc'), b('🔁 Перевод', 'e:tr')],
      [b('📜 Лента', 's:today'), b('💳 Счета', 's:accs'), b('📊 Отчёт', 's:rep')],
      [b('💼 Бюджет', 's:bud'), b('🔔 Платежи', 's:recur'), b('🎯 Цели', 's:goals')],
      [app(env, '📱 Открыть приложение')],
    ],
  };
}

// выбор счёта (откуда / куда)
const pickScreen = (title, list) => ({
  text: `<b>${title}</b>`,
  kb: [...rows(list.map((a) => b(`${a.archived ? '🗄 ' : ''}${a.name} · ${fmt(a.cash, a.cur)}`, 'sa:' + a.id)), 2), [b('← Назад', 'pa:x')]],
});
// выбор даты: последние дни кнопками, остальное — текстом
const dateKb = (user, back) => {
  const now = localDate(user.tz);
  return [...rows([0, 1, 2, 3, 4, 5].map((n) => b(dayName(ago(now, n), now), 'sd:' + ago(now, n))), 2), [b('← Назад', back)]];
};
const DATE_HINT = '<i>Выберите день или напишите дату: 05.12</i>';

// счёт по умолчанию — как в приложении: последний использованный
const defAcc = (user, order) => (order.some((a) => a.id === user.last_acc) ? user.last_acc : order[0]?.id);

async function entry(env, uid, user, ui) {
  const kind = ui.kind || 'exp', accs = await accounts(env, uid), order = await accsByUse(env, uid, kind, accs);
  if (!order.some((a) => a.id === ui.acc)) ui.acc = defAcc(user, order);
  const acc = accs.find((a) => a.id === ui.acc);
  if (!acc) return { text: 'Нет счетов — добавьте в 📱 приложении', kb: [MENU] };
  if (ui.pick === 'date') return { text: `<b>📅 Дата</b>\n${DATE_HINT}`, kb: dateKb(user, 'pa:x') };
  if (ui.pick === 'cat') return { text: `<b>＋ Новая статья: ${kind === 'inc' ? 'доходы' : 'расходы'}</b>\n<i>Напишите название, можно со значком: 🎣 Рыбалка</i>`, kb: [[b('← Назад', 'pa:x')]] };
  if (ui.pick) return pickScreen(kind === 'inc' ? 'Счёт зачисления' : 'Счёт списания', order);
  const amt = amountOf(ui), rates = await getRates(env), now = localDate(user.tz);
  const ranked = rankCats(await catsByUsage(env, uid, kind), await loadHist(env, uid, kind),
    { acc: acc.id, v: amt ? conv(amt, acc.cur, 'RUB', rates) : 0, note: ui.note, today: now })
    .sort((p, q) => (q.id === ui.newCat) - (p.id === ui.newCat)); // только что созданная — первой
  const shown = ui.all ? ranked : ranked.slice(0, SHOW_CATS);
  const catBtns = shown.map((c) => b(`${c.icon} ${c.name}`, 'c:' + c.id));
  if (ranked.length > SHOW_CATS) catBtns.push(b(ui.all ? '▴ Свернуть' : `▾ Ещё ${ranked.length - SHOW_CATS}`, 'more'));
  catBtns.push(b('＋ Новая', 'pa:cat'));
  const text = `<b>${KIND[kind]}</b> · 💳 ${esc(acc.name)} (${fmt(acc.cash, acc.cur)})\n\nСумма: <b>${shownAmt(ui, acc.cur)}</b>` +
    (ui.note ? `\n💬 ${esc(ui.note)}` : '') +
    `\n\n<i>${amt ? 'Выберите статью ↓' : 'Наберите сумму кнопками или сообщением.'} Комментарий — просто напишите словами.</i>`;
  return { text, kb: [...numpad, [b(`💳 ${acc.name} ▾`, 'pa:from'), b(`📅 ${dayName(ui.date || now, now)} ▾`, 'pa:date')], ...rows(catBtns), MENU] };
}

async function transfer(env, uid, user, ui) {
  const accs = await accounts(env, uid), order = await accsByUse(env, uid, 'tr', accs), now = localDate(user.tz);
  if (!accs.some((a) => a.id === ui.acc)) ui.acc = defAcc(user, order);
  if (ui.pick === 'date') return { text: `<b>📅 Дата</b>\n${DATE_HINT}`, kb: dateKb(user, 'pa:x') };
  if (ui.pick === 'from') return pickScreen('Откуда перевести', order);
  if (ui.pick === 'to') return pickScreen('Куда зачислить', accs.filter((a) => !a.archived && a.id !== ui.acc));
  const from = accs.find((a) => a.id === ui.acc), to = accs.find((a) => a.id === ui.to), amt = amountOf(ui);
  if (!from) return { text: 'Нет счетов — добавьте в 📱 приложении', kb: [MENU] };
  const diff = to && to.cur !== from.cur;
  const toAmt = diff && amt ? conv(amt, from.cur, to.cur, await getRates(env)) : 0;
  const text = `<b>🔁 Перевод</b>\nОткуда: 💳 ${esc(from.name)} (${fmt(from.cash, from.cur)})\nКуда: ${to ? `🏦 ${esc(to.name)} (${fmt(to.cash, to.cur)})` : '— выберите'}\n\nСумма: <b>${shownAmt(ui, from.cur)}</b>` +
    (toAmt ? `\nЗачислится ≈ <b>${fmt(toAmt, to.cur)}</b> по курсу ЦБ <i>(точную сумму можно поправить после записи: ✏️ Изменить)</i>` : '') +
    (ui.note ? `\n💬 ${esc(ui.note)}` : '');
  return {
    text,
    kb: [...numpad, [b('💳 Откуда ▾', 'pa:from'), b('🏦 Куда ▾', 'pa:to')], [b(`📅 ${dayName(ui.date || now, now)} ▾`, 'pa:date')], ...(amt && to ? [[b('✅ Перевести', 'tr')]] : []), MENU],
  };
}

async function accsScreen(env, uid, user) {
  const accs = (await accounts(env, uid)).filter((a) => !a.archived || a.in_total), rates = await getRates(env);
  const total = accs.reduce((s, a) => s + conv(a.bal, a.cur, user.base, rates), 0);
  const lines = accs.map((a) => `${a.archived ? '🗄' : '💳'} ${esc(a.name)} — <b>${fmt(a.bal, a.cur)}</b>` +
    (a.hold ? `\n      📈 бумаги ${fmt(a.hold, a.cur)} · деньги ${fmt(a.cash, a.cur)}` : ''));
  return { text: `<b>💳 Счета</b>\n\n${joined(lines)}\n\n<b>Всего ≈ ${fmt(total, user.base)}</b>`, kb: [[b('🔁 Перевод', 'e:tr')], MENU] };
}

async function feedScreen(env, uid, user, ui) {
  const now = localDate(user.tz), day = ui.day || now;
  const ops = await findOps(env, uid, 'AND o.date=? ORDER BY o.id DESC', day);
  const near = await env.DB.prepare('SELECT MAX(CASE WHEN date<? THEN date END) prev, MIN(CASE WHEN date>? THEN date END) next FROM ops WHERE uid=?').bind(day, day, uid).first();
  const next = near.next || (day < now ? now : null);
  const sums = (kind) => { const s = {}; for (const o of ops) if (o.kind === kind) s[o.cur] = (s[o.cur] || 0) + o.amt; return Object.entries(s).map(([c, v]) => fmt(v, c)).join(' · '); };
  const exp = sums('exp'), inc = sums('inc'), list = opList(ops);
  return {
    text: `<b>📜 ${dayName(day, now)}</b>${exp ? `\nпотрачено ${exp}` : ''}${inc ? `\nполучено ${inc}` : ''}\n\n${list.text || 'Записей нет'}`,
    kb: [...list.kb,
      [...(near.prev ? [b(`‹ ${dayName(near.prev, now)}`, 'd:' + near.prev)] : []), ...(next ? [b(`${dayName(next, now)} ›`, 'd:' + next)] : [])],
      [b('🔎 Поиск', 'fq'), b('✏️ Расход', 'e:exp')], MENU].filter((r) => r.length),
  };
}

async function findScreen(env, uid, user, ui) {
  if (!ui.q) return { text: '<b>🔎 Поиск</b>\n<i>Напишите, что искать: комментарий, статью, счёт или сумму</i>', kb: [[b('← Лента', 's:today')]] };
  const q = ui.q.toLowerCase(), all = await findOps(env, uid, 'ORDER BY o.date DESC, o.id DESC'); // без учёта регистра SQLite ищет только латиницу
  const ops = all.filter((o) => [o.note, o.cn, o.an, o.tn, String(o.amt / 100)].some((s) => s?.toLowerCase().includes(q))), list = opList(ops, 10);
  return { text: `<b>🔎 ${esc(ui.q)}</b> · найдено ${ops.length}\n\n${list.text || 'Ничего не найдено'}`, kb: [...list.kb, [b('🔎 Новый поиск', 'fq'), b('📜 Лента', 's:today')], MENU] };
}

async function opScreen(env, uid, user, ui) {
  const o = await opById(env, uid, ui.op);
  if (!o) { reset(ui); return home(env, uid, user, ui); }
  const tr = o.kind === 'tr', back = [b('← Назад', 'os:')];
  const text = `<b>Запись от ${dmy(o.date)}</b>\n${opLine(o)}${await balLine(env, o)}`;
  const ask = (s) => `${text}\n\n<b>${s}</b>`;
  switch (ui.sub) {
    case 'acc': return { text, kb: [...rows((await accsByUse(env, uid, o.kind, await accounts(env, uid))).filter((a) => a.id !== o.to_acc).map((a) => b(a.name, 'oa:' + a.id)), 2), back] };
    case 'to': return { text, kb: [...rows((await activeAccounts(env, uid)).filter((a) => a.id !== o.acc).map((a) => b(a.name, 'ot:' + a.id)), 2), back] };
    case 'cat': return { text, kb: [...rows((await catsByUsage(env, uid, o.kind)).map((c) => b(`${c.icon} ${c.name}`, 'oc:' + c.id))), back] };
    case 'date': return { text: `${text}\n\n${DATE_HINT}`, kb: dateKb(user, 'os:') };
    case 'amt': return { text: ask(`Напишите новую сумму, ${o.cur}`), kb: [back] };
    case 'to_amt': return { text: ask(`Напишите, сколько зачислено, ${o.tcur}`), kb: [back] };
    case 'note': return { text: ask('Напишите новый комментарий'), kb: [...(o.note ? [[b('Убрать комментарий', 'on')]] : []), back] };
    default: return {
      text,
      kb: [
        [b('💰 Сумма', 'os:amt'), ...(tr && o.tcur !== o.cur ? [b('🏦 Зачислено', 'os:to_amt')] : []), b('📅 Дата', 'os:date')],
        tr ? [b('💳 Откуда', 'os:acc'), b('🏦 Куда', 'os:to')] : [b('💳 Счёт', 'os:acc'), b('🏷 Статья', 'os:cat')],
        [b('💬 Комментарий', 'os:note'), b('🗑 Удалить', 'od')],
        [b('← Лента', 'd:' + o.date), MENU[0]],
      ],
    };
  }
}

// Суммы по статьям за период в валюте итогов
async function byCat(env, uid, user, kind, from, to) {
  const { results } = await env.DB.prepare(
    `SELECT o.cat, o.amt, o.rub, a.cur, c.name, c.icon FROM ops o JOIN accounts a ON a.id=o.acc LEFT JOIN cats c ON c.id=o.cat
     WHERE o.uid=? AND o.kind=? AND o.date BETWEEN ? AND ?`).bind(uid, kind, from, to).all();
  const rates = await getRates(env), by = {};
  for (const r of results) (by[r.cat] ||= { id: r.cat, name: r.name, icon: r.icon, v: 0 }).v += r.rub != null ? conv(r.rub, 'RUB', user.base, rates) : conv(r.amt, r.cur, user.base, rates);
  return { by, rates };
}

async function report(env, uid, user, ui) {
  const now = localDate(user.tz), mode = ui.rm || 'm', kind = ui.rk || 'exp', [from, to, title] = range(mode, ui.off || 0, now);
  const top = Object.values((await byCat(env, uid, user, kind, from, to)).by).sort((p, q) => q.v - p.v);
  const cat = top.find((c) => c.id === ui.cat);
  if (cat) {
    const list = opList(await findOps(env, uid, 'AND o.kind=? AND o.cat=? AND o.date BETWEEN ? AND ? ORDER BY o.date DESC, o.id DESC', kind, cat.id, from, to), mode === 'd' ? 0 : 5);
    return { text: `<b>${esc(cat.icon)} ${esc(cat.name)} · ${title}</b>\nВсего: <b>${fmt(cat.v, user.base)}</b>\n\n${list.text}`, kb: [...list.kb, [b('← Отчёт', 'rc:'), MENU[0]]] };
  }
  const total = top.reduce((s, c) => s + c.v, 0), end = to < now ? to : now;
  const days = Math.max(1, (Date.parse(end) - Date.parse(from)) / 864e5 + 1);
  const lines = top.slice(0, 10).map((c) => {
    const pct = total ? (c.v / total) * 100 : 0;
    return `${esc(c.icon)} ${esc(c.name)} — <b>${fmt(c.v, user.base)}</b> · ${Math.round(pct)}%\n${bar(pct)}`;
  });
  return {
    text: `<b>📊 ${kind === 'exp' ? 'Расходы' : 'Доходы'} · ${title}</b>\n` + (top.length
      ? `Всего: <b>${fmt(total, user.base)}</b>${mode === 'd' ? '' : ` · ~${fmt(total / days, user.base)} в день`}\n\n${lines.join('\n')}${top.length > 10 ? `\n<i>…и ещё ${top.length - 10}</i>` : ''}\n\n<i>Нажмите на статью, чтобы увидеть записи</i>`
      : '\nОпераций нет'),
    kb: [[b('‹', 'ro:-1'), b(kind === 'exp' ? '→ Доходы' : '→ Расходы', 'rk'), b('›', 'ro:1')],
      [['d', 'День'], ['m', 'Месяц'], ['y', 'Год']].map(([m, l]) => b((m === mode ? '• ' : '') + l, 'rm:' + m)),
      ...rows(top.slice(0, 9).map((c) => b(`${c.icon} ${c.name}`, 'rc:' + c.id))),
      [b('💼 Бюджет', 's:bud'), app(env, '📱 Графики')], MENU],
  };
}

async function budgetScreen(env, uid, user, ui) {
  const { results } = await env.DB.prepare('SELECT b.*, c.name, c.icon FROM budgets b JOIN cats c ON c.id=b.cat WHERE b.uid=? ORDER BY b.id').bind(uid).all();
  if (!results.length) return { text: '<b>💼 Бюджет</b>\n\nЛимитов пока нет — добавьте в 📱 приложении: «Отчёты» → «Бюджет»', kb: [[app(env, '📱 Открыть приложение')], MENU] };
  const now = localDate(user.tz), [from, to, title] = range('m', ui.off || 0, now);
  const { by, rates } = await byCat(env, uid, user, 'exp', from, to);
  const left = from <= now && now <= to ? (Date.parse(to) - Date.parse(now)) / 864e5 + 1 : 0;
  let limits = 0, spent = 0;
  const lines = results.map((r) => {
    const v = by[r.cat]?.v || 0, s = conv(v, user.base, r.cur, rates), rest = r.amt - s, pct = (s / r.amt) * 100;
    limits += conv(r.amt, r.cur, user.base, rates); spent += v;
    return `${pct > 100 ? '🔴' : pct > 85 ? '🟠' : '🟢'} ${esc(r.icon)} ${esc(r.name)} — <b>${fmt(s, r.cur)}</b> из ${fmt(r.amt, r.cur)}\n${bar(Math.min(pct, 100))} ` +
      (rest >= 0 ? `осталось ${fmt(rest, r.cur)}${left ? ` · ~${fmt(rest / left, r.cur)} в день` : ''}` : `перерасход ${fmt(-rest, r.cur)}`);
  });
  return {
    text: `<b>💼 Бюджет · ${title}</b>\nЛимиты: <b>${fmt(spent, user.base)}</b> из ${fmt(limits, user.base)}\n\n${joined(lines)}`,
    kb: [[b('‹', 'ro:-1'), b('📊 Отчёт', 's:rep'), b('›', 'ro:1')], [app(env, '📱 Изменить в приложении')], MENU],
  };
}

async function recurScreen(env, uid, user) {
  const { results } = await env.DB.prepare(
    `SELECT r.*, a.name an, a.cur, c.name cn, c.icon, t.name tn FROM recur r JOIN accounts a ON a.id=r.acc
     LEFT JOIN cats c ON c.id=r.cat LEFT JOIN accounts t ON t.id=r.to_acc WHERE r.uid=? ORDER BY r.next`).bind(uid).all();
  if (!results.length) return { text: '<b>🔔 Платежи и подписки</b>\n\nПока нет — добавьте в 📱 приложении', kb: [MENU] };
  const rates = await getRates(env), limit = addPeriod(localDate(user.tz), 30, 'd');
  let monthly = 0, soon = 0;
  const lines = results.map((r) => {
    if (r.kind === 'exp') {
      const v = conv(r.amt, r.cur, user.base, rates);
      monthly += r.unit === 'd' ? (v * 30.44) / r.every : v / r.every;
      for (let d = r.next, n = 0; d <= limit && n < 62; d = addPeriod(d, r.every, r.unit), n++) soon += v;
    }
    const what = r.kind === 'tr' ? `🔁 ${esc(r.an)} → ${esc(r.tn)}` : `${esc(r.icon)} ${esc(r.cn)} · ${esc(r.an)}`;
    return `${what} — <b>${fmt(r.amt, r.cur)}</b>\n      ${dmy(r.next)} · каждые ${r.every} ${r.unit === 'd' ? 'дн.' : 'мес.'}${r.kind !== 'tr' && r.remind ? ' · 🔔' : ''}${r.note ? ' · ' + esc(r.note) : ''}`;
  });
  return {
    text: `<b>🔔 Платежи и подписки</b>\n${monthly ? `За 30 дней спишется <b>${fmt(soon, user.base)}</b> · в среднем ${fmt(monthly, user.base)} в месяц\n` : ''}\n${joined(lines)}`,
    kb: [[app(env, '📱 Изменить в приложении')], MENU],
  };
}

async function goalsScreen(env, uid, user) {
  const goals = (await env.DB.prepare('SELECT * FROM goals WHERE uid=? ORDER BY id').bind(uid).all()).results;
  if (!goals.length) return { text: '<b>🎯 Цели</b>\n\nПока нет — добавьте в 📱 приложении', kb: [MENU] };
  const accs = Object.fromEntries((await accounts(env, uid)).map((a) => [a.id, a])), rates = await getRates(env);
  const today = localDate(user.tz);
  const lines = goals.map((g) => {
    const have = g.accs.split(',').map(Number).filter((id) => accs[id]).reduce((s, id) => s + conv(accs[id].bal, accs[id].cur, g.cur, rates), 0);
    const pct = Math.max(0, Math.min(100, (have / g.target) * 100)), left = g.target - have;
    let plan = left <= 0 ? 'достигнута 🎉' : `осталось ${fmt(left, g.cur)}`;
    if (left > 0 && g.deadline) {
      const months = (Date.parse(g.deadline) - Date.parse(today)) / (30.44 * 864e5);
      plan += months > 0 ? ` · ~${fmt(left / Math.max(1, months), g.cur)}/мес до ${dmy(g.deadline)}` : ' · срок прошёл';
    }
    return `<b>${esc(g.name)}</b> — ${fmt(have, g.cur)} из ${fmt(g.target, g.cur)}\n${bar(pct)} ${Math.round(pct)}%\n<i>${plan}</i>`;
  });
  return { text: `<b>🎯 Цели</b>\n\n${joined(lines, '\n\n')}`, kb: [MENU] };
}

export const _test = { key, amountOf, reset, rows, parseDate, range };
