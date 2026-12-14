// Бот с одним «живым» сообщением: экраны меняются на месте, сообщения пользователя удаляются.
// Механики — как в мини-приложении: цифровая клавиатура, счета и статьи по частоте/сумме/комментарию.
import { parseEntry, matchCat, matchAcc, rankCats, catByNote, evalExpr } from '../public/lib.js';
import {
  tg, fmt, localDate, ensureUser, activeAccounts, catsByUsage, insertOp, getRates, conv, fixRub, loadHist, holdingsByAcc, BAL, accBalance, loginCode, logoutAll,
} from './worker.js';

const esc = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const KIND = { exp: '✏️ Расход', inc: '💵 Доход', tr: '🔁 Перевод' };
const SIGN = { exp: '−', inc: '+', tr: '' };
const SHOW_CATS = 8;
const b = (text, data) => ({ text, callback_data: data });
const rows = (items, n = 3) => items.reduce((r, x, i) => (i % n ? r[r.length - 1].push(x) : r.push([x]), r), []);
const MENU = [b('← Меню', 'h')];
const bar = (pct) => '▰'.repeat(Math.round(pct / 10)) + '▱'.repeat(10 - Math.round(pct / 10));

const HELP = `<b>Как вводить</b>
Просто напишите: <b>2552 продукты лапша</b>
• <b>1000 бизнес кредит</b> — со счёта «Кредит…»
• <b>+1800 подработки</b> — доход
• <b>400 лапша</b> — статью угадаю по прошлым комментариям
Или кнопками: ✏️ Расход → сумма → статья.
Отчёты, бюджеты, цели и портфель целиком — в 📱 приложении.`;

// ---------- состояние ----------
async function load(env, uid) {
  const user = await ensureUser(env, uid);
  let ui = {};
  try { ui = JSON.parse(user.ui || '{}'); } catch {}
  return { user, ui };
}
// flash живёт один показ, в базу не пишем: в нём бывает код входа
const store = (env, uid, ui) => env.DB.prepare('UPDATE users SET ui=? WHERE id=?').bind(JSON.stringify({ ...ui, flash: undefined }), uid).run();
const reset = (ui, s = 'home') => {
  for (const k of ['expr', 'note', 'to', 'all', 'pick', 'op', 'sub', 'acc', 'kind']) delete ui[k];
  ui.s = s;
};

// Показать экран: правим «живое» сообщение, а если нельзя (или нужно опустить вниз) — шлём новое и удаляем старое
async function show(env, chat, ui, { text, kb }, fresh) {
  const body = { chat_id: chat, text, parse_mode: 'HTML', reply_markup: { inline_keyboard: kb }, link_preview_options: { is_disabled: true } };
  if (!fresh && ui.mid) {
    const r = await tg(env, 'editMessageText', { ...body, message_id: ui.mid });
    if (r.ok || /not modified/.test(r.description || '')) return;
  }
  const r = await tg(env, 'sendMessage', body);
  if (!r.ok) return;
  if (ui.mid && ui.mid !== r.result.message_id) await tg(env, 'deleteMessage', { chat_id: chat, message_id: ui.mid });
  ui.mid = r.result.message_id;
}

// ---------- входящие ----------
export async function onMessage(env, msg) {
  const uid = msg.from.id, chat = msg.chat.id, text = msg.text.trim();
  const { user, ui } = await load(env, uid);
  await tg(env, 'deleteMessage', { chat_id: chat, message_id: msg.message_id }); // в чате остаётся только сообщение бота
  ui.flash = ''; delete ui.last;
  if (/^\/(start )?login/.test(text)) {
    reset(ui);
    ui.flash = chat !== uid ? '🔑 Код для входа выдаю только в личном чате' // в группе его увидели бы все
      : `🔑 Код для входа в браузере (нажмите, чтобы скопировать):\n<code>${(await loginCode(env, uid)).replace(/^.{5}/, '$& ')}</code>\nДействует 5 минут. Никому его не сообщайте: с ним видны все ваши финансы.\nВыйти на всех устройствах: /logout`;
  } else if (/^\/logout/.test(text)) { await logoutAll(env, uid); reset(ui); ui.flash = '🔒 Вход в браузере закрыт на всех устройствах'; }
  else if (/^\/(start|menu)/.test(text)) reset(ui);
  else if (/^\/help/.test(text)) { reset(ui); ui.flash = HELP; }
  else if (/^\/balance/.test(text)) reset(ui, 'accs');
  else if (/^\/today/.test(text)) reset(ui, 'today');
  else await onText(env, uid, user, ui, text);
  // состояние сохраняем и при сбое Telegram: иначе осталась бы набранная сумма уже записанной операции
  try { await show(env, chat, ui, await screen(env, uid, user, ui), true); } finally { await store(env, uid, ui); }
}

