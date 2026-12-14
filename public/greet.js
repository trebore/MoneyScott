// Приветствие при запуске: город в матовых пастельных тонах, по часам телефона. Города — cities.js.
import { CITIES } from './cities.js';
import { QUOTES } from './quotes.js';
import { nextOf } from './lib.js';

// Картинок нет — сцена рисуется в SVG под размер экрана.

const S = {
  dawn: { hi: 'Доброе утро', sky: ['#bdbbd8', '#e6c8d3', '#fbe0cb'], sun: '#fdeccb', sy: 492, sx: 0.7, far: '#dcbfcd', mid: '#bb9fb9', near: '#8f7d9f', lit: '#ffe7b8', dim: '#a291b0', water: '#d3bacb', cloud: '#f7dcd6', ink: '#463a58', on: 0.16, birds: 1 },
  morning: { hi: 'Доброе утро', sky: ['#b7d3e3', '#d9e9e8', '#f9efdb'], sun: '#fff2c9', sy: 430, sx: 0.74, far: '#c8dade', mid: '#a4c0c7', near: '#7c9da9', lit: '#f3eedd', dim: '#92b0ba', water: '#b7d1d7', cloud: '#f6f6ee', ink: '#2c4a58', on: 0.3, birds: 1 },
  day: { hi: 'Добрый день', sky: ['#a9c8e6', '#cfe1ef', '#eef2ea'], sun: '#fff5d6', sy: 385, sx: 0.78, far: '#c7d7e4', mid: '#a8bfd2', near: '#86a2ba', lit: '#e9f1f4', dim: '#9ab3c8', water: '#b1cce0', cloud: '#f7f9f8', ink: '#2a4560', on: 0.35, birds: 1 },
  sunset: { hi: 'Добрый вечер', sky: ['#a5a1cb', '#dfb0c0', '#f8c9a6', '#fcdcae'], sun: '#fde0a9', sy: 500, sx: 0.3, far: '#d3a0ae', mid: '#a67e9b', near: '#6f5c82', lit: '#ffdf9f', dim: '#80698f', water: '#cf9eac', cloud: '#f3c3bd', ink: '#3d2f55', on: 0.34, birds: 1 },
  evening: { hi: 'Добрый вечер', sky: ['#4b527c', '#7a749f', '#c79db0'], moon: '#f6e9d2', sy: 385, sx: 0.76, far: '#7d749c', mid: '#5c5982', near: '#40426a', lit: '#fbd797', dim: '#4d4f78', water: '#615f8a', cloud: '#8f84a9', ink: '#f8f0f5', on: 0.55, stars: 22 },
  night: { hi: 'Доброй ночи', sky: ['#272f50', '#3c456d', '#666a94'], moon: '#f1ead9', sy: 380, sx: 0.72, far: '#4b537c', mid: '#394168', near: '#2a3153', lit: '#f0d08e', dim: '#343c62', water: '#3a4269', cloud: '#4d557e', ink: '#eef0fa', on: 0.2, stars: 60 },
};

export const sceneOf = (h) => (h < 5 || h >= 23 ? 'night' : h < 8 ? 'dawn' : h < 12 ? 'morning' : h < 17 ? 'day' : h < 20 ? 'sunset' : 'evening');
export const hiOf = (h) => S[sceneOf(h)].hi;

const H = 844, SHORE = 742; // высота холста и линия воды

