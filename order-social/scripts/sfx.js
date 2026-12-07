/* =========================================================================
   Order | Режим социалки: звуки. Синтез Web Audio, без файлов.
   Движок как в OrderSfx системы: один контекст, огибающие до 0.001, время берётся один раз,
   общий компрессор, троттлинг. Регистр низкий: тела 40–330 Гц, щелчки фильтрованным шумом.
   Громкость = своя × громкость интерфейса Foundry. Вкл/выкл хранится в браузере игрока.
   ========================================================================= */

const S = { enabled: true, volume: 0.7, t0: 0, ctx: null, master: null, noiseBuf: null, last: Object.create(null) };
const KEY = "order-social-sfx";
try { const saved = JSON.parse(localStorage.getItem(KEY) || "null"); if (saved) S.enabled = !!saved.enabled; } catch (e) { /* хранилище недоступно */ }

function interfaceVolume() {
  try {
    const v = Number(game?.settings?.get?.("core", "globalInterfaceVolume"));
    return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1;
  } catch (e) { return 1; }
}

function getCtx() {
  if (!S.ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    S.ctx = new AC();
    const comp = S.ctx.createDynamicsCompressor();
    comp.threshold.value = -16; comp.knee.value = 12; comp.ratio.value = 4;
    comp.attack.value = 0.003; comp.release.value = 0.15;
    const lp = S.ctx.createBiquadFilter(); // общий срез верха: звук остаётся глухим
    lp.type = "lowpass"; lp.frequency.value = 5200;
    S.master = S.ctx.createGain();
    S.master.gain.value = S.volume * 0.8 * interfaceVolume();
    S.master.connect(lp); lp.connect(comp); comp.connect(S.ctx.destination);
  }
  if (S.ctx.state === "suspended") S.ctx.resume();
  return S.ctx;
}
const unlock = () => { getCtx(); window.removeEventListener("pointerdown", unlock, true); window.removeEventListener("keydown", unlock, true); };
window.addEventListener("pointerdown", unlock, true);
window.addEventListener("keydown", unlock, true);

function noiseBuffer(ctx) {
  if (S.noiseBuf) return S.noiseBuf;
  const len = Math.floor(ctx.sampleRate);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  return (S.noiseBuf = buf);
}

function tone(ctx, dest, { type = "sine", f0 = 110, f1 = null, t = 0, attack = 0.005, dur = 0.12, peak = 0.15, detune = 0, lp = null }) {
  const now = S.t0 + t;
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = type; o.detune.value = detune;
  o.frequency.setValueAtTime(f0, now);
  if (f1) o.frequency.exponentialRampToValueAtTime(f1, now + attack + dur);
  g.gain.setValueAtTime(0.001, now);
  g.gain.exponentialRampToValueAtTime(peak, now + attack);
  g.gain.exponentialRampToValueAtTime(0.001, now + attack + dur);
  let node = o;
  if (lp) { const f = ctx.createBiquadFilter(); f.type = "lowpass"; f.frequency.value = lp; o.connect(f); node = f; }
  node.connect(g); g.connect(dest);
  o.start(now); o.stop(now + attack + dur + 0.03);
}
function noise(ctx, dest, { t = 0, attack = 0.003, dur = 0.05, peak = 0.1, type = "bandpass", f0 = 800, f1 = null, q = 1 }) {
  const now = S.t0 + t;
  const src = ctx.createBufferSource();
  src.buffer = noiseBuffer(ctx);
  const f = ctx.createBiquadFilter();
  f.type = type; f.Q.value = q;
  f.frequency.setValueAtTime(f0, now);
  if (f1) f.frequency.exponentialRampToValueAtTime(f1, now + attack + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.001, now);
  g.gain.exponentialRampToValueAtTime(peak, now + attack);
  g.gain.exponentialRampToValueAtTime(0.001, now + attack + dur);
  src.connect(f); f.connect(g); g.connect(dest);
  src.start(now, Math.random() * 0.5); src.stop(now + attack + dur + 0.03);
}