export async function onCallback(env, q) {
  const uid = q.from.id, chat = q.message.chat.id;
  const { user, ui } = await load(env, uid);
  await tg(env, 'answerCallbackQuery', { callback_query_id: q.id });
  // нажали кнопку в другом (старом) сообщении — делаем живым его, прежнее удаляем
  if (ui.mid !== q.message.message_id) {
    if (ui.mid) await tg(env, 'deleteMessage', { chat_id: chat, message_id: ui.mid });
    ui.mid = q.message.message_id;
  }
  ui.flash = '';
  const [c, a, x] = (q.data || '').split(':');
  // двойное нажатие приходит двумя запросами сразу: записывает тот, кто первым пометил состояние (пробел не портит JSON)
  if (c === 'c' || c === 'tr') {
    const r = await env.DB.prepare("UPDATE users SET ui=ui||' ' WHERE id=? AND ui=?").bind(uid, user.ui).run();
    if (!r.meta.changes) return;
  }
  delete ui.last; // «Отменить» живёт до следующего действия
  await action(env, uid, user, ui, c, a, x);
  try { await show(env, chat, ui, await screen(env, uid, user, ui)); } finally { await store(env, uid, ui); }
}

async function onText(env, uid, user, ui, text) {
  const e = parseEntry(text);
  const entering = ui.s === 'entry' || ui.s === 'tr';
  if (!e) {
    if (entering) { ui.note = text.slice(0, 200); return; } // слова без суммы во время ввода — комментарий
    reset(ui); ui.flash = '🤔 Не понял. Пример: <b>2552 продукты лапша</b>\n/help — подсказка'; return;
  }
  if (ui.s === 'tr') { ui.expr = String(e.amt / 100); if (e.rest) ui.note = e.rest; return; }
  const kind = ui.s === 'entry' && ui.kind === 'inc' ? 'inc' : e.kind;
  const cats = await catsByUsage(env, uid, kind), accs = await activeAccounts(env, uid);
  if (!accs.length) { reset(ui); ui.flash = 'Нет счетов — добавьте в 📱 приложении'; return; }
  const mc = matchCat(e.rest, cats);
  let note = mc ? mc.rest : e.rest;
  let acc = accs.find((a) => a.id === (entering && ui.acc)) || accs.find((a) => a.id === user.last_acc) || accs[0];
  const ma = matchAcc(note, accs);
  if (ma) ({ acc, rest: note } = ma);
  let cat = mc?.cat.id, by = '';
  if (!cat && note) {
    const hit = catByNote(await loadHist(env, uid, kind), note);
    if (hit && cats.some((c) => c.id === hit.cat)) { cat = hit.cat; by = '🧠 по комментарию\n'; }
  }
  if (cat) return saveOp(env, uid, user, ui, { kind, acc: acc.id, amt: e.amt, cat, note }, by);
  // статью не поняли — открываем ввод с уже набранной суммой и подсказками статей
  reset(ui, 'entry');
  Object.assign(ui, { kind, acc: acc.id, expr: String(e.amt / 100), note });
}

