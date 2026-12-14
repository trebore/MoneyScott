// Запуск на своём сервере без Cloudflare: node --env-file=.env src/server.js
// Тот же worker.js, но база — файл SQLite, статика — из public/, расписание — таймер.
import { createServer } from 'node:http';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import worker from './worker.js';

const at = (p) => new URL('../' + p, import.meta.url);

// База SQLite с интерфейсом Cloudflare D1 — ровно те методы, которыми пользуется проект
export function d1(db) {
  const prepare = (sql, args = []) => ({
    bind: (...a) => prepare(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } }),
    exec: () => db.prepare(sql).run(...args),
  });
  const batch = async (list) => { // всё или ничего, как в D1
    db.exec('BEGIN');
    try { for (const s of list) s.exec(); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
  };
  return { prepare: (sql) => prepare(sql), batch };
}

export function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec(readFileSync(at('schema.sql'), 'utf8')); // CREATE TABLE IF NOT EXISTS — повторный запуск безопасен
  return db;
}

const TYPES = { html: 'text/html', js: 'text/javascript', webmanifest: 'application/manifest+json', png: 'image/png' };
const LIMIT = 1e6; // байт в запросе

export function serve(env) {
  const files = Object.fromEntries(readdirSync(at('public/')).map((f) => ['/' + f, readFileSync(at('public/' + f))]));
  const ctx = { waitUntil: (p) => p.catch((e) => console.log('фон', e)) };
  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url, env.APP_URL);
      const name = url.pathname === '/' ? '/index.html' : url.pathname;
      if (req.method === 'GET' && Object.hasOwn(files, name)) {
        res.writeHead(200, { 'content-type': `${TYPES[name.split('.').pop()] || 'application/octet-stream'}; charset=utf-8`, 'cache-control': 'no-cache' });
        return res.end(files[name]);
      }
      const body = [];
      let size = 0;
      for await (const part of req) {
        if ((size += part.length) > LIMIT) { res.writeHead(413, { connection: 'close' }); return res.end(); }
        body.push(part);
      }
      const r = await worker.fetch(new Request(url, { method: req.method, headers: req.headers, body: size ? Buffer.concat(body) : undefined }), env, ctx);
      res.writeHead(r.status, Object.fromEntries(r.headers));
      res.end(Buffer.from(await r.arrayBuffer()));
    } catch (e) {
      console.log('запрос', e);
      if (!res.headersSent) res.writeHead(400);
      res.end();
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { BOT_TOKEN, WEBHOOK_SECRET, APP_URL, PORT = 8787, DB_FILE = 'finance.db' } = process.env;
  if (!BOT_TOKEN || !WEBHOOK_SECRET || !APP_URL) { console.error('Нужны BOT_TOKEN, WEBHOOK_SECRET и APP_URL в .env'); process.exit(1); }
  const env = { BOT_TOKEN, WEBHOOK_SECRET, APP_URL, DB: d1(openDb(DB_FILE)) };
  const hourly = () => worker.scheduled({}, env).catch((e) => console.log('расписание', e)); // курсы, автоплатежи, напоминания
  hourly();
  setInterval(hourly, 3600e3);
  serve(env).listen(PORT, '127.0.0.1', () => console.log(`http://127.0.0.1:${PORT} → ${APP_URL}`)); // наружу — через Caddy с HTTPS
}
