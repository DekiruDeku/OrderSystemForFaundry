/* =========================================================================
   Order | Режим социалки: слой интерфейса поверх сцены.
   Три корня:
   - #order-social-stage — под интерфейсом Foundry: свет фазы, затемнение, фон локации со спрайтами;
   - #order-social       — над интерфейсом, под окнами: фазы, отряд, пульт, полоса выбора, встреча, тренировка;
   - #order-social-pins  — внутри #hud Foundry: точки социалки, которые ездят и масштабируются вместе со сценой.
   G — показанное общее состояние (копия настройки мира), V — местное состояние этого клиента.
   Переходы считаются из разницы состояний: пришло новое, слой доиграл движение и перерисовался.
   ========================================================================= */

import { NS, PHASES, PHASE_IDS, DISTRICTS, TRACKS, MODS, BG_LIBRARY } from "./data.js";
import * as R from "./rules.js";
import * as SYS from "./system.js";
import * as ST from "./state.js";
import { sfx } from "./sfx.js";
import { SYMBOLS, ic } from "./icons.js";
import * as CARDS from "./cards/store.js";
import * as CARDMAN from "./cards/manager.js";

let root = null, stage = null, pinsEl = null;
let G = null;
/* crop — мастер кадрирует портрет: { id, d: { src, x, y, zoom } }; cal — черновик открытого календаря: { day, on, d, m, y } */
const V = { select: true, pin: null, track: "meet", editing: false, district: null, busy: false, tab: "char", crop: null, cal: null };

/* ---------- мелочи ---------- */
const all = () => [root, stage, pinsEl].filter(Boolean);
const $ = (s) => { for (const r of all()) { const n = r.querySelector(s); if (n) return n; } return null; };
const $$ = (s) => all().flatMap((r) => [...r.querySelectorAll(s)]);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sign = R.sign, clamp = R.clamp;
const plural = (n, a, b, c) => { const m = Math.abs(n) % 100, k = m % 10; return m > 10 && m < 20 ? c : k === 1 ? a : k >= 2 && k <= 4 ? b : c; };
const first = (a) => String(a?.name ?? "").split(" ")[0];
const last = (name) => String(name ?? "").split(" ").slice(-1)[0];
const reducedMq = window.matchMedia("(prefers-reduced-motion: reduce)");
const calm = () => { try { if (!game.settings.get(NS, "motion")) return true; } catch { /* настройка ещё не готова */ } return reducedMq.matches; };
const wait = (ms) => sleep(calm() ? Math.min(ms, 60) : ms);

const isGM = () => game.user.isGM;
const party = () => SYS.party(G);
const turnActor = () => SYS.actor(G?.turn?.actorId);
const canAct = () => !!G?.turn && SYS.canControl(game.user, turnActor());
const scene = () => canvas?.scene ?? null;
const pts = () => ST.pointsOf(scene());
const point = (id) => pts().find((p) => p.id === id) ?? null;
const turnPoint = () => (G?.turn?.pointId ? ST.findPoint(G.turn.sceneId, G.turn.pointId) : null);
const used = (id) => G?.used?.[id] ?? {};
const phase = (id = G.phase) => ST.phaseOf(id);
const allDone = () => party().length > 0 && party().every((a) => used(a.id).done);
const npc = (id) => SYS.npcInfo(SYS.actor(id));
const act = (name, data) => ST.request(name, data);

function inkFor(hex) {
  const n = parseInt(String(hex).replace("#", "").slice(0, 6), 16) || 0, r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.56 ? "#050507" : "#ffffff";
}
/* портрет: пока мастер двигает кадр, показываем черновик */
const portrait = (a) => (V.crop && V.crop.id === a?.id ? { ...SYS.portraitOf(a), ...V.crop.d, src: V.crop.d.src || SYS.portraitOf(a).src } : SYS.portraitOf(a));
const figStyle = (a) => { const p = portrait(a); return `--px:${p.x}%;--py:${p.y}%;--z:${p.zoom}`; };
const fig = (a) => `<img class="fig" src="${esc(portrait(a).src)}" alt="" draggable="false" style="${figStyle(a)}">`;
const pc = (a) => { const c = SYS.colorOf(a); return `--pc:${c};--pc-ink:${inkFor(c)}`; };
const rgbOf = (hex) => { const n = parseInt(String(hex).replace("#", "").slice(0, 6), 16) || 0; return `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`; };

/* ---------- движение, удар, вспышка ---------- */
function anim(el, frames, opts = {}) {
  if (!el) return Promise.resolve();
  const o = { fill: "backwards", ...opts };
  if (calm()) { o.duration = 1; o.delay = 0; }
  let a;
  try { a = el.animate(frames, o); } catch { return Promise.resolve(); }
  return Promise.race([a.finished.catch(() => {}), sleep((o.duration || 0) + (o.delay || 0) + 150)]).then(() => { try { a.finish(); } catch { /* уже снята */ } });
}
async function hitStop(ms) {
  if (calm()) return;
  all().forEach((r) => r.classList.add("is-frozen"));
  await sleep(ms);
  all().forEach((r) => r.classList.remove("is-frozen"));
}
function shake(trauma) {
  if (calm()) return;
  const amp = trauma * trauma * 18, frames = [], N = 10;
  for (let i = 0; i <= N; i++) {
    const d = 1 - i / N;
    frames.push({ transform: `translate(${(Math.sin(i * 1.7 + 0.4) * amp * d).toFixed(1)}px, ${(Math.sin(i * 2.3 + 1.1) * amp * 0.7 * d).toFixed(1)}px) rotate(${(Math.sin(i * 1.1) * trauma * 0.3 * d).toFixed(2)}deg)` });
  }
  for (const el of [root, stage, document.getElementById("board")]) el?.animate(frames, { duration: 240 + trauma * 280, easing: "linear" });
}
function flash(strength = 0.8) {
  if (calm()) return;
  const el = document.createElement("i");
  el.className = "fx-flash";
  $("#oso-fx").append(el);
  el.animate([{ opacity: 0 }, { opacity: strength, offset: 0.25 }, { opacity: 0 }], { duration: 240, easing: "ease-out" });
  setTimeout(() => el.remove(), 400);
}
function fxNum(text, fromEl, bad = false) {
  const fx = $("#oso-fx");
  if (!fromEl || !fx) return;
  const r = fromEl.getBoundingClientRect();
  const el = document.createElement("b");
  el.className = `fx-num${bad ? " bad" : ""}`;
  el.textContent = text;
  el.style.left = `${r.left + r.width / 2}px`;
  el.style.top = `${r.top}px`;
  fx.append(el);
  anim(el, [{ opacity: 0, transform: "translateY(10px) scale(0.6)" }, { opacity: 1, transform: "translateY(-18px) scale(1.15)", offset: 0.3 }, { opacity: 0, transform: "translateY(-54px) scale(1)" }], { duration: 900, easing: "cubic-bezier(0.19,1,0.22,1)", fill: "forwards" }).then(() => el.remove());
}
let toastTimer = 0;
export function toast(text, bad = false) {
  if (!root || !G?.active) { ui.notifications?.[bad ? "warn" : "info"]?.(text); return; }
  $$(".fx-toast").forEach((n) => n.remove());
  const el = document.createElement("p");
  el.className = "fx-toast";
  el.style.setProperty("--tc", bad ? "var(--blood)" : "var(--gold)");
  el.textContent = text;
  $("#oso-fx").append(el);
  if (bad) sfx.play("deny");
  anim(el, [{ opacity: 0, transform: "translateY(-14px)" }, { opacity: 1, transform: "none" }], { duration: 260, easing: "cubic-bezier(0.19,1,0.22,1)" });
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => anim(el, [{ opacity: 1 }, { opacity: 0 }], { duration: 200, fill: "forwards" }).then(() => el.remove()), 3400);
  announce(text);
}
const announce = (text) => { const n = $("#oso-live"); if (n) n.textContent = text; };
async function banner({ title, sub = "", color = "var(--red)", ink = "#fff", icon = "", hold = 760 }) {
  const el = document.createElement("div");
  el.className = "fx-banner";
  el.style.setProperty("--bn", color);
  el.style.setProperty("--bn-ink", ink);
  el.innerHTML = `${icon ? ic(icon) : ""}<b>${esc(title)}</b>${sub ? `<span>${esc(sub)}</span>` : ""}`;
  $("#oso-fx").append(el);
  await anim(el, [{ clipPath: "inset(0 100% 0 0)", transform: "skewY(-4deg)" }, { clipPath: "inset(0 0 0 0)", transform: "skewY(0deg)" }], { duration: 360, easing: "cubic-bezier(0.19,1,0.22,1)" });
  await wait(hold);
  await anim(el, [{ clipPath: "inset(0 0 0 0)" }, { clipPath: "inset(0 0 0 100%)" }], { duration: 300, easing: "cubic-bezier(0.55,0,0.75,0.2)", fill: "forwards" });
  el.remove();
}

/* =========================================================================
   Корни и раскладка вокруг интерфейса Foundry
   ========================================================================= */
function mount() {
  if (root) return;
  stage = document.createElement("div");
  stage.id = "order-social-stage";
  stage.className = "oso oso-stage";
  stage.innerHTML = `<div class="so-grade"></div><div class="so-scrim"></div><div class="so-loc" id="oso-loc" hidden></div>`;
  root = document.createElement("section");
  root.id = "order-social";
  root.className = "oso oso-hud";
  root.setAttribute("aria-label", "Режим социалки");
  root.innerHTML = `${SYMBOLS}
    <div class="so-rail" id="oso-rail"></div>
    <div class="so-left" id="oso-left"></div>
    <div class="so-enc" id="oso-enc" hidden></div>
    <aside class="so-dock" id="oso-dock"></aside>
    <div class="so-train" id="oso-train" hidden></div>
    <footer class="so-turn" id="oso-turn"></footer>
    <div class="so-select" id="oso-select" hidden></div>
    <div class="so-fx" id="oso-fx" aria-hidden="true"></div>
    <div class="sr-only" id="oso-live" aria-live="polite"></div>`;
  pinsEl = document.createElement("div");
  pinsEl.id = "order-social-pins";
  pinsEl.className = "oso so-pins";
  document.body.append(stage, root);
  attachPins();
  bindEvents();
}
function attachPins() {
  const hud = document.getElementById("hud");
  if (hud && pinsEl && pinsEl.parentElement !== hud) hud.append(pinsEl);
}
/* Отступы от штатных панелей: левая колонка инструментов, боковая панель, панель макросов */
function measure() {
  if (!root) return;
  const rc = (sel) => { const n = document.querySelector(sel); const r = n?.getBoundingClientRect(); return r && r.width ? r : null; };
  const col = rc("#ui-left-column-1") ?? rc("#scene-controls"), side = rc("#sidebar"), hot = rc("#hotbar"), nav = rc("#scene-navigation");
  const uiL = Math.round((col ? col.right : 56) + 12);
  const sideW = Math.round(side ? Math.max(0, window.innerWidth - side.left) + 4 : 8);
  const hotH = Math.round(hot ? Math.max(0, window.innerHeight - hot.top) + 8 : 12);
  const navR = Math.round(nav && nav.left < window.innerWidth / 2 && nav.top < 80 ? nav.right + 12 : 0);
  for (const r of [root, stage]) {
    r.style.setProperty("--ui-l", `${uiL}px`);
    r.style.setProperty("--left-w", `${uiL + 84}px`);
    r.style.setProperty("--side-w", `${sideW}px`);
    r.style.setProperty("--hot-h", `${hotH}px`);
    r.style.setProperty("--nav-r", `${navR}px`);
  }
}
function applyTheme() {
  const a = SYS.userColor(), t = G?.turn ? SYS.colorOf(turnActor()) : a, ph = phase().color;
  for (const r of all()) {
    r.style.setProperty("--accent", a); r.style.setProperty("--accent-ink", inkFor(a));
    r.style.setProperty("--turn", t); r.style.setProperty("--turn-ink", inkFor(t)); r.style.setProperty("--turn-rgb", rgbOf(t));
    r.style.setProperty("--ph", ph);
    r.dataset.phase = G.phase;
    r.dataset.step = G.turn ? G.turn.step : "idle";
    r.dataset.vn = G.turn?.vn ? "1" : "0";
    /* полоса выбора и сон закрывают сцену: точки на это время прячутся */
    r.dataset.band = V.select ? "1" : "0";
    r.classList.toggle("is-calm", calm());
    r.classList.toggle("is-edit", V.editing);
    r.classList.toggle("is-gm", isGM());
  }
}

/* =========================================================================
   Отрисовка
   ========================================================================= */
function render() {
  if (!root) return;
  const on = !!G?.active;
  for (const r of all()) r.hidden = !on;
  if (!on) { $$(".fx-banner, .fx-toast").forEach((n) => n.remove()); return; }
  const active = document.activeElement, fk = active?.getAttribute?.("data-fk");
  const typed = fk && active.matches("input, textarea") ? { v: active.value, s: active.selectionStart, e: active.selectionEnd } : null;
  attachPins();
  applyTheme();
  measure();
  probeSprites();
  renderRail(); renderLeft(); renderPins(); renderDock(); renderTurn();
  renderSelect(); renderEnc(); renderLoc(); renderPanel();
  if (fk) {
    const el = root.querySelector(`[data-fk="${CSS.escape(fk)}"]`);
    el?.focus({ preventScroll: true });
    if (typed && el?.matches("input, textarea") && el.value !== typed.v) {
      el.value = typed.v;
      try { el.setSelectionRange(typed.s, typed.e); } catch { /* у числовых полей выделения нет */ }
    }
  }
}

function renderRail() {
  const i = PHASE_IDS.indexOf(G.phase);
  const next = G.phase === "night" ? "Бросок сна и новый день" : `Следующая фаза: ${PHASES[i + 1]?.name ?? ""}`;
  const dp = ST.shownDate(G);
  const dayIn = dp ? `<span class="rail-date"><b>${dp.d}</b>${ST.MONTHS[dp.m - 1]} ${dp.y}</span>` : `<span>День <b>${G.day}</b></span>`;
  const dayTip = dp ? `День ${G.day}` : "";
  if (!isGM()) V.cal = null;
  $("#oso-rail").innerHTML = `<div class="rail-daywrap">
    ${isGM() ? `<button type="button" class="rail-day rail-day--btn" data-act="cal" data-fk="cal" aria-expanded="${!!V.cal}" aria-label="Календарь: ${dp ? `${esc(ST.dateText(G.date))}, день ${G.day}` : `день ${G.day}`}. Настроить" data-tooltip="${dayTip ? `${dayTip}. ` : ""}Настроить день и дату">${dayIn}</button>`
      : `<div class="rail-day"${dayTip ? ` data-tooltip="${dayTip}"` : ""}>${dayIn}</div>`}
    ${V.cal ? calPop(V.cal) : ""}</div>
    <ol class="rail-phases">${PHASES.map((p, n) => `<li class="rail-ph${n < i ? " is-past" : ""}${n === i ? " is-now" : ""}"${n === i ? ' aria-current="step"' : ""}><span>${ic(`p-${p.id}`)}${p.name}</span></li>`).join("")}</ol>
    ${isGM() ? `<button type="button" class="rail-step" data-act="nextPhase" data-fk="next" aria-label="${next}" data-tooltip="${next}">${ic("i-next")}</button>` : ""}`;
}

/* Календарь мастера. Правки идут в черновик V.cal и пишутся в состояние одной заявкой по «Сохранить»:
   пока мастер печатает, поля не перерисовываются и ничего не теряется. Дата хранится и тогда,
   когда на рельсе показан номер дня. */
function calDraft() {
  const p = ST.dateParts(G.date) ?? ST.dateParts(ST.DATE_DEFAULT);
  return { day: G.day, on: !!ST.shownDate(G), d: p.d, m: p.m, y: p.y };
}
function calPop(c) {
  return `<div class="rail-cal" role="dialog" aria-label="Календарь социалки">
    <div class="cal-row"><span class="dk-k">Номер дня</span>
      <div class="cal-step"><button type="button" class="cal-b" data-act="calDay" data-v="-1" data-fk="cal:d-" aria-label="День назад"${c.day <= 1 ? " disabled" : ""}>${ic("i-minus")}</button>
        <input class="inp num" data-f="calDay" data-fk="f:calDay" type="number" min="1" max="9999" step="1" value="${c.day}" aria-label="Номер дня">
        <button type="button" class="cal-b" data-act="calDay" data-v="1" data-fk="cal:d+" aria-label="День вперёд">${ic("i-plus")}</button></div></div>
    <div class="cal-row"><span class="dk-k">Что показывать на рельсе</span>
      <div class="chips" role="radiogroup" aria-label="Что показывать на рельсе">
        <button type="button" class="chip" role="radio" aria-pressed="${!c.on}" data-act="calMode" data-v="day" data-fk="cal:m-day">Номер дня</button>
        <button type="button" class="chip" role="radio" aria-pressed="${c.on}" data-act="calMode" data-v="date" data-fk="cal:m-date">${ic("i-cal")}Дату</button></div></div>
    <div class="cal-row"><span class="dk-k">Дата</span>
      <div class="cal-date">
        <input class="inp num" data-f="calD" data-fk="f:calD" type="number" min="1" max="31" step="1" value="${c.d}" aria-label="Число">
        <select class="inp" data-f="calM" data-fk="f:calM" aria-label="Месяц">${ST.MONTHS.map((m, i) => `<option value="${i + 1}"${i + 1 === c.m ? " selected" : ""}>${m}</option>`).join("")}</select>
        <input class="inp num" data-f="calY" data-fk="f:calY" type="number" min="100" max="9999" step="1" value="${c.y}" aria-label="Год"></div>
      <p class="dk-note">Дата хранится всегда и с новым днём сама уходит на сутки вперёд, даже если на рельсе номер дня.</p></div>
    <div class="dk-actions"><button type="button" class="btn btn--sm btn--red" data-act="calSave" data-fk="cal:ok"><span>${ic("i-check")}Сохранить</span></button>
      <button type="button" class="btn btn--sm btn--ghost" data-act="cal" data-fk="cal:no"><span>Отмена</span></button></div>
  </div>`;
}
function calRedraw(fk) {
  renderRail();
  if (fk) root.querySelector(`[data-fk="${CSS.escape(fk)}"]`)?.focus({ preventScroll: true });
}