const SOUNDS = {
  // наведение на точку карты: едва слышный глухой щелчок
  pinHover(ctx, d) { noise(ctx, d, { dur: 0.025, peak: 0.035, f0: 900, q: 3 }); tone(ctx, d, { f0: 196, dur: 0.03, peak: 0.025 }); },
  // выбор локации, персонажа, вкладки
  select(ctx, d) { noise(ctx, d, { f0: 700, dur: 0.04, peak: 0.08, q: 2 }); tone(ctx, d, { f0: 180, f1: 130, dur: 0.07, peak: 0.12 }); },
  tab(ctx, d) { noise(ctx, d, { f0: 500, dur: 0.06, peak: 0.09 }); tone(ctx, d, { type: "triangle", f0: 140, f1: 90, dur: 0.12, peak: 0.15 }); },
  // камера карты подъезжает к месту
  zoom(ctx, d) { noise(ctx, d, { attack: 0.08, dur: 0.3, peak: 0.07, type: "lowpass", f0: 220, f1: 900, q: 0.8 }); tone(ctx, d, { f0: 65, f1: 82, attack: 0.06, dur: 0.3, peak: 0.08 }); },
  // «пойти сюда»: штамп
  stamp(ctx, d) {
    tone(ctx, d, { f0: 82, f1: 41, dur: 0.3, peak: 0.32 });
    noise(ctx, d, { f0: 700, f1: 200, dur: 0.12, peak: 0.14, type: "lowpass" });
    tone(ctx, d, { type: "triangle", f0: 165, t: 0.03, dur: 0.22, peak: 0.07 });
  },
  // смена фазы: потолок разгорается или гаснет
  phaseUp(ctx, d) {
    noise(ctx, d, { attack: 0.35, dur: 0.6, peak: 0.08, type: "lowpass", f0: 150, f1: 1300, q: 0.7 });
    tone(ctx, d, { f0: 55, t: 0.35, dur: 1.2, peak: 0.26 });
    [110, 165, 220].forEach((f, i) => tone(ctx, d, { type: "triangle", f0: f, t: 0.36 + i * 0.05, attack: 0.04, dur: 1.0, peak: 0.09 }));
  },
  phaseDown(ctx, d) {
    noise(ctx, d, { attack: 0.3, dur: 0.7, peak: 0.08, type: "lowpass", f0: 1200, f1: 140, q: 0.7 });
    tone(ctx, d, { f0: 49, t: 0.3, dur: 1.3, peak: 0.26 });
    [98, 147, 117].forEach((f, i) => tone(ctx, d, { type: "triangle", f0: f, t: 0.32 + i * 0.07, attack: 0.05, dur: 1.1, peak: 0.08 }));
  },
  // бросок кубика
  rattle(ctx, d, n = 3) { for (let i = 0; i < 4 + n; i++) noise(ctx, d, { t: i * 0.045 + Math.random() * 0.02, f0: 450 + Math.random() * 450, dur: 0.035, peak: 0.07, q: 3 }); },
  land(ctx, d) { tone(ctx, d, { f0: 120, f1: 60, dur: 0.14, peak: 0.24 }); noise(ctx, d, { f0: 400, dur: 0.05, peak: 0.07, type: "lowpass" }); },
  tick(ctx, d, i = 0) { tone(ctx, d, { type: "triangle", f0: Math.min(330, 165 + i * 18), dur: 0.09, peak: 0.1 }); },
  crit(ctx, d) {
    tone(ctx, d, { type: "triangle", f0: 165, dur: 0.5, peak: 0.16 });
    tone(ctx, d, { type: "triangle", f0: 247, t: 0.06, dur: 0.55, peak: 0.12 });
    noise(ctx, d, { t: 0.02, f0: 1100, f1: 500, dur: 0.4, peak: 0.05, q: 0.7 });
  },
  fumble(ctx, d) { tone(ctx, d, { type: "sawtooth", f0: 110, f1: 46, dur: 0.42, peak: 0.15, lp: 320 }); noise(ctx, d, { f0: 300, dur: 0.2, peak: 0.08, type: "lowpass" }); },
  miss(ctx, d) { tone(ctx, d, { f0: 98, f1: 82, dur: 0.12, peak: 0.1 }); },
  // колода: тасовка (бумажный шорох), вытягивание, переворот, явление
  riffle(ctx, d) { for (let i = 0; i < 7; i++) noise(ctx, d, { t: i * 0.018, f0: 1400 - i * 90, dur: 0.02, peak: 0.05 - i * 0.004, q: 1.4 }); tone(ctx, d, { f0: 140, f1: 110, t: 0.12, dur: 0.05, peak: 0.05 }); },
  draw(ctx, d) { noise(ctx, d, { attack: 0.05, dur: 0.22, peak: 0.08, type: "lowpass", f0: 300, f1: 1400, q: 0.8 }); },
  flip(ctx, d) { noise(ctx, d, { f0: 900, dur: 0.05, peak: 0.1, q: 1.2 }); tone(ctx, d, { f0: 110, f1: 70, t: 0.03, dur: 0.16, peak: 0.22 }); },
  reveal(ctx, d) {
    tone(ctx, d, { f0: 49, dur: 0.9, peak: 0.24 });
    [98, 147, 196].forEach((f, i) => tone(ctx, d, { type: "triangle", f0: f, t: 0.02 + i * 0.04, attack: 0.02, dur: 0.9, peak: 0.08 }));
    noise(ctx, d, { f0: 900, f1: 200, dur: 0.5, peak: 0.1, type: "lowpass" });
  },
  // сцена: занавес из света
  sceneIn(ctx, d) { noise(ctx, d, { attack: 0.12, dur: 0.5, peak: 0.08, type: "lowpass", f0: 200, f1: 1600, q: 0.7 }); tone(ctx, d, { f0: 65, attack: 0.1, dur: 0.8, peak: 0.12 }); },
  sceneOut(ctx, d) { noise(ctx, d, { attack: 0.04, dur: 0.3, peak: 0.07, type: "lowpass", f0: 1400, f1: 200, q: 0.7 }); },
  // шкала обучения
  segment(ctx, d, i = 0) { tone(ctx, d, { type: "triangle", f0: Math.min(330, 147 + i * 14), dur: 0.08, peak: 0.09 }); },
  levelUp(ctx, d) {
    noise(ctx, d, { f0: 180, f1: 1500, dur: 0.5, peak: 0.1, type: "lowpass", q: 0.8 });
    tone(ctx, d, { f0: 55, t: 0.5, dur: 0.9, peak: 0.32 });
    tone(ctx, d, { type: "triangle", f0: 110, t: 0.5, dur: 1.2, peak: 0.15 });
    tone(ctx, d, { type: "triangle", f0: 165, t: 0.52, dur: 1.1, peak: 0.11 });
    tone(ctx, d, { type: "triangle", f0: 220, t: 0.55, dur: 1.0, peak: 0.07 });
    noise(ctx, d, { t: 0.5, f0: 900, f1: 200, dur: 0.6, peak: 0.12, type: "lowpass" });
  },
  // заявка ГМу ушла, ГМ ответил
  send(ctx, d) { noise(ctx, d, { f0: 300, f1: 1200, dur: 0.25, peak: 0.07, q: 0.9 }); tone(ctx, d, { type: "triangle", f0: 131, t: 0.12, dur: 0.25, peak: 0.1 }); },
  ping(ctx, d) { tone(ctx, d, { type: "triangle", f0: 196, dur: 0.18, peak: 0.12 }); tone(ctx, d, { type: "triangle", f0: 262, t: 0.09, dur: 0.24, peak: 0.09 }); },
  deny(ctx, d) { tone(ctx, d, { type: "square", f0: 92, dur: 0.08, peak: 0.06, lp: 380 }); tone(ctx, d, { type: "square", f0: 92, t: 0.11, dur: 0.08, peak: 0.06, lp: 380 }); },
  // открыть / закрыть ящик
  open(ctx, d) { noise(ctx, d, { f0: 250, f1: 1000, dur: 0.22, peak: 0.07, type: "lowpass", q: 0.7 }); tone(ctx, d, { f0: 98, f1: 130, dur: 0.2, peak: 0.08 }); },
  close(ctx, d) { noise(ctx, d, { f0: 1000, f1: 250, dur: 0.18, peak: 0.06, type: "lowpass", q: 0.7 }); },
  // сон
  nightmare(ctx, d) {
    tone(ctx, d, { type: "sawtooth", f0: 55, dur: 1.1, peak: 0.12, lp: 220, detune: -14 });
    tone(ctx, d, { type: "sawtooth", f0: 58, dur: 1.1, peak: 0.1, lp: 220, detune: 9 });
    tone(ctx, d, { f0: 78, f1: 44, t: 0.15, dur: 0.13, peak: 0.26 });
    tone(ctx, d, { f0: 66, f1: 40, t: 0.32, dur: 0.16, peak: 0.2 });
  },
  goodSleep(ctx, d) { [131, 196, 247].forEach((f, i) => tone(ctx, d, { type: "triangle", f0: f, t: i * 0.08, attack: 0.08, dur: 0.9, peak: 0.07 })); },
  stressDown(ctx, d) { tone(ctx, d, { type: "triangle", f0: 220, f1: 147, dur: 0.3, peak: 0.1 }); },
  stressUp(ctx, d) { tone(ctx, d, { f0: 82, f1: 58, dur: 0.25, peak: 0.16 }); noise(ctx, d, { f0: 260, dur: 0.1, peak: 0.06, type: "lowpass" }); },
  muteOff(ctx, d) { tone(ctx, d, { f0: 110, f1: 220, dur: 0.1, peak: 0.12 }); },
  // выбор персонажа: полоса въезжает, портрет выходит из рамки, ГМ даёт слово
  bandIn(ctx, d) { noise(ctx, d, { attack: 0.09, dur: 0.34, peak: 0.09, type: "lowpass", f0: 180, f1: 1500, q: 0.8 }); tone(ctx, d, { f0: 58, attack: 0.05, dur: 0.55, peak: 0.2 }); },
  bandOut(ctx, d) { noise(ctx, d, { attack: 0.03, dur: 0.26, peak: 0.07, type: "lowpass", f0: 1500, f1: 180, q: 0.8 }); },
  focus(ctx, d) { noise(ctx, d, { f0: 620, dur: 0.035, peak: 0.05, q: 2.2 }); tone(ctx, d, { type: "triangle", f0: 110, f1: 147, dur: 0.09, peak: 0.07 }); },
  slam(ctx, d) {
    tone(ctx, d, { f0: 73, f1: 36, dur: 0.5, peak: 0.36 });
    tone(ctx, d, { type: "triangle", f0: 147, f1: 98, t: 0.02, dur: 0.3, peak: 0.12 });
    noise(ctx, d, { f0: 900, f1: 160, dur: 0.22, peak: 0.16, type: "lowpass" });
    noise(ctx, d, { t: 0.09, attack: 0.06, dur: 0.5, peak: 0.05, type: "lowpass", f0: 300, f1: 1200, q: 0.7 });
  },
  ready(ctx, d) { tone(ctx, d, { type: "triangle", f0: 147, dur: 0.1, peak: 0.1 }); tone(ctx, d, { type: "triangle", f0: 220, t: 0.07, dur: 0.16, peak: 0.08 }); },
  // локация: косой занавес, смена фона
  curtain(ctx, d) {
    noise(ctx, d, { attack: 0.1, dur: 0.55, peak: 0.1, type: "lowpass", f0: 160, f1: 1700, q: 0.7 });
    tone(ctx, d, { f0: 49, t: 0.2, dur: 0.9, peak: 0.24 });
    [98, 147].forEach((f, i) => tone(ctx, d, { type: "triangle", f0: f, t: 0.22 + i * 0.05, attack: 0.03, dur: 0.8, peak: 0.07 }));
  },
  swap(ctx, d) { noise(ctx, d, { attack: 0.04, dur: 0.2, peak: 0.06, type: "lowpass", f0: 400, f1: 1300, q: 0.8 }); tone(ctx, d, { f0: 98, dur: 0.14, peak: 0.07 }); },
  // точка поставлена на сцену
  place(ctx, d) { tone(ctx, d, { f0: 98, f1: 62, dur: 0.16, peak: 0.2 }); noise(ctx, d, { f0: 500, dur: 0.04, peak: 0.07, type: "lowpass" }); },
  // реплика в макете диалога
  line(ctx, d) { noise(ctx, d, { f0: 520, dur: 0.03, peak: 0.04, q: 2 }); }
};

