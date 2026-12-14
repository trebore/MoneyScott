// Запуск: node --test src/
import test from 'node:test';
import assert from 'node:assert/strict';
import { _test } from './bot.js';

import worker from './worker.js';
import { d1, openDb } from './server.js';
import { parseEntry } from '../public/lib.js';

const { key, amountOf, reset, rows, parseDate, range } = _test;

test('цифровая клавиатура бота', () => {
  const ui = {};
  for (const k of ['2', '5', '5', '2']) key(ui, k);
  assert.equal(amountOf(ui), 255200);
  key(ui, 'd'); key(ui, '5'); key(ui, '0'); key(ui, '7'); // третья цифра после запятой не ставится
  assert.equal(ui.expr, '2552.50');
  key(ui, 'd');                                            // вторая запятая не ставится
  assert.equal(ui.expr, '2552.50');
  key(ui, 'b'); key(ui, 'b'); key(ui, 'b');
  assert.equal(ui.expr, '2552');
  const z = {}; key(z, 'd'); assert.equal(z.expr, '0.');   // «,» с пустого — 0,
  const y = { expr: '0' }; key(y, '7'); assert.equal(y.expr, '7');
  assert.equal(amountOf({}), 0);
});

test('сброс экрана сохраняет id сообщения', () => {
  const ui = { mid: 42, s: 'entry', expr: '100', note: 'x', acc: 3, kind: 'exp', off: -1 };
  reset(ui, 'accs');
  assert.deepEqual(ui, { mid: 42, s: 'accs', off: -1 });
});

