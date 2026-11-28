/* Звуки «Академии»: мастера создания и повышения ранга, кодексы класса и расы.
   Имена, которые уже есть в системе (OrderSfx), играет сама система. Новые звуки (шаги, броски, выпуск)
   и тихий гул синтезирует «Академия» на Web Audio API, в том же низком регистре.
   Вкл/выкл и громкость общие с листами: OrderSfx.enabled и OrderSfx.volume (localStorage "osx-sfx"),
   итоговая громкость умножается на громкость интерфейса Foundry (core.globalInterfaceVolume). */

import { OrderSfx } from "../OrderSfx.js";

const S = { t0: 0, ctx: null, master: null, noiseBuf: null, last: Object.create(null) };

function interfaceVolume() {
  try {
    const v = Number(game?.settings?.get?.("core", "globalInterfaceVolume"));
    return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1;
  } catch (e) {
    return 1;
  }
}

const enabled = () => !!OrderSfx.enabled && Number(OrderSfx.volume) > 0;
const masterGain = () => (Number(OrderSfx.volume) || 0) * 0.8 * interfaceVolume();

function getCtx() {
  if (!S.ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    S.ctx = new AC();
    const comp = S.ctx.createDynamicsCompressor();
    comp.threshold.value = -16; comp.knee.value = 12; comp.ratio.value = 4;
    comp.attack.value = 0.003; comp.release.value = 0.15;
    S.master = S.ctx.createGain();
    S.master.gain.value = masterGain();
    S.master.connect(comp); comp.connect(S.ctx.destination);
  }
  if (S.ctx.state === "suspended") S.ctx.resume().catch(() => {});
  return S.ctx;
}

// Браузер не даёт звук до первого жеста: создаём контекст на первом клике или клавише
const unlock = () => {
  getCtx();
  window.removeEventListener("pointerdown", unlock, true);
  window.removeEventListener("keydown", unlock, true);
};
window.addEventListener("pointerdown", unlock, true);
window.addEventListener("keydown", unlock, true);

function noiseBuffer(ctx) {
  if (S.noiseBuf) return S.noiseBuf;
  const len = Math.floor(ctx.sampleRate * 1.0);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  S.noiseBuf = buf;
  return buf;
}

