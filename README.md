# Финансы — Telegram-бот @finance_scott_bot + мини-приложение

Адрес: https://finance-bot.scott-fin-bot.workers.dev (Cloudflare Workers + база D1 `finance-bot-db`).
Секреты `BOT_TOKEN`, `WEBHOOK_SECRET` лежат в Cloudflare и локально в `.env`.

- `src/worker.js` — вебхук `/tg`, API мини-приложения (`/api/*`), раз в час автоплатежи, напоминания, курсы ЦБ и котировки.
- `src/bot.js` — бот с одним «живым» сообщением: экраны в `users.ui` (JSON), сообщения пользователя удаляются.
- `public/` — мини-приложение (`index.html`, `app.js`) и общий `lib.js` (калькулятор, разбор сообщений, даты).
- `schema.sql` — таблицы. Суммы хранятся в копейках, целыми числами.

- Портфель: таблицы `holdings`/`quotes`, цены с Yahoo Finance без ключа — раз в час пакетами по 20 тикеров, с паузой на час при отказе.
  Тикеры Yahoo: `VUAA.L` — Лондон, `EMIM.AS` — Амстердам, `VWCE.DE` — Германия, `VOO` — США.
- `schema.sql` — итоговая схема (новая база: `npx wrangler d1 execute <база> --remote --file schema.sql`).
  Схему живой базы менять через `ALTER TABLE`, затем поправить `schema.sql`.

## Команды
```
npm test                       # тесты: разбор сообщений, бот, сервер на базе в памяти (Node 22.13+)
npx wrangler deploy            # выложить изменения
npx wrangler tail              # живые логи
# после смены адреса — заново вебхук и кнопку меню:
curl "https://finance-bot.scott-fin-bot.workers.dev/setup?key=<WEBHOOK_SECRET из .env>"
```