test('раскладка кнопок по рядам', () => {
  assert.deepEqual(rows([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
});

test('сумма с пробелами между разрядами', () => {
  for (const [s, amt, rest] of [['10 000 продукты', 10000, 'продукты'], ['+1 250 000', 1250000, ''], ['1 250,50 кофе', 1250.5, 'кофе'], ['100 000+5 дом', 100005, 'дом'],
    ['250 100г сыра', 250, '100г сыра'], ['2552 100 сыр', 2552, '100 сыр'], ['350 кофе', 350, 'кофе']]) {
    const e = parseEntry(s);
    assert.deepEqual([e.amt, e.rest], [amt * 100, rest], s);
  }
});

test('даты словами и числом, периоды отчёта', () => {
  const now = '2026-03-01';
  for (const [s, d] of [['вчера', '2026-02-28'], ['Позавчера', '2026-02-27'], ['1.3', '2026-03-01'], ['05.12', '2025-12-05'], ['5.12.26', '2026-12-05'], ['31.02', null], ['10.50', null], ['кофе', null]]) assert.equal(parseDate(s, now), d, s);
  assert.deepEqual(range('m', -1, now), ['2026-02-01', '2026-02-28', 'февраль 2026']);
  assert.deepEqual(range('y', -1, now), ['2025-01-01', '2025-12-31', '2025 год']);
  assert.deepEqual(range('d', -1, now).slice(0, 2), ['2026-02-28', '2026-02-28']);
});

// Бот целиком: база в памяти, вместо Telegram — заглушка, которая помнит последний экран и проверяет его, как Telegram
async function bot(delay = 0) {
  const db = openDb(':memory:'), raw = d1(db), b = { db, q: 0, mid: 100, last: null, errors: [] };
  db.exec("INSERT INTO rates VALUES ('RUB',1,''),('USD',80,'')");
  const count = (s) => ({ bind: (...a) => count(s.bind(...a)), exec: s.exec, ...Object.fromEntries(['first', 'all', 'run'].map((m) => [m, () => { b.q++; return s[m](); }])) });
  const env = { BOT_TOKEN: 'T', WEBHOOK_SECRET: 's', APP_URL: 'https://x/', DB: { prepare: (s) => count(raw.prepare(s)), batch: raw.batch } };
  globalThis.fetch = async (u, o) => {
    if (delay) await new Promise((r) => setTimeout(r, Math.random() * delay));
    const m = JSON.parse(o.body), screen = /(sendMessage|editMessageText)$/.test(u);
    if (screen) {
      const open = [...m.text.matchAll(/<(\/?)(\w+)>/g)].reduce((s, [, end, t]) => (end ? (s.at(-1) === t ? s.slice(0, -1) : [...s, '/' + t]) : [...s, t]), []);
      if (open.length || m.text.length > 4096 || /undefined|NaN|null|Invalid/.test(m.text)) b.errors.push(m.text.slice(0, 200));
      for (const k of m.reply_markup?.inline_keyboard.flat() || []) if (!k.text || (k.callback_data && Buffer.byteLength(k.callback_data) > 64)) b.errors.push(JSON.stringify(k));
      if (/Произошёл сбой/.test(m.text)) b.errors.push('сбой');
      b.last = m;
    }
    return new Response(JSON.stringify({ ok: true, result: { message_id: u.endsWith('sendMessage') ? ++b.mid : b.mid } }));
  };
  const post = (body) => worker.fetch(new Request('http://x/tg', { method: 'POST', headers: { 'X-Telegram-Bot-Api-Secret-Token': 's' }, body: JSON.stringify(body) }), env, { waitUntil() {} });
  let n = 0;
  b.say = (text, id = ++n, chat = 7) => post({ message: { from: { id: 7 }, chat: { id: chat }, message_id: id, date: 1765000000, text } });
  b.tap = (data, no = ++n) => post({ update_id: no, callback_query: { id: 'q', from: { id: 7 }, message: { message_id: b.ui().mid, chat: { id: 7 } }, data } });
  b.ui = () => JSON.parse(db.prepare('SELECT ui FROM users WHERE id=7').get().ui);
  b.ops = () => db.prepare('SELECT * FROM ops ORDER BY id').all();
  await b.say('/start');
  db.exec("UPDATE users SET tz='UTC'");
  return b;
}
const today = () => new Date().toISOString().slice(0, 10);
const daysAgo = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);

test('бот: быстрый набор не теряет цифры, на экране — итог', async () => {
  const b = await bot(15);
  await b.tap('e:exp');
  // сразу и в обратном порядке: номера нажатий 101…105
  await Promise.all([[105, 'b'], [104, '0'], [103, '5'], [102, '2'], [101, '1']].map(([no, k]) => b.tap('k:' + k, no)));
  assert.equal(b.ui().expr, '125');
  assert.match(b.last.text, /Сумма: <b>125 ₽/);
  let no = 200;
  for (const k of 'bbb123456789012d45') await b.tap('k:' + k, no++); // длиннее десяти нажатий
  assert.equal(b.ui().expr, '123456789012.');
  await b.tap('e:tr'); await b.say('700'); await b.tap('k:5', 300);
  assert.equal(b.ui().expr, '7005');
});

test('бот: повторная доставка и второе нажатие не создают дублей', async () => {
  const b = await bot();
  await b.say('350 кафе', 50); await b.say('350 кафе', 50);
  assert.equal(b.ops().length, 1);
  await b.say('350 кафе', 51);
  assert.equal(b.ops().length, 2);
  await b.tap('e:exp'); await b.tap('k:5'); await b.tap('c:1'); await b.tap('c:1');
  assert.equal(b.ops().length, 3);
  assert.match(b.last.text, /^✅/); // опоздавшее нажатие не стёрло подтверждение
});

test('бот: дата, новая статья и правка записи', async () => {
  const b = await bot();
  await b.say('вчера 350 кафе обед');
  assert.deepEqual([b.ops()[0].date, b.ops()[0].amt, b.ops()[0].note], [daysAgo(1), 35000, 'обед']);
  await b.tap('e:exp'); await b.tap('k:9'); await b.tap('pa:cat'); await b.say('🎣 Рыбалка');
  const cat = b.db.prepare("SELECT * FROM cats WHERE name='Рыбалка'").get();
  assert.deepEqual([cat.icon, cat.kind], ['🎣', 'exp']);
  assert.equal(b.last.reply_markup.inline_keyboard[5][0].callback_data, 'c:' + cat.id); // новая — первой
  await b.tap('pa:date'); await b.tap('sd:' + daysAgo(2)); await b.tap('c:' + cat.id);
  const op = b.ops()[1];
  assert.deepEqual([op.date, op.cat, op.amt], [daysAgo(2), cat.id, 900]);
  const edit = async (sub, text) => { await b.tap('op:' + op.id); await b.tap('os:' + sub); await b.say(text); return b.ops()[1]; };
  assert.equal((await edit('amt', '1 500')).amt, 150000);
  assert.equal((await edit('note', '2 удочки')).note, '2 удочки');
  assert.equal((await edit('date', 'вчера')).date, daysAgo(1));
  await edit('amt', '70 продукты'); // это уже новая запись, а не сумма старой
  assert.deepEqual([b.ops().length, b.ops()[1].amt, b.ops()[2].amt], [3, 150000, 7000]);
  await b.tap('e:exp'); await b.tap('pa:cat'); await b.say('рыбалка');
  assert.equal(b.db.prepare("SELECT COUNT(*) n FROM cats WHERE name LIKE '%ыбалка'").get().n, 1);
});

test('бот: перевод остаётся согласованным после правки', async () => {
  const b = await bot();
  b.db.exec("INSERT INTO accounts(uid,name,cur,sort) VALUES (7,'Доллары','USD',5)");
  await b.tap('e:tr'); for (const k of '800') await b.tap('k:' + k);
  await b.tap('pa:to'); await b.tap('sa:3'); await b.tap('tr');
  const id = b.ops()[0].id, op = () => b.ops()[0];
  assert.deepEqual([op().amt, op().to_amt], [80000, 1000]);
  const patch = async (sub, text) => { await b.tap('op:' + id); await b.tap('os:' + sub); text ? await b.say(text) : 0; };
  await patch('amt', '1600'); assert.deepEqual([op().amt, op().to_amt], [160000, 2000]);
  await patch('to_amt', '19,5'); assert.equal(op().to_amt, 1950);
  await patch('to'); await b.tap('ot:2'); assert.deepEqual([op().to_acc, op().to_amt], [2, 160000]);
  await patch('acc'); await b.tap('oa:2'); assert.equal(op().acc, 1); // на самого себя нельзя
});

test('бот: в группе финансы не показываем', async () => {
  const b = await bot();
  await b.say('/balance', 90, -5);
  assert.equal(b.last.text, 'Я работаю только в личном чате');
  await b.say('350 кафе', 91, -5);
  assert.equal(b.ops().length, 0);
});

test('бот: все кнопки всех экранов работают и укладываются в пределы', async () => {
  const b = await bot(), d = b.db;
  const ins = d.prepare('INSERT INTO ops(uid,date,kind,acc,amt,cat,to_acc,to_amt,note,created) VALUES (7,?,?,?,?,?,?,?,?,?)');
  for (let i = 0; i < 40; i++) ins.run(daysAgo(i < 30 ? 0 : i * 3), 'exp', 1, 1000 + i, 1 + (i % 9), null, null, i < 30 ? '<b>&' + 'ы'.repeat(400) : 'обед', i);
  ins.run(today(), 'tr', 1, 8000, null, 3, 100, '', 90); ins.run(today(), 'inc', 2, 500000, 11, null, null, '', 91);
  d.exec(`INSERT INTO accounts(uid,name,cur,sort) VALUES (7,'Доллары <$>','USD',5); INSERT INTO accounts(uid,name,cur,archived,init) VALUES (7,'Старый','RUB',1,500);
    INSERT INTO holdings(uid,acc,symbol,qty) VALUES (7,3,'VOO',2); INSERT INTO quotes(symbol,price,cur,name,updated,scale) VALUES ('VOO',500,'USD','V',1,1);
    INSERT INTO budgets(uid,cat,amt,cur) VALUES (7,1,100000,'RUB'),(7,2,1,'RUB'),(7,5,5000,'USD');
    INSERT INTO goals(uid,name,accs,target,cur,deadline) VALUES (7,'Море','1,3',900000,'RUB','${daysAgo(-90)}'),(7,'Мечта','2',1,'USD',NULL);
    INSERT INTO recur(uid,kind,acc,amt,cat,every,unit,next,remind,note) VALUES (7,'exp',1,50000,5,1,'m','${daysAgo(-5)}',1,'связь')`);
  const start = { mid: b.ui().mid, s: 'home', off: 0 }, seen = new Set(), keyOf = (u) => JSON.stringify([u.s, u.kind, u.pick, u.sub, !!u.all, !!u.expr, !!u.to, !!u.day,
    ...(u.s === 'rep' || u.s === 'bud' ? [u.rk, u.rm, !!u.cat, Math.sign(u.off || 0)] : [])]);
  const todo = [start], initial = d.prepare('SELECT * FROM ops').all();
  let taps = 0;
  while (todo.length && taps < 3000) {
    const ui = todo.pop();
    const set = () => d.prepare('UPDATE users SET ui=? WHERE id=7').run(JSON.stringify({ ...ui, mid: b.mid }));
    if (seen.has(keyOf(ui))) continue;
    seen.add(keyOf(ui));
    set(); await b.tap('нет'); set(); // «нет» — неизвестная кнопка: ведёт домой
    const state = { ...ui, mid: b.mid };
    // показать сам экран, чтобы узнать его кнопки: ввод, который ничего не меняет
    await b.tap(state.s === 'entry' || state.s === 'tr' ? 'k:b' : state.s === 'op' ? 'os:' + (state.sub || '') : state.pick ? 'pa:' + state.pick : state.s === 'rep' ? 'rc:' + (state.cat || '') : state.s === 'home' ? 'h' : state.s === 'today' ? 'd:' + (state.day || '') : 'sd:');
    const kinds = new Set();
    for (const k of b.last.reply_markup.inline_keyboard.flat().filter((x) => x.callback_data)) {
      const [c, a] = k.callback_data.split(':'), group = ['s', 'e', 'os', 'pa', 'rm'].includes(c) ? k.callback_data : c;
      if (kinds.has(group)) continue;
      kinds.add(group); set(); b.q = 0; taps++;
      await b.tap(k.callback_data);
      assert.ok(b.q < 50, `${k.callback_data}: запросов к базе ${b.q}`);
      assert.deepEqual(b.errors, [], `${JSON.stringify(ui)} → ${k.callback_data}`);
      assert.ok(b.last.reply_markup.inline_keyboard.length, 'экран без кнопок');
      todo.push(b.ui());
      if (['od', 'u', 'oa', 'ot', 'oc', 'on', 'sd', 'c', 'tr'].includes(c)) { // вернуть записи как были
        d.exec('DELETE FROM ops');
        const full = d.prepare('INSERT INTO ops(id,uid,date,kind,acc,amt,rub,cat,to_acc,to_amt,note,created) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)');
        for (const o of initial) full.run(o.id, o.uid, o.date, o.kind, o.acc, o.amt, o.rub, o.cat, o.to_acc, o.to_amt, o.note, o.created);
      }
    }
  }
  const screens = new Set([...seen].map((s) => JSON.parse(s)[0]));
  for (const s of ['home', 'entry', 'tr', 'accs', 'today', 'find', 'op', 'rep', 'bud', 'recur', 'goals']) assert.ok(screens.has(s), 'не дошли до экрана ' + s);
  assert.ok(taps > 100 && taps < 3000, 'нажатий ' + taps);
});
