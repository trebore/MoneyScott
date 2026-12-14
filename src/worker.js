import { addPeriod } from '../public/lib.js';
import { onMessage, onCallback } from './bot.js';

const SYM = { RUB: '₽', KZT: '₸', USD: '$', EUR: '€', GBP: '£' };
export const fmt = (c, cur) => {
  c = Math.round(c);
  return (c / 100).toLocaleString('ru-RU', { minimumFractionDigits: c % 100 ? 2 : 0, maximumFractionDigits: 2 }) + ' ' + (SYM[cur] || cur);
};
export const localDate = (tz) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const json = (d, status = 200) => new Response(JSON.stringify(d), { status, headers: { 'content-type': 'application/json' } });
const enc = new TextEncoder();

const DEFAULT_ACCS = [['Карта', 'RUB'], ['Наличные', 'RUB']];
const DEFAULT_CATS = [
  ['Продукты', 'exp', '🍎'], ['Кафе', 'exp', '🍽'], ['Транспорт', 'exp', '🚌'], ['Дом', 'exp', '🏠'],
  ['Связь', 'exp', '📱'], ['Здоровье', 'exp', '💊'], ['Одежда', 'exp', '👕'], ['Досуг', 'exp', '🎳'],
  ['Подарки', 'exp', '🎁'], ['Другое', 'exp', '•'],
  ['Зарплата', 'inc', '💰'], ['Подработки', 'inc', '⏱'], ['Подарки', 'inc', '🎁'], ['Кэшбэк', 'inc', '⭐'],
];

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    try {
      if (url.pathname === '/tg' && req.method === 'POST') {
        if (req.headers.get('X-Telegram-Bot-Api-Secret-Token') !== env.WEBHOOK_SECRET) return new Response('no', { status: 403 });
        const upd = await req.json();
        // на ошибку всё равно отвечаем 200: иначе Telegram пришлёт то же сообщение снова и расход запишется дважды
        try {
          if (upd.message?.text) await onMessage(env, upd.message);
          if (upd.callback_query) await onCallback(env, upd.callback_query, upd.update_id);
        } catch (e) {
          console.log('bot', e.stack || e);
          const chat = (upd.message || upd.callback_query?.message)?.chat.id;
          await send(env, chat, '⚠️ Произошёл сбой. Проверьте в «📜 Сегодня», записалась ли операция: /today').catch(() => {});
        }
        return new Response('ok');
      }
      if (url.pathname.startsWith('/api/') && req.method === 'POST') return await api(req, env, url.pathname.slice(5), ctx);
      if (url.pathname === '/setup' && url.searchParams.get('key') === env.WEBHOOK_SECRET) return json(await setup(env, url.origin));
      return new Response('not found', { status: 404 });
    } catch (e) {
      console.log('error', e.stack || e);
      return json({ error: String(e.message || e) }, e.status || 500);
    }
  },
  async scheduled(_ev, env) {
    await refreshRates(env).catch((e) => console.log('rates', e));
    await runRecur(env);
    await fixRub(env);
    await remindRecur(env);
    const syms = (await env.DB.prepare('SELECT DISTINCT symbol FROM holdings').all()).results.map((r) => r.symbol);
    if (syms.length) await refreshQuotes(env, syms, weekend() ? AGE.weekend : AGE.cron);
  },
};

// ---------- Telegram ----------
export async function tg(env, method, body) {
  const r = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const d = await r.json();
  if (!d.ok) console.log('tg', method, d.description);
  return d;
}
const send = (env, chat, text, kb) => tg(env, 'sendMessage', { chat_id: chat, text, reply_markup: kb });

async function setup(env, origin) {
  return {
    webhook: await tg(env, 'setWebhook', { url: origin + '/tg', secret_token: env.WEBHOOK_SECRET, allowed_updates: ['message', 'callback_query'] }),
    menu: await tg(env, 'setChatMenuButton', { menu_button: { type: 'web_app', text: 'Финансы', web_app: { url: origin + '/' } } }),
    cmds: await tg(env, 'setMyCommands', { commands: [['start', 'Главное меню'], ['today', 'Записи за сегодня'], ['find', 'Поиск по записям'], ['balance', 'Остатки на счетах'],
      ['budget', 'Бюджет на месяц'], ['help', 'Как вводить'], ['login', 'Код для входа в браузере']].map(([command, description]) => ({ command, description })) }),
  };
}

