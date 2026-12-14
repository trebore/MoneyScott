// Разбор сообщения вида "2552 продукты рисовая лапша", "+1800 подработки", "100+50*2 обеды каспи".

// Считает "100+50*2" с приоритетом * и /. Скобок нет — в калькуляторе приложения их тоже нет.
export function evalExpr(s) {
  const t = s.replace(/\s+/g, '').replace(/,/g, '.').replace(/×/g, '*').replace(/÷/g, '/').replace(/\.$/, ''); // «5,» — ещё не дописанные копейки
  if (!/^\d+(\.\d+)?([-+*/]\d+(\.\d+)?)*$/.test(t)) return NaN;
  const nums = t.split(/[-+*/]/).map(Number), opsList = t.match(/[-+*/]/g) || [];
  const terms = [nums[0]], signs = [];
  opsList.forEach((o, i) => {
    const n = nums[i + 1];
    if (o === '*') terms.push(terms.pop() * n);
    else if (o === '/') terms.push(terms.pop() / n);
    else { signs.push(o); terms.push(n); }
  });
  return terms.reduce((acc, v, i) => (i === 0 ? v : signs[i - 1] === '+' ? acc + v : acc - v), 0);
}

export function parseEntry(text) {
  // «10 000 продукты»: пробелы между разрядами — часть суммы, иначе записалось бы 10
  text = text.trim().replace(/^(\+?\s*)(\d{1,3}(?:[ \u00a0\u202f]\d{3})+)(?![\dа-яёa-z])/i, (_, plus, n) => plus + n.replace(/\D/g, ''));
  const m = text.match(/^(\+)?\s*(\d[\d.,]*(?:\s*[-+*×/÷]\s*\d[\d.,]*)*)\s*(.*)$/s);
  if (!m) return null;
  const v = evalExpr(m[2]);
  if (!isFinite(v) || v <= 0) return null;
  return { kind: m[1] ? 'inc' : 'exp', amt: Math.round(v * 100), rest: m[3].trim() };
}

// Следующая дата автоплатежа. unit: d — дни, m — месяцы.
// shortcut: месяц от 31-го "съезжает" на 28/30 после короткого месяца; хранить исходный день, если понадобится.
export function addPeriod(date, every, unit) {
  const d = new Date(date + 'T00:00:00Z');
  if (unit === 'm') {
    const day = d.getUTCDate();
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() + every);
    const dim = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    d.setUTCDate(Math.min(day, dim));
  } else d.setUTCDate(d.getUTCDate() + every);
  return d.toISOString().slice(0, 10);
}

// Вставить или заменить операцию, сохранив порядок сервера: новые даты сверху, внутри дня — новые id.
export const putOp = (ops, o) =>
  [...ops.filter((x) => x.id !== o.id), o].sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);

// Случайный выбор без частых повторов. seen — уже показанные, последний — прошлый показ.
// Когда показано всё, забываем только старую половину: недавнее сразу не вернётся. Возвращает новый seen, выбранное — в конце.
export function nextOf(all, seen) {
  let s = seen.filter((x) => all.includes(x));
  if (s.length >= all.length) s = s.slice(-Math.floor(all.length / 2));
  const rest = all.filter((x) => !s.includes(x));
  return [...s, rest[Math.floor(Math.random() * rest.length)]];
}

