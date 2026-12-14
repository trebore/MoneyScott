-- Все суммы в копейках/тиынах/центах (целые), всегда > 0; знак задаёт kind.
-- kind операции: exp — расход, inc — доход, tr — перевод (acc -> to_acc, to_amt в валюте to_acc).
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,           -- Telegram user id
  base TEXT NOT NULL DEFAULT 'RUB', -- валюта итогов
  tz TEXT NOT NULL DEFAULT 'Asia/Almaty',
  last_acc INTEGER,
  pending TEXT,                     -- (устарело) черновик старого бота
  ui TEXT,                          -- состояние единственного сообщения бота (JSON)
  name TEXT                         -- имя для приветствия в приложении; пусто — без приветствия
);
-- вход в браузере: одноразовые коды от бота и открытые сессии; сами значения не хранятся, только SHA-256
CREATE TABLE IF NOT EXISTS auth (
  hash TEXT PRIMARY KEY, uid INTEGER NOT NULL,
  exp INTEGER NOT NULL               -- до какого времени действует, мс
);
CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY, uid INTEGER NOT NULL,
  name TEXT NOT NULL, cur TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
  init INTEGER NOT NULL DEFAULT 0,  -- начальный остаток
  archived INTEGER NOT NULL DEFAULT 0, sort INTEGER NOT NULL DEFAULT 0,
  in_total INTEGER NOT NULL DEFAULT 0 -- архивный, но входит в «Всего»
);
CREATE TABLE IF NOT EXISTS cats (
  id INTEGER PRIMARY KEY, uid INTEGER NOT NULL,
  name TEXT NOT NULL, kind TEXT NOT NULL, icon TEXT NOT NULL DEFAULT '•',
  archived INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS ops (
  id INTEGER PRIMARY KEY, uid INTEGER NOT NULL,
  date TEXT NOT NULL, kind TEXT NOT NULL,
  acc INTEGER NOT NULL, amt INTEGER NOT NULL,
  cat INTEGER, to_acc INTEGER, to_amt INTEGER,
  note TEXT NOT NULL DEFAULT '', created INTEGER,
  rub INTEGER                       -- расход в валюте: сумма в копейках по курсу ЦБ на момент записи
);
CREATE INDEX IF NOT EXISTS ops_uid_date ON ops(uid, date);
CREATE TABLE IF NOT EXISTS recur (
  id INTEGER PRIMARY KEY, uid INTEGER NOT NULL,
  kind TEXT NOT NULL, acc INTEGER NOT NULL, amt INTEGER NOT NULL,
  cat INTEGER, to_acc INTEGER, to_amt INTEGER, note TEXT NOT NULL DEFAULT '',
  every INTEGER NOT NULL DEFAULT 1, unit TEXT NOT NULL DEFAULT 'd', -- d — дни, m — месяцы
  next TEXT NOT NULL, last TEXT,
  remind INTEGER NOT NULL DEFAULT 1, notified TEXT -- напомнить в боте за день; дата, о которой уже напомнили
);
CREATE TABLE IF NOT EXISTS goals (
  id INTEGER PRIMARY KEY, uid INTEGER NOT NULL,
  name TEXT NOT NULL, accs TEXT NOT NULL,        -- id счетов через запятую
  target INTEGER NOT NULL, cur TEXT NOT NULL, deadline TEXT
);
CREATE TABLE IF NOT EXISTS budgets (
  id INTEGER PRIMARY KEY, uid INTEGER NOT NULL,
  cat INTEGER NOT NULL, amt INTEGER NOT NULL, cur TEXT NOT NULL -- лимит в месяц
);
CREATE TABLE IF NOT EXISTS rates (cur TEXT PRIMARY KEY, rub REAL NOT NULL, updated TEXT); -- 1 единица = rub рублей
CREATE TABLE IF NOT EXISTS holdings (
  id INTEGER PRIMARY KEY, uid INTEGER NOT NULL, acc INTEGER NOT NULL,
  symbol TEXT NOT NULL,            -- тикер Yahoo: VUAA.L, EMIM.AS
  qty REAL NOT NULL,               -- штук (бывают дробные)
  avg INTEGER                      -- средняя цена покупки в центах валюты котировки, необязательно
);
CREATE TABLE IF NOT EXISTS quotes (
  symbol TEXT PRIMARY KEY, price REAL NOT NULL, cur TEXT NOT NULL, name TEXT, updated INTEGER NOT NULL,
  scale REAL NOT NULL DEFAULT 1    -- множитель к цене Yahoo: 0.01 для котировок в пенсах (GBp)
);
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL); -- yahoo_pause, yahoo_calls:YYYY-MM-DD
