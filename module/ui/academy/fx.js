/* Слои и примитивы game feel для окон «Академии». Повторяют OrderItemSheetX (_osiShake, _osiHitstop, _osiFlash…),
   но живут в отдельном объекте окна: мастера системы не наследуют лист предмета.
   Фон, плашка правки и слой эффектов висят на элементе окна, поэтому render(false) формы их не пересоздаёт. */

import { osiCalm } from "../../sheets/OrderItemSheetX.js";

export const calm = () => {
  try { return osiCalm(); } catch (e) { return document.body.classList.contains("order-no-animations"); }
};

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ESC[c]);

export const signed = (n) => (n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : "0");

export const reflow = (el) => { if (el) void el.offsetWidth; };

/** Анимация числа: от старого к новому, финал всегда точный */
export function countTo(node, from, to, ms = 420) {
  if (!node) return;
  if (calm() || from === to) { node.textContent = to; return; }
  const t0 = performance.now();
  const step = (t) => {
    if (!node.isConnected) return;
    const k = Math.min(1, (t - t0) / ms);
    const e = 1 - Math.pow(1 - k, 3);
    node.textContent = Math.round(from + (to - from) * e);
    if (k < 1) requestAnimationFrame(step);
    else node.textContent = to;
  };
  requestAnimationFrame(step);
}

export const notify = (text, kind = "info") => {
  try { ui.notifications?.[kind === "warning" ? "warn" : kind]?.(text); } catch (e) { /* ignore */ }
};

export class OsaFx {
  /** @param {Application} app — окно AppV1 (this.element — jQuery) */
  constructor(app) {
    this.app = app;
    this.kick = 0;
    this.timers = new Set();
  }

  get el() { return this.app.element?.[0] ?? null; }

  later(fn, ms) {
    const id = setTimeout(() => { this.timers.delete(id); try { fn(); } catch (e) { /* окно могли закрыть */ } }, ms);
    this.timers.add(id);
    return id;
  }

  teardown() {
    for (const id of this.timers) clearTimeout(id);
    this.timers.clear();
  }

  /* Кольца, сигил и гигантское слово фона: одна разметка на все окна дизайн-системы */
  ensureLayers({ sigil = "sig-academy", sprite = "osa", extra = "" } = {}) {
    const app = this.el;
    if (!app) return;
    let bd = app.querySelector(":scope > .osi-backdrop");
    if (!bd) {
      bd = document.createElement("div");
      bd.className = "osi-backdrop";
      bd.setAttribute("aria-hidden", "true");
      bd.innerHTML = `
        <i class="osi-bd-haze"></i><i class="osi-bd-stripes"></i>${extra}
        <div class="osi-orbit">
          <svg class="osi-rings" viewBox="0 0 400 400">
            <g class="spin"><circle class="r-ticks" cx="200" cy="200" r="190"/><circle class="r-outer" cx="200" cy="200" r="198"/></g>
            <g class="spin-rev"><circle class="r-arc" cx="200" cy="200" r="164"/><path class="r-notch" d="M200 28v18M200 354v18M28 200h18M354 200h18"/></g>
            <g class="spin-fast"><circle class="r-mid" cx="200" cy="200" r="128"/></g>
            <circle class="r-inner" cx="200" cy="200" r="96"/>
          </svg>
          <svg class="osi-sigil" viewBox="0 0 200 200"><use href="#${sprite}-${sigil}"/></svg>
        </div>
        <span class="osi-giant"></span>
        <i class="osi-bd-alarm"></i>`;
      const wc = app.querySelector(":scope > .window-content");
      app.insertBefore(bd, wc ?? null);
    }
    bd.querySelector(".osi-sigil use")?.setAttribute("href", `#${sprite}-${sigil}`);
    bd.querySelector(".osi-orbit")?.style.setProperty("--kick", `${this.kick}deg`);
    if (!app.querySelector(":scope > .osi-edit-flag")) {
      const flag = document.createElement("div");
      flag.className = "osi-edit-flag";
      flag.setAttribute("aria-hidden", "true");
      flag.textContent = "Режим правки";
      app.insertBefore(flag, bd);
    }
    if (!app.querySelector(":scope > .osi-fx")) {
      const fx = document.createElement("div");
      fx.className = "osi-fx";
      fx.setAttribute("aria-hidden", "true");
      fx.innerHTML = '<i class="osi-flash"></i>';
      app.append(fx);
    }
  }

