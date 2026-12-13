// Запуск: node --test src/
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { evalExpr, parseEntry, matchCat, matchAcc, addPeriod, rankCats, catByNote, putOp, nextOf } from '../public/lib.js';
import { sceneOf } from '../public/greet.js';
import { CITIES } from '../public/cities.js';
import { QUOTES } from '../public/quotes.js';

const cats = [
  { id: 1, name: 'Продукты' }, { id: 2, name: 'Корм питомца' }, { id: 3, name: 'Мелочи OZON' }, { id: 4, name: 'Обеды' },
];
const accs = [{ id: 1, name: 'Карта' }, { id: 2, name: 'Кредитный счет' }, { id: 3, name: 'Наличные' }, { id: 4, name: 'Вклад' }];

test('калькулятор', () => {
  assert.equal(evalExpr('100+50*2'), 200);
  assert.equal(evalExpr('10-2-3'), 5);
  assert.equal(evalExpr('7,5×2'), 15);
  assert.equal(evalExpr('90÷3+1'), 31);
  assert.ok(Number.isNaN(evalExpr('2+')));
});

test('сумма и знак', () => {
  assert.deepEqual(parseEntry('2552 продукты рисовая лапша'), { kind: 'exp', amt: 255200, rest: 'продукты рисовая лапша' });
  assert.deepEqual(parseEntry('+1800 подработки'), { kind: 'inc', amt: 180000, rest: 'подработки' });
  assert.equal(parseEntry('98765.43').amt, 9876543);
  assert.equal(parseEntry('привет'), null);
  assert.equal(parseEntry('0 продукты'), null);
});

test('статья', () => {
  assert.equal(matchCat('продукты рисовая лапша', cats).rest, 'рисовая лапша');
  assert.equal(matchCat('корм питомца влажный', cats).cat.id, 2);
  assert.equal(matchCat('пито', cats).cat.id, 2);
  assert.equal(matchCat('мелоч чехол', cats).cat.id, 3);
  assert.equal(matchCat('прод', cats).cat.id, 1);
  assert.equal(matchCat('такси', cats), null);
});

test('период автоплатежа', () => {
  assert.equal(addPeriod('2026-11-22', 1, 'd'), '2026-11-23');
  assert.equal(addPeriod('2026-12-31', 1, 'd'), '2027-01-01');
  assert.equal(addPeriod('2026-01-31', 1, 'm'), '2026-02-28');
  assert.equal(addPeriod('2026-11-15', 2, 'm'), '2027-01-15');
});

test('угадывание статьи', () => {
  const C = [{ id: 1, name: 'Аренда' }, { id: 2, name: 'Транспорт' }, { id: 3, name: 'Продукты' }, { id: 4, name: 'Спорт' }];
  const h = [];
  const add = (cat, acc, v, n, date = '2026-11-01') => { for (let i = 0; i < n; i++) h.push({ cat, acc, v, date }); };
  add(1, 1, 4170000, 2);              // аренда ~41 700, со счёта 1, редко
  add(2, 2, 30000, 20); add(2, 2, 50000, 10); // транспорт 300–500, со счёта 2, часто
  add(3, 1, 200000, 10); add(3, 2, 250000, 3); // продукты ~2000–2500
  const ids = (ctx) => rankCats(C, h, { today: '2026-11-22', ...ctx }).map((c) => c.id);
  assert.deepEqual(ids({ acc: 2, v: 0 }), [2, 3, 1, 4]);       // без суммы — частота, с учётом счёта
  assert.equal(ids({ acc: 1, v: 0 })[0], 3);                   // со счёта 1 чаще продукты
  assert.equal(ids({ acc: 2, v: 4000000 })[0], 1);             // крупная сумма — аренда, хоть и редко
  assert.equal(ids({ acc: 1, v: 40000 })[0], 2);               // 400 — транспорт даже с «чужого» счёта
  assert.equal(ids({ acc: 2, v: 220000 })[0], 3);              // 2200 — продукты
  assert.equal(ids({ acc: 1, v: 0 }).at(-1), 4);               // без истории — в конце
  // старая история весит меньше свежей
  const old = [{ cat: 1, acc: 1, v: 1000, date: '2025-11-22' }, { cat: 1, acc: 1, v: 1000, date: '2025-11-22' }, { cat: 2, acc: 1, v: 1000, date: '2026-11-20' }];
  assert.equal(rankCats(C, old, { today: '2026-11-22', acc: 1, v: 0 })[0].id, 2);
});

