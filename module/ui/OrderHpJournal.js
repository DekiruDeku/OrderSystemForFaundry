/* ============================================================================
   OrderHpJournal.js — окно «Журнал ХП» у HUD токена.
   Последние изменения ХП, астрального ХП и стресса бойца: сколько, было и стало,
   откуда пришло. У ГМа у каждой записи кнопка «Отменить».
   Открывается правой кнопкой по строке ХП или Стресса в HUD.

   Данные и отмена — core/hp-ledger.js (флаг актёра flags.Order.hpLog).
   Стили — styles/order-hp-ledger.css, токены цвета — .oth-surface (HUD).
   ============================================================================ */
import { OrderSfx } from "./OrderSfx.js";
import { readHpLog, undoHpEntry, deltaText } from "../core/hp-ledger.js";

const PANEL = "order-hp-journal";
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const sfx = (n, a) => { try { OrderSfx.play(n, a); } catch { /* звук не ломает окно */ } };

const J = { el: null, actor: null, anchor: null, onDoc: null, onKey: null, hooked: false };

function sourceText(e) {
  const parts = [];
  if (e.label) parts.push(e.by ? `${e.label}, ${e.by}` : e.label);
  else if (e.by) parts.push(e.by);
  if (e.note) parts.push(e.note);
  return parts.join(" · ") || "Источник не записан";
}

function rowHTML(e, gm) {
  const d = num(e.to) - num(e.from);
  const when = e.round ? `раунд ${e.round}` : "вне боя";
  return `<li class="ohj-row${e.undone ? " is-undone" : ""}">`
    + `<b class="ohj-d${d > 0 ? " is-up" : ""}">${esc(deltaText(e))}</b>`
    + `<span class="ohj-ft">${num(e.from)} → ${num(e.to)}</span>`
    + `<span class="ohj-when">${e.undone ? "отменено" : esc(when)}</span>`
    + `<span class="ohj-src">${esc(sourceText(e))}</span>`
    + (gm && !e.undone ? `<button type="button" class="ohj-undo" data-undo="${esc(e.id)}">Отменить</button>` : "")
    + `</li>`;
}

function html(actor) {
  const gm = !!game.user?.isGM;
  const log = readHpLog(actor).slice().reverse();
  const rows = log.length
    ? `<ol class="ohj-list">${log.map((e) => rowHTML(e, gm)).join("")}</ol>`
    : `<p class="ohj-empty">Изменений пока нет. Сюда попадёт всё, что меняет ХП и стресс.</p>`;
  return `<header class="ohj-h"><span class="ohj-t">Журнал ХП</span><span class="ohj-n">${esc(actor.name)}</span>`
    + `<button type="button" class="ohj-x" aria-label="Закрыть журнал">×</button></header>${rows}`
    + (gm && log.length ? `<p class="ohj-note">Отмена возвращает разницу: то, что случилось позже, остаётся.</p>` : "");
}

function place() {
  const el = J.el, r = J.anchor?.getBoundingClientRect?.();
  if (!el) return;
  if (r?.width) {
    el.style.left = `${Math.max(8, Math.min(Math.round(r.left), innerWidth - el.offsetWidth - 8))}px`;
    el.style.top = "auto";
    el.style.bottom = `${Math.round(innerHeight - r.top + 8)}px`;
    el.style.maxHeight = `${Math.max(160, Math.round(r.top - 24))}px`;
    // якорь у верхнего края экрана: окну некуда встать сверху — ставим под якорь
    if (el.getBoundingClientRect().top < 8) {
      el.style.bottom = "auto";
      el.style.top = `${Math.round(r.bottom + 8)}px`;
      el.style.maxHeight = `${Math.max(160, Math.round(innerHeight - r.bottom - 24))}px`;
    }
  }
}

function unbind() {
  if (J.onDoc) document.removeEventListener("pointerdown", J.onDoc, true);
  if (J.onKey) document.removeEventListener("keydown", J.onKey, true);
  J.onDoc = J.onKey = null;
}

/** Закрыть журнал. */
export function closeHpJournal() {
  unbind();
  J.el?.remove();
  J.el = null; J.actor = null; J.anchor = null;
}

function refresh() {
  if (!J.el || !J.actor) return;
  J.el.innerHTML = html(J.actor);
  place();
}

async function onClick(e) {
  if (e.target.closest(".ohj-x")) { closeHpJournal(); sfx("wipeLow"); return; }
  const b = e.target.closest("[data-undo]");
  if (!b || b.disabled || !J.actor) return;
  b.disabled = true;
  const ok = await undoHpEntry(J.actor, b.dataset.undo);
  if (ok) sfx("ripLow"); else { sfx("errorLow"); if (b.isConnected) b.disabled = false; }
}

/** Открыть журнал бойца над якорем (строкой ХП в HUD) или закрыть, если он уже открыт. */
export function toggleHpJournal(actor, anchor) {
  if (J.el && J.actor?.uuid === actor?.uuid) { closeHpJournal(); sfx("wipeLow"); return; }
  closeHpJournal();
  if (!actor) return;
  const el = document.createElement("section");
  el.id = PANEL;
  el.className = "oth-surface order-hp-journal";
  try { el.dataset.scheme = localStorage.getItem("osx-scheme") ?? "order"; } catch { el.dataset.scheme = "order"; }
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-label", `Журнал ХП: ${actor.name}`);
  el.addEventListener("click", onClick);
  document.body.appendChild(el);
  J.el = el; J.actor = actor; J.anchor = anchor ?? null;
  refresh();
  el.querySelector(".ohj-x")?.focus({ preventScroll: true });
  sfx("popupLow");

  J.onDoc = (e) => { if (!el.contains(e.target)) closeHpJournal(); };
  J.onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); closeHpJournal(); anchor?.focus?.(); } };
  document.addEventListener("pointerdown", J.onDoc, true);
  document.addEventListener("keydown", J.onKey, true);

  if (!J.hooked) {
    J.hooked = true;
    // журнал живой: запись появилась или отменена — список обновляется
    Hooks.on("updateActor", (a) => { if (J.el && J.actor && (a === J.actor || a?.uuid === J.actor.uuid)) { J.actor = a; refresh(); } });
  }
}