export async function loadHist(env, uid, kind) {
  const { results } = await env.DB.prepare(
    `SELECT o.cat, o.acc, o.amt, o.date, o.note, a.cur FROM ops o JOIN accounts a ON a.id=o.acc
     WHERE o.uid=? AND o.kind=? AND o.cat IS NOT NULL AND o.date>=date('now','-365 day')`).bind(uid, kind).all();
  const rates = await getRates(env);
  return results.map((h) => ({ cat: h.cat, acc: h.acc, date: h.date, note: h.note, v: conv(h.amt, h.cur, 'RUB', rates) }));
}

// ---------- Данные ----------
export async function ensureUser(env, uid) {
  let u = await env.DB.prepare('SELECT * FROM users WHERE id=?').bind(uid).first();
  if (u) return u;
  await env.DB.batch([
    env.DB.prepare('INSERT INTO users(id) VALUES (?)').bind(uid),
    ...DEFAULT_ACCS.map(([n, c], i) => env.DB.prepare('INSERT INTO accounts(uid,name,cur,sort) VALUES (?,?,?,?)').bind(uid, n, c, i)),
    ...DEFAULT_CATS.map(([n, k, ic]) => env.DB.prepare('INSERT INTO cats(uid,name,kind,icon) VALUES (?,?,?,?)').bind(uid, n, k, ic)),
  ]);
  return env.DB.prepare('SELECT * FROM users WHERE id=?').bind(uid).first();
}

export const activeAccounts = async (env, uid) =>
  (await env.DB.prepare('SELECT * FROM accounts WHERE uid=? AND archived=0 ORDER BY sort, id').bind(uid).all()).results;

export const catsByUsage = async (env, uid, kind) => (await env.DB.prepare(
  `SELECT c.*, COALESCE(o.n, 0) n FROM cats c
   LEFT JOIN (SELECT cat, COUNT(*) n FROM ops WHERE uid=?1 AND date>=date('now','-90 day') GROUP BY cat) o ON o.cat=c.id
   WHERE c.uid=?1 AND c.kind=?2 AND c.archived=0 ORDER BY n DESC, c.name`).bind(uid, kind).all()).results;

// Счета с остатками (cash). История читается дважды, а не дважды на каждый счёт: бесплатный предел D1 — 5 млн строк в сутки
export const withBalance = async (env, uid) => (await env.DB.prepare(
  `SELECT a.*, a.init + COALESCE(s.v, 0) cash FROM accounts a LEFT JOIN (SELECT acc, SUM(v) v FROM (
     SELECT acc, CASE WHEN kind='inc' THEN amt ELSE -amt END v FROM ops WHERE uid=?1
     UNION ALL SELECT to_acc, to_amt FROM ops WHERE uid=?1 AND kind='tr') GROUP BY acc) s ON s.acc=a.id
   WHERE a.uid=?1 ORDER BY a.sort, a.id`).bind(uid).all()).results;

// created — ключ от повторов: Telegram при сбое присылает то же сообщение ещё раз. Возвращает id записи.
export async function insertOp(env, uid, o) {
  const created = o.created || Date.now();
  const r = await env.DB.prepare(`INSERT INTO ops(uid,date,kind,acc,amt,cat,to_acc,to_amt,note,created) SELECT ?,?,?,?,?,?,?,?,?,?
    ${o.created ? 'WHERE NOT EXISTS (SELECT 1 FROM ops WHERE uid=? AND created=?)' : ''} RETURNING id`)
    .bind(uid, o.date, o.kind, o.acc, o.amt, o.cat ?? null, o.to_acc ?? null, o.to_amt ?? null, o.note || '', created, ...(o.created ? [uid, created] : [])).first()
    || await env.DB.prepare('SELECT id FROM ops WHERE uid=? AND created=?').bind(uid, created).first();
  await fixRub(env);
  await env.DB.prepare('UPDATE users SET last_acc=? WHERE id=?').bind(o.acc, uid).run();
  return r.id;
}

// ---------- Курсы ----------
export const conv = (c, from, to, rates) => (from === to ? c : (c * (rates[from] || 1)) / (rates[to] || 1));

export async function getRates(env) {
  let { results } = await env.DB.prepare('SELECT * FROM rates').all();
  if (!results.length) { await refreshRates(env); ({ results } = await env.DB.prepare('SELECT * FROM rates').all()); }
  return Object.fromEntries(results.map((r) => [r.cur, r.rub]));
}