  setGiant(word) {
    const g = this.el?.querySelector(":scope > .osi-backdrop .osi-giant");
    if (!g || g.textContent === word) return;
    g.textContent = word;
    this.replay(g, "is-swap");
  }

  shake(trauma) {
    if (calm()) return;
    const wc = this.el?.querySelector(":scope > .window-content");
    if (!wc) return;
    const t = Math.min(1, trauma);
    wc.style.setProperty("--amp", `${(2 + t * t * 16).toFixed(1)}px`);
    wc.style.setProperty("--shake-dur", `${Math.round(220 + t * 380)}ms`);
    wc.classList.remove("is-shake");
    reflow(wc);
    wc.classList.add("is-shake");
    clearTimeout(this._shakeT);
    this._shakeT = this.later(() => wc.classList.remove("is-shake"), 700);
  }

  hitstop(ms, then) {
    const app = this.el;
    if (calm() || !app) { then?.(); return; }
    app.classList.add("is-hitstop");
    this.later(() => { app.classList.remove("is-hitstop"); then?.(); }, ms);
  }

  flash(kind = "") {
    const f = this.el?.querySelector(":scope > .osi-fx .osi-flash");
    if (!f) return;
    f.className = `osi-flash ${kind}`.trim();
    reflow(f);
    f.classList.add("is-run");
  }

  /** Центральная плашка на тёмной подложке. title и sub — уже экранированный HTML. */
  alert({ title, sub = "", kind = "", hold = 1200 }) {
    const fx = this.el?.querySelector(":scope > .osi-fx");
    if (!fx) return;
    fx.querySelector(".osi-alert")?.remove();
    const a = document.createElement("div");
    a.className = `osi-alert ${kind}`.trim();
    a.setAttribute("role", "status");
    a.innerHTML = `<div class="osi-alert-title">${title}</div>${sub ? `<div class="osi-alert-sub">${sub}</div>` : ""}`;
    fx.append(a);
    this.later(() => { a.classList.add("is-out"); this.later(() => a.remove(), 260); }, calm() ? Math.max(hold, 1400) : hold);
  }

  /* искры из центра элемента */
  sparks(target, { n = 14, color = "" } = {}) {
    if (calm() || !target) return;
    const fx = this.el?.querySelector(":scope > .osi-fx");
    if (!fx) return;
    const r = target.getBoundingClientRect(), f = fx.getBoundingClientRect();
    const cx = r.left + r.width / 2 - f.left, cy = r.top + r.height / 2 - f.top;
    for (let i = 0; i < n; i++) {
      const sp = document.createElement("i");
      sp.className = "osi-spark";
      if (color) sp.style.background = color;
      sp.style.left = `${cx - 1.5}px`;
      sp.style.top = `${cy - 26}px`;
      sp.style.setProperty("--a", `${(i / n) * 360 + Math.random() * 10}deg`);
      sp.style.setProperty("--d", `${70 + Math.random() * 50}px`);
      fx.append(sp);
      this.later(() => sp.remove(), 700);
    }
  }

  kickOrbit(dir) {
    this.kick += dir * 40;
    this.el?.querySelector(":scope > .osi-backdrop .osi-orbit")?.style.setProperty("--kick", `${this.kick}deg`);
  }

  /* перезапуск CSS-анимации по классу */
  replay(node, cls) {
    if (!node) return;
    node.classList.remove(cls);
    reflow(node);
    node.classList.add(cls);
  }

  /* вход окна: как у листов предметов */
  intro() {
    const app = this.el;
    if (!app || calm()) return;
    app.classList.add("osi-intro");
    this.later(() => app.classList.remove("osi-intro"), 1300);
  }

  /* уход окна: фиксируем высоту, иначе slideUp в Application.close сжимает окно */
  leave() {
    const app = this.el;
    if (!app || calm()) return;
    app.style.setProperty("--osi-h", `${app.offsetHeight}px`);
    app.classList.add("is-leave");
  }
}