function statusOf(a) {
  const u = used(a.id);
  if (G.turn?.actorId === a.id) return "ходит сейчас";
  if (u.done) return "сходил";
  if (G.ready.includes(a.id)) return "готов";
  return "ждёт";
}
function pips(a) {
  const u = used(a.id);
  if (u.track === "recovery" || u.track === "event") return `<i class="pip${u.alt ? " is-on" : ""}"></i>`;
  return `<i class="pip${u.enc ? " is-on" : ""}"></i><i class="pip${u.train ? " is-on" : ""}"></i>`;
}
function renderLeft() {
  const ids = [...new Set(pts().filter((p) => isGM() || !p.hidden).map((p) => p.district))].filter((d) => d && d !== "none" && DISTRICTS[d]);
  $("#oso-left").innerHTML = `
    <button type="button" class="party-open" data-act="openSelect" data-fk="open-select" aria-label="Выбор персонажа" data-tooltip="Выбор персонажа">${ic("i-users")}</button>
    ${party().map((a) => {
      const u = used(a.id), turn = G.turn?.actorId === a.id, st = statusOf(a);
      const mark = turn ? "i-play" : u.done ? "i-check" : G.ready.includes(a.id) ? "i-hand" : "";
      return `<div class="pt-wrap"><button type="button" class="pt${turn ? " is-turn" : ""}${u.done ? " is-done" : ""}${!turn && !u.done && G.ready.includes(a.id) ? " is-ready" : ""}" data-id="${a.id}" data-act="openSelect" style="${pc(a)};${figStyle(a)}" aria-label="${esc(a.name)}: ${st}">
        ${fig(a)}${mark ? `<span class="pt-mark">${ic(mark)}</span>` : ""}<span class="pt-pips">${pips(a)}</span></button>
        <span class="pt-tip"><b>${esc(a.name)}</b>${st} · ${esc(SYS.ownerName(a))}</span></div>`;
    }).join("")}
    <div class="so-tools">
      <button type="button" class="tool" data-act="sound" aria-pressed="${sfx.enabled}" aria-label="${sfx.enabled ? "Выключить звук режима" : "Включить звук режима"}" data-tooltip="Звук режима">${ic(sfx.enabled ? "i-sound" : "i-mute")}</button>
      ${isGM() ? `<button type="button" class="tool" data-act="edit" data-fk="edit" aria-pressed="${V.editing}" aria-label="Расставить точки на сцене" data-tooltip="Точки сцены: расставить и настроить">${ic("i-edit")}</button>` : ""}
    </div>
    ${ids.length > 1 ? `<div class="so-legend">${ids.map((d) => `<button type="button" class="lg" data-act="district" data-v="${d}" aria-pressed="${V.district === d}" style="--dc:${DISTRICTS[d].color}">${esc(DISTRICTS[d].name)}</button>`).join("")}</div>` : ""}`;
}

/* ---------- точки на сцене ---------- */
function sceneRect() {
  const r = canvas?.dimensions?.sceneRect;
  return r ? { x: r.x, y: r.y, w: r.width, h: r.height } : { x: 0, y: 0, w: 1000, h: 1000 };
}
function renderPins() {
  if (!pinsEl) return;
  pinsEl.style.setProperty("--k", String(canvas?.stage?.scale?.x || 1));
  const rect = sceneRect(), turnId = G.turn?.actorId, sid = scene()?.id;
  pinsEl.innerHTML = pts().filter((p) => isGM() || !p.hidden).map((p) => {
    const d = ST.districtOf(p), open = ST.isOpen(p, G.phase);
    const who = party().filter((a) => used(a.id).loc === p.id && (used(a.id).scene ?? sid) === sid);
    const cls = ["pin", p.major ? "is-major" : "", open ? "" : "is-closed", p.hidden ? "is-hidden" : "", V.pin === p.id ? "is-sel" : "", p.x > 60 ? "is-left" : "", V.district && V.district !== p.district ? "is-dim" : ""].filter(Boolean).join(" ");
    const badge = p.hidden ? "i-eyeoff" : !open ? "i-lock" : p.link ? "i-door" : "";
    const state = [d.name, open ? "" : `закрыто: ${phase().name.toLowerCase()}`, p.hidden ? "скрыта от игроков" : "", p.link ? "переход на сцену" : ""].filter(Boolean).join(", ");
    return `<button type="button" class="${cls}" data-act="pin" data-id="${esc(p.id)}" data-fk="pin:${esc(p.id)}" style="left:${(rect.x + (p.x / 100) * rect.w).toFixed(1)}px;top:${(rect.y + (p.y / 100) * rect.h).toFixed(1)}px;--dc:${d.color}" aria-label="${esc(p.name)}. ${esc(state)}" aria-pressed="${V.pin === p.id}">
      <span class="pin-in"><span class="pin-dot"></span><span class="pin-label">${esc(p.name)}</span>${badge ? `<span class="pin-badge">${ic(badge)}</span>` : ""}
      ${who.length ? `<span class="pin-who">${who.map((a) => `<span class="who${a.id === turnId ? " is-now" : ""}" style="${pc(a)};${figStyle(a)}" data-tooltip="${esc(a.name)}">${fig(a)}</span>`).join("")}</span>` : ""}</span></button>`;
  }).join("");
}

/* ---------- док ---------- */
const trackName = (id) => TRACKS.find((t) => t.id === id)?.name ?? "";
function mini(n, attrs = "", cls = "") {
  if (!n) return "";
  return `<button type="button" class="mini ${cls}" ${attrs} style="--nc:${n.tint}" data-tooltip="${esc(n.name)}" aria-label="${esc(n.name)}"><img src="${esc(n.img)}" alt="" draggable="false"></button>`;
}
const npcOptions = (skip = []) => SYS.npcActors().filter((a) => !skip.includes(a.id)).map((a) => `<option value="${a.id}">${esc(a.name)}</option>`).join("");
const bgName = (src) => Object.values(BG_LIBRARY).find((b) => b.src === src)?.label ?? String(src).split("/").pop();

function dossier(p) {
  const d = ST.districtOf(p), t = G.turn, a = turnActor(), open = ST.isOpen(p, G.phase);
  const here = t && t.step === "map";
  const phases = p.phases ?? PHASE_IDS;
  let cta = "";
  if (!t) cta = `<p class="dk-note">Слово никому не передано. ${isGM() ? "Открой выбор персонажа и дай слово игроку." : "Слово даёт мастер."}</p>`;
  else if (here && canAct()) {
    cta = `<div class="dk-row"><span class="dk-k" id="oso-trk">Чем займётся ${esc(first(a))}</span>
      <div class="tracks" role="radiogroup" aria-labelledby="oso-trk">${TRACKS.map((x) => `<button type="button" class="track" role="radio" aria-checked="${V.track === x.id}" data-act="track" data-v="${x.id}" data-fk="track:${x.id}">${ic(x.icon)}<b>${x.name}</b><small>${x.text}</small></button>`).join("")}</div></div>
      ${open ? `<button type="button" class="btn btn--turn btn--big btn--wide" data-act="go" data-fk="go"><span>${ic("i-walk")}Пойти сюда</span></button>`
        : `<p class="dk-note"><b>Закрыто: ${phase().name.toLowerCase()}.</b> Открыто: ${phases.map((x) => phase(x).name.toLowerCase()).join(", ") || "никогда"}.</p>
           ${isGM() ? `<button type="button" class="btn btn--wide" data-act="go" data-v="force"><span>${ic("i-walk")}Пустить всё равно</span></button>` : ""}`}`;
  } else if (here) cta = `<p class="dk-note">Сейчас ходит <b>${esc(a?.name)}</b>. Место выбирает ${esc(SYS.ownerName(a))}.</p>`;
  const link = p.link ? game.scenes.get(p.link) : null;
  const sceneBtn = link && (isGM() || canAct()) ? `<button type="button" class="btn btn--wide" data-act="scene" data-v="${link.id}" data-fk="scene"><span>${ic("i-door")}Перейти: ${esc(link.name)}</span></button>` : "";
  const deck = (p.deck ?? []).map(npc).filter(Boolean);
  const gm = !isGM() ? "" : `
    <div class="dk-row"><span class="dk-k">Колода места · ${deck.length} ${plural(deck.length, "карта", "карты", "карт")}</span>
      ${deck.length ? `<div class="minis">${deck.map((n) => mini(n, "disabled")).join("")}</div>` : `<p class="dk-note">Колода пуста. На встрече можно взять пул или любого НПС.</p>`}</div>
    <div class="dk-actions">
      <button type="button" class="btn btn--sm" data-act="hide" data-fk="hide"><span>${ic(p.hidden ? "i-eye" : "i-eyeoff")}${p.hidden ? "Показать игрокам" : "Скрыть от игроков"}</span></button>
      <button type="button" class="btn btn--sm" data-act="edit" data-v="on"><span>${ic("i-edit")}Править точку</span></button>
    </div>`;
  return `<section class="dk dk--place" style="--dc:${d.color}" aria-label="Место: ${esc(p.name)}">
    <div class="dk-h">${ic("i-pin")}Место<button type="button" class="dk-x" data-act="unpin" aria-label="Закрыть досье">${ic("i-close")}</button></div>
    <div class="dk-b">
      <h2 class="dk-title">${esc(p.name)}</h2>
      <div class="chips"><span class="chip chip--dc">${esc(d.name)}</span>${p.hidden ? `<span class="chip chip--warn">${ic("i-eyeoff")}Скрыта от игроков</span>` : ""}${link ? `<span class="chip">${ic("i-door")}Своя сцена</span>` : ""}</div>
      ${p.desc ? `<p class="dk-text">${esc(p.desc)}</p>` : ""}
      <div class="dk-row"><span class="dk-k">Открыто</span><div class="chips">${PHASES.map((x) => `<span class="chip ${phases.includes(x.id) ? "chip--on" : "chip--off"}">${ic(`p-${x.id}`)}${x.name}</span>`).join("")}</div></div>
      <div class="dk-row"><span class="dk-k">Удобно тренировать</span><div class="chips">${ST.placeTrainLabels(p).length ? ST.placeTrainLabels(p).map((x) => `<span class="chip">${esc(x)}</span>`).join("") : `<span class="dk-note">Здесь нет условий для тренировки.</span>`}</div></div>
      ${gm}${cta}${sceneBtn}
    </div></section>`;
}

function editor(p) {
  const check = (on, a, v, label, icon = "") => `<button type="button" class="chip" aria-pressed="${!!on}" data-act="${a}" data-v="${v}" data-fk="${a}:${v}">${icon ? ic(icon) : ""}${label}</button>`;
  const phases = p.phases ?? PHASE_IDS, deck = (p.deck ?? []).map(npc).filter(Boolean), bgs = p.bgs ?? [];
  const lib = Object.values(BG_LIBRARY).filter((b) => !bgs.includes(b.src));
  return `<section class="dk dk--gm" aria-label="Редактор точки">
    <div class="dk-h">${ic("i-edit")}Точка сцены<button type="button" class="dk-x" data-act="edit" data-v="off" aria-label="Закончить расстановку">${ic("i-close")}</button></div>
    <div class="dk-b">
      <label class="fld"><span>Название</span><input class="inp" data-f="name" data-fk="f:name" value="${esc(p.name)}" maxlength="60" autocomplete="off"></label>
      <label class="fld"><span>Описание для игроков</span><textarea class="inp" data-f="desc" data-fk="f:desc" rows="2">${esc(p.desc)}</textarea></label>
      <label class="fld"><span>Район</span><select class="inp" data-f="district" data-fk="f:district">${Object.entries(DISTRICTS).map(([k, v]) => `<option value="${k}"${k === p.district ? " selected" : ""}>${esc(v.name)}</option>`).join("")}</select></label>
      <div class="dk-row"><span class="dk-k">Открыта по фазам</span><div class="chips">${PHASES.map((x) => check(phases.includes(x.id), "ePhase", x.id, x.name, `p-${x.id}`)).join("")}</div></div>
      <div class="dk-row"><span class="dk-k">Видимость</span><div class="chips">${check(p.hidden, "eFlag", "hidden", "Скрыта от игроков", "i-eyeoff")}${check(p.major, "eFlag", "major", "Подпись видна всегда")}</div></div>
      <div class="dk-row so-drop" data-drop="deck"><span class="dk-k">Колода НПС · ${deck.length}. Нажми на карту, чтобы убрать</span>
        ${deck.length ? `<div class="minis">${deck.map((n) => mini(n, `data-act="eDeckDel" data-v="${n.id}"`)).join("")}</div>` : ""}
        <select class="inp" data-f="deckAdd" data-fk="f:deckAdd"><option value="">Добавить НПС…</option>${npcOptions(p.deck ?? [])}</select>
        <p class="dk-note">Можно перетащить сюда актёра или папку из боковой панели.</p></div>
      <div class="dk-row"><span class="dk-k">Фоны локации · первый по умолчанию</span>
        ${bgs.length ? `<div class="thumbs">${bgs.map((src) => `<button type="button" class="thumb" data-act="eBgDel" data-v="${esc(src)}" aria-pressed="true" data-tooltip="Убрать: ${esc(bgName(src))}" aria-label="Убрать фон ${esc(bgName(src))}"><img src="${esc(src)}" alt="" loading="lazy"></button>`).join("")}</div>` : `<p class="dk-note">Своих фонов нет: откроется фон района.</p>`}
        <div class="thumbs">${lib.map((b) => `<button type="button" class="thumb" data-act="eBgAdd" data-v="${esc(b.src)}" aria-pressed="false" data-tooltip="Добавить: ${esc(b.label)}" aria-label="Добавить фон ${esc(b.label)}"><img src="${esc(b.src)}" alt="" loading="lazy"></button>`).join("")}<button type="button" class="thumb thumb--add" data-act="eBgFile" aria-label="Выбрать файл фона" data-tooltip="Выбрать файл">${ic("i-plus")}</button></div></div>
      <div class="dk-row"><span class="dk-k">Удобно тренировать</span><div class="chips">${R.CHAR_KEYS.map((k) => check((p.train ?? []).includes(k), "eTrain", k, R.CHAR[k])).join("")}</div>
        ${(p.trainNames ?? []).length ? `<div class="chips">${p.trainNames.map((x) => `<button type="button" class="chip chip--x" aria-pressed="true" data-act="eNameDel" data-v="${esc(x)}" data-tooltip="Убрать" aria-label="Убрать: ${esc(x)}">${esc(x)}${ic("i-close")}</button>`).join("")}</div>` : ""}
        <label class="fld"><span>Своё: навык или заклинание по названию</span><input class="inp" data-f="trainName" data-fk="f:trainName" maxlength="60" autocomplete="off" placeholder="Например: Ремесло оружейника"></label>
        <p class="dk-note">Enter добавляет. Навык или заклинание с таким названием тренируется здесь без штрафа за место.</p></div>
      <label class="fld"><span>Переход на сцену</span><select class="inp" data-f="link" data-fk="f:link"><option value="">Нет, место открывается фоном</option>${game.scenes.filter((s) => s.id !== scene()?.id).map((s) => `<option value="${s.id}"${s.id === p.link ? " selected" : ""}>${esc(s.name)}</option>`).join("")}</select></label>
      <div class="dk-actions"><button type="button" class="btn btn--sm" data-act="eDelete"><span>${ic("i-trash")}Удалить точку</span></button></div>
    </div></section>`;
}
function editorIntro() {
  const n = pts().length;
  return `<section class="dk dk--gm" aria-label="Расстановка точек"><div class="dk-h">${ic("i-edit")}Точки сцены<button type="button" class="dk-x" data-act="edit" data-v="off" aria-label="Закончить расстановку">${ic("i-close")}</button></div>
    <div class="dk-b"><h2 class="dk-title">Расставь точки</h2><p class="dk-text">Щёлкни по сцене, чтобы поставить точку. Точку можно тянуть. Щёлкни по точке, чтобы настроить колоду, фоны и расписание.</p>
    <p class="dk-note">На этой сцене ${n} ${plural(n, "точка", "точки", "точек")}. Точки хранятся в самой сцене, поэтому режим работает на любой.</p>
    <div class="dk-actions"><button type="button" class="btn btn--red" data-act="edit" data-v="off"><span>${ic("i-check")}Готово</span></button></div></div></section>`;
}

