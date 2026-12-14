# MoneyScott — учёт финансов в Telegram

Бот и мини-приложение: расходы, доходы, переводы, счета в разных валютах, отчёты и графики, бюджеты, цели,
подписки с напоминаниями, портфель бумаг. Внешних библиотек на сервере нет, нужен только Node.js.

| Приветствие | Ввод | Отчёт |
|:---:|:---:|:---:|
| <img src="docs/greet.png" width="240" alt="Приветствие с силуэтом Петербурга на закате"> | <img src="docs/entry.png" width="240" alt="Ввод суммы и выбор статьи"> | <img src="docs/report.png" width="240" alt="Отчёт за месяц с круговой диаграммой"> |
| **Графики** | **Бюджет** | **Цели** |
| <img src="docs/charts.png" width="240" alt="Расходы по месяцам"> | <img src="docs/budget.png" width="240" alt="Лимиты по статьям"> | <img src="docs/goals.png" width="240" alt="Цели накоплений"> |

На снимках вымышленные данные.

Развернуть можно двумя способами:

| | Cloudflare | Свой VPS |
|---|---|---|
| Цена | бесплатно (хватает лимитов бесплатного тарифа) | стоимость сервера |
| Домен и HTTPS | дают сами (`*.workers.dev`) | нужен свой домен |
| База | Cloudflare D1 | файл SQLite на сервере |

## Подготовка (для обоих способов)