async function refreshRates(env) {
  const d = await (await fetch('https://www.cbr-xml-daily.ru/daily_json.js')).json();
  const day = d.Date.slice(0, 10);
  const st = env.DB.prepare('INSERT OR REPLACE INTO rates(cur,rub,updated) VALUES (?,?,?)');
  await env.DB.batch([st.bind('RUB', 1, day), ...Object.values(d.Valute).map((v) => st.bind(v.CharCode, v.Value / v.Nominal, day))]);
}

// Расход в валюте фиксируем в рублях по курсу ЦБ на момент записи (rates обновляется раз в час) — потом курс на отчёты не влияет.
// Заполняет всё незаполненное в валюте (рублёвые не трогаем: иначе каждая запись переписывала бы всю историю); без курса (валюты нет у ЦБ) остаётся NULL и считается по текущему.
export const fixRub = (env) => env.DB.prepare(`UPDATE ops SET rub=(SELECT ROUND(ops.amt*r.rub) FROM accounts a JOIN rates r ON r.cur=a.cur
  WHERE a.id=ops.acc) WHERE rub IS NULL AND kind='exp'
  AND acc IN (SELECT a.id FROM accounts a JOIN rates r ON r.cur=a.cur WHERE a.cur<>'RUB')`).run();

// ---------- Котировки (Yahoo Finance, без ключа) ----------
// shortcut: неофициальный эндпоинт Yahoo; если начнёт отвечать 429/403 с Cloudflare — перейти на ключевой API (Twelve Data/EODHD)
// Подстраховка от частых запросов. Котировки общие для всех пользователей (одна строка на тикер).
const Y = 'https://query1.finance.yahoo.com';
const AGE = {
  cron: 55 * 60e3,        // раз в час по расписанию
  open: 65 * 60e3,        // при открытии приложения — только если почасовое обновление не сработало
  force: 10 * 60e3,       // кнопка «Обновить» — не чаще раза в 10 минут на тикер
  weekend: 12 * 3600e3,   // в выходные биржи закрыты
};
const PAUSE = 3600e3, CHUNK = 20; // пауза после 429/403; тикеров в одном пакетном запросе

async function yahoo(env, url) {
  const p = await env.DB.prepare("SELECT v FROM meta WHERE k='yahoo_pause'").first();
  if (p && Date.now() < Number(p.v)) throw new Error('Yahoo на паузе после отказа');
  const day = new Date().toISOString().slice(0, 10);
  await env.DB.prepare("INSERT INTO meta(k,v) VALUES (?, '1') ON CONFLICT(k) DO UPDATE SET v = CAST(v AS INTEGER) + 1").bind('yahoo_calls:' + day).run();
  const r = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(8000) });
  if (r.status === 429 || r.status === 403 || r.status >= 500) {
    await env.DB.prepare("INSERT OR REPLACE INTO meta(k,v) VALUES ('yahoo_pause', ?)").bind(String(Date.now() + PAUSE)).run();
    throw new Error(`Yahoo ${r.status}: пауза на час`);
  }
  if (!r.ok) throw new Error(`Yahoo ${r.status}`);
  return r.json();
}

// Новый тикер: один подробный запрос, чтобы узнать валюту и название
async function fetchQuote(env, symbol) {
  const m = (await yahoo(env, `${Y}/v8/finance/chart/${encodeURIComponent(symbol)}?range=1d&interval=1d`)).chart?.result?.[0]?.meta;
  if (!(m?.regularMarketPrice > 0)) throw new Error(`нет цены для ${symbol}`);
  const scale = m.currency === 'GBp' || m.currency === 'GBX' ? 0.01 : 1; // Лондон часто котирует в пенсах
  return { symbol, price: m.regularMarketPrice * scale, cur: scale === 1 ? m.currency : 'GBP', name: m.longName || m.shortName || symbol, scale };
}