/* пульт мастера: что ГМ решает на текущем шаге */
function gmPanel() {
  const t = G.turn;
  const wrap = (title, body) => `<section class="dk dk--gm" aria-label="Пульт мастера"><div class="dk-h">${ic("i-flag")}Пульт мастера</div><div class="dk-b">${title ? `<h2 class="dk-title">${title}</h2>` : ""}${body}</div></section>`;
  if (G.sleep && V.select) return wrap("Сон", `<p class="dk-text">Каждый кидает кубик и прибавляет половину Стойкости духа. 1–8 кошмар, 9–16 обычный сон, 17–20 хороший.</p>
    <div class="dk-row"><span class="dk-k">Сколько стресса даёт или снимает</span><div class="chips">${[10, 20, 30].map((v) => `<button type="button" class="chip" aria-pressed="${G.sleep.amount === v}" data-act="sleepAmount" data-v="${v}" data-fk="sa:${v}">${v}</button>`).join("")}</div></div>
    <div class="dk-actions"><button type="button" class="btn btn--sm" data-act="sleepAll"><span>${ic("i-d20")}Бросить за всех</span></button><button type="button" class="btn btn--sm btn--red" data-act="newDay" data-fk="newday"><span>${ic("p-morning")}Новый день</span></button></div>`);
  if (!t) {
    const list = party(), done = list.filter((a) => used(a.id).done).length, ready = G.ready.map(SYS.actor).filter(Boolean);
    const empty = !pts().length;
    const slept = G.sleep ? Object.keys(G.sleep.res).length : 0;
    return wrap("", `<p class="dk-text">${G.sleep ? `Ночь: идёт бросок сна. Бросили ${slept} из ${list.length}.` : list.length ? `Сходили ${done} из ${list.length}.` : "В отряде никого нет: назначь игрокам персонажей или собери отряд вручную."} </p>
      ${ready.length ? `<div class="dk-row"><span class="dk-k">Готовы взять слово</span><div class="chips">${ready.map((a) => `<button type="button" class="chip chip--good" data-act="floorTo" data-id="${a.id}" data-fk="floor:${a.id}" data-tooltip="Дать слово: ${esc(a.name)}">${ic("i-hand")}${esc(first(a))} · ${esc(SYS.ownerName(a))}</button>`).join("")}</div></div>` : ""}
      ${empty ? `<p class="dk-note"><b>На этой сцене нет точек социалки.</b> Расставь их: кнопка ниже или карандаш в левой колонке.</p>` : ""}
      <div class="dk-actions">${G.sleep
        ? `<button type="button" class="btn btn--sm btn--red" data-act="openSelect" data-fk="gm-sleep"><span>${ic("i-d20")}Бросок сна</span></button>
           <button type="button" class="btn btn--sm" data-act="newDay" data-fk="newday"><span>${ic("p-morning")}Новый день</span></button>`
        : `<button type="button" class="btn btn--sm btn--red" data-act="openSelect"><span>${ic("i-users")}Дать слово</span></button>
           <button type="button" class="btn btn--sm" data-act="nextPhase"><span>${ic("i-next")}${G.phase === "night" ? "Сон" : "Следующая фаза"}</span></button>`}
        <button type="button" class="btn btn--sm" data-act="partyEdit"><span>${ic("i-user")}Состав отряда</span></button>
        ${empty ? `<button type="button" class="btn btn--sm" data-act="edit" data-v="on"><span>${ic("i-edit")}Расставить точки</span></button>` : ""}
        <button type="button" class="btn btn--sm" data-act="modeOff"><span>${ic("i-close")}Выключить режим</span></button></div>`);
  }
  const a = turnActor(), p = turnPoint();
  if (t.step === "map") return wrap("", `<p class="dk-text">Слово у <b>${esc(a?.name)}</b>. Игрок выбирает место на сцене. Ты можешь выбрать за него.</p>
    <div class="dk-actions"><button type="button" class="btn btn--sm" data-act="takeFloor"><span>${ic("i-back")}Забрать слово</span></button></div>`);
  if (t.step === "enc") {
    const e = t.enc, deck = ST.deckIds(G);
    if (e.stage === "roll" || e.stage === "shuffle") {
      const off = e.stage === "shuffle" ? " disabled" : "";
      const src = (type, id, label, n) => `<button type="button" class="chip" role="radio" aria-pressed="${e.source.type === type && (e.source.id ?? "") === (id ?? "")}" data-act="src" data-t="${type}" data-v="${id ?? ""}" data-fk="src:${type}:${id ?? ""}"${off}>${esc(label)} · ${n}</button>`;
      return wrap("Откуда тянем карту", `<div class="chips" role="radiogroup" aria-label="Источник встречи">
          ${src("deck", null, "Колода места", (p?.deck ?? []).filter((id) => SYS.actor(id)).length)}${SYS.pools().map((f) => src("pool", f.id, `Папка «${f.name}»`, f.ids.length)).join("")}${src("any", null, "Любой НПС", SYS.npcActors().length)}</div>
        <label class="fld"><span>Или конкретный НПС</span><select class="inp" data-f="srcNpc" data-fk="f:srcNpc"${off}><option value="">Выбрать…</option>${SYS.npcActors().map((x) => `<option value="${x.id}"${e.source.type === "npc" && e.source.id === x.id ? " selected" : ""}>${esc(x.name)}</option>`).join("")}</select></label>
        <p class="dk-note">${deck.length ? `В колоде: ${deck.slice(0, 8).map((id) => esc(last(SYS.actor(id)?.name))).join(", ")}${deck.length > 8 ? ` и ещё ${deck.length - 8}` : ""}.` : "<b>Колода пуста.</b> Выбери папку, любого или конкретного НПС."}</p>
        <div class="dk-actions"><button type="button" class="btn btn--sm" data-act="encSkip"><span>Без встречи</span></button></div>`);
    }
    const n = npc(e.npcId);
    if (e.stage === "peek" && n) return wrap(esc(n.name), `<div class="chips">${n.role ? `<span class="chip">${esc(n.role)}</span>` : ""}${n.race ? `<span class="chip">${esc(n.race)}</span>` : ""}</div>
      ${npcTagFields(n)}
      <label class="fld"><span>Чем занят: увидят игроки</span><textarea class="inp" data-f="doing" data-fk="f:doing" rows="3">${esc(e.doing)}</textarea></label>
      ${cardField(n)}
      <div class="dk-actions"><button type="button" class="btn btn--sm btn--red" data-act="encReveal" data-fk="reveal"><span>${ic("i-eye")}Открыть всем</span></button><button type="button" class="btn btn--sm" data-act="encReshuffle"><span>${ic("i-shuffle")}Перетасовать</span></button>
        <button type="button" class="btn btn--sm" data-act="sprite" data-v="${n.id}"><span>${ic("i-image")}Спрайт карты</span></button></div>
      <label class="fld"><span>Заменить карту</span><select class="inp" data-f="replaceNpc" data-fk="f:replaceNpc"><option value="">Выбрать НПС…</option>${npcOptions([n.id])}</select></label>`);
    return wrap("", `<p class="dk-text">Карта открыта. ${esc(first(a))} решает, подойти или пройти мимо.</p>${cardAgain(n)}`);
  }
  /* локация */
  const bgs = [...new Set([...(p?.bgs ?? []), t.bg, ...Object.values(BG_LIBRARY).map((b) => b.src)].filter(Boolean))];
  const n = t.npcId ? npc(t.npcId) : null;
  const vnOk = SYS.vnAvailable();
  return wrap("", `
    <div class="dk-row"><span class="dk-k">Фон локации</span><div class="thumbs">${bgs.map((src) => `<button type="button" class="thumb" data-act="bg" data-v="${esc(src)}" data-fk="bg:${esc(src)}" aria-pressed="${t.bg === src}" data-tooltip="${esc(bgName(src))}" aria-label="${esc(bgName(src))}"><img src="${esc(src)}" alt="" loading="lazy"></button>`).join("")}<button type="button" class="thumb thumb--add" data-act="bgFile" aria-label="Выбрать файл фона" data-tooltip="Выбрать файл">${ic("i-plus")}</button></div></div>
    <div class="dk-row"><span class="dk-k">Диалог</span>
      <p class="dk-note">${vnOk ? `Диалог идёт в модуле Visual Novel Maker. Режим передаёт туда фон, название места и спрайты: ${esc(first(a))}${n ? ` и ${esc(last(n.name))}` : ""}. На локации стоят те же спрайты, что заданы актёрам в этом модуле.` : "Модуль Visual Novel Maker не включён в этом мире: диалог ведётся в чате, фон и спрайты показывает режим."}</p>
      <div class="dk-actions">${t.vn ? `<button type="button" class="btn btn--sm" data-act="vnEnd" data-fk="vn"><span>${ic("i-close")}Завершить диалог</span></button>` : `<button type="button" class="btn btn--sm btn--red" data-act="vnStart" data-fk="vn"${vnOk ? "" : " disabled"}><span>${ic("i-play")}Начать диалог</span></button>`}
        ${n ? `<button type="button" class="btn btn--sm" data-act="sprite" data-v="${n.id}"><span>${ic("i-image")}Спрайт НПС</span></button>` : ""}<button type="button" class="btn btn--sm" data-act="sprite" data-v="${a?.id}"><span>${ic("i-image")}Спрайт персонажа</span></button></div></div>
    ${n && !t.panel ? `<div class="dk-row"><span class="dk-k">Карта: ${esc(n.name)}</span>${npcTagFields(n)}${cardAgain(n)}</div>` : ""}
    ${t.panel === "train" && t.train?.key && !t.train.rolled ? trainConditions() : ""}
    ${t.train?.teacherRes?.related ? relatedBlock() : ""}
    ${t.train?.rolled ? `<div class="dk-row"><span class="dk-k">Тренировка: ${esc(t.train.rolled.name)}</span>
      <p class="dk-note">Итог <b>${sign(t.train.rolled.pts)} О.О.</b> записан в лист. Отмена вернёт прежние значения, и игрок сможет пройти тренировку заново.</p>
      <div class="dk-actions"><button type="button" class="btn btn--sm" data-act="trUndo" data-fk="trundo"><span>${ic("i-back")}Отменить результат</span></button></div></div>` : ""}
    <div class="dk-actions"><button type="button" class="btn btn--sm" data-act="endTurn"><span>${ic("i-check")}Закончить ход</span></button></div>`);
}

function renderDock() {
  const parts = [];
  const p = V.pin ? point(V.pin) : null;
  if (V.editing && isGM()) parts.push(p ? editor(p) : editorIntro());
  else {
    if (p && (!G.turn || G.turn.step === "map") && !V.select) parts.push(dossier(p));
    if (isGM()) parts.push(gmPanel());
  }
  $("#oso-dock").innerHTML = parts.join("");
}

/* ---------- полоса хода и подсказки ---------- */
function renderTurn() {
  const t = G.turn, a = turnActor();
  let say = "", small = "", acts = "", hint = [];
  if (V.editing) {
    say = "Расстановка точек"; small = "Щёлкни по сцене, чтобы поставить точку.";
    hint = [["ЛКМ", "поставить или выбрать"], ["Тянуть", "передвинуть точку"], ["Esc", "закончить"]];
  } else if (!t) {
    say = G.sleep ? "Ночь. Бросок сна." : "Слово никому не передано.";
    small = G.sleep ? "Кубик сна бросают в выборе персонажа: кнопка над портретами слева." : isGM() ? "Открой выбор персонажа и дай слово игроку." : "Слово даёт мастер. Отметь, что готов.";
    hint = [["ЛКМ", "досье места"]];
  } else if (t.step === "map") {
    say = canAct() ? "Выбери место на сцене." : `Место выбирает ${SYS.ownerName(a)}.`;
    small = canAct() ? "Щёлкни по точке, затем «Пойти сюда»." : "";
    hint = [["ЛКМ", "досье места"], ["Esc", "закрыть досье"]];
  } else if (t.step === "enc") {
    const e = t.enc;
    say = { roll: canAct() ? "Брось кубик на случайную встречу." : `Кубик бросает ${SYS.ownerName(a)}.`, shuffle: "Мастер тасует колоду.", peek: isGM() ? "Ты видишь карту первым." : "Мастер смотрит карту.", choice: canAct() ? "Подойти или пройти мимо?" : `Решает ${SYS.ownerName(a)}.` }[e.stage] ?? "";
  } else {
    const u = used(a?.id), p = turnPoint();
    say = t.vn ? "Идёт диалог." : `${first(a)} на месте: ${p?.name ?? ""}.`;
    small = t.vn ? "" : { meet: u.train ? "Тренировка на этом этапе уже была." : "Можно потренироваться или закончить ход.", recovery: u.alt ? "Сеанс восстановления проведён." : "Сеанс восстановления.", event: u.alt ? "Событие записано." : "Особое событие ведёт мастер." }[t.track] ?? "";
    if (!t.vn) {
      if (t.track === "meet") acts += `<button type="button" class="btn btn--turn" data-act="panel" data-v="train" data-fk="p:train"${canAct() && !u.train ? "" : " disabled"}><span>${ic("i-train")}Тренировка</span></button>`;
      if (t.track === "recovery") acts += `<button type="button" class="btn btn--turn" data-act="panel" data-v="recovery" data-fk="p:rec"${canAct() && !u.alt ? "" : " disabled"}><span>${ic("i-leaf")}Восстановление</span></button>`;
      if (t.track === "event") acts += `<button type="button" class="btn btn--turn" data-act="panel" data-v="event" data-fk="p:event"${canAct() ? "" : " disabled"}><span>${ic("i-spark")}Событие</span></button>`;
      if (canAct()) acts += `<button type="button" class="btn" data-act="endTurn" data-fk="end"><span>${ic("i-check")}Закончить ход</span></button>`;
    }
    hint = t.panel ? [["Esc", "закрыть панель"]] : [];
  }
  $("#oso-turn").innerHTML = `
    <div class="turn-bar">
      ${a ? `<div class="turn-who" style="${figStyle(a)}"><span class="turn-pic">${fig(a)}</span><div><b>${esc(a.name)}</b><small>игрок ${esc(SYS.ownerName(a))}</small></div></div>` : ""}
      <div class="turn-say"><p>${esc(say)}${small ? `<small>${esc(small)}</small>` : ""}</p></div>
      ${acts ? `<div class="turn-acts">${acts}</div>` : ""}
    </div>
    ${hint.length ? `<div class="hint">${hint.map(([k, v]) => `<span><kbd>${k}</kbd>${v}</span>`).join("")}</div>` : ""}`;
}

/* ---------- выбор персонажа и сон ---------- */
function cropInfo() {
  const a = SYS.actor(V.crop.id), p = SYS.portraitOf(a);
  return `<h2 class="sel-title">Кадр: ${esc(first(a))}</h2>
    <p class="sel-sub">Тяни фото мышью, колесо меняет масштаб, двойной щелчок сбрасывает кадр. С клавиатуры: стрелки двигают, плюс и минус меняют масштаб.</p>
    <div class="sel-acts">
      <button type="button" class="btn btn--red" data-act="picDone" data-fk="pic:ok"><span>${ic("i-check")}Готово</span></button>
      <button type="button" class="btn" data-act="picFile" data-id="${a.id}" data-fk="pic:file"><span>${ic("i-image")}Другое фото</span></button>
      <button type="button" class="btn btn--ghost" data-act="picCancel" data-fk="pic:no"><span>Отмена</span></button>
      ${p.custom ? `<button type="button" class="btn btn--ghost" data-act="picReset" data-fk="pic:reset"><span>${ic("i-back")}Как в Token HUD</span></button>` : ""}
    </div>`;
}
function selInfo(id) {
  if (V.crop && !G.sleep) return cropInfo();
  const list = party(), done = list.filter((x) => used(x.id).done).length;
  const toScene = `<button type="button" class="btn btn--ghost" data-act="closeSelect" data-fk="tomap"><span>${ic("i-pin")}К сцене</span></button>`;
  if (G.sleep) {
    const n = Object.keys(G.sleep.res).length;
    return `<h2 class="sel-title">Сон</h2><p class="sel-sub">Ночь, ${esc(ST.dayText(G))}. Кубик и половина Стойкости духа: 1–8 кошмар, 9–16 обычный сон, 17–20 хороший. Бросили ${n} из ${list.length}.</p>
      ${isGM() ? `<div class="sel-acts"><button type="button" class="btn btn--sm" data-act="sleepAll"><span>${ic("i-d20")}Бросить за всех</span></button><button type="button" class="btn btn--red" data-act="newDay" data-fk="newday2"><span>${ic("p-morning")}Новый день</span></button>${toScene}</div>` : `<p class="sel-sub">Нажми на своего персонажа, чтобы бросить кубик.</p><div class="sel-acts">${toScene}</div>`}`;
  }
  if (!id) {
    if (!list.length) return `<h2 class="sel-title">Отряд пуст</h2><p class="sel-sub">${isGM() ? "Назначь игрокам персонажей или собери отряд вручную." : "Мастер ещё не собрал отряд."}</p>
      <div class="sel-acts">${isGM() ? `<button type="button" class="btn btn--red" data-act="partyEdit"><span>${ic("i-user")}Состав отряда</span></button>` : ""}${toScene}</div>`;
    return `<h2 class="sel-title">${allDone() ? "Все сходили" : "Чей ход?"}</h2>
      <p class="sel-sub">${phase().name}, ${esc(ST.dayText(G))}. Сходили ${done} из ${list.length}. ${isGM() ? (allDone() ? "Можно менять фазу." : "Нажми на портрет, чтобы дать слово. Фото и кадр меняются кнопками под портретом.") : "Слово даёт мастер. Отметь, что готов, под своим персонажем."}</p>
      <div class="sel-acts">${isGM() && allDone() ? `<button type="button" class="btn btn--red" data-act="nextPhase" data-fk="next2"><span>${ic("i-next")}${G.phase === "night" ? "Сон" : "Следующая фаза"}</span></button>` : ""}${toScene}</div>`;
  }
  const a = SYS.actor(id), u = used(id), stress = SYS.stressOf(a), max = R.num(a?.system?.Stress?.max, 100) || 100, over = stress >= 100;
  const was = u.loc ? ST.findPoint(u.scene ?? scene()?.id, u.loc)?.name : null;
  return `<h2 class="sel-title">${esc(a.name)}</h2>
    <p class="sel-sub">Игрок ${esc(SYS.ownerName(a))}.</p>
    <div class="stress${over ? " is-over" : ""}"><span>Стресс</span><span class="stress-bar"><i style="--v:${clamp(stress / max, 0, 1)}"></i></span><b>${stress}</b></div>
    <div class="sel-stats">
      ${u.done ? `<span class="chip">${ic("i-check")}Сходил${was ? `: ${esc(was)}` : ""}</span>` : G.ready.includes(id) ? `<span class="chip chip--good">${ic("i-hand")}Готов</span>` : `<span class="chip">Ещё не ходил</span>`}
      ${u.enc ? `<span class="chip">${ic("i-cards")}Встреча${u.npc && SYS.actor(u.npc) ? `: ${esc(last(SYS.actor(u.npc).name))}` : ""}</span>` : ""}
      ${u.train ? `<span class="chip">${ic("i-train")}Тренировка</span>` : ""}${u.alt ? `<span class="chip">${trackName(u.track)}</span>` : ""}
      ${over ? `<span class="chip chip--bad">${ic("i-warn")}Стресс 100+</span>` : ""}
    </div>`;
}
function renderSelect() {
  const el = $("#oso-select"), open = V.select;
  el.hidden = !open;
  if (!open) { el.innerHTML = ""; V.crop = null; return; }
  const sleeping = !!G.sleep;
  if (V.crop && (sleeping || !isGM() || !party().some((a) => a.id === V.crop.id))) V.crop = null;
  const cropId = V.crop?.id ?? null;
  el.innerHTML = `<div class="sel-scrim"></div>
    <div class="sel-band" role="group" aria-label="${sleeping ? "Бросок сна" : "Выбор персонажа"}">
      <div class="sel-sweep"></div>
      <ol class="sel-list${cropId ? " has-focus" : ""}" id="oso-sel-list"${cropId ? ` data-focus="${cropId}"` : ""}>${party().map((a) => {
        const u = used(a.id), done = !sleeping && u.done, ready = !sleeping && G.ready.includes(a.id), res = sleeping ? G.sleep.res[a.id] : null;
        const own = a.isOwner;
        const can = sleeping ? !res && own : isGM() && !done;
        const label = sleeping ? `${a.name}: ${res ? res.label : "бросить кубик сна"}` : `${a.name}: ${statusOf(a)}${isGM() && !done ? ". Дать слово" : ""}`;
        const crop = cropId === a.id;
        const tools = !sleeping && isGM() ? `<div class="sel-tools">
            <button type="button" class="sel-tool" data-act="picFile" data-id="${a.id}" data-fk="pic:f:${a.id}" aria-label="Сменить фото: ${esc(a.name)}" data-tooltip="Сменить фото">${ic("i-image")}</button>
            <button type="button" class="sel-tool" data-act="picCrop" data-id="${a.id}" data-fk="pic:c:${a.id}" aria-pressed="${crop}" aria-label="Кадр портрета: ${esc(a.name)}" data-tooltip="Кадр: положение и масштаб">${ic("i-crop")}</button></div>` : "";
        return `<li class="sel-item${crop ? " is-crop" : ""}"><button type="button" class="sel-card${done ? " is-done" : ""}${crop ? " is-crop is-focus" : ""}" data-act="${sleeping ? "sleepRoll" : "pick"}" data-id="${a.id}" data-fk="sel:${a.id}" style="${pc(a)};${figStyle(a)}" aria-label="${esc(crop ? `Кадр портрета ${a.name}: тяни мышью или двигай стрелками` : label)}" aria-disabled="${!can}">
          <span class="sel-bg"></span><span class="sel-clip">${fig(a)}</span>
          ${ready ? `<span class="sel-tag"><span>${ic("i-hand")}Готов</span></span>` : ""}${done ? `<span class="sel-stamp"><span>Сходил</span></span>` : ""}
          ${res ? `<span class="sel-sleep ${res.kind}"><span class="dx ${res.kind === "nightmare" ? "fumble" : res.kind === "good" ? "ok" : "miss"}"><b>${res.d}</b></span><b>${res.label}</b><small>${res.d} + ${res.bonus} = ${res.total} · стресс ${sign(res.delta)}</small></span>` : ""}
          <span class="sel-foot"><span><b>${esc(a.name)}</b><small>${esc(SYS.ownerName(a))}</small></span></span></button>
          ${tools}${!sleeping && !isGM() && own && !u.done ? `<button type="button" class="btn btn--sm ${ready ? "" : "btn--turn"} sel-ready" data-act="ready" data-id="${a.id}" data-fk="ready"><span>${ic("i-hand")}${ready ? "Не готов" : "Готов"}</span></button>` : ""}</li>`;
      }).join("")}</ol>
      <div class="sel-info" id="oso-sel-info">${selInfo(cropId)}</div>
      <div class="sel-cut"><span>Ход</span><b></b></div>
    </div>`;
}
function selFocus(id) {
  const list = $("#oso-sel-list");
  if (!list || V.busy) return;
  if (V.crop) id = V.crop.id; /* пока мастер двигает кадр, полоса держит этот портрет */
  $$(".sel-card").forEach((c) => c.classList.toggle("is-focus", c.dataset.id === id));
  list.classList.toggle("has-focus", !!id);
  if (list.dataset.focus === (id ?? "")) return;
  list.dataset.focus = id ?? "";
  $("#oso-sel-info").innerHTML = selInfo(id);
  if (id) sfx.play("focus");
}