const THROTTLE = { pinHover: 45, select: 35, tab: 50, rattle: 120, tick: 30, segment: 30, riffle: 60, flip: 60, zoom: 200, phaseUp: 600, phaseDown: 600, levelUp: 400, land: 40, focus: 70, slam: 300, bandIn: 300, curtain: 400, swap: 120, line: 60 };

export function play(name, arg) {
  if (!S.enabled || S.volume <= 0) return;
  const fn = SOUNDS[name];
  if (!fn) return;
  const t = performance.now();
  const gap = THROTTLE[name] || 0;
  if (gap && S.last[name] && t - S.last[name] < gap) return;
  S.last[name] = t;
  const ctx = getCtx();
  if (!ctx || ctx.state !== "running") return;
  if (S.master) S.master.gain.value = S.volume * 0.8 * interfaceVolume();
  S.t0 = ctx.currentTime;
  try { fn(ctx, S.master, arg); } catch (e) { /* звук не ломает интерфейс */ }
}
export const sfx = {
  play,
  get enabled() { return S.enabled; },
  setEnabled(v) { S.enabled = !!v; try { localStorage.setItem(KEY, JSON.stringify({ enabled: S.enabled })); } catch (e) { /* ignore */ } },
  names: () => Object.keys(SOUNDS)
};
