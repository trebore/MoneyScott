// Настоящий worker.js на SQLite в памяти; сеть заменена заглушкой
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import worker from './worker.js';
import { d1, openDb, serve } from './server.js';

const realFetch = globalThis.fetch; // setup() ставит заглушку
const hm = (k, m) => createHmac('sha256', k).update(m).digest();
const user = { auth_date: String(Math.floor(Date.now() / 1000)), user: '{"id":7}' };
const INIT = new URLSearchParams({ ...user, hash: hm(hm('WebAppData', 'T'), `auth_date=${user.auth_date}\nuser=${user.user}`).toString('hex') }).toString();

async function setup(net = async () => new Response('{"ok":true,"result":{"message_id":1}}')) {
  const db = openDb(':memory:');
  db.exec("INSERT INTO rates VALUES ('RUB',1,''),('USD',80,'')");
  const env = { BOT_TOKEN: 'T', WEBHOOK_SECRET: 's', APP_URL: 'https://x/', DB: d1(db) };
  globalThis.fetch = net;
  const post = (path, body, headers) => worker.fetch(new Request('http://x' + path, { method: 'POST', headers, body: JSON.stringify(body) }), env, { waitUntil() {} });
  const api = async (path, body) => { const r = await post('/api/' + path, body, { 'X-Init-Data': INIT }); return { status: r.status, ...(await r.json()) }; };
  const hook = (body) => post('/tg', body, { 'X-Telegram-Bot-Api-Secret-Token': 's' });
  await api('data', {});
  const count = (t) => db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n;
  const written = () => db.prepare('SELECT total_changes() n').get().n; // строк изменено с открытия базы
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
  const before = written();
  await api('save', { table: 'ops', row: row() });
  assert.equal(written() - before, 2); // сама операция и последний счёт пользователя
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

test('свой сервер: статика, вход, удаление, откат пачки', async () => {
  const { env, db, api } = await setup();
  globalThis.fetch = realFetch;
  const srv = serve(env).listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  const u = `http://127.0.0.1:${srv.address().port}`;
  const post = (path, body, headers) => fetch(u + path, { method: 'POST', body, headers });
  try {
    const page = await fetch(u + '/');
    assert.match(page.headers.get('content-type'), /text\/html/);
    assert.match(await page.text(), /id="nav"/);
    assert.match((await fetch(u + '/app.js')).headers.get('content-type'), /javascript/);
    for (const p of ['/../.env', '/%2e%2e/.env', '/.env', '/schema.sql', '/constructor']) assert.equal((await fetch(u + p)).status, 404, p);
    assert.equal((await post('/api/data', '{}')).status, 401);
    assert.equal((await post('/tg', '{}')).status, 403);
    assert.equal((await post('/api/data', 'x'.repeat(1e6 + 1)).catch(() => ({ status: 413 }))).status, 413);
    const d = await (await post('/api/data', '{}', { 'X-Init-Data': INIT })).json();
    assert.equal(d.accounts.length, 2);
  } finally { srv.close(); srv.closeAllConnections(); }
  const { id } = await api('save', { table: 'cats', row: { name: 'Врем', kind: 'exp', icon: '•', archived: false } });
  assert.equal((await api('del', { table: 'cats', id })).ok, true);
  const n = () => db.prepare('SELECT COUNT(*) n FROM meta').get().n;
  const put = env.DB.prepare('INSERT INTO meta(k,v) VALUES (?,?)');
  await assert.rejects(env.DB.batch([put.bind('a', '1'), put.bind('a', '2')]));
  assert.equal(n(), 0);
});

test('вход по коду от бота: одноразовый, срок, выход', async () => {
  const sent = [];
  const { env, db, hook } = await setup(async (u, o) => { sent.push(String(o?.body)); return new Response('{"ok":true,"result":{"message_id":1}}'); });
  const post = (path, body, cookie) => worker.fetch(new Request('http://x/api/' + path, { method: 'POST', headers: cookie ? { Cookie: cookie } : {}, body: JSON.stringify(body) }), env, { waitUntil() {} });
  const getCode = async (text = '/login', chat = 7) => {
    sent.length = 0;
    await hook({ message: { from: { id: 7 }, chat: { id: chat }, message_id: 5, text } });
    return /<code>([\d ]+)<\/code>/.exec(sent.join())?.[1];
  };
  const enter = async (code) => { const r = await post('login', { code }); return { status: r.status, set: r.headers.get('set-cookie') || '' }; };

  const code = await getCode('/start login');
  assert.match(code, /^\d{5} \d{5}$/);
  assert.ok(!JSON.stringify(db.prepare('SELECT ui FROM users').all()).includes(code), 'код не остаётся в базе');
  const both = await Promise.all([enter(code), enter(code)]); // два запроса сразу — войдёт один
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 400]);
  const { set } = both.find((r) => r.status === 200);
  for (const f of ['HttpOnly', 'Secure', 'SameSite=Strict']) assert.ok(set.includes(f), f);
  const cookie = set.split(';')[0];
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM auth').all()).includes(cookie.slice(2)));

  assert.equal((await post('data', {}, 'x=1; ' + cookie)).status, 200);
  for (const c of [undefined, 's=' + '0'.repeat(64), cookie.slice(0, -1)]) assert.equal((await post('data', {}, c)).status, 401);
  for (const c of ['', null, undefined, '00000 00000', {}]) assert.equal((await enter(c)).status, 400);
  const c2 = await getCode(); // просроченные код и сессия не подходят
  db.exec('UPDATE auth SET exp=1');
  assert.equal((await enter(c2)).status, 400);
  assert.equal((await post('data', {}, cookie)).status, 401);
  assert.equal(await getCode('/login', -100), undefined, 'в группе кода нет');

  const one = (await enter(await getCode())).set.split(';')[0], two = (await enter(await getCode())).set.split(';')[0];
  assert.match((await post('logout', {}, one)).headers.get('set-cookie'), /Max-Age=0/);
  assert.deepEqual([(await post('data', {}, one)).status, (await post('data', {}, two)).status], [401, 200]);
  await getCode('/logout');
  assert.equal((await post('data', {}, two)).status, 401);
});