// Угадывание статьи. hist: [{cat, acc, v — сумма в базовой валюте, date}], ctx: {acc, v (0 — сумма не введена), today}.
// Балл = (частота + 3 × частота с этого счёта) × похожесть суммы на обычные суммы статьи.
// Свежие операции важнее: вес падает вдвое каждые 60 дней.
export function rankCats(cats, hist, ctx) {
  const t = Date.parse(ctx.today), S = {};
  const words = ctx.note ? stems(ctx.note) : [], M = words.length ? wordMemory(hist) : {};
  for (const o of hist) {
    if (!(o.v > 0)) continue;
    const w = 0.5 ** (Math.max(0, t - Date.parse(o.date)) / (60 * 864e5));
    const s = (S[o.cat] ||= { all: 0, acc: 0, sum: 0, sum2: 0 });
    const l = Math.log(o.v);
    s.all += w; if (o.acc === ctx.acc) s.acc += w;
    s.sum += w * l; s.sum2 += w * l * l;
  }
  const score = (c) => {
    const s = S[c.id];
    if (!s) return 0;
    let f = s.all + 3 * s.acc;
    if (ctx.v > 0) {
      // суммы сравниваем в логарифмах: 300 и 600 ближе друг к другу, чем 300 и 41000
      const mu = s.sum / s.all, sd = Math.max(0.5, Math.sqrt(Math.max(0, s.sum2 / s.all - mu * mu)));
      const z = (Math.log(ctx.v) - mu) / sd;
      f *= Math.max(0.001, Math.exp((-z * z) / 2)); // совсем непохожие суммы между собой — по частоте
    }
    // слово из комментария, которое раньше было у этой статьи, поднимает её почти наверняка
    let share = 0;
    for (const w of words) {
      const m = M[w];
      if (m?.[c.id]) share = Math.max(share, m[c.id] / Object.values(m).reduce((a, b) => a + b, 0));
    }
    return f * (1 + 100 * share);
  };
  return cats.map((c) => [c, score(c)]).sort((a, b) => b[1] - a[1] || a[0].name.localeCompare(b[0].name)).map((x) => x[0]);
}

const low = (s) => s.toLowerCase().replace(/ё/g, 'е');

// Слова комментария для «памяти».
// shortcut: вместо морфологии — грубая основа: 4–5 букв без последней (лапша/лапшу → лапш), длинные — первые 5
// (рисовая/рисовую → рисов); заменить словарём, если начнёт путать
const stem = (w) => (w.length > 5 ? w.slice(0, 5) : w.length >= 4 ? w.slice(0, -1) : w);
export const stems = (s) =>
  [...new Set(low(s || '').split(/[^a-zа-я0-9]+/).filter((w) => w.length >= 3).map(stem))];

// Память: слово → {id статьи: сколько раз встречалось}
function wordMemory(hist) {
  const M = {};
  for (const o of hist) if (o.note) for (const w of stems(o.note)) { const m = (M[w] ||= {}); m[o.cat] = (m[o.cat] || 0) + 1; }
  return M;
}

// Уверенная догадка для бота: слово было ≥2 раз и в ≥75% случаев с одной статьёй.
export function catByNote(hist, note) {
  const M = wordMemory(hist);
  let best = null;
  for (const w of stems(note)) {
    const m = M[w];
    if (!m) continue;
    const tot = Object.values(m).reduce((a, b) => a + b, 0);
    for (const [cat, n] of Object.entries(m)) if (n >= 2 && n / tot >= 0.75 && (!best || n > best.n)) best = { cat: Number(cat), n };
  }
  return best;
}

// Статья: полное имя в начале текста, иначе первое слово — начало имени статьи (от 3 букв).
// cats уже отсортированы по частоте использования.
export function matchCat(rest, cats) {
  const r = low(rest);
  const full = [...cats].sort((a, b) => b.name.length - a.name.length)
    .find((c) => r === low(c.name) || r.startsWith(low(c.name) + ' '));
  if (full) return { cat: full, rest: rest.slice(full.name.length).trim() };
  const w = r.split(/\s+/)[0];
  if (w.length < 3) return null;
  const c = cats.find((c) => low(c.name).split(/\s+/).some((x) => x.startsWith(w)));
  return c ? { cat: c, rest: rest.slice(w.length).trim() } : null;
}

// Счёт: первое слово остатка, если оно однозначно начинает имя счёта.
export function matchAcc(rest, accounts) {
  const w = low(rest).split(/\s+/)[0];
  if (w.length < 3) return null;
  const found = accounts.filter((a) => low(a.name).split(/\s+/).some((x) => x.startsWith(w)));
  return found.length === 1 ? { acc: found[0], rest: rest.slice(w.length).trim() } : null;
}