async function saveOp(env, uid, user, ui, o, prefix = '') {
  const op = await insertOp(env, uid, { date: localDate(user.tz), ...o });
  reset(ui);
  ui.last = op.id;
  ui.flash = '✅ ' + prefix + (await opLine(env, op, true));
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

async function action(env, uid, user, ui, c, a, x) {
  switch (c) {
    case 'h': reset(ui); return;
    case 's': reset(ui, a); ui.off = 0; ui.rk = 'exp'; return;
    case 'e': reset(ui, a === 'tr' ? 'tr' : 'entry'); ui.kind = a; return;
    case 'k': key(ui, a); return;
    case 'more': ui.all = !ui.all; return;
    case 'pa': ui.pick = a === 'x' ? undefined : a; return;
    case 'sa': {
      if (!(await own(env, 'accounts', a, uid))) return;
      if (ui.pick === 'to') ui.to = Number(a); else { ui.acc = Number(a); if (ui.to === ui.acc) delete ui.to; }
      delete ui.pick; return;
    }
    case 'c': { // выбрали статью — записываем
      const amt = amountOf(ui);
      if (!amt) { ui.flash = '⚠️ Сначала наберите сумму'; return; }
      if (!(await own(env, 'cats', a, uid)) || !(await own(env, 'accounts', ui.acc, uid))) return;
      return saveOp(env, uid, user, ui, { kind: ui.kind, acc: ui.acc, amt, cat: Number(a), note: ui.note || '' });
    }
    case 'tr': {
      const amt = amountOf(ui), from = await own(env, 'accounts', ui.acc, uid), to = await own(env, 'accounts', ui.to, uid);
      if (!amt || !from || !to) { ui.flash = '⚠️ Нужны сумма и оба счёта'; return; }
      const toAmt = from.cur === to.cur ? amt : Math.round(conv(amt, from.cur, to.cur, await getRates(env)));
      return saveOp(env, uid, user, ui, { kind: 'tr', acc: from.id, amt, to_acc: to.id, to_amt: toAmt, note: ui.note || '' });
    }
    case 'u': { // отменить только что записанное
      const o = await own(env, 'ops', a, uid);
      reset(ui);
      if (o) { await env.DB.prepare('DELETE FROM ops WHERE id=? AND uid=?').bind(o.id, uid).run(); ui.flash = '↩️ Отменено: ' + (await opLine(env, o)); }
      return;
    }
    case 'op': reset(ui, 'op'); ui.op = Number(a); return;
    case 'os': ui.sub = a; return;
    case 'oa': case 'oc': {
      const o = await own(env, 'ops', ui.op, uid), t = await own(env, c === 'oa' ? 'accounts' : 'cats', a, uid);
      if (o && t) await env.DB.prepare(`UPDATE ops SET ${c === 'oa' ? 'acc=?, rub=NULL' : 'cat=?'} WHERE id=? AND uid=?`).bind(t.id, o.id, uid).run();
      if (o && t && c === 'oa') await fixRub(env);
      delete ui.sub; return;
    }
    case 'od': {
      const o = await own(env, 'ops', ui.op, uid);
      reset(ui);
      if (o) { await env.DB.prepare('DELETE FROM ops WHERE id=? AND uid=?').bind(o.id, uid).run(); ui.flash = '🗑 Удалено: ' + (await opLine(env, o)); }
      return;
    }
    case 'ro': ui.off = (ui.off || 0) + Number(a); return;
    case 'rk': ui.rk = ui.rk === 'inc' ? 'exp' : 'inc'; return;
    default: reset(ui); // кнопка из старой версии бота
  }
}

// ---------- данные для экранов ----------
async function accounts(env, uid) {
  const all = (await env.DB.prepare(`SELECT a.*, ${BAL} cash FROM accounts a WHERE a.uid=? ORDER BY a.sort, a.id`).bind(uid).all()).results;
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

async function opLine(env, o, withBal) {
  const acc = await env.DB.prepare('SELECT * FROM accounts WHERE id=?').bind(o.acc).first();
  const cat = o.cat ? await env.DB.prepare('SELECT * FROM cats WHERE id=?').bind(o.cat).first() : null;
  const to = o.to_acc ? await env.DB.prepare('SELECT * FROM accounts WHERE id=?').bind(o.to_acc).first() : null;
  let s = o.kind === 'tr'
    ? `🔁 ${esc(acc.name)} → ${esc(to?.name)}  <b>${fmt(o.amt, acc.cur)}</b>${to && to.cur !== acc.cur ? ` → ${fmt(o.to_amt, to.cur)}` : ''}`
    : `${esc(cat?.icon || '')} ${esc(cat?.name || '?')}  <b>${SIGN[o.kind]}${fmt(o.amt, acc.cur)}</b> · ${esc(acc.name)}`;
  if (o.note) s += `\n💬 ${esc(o.note)}`;
  if (withBal) s += `\n<i>Остаток ${esc(acc.name)}: ${fmt(await accBalance(env, acc), acc.cur)}</i>`;
  return s;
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
  const S = { home, entry, tr: transfer, accs: accsScreen, today: todayScreen, op: opScreen, rep: report, recur: recurScreen, goals: goalsScreen };
  return (S[ui.s] || home)(env, uid, user, ui);
}
const withFlash = (ui, text) => (ui.flash ? ui.flash + '\n\n' : '') + text;

async function home(env, uid, user, ui) {
  const accs = await accounts(env, uid), rates = await getRates(env);
  const total = accs.filter((a) => !a.archived || a.in_total).reduce((s, a) => s + conv(a.bal, a.cur, user.base, rates), 0);
  const { results } = await env.DB.prepare(
    `SELECT a.cur, SUM(o.amt) s FROM ops o JOIN accounts a ON a.id=o.acc WHERE o.uid=? AND o.kind='exp' AND o.date=? GROUP BY a.cur`).bind(uid, localDate(user.tz)).all();
  const spent = results.map((r) => fmt(r.s, r.cur)).join(' · ') || 'ничего';
  const text = withFlash(ui, `<b>💰 Всего ≈ ${fmt(total, user.base)}</b>\nСегодня потрачено: ${spent}\n\n<i>Напишите «2552 лапша» или выберите действие</i>`);
  return {
    text,
    kb: [
      ...(ui.last ? [[b('↩️ Отменить', 'u:' + ui.last), b('✏️ Изменить', 'op:' + ui.last)]] : []),
      [b('✏️ Расход', 'e:exp'), b('💵 Доход', 'e:inc'), b('🔁 Перевод', 'e:tr')],
      [b('💳 Счета', 's:accs'), b('📜 Сегодня', 's:today'), b('📊 Отчёт', 's:rep')],
      [b('🔔 Платежи', 's:recur'), b('🎯 Цели', 's:goals')],
      [{ text: '📱 Открыть приложение', web_app: { url: env.APP_URL } }],
    ],
  };
}

// выбор счёта (откуда / куда)
async function pickScreen(env, uid, ui, title, list) {
  return {
    text: withFlash(ui, `<b>${title}</b>`),
    kb: [...rows(list.map((a) => b(`${a.archived ? '🗄 ' : ''}${a.name} · ${fmt(a.cash, a.cur)}`, 'sa:' + a.id)), 2), [b('← Назад', 'pa:x')]],
  };
}

async function entry(env, uid, user, ui) {
  const kind = ui.kind || 'exp', accs = await accounts(env, uid), order = await accsByUse(env, uid, kind, accs);
  if (!accs.some((a) => a.id === ui.acc && !a.archived)) ui.acc = order[0]?.id;
  if (ui.pick) return pickScreen(env, uid, ui, 'Счёт списания', order);
  const acc = accs.find((a) => a.id === ui.acc);
  if (!acc) return { text: 'Нет счетов — добавьте в 📱 приложении', kb: [MENU] };
  const amt = amountOf(ui), rates = await getRates(env);
  const ranked = rankCats(await catsByUsage(env, uid, kind), await loadHist(env, uid, kind),
    { acc: acc.id, v: amt ? conv(amt, acc.cur, 'RUB', rates) : 0, note: ui.note, today: localDate(user.tz) });
  const shown = ui.all ? ranked : ranked.slice(0, SHOW_CATS);
  const catBtns = shown.map((c) => b(`${c.icon} ${c.name}`, 'c:' + c.id));
  if (ranked.length > SHOW_CATS) catBtns.push(b(ui.all ? '▴ Свернуть' : `＋ Ещё ${ranked.length - SHOW_CATS}`, 'more'));
  const text = withFlash(ui, `<b>${KIND[kind]}</b> · 💳 ${esc(acc.name)} (${fmt(acc.cash, acc.cur)})\n\nСумма: <b>${shownAmt(ui, acc.cur)}</b>` +
    (ui.note ? `\n💬 ${esc(ui.note)}` : '') +
    `\n\n<i>${amt ? 'Выберите статью ↓' : 'Наберите сумму кнопками или сообщением.'} Комментарий — просто напишите словами.</i>`);
  return { text, kb: [...numpad, [b(`💳 ${acc.name} ▾`, 'pa:from')], ...rows(catBtns), MENU] };
}

async function transfer(env, uid, user, ui) {
  const accs = await accounts(env, uid), order = await accsByUse(env, uid, 'tr', accs);
  if (!accs.some((a) => a.id === ui.acc)) ui.acc = order[0]?.id;
  if (ui.pick === 'from') return pickScreen(env, uid, ui, 'Откуда перевести', order);
  if (ui.pick === 'to') return pickScreen(env, uid, ui, 'Куда зачислить', accs.filter((a) => !a.archived && a.id !== ui.acc));
  const from = accs.find((a) => a.id === ui.acc), to = accs.find((a) => a.id === ui.to), amt = amountOf(ui);
  if (!from) return { text: 'Нет счетов — добавьте в 📱 приложении', kb: [MENU] };
  const diff = to && to.cur !== from.cur;
  const toAmt = diff && amt ? conv(amt, from.cur, to.cur, await getRates(env)) : 0;
  const text = withFlash(ui, `<b>🔁 Перевод</b>\nОткуда: 💳 ${esc(from.name)} (${fmt(from.cash, from.cur)})\nКуда: ${to ? `🏦 ${esc(to.name)} (${fmt(to.cash, to.cur)})` : '— выберите'}\n\nСумма: <b>${shownAmt(ui, from.cur)}</b>` +
    (toAmt ? `\nЗачислится ≈ <b>${fmt(toAmt, to.cur)}</b> по курсу ЦБ <i>(точную сумму можно поправить в 📱)</i>` : '') +
    (ui.note ? `\n💬 ${esc(ui.note)}` : ''));
  return {
    text,
    kb: [...numpad, [b('💳 Откуда ▾', 'pa:from'), b('🏦 Куда ▾', 'pa:to')], ...(amt && to ? [[b('✅ Перевести', 'tr')]] : []), MENU],
  };
}

async function accsScreen(env, uid, user, ui) {
  const accs = (await accounts(env, uid)).filter((a) => !a.archived || a.in_total), rates = await getRates(env);
  const total = accs.reduce((s, a) => s + conv(a.bal, a.cur, user.base, rates), 0);
  const lines = accs.map((a) => `${a.archived ? '🗄' : '💳'} ${esc(a.name)} — <b>${fmt(a.bal, a.cur)}</b>` +
    (a.hold ? `\n      📈 бумаги ${fmt(a.hold, a.cur)} · деньги ${fmt(a.cash, a.cur)}` : ''));
  return { text: withFlash(ui, `<b>💳 Счета</b>\n\n${lines.join('\n')}\n\n<b>Всего ≈ ${fmt(total, user.base)}</b>`), kb: [[b('🔁 Перевод', 'e:tr')], MENU] };
}

async function todayScreen(env, uid, user, ui) {
  const { results } = await env.DB.prepare('SELECT * FROM ops WHERE uid=? AND date=? ORDER BY id DESC').bind(uid, localDate(user.tz)).all();
  if (!results.length) return { text: withFlash(ui, '<b>📜 Сегодня</b>\n\nЗаписей пока нет'), kb: [[b('✏️ Расход', 'e:exp')], MENU] };
  const lines = [];
  for (const o of results.slice(0, 25)) lines.push(await opLine(env, o)); // лимит Telegram — 4096 символов
  if (results.length > 25) lines.push(`<i>…ещё ${results.length - 25} — в 📱 ленте</i>`);
  const kb = results.slice(0, 10).map((o, i) => [b(`✏️ ${i + 1}. изменить`, 'op:' + o.id)]);
  return { text: withFlash(ui, `<b>📜 Сегодня</b>\n\n${lines.map((l, i) => `${i + 1}. ${l}`).join('\n')}`), kb: [...rows(kb.flat(), 2), MENU] };
}

async function opScreen(env, uid, user, ui) {
  const o = await own(env, 'ops', ui.op, uid);
  if (!o) { reset(ui); return home(env, uid, user, ui); }
  const text = withFlash(ui, `<b>Запись от ${o.date.split('-').reverse().join('.')}</b>\n${await opLine(env, o, true)}`);
  if (ui.sub === 'acc') {
    const order = await accsByUse(env, uid, o.kind, await accounts(env, uid));
    return { text, kb: [...rows(order.map((a) => b(a.name, 'oa:' + a.id)), 2), [b('← Назад', 'os:')]] };
  }
  if (ui.sub === 'cat') {
    const cats = await catsByUsage(env, uid, o.kind);
    return { text, kb: [...rows(cats.map((c) => b(`${c.icon} ${c.name}`, 'oc:' + c.id))), [b('← Назад', 'os:')]] };
  }
  return {
    text,
    kb: [[b('💳 Счёт', 'os:acc'), ...(o.kind === 'tr' ? [] : [b('🏷 Статья', 'os:cat')]), b('🗑 Удалить', 'od')], MENU],
  };
}

async function report(env, uid, user, ui) {
  const now = new Date(localDate(user.tz) + 'T00:00:00Z');
  const first = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + (ui.off || 0), 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0));
  const from = first.toISOString().slice(0, 10), to = last.toISOString().slice(0, 10), kind = ui.rk || 'exp';
  const title = first.toLocaleDateString('ru-RU', { month: 'long', year: 'numeric', timeZone: 'UTC' }).replace(' г.', '');
  const { results } = await env.DB.prepare(
    `SELECT o.cat, o.amt, o.rub, a.cur, c.name, c.icon FROM ops o JOIN accounts a ON a.id=o.acc LEFT JOIN cats c ON c.id=o.cat
     WHERE o.uid=? AND o.kind=? AND o.date BETWEEN ? AND ?`).bind(uid, kind, from, to).all();
  const rates = await getRates(env), by = {};
  let total = 0;
  for (const r of results) {
    const v = r.rub != null ? conv(r.rub, 'RUB', user.base, rates) : conv(r.amt, r.cur, user.base, rates);
    (by[r.cat] ||= { name: r.name, icon: r.icon, v: 0 }).v += v;
    total += v;
  }
  const top = Object.values(by).sort((p, q) => q.v - p.v);
  const end = to < localDate(user.tz) ? to : localDate(user.tz);
  const days = Math.max(1, (Date.parse(end) - Date.parse(from)) / 864e5 + 1);
  const lines = top.slice(0, 10).map((c) => {
    const pct = total ? (c.v / total) * 100 : 0;
    return `${esc(c.icon)} ${esc(c.name)} — <b>${fmt(c.v, user.base)}</b> · ${Math.round(pct)}%\n${bar(pct)}`;
  });
  const text = withFlash(ui, `<b>📊 ${kind === 'exp' ? 'Расходы' : 'Доходы'} · ${title}</b>\n` +
    (results.length ? `Всего: <b>${fmt(total, user.base)}</b> · ~${fmt(total / days, user.base)} в день\n\n${lines.join('\n')}` +
      (top.length > 10 ? `\n<i>…и ещё ${top.length - 10}</i>` : '') : '\nОпераций нет'));
  return {
    text,
    kb: [[b('‹', 'ro:-1'), b(kind === 'exp' ? '→ Доходы' : '→ Расходы', 'rk'), b('›', 'ro:1')],
      [{ text: '📱 Графики и бюджеты', web_app: { url: env.APP_URL } }], MENU],
  };
}