// Обновляет тикеры старше maxAge: известные — пакетами по 20, новые — по одному. Возвращает число неудач.
async function refreshQuotes(env, symbols, maxAge) {
  if (!symbols.length) return 0;
  const ph = symbols.map(() => '?').join(',');
  const known = Object.fromEntries((await env.DB.prepare(`SELECT * FROM quotes WHERE symbol IN (${ph})`).bind(...symbols).all()).results.map((q) => [q.symbol, q]));
  const due = symbols.filter((s) => !known[s] || Date.now() - known[s].updated > maxAge);
  const writes = [], now = Date.now();
  let failed = 0;
  const upsert = env.DB.prepare('INSERT OR REPLACE INTO quotes(symbol,price,cur,name,updated,scale) VALUES (?,?,?,?,?,?)');
  for (const s of due.filter((s) => !known[s])) {
    try { const q = await fetchQuote(env, s); writes.push(upsert.bind(s, q.price, q.cur, q.name, now, q.scale)); }
    catch (e) { failed++; console.log('quote', s, e.message); }
  }
  const old = due.filter((s) => known[s]);
  for (let i = 0; i < old.length; i += CHUNK) {
    const chunk = old.slice(i, i + CHUNK);
    try {
      const d = await yahoo(env, `${Y}/v8/finance/spark?symbols=${chunk.map(encodeURIComponent).join(',')}&range=1d&interval=1d`);
      for (const s of chunk) {
        const close = d[s]?.close?.filter((x) => x != null).at(-1);
        if (close > 0) writes.push(env.DB.prepare('UPDATE quotes SET price=?, updated=? WHERE symbol=?').bind(close * known[s].scale, now, s));
        else failed++;
      }
    } catch (e) { failed += old.length - i; console.log('spark', e.message); break; }
  }
  if (writes.length) await env.DB.batch(writes);
  return failed;
}
const weekend = () => [0, 6].includes(new Date().getUTCDay());

// Бумаги пользователя с ценами. Обычно цены свежие после почасового обновления, и в Yahoo мы не ходим.
// С ctx устаревшие цены обновляются в фоне: ответ не ждёт Yahoo (до 8 с), новые цены придут со следующей загрузкой.
async function userQuotes(env, uid, force, ctx) {
  const holdings = (await env.DB.prepare('SELECT * FROM holdings WHERE uid=? ORDER BY id').bind(uid).all()).results;
  const syms = [...new Set(holdings.map((h) => h.symbol))];
  if (!syms.length) return { holdings, quotes: {}, failed: 0 };
  const ph = syms.map(() => '?').join(',');
  const read = async () => Object.fromEntries((await env.DB.prepare(`SELECT * FROM quotes WHERE symbol IN (${ph})`).bind(...syms).all()).results.map((q) => [q.symbol, q]));
  const job = refreshQuotes(env, syms, force ? AGE.force : weekend() ? AGE.weekend : AGE.open);
  if (ctx) ctx.waitUntil(job.catch((e) => console.log('quotes', e)));
  const failed = ctx ? 0 : await job;
  return { holdings, quotes: await read(), failed };
}

// Стоимость бумаг по счетам, в валюте счёта
// Цены берём из базы (их обновляет расписание), чтобы кнопки бота не ждали Yahoo.
export async function holdingsByAcc(env, uid) {
  const { results } = await env.DB.prepare(`SELECT h.acc, h.qty, q.price, q.cur, a.cur acur FROM holdings h
    JOIN quotes q ON q.symbol=h.symbol JOIN accounts a ON a.id=h.acc WHERE h.uid=?`).bind(uid).all();
  const rates = results.length ? await getRates(env) : {}, out = {};
  for (const h of results) out[h.acc] = (out[h.acc] || 0) + conv(h.qty * h.price * 100, h.cur, h.acur, rates);
  return out;
}

// ---------- Автоплатежи ----------
async function runRecur(env) {
  const { results } = await env.DB.prepare('SELECT r.*, u.tz FROM recur r JOIN users u ON u.id=r.uid').all();
  for (const r of results) try {
    const today = localDate(r.tz);
    let next = r.next, last = r.last, n = 0;
    const stmts = [];
    while (next <= today && n++ < 400) {
      stmts.push(env.DB.prepare('INSERT INTO ops(uid,date,kind,acc,amt,cat,to_acc,to_amt,note,created) VALUES (?,?,?,?,?,?,?,?,?,?)')
        .bind(r.uid, next, r.kind, r.acc, r.amt, r.cat, r.to_acc, r.to_amt, r.note || 'автоплатёж', Date.now()));
      last = next;
      next = addPeriod(next, r.every, r.unit);
    }
    if (stmts.length) {
      stmts.push(env.DB.prepare('UPDATE recur SET next=?, last=? WHERE id=?').bind(next, last, r.id));
      await env.DB.batch(stmts);
    }
  } catch (e) { console.log('recur', r.id, e); } // один битый платёж не должен останавливать остальные
}

