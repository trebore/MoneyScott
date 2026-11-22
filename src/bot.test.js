// Запуск: node --test src/
import test from 'node:test';
import assert from 'node:assert/strict';
import { _test } from './bot.js';

const { key, amountOf, reset, rows } = _test;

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