1. Создайте бота: в Telegram откройте [@BotFather](https://t.me/BotFather), команда `/newbot`. Сохраните токен — это `BOT_TOKEN`.
2. Придумайте `WEBHOOK_SECRET` — им Telegram подтверждает, что запрос от него: `openssl rand -hex 24`.
3. Скачайте код: `git clone <адрес репозитория> moneyscott && cd moneyscott`.

Токен и секрет никому не показывайте и не кладите в git (`.env` уже в `.gitignore`).

## Способ 1. Cloudflare, бесплатно

Нужны аккаунт на [cloudflare.com](https://dash.cloudflare.com/sign-up) и Node.js 22.13+ на вашем компьютере.

```
npx wrangler login                                # вход, откроется браузер
npx wrangler whoami                               # проверьте, что аккаунт тот
npx wrangler d1 create finance-bot-db             # создать базу
```

Последняя команда напечатает `database_id` — впишите его в `wrangler.toml` вместо того, что там стоит. Дальше:

```
npx wrangler d1 execute finance-bot-db --remote --file schema.sql   # создать таблицы
npx wrangler deploy                               # выложить; в ответ придёт адрес https://….workers.dev
```

Впишите этот адрес в `wrangler.toml` в строку `APP_URL` (со `/` на конце) и закончите настройку:

```
npx wrangler deploy                               # ещё раз, уже с правильным адресом
npx wrangler secret put BOT_TOKEN                 # спросит значение
npx wrangler secret put WEBHOOK_SECRET
```

Подключите бота к Telegram: откройте в браузере `https://….workers.dev/setup?key=<WEBHOOK_SECRET>`.
В ответе должно быть три раза `"ok":true`. Напишите боту `/start`.

Обновить после изменений в коде: `npm test`, затем `npx wrangler deploy`. Сам `git push` ничего не выкладывает.

## Способ 2. Свой VPS

Нужны сервер с Debian 12+ или Ubuntu 24.04+ и домен, A-запись которого указывает на этот сервер (Telegram открывает
приложения только по HTTPS). Открыты порты 80 и 443. С сервера должен быть доступен `api.telegram.org`.
Ниже замените `money.example.com` на свой домен.

**1. Программы и код**

```
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt install -y nodejs caddy git sqlite3
sudo useradd --system --create-home --home-dir /opt/moneyscott moneyscott
sudo -u moneyscott git clone <адрес репозитория> /opt/moneyscott/app
```

**2. Настройки** — файл `/opt/moneyscott/app/.env`:

```
BOT_TOKEN=токен от BotFather
WEBHOOK_SECRET=ваш секрет
APP_URL=https://money.example.com/
PORT=8787
DB_FILE=/opt/moneyscott/finance.db
```

```
sudo chown moneyscott: /opt/moneyscott/app/.env && sudo chmod 600 /opt/moneyscott/app/.env
```

**3. Автозапуск** — файл `/etc/systemd/system/moneyscott.service`:

```
[Unit]
Description=MoneyScott
After=network-online.target
Wants=network-online.target

[Service]
User=moneyscott
WorkingDirectory=/opt/moneyscott/app
ExecStart=/usr/bin/node --env-file=.env src/server.js
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
```

```
sudo systemctl daemon-reload
sudo systemctl enable --now moneyscott
journalctl -u moneyscott -n 20                    # должна быть строка http://127.0.0.1:8787 → https://…
```

Таблицы создаются сами при первом запуске. Раз в час сервер обновляет курсы и котировки, проводит автоплатежи и шлёт напоминания.

**4. HTTPS** — добавьте в `/etc/caddy/Caddyfile`, сертификат Caddy получит сам:

```
money.example.com {
    reverse_proxy 127.0.0.1:8787
}
```

```
sudo systemctl reload caddy
```

**5. Подключить бота:** откройте `https://money.example.com/setup?key=<WEBHOOK_SECRET>`, в ответе три раза `"ok":true`.
Напишите боту `/start`.

Обновить: `sudo -u moneyscott git -C /opt/moneyscott/app pull && sudo systemctl restart moneyscott`.
Копия базы: `sudo -u moneyscott sqlite3 /opt/moneyscott/finance.db ".backup /opt/moneyscott/backup.db"`.

Один бот работает только с одним адресом: `/setup` на новом сервере отключит старый. Данные между Cloudflare и VPS сами не переносятся.

## Без Telegram: в браузере и иконкой на экране

Откройте адрес приложения в браузере (или в Telegram: «Ещё» → «Открыть в браузере») и поставьте иконку:
на iPhone — Safari → «Поделиться» → «На экран „Домой“», на Android и компьютере — меню Chrome → «Установить».
Запустите с иконки, нажмите «Получить код в Telegram» и введите код от бота (команда `/login`).

Код одноразовый, действует 5 минут; вход держится 90 дней. Выйти на этом устройстве — «Ещё» → «Выйти»,
на всех сразу (например, потеряли телефон) — команда боту `/logout`. Без интернета приложение не работает.

Обновляете старую установку в Cloudflare? Перед `npx wrangler deploy` добавьте новую таблицу, данные не изменятся:
`npx wrangler d1 execute finance-bot-db --remote --file schema.sql`. На VPS она создаётся сама.

## Как устроено

- `src/worker.js` — вебхук `/tg`, API мини-приложения (`/api/*`), вход в браузере по коду, ежечасные задачи: автоплатежи, напоминания, курсы ЦБ, котировки.
- `src/bot.js` — бот с одним «живым» сообщением: экраны в `users.ui` (JSON), сообщения пользователя удаляются.
  Умеет запись (в том числе «вчера 350 кофе»), правку, ленту по дням, поиск, отчёты, бюджет; настройка и графики — в приложении.
  Список команд в меню бота обновляет `/setup`.
- `src/server.js` — запуск того же кода на своём сервере: SQLite вместо D1, таймер вместо расписания Cloudflare.
- `public/` — мини-приложение: `app.js`, общий `lib.js` (калькулятор, разбор сообщений, даты), приветствие (`greet.js`, `cities.js`, `quotes.js`).
- `schema.sql` — таблицы. Суммы хранятся в копейках, целыми числами. Схему живой базы менять через `ALTER TABLE`, затем поправить этот файл.
- Котировки — Yahoo Finance без ключа, раз в час пакетами по 20 тикеров, с паузой на час при отказе.
  Тикеры: `VUAA.L` — Лондон, `EMIM.AS` — Амстердам, `VWCE.DE` — Германия, `VOO` — США.

## Команды

```
npm test                       # тесты: разбор сообщений, бот, сервер на базе в памяти
npm run server                 # запустить на своём сервере (нужен .env)
npx wrangler deploy            # выложить в Cloudflare
npx wrangler tail              # живые логи Cloudflare
```