// Напоминание за день до списания, с 10:00 по времени пользователя, один раз на каждую дату.
// Переводы не напоминаем: ежедневный перевод в копилку заспамил бы чат.
async function remindRecur(env) {
  const { results } = await env.DB.prepare(
    `SELECT r.*, u.tz, a.name an, a.cur, c.name cn, c.icon FROM recur r JOIN users u ON u.id=r.uid
     JOIN accounts a ON a.id=r.acc LEFT JOIN cats c ON c.id=r.cat
     WHERE r.remind=1 AND r.kind<>'tr' AND (r.notified IS NULL OR r.notified<>r.next)`).all();
  for (const r of results) {
    const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: r.tz, hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
    if (r.next !== addPeriod(localDate(r.tz), 1, 'd') || hour < 10) continue;
    await send(env, r.uid, `🔔 Завтра ${r.kind === 'inc' ? 'поступит' : 'спишется'}: ${r.icon || ''} ${r.cn || ''} ${fmt(r.amt, r.cur)} · ${r.an}${r.note ? '\n' + r.note : ''}`);
    await env.DB.prepare('UPDATE recur SET notified=? WHERE id=?').bind(r.next, r.id).run();
  }
}

// ---------- API мини-приложения ----------
async function hmac(key, msg) {
  const k = await crypto.subtle.importKey('raw', typeof key === 'string' ? enc.encode(key) : key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(msg)));
}
const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');

// Проверка подписи Telegram initData: без неё любой мог бы читать чужие данные.
async function checkInit(initData, token) {
  const p = new URLSearchParams(initData);
  const hash = p.get('hash');
  if (!hash) return null;
  p.delete('hash');
  const dcs = [...p.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('\n');
  if (hex(await hmac(await hmac('WebAppData', token), dcs)) !== hash) return null;
  if (Date.now() / 1000 - Number(p.get('auth_date')) > 7 * 86400) return null;
  return JSON.parse(p.get('user') || 'null');
}

// ---------- Вход в браузере: код от бота → сессия в cookie ----------
const CODE_MS = 5 * 60e3, SESSION_S = 90 * 86400;
const sha = async (s) => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s))));
const addAuth = (env, hash, uid, ms) => env.DB.prepare('INSERT INTO auth(hash,uid,exp) VALUES (?,?,?)').bind(hash, uid, Date.now() + ms);

export async function loginCode(env, uid) {
  // 10 цифр на 5 минут: перебором не угадать, поэтому счётчик попыток не нужен
  const code = [...crypto.getRandomValues(new Uint32Array(2))].map((n) => String(n % 1e5).padStart(5, '0')).join('');
  await env.DB.batch([env.DB.prepare('DELETE FROM auth WHERE exp<?').bind(Date.now()), addAuth(env, await sha('code:' + code), uid, CODE_MS)]);
  return code;
}
export const logoutAll = (env, uid) => env.DB.prepare('DELETE FROM auth WHERE uid=?').bind(uid).run();

const sessionOf = (req) => /(?:^|;\s*)s=([0-9a-f]{64})(?:;|$)/.exec(req.headers.get('Cookie') || '')?.[1];
const withCookie = (r, value, age) => { r.headers.set('Set-Cookie', `s=${value}; Path=/api; Max-Age=${age}; HttpOnly; Secure; SameSite=Strict`); return r; };

async function login(env, code) {
  // удаление и проверка одним запросом: код сработает только один раз, даже если его прислали дважды одновременно
  const row = await env.DB.prepare('DELETE FROM auth WHERE hash=? AND exp>? RETURNING uid')
    .bind(await sha('code:' + String(code).replace(/\D/g, '')), Date.now()).first();
  if (!row) throw bad('Код не подошёл или устарел. Запросите у бота новый');
  const token = hex(crypto.getRandomValues(new Uint8Array(32)));
  await addAuth(env, await sha('session:' + token), row.uid, SESSION_S * 1e3).run();
  return withCookie(json({ ok: true }), token, SESSION_S);
}
async function logout(req, env) {
  const s = sessionOf(req);
  if (s) await env.DB.prepare('DELETE FROM auth WHERE hash=?').bind(await sha('session:' + s)).run();
  return withCookie(json({ ok: true }), '', 0);
}
// Кто обращается: подпись Telegram, а вне Telegram — сессия
async function whoIs(req, env) {
  const user = await checkInit(req.headers.get('X-Init-Data') || '', env.BOT_TOKEN);
  if (user) return user.id;
  const s = sessionOf(req);
  return s && (await env.DB.prepare('SELECT uid FROM auth WHERE hash=? AND exp>?').bind(await sha('session:' + s), Date.now()).first())?.uid;
}
let botName;