/* ---------- строительные блоки: все части звука считаются от S.t0 ---------- */
function tone(ctx, dest, { type = "sine", f0 = 440, f1 = null, t = 0, attack = 0.004, dur = 0.1, peak = 0.15, detune = 0, lp = null }) {
  const now = S.t0 + t;
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = type;
  o.detune.value = detune;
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

function noise(ctx, dest, { t = 0, attack = 0.002, dur = 0.05, peak = 0.12, type = "bandpass", f0 = 3000, f1 = null, q = 1 }) {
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

/* ---------- новые звуки: тот же низкий регистр, что у листов ---------- */
const SOUNDS = {
  // Шаг вперёд: тяжёлый затвор, воздух снизу вверх
  stepNext(ctx, d) {
    noise(ctx, d, { attack: 0.07, dur: 0.12, peak: 0.12, type: "lowpass", f0: 220, f1: 1400, q: 1 });
    tone(ctx, d, { f0: 92, f1: 46, t: 0.12, attack: 0.003, dur: 0.18, peak: 0.24 });
    noise(ctx, d, { t: 0.12, dur: 0.04, peak: 0.1, type: "lowpass", f0: 1100, q: 0.7 });
    tone(ctx, d, { type: "triangle", f0: 164.8, t: 0.14, attack: 0.01, dur: 0.16, peak: 0.045, lp: 700 });
  },
  // Шаг назад: воздух сверху вниз, мягкий толчок
  stepBack(ctx, d) {
    noise(ctx, d, { attack: 0.05, dur: 0.12, peak: 0.09, type: "lowpass", f0: 1300, f1: 260, q: 0.9 });
    tone(ctx, d, { f0: 70, f1: 110, attack: 0.04, dur: 0.1, peak: 0.1 });
    tone(ctx, d, { f0: 82, f1: 50, t: 0.13, attack: 0.003, dur: 0.1, peak: 0.12 });
  },
  // Барабан чисел при броске: тик, высота растёт к финалу (frac 0..1)
  drumTick(ctx, d, frac = 0) {
    tone(ctx, d, { type: "triangle", f0: 130 + 150 * frac, dur: 0.03, peak: 0.07, lp: 1000 });
    noise(ctx, d, { dur: 0.01, peak: 0.05, type: "lowpass", f0: 1300, q: 0.7 });
  },
  // Удар результата броска: штемпель, провал саба и аккорд по ступени (0 — без магии, 3 — одарённый)
  diceSlam(ctx, d, tier = 1) {
    tone(ctx, d, { f0: 98, f1: 36, attack: 0.002, dur: 0.34, peak: 0.36 });
    noise(ctx, d, { dur: 0.08, peak: 0.2, type: "lowpass", f0: 900, q: 0.7 });
    const chords = [[110, 130.8], [146.8, 185], [164.8, 207.7, 246.9], [164.8, 207.7, 246.9, 329.6]];
    (chords[tier] || chords[1]).forEach((f, i) => tone(ctx, d, { type: "triangle", f0: f, t: 0.06 + i * 0.05, attack: 0.02, dur: 0.6 + tier * 0.12, peak: 0.06 - i * 0.006, lp: 900 }));
    if (tier === 0) tone(ctx, d, { f0: 82, f1: 41, t: 0.1, dur: 0.5, peak: 0.12 });
  },
  // Стрелка круга стихий проходит деление
  dialTick(ctx, d, frac = 0) {
    tone(ctx, d, { type: "triangle", f0: 196 + 80 * frac, f1: 150, dur: 0.028, peak: 0.06, lp: 900 });
  },
  // Стихия открылась: подъём и аккорд
  elementReveal(ctx, d) {
    tone(ctx, d, { f0: 55, f1: 110, attack: 0.14, dur: 0.12, peak: 0.12 });
    noise(ctx, d, { attack: 0.12, dur: 0.1, peak: 0.08, type: "lowpass", f0: 240, f1: 1300, q: 1 });
    tone(ctx, d, { f0: 87, f1: 43, t: 0.24, attack: 0.003, dur: 0.3, peak: 0.24 });
    tone(ctx, d, { type: "triangle", f0: 196, t: 0.26, attack: 0.02, dur: 0.6, peak: 0.06, lp: 800 });
    tone(ctx, d, { type: "triangle", f0: 293.7, t: 0.3, attack: 0.02, dur: 0.55, peak: 0.045, lp: 900 });
  },
  // Выбор карточки расы или класса
  cardPick(ctx, d) {
    tone(ctx, d, { f0: 120, f1: 60, attack: 0.003, dur: 0.14, peak: 0.2 });
    noise(ctx, d, { dur: 0.05, peak: 0.1, type: "lowpass", f0: 1000, q: 0.7 });
    tone(ctx, d, { type: "triangle", f0: 220, t: 0.05, dur: 0.14, peak: 0.05, lp: 800 });
    tone(ctx, d, { type: "triangle", f0: 277.2, t: 0.09, dur: 0.16, peak: 0.04, lp: 800 });
  },
  // Очко характеристики вложено / снято
  pointAdd(ctx, d, frac = 0) {
    tone(ctx, d, { f0: 110 + 60 * frac, f1: 70, attack: 0.002, dur: 0.09, peak: 0.16 });
    tone(ctx, d, { type: "triangle", f0: 196 + 100 * frac, t: 0.03, dur: 0.1, peak: 0.05, lp: 900 });
  },
  pointRemove(ctx, d) {
    tone(ctx, d, { type: "triangle", f0: 196, f1: 140, dur: 0.06, peak: 0.07, lp: 900 });
  },
  // Потрачено очко бюджета (О.П., О.Э.)
  spend(ctx, d, frac = 0) {
    tone(ctx, d, { type: "triangle", f0: 150 + 150 * frac, dur: 0.05, peak: 0.08, lp: 1000 });
    tone(ctx, d, { f0: 90, f1: 55, dur: 0.08, peak: 0.12 });
  },
  // Обмен на О.Э.: глухая «монета»
  exchange(ctx, d) {
    tone(ctx, d, { type: "triangle", f0: 220, f1: 246.9, dur: 0.12, peak: 0.07, lp: 900 });
    tone(ctx, d, { type: "triangle", f0: 329.6, t: 0.07, dur: 0.18, peak: 0.05, lp: 1000 });
    tone(ctx, d, { f0: 82, f1: 50, dur: 0.12, peak: 0.12 });
  },
  // На дорожке шагов появился или исчез шаг
  pathInsert(ctx, d) {
    noise(ctx, d, { attack: 0.04, dur: 0.1, peak: 0.08, type: "lowpass", f0: 300, f1: 1200, q: 1 });
    tone(ctx, d, { f0: 90, f1: 140, attack: 0.02, dur: 0.1, peak: 0.08 });
  },
  // Выпуск: разрез, удар печати, долгий аккорд
  graduate(ctx, d) {
    noise(ctx, d, { attack: 0.12, dur: 0.1, peak: 0.14, type: "lowpass", f0: 200, f1: 1600, q: 0.9 });
    tone(ctx, d, { f0: 82, f1: 34, t: 0.18, attack: 0.002, dur: 0.6, peak: 0.4 });
    noise(ctx, d, { t: 0.18, dur: 0.1, peak: 0.22, type: "lowpass", f0: 800, q: 0.7 });
    [[164.8, 0.22], [207.7, 0.28], [246.9, 0.34], [329.6, 0.42]].forEach(([f, t], i) =>
      tone(ctx, d, { type: "triangle", f0: f, t, attack: 0.03, dur: 1.1, peak: 0.065 - i * 0.008, lp: 1000 }));
    tone(ctx, d, { f0: 55, t: 0.3, attack: 0.08, dur: 1.2, peak: 0.1 });
  },
  // Новый ранг: заряд и большой удар
  rankBig(ctx, d) {
    tone(ctx, d, { type: "sawtooth", f0: 60, f1: 240, attack: 0.2, dur: 0.1, peak: 0.05, lp: 500 });
    tone(ctx, d, { f0: 60, f1: 120, attack: 0.2, dur: 0.1, peak: 0.12 });
    noise(ctx, d, { attack: 0.18, dur: 0.06, peak: 0.07, type: "lowpass", f0: 300, f1: 1400, q: 1 });
    tone(ctx, d, { f0: 246.9, t: 0.31, dur: 0.14, peak: 0.08 });
    tone(ctx, d, { type: "triangle", f0: 329.6, t: 0.31, dur: 0.18, peak: 0.05 });
    tone(ctx, d, { f0: 73, f1: 36, t: 0.42, attack: 0.002, dur: 0.6, peak: 0.38 });
    noise(ctx, d, { t: 0.42, dur: 0.1, peak: 0.2, type: "lowpass", f0: 900, q: 0.7 });
    [[146.8, 0.46], [220, 0.5], [293.7, 0.56]].forEach(([f, t]) => tone(ctx, d, { type: "triangle", f0: f, t, attack: 0.03, dur: 0.9, peak: 0.055, lp: 1000 }));
  }
};

// Минимальный интервал между повторами, мс: частые звуки не превращаются в пулемёт
const THROTTLE = {
  stepNext: 90, stepBack: 90, drumTick: 25, dialTick: 20, diceSlam: 300, elementReveal: 400, cardPick: 60,
  pointAdd: 40, pointRemove: 40, spend: 30, exchange: 80, pathInsert: 120, graduate: 1500, rankBig: 1200
};

/** Играет звук: новый — здесь, системный — через OrderSfx. Звук никогда не ломает окно. */
export function sfx(name, arg) {
  try {
    if (!enabled()) return;
    const fn = SOUNDS[name];
    if (!fn) { OrderSfx.play(name, arg); return; }
    const nowMs = performance.now();
    const gap = THROTTLE[name] || 0;
    if (gap && S.last[name] && nowMs - S.last[name] < gap) return;
    S.last[name] = nowMs;
    const ctx = getCtx();
    if (!ctx || ctx.state !== "running") return;
    if (S.master) S.master.gain.value = masterGain();
    S.t0 = ctx.currentTime;
    fn(ctx, S.master, arg);
  } catch (e) { /* звук не должен ломать окно */ }
}

/* ---------- тихий гул терминала: один источник на все окна, плавный вход и выход ---------- */
const HUM = { nodes: null, owners: new Set() };

function humBuild() {
  if (HUM.nodes || !HUM.owners.size || !enabled()) return;
  const ctx = getCtx();
  if (!ctx) return;
  if (ctx.state !== "running") {
    // контекст ещё просыпается после жеста: запускаем гул, как только он проснётся
    ctx.resume().then(() => humBuild()).catch(() => {});
    return;
  }
  if (S.master) S.master.gain.value = masterGain();
  const now = ctx.currentTime;
  const out = ctx.createGain();
  out.gain.setValueAtTime(0.0001, now);
  out.gain.exponentialRampToValueAtTime(1, now + 1.4);
  out.connect(S.master);
  const a = ctx.createOscillator(); a.type = "sine"; a.frequency.value = 55;
  const ag = ctx.createGain(); ag.gain.value = 0.024;
  const b = ctx.createOscillator(); b.type = "triangle"; b.frequency.value = 82.4;
  const bf = ctx.createBiquadFilter(); bf.type = "lowpass"; bf.frequency.value = 260;
  const bg = ctx.createGain(); bg.gain.value = 0.01;
  const n = ctx.createBufferSource(); n.buffer = noiseBuffer(ctx); n.loop = true;
  const nf = ctx.createBiquadFilter(); nf.type = "lowpass"; nf.frequency.value = 170; nf.Q.value = 0.6;
  const ng = ctx.createGain(); ng.gain.value = 0.012;
  // медленное «дыхание» громкости
  const lfo = ctx.createOscillator(); lfo.frequency.value = 0.11;
  const lg = ctx.createGain(); lg.gain.value = 0.008;
  lfo.connect(lg); lg.connect(ag.gain);
  a.connect(ag); ag.connect(out);
  b.connect(bf); bf.connect(bg); bg.connect(out);
  n.connect(nf); nf.connect(ng); ng.connect(out);
  [a, b, n, lfo].forEach((x) => x.start(now));
  HUM.nodes = { out, srcs: [a, b, n, lfo] };
}

function humFade() {
  if (!HUM.nodes || !S.ctx) return;
  const { out, srcs } = HUM.nodes;
  HUM.nodes = null;
  const now = S.ctx.currentTime;
  out.gain.cancelScheduledValues(now);
  out.gain.setValueAtTime(Math.max(out.gain.value, 0.0001), now);
  out.gain.exponentialRampToValueAtTime(0.0001, now + 0.5);
  srcs.forEach((x) => { try { x.stop(now + 0.55); } catch (e) { /* уже остановлен */ } });
  setTimeout(() => { try { out.disconnect(); } catch (e) { /* ignore */ } }, 700);
}

export function humStart(owner) {
  HUM.owners.add(owner);
  try { humBuild(); } catch (e) { /* ignore */ }
}

export function humStop(owner) {
  HUM.owners.delete(owner);
  if (!HUM.owners.size) humFade();
}

/* Кнопка звука в любом окне системы переключает OrderSfx.setEnabled: гул и кнопки окон «Академии» следуют за ней */
function syncAfterToggle() {
  if (!enabled()) humFade();
  else humBuild();
  if (S.master && S.ctx) S.master.gain.setTargetAtTime(masterGain(), S.ctx.currentTime, 0.02);
  syncSoundButtons();
  document.dispatchEvent(new CustomEvent("osa-sound-changed"));
}

/** Кнопки звука в шапках окон «Академии» следуют за общей настройкой OrderSfx */
export function syncSoundButtons(root = document) {
  const on = OrderSfx.enabled;
  root.querySelectorAll(".app.window-app.osa > .window-header .osi-sound-toggle, .app.window-app.osk > .window-header .osi-sound-toggle").forEach((b) => {
    b.classList.toggle("is-muted", !on);
    b.setAttribute("aria-pressed", String(!on));
    b.setAttribute("aria-label", on ? "Выключить звук окон" : "Включить звук окон");
    b.title = on ? "Звук окон включён" : "Звук окон выключен";
    const i = b.querySelector("i");
    if (i) i.className = on ? "fas fa-volume-high" : "fas fa-volume-xmark";
  });
}

let patched = false;
export function patchSfxToggle() {
  if (patched) return;
  patched = true;
  for (const key of ["setEnabled", "setVolume"]) {
    const orig = OrderSfx[key];
    if (typeof orig !== "function") continue;
    try {
      OrderSfx[key] = function (...args) {
        const r = orig.apply(this, args);
        try { syncAfterToggle(); } catch (e) { /* ignore */ }
        return r;
      };
    } catch (e) { /* объект заморожен: гул остановится при закрытии окна */ }
  }
}

/** Кнопка звука окна: то же действие, что у листов (общая настройка), плюс звук включения. */
export function toggleSound() {
  const on = !OrderSfx.enabled;
  OrderSfx.setEnabled(on);
  if (on) sfx("muteOff");
}

export { OrderSfx };