test('память комментариев', () => {
  const C = [{ id: 1, name: 'Продукты' }, { id: 2, name: 'Транспорт' }, { id: 3, name: 'Обеды' }];
  const h = [
    { cat: 1, acc: 1, v: 100000, date: '2026-11-01', note: 'Рисовая лапша' },
    { cat: 1, acc: 1, v: 100000, date: '2026-11-02', note: 'лапшу удон' },
    { cat: 2, acc: 1, v: 30000, date: '2026-11-03', note: 'Такси' },
    { cat: 3, acc: 1, v: 100000, date: '2026-11-04', note: 'кофе' }, { cat: 1, acc: 1, v: 100000, date: '2026-11-05', note: 'кофе' },
    ...Array(30).fill({ cat: 2, acc: 1, v: 100000, date: '2026-11-10', note: '' }),
  ];
  assert.equal(catByNote(h, 'лапша')?.cat, 1);        // 2 раза и всегда с продуктами
  assert.equal(catByNote(h, 'такси'), null);          // встречалось 1 раз — мало
  assert.equal(catByNote(h, 'кофе'), null);           // поровну у двух статей — не уверены
  assert.equal(catByNote(h, 'хлеб'), null);
  // в списке слово перебивает частоту: транспорт частый, но «лапша» — продукты
  assert.equal(rankCats(C, h, { today: '2026-11-22', acc: 1, v: 0, note: 'лапша' })[0].id, 1);
  assert.equal(rankCats(C, h, { today: '2026-11-22', acc: 1, v: 0, note: '' })[0].id, 2);
});

test('счёт', () => {
  assert.equal(matchAcc('карта хлеб', accs).acc.id, 1);
  assert.equal(matchAcc('кред', accs).acc.id, 2);
  assert.equal(matchAcc('хлеб', accs), null);
});

test('сцена приветствия по часам', () => {
  assert.deepEqual([0, 4, 5, 8, 12, 17, 20, 23].map(sceneOf), ['night', 'night', 'dawn', 'morning', 'day', 'sunset', 'evening', 'night']);
});

test('без частых повторов: за круг всё, потом не раньше чем через половину', () => {
  for (const all of [Object.keys(CITIES), QUOTES]) {
    const shown = [];
    let seen = ['удалённое'];
    for (let i = 0; i < all.length * 6; i++) { seen = nextOf(all, seen); shown.push(seen.at(-1)); }
    assert.deepEqual(shown.slice(0, all.length).sort(), [...all].sort());
    const half = Math.floor(all.length / 2);
    assert.ok(shown.every((x, i) => !shown.slice(Math.max(0, i - half), i).includes(x)));
  }
});

test('фразы: от 100, без дублей, короткие', () => {
  assert.ok(QUOTES.length >= 100, String(QUOTES.length));
  assert.equal(new Set(QUOTES.map((q) => q.toLowerCase())).size, QUOTES.length);
  assert.deepEqual(QUOTES.filter((q) => !q.trim() || q.length > 110), []);
});

test('подсказки ведут к существующим кнопкам', () => {
  const ui = ['app.js', 'index.html'].map((f) => readFileSync(new URL('../public/' + f, import.meta.url), 'utf8')).join('');
  const labels = QUOTES.filter((q) => q.includes('→')).flatMap((q) => [...q.matchAll(/«([^»]+)»/g)].map((m) => m[1]));
  assert.ok(labels.length > 30);
  assert.deepEqual([...new Set(labels)].filter((l) => !ui.includes(l)), []);
});

test('сумма с недописанными копейками', () => assert.equal(evalExpr('5.'), 5));

test('новая операция встаёт на место, правка не создаёт дубль', () => {
  const ops = [{ id: 5, date: '2026-12-02' }, { id: 3, date: '2026-12-01' }];
  assert.deepEqual(putOp(ops, { id: 6, date: '2026-12-01' }).map((o) => o.id), [5, 6, 3]);
  assert.deepEqual(putOp(ops, { id: 3, date: '2026-12-03', amt: 7 }), [{ id: 3, date: '2026-12-03', amt: 7 }, ops[0]]);
});