const bad = (msg) => Object.assign(new Error(msg), { status: 400 });
const V = {
  s: (v) => { if (typeof v !== 'string' || v.length > 500) throw bad('текст'); return v.trim(); },
  cur: (v) => { if (!/^[A-Z]{3}$/.test(v)) throw bad('валюта'); return v; },
  i: (v) => { if (!Number.isSafeInteger(v)) throw bad('число'); return v; },
  pos: (v) => { if (!Number.isSafeInteger(v) || v <= 0) throw bad('сумма должна быть > 0'); return v; },
  posn: (v) => (v == null ? null : V.pos(v)),
  id: (v) => V.pos(v),
  idn: (v) => (v == null ? null : V.pos(v)),
  b: (v) => (v ? 1 : 0),
  date: (v) => { if (!/^\d{4}-\d\d-\d\d$/.test(v) || !new Date(v + 'T00:00:00Z').toJSON()?.startsWith(v)) throw bad('дата'); return v; },
  every: (v) => { if (V.pos(v) > 3650) throw bad('период: не больше 3650'); return v; },
  daten: (v) => (v ? V.date(v) : null),
  sym: (v) => { v = String(v).trim().toUpperCase(); if (!/^[A-Z0-9.\-^=]{1,20}$/.test(v)) throw bad('тикер'); return v; },
  qty: (v) => { if (typeof v !== 'number' || !(v > 0) || v > 1e9) throw bad('количество должно быть > 0'); return v; },
  ids: (v) => { if (!/^\d+(,\d+){0,49}$/.test(v)) throw bad('выберите счета'); return v; },
  kind: (v) => { if (!['exp', 'inc', 'tr'].includes(v)) throw bad('тип'); return v; },
  ckind: (v) => { if (!['exp', 'inc'].includes(v)) throw bad('тип'); return v; },
  unit: (v) => { if (!['d', 'm'].includes(v)) throw bad('период'); return v; },
};
const OPF = { date: 'date', kind: 'kind', acc: 'id', amt: 'pos', cat: 'idn', to_acc: 'idn', to_amt: 'posn', note: 's' };
const COLS = {
  accounts: { name: 's', cur: 'cur', note: 's', init: 'i', archived: 'b', sort: 'i', in_total: 'b' },
  cats: { name: 's', kind: 'ckind', icon: 's', archived: 'b' },
  ops: { ...OPF, created: 'pos' }, // created задаёт приложение: по нему узнаём повтор той же записи
  recur: { ...OPF, date: undefined, every: 'every', unit: 'unit', next: 'date', remind: 'b' },
  budgets: { cat: 'id', amt: 'pos', cur: 'cur' },
  goals: { name: 's', accs: 'ids', target: 'pos', cur: 'cur', deadline: 'daten' },
  holdings: { acc: 'id', symbol: 'sym', qty: 'qty', avg: 'posn' },
};