/* ---------- встреча ---------- */
/* Карточка НПС для показа на весь экран (окно «Карточки»). Без явного выбора берётся карточка с тем же именем. */
function cardField(n) {
  const a = SYS.actor(n.id), own = a?.getFlag?.(NS, "card") ?? a?.flags?.[NS]?.card ?? "", linked = CARDS.cardOfActor(a);
  const auto = !own && linked ? `По имени: ${linked.title}` : "Нет карточки";
  return `<label class="fld"><span>Карточка: её увидят игроки, когда карта откроется</span><select class="inp" data-f="npcCard" data-id="${n.id}" data-fk="f:npcCard">
      <option value="">${esc(auto)}</option>${CARDS.cardList().map((c) => `<option value="${esc(c.id)}"${own === c.id ? " selected" : ""}>${esc(c.title)}</option>`).join("")}
      <option value="none"${own === "none" ? " selected" : ""}>Не показывать карточку</option></select></label>
    <div class="dk-actions">${linked ? `<button type="button" class="btn btn--sm" data-act="cardPeek" data-v="${n.id}"><span>${ic("i-eye")}Посмотреть карточку</span></button>` : ""}
      <button type="button" class="btn btn--sm" data-act="cardsOpen"${linked ? ` data-v="${esc(linked.id)}"` : ""}><span>${ic("i-cards")}Карточки и сведения</span></button></div>`;
}
const cardAgain = (n) => (CARDS.cardOfActor(SYS.actor(n?.id)) ? `<div class="dk-actions"><button type="button" class="btn btn--sm" data-act="cardShow" data-v="${n.id}"><span>${ic("i-eye")}Показать карточку всем</span></button></div>` : "");

function srcName(s, p) {
  if (s.type === "pool") return `папка «${SYS.pools().find((f) => f.id === s.id)?.name ?? ""}»`;
  if (s.type === "any") return "все НПС";
  if (s.type === "npc") return SYS.actor(s.id)?.name ?? "";
  return p?.name ?? "";
}
const cardBack = `<span class="cardback"><svg viewBox="0 0 100 150"><use href="#oso-sigil"/></svg></span>`;
function cardHtml(n, face, peek) {
  const big = face && CARDS.cardOfActor(SYS.actor(n.id));
  return `<div class="card${face ? " is-face" : ""}${big ? " has-big" : ""}" id="oso-card" style="--nc:${n.tint}"${big ? ` data-act="cardView" data-v="${n.id}" role="button" tabindex="0" data-tooltip="Рассмотреть карточку" aria-label="Рассмотреть карточку: ${esc(n.name)}"` : ""}>${peek ? `<span class="card-peek">Видит только мастер</span>` : ""}
    <div class="card-in"><div class="card-b">${cardBack}</div>
    <div class="card-f"><img class="card-fig" src="${esc(n.img)}" alt="" draggable="false">${n.race ? `<span class="card-race">${esc(n.race)}</span>` : ""}<div class="card-name"><b>${esc(n.name)}</b>${n.role ? `<small>${esc(n.role)}</small>` : ""}</div></div></div></div>`;
}
function renderEnc() {
  const el = $("#oso-enc"), t = G.turn;
  const open = t?.step === "enc" && !t.vn;
  el.hidden = !open;
  if (!open) { el.innerHTML = ""; return; }
  const e = t.enc, a = turnActor(), p = turnPoint(), deck = ST.deckIds(G), n = e.npcId ? npc(e.npcId) : null;
  let right = "";
  if (e.stage === "roll") {
    right = deck.length ? `<h2 class="enc-title">Случайная встреча</h2>
      <p class="enc-text">Кубик любой. Сколько выпадет, столько раз мастер перетасует колоду и вытянет карту.</p>
      <div class="enc-roll"><span class="dx is-idle" id="oso-enc-die"><b>d${e.faces}</b></span>
        <div class="enc-faces" role="radiogroup" aria-label="Какой кубик бросить">${[4, 6, 8, 10, 12, 20].map((f) => `<button type="button" class="chip" role="radio" aria-pressed="${e.faces === f}" data-act="faces" data-v="${f}" data-fk="faces:${f}"${canAct() ? "" : " disabled"}>d${f}</button>`).join("")}</div></div>
      <div class="enc-acts">${canAct() ? `<button type="button" class="btn btn--turn btn--big" data-act="encRoll" data-fk="encroll"><span>${ic("i-d20")}Бросить кубик</span></button>` : `<p class="enc-text">Кубик бросает ${esc(SYS.ownerName(a))}.</p>`}</div>`
      : `<h2 class="enc-title">Колода пуста</h2><p class="enc-text">В этом месте пока некого встретить. Мастер может взять папку с НПС, любого НПС или пропустить встречу.</p>`;
  } else if (e.stage === "shuffle") {
    right = `<h2 class="enc-title">Тасуем</h2><p class="enc-count" id="oso-enc-count">Выпало ${e.roll}. Тасовка 0 из ${e.roll}</p><div class="enc-roll"><span class="dx" id="oso-enc-die"><b>${e.roll}</b></span></div>`;
  } else if (e.stage === "peek") {
    right = `<h2 class="enc-title">Карта на столе</h2><p class="enc-text">${isGM() ? "Ты видишь карту первым. Открой её всем, перетасуй или замени." : "Мастер смотрит карту первым. Он может перетасовать колоду, если встреча не к месту."}</p>
      ${isGM() ? `<div class="enc-acts"><button type="button" class="btn btn--red btn--big" data-act="encReveal" data-fk="reveal2"><span>${ic("i-eye")}Открыть всем</span></button><button type="button" class="btn" data-act="encReshuffle"><span>${ic("i-shuffle")}Перетасовать</span></button></div>` : ""}`;
  } else if (n) {
    right = `<h2 class="enc-title">${esc(n.name)}</h2>${n.role || n.race ? `<div class="chips">${n.role ? `<span class="chip">${esc(n.role)}</span>` : ""}${n.race ? `<span class="chip">${esc(n.race)}</span>` : ""}</div>` : ""}
      ${e.doing ? `<p class="enc-doing">${esc(e.doing)}</p>` : ""}
      <div class="enc-acts">${canAct() ? `<button type="button" class="btn btn--turn btn--big" data-act="encChoice" data-v="yes" data-fk="approach"><span>${ic("i-chat")}Подойти</span></button><button type="button" class="btn btn--big" data-act="encChoice" data-v="no"><span>Пройти мимо</span></button>` : `<p class="enc-text">Решает ${esc(SYS.ownerName(a))}.</p>`}</div>`;
  }
  const showCard = n && (e.stage === "peek" || e.stage === "choice");
  el.innerHTML = `<div class="enc-table" style="--nc:${n?.tint ?? "var(--red)"}">
    <div class="enc-plate"></div>
    <div class="enc-left"><div class="deck" id="oso-deck"${showCard ? ' style="opacity:0"' : ""}>${cardBack.repeat(5)}<span class="deck-count">${deck.length ? `Колода: ${esc(srcName(e.source, p))}` : "Колода пуста"}</span></div>
      ${showCard ? cardHtml(n, e.stage === "choice" || isGM(), e.stage === "peek" && isGM()) : ""}</div>
    <div class="enc-right" id="oso-enc-right">${right}</div></div>`;
}

/* ---------- локация ---------- */
/* Спрайт на локации. Берётся из Visual Novel Maker (стоячий портрет актёра) или из своего флага режима.
   Если вырезанного спрайта нет, обычный портрет ставится в скошенную рамку, а не растягивается в рост. */
/* Картинка актёра бывает и вырезанным спрайтом, и портретом с фоном. Отличаем по углам: у вырезки они прозрачные.
   Ответ приходит после загрузки картинки, поэтому спрайты отряда и встреченного НПС проверяются заранее. */
const flatCache = new Map(); /* src → true (с фоном) | false (вырезка) | null (ещё грузится) */
function isFlat(src) {
  if (!src) return false;
  if (flatCache.has(src)) return flatCache.get(src) === true;
  flatCache.set(src, null);
  const img = new Image();
  img.onload = () => {
    let flat = true;
    try {
      const c = document.createElement("canvas"), n = 24;
      c.width = c.height = n;
      const g = c.getContext("2d", { willReadFrequently: true });
      g.drawImage(img, 0, 0, n, n);
      const px = g.getImageData(0, 0, n, n).data, alpha = (x, y) => px[(y * n + x) * 4 + 3];
      flat = [alpha(0, 0), alpha(n - 1, 0), alpha(0, n >> 1), alpha(n - 1, n >> 1)].filter((v) => v < 24).length < 3;
    } catch { flat = true; /* чужой домен: считаем портретом */ }
    flatCache.set(src, flat);
    if (flat && G?.turn?.step === "loc") refreshSoon();
  };
  img.onerror = () => flatCache.set(src, false);
  img.src = src;
  return false;
}
function probeSprites() {
  for (const a of party()) if (SYS.spriteSource(a) === "img") isFlat(SYS.spriteOf(a));
  const n = SYS.actor(G.turn?.npcId ?? G.turn?.enc?.npcId);
  if (n && SYS.spriteSource(n) === "img") isFlat(SYS.spriteOf(n));
}
function sprHtml(a, side, color) {
  if (!a) return "";
  const src = esc(SYS.spriteOf(a)), id = `oso-spr-${side}`;
  if (SYS.spriteSource(a) === "img" && isFlat(SYS.spriteOf(a))) return `<span class="spr spr--${side} spr--frame" id="${id}" style="--pc:${color}"><img src="${src}" alt="${esc(a.name)}" draggable="false"></span>`;
  return `<img class="spr spr--${side}" id="${id}" src="${src}" alt="${esc(a.name)}" draggable="false" style="--vs:${SYS.vnScale(a)}">`;
}
function renderLoc() {
  const el = $("#oso-loc"), t = G.turn;
  const open = t?.step === "loc" && !t.vn;
  el.hidden = !open;
  /* слой живёт между ходами: снимаем застывшую анимацию ухода, иначе следующая локация останется обрезанной */
  if (!open) { el.innerHTML = ""; el.getAnimations().forEach((a) => a.cancel()); return; }
  const a = turnActor(), p = turnPoint(), d = ST.districtOf(p), n = t.npcId ? npc(t.npcId) : null;
  el.innerHTML = `<img class="loc-bg" id="oso-loc-bg" src="${esc(t.bg)}" alt="" draggable="false">
    <div class="loc-phase"></div><div class="loc-shade"></div>
    <div class="loc-cast">${sprHtml(a, "pc", SYS.colorOf(a))}${n ? sprHtml(SYS.actor(n.id), "npc", n.tint) : ""}</div>
    <div class="loc-title" id="oso-loc-title"><h2>${esc(p?.name ?? "")}</h2><div class="chips"><span class="chip chip--dc" style="--dc:${d.color}">${esc(d.name)}</span><span class="chip chip--on">${ic(`p-${G.phase}`)}${phase().name}</span><span class="chip">${trackName(t.track)}</span></div></div>`;
}

/* ---------- тренировка, восстановление, событие ---------- */
function teachersFor() {
  const t = G.turn, p = turnPoint();
  return [...new Set([t.npcId, ...(p?.deck ?? [])].filter((id) => id && SYS.actor(id)))].map(npc);
}
function trainConditions() {
  const tr = G.turn.train, a = turnActor(), T = ST.targetOf(a, tr), teachers = teachersFor(), tn = tr.teacher ? npc(tr.teacher) : null, res = tr.teacherRes;
  if (!T) return "";
  return `<div class="dk-row"><span class="dk-k">Условия тренировки</span><div class="chips">${MODS.map((m) => `<button type="button" class="chip" aria-pressed="${!!tr.mods[m.id]}" data-act="mod" data-v="${m.id}" data-fk="mod:${m.id}">${m.label} ${sign(m.v)}</button>`).join("")}</div>
      <div class="sit"><label class="fld"><span>Ситуативный +</span><input class="inp num" type="number" inputmode="numeric" data-f="sitPlus" data-fk="f:sitPlus" value="${tr.plus || 0}" min="0" max="30" step="1"></label>
        <label class="fld"><span>Ситуативный −</span><input class="inp num" type="number" inputmode="numeric" data-f="sitMinus" data-fk="f:sitMinus" value="${tr.minus || 0}" min="0" max="30" step="1"></label></div>
      <p class="dk-note">Итог к каждому кубику сверх бонуса обучения: <b>${sign(ST.extraOf(tr))}</b>.</p></div>
    <div class="dk-row"><span class="dk-k">Учитель</span>
      ${teachers.length ? `<div class="minis">${teachers.map((n) => mini(n, `data-act="teacher" data-v="${n.id}" data-fk="teach:${n.id}" aria-pressed="${tr.teacher === n.id}"`)).join("")}</div>` : `<p class="dk-note">Рядом нет НПС, который мог бы учить. Добавь карту в колоду места.</p>`}
      ${tn ? `<p class="dk-note"><b>${esc(tn.name)}</b>, Знания ${sign(tn.knowledge)}. Бросает 3 кубика против сложности ${T.dc}.</p>
        ${res ? `<div class="osc-dice">${res.res.map((r) => `<span class="osc-die ${r.crit ? "crit" : r.ok ? "ok" : ""}">${r.d}${sign(res.knowledge ?? tn.knowledge)} = ${r.total}</span>`).join("")}</div>
          <p class="dk-note"><b>Успехов: ${res.wins}.</b> К кубикам ${sign(res.diceBonus)}${res.extraPoints ? `, ещё ${res.extraPoints} О.О.` : ""}${res.related ? ", и 1 О.О. в смежное: выбери ниже, куда" : ""}.</p>`
          : `<div class="dk-actions"><button type="button" class="btn btn--sm" data-act="teacherRoll" data-fk="troll"><span>${ic("i-d20")}Бросок учителя</span></button></div>`}` : ""}</div>`;
}
/* Подписи карты НПС: роль и раса. Хранятся у актёра (флаги order-social.role и order-social.race)
   и показываются на карте встречи и в пульте. Пустая раса берётся из предмета «Раса» актёра. */