// W — ширина холста: подбирается под пропорции экрана, город всегда от края до края (высота окна на старте бывает 0)
function draw(p, W, city) {
  let seed = 11;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const r = (a, b) => a + rnd() * (b - a), n = (x) => +x.toFixed(1);
  const path = (d, c, o) => `<path d="${d}" fill="${c}"${o ? ` opacity="${o}"` : ''}/>`;

  // кисти для cities.js: x от середины экрана, h вверх от земли
  const X = (x) => n(W / 2 + x), Y = (h) => n(SHORE - h);
  const poly = (pts, c, o) => path('M' + pts.map(([x, h]) => `${X(x)} ${Y(h)}`).join('L') + 'Z', c, o);
  const k = {
    p, W, X, Y, poly,
    sym: (x, b, prof, c) => poly([...prof.map(([w, h]) => [x - w, b + h]), ...[...prof].reverse().map(([w, h]) => [x + w, b + h])], c), // симметричный профиль: [полуширина, высота]
    rect: (x, h, w, t, c) => `<rect x="${X(x)}" y="${Y(h + t)}" width="${n(w)}" height="${n(t)}" fill="${c}"/>`,
    round: (x, h, w, t, q, c) => `<rect x="${X(x)}" y="${Y(h + t)}" width="${w}" height="${t}" rx="${q}" fill="${c}"/>`,
    oval: (x, h, a, b, c) => `<ellipse cx="${X(x)}" cy="${Y(h)}" rx="${n(a)}" ry="${n(b)}" fill="${c}"/>`,
    line: (pts, c, w, o = 1) => `<path d="M${pts.map(([x, h]) => `${X(x)} ${Y(h)}`).join('L')}" fill="none" stroke="${c}" stroke-width="${w}" stroke-linecap="round" opacity="${o}"/>`,
    dome: (x, h, a, b, c) => path(`M${X(x - a)} ${Y(h)}A${a} ${b} 0 0 1 ${X(x + a)} ${Y(h)}Z`, c),
    arch: (x, h, a, t, c) => path(`M${X(x - a)} ${Y(h)}V${Y(h + t - a)}A${a} ${a} 0 0 1 ${X(x + a)} ${Y(h + t - a)}V${Y(h)}Z`, c),
    onion: (x, h, a, c) => path(`M${X(x - a * 0.6)} ${Y(h)}C${X(x - a * 1.5)} ${Y(h + a * 0.9)} ${X(x - a * 0.5)} ${Y(h + a * 1.5)} ${X(x)} ${Y(h + a * 2.3)}C${X(x + a * 0.5)} ${Y(h + a * 1.5)} ${X(x + a * 1.5)} ${Y(h + a * 0.9)} ${X(x + a * 0.6)} ${Y(h)}Z`, c)
      + k.line([[x, h + a * 2.2], [x, h + a * 2.2 + 8]], c, 1.3) + k.line([[x - 2.5, h + a * 2.2 + 5], [x + 2.5, h + a * 2.2 + 5]], c, 1.3),
    flame: (x, h, c) => path(`M${X(x - 5)} ${Y(h)}C${X(x - 7)} ${Y(h + 8)} ${X(x - 1)} ${Y(h + 10)} ${X(x + 1)} ${Y(h + 18)}C${X(x + 3)} ${Y(h + 10)} ${X(x + 8)} ${Y(h + 8)} ${X(x + 5)} ${Y(h)}Z`, c),
    star: (x, h, a, c) => poly(Array.from({ length: 10 }, (_, i) => { const q = i % 2 ? a * 0.42 : a, t = (Math.PI * i) / 5; return [x + q * Math.sin(t), h + q * Math.cos(t)]; }), c),
    // кремлёвская стена с зубцами; h1 → h2 — верх по концам, b → b2 — низ
    wall: (x1, x2, h1, h2, c, b = 0, b2 = b) => {
      const pts = [[x1, b]], m = Math.round((x2 - x1) / 8), s = (x2 - x1) / m;
      for (let i = 0; i < m; i++) { const x = x1 + i * s, h = h1 + ((h2 - h1) * (i + 0.5)) / m; pts.push([x, h], [x + s * 0.2, h], [x + s * 0.2, h + 7], [x + s * 0.5, h + 4], [x + s * 0.8, h + 7], [x + s * 0.8, h], [x + s, h]); }
      return poly([...pts, [x2, b2]], c);
    },
    // окна дома: часть горит
    wins: (x, w, t, b) => {
      const cols = Math.floor((w - 8) / 10), gap = (w - cols * 5) / (cols + 1);
      let lit = '', dim = '';
      for (let h = t - 11; h > 22; h -= 14) for (let i = 0; i < cols; i++) {
        const s = `M${X(x + gap + i * (5 + gap))} ${Y(b + h)}h5v7h-5z`;
        rnd() < p.on ? (lit += s) : (dim += s);
      }
      return path(dim, p.dim, 0.55) + `<path class="g-lit" d="${lit}" fill="${p.lit}"/>`;
    },
    // рядовая застройка на всю ширину
    row: (w1, w2, h1, h2, c, win) => {
      let out = '';
      for (let x = -W / 2 - 12; x < W / 2 + 12;) {
        const w = r(w1, w2), h = r(h1, h2), kind = rnd();
        out += k.rect(x, 0, w + 0.6, h, c);
        if (kind < 0.22) out += poly([[x, h - 0.5], [x + w / 2, h + w * 0.26], [x + w, h - 0.5]], c);
        else if (kind < 0.4) out += k.rect(x + w * 0.25, h - 0.5, w * 0.5, 9, c);
        if (win) out += k.wins(x, w, h, 0);
        x += w;
      }
      return out;
    },
  };
  const cloud = (x, y, q) => `<g transform="translate(${n(x)} ${y}) scale(${q})"><rect width="118" height="22" rx="11"/><rect x="24" y="-15" width="58" height="32" rx="16"/><rect x="58" y="-8" width="40" height="26" rx="13"/></g>`;
  const c = city(k), sx = W * p.sx, light = p.sun || p.moon, R = p.sun ? 46 : 30;
  let stars = '', trees = '', glints = '';
  for (let i = 0; i < (p.stars || 0); i++) stars += `<circle cx="${n(r(0, W))}" cy="${n(r(20, 470))}" r="${n(r(0.6, 1.7))}" opacity="${n(r(0.3, 0.9))}"/>`;
  if (c.trees !== false) for (let x = -6; x < W + 10; x += r(15, 46)) { const q = r(8, 14); trees += `<ellipse cx="${n(x)}" cy="${n(SHORE - q * 1.05)}" rx="${n(q * 0.8)}" ry="${n(q)}"/><rect x="${n(x - 1)}" y="${n(SHORE - q)}" width="2" height="${n(q)}"/>`; }
  for (let y = SHORE + 10, q = 1; y < H; y += 11, q += 0.35) { const w = r(16, 34) * q; glints += `<rect x="${n(sx - w / 2 + r(-9, 9))}" y="${y}" width="${n(w)}" height="3" rx="1.5"/>`; }
  const bird = (x, y, q) => `<path d="M${n(x)} ${y}q${5 * q} ${-5 * q} ${9 * q} 0q${4 * q} ${-5 * q} ${9 * q} 0"/>`;
  const ground = c.land
    ? `<path d="M0 ${SHORE - 6}Q${n(W * 0.3)} ${SHORE - 18} ${n(W * 0.6)} ${SHORE - 5}T${n(W)} ${SHORE - 8}V${H}H0Z" fill="${p.near}"/><path d="M0 ${SHORE + 44}Q${n(W * 0.4)} ${SHORE + 12} ${n(W)} ${SHORE + 52}V${H}H0Z" fill="#1c1a3c" opacity=".13"/>`
    : `<rect id="g-water" y="${SHORE}" width="${n(W)}" height="${H - SHORE}" fill="${p.water}"/>
      <use href="#g-city" transform="translate(0 ${SHORE * 2}) scale(1 -1)" opacity=".28"/>
      <g fill="${light}" opacity=".5">${glints}</g>
      <rect y="${SHORE}" width="${n(W)}" height="4" fill="${p.near}"/>`;

  return `<svg viewBox="0 0 ${n(W)} ${H}" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
    <defs><linearGradient id="g-sky" x2="0" y2="1">${p.sky.map((s, i) => `<stop offset="${((i / (p.sky.length - 1)) * 0.86).toFixed(2)}" stop-color="${s}"/>`).join('')}</linearGradient></defs>
    <rect width="${n(W)}" height="${H}" fill="url(#g-sky)"/>
    <g fill="${light}">${stars}</g>
    <g class="g-sun" fill="${light}"><circle cx="${n(sx)}" cy="${p.sy}" r="${R * 2.7}" opacity=".16"/><circle cx="${n(sx)}" cy="${p.sy}" r="${R * 1.75}" opacity=".26"/>${p.sun
      ? `<circle cx="${n(sx)}" cy="${p.sy}" r="${R}"/>`
      : `<path d="M${n(sx + 8)} ${p.sy - R}a${R} ${R} 0 1 0 ${R - 8} ${R + 12}a${R * 0.82} ${R * 0.82} 0 0 1 ${8 - R} ${-R - 12}z"/>`}</g>
    <g class="g-cloud" fill="${p.cloud}" opacity=".7">${cloud(W * 0.06, 372, 0.9)}${cloud(W * (p.sun ? 0.6 : 0.2), 296, 0.7)}${cloud(W * 0.4, 452, 1.05)}</g>
    ${p.birds ? `<g class="g-cloud" fill="none" stroke="${p.near}" stroke-width="1.6" stroke-linecap="round" opacity=".7">${bird(W * 0.22, 432, 1)}${bird(W * 0.31, 416, 0.8)}${bird(W * 0.37, 440, 0.65)}</g>` : ''}
    <g class="g-far">${c.far}</g>
    <g id="g-city"><g class="g-mid">${c.mid}</g><g class="g-near">${c.near}</g></g>
    <g fill="${p.near}">${trees}</g><g fill="#1c1a3c" opacity=".2">${trees}</g>
    ${ground}${c.front || ''}</svg>`;
}

