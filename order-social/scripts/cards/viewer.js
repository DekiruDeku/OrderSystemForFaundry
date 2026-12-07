// Просмотр карточки поверх стола: затемнение, наклон за курсором, подсказки по зонам,
// у особых карт — «объём»: слои карты стоят на разной глубине, персонаж целиком стоит перед картой,
// огоньки рамки светятся. От Foundry не зависит: тот же файл работает в прототипе и в модуле.
//
//   const viewer = createCardViewer();
//   viewer.show(def, { from: rect, sound: true, calm: false, depth: 1, zones: false, hint, onClose });
//   viewer.close();
//
// def: { id, title, tier: 'flat' | 'pop' | 'foe', accent, base, meta?, hot: [...] }
//   base — папка карты (в ней meta.json и слои, их пишет tools/cards/make-card.mjs);
//   meta — готовое описание вместо файла (так показывают одиночную картинку);
//   hot  — зоны с подсказками: { zone: 'role' | 'socket' | 'medal' | 'name' | 'org' | 'tplate' | 'term:<слово>' }
//          или { box: [x0, y0, x1, y1] } в пикселях холста, плюс kicker, title, body, src.

// Размер холста открытой карты (у карт из шаблона 2062×2803). Открыта всегда одна карта, поэтому значения общие.
let CANVAS_W = 2062, CANVAS_H = 2803;
const REF_H = 800;                 // для этой высоты карты заданы глубины и перспектива

const TIER = {
  flat: { tilt: 8,  idle: false, trauma: 0,    fly: 420, zeta: 0.8 },
  pop:  { tilt: 15, idle: true,  trauma: 0.45, fly: 560, zeta: 0.5 },
  foe:  { tilt: 15, idle: true,  trauma: 0.8,  fly: 620, zeta: 0.46 },
};

// Глубина слоёв, px при высоте карты 800. Число — слой параллелен карте.
// { top, bottom } — слой персонажа, вся фигура одним куском на наклонной плоскости: у низа фигуры
// (строка hinge из meta.json) глубина bottom, у верхнего края холста — top. Вся фигура стоит перед рамкой
// и вся сдвигается при наклоне: голова сильнее, ноги слабее, как фигурка в книжке-раскладушке.
// Плашки стоят чуть впереди фигуры в своём месте, поэтому верхние выше нижних.
const DEPTH = {
  npc:     { bg: -18, frame: 0, lights: 0, char: { top: 54, bottom: 12 }, name: 26, role: 62, socket: 64, medal: 72, mlights: 72 },
  villain: { bg: -8, frame: 0, lights: 0, tplate: 5, panel: 16, org: 24, char: { top: 58, bottom: 5 }, title: 68 },
};
const PAD = { char: 150, lights: 16, mlights: 16 };         // запас вокруг слоя, px холста (персонажу больше: он «толкается» вперёд при выходе)

// Зоны подсказок в пикселях холста. У карт героев шаблон один, поэтому координаты общие.
const ZONES = {
  npc: {
    role:   { layer: 'role',   box: [188, 163, 1002, 330], r: '14% / 50%' },
    socket: { layer: 'socket', box: [1002, 149, 1208, 355], r: '50%' },
    medal:  { layer: 'medal',  box: [1478, 179, 1870, 571], r: '50%' },
    name:   { layer: 'name',   box: [178, 2422, 1885, 2676], r: '6% / 30%' },
  },
};

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/* Прямоугольники зоны в пикселях холста 2062×2803: зона шаблона, знак организации, плашка названия
   или выделенное слово описания (terms — из meta.json). Этим же пользуется окно мастера. */
export function zoneRects(zone, terms = []) {
  zone = String(zone || '');
  if (zone.startsWith('term:')) {
    const t = terms.find((x) => x.text === zone.slice(5));
    return t ? t.rects.map(([x, y, w, h]) => [x - 8, y - 4, x + w + 8, y + h + 4]) : [];
  }
  if (zone === 'org') return [[900, 1734, 1162, 1918]];
  if (zone === 'tplate') return [[166, 168, 1895, 332]];
  return ZONES.npc[zone] ? [ZONES.npc[zone].box] : [];
}

// Матрица слоя на плоскости Z = z0 + k·(ys − Y). Подобрана так, что при взгляде прямо слой проецируется
// ровно туда же, где он лежит на плоской карте. Объём виден только при наклоне: композиция карты не меняется.
function planeMatrix(W, H, P, z0, k, ys) {
  const cx = W / 2, cy = H / 2;
  const A = P - z0 - k * (ys - cy);
  const B = P + k * cy;
  const m = [
    A, 0, 0, 0,
    -k * cx, A - k * cy, -P * k, -k,
    0, 0, 1, 0,
    cx * B - A * cx, cy * B - A * cy, P * (z0 + k * ys), B,
  ];
  return `matrix3d(${m.map((v) => +(v / B).toPrecision(10)).join(',')})`;
}

