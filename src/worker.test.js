// Настоящий worker.js на SQLite в памяти; сеть заменена заглушкой
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import worker from './worker.js';

const hm = (k, m) => createHmac('sha256', k).update(m).digest();
const user = { auth_date: String(Math.floor(Date.now() / 1000)), user: '{"id":7}' };
const INIT = new URLSearchParams({ ...user, hash: hm(hm('WebAppData', 'T'), `auth_date=${user.auth_date}\nuser=${user.user}`).toString('hex') }).toString();

async function setup(net = async () => new Response('{"ok":true,"result":{"message_id":1}}')) {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  db.exec("INSERT INTO rates VALUES ('RUB',1,''),('USD',80,'')");
  const written = [];
  const stmt = (sql, a = []) => ({
    bind: (...b) => stmt(sql, b),
    first: async () => db.prepare(sql).get(...a) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...a) }),
    run: async () => { const n = Number(db.prepare(sql).run(...a).changes); written.push(n); return { meta: { changes: n } }; },
  });
  const env = { BOT_TOKEN: 'T', WEBHOOK_SECRET: 's', APP_URL: 'https://x/', DB: { prepare: (s) => stmt(s), batch: async (l) => { for (const x of l) await x.run(); } } };
  globalThis.fetch = net;
  const post = (path, body, headers) => worker.fetch(new Request('http://x' + path, { method: 'POST', headers, body: JSON.stringify(body) }), env, { waitUntil() {} });
  const api = async (path, body) => { const r = await post('/api/' + path, body, { 'X-Init-Data': INIT }); return { status: r.status, ...(await r.json()) }; };
  const hook = (body) => post('/tg', body, { 'X-Telegram-Bot-Api-Secret-Token': 's' });
  await api('data', {});
  const count = (t) => db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n;
  return { db, env, api, hook, count, written };
}
const row = (o) => ({ date: '2026-12-01', kind: 'exp', acc: 1, amt: 10000, cat: 1, note: '', ...o });

test('повтор той же записи не создаёт вторую', async () => {
  const { api, count } = await setup();
  const a = await api('save', { table: 'ops', row: row({ created: 1765000000000 }) });
  const b = await api('save', { table: 'ops', row: row({ created: 1765000000000 }) });
  assert.equal(a.id, b.id);
  assert.equal(count('ops'), 1);
  await api('save', { table: 'ops', row: row({ created: 1765000000001 }) });
  assert.equal(count('ops'), 2);
});

test('сохранение не переписывает старые рублёвые операции, валютные фиксирует', async () => {
  const { db, api, written } = await setup();
  for (let i = 0; i < 20; i++) await api('save', { table: 'ops', row: row() });
  written.length = 0;
  await api('save', { table: 'ops', row: row() });
  assert.ok(Math.max(...written) <= 1, 'переписано строк: ' + Math.max(...written));
  db.exec("UPDATE accounts SET cur='USD' WHERE id=2");
  const { id } = await api('save', { table: 'ops', row: row({ acc: 2 }) });
  assert.equal(db.prepare('SELECT rub FROM ops WHERE id=?').get(id).rub, 800000);
});

test('у перевода нет статьи, несуществующие даты не принимаются', async () => {
  const { db, api } = await setup();
  const { id } = await api('save', { table: 'ops', row: row({ kind: 'tr', to_acc: 2, to_amt: 10000 }) });
  assert.equal(db.prepare('SELECT cat FROM ops WHERE id=?').get(id).cat, null);
  for (const date of ['2026-13-01', '2026-02-31']) assert.equal((await api('save', { table: 'ops', row: row({ date }) })).status, 400);
  assert.equal((await api('save', { table: 'recur', row: { ...row(), date: undefined, every: 1e12, unit: 'm', next: '2026-12-01', remind: false } })).status, 400);
});

test('имя профиля сохраняется и приходит с данными', async () => {
  const { api } = await setup();
  await api('settings', { name: ' Анна ' });
  const { user: u } = await api('data', {});
  assert.deepEqual([u.name, u.base], ['Анна', 'RUB']);
  assert.equal((await api('settings', { name: 'я'.repeat(41) })).status, 400);
});

test('битый автоплатёж не мешает остальным', async () => {
  const { db, env, count } = await setup();
  const today = new Date().toISOString().slice(0, 10);
  const add = (next, every) => db.exec(`INSERT INTO recur(uid,kind,acc,amt,cat,every,unit,next,remind) VALUES (7,'exp',1,500,1,${every},'m','${next}',0)`);
  add(today, 1e12); add(today, 1);
  await worker.scheduled({}, env);
  assert.equal(count('ops'), 1);
});

test('бот: сбой Telegram после записи не приводит к повторной доставке', async () => {
  let n = 0;
  const { hook, count } = await setup(async () => { if (++n > 1) throw new Error('сеть'); return new Response('{"ok":true}'); });
  const r = await hook({ message: { text: '100 продукты', message_id: 5, from: { id: 7 }, chat: { id: 7 } } });
  assert.equal(count('ops'), 1);
  assert.equal(r.status, 200); // иначе Telegram пришлёт то же сообщение ещё раз
});

test('бот: двойное нажатие на статью — одна запись', async () => {
  const { db, hook, count } = await setup();
  db.prepare('UPDATE users SET ui=? WHERE id=7').run(JSON.stringify({ mid: 1, s: 'entry', kind: 'exp', acc: 1, expr: '100' }));
  const q = { callback_query: { id: '1', data: 'c:1', from: { id: 7 }, message: { message_id: 1, chat: { id: 7 } } } };
  await Promise.all([hook(q), hook(q)]);
  assert.equal(count('ops'), 1);
});
