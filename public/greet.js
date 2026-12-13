// Приветствие при запуске: город на набережной в матовых пастельных тонах, по часам телефона.
// Картинок нет — сцена рисуется в SVG под размер экрана.

const S = {
  dawn: { hi: 'Доброе утро', sky: ['#bdbbd8', '#e6c8d3', '#fbe0cb'], sun: '#fdeccb', sy: 492, sx: 0.7, far: '#dcbfcd', mid: '#bb9fb9', near: '#8f7d9f', lit: '#ffe7b8', dim: '#a291b0', water: '#d3bacb', cloud: '#f7dcd6', ink: '#463a58', on: 0.16, birds: 1 },
  morning: { hi: 'Доброе утро', sky: ['#b7d3e3', '#d9e9e8', '#f9efdb'], sun: '#fff2c9', sy: 430, sx: 0.74, far: '#c8dade', mid: '#a4c0c7', near: '#7c9da9', lit: '#f3eedd', dim: '#92b0ba', water: '#b7d1d7', cloud: '#f6f6ee', ink: '#2c4a58', on: 0.3, birds: 1 },
  day: { hi: 'Добрый день', sky: ['#a9c8e6', '#cfe1ef', '#eef2ea'], sun: '#fff5d6', sy: 330, sx: 0.78, far: '#c7d7e4', mid: '#a8bfd2', near: '#86a2ba', lit: '#e9f1f4', dim: '#9ab3c8', water: '#b1cce0', cloud: '#f7f9f8', ink: '#2a4560', on: 0.35, birds: 1 },
  sunset: { hi: 'Добрый вечер', sky: ['#a5a1cb', '#dfb0c0', '#f8c9a6', '#fcdcae'], sun: '#fde0a9', sy: 500, sx: 0.3, far: '#d3a0ae', mid: '#a67e9b', near: '#6f5c82', lit: '#ffdf9f', dim: '#80698f', water: '#cf9eac', cloud: '#f3c3bd', ink: '#3d2f55', on: 0.34, birds: 1 },
  evening: { hi: 'Добрый вечер', sky: ['#4b527c', '#7a749f', '#c79db0'], moon: '#f6e9d2', sy: 330, sx: 0.76, far: '#7d749c', mid: '#5c5982', near: '#40426a', lit: '#fbd797', dim: '#4d4f78', water: '#615f8a', cloud: '#8f84a9', ink: '#f8f0f5', on: 0.55, stars: 22 },
  night: { hi: 'Доброй ночи', sky: ['#272f50', '#3c456d', '#666a94'], moon: '#f1ead9', sy: 320, sx: 0.72, far: '#4b537c', mid: '#394168', near: '#2a3153', lit: '#f0d08e', dim: '#343c62', water: '#3a4269', cloud: '#4d557e', ink: '#eef0fa', on: 0.2, stars: 60 },
};

export const sceneOf = (h) => (h < 5 || h >= 23 ? 'night' : h < 8 ? 'dawn' : h < 12 ? 'morning' : h < 17 ? 'day' : h < 20 ? 'sunset' : 'evening');

const H = 844, SHORE = 742; // высота холста и линия воды