async function api(req, env, path, ctx) {
  const body = (await req.json().catch(() => null)) || {};
  if (path === 'login') return login(env, body.code);
  if (path === 'logout') return logout(req, env);
  if (path === 'bot') return json({ name: botName ||= (await tg(env, 'getMe', {})).result?.username }); // для ссылки на экране входа
  const uid = await whoIs(req, env);
  if (!uid) return json({ error: 'auth' }, 401);
  const user = await ensureUser(env, uid);
  const all = async (sql) => (await env.DB.prepare(sql).bind(uid).all()).results;

  if (path === 'data') {
    if (body.tz && body.tz !== user.tz) {
      try { localDate(body.tz); await env.DB.prepare('UPDATE users SET tz=? WHERE id=?').bind(body.tz, uid).run(); } catch {}
    }
    const [accounts, cats, ops, recur, budgets, goals] = await Promise.all([
      all('SELECT * FROM accounts WHERE uid=? ORDER BY sort, id'),
      all('SELECT * FROM cats WHERE uid=? ORDER BY name'),
      // shortcut: все операции целиком (≈1500 в год, ~100 КБ); при десятках тысяч — грузить по периодам
      all('SELECT id,date,kind,acc,amt,rub,cat,to_acc,to_amt,note,created FROM ops WHERE uid=? ORDER BY date DESC, id DESC'),
      all('SELECT * FROM recur WHERE uid=? ORDER BY next'),
      all('SELECT * FROM budgets WHERE uid=?'),
      all('SELECT * FROM goals WHERE uid=? ORDER BY id'),
    ]);
    const { holdings, quotes } = await userQuotes(env, uid, false, ctx);
    return json({ user: { base: user.base, last_acc: user.last_acc, name: user.name }, accounts, cats, ops, recur, budgets, goals, holdings, quotes, rates: await getRates(env) });
  }

  if (path === 'prices') {
    const { failed } = await userQuotes(env, uid, true);
    return json({ ok: true, failed });
  }

  if (path === 'settings') {
    if ('name' in body) {
      const name = V.s(body.name);
      if (name.length > 40) throw bad('имя: не длиннее 40 символов');
      await env.DB.prepare('UPDATE users SET name=? WHERE id=?').bind(name, uid).run();
      return json({ ok: true });
    }
    await env.DB.prepare('UPDATE users SET base=? WHERE id=?').bind(V.cur(body.base), uid).run();
    return json({ ok: true });
  }

  if (path === 'save') {
    const cols = COLS[body.table];
    if (!cols) throw bad('таблица');
    const row = {};
    for (const [k, t] of Object.entries(cols)) if (t && k in body.row) row[k] = V[t](body.row[k]);
    // ссылки только на свои счета и статьи
    await Promise.all([['acc', 'accounts'], ['to_acc', 'accounts'], ['cat', 'cats']].map(async ([k, table]) => {
      if (row[k] != null && !(await env.DB.prepare(`SELECT id FROM ${table} WHERE id=? AND uid=?`).bind(row[k], uid).first())) throw bad('чужая ссылка');
    }));
    if (row.accs) {
      const ids = [...new Set(row.accs.split(',').map(Number))];
      const n = (await env.DB.prepare(`SELECT COUNT(*) n FROM accounts WHERE uid=? AND id IN (${ids.map(() => '?').join(',')})`).bind(uid, ...ids).first()).n;
      if (n !== ids.length) throw bad('чужая ссылка');
      row.accs = ids.join(',');
    }
    if (row.symbol) { // проверяем тикер сразу, чтобы не сохранить опечатку
      await refreshQuotes(env, [row.symbol], Infinity); // уже известный тикер повторно не запрашиваем
      if (!(await env.DB.prepare('SELECT 1 FROM quotes WHERE symbol=?').bind(row.symbol).first())) throw bad(`Тикер ${row.symbol} не найден на Yahoo Finance`);
    }
    if (body.table === 'recur' && 'next' in row) row.notified = null; // сменили дату — напомнить заново
    if (body.table === 'ops' || body.table === 'recur') {
      const k = row.kind ?? body.row.kind;
      if (k === 'tr' && (!row.to_acc || !row.to_amt || row.to_acc === row.acc)) throw bad('перевод: нужен другой счёт и сумма');
      if (k !== 'tr' && !row.cat) throw bad('нужна статья');
      if (k !== 'tr') { row.to_acc = null; row.to_amt = null; } else row.cat = null;
    }
    // сменили валюту счёта — рублёвые суммы его операций больше не верны
    if (body.table === 'accounts' && body.row.id && row.cur) await env.DB.prepare(
      'UPDATE ops SET rub=NULL WHERE uid=?1 AND acc=?2 AND (SELECT cur FROM accounts WHERE id=?2)<>?3').bind(uid, body.row.id, row.cur).run();
    const keys = Object.keys(row);
    if (!keys.length) throw bad('пусто');
    let id = body.row.id;
    if (id) {
      // сменили сумму или счёт — рубли пересчитать по текущему курсу; правка заметки/даты фиксацию не трогает
      if (body.table === 'ops') await env.DB.prepare('UPDATE ops SET rub=NULL WHERE id=? AND uid=? AND (amt<>COALESCE(?,amt) OR acc<>COALESCE(?,acc))')
        .bind(id, uid, row.amt ?? null, row.acc ?? null).run();
      const r = await env.DB.prepare(`UPDATE ${body.table} SET ${keys.map((k) => k + '=?').join(',')} WHERE id=? AND uid=?`)
        .bind(...keys.map((k) => row[k]), id, uid).run();
      if (!r.meta.changes) return json({ error: 'не найдено' }, 404);
    } else {
      const once = body.table === 'ops' && row.created;
      if (body.table === 'ops' && !once) { keys.push('created'); row.created = Date.now(); }
      // приложение повторяет запись при обрыве связи — второй раз с тем же created не вставляем
      const vals = [uid, ...keys.map((k) => row[k])], same = [uid, row.created];
      const ins = await env.DB.prepare(`INSERT INTO ${body.table}(uid,${keys.join(',')}) SELECT ?${',?'.repeat(keys.length)}
        ${once ? 'WHERE NOT EXISTS (SELECT 1 FROM ops WHERE uid=? AND created=?)' : ''} RETURNING id`).bind(...vals, ...(once ? same : [])).first();
      id = (ins || await env.DB.prepare('SELECT id FROM ops WHERE uid=? AND created=?').bind(...same).first()).id;
    }
    if (body.table === 'accounts' && row.cur) await fixRub(env);
    if (body.table === 'ops') await Promise.all([fixRub(env),
      env.DB.prepare('UPDATE users SET last_acc=? WHERE id=?').bind(row.acc ?? user.last_acc, uid).run()]);
    return json({ id });
  }

  if (path === 'del') {
    const t = body.table, id = V.id(body.id);
    if (!COLS[t]) throw bad('таблица');
    if (t === 'accounts' || t === 'cats') {
      const used = t === 'accounts'
        ? await env.DB.prepare('SELECT 1 FROM ops WHERE uid=?1 AND (acc=?2 OR to_acc=?2) UNION SELECT 1 FROM recur WHERE uid=?1 AND (acc=?2 OR to_acc=?2) UNION SELECT 1 FROM holdings WHERE uid=?1 AND acc=?2 LIMIT 1').bind(uid, id).first()
        : await env.DB.prepare('SELECT 1 FROM ops WHERE uid=?1 AND cat=?2 UNION SELECT 1 FROM recur WHERE uid=?1 AND cat=?2 UNION SELECT 1 FROM budgets WHERE uid=?1 AND cat=?2 LIMIT 1').bind(uid, id).first();
      if (used) throw bad('Есть операции — лучше отправьте в архив');
    }
    const r = await env.DB.prepare(`DELETE FROM ${t} WHERE id=? AND uid=?`).bind(id, uid).run();
    return r.meta.changes ? json({ ok: true }) : json({ error: 'не найдено' }, 404);
  }

  if (path === 'export') {
    const { results } = await env.DB.prepare(
      `SELECT o.date, o.kind, o.amt, o.to_amt, a.name an, a.cur, t.name tn, t.cur tcur, c.name cn, o.note
       FROM ops o JOIN accounts a ON a.id=o.acc LEFT JOIN accounts t ON t.id=o.to_acc LEFT JOIN cats c ON c.id=o.cat
       WHERE o.uid=? ORDER BY o.date DESC, o.id DESC`).bind(uid).all();
    const esc = (s) => '"' + String(s ?? '').replace(/"/g, '""') + '"';
    const num = (c) => (c / 100).toFixed(2);
    const lines = [['Дата', 'Тип', 'Сумма', 'Валюта', 'Счет', 'Статья', 'На счет', 'Зачислено', 'Валюта зачисления', 'Комментарий'].map(esc).join(';')];
    for (const o of results) {
      lines.push([o.date, { exp: 'Расход', inc: 'Доход', tr: 'Перевод' }[o.kind], num(o.kind === 'exp' || o.kind === 'tr' ? -o.amt : o.amt),
        o.cur, o.an, o.cn, o.tn, o.to_amt ? num(o.to_amt) : '', o.tcur, o.note].map(esc).join(';'));
    }
    const fd = new FormData();
    fd.append('chat_id', String(uid));
    fd.append('document', new Blob(['﻿' + lines.join('\n')], { type: 'text/csv' }), `finance_${localDate(user.tz)}.csv`);
    const r = await (await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendDocument`, { method: 'POST', body: fd })).json();
    return json({ ok: r.ok, error: r.description });
  }
  return json({ error: 'unknown' }, 404);
}