async function recurScreen(env, uid, user, ui) {
  const { results } = await env.DB.prepare(
    `SELECT r.*, a.name an, a.cur, c.name cn, c.icon, t.name tn FROM recur r JOIN accounts a ON a.id=r.acc
     LEFT JOIN cats c ON c.id=r.cat LEFT JOIN accounts t ON t.id=r.to_acc WHERE r.uid=? ORDER BY r.next`).bind(uid).all();
  if (!results.length) return { text: withFlash(ui, '<b>🔔 Платежи и подписки</b>\n\nПока нет — добавьте в 📱 приложении'), kb: [MENU] };
  const rates = await getRates(env);
  let monthly = 0;
  const lines = results.map((r) => {
    if (r.kind === 'exp') monthly += conv(r.unit === 'd' ? (r.amt * 30.44) / r.every : r.amt / r.every, r.cur, user.base, rates);
    const what = r.kind === 'tr' ? `🔁 ${esc(r.an)} → ${esc(r.tn)}` : `${esc(r.icon)} ${esc(r.cn)} · ${esc(r.an)}`;
    return `${what} — <b>${fmt(r.amt, r.cur)}</b>\n      ${r.next.split('-').reverse().join('.')} · каждые ${r.every} ${r.unit === 'd' ? 'дн.' : 'мес.'}${r.kind !== 'tr' && r.remind ? ' · 🔔' : ''}${r.note ? ' · ' + esc(r.note) : ''}`;
  });
  return {
    text: withFlash(ui, `<b>🔔 Платежи и подписки</b>\n${monthly ? `Регулярные расходы ≈ <b>${fmt(monthly, user.base)}</b> в месяц\n` : ''}\n${lines.join('\n')}`),
    kb: [[{ text: '📱 Изменить в приложении', web_app: { url: env.APP_URL } }], MENU],
  };
}