function npcTagFields(n) {
  const raw = SYS.npcTags(SYS.actor(n.id));
  return `<div class="duo"><label class="fld"><span>Подпись: роль</span><input class="inp" data-f="npcRole" data-id="${n.id}" data-fk="f:npcRole" value="${esc(raw.role)}" maxlength="40" autocomplete="off" placeholder="Например: кузнец"></label>
      <label class="fld"><span>Подпись: раса</span><input class="inp" data-f="npcRace" data-id="${n.id}" data-fk="f:npcRace" value="${esc(raw.race)}" maxlength="40" autocomplete="off" placeholder="${esc(raw.raceItem || "Например: человек")}"></label></div>`;
}
/* три успеха учителя: мастер выбирает, куда уходит ещё одно очко */
function relatedBlock() {
  const tr = G.turn.train, a = turnActor(), rd = tr.relatedDone;
  if (rd) {
    return `<div class="dk-row"><span class="dk-k">Смежное: 1 О.О. от учителя</span>
      <p class="dk-note">Начислено в <b>«${esc(rd.name)}»</b>.</p>
      <div class="dk-actions"><button type="button" class="btn btn--sm" data-act="relUndo" data-fk="relundo"><span>${ic("i-back")}Вернуть очко</span></button></div></div>`;
  }
  const opts = (tab, label) => {
    const list = R.trainKeys(a, tab).filter((k) => k !== tr.key).map((k) => R.target(a, k)).filter((T) => T && !T.max);
    return list.length ? `<optgroup label="${label}">${list.map((T) => `<option value="${esc(T.key)}">${esc(T.name)} · ${T.kind === "char" ? sign(T.value) : `${T.value} ур.`} · ${T.filled}/${T.need}</option>`).join("")}</optgroup>` : "";
  };
  return `<div class="dk-row"><span class="dk-k">Смежное: 1 О.О. от учителя</span>
    <select class="inp" data-f="relKey" data-fk="f:relKey"><option value="">Куда начислить…</option>${opts("char", "Характеристики")}${opts("skill", "Навыки")}${opts("spell", "Заклинания")}</select>
    <p class="dk-note">Три успеха учителя: ещё одно очко уходит в другую характеристику, навык или заклинание. Начисляется сразу, как выберешь.</p></div>`;
}
function scaleHtml(filled, need, fresh = 0) {
  if (!need) return "";
  const body = need <= 40
    ? `<div class="scale-row" id="oso-scale-row">${Array.from({ length: need }, (_, i) => `<i class="sg${i < filled ? (i >= filled - fresh ? " is-new" : " is-on") : ""}"></i>`).join("")}</div>`
    : `<div class="scale-bar"><i style="--v:${clamp(filled / need, 0, 1)}"${fresh ? ' class="is-new"' : ""}></i></div>`;
  return `<div class="scale"><div class="scale-top"><span>Процесс обучения</span><b id="oso-scale-num">${filled} / ${need}</b></div>${body}</div>`;
}
const DIE_LABEL = { ok: "Успех +1", miss: "Провал", crit: "Чистая 20 +2", fumble: "Чистая 1 −1" };
function renderPanel() {
  const el = $("#oso-train"), t = G.turn;
  const open = t?.step === "loc" && !!t.panel && !t.vn;
  el.hidden = !open;
  if (!open) { el.innerHTML = ""; return; }
  const a = turnActor(), p = turnPoint(), u = used(a.id);
  const close = canAct() ? `<button type="button" class="tr-x" data-act="panel" data-v="" aria-label="Закрыть">${ic("i-close")}</button>` : "";
  if (t.panel === "recovery") {
    const rc = t.recovery, stress = SYS.stressOf(a);
    el.innerHTML = `<section class="tr tr--solo" aria-label="Сеанс восстановления"><div class="tr-main">
      <div class="tr-head"><h2>Сеанс восстановления</h2>${close}</div>
      <p class="dk-text">Кубик с бонусом против сложности ${R.RECOVERY_DC}. При успехе стресс снижается на ${rc.amount}. Сейчас стресс ${stress}.</p>
      <div class="dk-row"><span class="dk-k">Чем берёт</span><div class="chips">${["Stamina", "Will"].map((k) => `<button type="button" class="chip" aria-pressed="${rc.stat === k}" data-act="recStat" data-v="${k}" data-fk="rs:${k}"${rc.res || !canAct() ? " disabled" : ""}>${R.CHAR[k]} ${sign(R.charValue(a, k))}</button>`).join("")}</div></div>
      ${isGM() ? `<div class="dk-row"><span class="dk-k">Сколько стресса снимает</span><div class="chips">${[10, 20, 30].map((v) => `<button type="button" class="chip" aria-pressed="${rc.amount === v}" data-act="recAmount" data-v="${v}" data-fk="ra:${v}"${rc.res ? " disabled" : ""}>${v}</button>`).join("")}</div></div>` : ""}
      <div class="dice" id="oso-tr-dice"><div class="die ${rc.res ? (rc.res.ok ? "ok" : "miss") : ""}"><span class="dx ${rc.res ? (rc.res.ok ? "ok" : "miss") : "is-idle"}"><b>${rc.res ? rc.res.d : "d20"}</b></span><small>${rc.res ? `${rc.res.d} ${sign(rc.res.bonus)} = ${rc.res.total}` : ""}</small><em>${rc.res ? (rc.res.ok ? "Успех" : "Провал") : ""}</em></div></div>
      <p class="tr-result ${rc.res ? (rc.res.ok ? "good" : "bad") : ""}">${rc.res ? (rc.res.ok ? `Стресс −${rc.res.delta}` : "Не отпустило. Стресс без изменений.") : ""}</p>
      <div class="tr-acts">${rc.res ? (canAct() ? `<button type="button" class="btn btn--red" data-act="panel" data-v="" data-fk="tr-done"><span>${ic("i-check")}Готово</span></button>` : "") : `<button type="button" class="btn btn--turn btn--big" data-act="recRoll" data-fk="recroll"${canAct() ? "" : " disabled"}><span>${ic("i-d20")}Бросить кубик</span></button>`}</div>
    </div></section>`;
    return;
  }
  if (t.panel === "event") {
    const ev = t.event;
    el.innerHTML = `<section class="tr tr--solo" aria-label="Особое событие"><div class="tr-main">
      <div class="tr-head"><h2>Особое событие</h2>${close}</div>
      ${ev.saved ? `<p class="dk-text">${esc(ev.text || "Событие записано.")}</p><p class="tr-result ${ev.delta < 0 ? "good" : ev.delta > 0 ? "bad" : ""}">Стресс ${sign(ev.delta)}</p>
        <div class="tr-acts">${canAct() ? `<button type="button" class="btn btn--red" data-act="panel" data-v="" data-fk="tr-done"><span>${ic("i-check")}Готово</span></button>` : ""}</div>`
        : isGM() ? `<label class="fld"><span>Что произошло</span><textarea class="inp" data-f="event" data-fk="f:event" rows="3" placeholder="Например: помог библиотекарю переставить книги и нашёл редкий том">${esc(ev.text)}</textarea></label>
        <div class="dk-row"><span class="dk-k">Стресс</span><div class="chips">${[-20, -10, 0, 10, 20].map((v) => `<button type="button" class="chip" aria-pressed="${ev.delta === v}" data-act="evDelta" data-v="${v}" data-fk="ev:${v}">${v === 0 ? "без изменений" : sign(v)}</button>`).join("")}</div></div>
        <p class="dk-note">Хорошее событие может увести стресс ниже нуля. Событие занимает весь этап.</p>
        <div class="tr-acts"><button type="button" class="btn btn--red btn--big" data-act="evSave" data-fk="evsave"><span>${ic("i-check")}Записать событие</span></button></div>`
        : `<p class="dk-text">Событие ведёт мастер. Когда он закончит, итог появится здесь и в чате.</p>`}
    </div></section>`;
    return;
  }
  /* тренировка: раскладка окна «Прокачка» системы — вкладки, список по кругам, шапка, лестница, шкала О.О., блок броска */
  const keep = { rail: el.querySelector(".lvx-rail")?.scrollTop ?? 0, focus: el.querySelector(".lvx-focus")?.scrollTop ?? 0, key: el.querySelector(".lvx")?.dataset.key, tab: el.querySelector(".lvx")?.dataset.tab };
  el.innerHTML = lvxPanel(a, p, t.train, close);
  const now = el.querySelector(".lvx");
  if (keep.tab === now.dataset.tab) el.querySelector(".lvx-rail").scrollTop = keep.rail;
  if (keep.key === now.dataset.key) el.querySelector(".lvx-focus").scrollTop = keep.focus;
  /* итог броска должен быть виден без прокрутки */
  if (t.train?.rolled) el.querySelector("#oso-tr-result")?.scrollIntoView({ block: "nearest" });
}

/* ---------- панель тренировки в стиле окна «Прокачка» ---------- */
const LVX_TYPE = { char: "Характеристика", skill: "Навык", spell: "Заклинание" };
const charTag = (key) => String(R.CHAR[key] ?? key).slice(0, 3).toUpperCase();
function lvxRow(T, p, tr) {
  const on = tr.key === T.key, here = ST.fitsPlace(p, T);
  const prog = T.max ? 1 : T.need ? clamp(T.filled / T.need, 0, 1) : 0;
  const lock = !!tr.rolled || T.max || !canAct();
  const pic = T.kind === "char" ? `<span class="lvx-row-tile">${charTag(T.id)}</span>` : `<img src="${esc(T.img)}" alt="" loading="lazy">`;
  const lvl = T.kind === "char" ? `<b>${sign(T.value)}</b>` : `<b>${T.value}</b>/${T.maxLevel}`;
  return `<li><button type="button" class="lvx-row${T.max ? " is-max" : ""}" data-act="trKey" data-v="${esc(T.key)}" data-fk="tk:${esc(T.key)}" aria-current="${on}" aria-disabled="${lock}">
    ${pic}
    <span class="lvx-row-name">${esc(T.name)}${here && T.kind !== "char" ? `<span class="lvx-row-flags"><span class="lvx-flag-here">здесь удобно</span></span>` : ""}</span>
    <span class="lvx-row-lvl">${lvl}</span>
    <span class="lvx-row-bar" aria-hidden="true"><i style="--p:${prog.toFixed(3)}"></i></span>
    <span class="sr-only">${T.max ? "максимальный уровень" : `прогресс ${T.filled} из ${T.need} О.О.`}</span></button></li>`;
}
function lvxRail(a, p, tr) {
  const list = R.trainKeys(a, V.tab).map((k) => R.target(a, k)).filter(Boolean);
  if (!list.length) return `<div class="lvx-empty"><strong>${V.tab === "spell" ? "Заклинаний нет" : "Навыков нет"}</strong>У персонажа пока нет таких способностей. Характеристики тренируются всегда.</div>`;
  const group = (tile, name, note, rows) => (rows.length ? `<section class="lvx-circle" aria-label="${esc(name)}">
      <div class="lvx-circle-head"><span class="lvx-circle-num"><span>${tile}</span></span><span class="lvx-circle-name">${esc(name)}</span><span class="lvx-circle-gate">${note}</span></div>
      <ul class="lvx-list">${rows.map((T) => lvxRow(T, p, tr)).join("")}</ul></section>` : "");
  if (V.tab === "char") {
    const here = list.filter((T) => ST.fitsPlace(p, T)), rest = list.filter((T) => !here.includes(T));
    return group(ic("i-pin"), "Удобно здесь", "Место подходит: без штрафа", here)
      + group(ic("i-train"), here.length ? "Остальные" : "Характеристики", "Здесь нет условий: −2 к кубикам", rest);
  }
  const circles = [...new Set(list.map((T) => T.circle))].sort((x, y) => x - y);
  return circles.map((c) => {
    const rows = list.filter((T) => T.circle === c).sort((x, y) => x.name.localeCompare(y.name, "ru"));
    const done = rows.filter((T) => T.max).length;
    return group(c, `Круг ${c}`, `Способностей: <b>${rows.length}</b>${done ? ` · на пределе <b>${done}</b>` : ""}`, rows);
  }).join("");
}
function lvxLadder(T, r) {
  const steps = [];
  const filled = r ? r.after.filled : T.filled, need = r ? r.after.need : T.need, value = r ? r.after.value : T.value;
  const range = T.kind === "char" ? [value - 1, value, value + 1, value + 2, value + 3] : Array.from({ length: T.maxLevel }, (_, i) => i + 1);
  for (const n of range) {
    const done = n <= value, current = n === value, target = n === value + 1;
    const evo = T.kind !== "char" && R.isEvolutionLevel(n);
    const tag = target && need ? `ещё ${Math.max(0, need - filled)} О.О.` : T.kind === "char" && n > value + 1 ? `${R.charSegments(n - 1)} О.О.` : current ? "сейчас" : "";
    const lineP = done ? 1 : target && need ? clamp(filled / need, 0, 1) : 0;
    steps.push(`<li class="lvx-step${done ? " is-done" : ""}${current ? " is-current" : ""}${target ? " is-target" : ""}">
      <span class="lvx-step-line"><i style="--p:${lineP.toFixed(3)}"></i></span>
      <span class="lvx-node">${evo ? `<span class="lvx-evo-mark" data-tooltip="Уровень Эволюции"></span>` : ""}${T.kind === "char" ? sign(n) : n}</span>
      <span class="lvx-step-tag">${tag}</span></li>`);
  }
  return `<div class="lvx-ladder-wrap"><ol class="lvx-ladder${T.kind === "char" ? " is-char" : ""}" aria-label="${T.kind === "char" ? "Значения характеристики" : "Уровни"}">${steps.join("")}</ol></div>`;
}
const dieClass = { ok: "is-ok", miss: "is-miss", crit: "is-crit", fumble: "is-fail" };
function lvxDie(d, bonus) {
  return `<div class="lvx-die ${dieClass[d.kind] ?? ""}" aria-label="${d.d}, итог ${d.total}: ${DIE_LABEL[d.kind]}"><span>${d.d}</span><small>${d.d} ${sign(bonus)} = ${d.total}</small>${d.pts ? `<span class="lvx-die-pts">${sign(d.pts)}</span>` : ""}</div>`;
}
function lvxResult(r) {
  const won = r.dice.reduce((s, d) => s + Math.max(0, d.pts), 0), lost = r.dice.reduce((s, d) => s + Math.max(0, -d.pts), 0), teach = r.pts - (won - lost);
  const scale = r.gained.length ? (r.kind === "char" ? ` ${esc(r.name)} теперь ${sign(r.gained.at(-1))}!` : ` Уровень ${r.gained.at(-1)}!`) : r.after.need ? ` Шкала: ${r.after.filled} из ${r.after.need}.` : "";
  const parts = [won ? `${won} за успехи` : "", lost ? `−${lost} за чистую 1` : "", teach > 0 ? `+${teach} от учителя` : ""].filter(Boolean);
  if (r.pts > 0) return `<b>+${r.pts} О.О.</b>${parts.length > 1 ? ` (${parts.join(", ")})` : ""}${scale}`;
  if (r.pts < 0) return `<b>−${-r.pts} О.О.</b> за чистую 1.${scale}`;
  return won ? `+${won} О.О. и −${lost} за чистую 1: шкала не изменилась.` : `Ни одного успеха.${scale}`;
}
function lvxFocus(a, p, tr) {
  const T = tr.key ? ST.targetOf(a, tr) : null;
  if (!T) {
    return `<div class="lvx-empty"><strong>Что тренируем?</strong>${canAct() ? "Выбери слева характеристику, навык или заклинание." : `${esc(SYS.ownerName(a))} выбирает, что тренировать.`}
      На этап одна тренировка: кубики против сложности, каждый успех даёт очко обучения, чистая 20 — два, чистая 1 отнимает одно.</div>`;
  }
  const r = tr.rolled, n = R.diceCount(a), extra = ST.extraOf(tr), bonus = r ? r.bonus : T.bonus + extra;
  const value = r ? r.after.value : T.value, filled = r ? r.after.filled : T.filled, need = r ? r.after.need : T.need;
  const prog = need ? clamp(filled / need, 0, 1) : 1;
  const here = ST.fitsPlace(p, T), can = canAct() && !r;
  const head = T.kind === "char"
    ? `<span class="lvx-head-tile">${charTag(T.id)}</span><h2 class="lvx-name">${esc(T.name)}</h2>
       <div class="lvx-lvl" aria-label="Значение ${sign(value)}"><span class="lvx-lvl-num">${sign(value)}</span><span class="lvx-lvl-cap">значение</span></div>`
    : `<img class="lvx-head-img" src="${esc(T.img)}" alt=""><h2 class="lvx-name">${esc(T.name)}</h2>
       <div class="lvx-lvl" aria-label="Уровень ${value} из ${T.maxLevel}"><span class="lvx-lvl-num">${value}</span><span class="lvx-lvl-max">/${T.maxLevel}</span><span class="lvx-lvl-cap">уровень</span></div>`;
  const statCtl = T.kind === "char"
    ? `<b class="lvx-param-text">${R.CHAR[T.stat]} ${sign(T.bonus)}</b>`
    : `<select class="lvx-select" data-f="trStat" data-fk="f:trStat" data-tooltip="По правилам — характеристика из условий применения. Бонус режется: 4–6 вдвое, 7–10 втрое"${can ? "" : " disabled"}>${R.CHAR_KEYS.map((k) => {
        const v = R.charValue(a, k), b = R.trainingBonus(v);
        return `<option value="${k}"${k === T.stat ? " selected" : ""}>${R.CHAR[k]} ${sign(v)}${b !== v ? ` → ${sign(b)}` : ""}</option>`;
      }).join("")}</select>`;
  const conds = [...MODS.filter((m) => tr.mods[m.id]).map((m) => `<span class="chip ${m.v < 0 ? "chip--bad" : "chip--good"}">${m.label} ${sign(m.v)}</span>`),
    tr.teacherRes ? `<span class="chip chip--good">Учитель: ${esc(last(SYS.actor(tr.teacher)?.name))} ${sign(tr.teacherRes.diceBonus)}</span>` : tr.teacher ? `<span class="chip chip--warn">Учитель ещё не бросил</span>` : "",
    tr.plus ? `<span class="chip chip--good">Ситуативный +${tr.plus}</span>` : "", tr.minus ? `<span class="chip chip--bad">Ситуативный −${tr.minus}</span>` : ""].filter(Boolean);
  const go = r
    ? (canAct() ? `<button type="button" class="lvx-go" data-act="panel" data-v="" data-fk="tr-done">${ic("i-check")}<span class="lvx-go-label">Готово</span></button>` : `<span></span>`)
    : `<button type="button" class="lvx-go" data-act="trRoll" data-fk="trroll"${canAct() ? "" : " disabled"}>${ic("i-d20")}<span class="lvx-go-label">Тренироваться</span></button>`;
  return `
    <div class="lvx-ghost" aria-hidden="true">${T.kind === "char" ? sign(value) : T.circle}</div>
    <header class="lvx-head">${head}
      <div class="lvx-meta"><span>${LVX_TYPE[T.kind]}</span>${T.kind === "char" ? "" : `<span>Круг ${T.circle}</span>`}<span>${here ? "Здесь удобно тренировать" : "Здесь нет условий для этого"}</span></div>
    </header>
    ${lvxLadder(T, r)}
    <section class="lvx-progress" aria-label="Процесс обучения">
      <div class="lvx-progress-head"><h3>Процесс обучения</h3>
        <span class="lvx-progress-val"><span class="lvx-pnow" id="oso-scale-num">${filled}</span><small>/${need}</small><span class="unit">О.О.</span></span></div>
      <div class="lvx-bar${need > 40 ? " is-dense" : ""}" id="oso-lvx-bar" style="--n:${need || 1}" role="progressbar" aria-valuemin="0" aria-valuemax="${need}" aria-valuenow="${filled}" aria-label="Очки обучения">
        <i class="lvx-bar-ghost" style="--p:${prog.toFixed(4)}"></i><i class="lvx-bar-fill" style="--p:${prog.toFixed(4)}"></i><span class="lvx-bar-ticks"></span></div>
      <div class="lvx-progress-foot"><span>${T.kind === "char" ? `До значения ${sign(value + 1)}` : `До уровня ${value + 1}${R.isEvolutionLevel(value + 1) ? " · уровень Эволюции" : ""}`}</span><span>Лишние очки переходят дальше</span></div>
    </section>
    <section class="lvx-train" aria-label="Тренировка">
      <div class="lvx-train-params">
        <div class="lvx-param"><span>Сложность</span><b>${T.dc}</b></div>
        <label class="lvx-param"><span>Бонус обучения</span>${statCtl}</label>
        <div class="lvx-param"><span>Условия и учитель</span><span class="lvx-step-input"><output>${sign(r ? r.bonus - T.bonus : extra)}</output></span></div>
        <div class="lvx-param"><span>Бросок</span><b>${r ? r.dice.length : n}d20 ${sign(bonus)}</b></div>
      </div>
      ${go}
      <span class="lvx-go-sub">${r ? "Итог записан в лист и в чат" : `Успех ≥ ${T.dc} · чистая 20 даёт 2 О.О.`}</span>
      <div class="lvx-conds">${conds.length ? conds.join("") : `<span class="lvx-conds-none">Условий нет: бросок без поправок. Условия и учителя задаёт мастер.</span>`}</div>
      <div class="lvx-tray" id="oso-tr-dice" data-empty="Кубики появятся здесь. Итог уйдёт в чат одной карточкой.">${r ? r.dice.map((d) => lvxDie(d, r.bonus)).join("") : ""}</div>
      <p class="lvx-result" id="oso-tr-result">${r ? lvxResult(r) : ""}</p>
    </section>`;
}
function lvxPanel(a, p, tr, close) {
  const count = (k) => R.trainKeys(a, k).length;
  const day = SYS.dayInfo(a);
  const pips = day ? Array.from({ length: Math.max(day.limit, day.used) }, (_, i) => `<i class="lvx-day-pip ${i < day.used ? (i >= day.limit ? "is-over" : "is-used") : ""}"></i>`).join("") : "";
  return `<section class="lvx" data-key="${esc(tr.key ?? "")}" data-tab="${V.tab}" aria-label="Тренировка: ${esc(a.name)}">
    <header class="lvx-title"><span>${ic("i-train")}Тренировка · ${esc(a.name)}</span>${close}</header>
    <div class="lvx-top">
      <div class="lvx-tabs" role="tablist" aria-label="Что тренировать">${R.TABS.map(([k, name]) => `<button type="button" class="lvx-tab" role="tab" aria-selected="${V.tab === k}" data-act="trTab" data-v="${k}" data-fk="tt:${k}">${name}<span class="n">${count(k)}</span></button>`).join("")}</div>
      <div class="lvx-day">${day ? `<span>Тренировки сегодня</span><span class="lvx-day-pips" aria-hidden="true">${pips}</span><b>${day.used} из ${day.limit}</b>` : `<span>На этап одна тренировка</span>`}</div>
    </div>
    <div class="lvx-body"><nav class="lvx-rail" aria-label="Что можно тренировать">${lvxRail(a, p, tr)}</nav><section class="lvx-focus" aria-label="Выбранная цель">${lvxFocus(a, p, tr)}</section></div>
    <footer class="lvx-hint"><span>Место: ${esc(p?.name ?? "")}</span><span>${ST.placeTrainLabels(p).length ? `Удобно: ${esc(ST.placeTrainLabels(p).map((x) => x.toLowerCase()).join(", "))}` : "Условий для тренировки нет"}</span><span><kbd>Esc</kbd>закрыть</span></footer>
  </section>`;
}