// ---------- звук: низкий регистр, шум через фильтры, без «аркадных» писков ----------
function makeAudio() {
  let ctx = null, bus = null;
  const get = () => {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass'; lp.frequency.value = 3000; lp.Q.value = 0.5;
      bus = ctx.createGain(); bus.gain.value = 0.9;
      bus.connect(lp); lp.connect(ctx.destination);
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  };
  const noise = (c, dur) => {
    const n = Math.max(1, Math.floor(c.sampleRate * dur));
    const buf = c.createBuffer(1, n, c.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
    const src = c.createBufferSource(); src.buffer = buf;
    return src;
  };
  const env = (c, now, peak, attack, dur) => {
    const g = c.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.exponentialRampToValueAtTime(peak, now + attack);
    g.gain.exponentialRampToValueAtTime(0.001, now + dur);
    g.connect(bus);
    return g;
  };
  const sweep = (from, to, dur, peak, q = 1.3, at = 0.4) => {
    const c = get(); if (!c) return;
    const now = c.currentTime;
    const src = noise(c, dur);
    const f = c.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = q;
    f.frequency.setValueAtTime(from, now);
    f.frequency.exponentialRampToValueAtTime(to, now + dur);
    const g = env(c, now, peak, dur * at, dur);
    src.connect(f); f.connect(g);
    src.onended = () => g.disconnect();
    src.start(now); src.stop(now + dur + 0.02);
  };
  const tone = (type, freq, toFreq, dur, peak, attack = 0.005, cutoff = 0) => {
    const c = get(); if (!c) return;
    const now = c.currentTime;
    const o = c.createOscillator(); o.type = type;
    o.frequency.setValueAtTime(freq, now);
    if (toFreq) o.frequency.exponentialRampToValueAtTime(toFreq, now + dur);
    const g = env(c, now, peak, attack, dur);
    if (cutoff) {
      const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = cutoff; f.Q.value = 0.7;
      o.connect(f); f.connect(g);
    } else o.connect(g);
    o.onended = () => g.disconnect();
    o.start(now); o.stop(now + dur + 0.03);
  };
  return {
    whoosh(heavy) { sweep(heavy ? 150 : 220, heavy ? 760 : 980, heavy ? 0.4 : 0.28, heavy ? 0.16 : 0.1); },
    land(weight) {                                       // глухой удар: синус уходит вниз + короткий щелчок шума
      tone('sine', 84, 44, 0.26, 0.14 + 0.2 * weight);
      sweep(520, 300, 0.06, 0.05 + 0.06 * weight, 0.8, 0.1);
    },
    rise() {                                             // герой: низкая квинта с мягкой атакой
      tone('triangle', 110, 0, 1.0, 0.085, 0.09, 1100);
      tone('triangle', 164.81, 0, 1.0, 0.06, 0.12, 1100);
      tone('sine', 220, 0, 0.8, 0.03, 0.16);
    },
    dread() {                                            // злодей: два низких тона с биением и гул
      tone('sawtooth', 46.25, 41, 1.2, 0.2, 0.12, 170);
      tone('sawtooth', 49, 43.6, 1.2, 0.16, 0.12, 170);
      sweep(260, 120, 0.9, 0.05, 0.8, 0.25);
    },
    tick() { sweep(900, 820, 0.035, 0.045, 1.5, 0.12); },
    close() { sweep(620, 190, 0.2, 0.07, 1.2, 0.3); },
  };
}

export function createCardViewer({ host = document.body } = {}) {
  const audio = makeAudio();
  const metaCache = new Map();
  let live = null;                                       // состояние открытой карты

  const loadMeta = async (def) => {
    if (def.meta) return def.meta;
    if (!metaCache.has(def.base)) {
      metaCache.set(def.base, fetch(`${def.base}/meta.json`).then((r) => { if (!r.ok) throw new Error(`нет файла ${def.base}/meta.json`); return r.json(); }));
    }
    return metaCache.get(def.base);
  };

  const el = (tag, cls, parent) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (parent) parent.appendChild(n);
    return n;
  };

  // К какому слою прикрепить свою зону мастера: к плашке, если зона на ней, иначе к персонажу или рамке.
  function pickLayer(meta, box) {
    if (meta.mode === 'flat') return 'full';
    const cx = (box[0] + box[2]) / 2, cy = (box[1] + box[3]) / 2;
    const inside = (l) => l && l.box && cx >= l.box[0] && cx <= l.box[2] && cy >= l.box[1] && cy <= l.box[3];
    const by = (id) => meta.layers.find((x) => x.id === id);
    for (const id of ['medal', 'socket', 'role', 'name', 'title', 'org', 'panel', 'tplate', 'char']) if (inside(by(id))) return id;
    return 'frame';
  }
  function zoneOf(meta, h) {
    const flat = meta.mode === 'flat';
    if (Array.isArray(h.box)) return [{ layer: pickLayer(meta, h.box), box: h.box, r: h.r || '12px' }];
    const zone = String(h.zone || '');
    if (zone.startsWith('term:')) {
      const t = (meta.terms || []).find((x) => x.text === zone.slice(5));
      if (!t) return null;
      // слово может переноситься на две строки — тогда зон две, подсказка одна
      return t.rects.map(([x, y, w, hh]) => ({ layer: flat ? 'full' : 'panel', box: [x - 8, y - 4, x + w + 8, y + hh + 4], r: '10px' }));
    }
    if (zone === 'org' || zone === 'tplate') {
      const box = zone === 'org' ? [900, 1734, 1162, 1918] : [166, 168, 1895, 332];
      return [{ layer: flat ? 'full' : zone, box, r: zone === 'org' ? '16% / 22%' : '4% / 40%' }];
    }
    const z = ZONES.npc[zone];
    return z ? [{ ...z, layer: flat ? 'full' : z.layer }] : null;
  }

  async function show(def, opts = {}) {
    if (live) close(true);
    const tier = TIER[def.tier] || TIER.flat;
    const calm = opts.calm ?? matchMedia('(prefers-reduced-motion: reduce)').matches;
    const root = el('div', 'ocv');
    root.dataset.tier = def.tier;
    root.dataset.state = 'pre';
    root.style.setProperty('--acc', def.accent || '#41f7ff');
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-label', `Карточка: ${def.title}`);
    root.tabIndex = -1;
    root.classList.toggle('is-calm', calm);
    root.classList.toggle('show-zones', !!opts.zones);

    el('div', 'ocv-dim', root);
    el('div', 'ocv-rays', root);
    el('div', 'ocv-flash', root);
    const stage = el('div', 'ocv-stage', root);
    el('div', 'ocv-ring', stage);
    const fly = el('div', 'ocv-fly', stage);
    const shadow = el('div', 'ocv-shadow', fly);
    const card = el('div', 'ocv-card', fly);
    const lead = el('div', 'ocv-lead', root);
    const leadLine = el('i', 'ocv-lead-line', lead);
    const tip = el('div', 'ocv-tip', root);
    tip.id = 'ocv-tip'; tip.setAttribute('role', 'tooltip');
    const tipIn = el('div', 'ocv-tip-in', el('div', 'ocv-tip-shell', tip));
    const tKicker = el('span', 'ocv-tip-kicker', tipIn);
    const tTitle = el('strong', 'ocv-tip-title', tipIn);
    const tBody = el('p', 'ocv-tip-body', tipIn);
    const tSrc = el('span', 'ocv-tip-src', tipIn);
    const closeBtn = el('button', 'ocv-close', root);
    closeBtn.type = 'button';
    closeBtn.append('Закрыть');
    el('kbd', '', closeBtn).textContent = 'Esc';
    const hint = el('p', 'ocv-hint', root);
    hint.textContent = opts.hint ? opts.hint : def.hot && def.hot.length
      ? 'Наведите курсор на плашки и знаки карты: появится пояснение'
      : 'Подвигайте курсором, чтобы рассмотреть карту';

    const S = live = {
      root, def, tier, calm, opts, stage, fly, card, shadow, tip, lead, leadLine,
      layers: [], hots: [], glares: [], lit: [], raf: 0, closed: false,
      rx: 0, ry: 0, vrx: 0, vry: 0,                      // наклон, градусы
      g: 0, vg: 0, gTo: 0,                               // «надутость» объёма 0…1
      trauma: 0, shakeT: 0,
      ptr: null, ptrAt: 0, active: null, hideAt: 0,
      t0: 0, phase: 'load', returnFocus: document.activeElement,
      depth: opts.depth ?? 1, sound: opts.sound !== false,
    };

    host.appendChild(root);
    root.focus({ preventScroll: true });
    requestAnimationFrame(() => { if (!S.closed) root.dataset.state = 'open'; });

    // --- события ---
    const onKey = (e) => {
      e.stopPropagation();                               // пока карта на экране, клавиши не уходят в горячие клавиши стола
      if (e.key === 'Escape') { e.preventDefault(); close(false, true); return; }
      if (e.key !== 'Tab') return;
      const f = [...root.querySelectorAll('button')].filter((b) => b.tabIndex !== -1);
      if (!f.length) return;
      const i = f.indexOf(document.activeElement);
      e.preventDefault();
      f[(i + (e.shiftKey ? -1 : 1) + f.length) % f.length].focus();
    };
    const onMove = (e) => { S.ptr = { x: e.clientX, y: e.clientY }; S.ptrAt = performance.now(); };
    const onLeave = () => { S.ptr = null; };
    const onDown = (e) => {
      // клик мимо карты закрывает; клик по карте — нет
      const r = S.rect;
      if (e.target.closest('.ocv-hot, .ocv-close')) return;
      if (r && e.clientX > r.l && e.clientX < r.r && e.clientY > r.t && e.clientY < r.b) return;
      close();
    };
    root.addEventListener('keydown', onKey);
    root.addEventListener('pointermove', onMove);
    root.addEventListener('pointerleave', onLeave);
    root.addEventListener('pointerdown', onDown);
    closeBtn.addEventListener('click', () => close());
    const onResize = () => layout(S);
    window.addEventListener('resize', onResize);
    // Esc закрывает карту, где бы ни стоял фокус: интерфейс стола может забрать его себе уже после показа
    const onDocKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); close(false, true); } };
    document.addEventListener('keydown', onDocKey, true);
    S.cleanup = () => { window.removeEventListener('resize', onResize); document.removeEventListener('keydown', onDocKey, true); };

    // --- слои ---
    let meta;
    try { meta = S.meta = await loadMeta(def); } catch (e) { console.error('Просмотр карточки |', e); metaCache.delete(def.base); close(true); return; }
    if (S.closed) return;
    [CANVAS_W, CANVAS_H] = meta.canvas || [2062, 2803];
    S.frame = meta.frame || [0, 0, CANVAS_W, CANVAS_H];       // видимый контур карты на холсте
    // Слой занимает только свой прямоугольник холста (с запасом), а не всю карту. Плоскости слоёв стоят
    // на разной глубине и под разным наклоном: прямоугольники во всю карту пересекались бы в пространстве,
    // и браузеру пришлось бы резать их по линии пересечения. Содержимое внутри лежит в координатах холста.
    const add = (id, order, box) => {
      const n = el('div', 'ocv-layer', card);
      n.dataset.l = id;
      const pad = PAD[id] ?? 44;
      const b = box ? [box[0] - pad, box[1] - pad, box[2] + pad, box[3] + pad] : [0, 0, CANVAS_W, CANVAS_H];
      const bw = b[2] - b[0], bh = b[3] - b[1];
      n.style.left = (b[0] / CANVAS_W * 100) + '%';
      n.style.top = (b[1] / CANVAS_H * 100) + '%';
      n.style.width = (bw / CANVAS_W * 100) + '%';
      n.style.height = (bh / CANVAS_H * 100) + '%';
      n.style.transformOrigin = `${-b[0] / bw * 100}% ${-b[1] / bh * 100}%`;   // точка отсчёта матрицы — угол холста
      const inner = el('div', 'ocv-layer-in', n);
      inner.style.left = (-b[0] / bw * 100) + '%';
      inner.style.top = (-b[1] / bh * 100) + '%';
      inner.style.width = (CANVAS_W / bw * 100) + '%';
      inner.style.height = (CANVAS_H / bh * 100) + '%';
      const rec = { id, node: n, inner, order };
      S.layers.push(rec);
      return rec;
    };
    const imgs = [];
    meta.layers.forEach((l, i) => {
      const rec = add(l.id, i, meta.mode === 'flat' || l.id === 'bg' || l.id === 'frame' ? null : l.box);
      const im = el('img', '', rec.inner);
      im.alt = ''; im.decoding = 'async'; im.draggable = false;
      im.src = l.url ?? `${def.base}/${l.src}`;
      imgs.push(im);
      // Блик. У плоской карты он один, на всю карту. У объёмной — на фоне и на рамке (по её маске);
      // персонаж стоит перед картой, блик карты на него не ложится.
      const glare = (kind, k) => {
        const box = el('div', 'ocv-glare', add('glare-' + kind, i + 0.5).inner);
        box.dataset.kind = kind;
        S.glares.push({ spot: el('div', 'ocv-glare-spot', box), k });
        return box;
      };
      if (l.id === 'full') {
        const f = S.frame, gb = glare('card', 1);
        gb.style.left = (f[0] / CANVAS_W * 100) + '%'; gb.style.top = (f[1] / CANVAS_H * 100) + '%';
        gb.style.right = ((CANVAS_W - f[2]) / CANVAS_W * 100) + '%'; gb.style.bottom = ((CANVAS_H - f[3]) / CANVAS_H * 100) + '%';
      }
      else if (l.id === 'bg') glare('bg', 0.65);
      else if (l.id === 'frame') {
        const box = glare('frame', 1.5);
        box.style.webkitMaskImage = box.style.maskImage = `url("${im.src}")`;
      }
    });
    if (meta.mode !== 'flat') {
      // пылинки на двух плоскостях перед картой; случайность с фиксированным зерном, чтобы картинка не прыгала
      let seed = 7 + def.id.length * 13;
      const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
      [96, 138].forEach((z, pi) => {
        const rec = add('motes' + pi, 50 + pi);
        rec.z = z;
        for (let i = 0; i < 7; i++) {
          const m = el('span', 'ocv-mote', rec.inner);
          m.style.left = (8 + rnd() * 84).toFixed(1) + '%';
          m.style.top = (6 + rnd() * 80).toFixed(1) + '%';
          m.style.setProperty('--s', (2 + rnd() * 3).toFixed(1) + 'px');
          m.style.setProperty('--o', (0.35 + rnd() * 0.45).toFixed(2));
        }
      });
    }

    S.lit = S.layers.filter((l) => /lights$/.test(l.id));       // слои огоньков: рамка и медальон

    // --- зоны подсказок ---
    let hi = 0;
    for (const h of def.hot || []) {
      const zs = zoneOf(meta, h);
      if (!zs) continue;
      const group = [];
      zs.forEach((z, zi) => {
        const lay = S.layers.find((l) => l.id === z.layer);
        if (!lay) return;
        const b = el('button', 'ocv-hot', lay.inner);
        b.type = 'button';
        const [x0, y0, x1, y1] = z.box;
        b.style.left = (x0 / CANVAS_W * 100) + '%';
        b.style.top = (y0 / CANVAS_H * 100) + '%';
        b.style.width = ((x1 - x0) / CANVAS_W * 100) + '%';
        b.style.height = ((y1 - y0) / CANVAS_H * 100) + '%';
        b.style.setProperty('--r', z.r || '10%');
        b.style.setProperty('--i', hi);
        b.setAttribute('aria-label', [h.kicker, h.title].filter(Boolean).join(': '));
        if (zi > 0) { b.tabIndex = -1; b.setAttribute('aria-hidden', 'true'); }
        const rec = { node: b, h, box: z.box, group };
        group.push(rec);
        S.hots.push(rec);
        // Рамка зоны загорается сразу (CSS :hover), сама подсказка — через 90 мс: пока курсор просто
        // проходит по карте, подсказки не мелькают. С зоны на зону переход мгновенный.
        b.addEventListener('pointerenter', (e) => {
          if (e.pointerType === 'mouse' && !S.active) { S.pend = rec; S.pendAt = performance.now() + 90; }
          else activate(S, rec, false);
        });
        b.addEventListener('pointerleave', () => { if (S.pend === rec) S.pend = null; deactivate(S, rec); });
        b.addEventListener('focus', () => activate(S, rec, true));
        b.addEventListener('blur', () => deactivate(S, rec, true));
        // касание: первое открывает подсказку, повторное закрывает (мышь и клавиатура работают через наведение и фокус)
        b.addEventListener('click', (e) => {
          if (e.pointerType !== 'touch' && e.pointerType !== 'pen') return;
          if (S.active === rec && performance.now() - rec.onAt > 350) deactivate(S, rec, true);
          else activate(S, rec, true);
        });
      });
      hi++;
    }
    S.tipParts = { tKicker, tTitle, tBody, tSrc };

    layout(S);
    await Promise.all(imgs.map((im) => im.decode().catch(() => {})));
    if (S.closed) return;
    start(S);
  }

  // ---------- размеры, перспектива, матрицы слоёв ----------
  function layout(S) {
    const vw = window.innerWidth, vh = window.innerHeight;
    // видимая часть карты (без прозрачного поля вокруг) занимает до 89% высоты окна и до 88% ширины
    const f = S.frame || [0, 0, CANVAS_W, CANVAS_H];
    const fh = (f[3] - f[1]) / CANVAS_H, fw = (f[2] - f[0]) / CANVAS_W;
    const H = Math.min(vh * 0.89 / fh, (vw * 0.88 / fw) * CANVAS_H / CANVAS_W, 1100 / fh);
    const W = H * CANVAS_W / CANVAS_H;
    S.W = W; S.H = H; S.k = H / REF_H;
    S.P = 1500 * S.k;
    S.stage.style.width = W + 'px';
    S.stage.style.height = H + 'px';
    S.fly.style.perspective = S.P + 'px';
    S.cx = vw / 2; S.cy = vh / 2;
    // видимый контур карты (без прозрачного поля), в покое
    S.rect = {
      l: S.cx - W / 2 + W * f[0] / CANVAS_W, r: S.cx - W / 2 + W * f[2] / CANVAS_W,
      t: S.cy - H / 2 + H * f[1] / CANVAS_H, b: S.cy - H / 2 + H * f[3] / CANVAS_H,
    };
    matrices(S);
    if (S.active) placeTip(S, S.active);
  }

  function matrices(S) {
    if (!S.meta || S.meta.mode === 'flat') return;
    const plan = DEPTH[S.meta.kind] || {};
    const amt = S.k * S.depth * S.g;
    const hinge = ((S.meta.data.hinge || CANVAS_H) / CANVAS_H) * S.H;
    for (const l of S.layers) {
      const spec = l.z !== undefined ? l.z : plan[l.id] ?? 0;
      const eps = l.order * 0.08;                        // совпадающие по глубине слои идут в порядке вёрстки
      let m;
      if (typeof spec === 'object') {
        const z0 = spec.bottom * amt + eps, zt = spec.top * amt + eps;
        const k = S.P * (zt - z0) / (S.P * hinge - zt * (S.H / 2));
        m = planeMatrix(S.W, S.H, S.P, z0, k, hinge);
      } else m = planeMatrix(S.W, S.H, S.P, spec * amt + eps, 0, 0);
      l.node.style.transform = m;
    }
  }

  // ---------- выход карты ----------
  function start(S) {
    const { root, fly, tier, calm, opts } = S;
    S.t0 = performance.now();
    S.phase = 'fly';
    root.classList.add('is-flying');
    if (calm) {
      S.g = S.gTo = 1; matrices(S);
      S.phase = 'ready';
      root.classList.add('is-landed', 'is-popped', 'is-ready');
    } else {
      // карта вылетает оттуда, где по ней кликнули (или снизу), ребром к зрителю, и раскрывается пружиной
      const from = opts.from;
      const dx = from ? from.left + from.width / 2 - S.cx : 0;
      const dy = from ? from.top + from.height / 2 - S.cy : window.innerHeight * 0.55;
      const sc = from ? clamp(from.height / S.H, 0.12, 0.5) : 0.5;
      S.flyAnim = fly.animate([
        { transform: `translate(${dx}px, ${dy}px) scale(${sc}) rotate(${dx < 0 ? 9 : -9}deg)`, opacity: 0 },
        { opacity: 1, offset: 0.25 },
        { transform: 'none', opacity: 1 },
      ], { duration: tier.fly, easing: 'cubic-bezier(.16, 1, .3, 1)', fill: 'backwards' });
      S.ry = dx < 0 ? 78 : -78; S.rx = 12;
      if (S.sound) audio.whoosh(S.def.tier !== 'flat');
    }
    S.last = performance.now();
    S.raf = requestAnimationFrame((t) => frame(S, t));
  }

  function land(S) {
    S.phase = 'land';
    S.root.classList.add('is-landed');
    S.trauma = S.tier.trauma;
    if (S.sound) audio.land(S.tier.trauma);
  }
  function pop(S) {
    S.phase = 'pop';
    S.root.classList.add('is-popped');
    if (S.meta.mode !== 'flat') {
      S.gTo = 1;
      S.vry += S.ry >= 0 ? -150 : 150;                   // качнуть карту, чтобы объём сразу было видно
      S.vrx -= 70;
      if (S.sound) (S.def.tier === 'foe' ? audio.dread() : audio.rise());
    }
  }

  // ---------- кадр ----------
  function frame(S, now) {
    if (S.closed) return;
    S.raf = requestAnimationFrame((t) => frame(S, t));
    const dt = clamp((now - S.last) / 1000, 0.001, 1 / 30);
    S.last = now;
    const t = now - S.t0;
    const { tier } = S;

    if (S.phase === 'fly' && t >= tier.fly * 0.62) land(S);                // пружина к этому моменту почти раскрыла карту
    else if (S.phase === 'land' && t >= tier.fly * 0.62 + 90) pop(S);      // короткая пауза после удара
    else if (S.phase === 'pop' && t >= tier.fly + 520) { S.phase = 'ready'; S.root.classList.add('is-ready'); }

    // цель наклона: курсор, а без него у особых карт — медленное покачивание
    let trx = 0, tryy = 0;
    if (!S.calm && S.phase === 'ready') {
      const idle = !S.ptr || now - S.ptrAt > 2600;
      if (S.ptr && !idle) {
        const hold = S.active ? 0.3 : 1;                 // над зоной карта почти замирает, чтобы зона не убегала
        tryy = clamp((S.ptr.x - S.cx) / (S.W * 0.75), -1, 1) * tier.tilt * hold;
        trx = -clamp((S.ptr.y - S.cy) / (S.H * 0.6), -1, 1) * tier.tilt * hold;
      } else if (tier.idle && !S.active) {
        const s = now / 1000;
        tryy = Math.sin(s * 0.62) * 6.5;
        trx = Math.sin(s * 0.9 + 1.3) * 3.6;
      }
    }
    // пружина наклона: при выходе упругая, потом спокойная
    const entering = S.phase !== 'ready';
    const stiff = entering ? 150 : 95;
    const damp = 2 * (entering ? tier.zeta : 0.86) * Math.sqrt(stiff);
    for (let i = 0; i < 2; i++) {
      const h = dt / 2;
      S.vrx += (stiff * (trx - S.rx) - damp * S.vrx) * h; S.rx += S.vrx * h;
      S.vry += (stiff * (tryy - S.ry) - damp * S.vry) * h; S.ry += S.vry * h;
    }
    S.card.style.transform = `rotateX(${S.rx.toFixed(3)}deg) rotateY(${S.ry.toFixed(3)}deg)`;

    // объём «надувается» пружиной с перелётом
    if (S.g !== S.gTo || Math.abs(S.vg) > 0.001) {
      const ks = 80, kd = 2 * 0.42 * Math.sqrt(ks);
      S.vg += (ks * (S.gTo - S.g) - kd * S.vg) * dt; S.g += S.vg * dt;
      if (Math.abs(S.gTo - S.g) < 0.0008 && Math.abs(S.vg) < 0.004) { S.g = S.gTo; S.vg = 0; }
      matrices(S);
    }

    // блик и тень идут против наклона, как от неподвижной лампы
    const nx = clamp(S.ry / tier.tilt, -1.4, 1.4), ny = clamp(S.rx / tier.tilt, -1.4, 1.4);
    const gt = `translate(${(-nx * 26).toFixed(2)}%, ${(ny * 22 - 6).toFixed(2)}%)`;
    const go = 0.16 + Math.min(0.5, Math.hypot(nx, ny) * 0.42);
    for (const gl of S.glares) {
      gl.spot.style.transform = gt;
      gl.spot.style.opacity = Math.min(1, go * gl.k).toFixed(3);
    }
    // огоньки горят ровно и чуть ярче, когда карта повёрнута к свету
    if (S.lit.length) { const lo = (0.74 + 0.26 * Math.min(1, Math.hypot(nx, ny))).toFixed(3); for (const l of S.lit) l.inner.style.opacity = lo; }
    S.shadow.style.transform = `translate(${(S.ry * 1.5).toFixed(1)}px, ${(24 - S.rx * 1.5).toFixed(1)}px)`;

    // тряска экрана от удара: двигается сцена, затухает сама
    if (S.trauma > 0) {
      S.trauma = Math.max(0, S.trauma - dt * 2.4);
      S.shakeT += dt * 34;
      const sh = S.trauma * S.trauma;
      S.stage.style.transform = `translate(${(14 * sh * Math.sin(S.shakeT * 1.7)).toFixed(2)}px, ${(10 * sh * Math.sin(S.shakeT * 2.3)).toFixed(2)}px) rotate(${(0.9 * sh * Math.sin(S.shakeT * 1.1)).toFixed(3)}deg)`;
      if (S.trauma === 0) S.stage.style.transform = '';
    }

    if (S.pend && now >= S.pendAt) { const rec = S.pend; S.pend = null; activate(S, rec, false); }
    if (S.active) drawLead(S, S.active);
    if (S.hideAt && now >= S.hideAt) hideTip(S);
  }

  // ---------- подсказки ----------
  function activate(S, rec, instant) {
    S.hideAt = 0;
    if (S.active === rec) return;
    const first = !S.active;
    if (S.active) S.active.group.forEach((r) => r.node.classList.remove('is-on'));
    S.active = rec;
    rec.onAt = performance.now();
    rec.group.forEach((r) => r.node.classList.add('is-on'));
    const { tKicker, tTitle, tBody, tSrc } = S.tipParts;
    tKicker.textContent = rec.h.kicker || '';
    tTitle.textContent = rec.h.title || '';
    tBody.textContent = rec.h.body || '';
    tSrc.textContent = rec.h.src || '';
    rec.node.setAttribute('aria-describedby', 'ocv-tip');
    placeTip(S, rec);
    S.tip.classList.add('is-on');
    if (S.sound && (first || !instant)) audio.tick();
  }
  function deactivate(S, rec, now) {
    if (S.active !== rec) return;
    S.hideAt = performance.now() + (now ? 0 : 140);      // короткая задержка: курсор успевает перейти на соседнюю зону
    if (S.closed || !S.raf) hideTip(S);
  }
  function hideTip(S) {
    S.hideAt = 0; S.pend = null;
    if (S.active) {
      S.active.group.forEach((r) => r.node.classList.remove('is-on'));
      S.active.node.removeAttribute('aria-describedby');
    }
    S.active = null;
    S.tip.classList.remove('is-on');
    S.lead.classList.remove('is-on');
    S.root.classList.remove('tip-docked');
  }
  // Подсказка стоит сбоку от карты, на уровне зоны, и не двигается вместе с наклоном: так её удобно читать.
  function placeTip(S, rec) {
    const vw = window.innerWidth, vh = window.innerHeight;
    const [x0, y0, x1, y1] = rec.box;
    const left = (x0 + x1) / 2 < CANVAS_W / 2 - 40;
    const gutter = left ? S.rect.l : vw - S.rect.r;
    const tip = S.tip;
    if (gutter < 290) {
      tip.dataset.side = 'dock';
      tip.style.width = '';
      const h = tip.offsetHeight, w = tip.offsetWidth;
      // плашка встаёт у того края окна, который дальше от зоны, чтобы не закрыть саму зону
      const low = S.cy - S.H / 2 + ((y0 + y1) / 2 / CANVAS_H) * S.H > vh * 0.5;
      tip.style.transform = `translate(${Math.round((vw - w) / 2)}px, ${Math.round(low ? 66 : vh - h - 14)}px)`;
      S.root.classList.add('tip-docked');
      S.lead.classList.remove('is-on');
      rec.anchor = null;
      return;
    }
    tip.dataset.side = left ? 'left' : 'right';
    const w = Math.min(310, gutter - 64);
    tip.style.width = w + 'px';
    const h = tip.offsetHeight;
    const cyZone = S.cy - S.H / 2 + ((y0 + y1) / 2 / CANVAS_H) * S.H;
    const y = clamp(cyZone - h / 2, left ? 16 : 74, vh - h - 16);   // справа сверху стоит кнопка «Закрыть»
    const x = left ? S.rect.l - 44 - w : S.rect.r + 44;
    tip.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
    rec.anchor = { x: left ? x + w : x, y: clamp(cyZone, y + 16, y + h - 16), left };
    S.lead.classList.add('is-on');
    drawLead(S, rec);
  }
  function drawLead(S, rec) {
    if (!rec.anchor) return;
    const r = rec.node.getBoundingClientRect();           // зона движется вместе с наклоном, выноска идёт за ней
    const ax = rec.anchor.left ? r.left : r.right;
    const ay = r.top + r.height / 2;
    const dx = rec.anchor.x - ax, dy = rec.anchor.y - ay;
    S.lead.style.transform = `translate(${ax.toFixed(1)}px, ${ay.toFixed(1)}px) rotate(${Math.atan2(dy, dx).toFixed(4)}rad)`;
    S.leadLine.style.transform = `scaleX(${(Math.hypot(dx, dy) / 100).toFixed(4)})`;
  }

  // ---------- закрытие ----------
  function close(instant, fast) {
    const S = live;
    if (!S || S.closed) return;
    S.closed = true;
    live = null;
    try { S.opts.onClose?.(); } catch (e) { console.error(e); }
    cancelAnimationFrame(S.raf); S.raf = 0;
    S.cleanup && S.cleanup();
    hideTip(S);
    if (S.flyAnim && S.flyAnim.playState === 'running') {
      try { S.flyAnim.commitStyles(); } catch { /* элемент уже снят */ }
      S.flyAnim.cancel();
    }
    if (S.returnFocus && S.returnFocus.focus) S.returnFocus.focus({ preventScroll: true });
    if (instant) { S.root.remove(); return; }
    if (S.sound) audio.close();
    // на выходе меньше движения, чем на входе: карта чуть оседает и гаснет
    if (fast) S.root.dataset.fast = '';
    void S.root.offsetWidth;
    S.root.dataset.state = 'exit';
    setTimeout(() => S.root.remove(), fast ? 140 : 260);
  }

  function set(patch) {
    if (!live) return;
    if ('zones' in patch) live.root.classList.toggle('show-zones', !!patch.zones);
    if ('sound' in patch) live.sound = !!patch.sound;
    if ('depth' in patch) { live.depth = patch.depth; matrices(live); }
  }

  return { show, close: () => close(false), set, get open() { return !!live; }, _state: () => live };
}