async function goalsScreen(env, uid, user, ui) {
  const goals = (await env.DB.prepare('SELECT * FROM goals WHERE uid=? ORDER BY id').bind(uid).all()).results;
  if (!goals.length) return { text: withFlash(ui, '<b>🎯 Цели</b>\n\nПока нет — добавьте в 📱 приложении'), kb: [MENU] };
  const accs = Object.fromEntries((await accounts(env, uid)).map((a) => [a.id, a])), rates = await getRates(env);
  const today = localDate(user.tz);
  const lines = goals.map((g) => {
    const have = g.accs.split(',').map(Number).filter((id) => accs[id]).reduce((s, id) => s + conv(accs[id].bal, accs[id].cur, g.cur, rates), 0);
    const pct = Math.max(0, Math.min(100, (have / g.target) * 100)), left = g.target - have;
    let plan = left <= 0 ? 'достигнута 🎉' : `осталось ${fmt(left, g.cur)}`;
    if (left > 0 && g.deadline) {
      const months = (Date.parse(g.deadline) - Date.parse(today)) / (30.44 * 864e5);
      plan += months > 0 ? ` · ~${fmt(left / Math.max(1, months), g.cur)}/мес до ${g.deadline.split('-').reverse().join('.')}` : ' · срок прошёл';
    }
    return `<b>${esc(g.name)}</b> — ${fmt(have, g.cur)} из ${fmt(g.target, g.cur)}\n${bar(pct)} ${Math.round(pct)}%\n<i>${plan}</i>`;
  });
  return { text: withFlash(ui, `<b>🎯 Цели</b>\n\n${lines.join('\n\n')}`), kb: [MENU] };
}

export const _test = { key, amountOf, reset, rows };