/* =========================================================================
   Переходы: новое состояние пришло от мастера
   ========================================================================= */
const EASE = "cubic-bezier(0.19,1,0.22,1)", EASE_SNAP = "cubic-bezier(0.34,1.56,0.64,1)", EASE_EXIT = "cubic-bezier(0.55,0,0.75,0.2)";
let queue = Promise.resolve();
export function push(next) {
  queue = queue.then(() => step(next)).catch((e) => { V.busy = false; console.error(`${NS} | слой режима`, e); });
  return queue;
}
export function refresh() { if (G?.active && !V.busy) render(); }

async function step(n) {
  mount();
  const p = G;
  /* кнопка с планетой в инструментах сцены повторяет состояние режима */
  if (isGM() && !!p?.active !== !!n.active) { try { ui.controls?.render({ reset: true }); } catch { /* панель ещё не готова */ } }
  if (!n.active) { G = n; V.editing = false; V.pin = null; V.crop = null; V.cal = null; render(); return; }
  if (!p?.active) {
    G = n; V.select = !n.turn; V.pin = null;
    render();
    sfx.play("open");
    if (V.select) await bandIn();
    return;
  }
  let after = null;
  V.busy = true;
  try { after = await transition(p, n); } catch (e) { console.error(`${NS} | переход`, e); }
  V.busy = false;
  G = n;
  render();
  try { await after?.(); } catch (e) { console.error(`${NS} | переход`, e); }
}

async function bandIn() {
  sfx.play("bandIn");
  const band = $(".sel-band");
  if (!band) return;
  anim($(".sel-scrim"), [{ opacity: 0 }, { opacity: 1 }], { duration: 300 });
  await anim(band, [{ clipPath: "inset(50% 0 50% 0)" }, { clipPath: "inset(-45% 0 -20% 0)" }], { duration: 420, easing: EASE });
  $$(".sel-card").forEach((c, i) => anim(c, [{ opacity: 0, transform: "skewX(-12deg) translateX(-90px)" }, { opacity: 1, transform: "skewX(-12deg) translateX(0)" }], { duration: 460, delay: i * 55, easing: EASE }));
  anim($("#oso-sel-info"), [{ opacity: 0, transform: "translateX(60px)" }, { opacity: 1, transform: "none" }], { duration: 420, delay: 120, easing: EASE });
}
async function bandOut() {
  sfx.play("bandOut");
  await anim($(".sel-band"), [{ clipPath: "inset(-45% 0 -20% 0)" }, { clipPath: "inset(50% 0 50% 0)" }], { duration: 240, easing: EASE_EXIT, fill: "forwards" });
}