// выбранный в «Ещё» город хранится на телефоне; пусто — города по очереди
export const fixedCity = () => { try { const c = localStorage.getItem('city'); return Object.hasOwn(CITIES, c) ? c : ''; } catch { return ''; } };

// следующий город или фраза; что уже показывали, помнит телефон
function next(key, all) {
  let seen = [];
  try { seen = JSON.parse(localStorage.getItem(key)) || []; } catch {}
  seen = nextOf(all, Array.isArray(seen) ? seen : []);
  try { localStorage.setItem(key, JSON.stringify(seen)); } catch {}
  return seen.at(-1);
}

const SHOW = 4000, LONG = 5500; // мс: чтобы успеть прочитать фразу; LONG — для подсказок длиннее 60 знаков; касание закрывает раньше

// until — загрузка данных: заставка держится, пока она не закончится. Касание закрывает сразу.
export function greet(name, until, now = new Date(), city = fixedCity()) {
  city ||= next('cities', Object.keys(CITIES));
  document.querySelector('#greet')?.remove();
  const p = S[sceneOf(now.getHours())], el = document.createElement('div');
  el.id = 'greet';
  el.style.color = p.ink;
  el.innerHTML = draw(p, Math.min(2600, Math.max(300, (H * innerWidth) / (innerHeight || H))), CITIES[city][1]) + '<div class="g-text" role="status"><p></p><b></b><small></small><q></q></div><div class="g-city-name"></div>';
  const [hi, who, date, quote] = el.querySelector('.g-text').children;
  hi.textContent = p.hi + ',';
  who.textContent = name;
  date.textContent = now.toLocaleDateString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' });
  quote.textContent = QUOTES[next('quotes', QUOTES.map((_, i) => i))];
  const label = el.querySelector('.g-city-name');
  label.textContent = CITIES[city][0];
  if (!el.querySelector('#g-water')) label.style.color = '#fff'; // на тёмной земле цвет текста сцены не читается
  document.body.append(el);
  const close = () => { el.classList.add('bye'); setTimeout(() => el.remove(), 450); };
  el.onclick = close;
  Promise.allSettled([until, new Promise((r) => setTimeout(r, quote.textContent.length > 60 ? LONG : SHOW))]).then(close);
}