// W — ширина холста: подбирается под пропорции экрана, город всегда от края до края (высота окна на старте бывает 0)
function draw(p, W) {
  let seed = 11;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const r = (a, b) => a + rnd() * (b - a), n = (x) => x.toFixed(1);

  // ряд домов одним контуром + окна двумя (горят / нет)
  const row = (minW, maxW, minH, maxH, win) => {
    let d = '', lit = '', dim = '';
    for (let x = -12; x < W + 12;) {
      // выше к середине, ниже к краям — силуэт не выглядит забором
      const w = r(minW, maxW), hump = 0.62 + 0.38 * Math.sin((Math.PI * Math.min(W, Math.max(0, x))) / W);
      const h = r(minH, maxH) * hump, y = SHORE - h, kind = rnd(), c = x + w / 2;
      d += `M${n(x)} ${SHORE}V${n(y)}`;
      if (kind < 0.2) d += `L${n(c)} ${n(y - w * 0.32)}L${n(x + w)} ${n(y)}`; // двускатная крыша
      else if (kind < 0.36) d += `H${n(x + w * 0.22)}V${n(y - 11)}H${n(x + w * 0.78)}V${n(y)}H${n(x + w)}`; // надстройка
      else if (kind < 0.48) d += `H${n(c - 1)}V${n(y - 30)}H${n(c + 1)}V${n(y)}H${n(x + w)}`; // антенна
      else if (kind < 0.58) d += `A${n(w / 2)} ${n(w / 2.6)} 0 0 1 ${n(x + w)} ${n(y)}`; // купол
      else d += `H${n(x + w)}`;
      d += `V${SHORE}Z`;
      if (win) {
        const cols = Math.floor((w - 8) / 10), gap = (w - cols * 5) / (cols + 1);
        for (let wy = y + 11; wy < SHORE - 15; wy += 14) for (let i = 0; i < cols; i++) {
          const s = `M${n(x + gap + i * (5 + gap))} ${n(wy)}h5v7h-5z`;
          rnd() < p.on ? (lit += s) : (dim += s);
        }
      }
      x += w + (rnd() < 0.25 ? r(2, 9) : 0);
    }
    return { d, lit, dim };
  };
  const layer = (cls, color, b) => `<g class="${cls}"><path d="${b.d}" fill="${color}"/>${b.dim ? `<path d="${b.dim}" fill="${p.dim}" opacity=".55"/><path class="g-lit" d="${b.lit}" fill="${p.lit}"/>` : ''}</g>`;
  const cloud = (x, y, k) => `<g transform="translate(${n(x)} ${y}) scale(${k})"><rect width="118" height="22" rx="11"/><rect x="24" y="-15" width="58" height="32" rx="16"/><rect x="58" y="-8" width="40" height="26" rx="13"/></g>`;

  const far = row(26, 52, 120, 250), mid = row(32, 58, 90, 205, true), near = row(38, 70, 46, 122, true);
  const sx = W * p.sx, light = p.sun || p.moon, R = p.sun ? 46 : 30;
  let stars = '', trees = '', glints = '';
  for (let i = 0; i < (p.stars || 0); i++) stars += `<circle cx="${n(r(0, W))}" cy="${n(r(20, 470))}" r="${n(r(0.6, 1.7))}" opacity="${n(r(0.3, 0.9))}"/>`;
  for (let x = -6; x < W + 10; x += r(15, 46)) { const q = r(8, 14); trees += `<ellipse cx="${n(x)}" cy="${n(SHORE - q * 1.05)}" rx="${n(q * 0.8)}" ry="${n(q)}"/><rect x="${n(x - 1)}" y="${n(SHORE - q)}" width="2" height="${n(q)}"/>`; }
  for (let y = SHORE + 10, k = 1; y < H; y += 11, k += 0.35) { const w = r(16, 34) * k; glints += `<rect x="${n(sx - w / 2 + r(-9, 9))}" y="${y}" width="${n(w)}" height="3" rx="1.5"/>`; }
  const bird = (x, y, k) => `<path d="M${n(x)} ${y}q${5 * k} ${-5 * k} ${9 * k} 0q${4 * k} ${-5 * k} ${9 * k} 0"/>`;

  return `<svg viewBox="0 0 ${n(W)} ${H}" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
    <defs><linearGradient id="g-sky" x2="0" y2="1">${p.sky.map((c, i) => `<stop offset="${((i / (p.sky.length - 1)) * 0.86).toFixed(2)}" stop-color="${c}"/>`).join('')}</linearGradient></defs>
    <rect width="${n(W)}" height="${H}" fill="url(#g-sky)"/>
    <g fill="${light}">${stars}</g>
    <g class="g-sun" fill="${light}"><circle cx="${n(sx)}" cy="${p.sy}" r="${R * 2.7}" opacity=".16"/><circle cx="${n(sx)}" cy="${p.sy}" r="${R * 1.75}" opacity=".26"/>${p.sun
      ? `<circle cx="${n(sx)}" cy="${p.sy}" r="${R}"/>`
      : `<path d="M${n(sx + 8)} ${p.sy - R}a${R} ${R} 0 1 0 ${R - 8} ${R + 12}a${R * 0.82} ${R * 0.82} 0 0 1 ${8 - R} ${-R - 12}z"/>`}</g>
    <g class="g-cloud" fill="${p.cloud}" opacity=".7">${cloud(W * 0.06, 372, 0.9)}${cloud(W * (p.sun ? 0.6 : 0.2), 296, 0.7)}${cloud(W * 0.4, 462, 1.05)}</g>
    ${p.birds ? `<g class="g-cloud" fill="none" stroke="${p.near}" stroke-width="1.6" stroke-linecap="round" opacity=".7">${bird(W * 0.22, 432, 1)}${bird(W * 0.31, 416, 0.8)}${bird(W * 0.37, 440, 0.65)}</g>` : ''}
    ${layer('g-far', p.far, far)}
    <g id="g-city">${layer('g-mid', p.mid, mid)}${layer('g-near', p.near, near)}</g>
    <g fill="${p.near}">${trees}</g><g fill="#1c1a3c" opacity=".2">${trees}</g>
    <rect y="${SHORE}" width="${n(W)}" height="${H - SHORE}" fill="${p.water}"/>
    <use href="#g-city" transform="translate(0 ${SHORE * 2}) scale(1 -1)" opacity=".28"/>
    <g fill="${light}" opacity=".5">${glints}</g>
    <rect y="${SHORE}" width="${n(W)}" height="4" fill="${p.near}"/></svg>`;
}

const SHOW = 2000; // мс: меньше не успеть прочитать; касание закрывает раньше

// until — загрузка данных: заставка держится, пока она не закончится. Касание закрывает сразу.
export function greet(name, until, now = new Date()) {
  document.querySelector('#greet')?.remove();
  const p = S[sceneOf(now.getHours())], el = document.createElement('div');
  el.id = 'greet';
  el.style.color = p.ink;
  el.innerHTML = draw(p, Math.min(2600, Math.max(300, (H * innerWidth) / (innerHeight || H)))) + '<div class="g-text" role="status"><p></p><b></b><small></small></div>';
  const [hi, who, date] = el.querySelector('.g-text').children;
  hi.textContent = p.hi + ',';
  who.textContent = name;
  date.textContent = now.toLocaleDateString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' });
  document.body.append(el);
  const close = () => { el.classList.add('bye'); setTimeout(() => el.remove(), 450); };
  el.onclick = close;
  Promise.allSettled([until, new Promise((r) => setTimeout(r, SHOW))]).then(close);
}