/* Доиграть движение на текущей картинке (состояние p). Возвращает то, что нужно сыграть после перерисовки. */
async function transition(p, n) {
  /* фаза или новый день. Правка календаря мастером фазу не меняет и проходит без баннера. */
  if (p.phase !== n.phase) {
    const ph = ST.phaseOf(n.phase);
    sfx.play(n.phase === "evening" || n.phase === "night" ? "phaseDown" : "phaseUp");
    const sub = n.day !== p.day ? (ST.dateText(n.date) || `День ${n.day}`) : "";
    const show = banner({ title: ph.name, sub, color: ph.color, ink: "#050507", icon: `p-${ph.id}`, hold: 820 });
    await wait(300);
    G = n; V.select = true; V.pin = null;
    render();
    await show;
    return bandIn;
  }
  /* сон */
  if (!p.sleep && n.sleep) { sfx.play("phaseDown"); V.select = true; V.pin = null; return bandIn; }
  if (p.sleep && n.sleep) {
    const fresh = Object.keys(n.sleep.res).filter((id) => !p.sleep.res[id]);
    if (fresh.length) return async () => {
      for (const id of fresh) {
        const r = n.sleep.res[id];
        sfx.play(r.kind === "nightmare" ? "nightmare" : r.kind === "good" ? "goodSleep" : "land");
        if (r.kind === "nightmare") shake(0.5);
        anim($(`.sel-card[data-id="${id}"] .sel-sleep`), [{ opacity: 0, transform: "translateY(-30px) scale(1.2)" }, { opacity: 1, transform: "none" }], { duration: 380, easing: EASE_SNAP });
      }
    };
    return null;
  }
  /* слово передано */
  if (!p.turn && n.turn) {
    const a = SYS.actor(n.turn.actorId), band = $(".sel-band"), card = $(`.sel-card[data-id="${n.turn.actorId}"]`), col = SYS.colorOf(a);
    if (band && card && !$("#oso-select").hidden) {
      selFocus(a.id);
      band.style.setProperty("--pc", col); band.style.setProperty("--pc-ink", inkFor(col));
      $(".sel-cut b").textContent = a.name;
      sfx.play("slam");
      await hitStop(90);
      flash(); shake(0.6);
      $$(".sel-card").filter((c) => c !== card).forEach((c, i) => anim(c, [{ opacity: 1, transform: "skewX(-12deg) translateY(0)" }, { opacity: 0, transform: `skewX(-12deg) translateY(${i % 2 ? "" : "-"}130%)` }], { duration: 300, delay: i * 30, easing: EASE_EXIT, fill: "forwards" }));
      anim($("#oso-sel-info"), [{ opacity: 1 }, { opacity: 0 }], { duration: 120, fill: "forwards" });
      anim($(".sel-ready"), [{ opacity: 1 }, { opacity: 0 }], { duration: 120, fill: "forwards" });
      anim($(".sel-sweep"), [{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }], { duration: 380, easing: EASE, fill: "forwards" });
      const item = card.closest(".sel-item"), dx = $(".sel-item").getBoundingClientRect().left - item.getBoundingClientRect().left;
      anim(item, [{ transform: "translateX(0)" }, { transform: `translateX(${dx}px)` }], { duration: 420, easing: EASE, fill: "forwards" });
      anim(card, [{ transform: "skewX(-12deg) scale(1.04)" }, { transform: "skewX(-12deg) scale(1.16)" }], { duration: 420, easing: EASE_SNAP, fill: "forwards" });
      await anim($(".sel-cut"), [{ opacity: 0, transform: "translateX(120px)" }, { opacity: 1, transform: "none" }], { duration: 360, delay: 80, easing: EASE, fill: "forwards" });
      await wait(620);
      sfx.play("bandOut");
      await anim(band, [{ clipPath: "inset(-45% 0 -20% 0)" }, { clipPath: "inset(-45% 0 -20% 100%)" }], { duration: 340, easing: EASE_EXIT, fill: "forwards" });
    } else sfx.play("slam");
    V.select = false; V.pin = null; V.track = "meet";
    return async () => {
      anim($(".turn-bar"), [{ opacity: 0, transform: "skewX(-12deg) translateY(70px)" }, { opacity: 1, transform: "skewX(-12deg) translateY(0)" }], { duration: 420, easing: EASE });
      announce(`Слово у ${a.name}.`);
    };
  }
  /* ход закончен или слово забрано */
  if (p.turn && !n.turn) {
    sfx.play("sceneOut");
    if (p.turn.step === "loc") await anim($("#oso-loc"), [{ clipPath: "polygon(0 0, 122% 0, 100% 100%, -22% 100%)" }, { clipPath: "polygon(122% 0, 122% 0, 100% 100%, 100% 100%)" }], { duration: 380, easing: EASE_EXIT, fill: "forwards" });
    V.select = true; V.pin = null;
    return async () => { await bandIn(); if (allDone()) toast("Все сходили. Мастер может сменить фазу."); };
  }
  if (!p.turn || !n.turn) {
    const fresh = n.ready.filter((id) => !p.ready.includes(id));
    if (p.ready.length !== n.ready.length || fresh.length) sfx.play(fresh.length ? "ready" : "close");
    if (!fresh.length) return null;
    /* кто-то отметил готовность: плашка на портрете въезжает, мастеру ещё и строка с именем */
    return () => {
      for (const id of fresh) {
        const a = SYS.actor(id);
        anim($(`.sel-card[data-id="${id}"] .sel-tag`), [{ opacity: 0, transform: "translateY(-120%)" }, { opacity: 1, transform: "none" }], { duration: 360, easing: EASE_SNAP });
        anim($(`.pt[data-id="${id}"] .pt-mark`), [{ transform: "scale(2.2)" }, { transform: "scale(1)" }], { duration: 360, easing: EASE_SNAP });
        if (isGM() && a) toast(`Готов: ${a.name} (${SYS.ownerName(a)}).`);
      }
    };
  }

  const a = p.turn, b = n.turn;
  /* пошли на место: бросок на встречу */
  if (a.step === "map" && b.step === "enc") {
    sfx.play("stamp");
    V.pin = b.pointId;
    focusPoint(ST.findPoint(b.sceneId, b.pointId), b.sceneId);
    return async () => {
      shake(0.25);
      anim($(".enc-plate"), [{ transform: "skewX(-12deg) scaleX(0)", transformOrigin: "0 50%" }, { transform: "skewX(-12deg) scaleX(1)", transformOrigin: "0 50%" }], { duration: 460, easing: EASE });
      anim($("#oso-deck"), [{ opacity: 0, transform: "translateY(-80px) rotate(-14deg)" }, { opacity: 1, transform: "none" }], { duration: 520, delay: 100, easing: EASE_SNAP });
      await anim($("#oso-enc-right"), [{ opacity: 0, transform: "translateX(70px)" }, { opacity: 1, transform: "none" }], { duration: 420, delay: 160, easing: EASE });
    };
  }
  /* кубик брошен: тасовка и карта на стол */
  if (a.step === "enc" && b.step === "enc" && a.enc.stage === "roll" && b.enc.stage === "peek") {
    const die = $("#oso-enc-die"), num = die?.querySelector("b"), roll = b.enc.roll, faces = b.enc.faces;
    if (die && num) {
      die.classList.remove("is-idle");
      $$("#oso-enc-right button").forEach((x) => (x.disabled = true));
      sfx.play("rattle", 3);
      die.animate([{ transform: "rotate(0deg) scale(1)" }, { transform: "rotate(540deg) scale(1.15)" }, { transform: "rotate(720deg) scale(1)" }], { duration: calm() ? 1 : 620, easing: "cubic-bezier(0.25,1,0.5,1)" });
      for (let i = 0; i < 9; i++) { num.textContent = 1 + Math.floor(Math.random() * faces); await wait(62); }
      num.textContent = roll;
      sfx.play("land"); shake(0.3);
      anim(die, [{ transform: "scale(1.5)" }, { transform: "scale(1)" }], { duration: 300, easing: EASE_SNAP });
      await wait(520);
    }
    G = foundry.utils.deepClone(n); G.turn.enc.stage = "shuffle";
    renderEnc(); renderDock(); renderTurn();
    const backs = $$("#oso-deck .cardback"), stepMs = roll > 8 ? 110 : 170;
    for (let i = 1; i <= roll; i++) {
      const count = $("#oso-enc-count");
      if (count) count.textContent = `Выпало ${roll}. Тасовка ${i} из ${roll}`;
      sfx.play("riffle");
      const dir = i % 2 ? 1 : -1;
      backs.forEach((c, k) => c.animate([{ translate: "0 0" }, { translate: `${dir * (k % 2 ? 74 : -74)}px ${k * -3}px`, rotate: `${dir * (k % 2 ? 9 : -9)}deg`, offset: 0.45 }, { translate: "0 0" }], { duration: calm() ? 1 : stepMs, easing: "cubic-bezier(0.25,1,0.5,1)" }));
      await wait(stepMs);
    }
    sfx.play("draw");
    return () => anim($("#oso-card"), [{ opacity: 0, transform: "translate(-30px, 30px) rotate(-12deg) scale(0.9)" }, { opacity: 1, transform: "none" }], { duration: 460, easing: EASE_SNAP });
  }
  /* мастер перетасовал или заменил карту */
  if (a.step === "enc" && b.step === "enc" && a.enc.stage === "peek" && b.enc.stage === "peek" && a.enc.npcId !== b.enc.npcId) {
    await anim($("#oso-card"), [{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translate(-30px, 30px) rotate(-12deg) scale(0.9)" }], { duration: 220, easing: EASE_EXIT, fill: "forwards" });
    sfx.play("riffle");
    await wait(200);
    sfx.play("draw");
    return () => anim($("#oso-card"), [{ opacity: 0, transform: "translate(-30px, 30px) rotate(-12deg) scale(0.9)" }, { opacity: 1, transform: "none" }], { duration: 420, easing: EASE_SNAP });
  }
  /* карта открыта всем */
  if (a.step === "enc" && b.step === "enc" && a.enc.stage === "peek" && b.enc.stage === "choice") {
    const card = $("#oso-card");
    $(".card-peek")?.remove();
    if (card && !card.classList.contains("is-face")) { sfx.play("flip"); card.classList.add("is-face"); await wait(380); }
    await hitStop(80);
    flash(0.7); shake(0.5); sfx.play("reveal");
    anim(card, [{ transform: "scale(1.14) rotate(-2deg)" }, { transform: "none" }], { duration: 420, easing: EASE_SNAP });
    await wait(140);
    /* у НПС есть карточка: она выходит на весь экран у всех, прямо из карты на столе */
    const big = CARDS.cardOfActor(SYS.actor(b.enc.npcId));
    if (big) CARDS.open(big, { from: card?.getBoundingClientRect() });
    return async () => {
      $$("#oso-enc-right > *").forEach((x, i) => anim(x, [{ opacity: 0, transform: "translateX(50px)" }, { opacity: 1, transform: "none" }], { duration: 380, delay: i * 70, easing: EASE }));
      const nn = npc(b.enc.npcId);
      announce(`Встреча: ${nn?.name ?? ""}. ${b.enc.doing ?? ""}`);
      root.querySelector(`[data-fk="approach"]`)?.focus({ preventScroll: true });
    };
  }
  /* открылась локация */
  if (a.step !== "loc" && b.step === "loc") {
    sfx.play("curtain");
    V.pin = null;
    return async () => {
      await anim($("#oso-loc"), [{ clipPath: "polygon(0 0, 0 0, -22% 100%, -22% 100%)" }, { clipPath: "polygon(0 0, 122% 0, 100% 100%, -22% 100%)" }], { duration: 640, easing: EASE });
      anim($("#oso-loc-title"), [{ opacity: 0, transform: "translateX(-60px)" }, { opacity: 1, transform: "none" }], { duration: 420, easing: EASE });
      anim($("#oso-spr-pc"), [{ opacity: 0, transform: "translateX(-120px)" }, { opacity: 1, transform: "none" }], { duration: 480, easing: EASE });
      if ($("#oso-spr-npc")) { await wait(160); sfx.play("land"); anim($("#oso-spr-npc"), [{ opacity: 0, transform: "translateX(140px) scale(1.06)" }, { opacity: 1, transform: "none" }], { duration: 520, easing: "cubic-bezier(0.34,1.4,0.64,1)" }); }
    };
  }
  if (a.step === "loc" && b.step === "loc") {
    /* диалог в Visual Novel Maker начался или закончился */
    if (a.vn !== b.vn) { sfx.play(b.vn ? "open" : "close"); return null; }
    /* мастер сменил фон */
    if (a.bg !== b.bg) {
      const old = $("#oso-loc-bg")?.cloneNode();
      sfx.play("swap");
      return async () => {
        if (!old) return;
        old.removeAttribute("id");
        $("#oso-loc")?.prepend(old);
        await anim($("#oso-loc-bg"), [{ opacity: 0 }, { opacity: 1 }], { duration: 420, easing: "cubic-bezier(0.25,1,0.5,1)" });
        old.remove();
      };
    }
    /* открылась или закрылась панель */
    if (a.panel !== b.panel) {
      sfx.play(b.panel ? "open" : "close");
      return () => anim($(".lvx, .tr"), [{ opacity: 0, transform: "translateY(36px) scale(0.98)" }, { opacity: 1, transform: "none" }], { duration: 320, easing: EASE });
    }
    /* бросок тренировки */
    if (!a.train?.rolled && b.train?.rolled) { await playTraining(b); return () => root.querySelector(`[data-fk="tr-done"]`)?.focus({ preventScroll: true }); }
    /* мастер отменил итог тренировки */
    if (a.train?.rolled && !b.train?.rolled) { sfx.play("close"); return () => toast("Мастер отменил итог тренировки. Можно бросить заново."); }
    /* бросок восстановления */
    if (!a.recovery?.res && b.recovery?.res) {
      const r = b.recovery.res, dx = $("#oso-tr-dice .dx"), num = dx?.querySelector("b");
      if (dx && num) {
        dx.classList.remove("is-idle");
        sfx.play("rattle", 1);
        for (let k = 0; k < 8; k++) { num.textContent = 1 + Math.floor(Math.random() * 20); await wait(50); }
        num.textContent = r.d;
        anim(dx, [{ transform: "scale(1.45)" }, { transform: "scale(1)" }], { duration: 320, easing: EASE_SNAP });
        if (r.ok) { sfx.play("stressDown"); fxNum(`стресс −${r.delta}`, dx); } else sfx.play("miss");
        await wait(380);
      }
      return null;
    }
    if (!a.event?.saved && b.event?.saved) { sfx.play(b.event.delta < 0 ? "stressDown" : b.event.delta > 0 ? "stressUp" : "select"); return null; }
    if (!a.train?.teacherRes && b.train?.teacherRes) { sfx.play("rattle", 3); setTimeout(() => sfx.play(b.train.teacherRes.wins ? "tick" : "miss"), 320); return null; }
    if (a.train?.key !== b.train?.key) sfx.play("select");
  }
  return null;
}

/* Кубики тренировки: падают в лоток по одному, очки по одному уходят в шкалу. Результаты уже посчитал мастер. */
async function playTraining(t) {
  const r = t.train.rolled, tray = $("#oso-tr-dice"), bar = $("#oso-lvx-bar"), numEl = $("#oso-scale-num"), resEl = $("#oso-tr-result");
  if (!tray) return;
  $$("#oso-train button, #oso-train select").forEach((x) => (x.disabled = true));
  const need = r.before.need || 1, motion = !calm();
  let filled = r.before.filled;
  const setBar = (solid, ghost = solid) => {
    bar?.querySelector(".lvx-bar-fill")?.style.setProperty("--p", clamp(solid / need, 0, 1).toFixed(4));
    bar?.querySelector(".lvx-bar-ghost")?.style.setProperty("--p", clamp(Math.max(solid, ghost) / need, 0, 1).toFixed(4));
    if (numEl) numEl.textContent = Math.max(0, solid);
    $(".lvx-step.is-target .lvx-step-line > i")?.style.setProperty("--p", clamp(solid / need, 0, 1).toFixed(4));
  };
  const hot = () => { if (!bar) return; bar.classList.remove("is-hot"); void bar.offsetWidth; bar.classList.add("is-hot"); };
  tray.innerHTML = r.dice.map(() => `<div class="lvx-die"><span>?</span></div>`).join("");
  if (resEl) resEl.textContent = "";
  /* лоток с кубиками и шкала должны быть на виду */
  (resEl ?? tray).scrollIntoView({ block: "nearest", behavior: motion ? "smooth" : "auto" });
  sfx.play("rattle", r.dice.length);
  const dice = [...tray.querySelectorAll(".lvx-die")];
  const spins = dice.map((d, i) => {
    const span = d.firstElementChild;
    const iv = setInterval(() => { span.textContent = 1 + Math.floor(Math.random() * 20); }, 55);
    let fall = null;
    if (motion) {
      try {
        fall = d.animate([
          { transform: "translateY(-26px) rotate(-30deg) scale(0.8)", opacity: 0 },
          { transform: "translateY(4px) rotate(14deg) scale(1.05)", opacity: 1, offset: 0.45 },
          { transform: "translateY(-6px) rotate(-8deg)", offset: 0.75 },
          { transform: "translateY(0) rotate(4deg)" }
        ], { duration: 420 + i * 90, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "forwards" });
      } catch { fall = null; }
    }
    return { iv, fall };
  });
  let incoming = 0;
  try {
    for (let i = 0; i < r.dice.length; i++) {
      await wait(i === 0 ? 520 : 300);
      clearInterval(spins[i].iv);
      const d = r.dice[i], el = dice[i];
      el.firstElementChild.textContent = d.d;
      el.classList.add(dieClass[d.kind]);
      el.insertAdjacentHTML("beforeend", `<small>${d.d} ${sign(r.bonus)} = ${d.total}</small>${d.pts ? `<span class="lvx-die-pts">${sign(d.pts)}</span>` : ""}`);
      try { spins[i].fall?.cancel(); } catch { /* уже снята */ }
      anim(el, [{ transform: "scale(1.28, 0.74)" }, { transform: "scale(0.92, 1.1)", offset: 0.45 }, { transform: "scale(1)" }], { duration: d.kind === "crit" ? 460 : 320, easing: EASE_SNAP });
      if (d.kind === "crit") { sfx.play("crit"); await hitStop(70); flash(0.6); shake(0.45); }
      else if (d.kind === "fumble") { sfx.play("fumble"); shake(0.4); }
      else sfx.play(d.kind === "ok" ? "land" : "miss");
      if (d.pts > 0) { incoming += d.pts; setBar(filled, filled + incoming); }
    }
  } finally { spins.forEach((x) => clearInterval(x.iv)); }
  await wait(260);
  /* очки по одному уходят в шкалу */
  let sum = 0;
  for (let i = 0; i < r.dice.length; i++) {
    for (let k = 0; k < Math.max(0, r.dice[i].pts); k++) {
      fxNum("+1", dice[i]);
      filled += 1; sum += 1; incoming -= 1;
      sfx.play("segment", filled);
      setBar(filled, filled + incoming); hot();
      await wait(170);
    }
  }
  for (let i = 0; i < r.dice.length; i++) {
    if (r.dice[i].pts >= 0) continue;
    fxNum("−1", dice[i], true);
    filled = Math.max(0, filled - 1); sum -= 1;
    sfx.play("miss");
    setBar(filled);
    await wait(200);
  }
  const extra = r.pts - sum;
  if (extra > 0) { filled += extra; setBar(filled); hot(); fxNum(`+${extra} учитель`, bar ?? numEl); sfx.play("segment", filled); await wait(420); }
  if (resEl) resEl.innerHTML = lvxResult(r);
  if (r.gained.length) {
    const a = SYS.actor(t.actorId), col = SYS.colorOf(a);
    sfx.play("levelUp");
    await hitStop(110);
    flash(0.9); shake(0.85);
    await banner({ title: r.kind === "char" ? `${r.name} ${sign(r.gained.at(-1))}` : r.name, sub: r.kind === "char" ? "Характеристика выросла" : `${r.gained.at(-1)} уровень`, color: col, ink: inkFor(col), icon: "i-train", hold: 900 });
  } else await wait(240);
}

/* Камера: место выбранной точки чуть левее центра свободной области */
function focusPoint(p, sceneId) {
  if (!p || !canvas?.ready || canvas.scene?.id !== sceneId) return;
  const rect = sceneRect(), scale = Math.max(canvas.stage.scale.x, 0.9);
  const x = rect.x + (p.x / 100) * rect.w, y = rect.y + (p.y / 100) * rect.h;
  try { canvas.animatePan({ x: x + (window.innerWidth * 0.14) / scale, y, scale, duration: calm() ? 1 : 700 }); } catch { /* сцена ещё не готова */ }
}

/* =========================================================================
   Действия этого клиента
   ========================================================================= */
function selectPin(id) {
  if (V.busy) return;
  V.pin = V.pin === id && !V.editing ? null : id;
  if (V.pin) sfx.play("select");
  if (V.select && V.pin) V.select = false;
  render();
  if (V.pin) anim($(".dk--place, .dk--gm"), [{ opacity: 0, transform: "translateX(40px)" }, { opacity: 1, transform: "none" }], { duration: 300, easing: EASE });
}
async function openSelect() {
  if (V.busy || V.editing || V.select) return;
  V.select = true;
  render();
  await bandIn();
}
async function closeSelect() {
  if (V.busy || !V.select) return;
  await bandOut();
  V.select = false;
  render();
}
function setEdit(v) {
  if (!isGM() || V.busy) return;
  const on = v === "on" ? true : v === "off" ? false : !V.editing;
  if (on && G.turn && G.turn.step !== "map") return toast("Сначала закончи сцену: точки правят на карте.", true);
  V.editing = on;
  if (on) V.select = false; else V.pin = null;
  sfx.play(on ? "open" : "close");
  render();
}
/* правка точки: меняем копию списка и пишем во флаг сцены */
async function patchPoint(id, fn) {
  const sc = scene();
  if (!sc || !isGM()) return;
  const list = foundry.utils.deepClone(pts());
  const p = list.find((x) => x.id === id);
  if (!p) return;
  fn(p);
  await ST.savePoints(sc, list);
}
async function addPoint(x, y) {
  const sc = scene();
  if (!sc) return;
  const id = foundry.utils.randomID(8);
  const list = foundry.utils.deepClone(pts());
  list.push({ id, name: "Новая точка", district: "none", x: +x.toFixed(2), y: +y.toFixed(2), major: true, hidden: false, link: null, bgs: [], train: [], phases: [...PHASE_IDS], deck: [], desc: "" });
  V.pin = id;
  sfx.play("place");
  await ST.savePoints(sc, list);
  render();
  const inp = root.querySelector(`[data-f="name"]`);
  inp?.focus(); inp?.select();
}
const toggleIn = (list, v) => ((list ?? []).includes(v) ? list.filter((x) => x !== v) : [...(list ?? []), v]);

/* ---------- портрет на полосе выбора: мастер меняет фото и кадр ----------
   Черновик живёт в V.crop и пишется во флаг актёра order-social.portrait по кнопке «Готово». */
const CROP_DEF = { x: 50, y: 14, zoom: 1 };
function cropApply() {
  const c = V.crop, card = c && $(`.sel-card[data-id="${c.id}"]`);
  if (!card) return;
  for (const el of [card, card.querySelector(".fig")]) {
    el?.style.setProperty("--px", `${c.d.x}%`);
    el?.style.setProperty("--py", `${c.d.y}%`);
    el?.style.setProperty("--z", String(c.d.zoom));
  }
}
function cropSet(patch) {
  const c = V.crop;
  if (!c) return;
  const d = { ...c.d, ...patch };
  c.d = { src: d.src, x: clamp(d.x, 0, 100), y: clamp(d.y, 0, 100), zoom: clamp(+d.zoom.toFixed(3), SYS.PORTRAIT_ZOOM[0], SYS.PORTRAIT_ZOOM[1]) };
  cropApply();
}
function cropStart(a, patch = {}) {
  if (!isGM() || !a || G.sleep) return;
  const p = SYS.portraitOf(a);
  V.crop = { id: a.id, d: { src: p.own, x: p.x, y: p.y, zoom: p.zoom, ...patch } };
  V.select = true;
  sfx.play("open");
  render();
  $(`.sel-card[data-id="${a.id}"]`)?.focus({ preventScroll: true });
}
async function cropEnd(mode) {
  const c = V.crop;
  if (!c) return;
  V.crop = null;
  const a = SYS.actor(c.id);
  try {
    if (a && mode === "save") await SYS.setPortrait(a, c.d);
    if (a && mode === "reset") await SYS.setPortrait(a, null);
  } catch (e) { console.warn(`${NS} | портрет не сохранён`, e); toast("Портрет не сохранился.", true); }
  sfx.play(mode === "cancel" ? "close" : "place");
  render();
  $(`[data-fk="pic:c:${c.id}"]`)?.focus({ preventScroll: true });
}
/* запас хода картинки в рамке: object-fit cover, масштаб вокруг точки кадра */
function cropRange(img, zoom) {
  const bw = img.clientWidth, bh = img.clientHeight;
  const ar = img.naturalWidth && img.naturalHeight ? img.naturalWidth / img.naturalHeight : bw / Math.max(1, bh);
  return { x: zoom * Math.max(bw, bh * ar) - bw, y: zoom * Math.max(bh, bw / ar) - bh };
}
function onCropDown(ev) {
  const card = ev.target.closest(".sel-card.is-crop");
  if (!card || !V.crop || ev.button !== 0) return;
  ev.preventDefault();
  card.focus({ preventScroll: true });
  const img = card.querySelector(".fig"), d = V.crop.d;
  const st = { cx: ev.clientX, cy: ev.clientY, x: d.x, y: d.y, r: cropRange(img, d.zoom) };
  try { card.setPointerCapture(ev.pointerId); } catch { /* указатель уже отпущен */ }
  card.classList.add("is-grab");
  const move = (e) => {
    if (!V.crop) return;
    cropSet({ x: st.r.x > 1 ? st.x - ((e.clientX - st.cx) / st.r.x) * 100 : st.x, y: st.r.y > 1 ? st.y - ((e.clientY - st.cy) / st.r.y) * 100 : st.y });
  };
  const up = () => {
    card.removeEventListener("pointermove", move);
    card.removeEventListener("pointerup", up);
    card.removeEventListener("pointercancel", up);
    card.classList.remove("is-grab");
    sfx.play("place");
  };
  card.addEventListener("pointermove", move);
  card.addEventListener("pointerup", up);
  card.addEventListener("pointercancel", up);
}
function onCropWheel(ev) {
  if (!V.crop || !ev.target.closest(".sel-card.is-crop")) return;
  ev.preventDefault();
  ev.stopPropagation();
  cropSet({ zoom: V.crop.d.zoom * (1 - clamp(ev.deltaY, -240, 240) * 0.0012) });
}
function onCropKey(ev) {
  if (!V.crop || !ev.target.closest?.(".sel-card.is-crop")) return false;
  const d = V.crop.d, k = ev.key, s = ev.shiftKey ? 5 : 1;
  if (k === "ArrowLeft") cropSet({ x: d.x - s });
  else if (k === "ArrowRight") cropSet({ x: d.x + s });
  else if (k === "ArrowUp") cropSet({ y: d.y - s });
  else if (k === "ArrowDown") cropSet({ y: d.y + s });
  else if (k === "+" || k === "=") cropSet({ zoom: d.zoom + 0.05 });
  else if (k === "-" || k === "_") cropSet({ zoom: d.zoom - 0.05 });
  else if (k === "Enter") cropEnd("save");
  else return false;
  return true;
}

async function partyDialog() {
  const DialogV2 = foundry.applications?.api?.DialogV2;
  if (!DialogV2) return;
  const cur = new Set(party().map((a) => a.id));
  const rows = SYS.partyCandidates().map((a) => `<label style="display:flex;align-items:center;gap:8px;padding:3px 0"><input type="checkbox" name="a" value="${a.id}"${cur.has(a.id) ? " checked" : ""}> ${esc(a.name)} <span style="opacity:.6">· ${esc(SYS.ownerName(a))}</span></label>`).join("");
  let ids = null;
  try {
    ids = await DialogV2.prompt({
      window: { title: "Отряд социалки" },
      content: `<p>Кто участвует в социалке. Пустой список: персонажи, назначенные игрокам.</p><div style="max-height:320px;overflow:auto">${rows || "<p>В мире нет бойцов.</p>"}</div>`,
      ok: { label: "Сохранить", callback: (ev, button) => [...button.form.querySelectorAll('input[name="a"]:checked')].map((i) => i.value) },
      rejectClose: false
    });
  } catch { ids = null; }
  if (Array.isArray(ids)) act("party", { ids });
}

const ACT = {
  openSelect,
  closeSelect,
  modeOff: () => act("toggle", { active: false }),
  partyEdit: partyDialog,
  /* календарь */
  cal() {
    if (!isGM()) return;
    V.cal = V.cal ? null : calDraft();
    sfx.play(V.cal ? "open" : "close");
    renderRail();
    if (V.cal) anim($(".rail-cal"), [{ opacity: 0, transform: "translateY(-10px)" }, { opacity: 1, transform: "none" }], { duration: 220, easing: EASE });
    $(`[data-fk="${V.cal ? "f:calDay" : "cal"}"]`)?.focus({ preventScroll: true });
  },
  calDay(el) {
    const c = V.cal, v = Number(el.dataset.v);
    if (!c || c.day + v < 1) return;
    c.day += v;
    const p = ST.dateParts(ST.shiftDate(ST.makeDate(c.y, c.m, c.d), v));
    if (p) Object.assign(c, { d: p.d, m: p.m, y: p.y });
    calRedraw(el.dataset.fk);
  },
  calMode(el) { if (!V.cal) return; V.cal.on = el.dataset.v === "date"; sfx.play("tab"); calRedraw(el.dataset.fk); },
  calSave() {
    const c = V.cal;
    if (!c) return;
    V.cal = null;
    act("calendar", { day: c.day, date: ST.makeDate(c.y, c.m, c.d), dateOn: c.on });
    calRedraw("cal");
  },
  /* портрет */
  picCrop(el) { const a = SYS.actor(el.dataset.id); if (V.crop?.id === a?.id) cropEnd("save"); else cropStart(a); },
  picFile(el) {
    const a = SYS.actor(el.dataset.id);
    if (!a || !isGM()) return;
    SYS.pickImage(portrait(a).src, (path) => { if (path) cropStart(a, V.crop?.id === a.id ? { ...V.crop.d, src: path } : { ...CROP_DEF, src: path }); });
  },
  picDone: () => cropEnd("save"),
  picCancel: () => cropEnd("cancel"),
  picReset: () => cropEnd("reset"),
  pick(el) {
    if (V.crop) return;
    const a = SYS.actor(el.dataset.id);
    if (G.turn) return toast(`Сейчас ходит ${turnActor()?.name}. Слово перейдёт, когда ход закончится.`, true);
    if (isGM()) { if (used(a.id).done) return toast(`${a.name} уже сходил на этом этапе.`, true); act("floor", { actorId: a.id }); }
    else if (a?.isOwner) ACT.ready(el);
    else toast("Слово даёт мастер.", true);
  },
  ready(el) { const id = el.dataset.id; act("ready", { actorId: id, on: !G.ready.includes(id) }); },
  takeFloor: () => act("takeFloor"),
  /* пульт: дать слово готовому игроку одним нажатием */
  floorTo(el) { const a = SYS.actor(el.dataset.id); if (a && isGM()) act("floor", { actorId: a.id }); },
  nextPhase: () => act("nextPhase"),
  pin(el) { if (!el._moved) selectPin(el.dataset.id); el._moved = false; },
  unpin() { V.pin = null; sfx.play("close"); render(); },
  track(el) { V.track = el.dataset.v; sfx.play("tab"); renderDock(); root.querySelector(`[data-fk="track:${V.track}"]`)?.focus(); },
  go(el) { if (V.pin) act("go", { sceneId: scene()?.id, pointId: V.pin, track: V.track, force: el.dataset.v === "force" }); },
  scene: (el) => act("scene", { sceneId: el.dataset.v }),
  hide() { const p = point(V.pin); if (p) patchPoint(p.id, (x) => { x.hidden = !x.hidden; }); },
  district(el) { V.district = V.district === el.dataset.v ? null : el.dataset.v; sfx.play("tab"); renderLeft(); renderPins(); },
  sound() { sfx.setEnabled(!sfx.enabled); renderLeft(); if (sfx.enabled) sfx.play("muteOff"); },
  edit: (el) => setEdit(el.dataset.v),
  faces: (el) => act("faces", { faces: Number(el.dataset.v) }),
  src: (el) => act("source", { type: el.dataset.t, id: el.dataset.v || null }),
  async encRoll() {
    const e = G.turn?.enc;
    if (!e || e.stage !== "roll" || !canAct()) return;
    if (!ST.deckIds(G).length) return toast("Колода пуста. Мастер выбирает, откуда тянуть карту.", true);
    V.busy = true;
    let nat = 1;
    try { nat = (await SYS.roll(`1d${e.faces}`))[0] ?? 1; } finally { V.busy = false; }
    act("encRoll", { roll: nat });
  },
  encReveal: () => act("encReveal"),
  /* карточки: посмотреть самому, показать всем, открыть окно мастера */
  cardView(el) { const c = CARDS.cardOfActor(SYS.actor(el.dataset.v)); if (c) CARDS.open(c, { from: el.getBoundingClientRect() }); },
  cardPeek(el) { const c = CARDS.cardOfActor(SYS.actor(el.dataset.v)); if (c) CARDS.open(c, { zones: true, hint: "Так карточку увидят игроки. Зоны со сведениями обведены." }); },
  cardShow(el) { const c = CARDS.cardOfActor(SYS.actor(el.dataset.v)); if (c && isGM()) CARDS.showToAll(c.id); },
  cardsOpen: (el) => CARDMAN.open(el.dataset.v ? { cardId: el.dataset.v } : {}),
  encReshuffle: () => act("encReshuffle"),
  encSkip: () => act("encSkip"),
  encChoice: (el) => act("encChoice", { yes: el.dataset.v === "yes" }),
  bg: (el) => act("bg", { src: el.dataset.v }),
  bgFile: () => SYS.pickImage(G.turn?.bg, (path) => act("bg", { src: path })),
  sprite(el) { const a = SYS.actor(el.dataset.v); if (a) SYS.pickImage(SYS.spriteOf(a), (path) => SYS.setSprite(a, path)); },
  vnStart: () => act("vn", { on: true }),
  vnEnd: () => act("vn", { on: false }),
  panel: (el) => act("panel", { kind: el.dataset.v || null }),
  trTab(el) { V.tab = el.dataset.v; sfx.play("tab"); renderPanel(); },
  trKey: (el) => act("trainKey", { key: el.dataset.v }),
  trUndo: () => act("trainUndo"),
  relUndo: () => act("teacherRelatedUndo"),
  mod: (el) => act("trainMod", { id: el.dataset.v }),
  teacher: (el) => act("trainTeacher", { npcId: el.dataset.v }),
  async teacherRoll() { V.busy = true; let nats = []; try { nats = await SYS.roll("3d20"); } finally { V.busy = false; } act("teacherRoll", { nats }); },
  async trRoll() {
    const tr = G.turn?.train;
    if (!tr?.key || tr.rolled || !canAct()) return;
    if (tr.teacher && !tr.teacherRes) return toast("Сначала бросок учителя: его делает мастер.", true);
    V.busy = true;
    let nats = [];
    try { nats = await SYS.roll(`${R.diceCount(turnActor())}d20`); } finally { V.busy = false; }
    act("trainRoll", { nats });
  },
  recStat: (el) => act("recStat", { stat: el.dataset.v }),
  recAmount: (el) => act("recAmount", { amount: Number(el.dataset.v) }),
  async recRoll() { V.busy = true; let d = 1; try { d = (await SYS.roll("1d20"))[0] ?? 1; } finally { V.busy = false; } act("recRoll", { d }); },
  evDelta: (el) => act("evDelta", { delta: Number(el.dataset.v) }),
  async evSave() { const ta = root.querySelector('[data-f="event"]'); if (ta) await act("evText", { text: ta.value }); act("evSave"); },
  endTurn: () => act("endTurn"),
  async sleepRoll(el) {
    const a = SYS.actor(el.dataset.id);
    if (!G.sleep || !a?.isOwner || G.sleep.res[a.id]) return;
    V.busy = true;
    let d = 1;
    try { d = (await SYS.roll("1d20"))[0] ?? 1; } finally { V.busy = false; }
    act("sleepRoll", { actorId: a.id, d });
  },
  async sleepAll() {
    if (!G.sleep || !isGM()) return;
    for (const a of party()) if (!G.sleep.res[a.id]) { const d = (await SYS.roll("1d20"))[0] ?? 1; await act("sleepRoll", { actorId: a.id, d }); }
  },
  newDay: () => act("newDay"),
  sleepAmount: (el) => act("sleepAmount", { amount: Number(el.dataset.v) }),
  /* редактор точки */
  ePhase: (el) => patchPoint(V.pin, (p) => { p.phases = PHASE_IDS.filter((x) => toggleIn(p.phases ?? PHASE_IDS, el.dataset.v).includes(x)); }),
  eFlag: (el) => patchPoint(V.pin, (p) => { p[el.dataset.v] = !p[el.dataset.v]; }),
  eDeckDel: (el) => patchPoint(V.pin, (p) => { p.deck = (p.deck ?? []).filter((x) => x !== el.dataset.v); }),
  eBgDel: (el) => patchPoint(V.pin, (p) => { p.bgs = (p.bgs ?? []).filter((x) => x !== el.dataset.v); }),
  eBgAdd: (el) => patchPoint(V.pin, (p) => { p.bgs = [...new Set([...(p.bgs ?? []), el.dataset.v])]; }),
  eBgFile() { const id = V.pin; SYS.pickImage("", (path) => patchPoint(id, (p) => { p.bgs = [...new Set([...(p.bgs ?? []), path])]; })); },
  eTrain: (el) => patchPoint(V.pin, (p) => { p.train = toggleIn(p.train, el.dataset.v); }),
  eNameDel: (el) => patchPoint(V.pin, (p) => { p.trainNames = (p.trainNames ?? []).filter((x) => x !== el.dataset.v); }),
  async eDelete() {
    const sc = scene(), p = point(V.pin);
    if (!sc || !p) return;
    V.pin = null;
    sfx.play("close");
    await ST.savePoints(sc, pts().filter((x) => x.id !== p.id));
    toast(`Точка «${p.name}» удалена.`);
  }
};

/* =========================================================================
   События DOM
   ========================================================================= */
function onClick(ev) {
  const el = ev.target.closest("[data-act]");
  if (!el || el.disabled || V.busy) return;
  if (el.getAttribute("aria-disabled") === "true" && !["pick", "sleepRoll"].includes(el.dataset.act)) return;
  const fn = ACT[el.dataset.act];
  if (!fn) return;
  ev.preventDefault();
  sfx.play("select");
  try { Promise.resolve(fn(el, ev)).catch((e) => console.error(`${NS} | действие`, e)); } catch (e) { console.error(`${NS} | действие`, e); }
}
function onChange(ev) {
  const el = ev.target.closest("[data-f]");
  if (!el) return;
  const f = el.dataset.f, v = el.value;
  if (f === "doing") return act("encDoing", { text: v });
  if (f === "event") return act("evText", { text: v });
  if (f === "srcNpc") return v && act("source", { type: "npc", id: v });
  if (f === "replaceNpc") return v && act("encReplace", { npcId: v });
  if (f === "npcCard") { const n = SYS.actor(el.dataset.id); return n && isGM() && Promise.resolve(CARDS.linkActor(n, v || null)).then(() => render()); }
  if (f === "trStat") return act("trainStat", { stat: v });
  if (f === "relKey") return v && act("teacherRelated", { key: v });
  if (f === "npcRole" || f === "npcRace") { const n = SYS.actor(el.dataset.id); return n && isGM() && SYS.setNpcTag(n, f === "npcRole" ? "role" : "race", v); }
  if (f === "sitPlus") return act("trainSit", { which: "plus", value: v });
  if (f === "sitMinus") return act("trainSit", { which: "minus", value: v });
  if (f.startsWith("cal")) return; /* календарь пишет в черновик по событию input */
  const id = V.pin;
  if (!id) return;
  if (f === "name") return patchPoint(id, (p) => { p.name = v.trim() || "Без названия"; });
  if (f === "trainName") {
    const name = v.trim().replace(/\s+/g, " ").slice(0, 60);
    if (!name) return;
    el.value = "";
    /* поле остаётся в фокусе, чтобы вписать следующее: перерисовываем сразу, не дожидаясь ухода из поля */
    return patchPoint(id, (p) => { const list = p.trainNames ?? []; if (!list.some((x) => x.toLowerCase() === name.toLowerCase())) p.trainNames = [...list, name]; }).then(() => render());
  }
  if (f === "desc") return patchPoint(id, (p) => { p.desc = v; });
  if (f === "district") return patchPoint(id, (p) => { p.district = v; });
  if (f === "link") return patchPoint(id, (p) => { p.link = v || null; });
  if (f === "deckAdd") return v && patchPoint(id, (p) => { p.deck = [...new Set([...(p.deck ?? []), v])]; });
}
/* поля календаря: в черновик, без перерисовки */
function onInput(ev) {
  const el = ev.target.closest?.("[data-f]"), c = V.cal;
  if (!el || !c) return;
  const n = Math.trunc(Number(el.value));
  if (!Number.isFinite(n) || el.value === "") return;
  if (el.dataset.f === "calDay") c.day = clamp(n, 1, 9999);
  else if (el.dataset.f === "calD") c.d = clamp(n, 1, 31);
  else if (el.dataset.f === "calM") c.m = clamp(n, 1, 12);
  else if (el.dataset.f === "calY") c.y = clamp(n, 100, 9999);
}
/* актёр или папка из боковой панели: в колоду точки */
async function onDrop(ev) {
  const zone = ev.target.closest('[data-drop="deck"]');
  if (!zone || !V.pin || !isGM()) return;
  ev.preventDefault();
  let data = null;
  try { data = JSON.parse(ev.dataTransfer.getData("text/plain")); } catch { return; }
  let ids = [];
  if (data?.type === "Actor") { const a = await fromUuid(data.uuid); if (a?.id && game.actors.get(a.id)) ids = [a.id]; }
  if (data?.type === "Folder") { const f = await fromUuid(data.uuid); ids = (f?.contents ?? []).filter((a) => a.documentName === "Actor").map((a) => a.id); }
  if (ids.length) patchPoint(V.pin, (p) => { p.deck = [...new Set([...(p.deck ?? []), ...ids])]; });
}

/* перенос точки в режиме расстановки и постановка новой щелчком по сцене */
let drag = null, boardDown = null;
function clientToPercent(x, y) {
  const c = canvas.canvasCoordinatesFromClient({ x, y }), r = sceneRect();
  return { x: ((c.x - r.x) / r.w) * 100, y: ((c.y - r.y) / r.h) * 100 };
}
function onPinDown(ev) {
  const pin = ev.target.closest(".pin");
  if (!pin || !V.editing || ev.button !== 0) return;
  /* точку можно взять и за подпись: запоминаем, где курсор относительно её якоря, чтобы она не прыгала под курсор */
  const b = pin.getBoundingClientRect();
  drag = { pin, id: pin.dataset.id, x: ev.clientX, y: ev.clientY, ox: ev.clientX - b.left, oy: ev.clientY - b.top, moved: false, pos: null };
  ev.stopPropagation();
  window.addEventListener("pointermove", onPinMove);
  window.addEventListener("pointerup", onPinUp, { once: true });
}
function onPinMove(ev) {
  if (!drag) return;
  if (!drag.moved && Math.hypot(ev.clientX - drag.x, ev.clientY - drag.y) < 4) return;
  drag.moved = true;
  const p = clientToPercent(ev.clientX - drag.ox, ev.clientY - drag.oy), r = sceneRect();
  drag.pos = { x: clamp(p.x, 0, 100), y: clamp(p.y, 0, 100) };
  drag.pin.style.left = `${r.x + (drag.pos.x / 100) * r.w}px`;
  drag.pin.style.top = `${r.y + (drag.pos.y / 100) * r.h}px`;
  drag.pin.classList.add("is-moving");
  drag.pin._moved = true;
}
function onPinUp() {
  window.removeEventListener("pointermove", onPinMove);
  const d = drag;
  drag = null;
  if (!d?.moved || !d.pos) return;
  V.pin = d.id;
  sfx.play("place");
  patchPoint(d.id, (p) => { p.x = +d.pos.x.toFixed(2); p.y = +d.pos.y.toFixed(2); });
}
/* id точки, якорь которой ближе всего к месту щелчка, если он в пределах r пикселей экрана */
function nearestPin(x, y, r) {
  let best = null, dist = r;
  for (const el of pinsEl?.querySelectorAll(".pin") ?? []) {
    const b = el.getBoundingClientRect(), k = Math.hypot(b.left - x, b.top - y);
    if (k <= dist) { dist = k; best = el.dataset.id; }
  }
  return best;
}
function onBoardDown(ev) { boardDown = V.editing && G?.active && ev.button === 0 ? { x: ev.clientX, y: ev.clientY } : null; }
function onBoardUp(ev) {
  const d = boardDown;
  boardDown = null;
  if (!d || !V.editing || !G?.active || Math.hypot(ev.clientX - d.x, ev.clientY - d.y) > 4) return;
  /* щелчок рядом с готовой точкой — это промах по ней, а не новая точка: выбираем её */
  const near = nearestPin(ev.clientX, ev.clientY, 26);
  if (near) { if (V.pin !== near) selectPin(near); return; }
  const p = clientToPercent(ev.clientX, ev.clientY);
  if (p.x >= 0 && p.x <= 100 && p.y >= 0 && p.y <= 100) addPoint(p.x, p.y);
}
/* Escape и стрелки внутри режима не уходят в Foundry */
function onKey(ev) {
  if (!G?.active || !root || root.hidden) return;
  const inside = root.contains(ev.target);
  const inField = ev.target.matches?.("input, textarea, select");
  if (ev.key === "Escape") {
    /* окно Foundry в фокусе: Escape принадлежит ему */
    if (!inside && ev.target.closest?.(".application, .window-app")) return;
    if (inField && inside) { ev.target.blur(); ev.stopPropagation(); ev.preventDefault(); return; }
    let done = true;
    if (V.crop) cropEnd("cancel");
    else if (V.cal) ACT.cal();
    else if (G.turn?.panel && canAct()) act("panel", { kind: null });
    else if (V.editing) setEdit("off");
    else if (V.pin) { V.pin = null; sfx.play("close"); render(); }
    else if (V.select && inside) closeSelect();
    else done = false;
    if (done) { ev.stopPropagation(); ev.preventDefault(); }
    return;
  }
  if (inField || !inside) return;
  if (V.crop) { if (onCropKey(ev)) { ev.preventDefault(); ev.stopPropagation(); } return; }
  if (!$("#oso-select").hidden && (ev.key === "ArrowLeft" || ev.key === "ArrowRight")) {
    const cards = $$(".sel-card"), i = cards.indexOf(document.activeElement);
    const next = cards[clamp(i < 0 ? 0 : i + (ev.key === "ArrowRight" ? 1 : -1), 0, cards.length - 1)];
    next?.focus();
    if (next) selFocus(next.dataset.id);
    ev.preventDefault(); ev.stopPropagation();
  }
}
function bindEvents() {
  root.addEventListener("click", onClick);
  /* карта на столе встречи работает как кнопка: Enter и пробел открывают карточку */
  root.addEventListener("keydown", (ev) => { if ((ev.key === "Enter" || ev.key === " ") && ev.target.matches?.('[role="button"][data-act]')) { ev.preventDefault(); ev.target.click(); } });
  pinsEl.addEventListener("click", onClick);
  root.addEventListener("change", onChange);
  root.addEventListener("input", onInput);
  root.addEventListener("dragover", (ev) => { if (ev.target.closest('[data-drop="deck"]')) ev.preventDefault(); });
  root.addEventListener("drop", onDrop);
  pinsEl.addEventListener("pointerdown", onPinDown);
  pinsEl.addEventListener("pointerover", (ev) => { if (ev.target.closest(".pin") && !ev.relatedTarget?.closest?.(".pin")) sfx.play("pinHover"); });
  const sel = root.querySelector("#oso-select");
  /* Сведения справа показывают персонажа, пока курсор на его портрете или кнопках под ним.
     Курсор ушёл — возвращается общий текст с кнопками («Следующая фаза» и другими).
     Портрет под фокусом клавиатуры держит сведения, портрет после щелчка мышью — нет. */
  const kbCard = () => { const el = document.activeElement; return el?.matches?.(".sel-card:focus-visible") ? el.dataset.id : null; };
  const itemId = (el) => el?.closest?.(".sel-item")?.querySelector(".sel-card")?.dataset.id ?? null;
  sel.addEventListener("pointerover", (ev) => { const id = itemId(ev.target); if (id) selFocus(id); });
  sel.addEventListener("pointerout", (ev) => { if (itemId(ev.target) && !itemId(ev.relatedTarget)) selFocus(kbCard()); });
  sel.addEventListener("pointerleave", () => selFocus(kbCard()));
  sel.addEventListener("focusin", (ev) => { const c = ev.target.closest(".sel-card"); if (c?.matches(":focus-visible")) selFocus(c.dataset.id); });
  sel.addEventListener("focusout", (ev) => { if (ev.target.closest?.(".sel-card") && !itemId(ev.relatedTarget)) selFocus(null); });
  sel.addEventListener("pointerdown", onCropDown);
  sel.addEventListener("wheel", onCropWheel, { passive: false });
  sel.addEventListener("dblclick", (ev) => { if (V.crop && ev.target.closest(".sel-card.is-crop")) { cropSet(CROP_DEF); sfx.play("tab"); } });
  document.addEventListener("keydown", onKey, true);
  document.addEventListener("pointerdown", (ev) => { if (ev.target?.id === "board") onBoardDown(ev); }, true);
  document.addEventListener("pointerup", (ev) => { if (ev.target?.id === "board") onBoardUp(ev); }, true);
  window.addEventListener("resize", () => { if (G?.active) measure(); });
  reducedMq.addEventListener?.("change", refresh);
}

/* =========================================================================
   Хуки Foundry
   ========================================================================= */
let refreshTimer = 0;
/* Перерисовка по событиям мира. Пока мастер печатает в поле режима, ждём: иначе поле сбросится. */
function refreshSoon() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    const el = document.activeElement;
    if (root?.contains(el) && el.matches?.("input, textarea, select")) return refreshSoon();
    refresh();
  }, 60);
}
export function init() {
  ST.bind({ onState: push, toast });
  Hooks.on("canvasReady", () => { V.pin = null; V.district = null; attachPins(); refreshSoon(); });
  Hooks.on("canvasPan", (c, pos) => { attachPins(); pinsEl?.style.setProperty("--k", String(pos?.scale ?? canvas.stage.scale.x)); });
  /* контейнер #hud перерисовывается ядром: возвращаем в него слой точек */
  Hooks.on("renderHeadsUpDisplayContainer", () => { attachPins(); refreshSoon(); });
  Hooks.on("updateScene", (sc, change) => { if (sc.id === scene()?.id && (change.flags?.[NS] || "width" in change || "height" in change)) refreshSoon(); });
  Hooks.on("updateActor", refreshSoon);
  Hooks.on("updateItem", refreshSoon);
  Hooks.on("updateUser", refreshSoon);
  for (const h of ["collapseSidebar", "collapseSceneNavigation", "renderSceneNavigation", "renderHotbar", "renderSceneControls", "renderPlayers"]) Hooks.on(h, () => setTimeout(() => { if (G?.active) measure(); }, 320));
  /* мастер следит, не закрыл ли он диалог в самом Visual Novel Maker */
  setInterval(() => { if (isGM() && game.user.isActiveGM && G?.active && G.turn?.vn && !SYS.vnActive()) act("vnSync"); }, 1500);
  push(ST.state());
}
