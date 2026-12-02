/* ============================================================================
   turnBrief.js — «Сводка хода» под врезкой «Ваш ход».
   Одна панель: что есть на этот ход, что вернулось к ходу, что сработает в конце
   хода (урон и стресс от дебаффов, итог по ХП) и что стоит учесть (МУ у предела,
   стадии дебаффов, перезарядки). Через несколько секунд панель сворачивается в
   кнопку «Сводка» над декой HUD и открывается по клику, уже с живыми данными.

   Механику не меняет: числа берутся из тех же мест, что используют правила.
   - действия хода и перезарядки обменов — core/action-economy.js;
   - перезарядки навыков — флаг Order.skillCooldowns (skills/OrderSkillCooldown.js);
   - запомненный уворот — combat/OrderDodgeState.js;
   - урон и стресс в конце хода — OrderCombat.END_TURN_* (documents/OrderCombat.js);
   - тексты стадий — module/debuffs.json.
   Сброс хода (действия, перезарядки, уворот) пишется асинхронно, поэтому то, что
   «вернулось», читается синхронно в самом начале хука updateCombat, до сброса.
   Шансов и процентов сводка не показывает.
   ============================================================================ */
import { ActionEconomy as AE } from "../../core/action-economy.js";
import { getStoredDodgeState } from "../../combat/OrderDodgeState.js";
import { F, loadDebuffs } from "./OrderTokenHudAdapter.js";
import { OrderSfx } from "../OrderSfx.js";

const PANEL = "oth-brief";
const SHOW_MS = 9000;      // сколько панель висит после врезки (пауза при наведении и фокусе)
const ENTER_DELAY = 420;   // первая проверка: врезка «Ваш ход» к этому времени уже на экране
const CUTIN_WAIT = 2600;   // дольше врезку не ждём (обычно она уходит через 1,4–1,75 с)
const DMG_ICON = { Burning: "flame", Poisoned: "vial", Bleeding: "drop" };
const FALLBACK = {
  dmg: { Poisoned: { 1: 10, 2: 20, 3: 30 }, Bleeding: { 1: 10, 2: 20, 3: 30 }, Burning: { 1: 15, 2: 30, 3: 50 } },
  stress: { Fear: { 1: 5, 2: 10, 3: 15 } },
  labels: { Poisoned: "Отравление", Bleeding: "Кровотечение", Burning: "Горение", Fear: "Страх" }
};

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const ROMAN = ["", "I", "II", "III"];
const calm = () => { try { return matchMedia("(prefers-reduced-motion: reduce)").matches || document.body.classList.contains("order-no-animations"); } catch { return false; } };
const sfx = (n, a) => { try { OrderSfx.play(n, a); } catch { /* звук не ломает HUD */ } };
const ico = (n, cls = "") => `<svg class="oth-ic ${cls}" aria-hidden="true" focusable="false"><use href="#oth-i-${n}"/></svg>`;
const plural = (n, one, few, many) => {
  const a = Math.abs(n) % 100, b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b === 1) return one;
  return b >= 2 && b <= 4 ? few : many;
};
const turnKey = (combat) => (combat ? `${combat.id}:${num(combat.round)}:${num(combat.turn)}` : "");

/* состояние: последняя сводка и открытая панель */
const B = { brief: null, pending: false, el: null, mode: null, timer: 0, left: 0, last: 0, hover: false, onDoc: null, onKey: null };

/* ------------------------------------------------------------------ данные */

function endTurnTables() {
  const C = CONFIG?.Combat?.documentClass ?? {};
  return {
    dmg: C.END_TURN_DAMAGE_BY_DEBUFF ?? FALLBACK.dmg,
    stress: C.END_TURN_STRESS_BY_DEBUFF ?? FALLBACK.stress,
    labels: C.DEBUFF_LABELS ?? FALLBACK.labels
  };
}

/* стадия — как OrderCombat._getDebuffStage: первый эффект с этим debuffKey */
function stageOf(actor, key) {
  const ef = [...(actor?.effects ?? [])].find((e) => e?.getFlag?.("Order", "debuffKey") === key);
  return Math.max(0, Math.min(3, num(ef?.getFlag?.("Order", "stateKey"))));
}

/** Что сработает в конце хода: те же таблицы, что OrderCombat применяет при смене хода. */
function endOfTurn(actor) {
  const T = endTurnTables();
  const rows = [];
  let dmg = 0, stress = 0;
  for (const [key, byStage] of Object.entries(T.dmg)) {
    const s = stageOf(actor, key), v = num(byStage?.[s]);
    if (!v) continue;
    dmg += v;
    rows.push({ ic: DMG_ICON[key] ?? "drop", text: `${T.labels[key] ?? key} ${ROMAN[s] ?? s}`, v: `−${v} ХП`, tone: "neg" });
  }
  for (const [key, byStage] of Object.entries(T.stress)) {
    const s = stageOf(actor, key), v = num(byStage?.[s]);
    if (!v) continue;
    stress += v;
    rows.push({ ic: "pulse", text: `${T.labels[key] ?? key} ${ROMAN[s] ?? s}`, v: `+${v} стресса`, tone: "warn" });
  }
  const sys = actor?.system ?? {};
  const hp = { cur: num(sys.Health?.value), max: num(sys.Health?.max), astral: !!sys.AstralHealth?.active };
  hp.next = Math.max(0, hp.cur - dmg);
  const st = { cur: num(sys.Stress?.value), max: num(sys.Stress?.max, 100) };
  st.next = st.max > 0 ? Math.min(st.max, st.cur + stress) : st.cur + stress;
  return { rows, dmg, stress, hp, st };
}

/** Что вернулось к ходу и что сбросилось. Только в начале хода: читает состояние до сброса. */
function cameBack(actor, combat) {
  const out = [], reset = [];
  const round = num(combat?.round);
  try {
    const st = AE.readState(actor);
    for (const k of ["hyperSpeed", "hyperShot"]) {
      if (num(st?.cd?.[k]) === 1) out.push({ ic: "swap", text: `${AE.CONVERSIONS[k]?.label ?? k}: перезарядка прошла`, v: "снова можно" });
    }
  } catch { /* учёт действий выключен */ }
  try {
    const all = actor.getFlag("Order", "skillCooldowns") || {};
    for (const [id, e] of Object.entries(all)) {
      if (!e || e.combatId !== combat?.id || num(e.availableFromRound) !== round) continue;
      const it = actor.items?.get?.(id);
      if (it) out.push({ ic: "hourglass", text: `«${it.name}»: перезарядка прошла`, v: "готов" });
    }
  } catch { /* флагов нет */ }
  try {
    const token = combat?.combatant?.token ?? null;
    const d = getStoredDodgeState({ actor, token });
    if (d) reset.push({ ic: "ex-agile", text: `Уворот ${d.total} больше не действует: следующий бросаешь заново` });
  } catch { /* уворота нет */ }
  return { back: out, reset };
}

/** Что учесть: МУ у предела, стадии дебаффов (кроме урона в конце хода), перезарядки. */
function notes(actor, combat) {
  const out = [];
  const sys = actor?.system ?? {};
  const hasSpells = [...(actor?.items ?? [])].some((i) => i?.type === "Spell");
  const mf = { v: num(sys.ManaFatigue?.value), max: num(sys.ManaFatigue?.max) };
  if (hasSpells && mf.max > 0) {
    const free = mf.max - mf.v;
    if (free <= 0) out.push({ ic: "drop", text: `МУ на пределе (${mf.v} из ${mf.max}): любое заклинание с ценой в МУ даст магическую усталость`, tone: "warn" });
    else if (free <= 2) out.push({ ic: "drop", text: `МУ ${mf.v} из ${mf.max}: заклинание дороже ${free} МУ даст магическую усталость` });
  }
  const T = endTurnTables();
  const db = F.debuffs ?? {};
  const seen = new Set();
  for (const ef of actor?.effects ?? []) {
    const key = ef?.getFlag?.("Order", "debuffKey");
    if (!key || seen.has(key) || ef.disabled || ef.isSuppressed) continue;
    seen.add(key);
    if (key in T.dmg) continue; // уже в «В конце хода»
    const s = Math.max(0, Math.min(3, num(ef.getFlag("Order", "stateKey"))));
    if (!s) continue;
    const text = db?.[key]?.states?.[String(s)];
    const name = db?.[key]?.name ?? T.labels[key] ?? ef.name ?? key;
    out.push({ ic: "alert", text: text ? `${name} ${ROMAN[s] ?? s}: ${text}` : `${name} ${ROMAN[s] ?? s}`, tone: key === "Stunned" ? "warn" : "" });
  }
  try {
    const round = num(combat?.round);
    const all = actor.getFlag("Order", "skillCooldowns") || {};
    const list = [];
    for (const [id, e] of Object.entries(all)) {
      if (!e || e.combatId !== combat?.id || num(e.availableFromRound) <= round) continue;
      const it = actor.items?.get?.(id);
      if (it) list.push({ name: it.name, n: num(e.availableFromRound) - round });
    }
    list.sort((a, b) => a.n - b.n);
    for (const c of list.slice(0, 3)) out.push({ ic: "hourglass", text: `«${c.name}»: перезарядка`, v: `ещё ${c.n} ${plural(c.n, "раунд", "раунда", "раундов")}` });
    if (list.length > 3) out.push({ ic: "hourglass", text: `Ещё на перезарядке: ${list.length - 3}` });
  } catch { /* флагов нет */ }
  return out;
}

/** Пулы на ход: свежий ход (без полученного обменом), с учётом Оглушения. */
function poolsFresh(actor) {
  try {
    const stun = AE.stunLevel(actor);
    const max = AE.maxima(actor, { gained: { bonus: 0, arcaneMain: 0, hyperShot: 0 } }, stun);
    return { pools: AE.POOL_KEYS.filter((k) => max[k] > 0).map((k) => ({ label: AE.POOLS[k].label, n: max[k] })), speed: AE.speedOf(actor), stun };
  } catch { return { pools: [], speed: 0, stun: 0 }; }
}
function poolsLive(actor) {
  try {
    const s = AE.snapshot(actor);
    return { pools: AE.POOL_KEYS.filter((k) => s.max[k] > 0).map((k) => ({ label: AE.POOLS[k].label, n: s.left[k], of: s.max[k] })), speed: s.move?.speed ?? 0, stun: s.stun };
  } catch { return { pools: [], speed: 0, stun: 0 }; }
}

/**
 * Собрать сводку. Вызывать синхронно в начале updateCombat, до любых await.
 * @returns {object|null} null — если нечего сказать сверх того, что уже видно на HUD
 */
export function collectTurnBrief(actor, combat) {
  if (!actor || !combat) return null;
  loadDebuffs();
  const brief = {
    actorId: actor.id, name: actor.name, key: turnKey(combat), round: num(combat.round) || 1,
    ...cameBack(actor, combat)
  };
  const end = endOfTurn(actor);
  const ns = notes(actor, combat);
  brief.news = brief.back.length + brief.reset.length + end.rows.length + ns.length;
  return brief;
}

/** Сводка для показанного бойца и текущего хода (для кнопки на HUD). */
export function briefFor(actor) {
  const b = B.brief;
  const c = game.combat;
  if (!b || !actor || b.actorId !== actor.id || !c?.started || b.key !== turnKey(c)) return null;
  return b;
}

/* ------------------------------------------------------------------ разметка */

function rowHTML(r) {
  return `<div class="oth-brief-li${r.tone ? ` is-${r.tone}` : ""}">${ico(r.ic)}<span>${esc(r.text)}</span>${r.v ? `<b>${esc(r.v)}</b>` : "<b></b>"}</div>`;
}
/* полоса «было → станет»: штриховка — то, что уйдёт (ХП) или добавится (стресс) */
function barHTML(cur, next, max, label, cls = "") {
  const p = (v) => (max > 0 ? Math.max(0, Math.min(100, (v / max) * 100)) : 0).toFixed(1);
  const back = Math.max(cur, next), front = Math.min(cur, next);
  return `<div class="oth-brief-hp${cls ? ` ${cls}` : ""}"><span class="oth-brief-bar" aria-hidden="true"><i class="is-delta" style="width:${p(back)}%"></i><i style="width:${p(front)}%"></i></span><span class="oth-brief-hpv">${esc(label)} <b>${cur} → ${next}</b> / ${max}</span></div>`;
}
const groupHTML = (g, i) => `<div class="oth-brief-g${g.cls ? ` ${g.cls}` : ""}" style="--i:${i}"><h3>${g.h}</h3>${g.body}</div>`;
/* примерный вес группы в строках: по нему длинная сводка делится на две колонки */
const rowsWeight = (rows) => rows.reduce((s, r) => s + (String(r.text ?? "").length > 46 ? 2 : 1), 0);
/** Короткая сводка — одна колонка; длинная — две, группы идут по порядку слева направо. */
function columns(groups) {
  const W = groups.reduce((s, g) => s + g.w, 0);
  if (groups.length < 3 || W <= 8) return [groups];
  let acc = 0, i = 0;
  while (i < groups.length - 1 && acc + groups[i].w / 2 <= W / 2) acc += groups[i++].w;
  i = Math.max(1, i);
  return [groups.slice(0, i), groups.slice(i)];
}

function panelHTML(actor, combat, mode) {
  const b = B.brief;
  const live = mode === "live";
  const P = live ? poolsLive(actor) : poolsFresh(actor);
  const end = endOfTurn(actor);
  const ns = [...(b?.reset ?? []), ...notes(actor, combat)];
  const back = b?.back ?? [];
  const groups = [];

  const chips = P.pools.map((p) => `<span class="oth-brief-chip${live && !p.n ? " is-out" : ""}">${esc(p.label)} <b>${live ? `${p.n}/${p.of}` : p.n}</b></span>`).join("")
    + (P.speed ? `<span class="oth-brief-chip">${ico("run")}${P.speed} кл. за Бонусное</span>` : "");
  groups.push({ w: 2.3, h: live ? "Осталось на ход" : "На этот ход", body: `<div class="oth-brief-chips">${chips || `<span class="oth-brief-chip is-out">Действий нет</span>`}</div>` });
  if (back.length) groups.push({ w: 0.8 + rowsWeight(back), cls: "is-back", h: "Вернулось", body: back.map(rowHTML).join("") });
  if (end.rows.length) {
    let body = end.rows.map(rowHTML).join("");
    let w = 0.8 + rowsWeight(end.rows);
    if (end.dmg && end.hp.max > 0) { body += barHTML(end.hp.cur, end.hp.next, end.hp.max, end.hp.astral ? "Астрал" : "ХП"); w += 1.3; }
    if (end.dmg && end.hp.next <= 0) { body += rowHTML({ ic: "alert", text: end.hp.astral ? "Астральное здоровье дойдёт до 0" : "ХП дойдут до 0", tone: "neg" }); w += 1; }
    if (end.stress && end.st.max > 0) { body += barHTML(end.st.cur, end.st.next, end.st.max, "Стресс", "is-stress"); w += 1.3; }
    groups.push({ w, cls: "is-warn", h: "В конце хода <small>сквозь броню</small>", body });
  }
  if (ns.length) groups.push({ w: 0.8 + rowsWeight(ns), h: "Учти", body: ns.map(rowHTML).join("") });

  let n = 0;
  const cols = columns(groups);
  const colsHTML = cols.map((c) => `<div class="oth-brief-col">${c.map((g) => groupHTML(g, n++)).join("")}</div>`).join("");
  return `<header class="oth-brief-h"><span class="oth-brief-t">${ico("brief")}Сводка хода</span><span class="oth-brief-sub">Раунд ${num(combat?.round) || b?.round || 1}</span>`
    + `<button type="button" class="oth-brief-x" aria-label="${live ? "Закрыть сводку" : "Свернуть сводку в кнопку на HUD"}">${ico(live ? "x" : "back")}</button></header>`
    + `<div class="oth-brief-body"><div class="oth-brief-cols${cols.length > 1 ? "" : " is-one"}">${colsHTML}</div></div>`
    + (live ? "" : `<div class="oth-brief-timer" aria-hidden="true"><i></i></div>`);
}

/* ------------------------------------------------------------------ панель */

function chipEl() { return document.querySelector("#order-token-hud:not(.is-hidden) .oth-brief-btn:not([hidden])"); }

function stopTimer() { clearInterval(B.timer); B.timer = 0; }
function unbindOutside() {
  if (B.onDoc) document.removeEventListener("pointerdown", B.onDoc, true);
  if (B.onKey) document.removeEventListener("keydown", B.onKey, true);
  B.onDoc = B.onKey = null;
}

/** Убрать панель. collapse — улететь в кнопку на HUD; quick — по клику игрока, быстрее, чем по таймеру. */
export function closeBrief({ collapse = false, instant = false, quick = false } = {}) {
  const el = B.el;
  stopTimer(); unbindOutside();
  B.el = null; B.mode = null;
  const btn = document.querySelector("#order-token-hud .oth-brief-btn");
  btn?.setAttribute("aria-expanded", "false");
  const chip = chipEl();
  // кнопка ждёт панель, только если панели есть куда свернуться
  if (!collapse || !chip || !el?.isConnected) btn?.classList.remove("is-waiting");
  if (!el?.isConnected) return;
  if (instant || calm() || !el.animate) {
    el.classList.add("is-out");
    setTimeout(() => el.remove(), instant ? 0 : 180);
    if (collapse && chip) arrive(chip);
    return;
  }
  if (collapse && chip) {
    const a = el.getBoundingClientRect(), c = chip.getBoundingClientRect();
    const dx = c.left + c.width / 2 - (a.left + a.width / 2), dy = c.top + c.height / 2 - (a.top + a.height / 2);
    const anim = el.animate([
      { transform: "none", opacity: 1, filter: "none" },
      { transform: `translate(${dx * 0.35}px, ${dy * 0.35}px) scale(0.7) skewX(-6deg)`, opacity: 0.85, offset: 0.4 },
      { transform: `translate(${dx}px, ${dy}px) scale(0.08) skewX(-12deg)`, opacity: 0, filter: "blur(2px)" }
    ], { duration: quick ? 320 : 460, easing: "cubic-bezier(0.55, 0, 0.75, 0.2)", fill: "forwards" });
    anim.onfinish = () => { el.remove(); arrive(chip); };
    return;
  }
  el.classList.add("is-out");
  setTimeout(() => el.remove(), 200);
}

function arrive(chip) {
  sfx("dropLow");
  chip.classList.remove("is-waiting", "is-arrive"); void chip.offsetWidth; chip.classList.add("is-arrive");
  setTimeout(() => chip.classList.remove("is-arrive"), 700);
}

function mount(actor, combat, mode) {
  document.getElementById(PANEL)?.remove();
  stopTimer(); unbindOutside();
  const el = document.createElement("section");
  el.id = PANEL;
  el.className = `oth-surface oth-brief is-${mode}${calm() ? " is-calm" : ""}`;
  try { el.dataset.scheme = localStorage.getItem("osx-scheme") ?? "order"; } catch { el.dataset.scheme = "order"; }
  el.setAttribute("role", mode === "live" ? "dialog" : "region");
  el.setAttribute("aria-label", "Сводка хода");
  el.innerHTML = panelHTML(actor, combat, mode);
  document.body.appendChild(el);
  B.el = el; B.mode = mode;
  el.querySelector(".oth-brief-x")?.addEventListener("click", (e) => { e.preventDefault(); closeBrief({ collapse: mode === "start", quick: true }); if (mode === "live") sfx("wipeLow"); });
  return el;
}

/** Панель начала хода: там, где была полоса «Ваш ход», но не ниже рельса над декой HUD. */
function placeStart(el) {
  const up = document.querySelector("#order-token-hud:not(.is-hidden) .oth-upper")?.getBoundingClientRect();
  const hb = document.getElementById("hotbar")?.getBoundingClientRect();
  // 44 px — рельс особых действий и кнопка «Сводка» над декой
  const floor = Math.round(up?.height ? up.top - 44 : hb?.height ? hb.top - 12 : innerHeight - 12);
  el.style.maxHeight = "none";
  const h = el.offsetHeight;
  const want = Math.round(innerHeight * 0.3 - 24);
  const top = h <= floor - 12 ? Math.max(12, Math.min(want, floor - h)) : 12;
  el.style.top = `${top}px`;
  el.style.maxHeight = `${Math.max(160, floor - top)}px`;
}

/** Показать сводку под врезкой «Ваш ход»; через SHOW_MS она свернётся в кнопку на HUD. */
export function showTurnBrief(actor, combat, brief) {
  if (!actor || !brief) return;
  B.brief = brief;
  if (!brief.news) return; // сказать нечего — кнопка на HUD остаётся
  B.pending = true; // кнопка на HUD ждёт панель уже сейчас, до её выхода
  const t0 = performance.now();
  // панель выходит, когда полоса «Ваш ход» уходит: один акцент за раз, и панель встаёт на её место
  const tryMount = () => {
    if (B.brief !== brief) return; // ход уже сменился
    const cut = document.getElementById("oth-cutin");
    if (cut && !cut.classList.contains("is-out") && performance.now() - t0 < CUTIN_WAIT) { setTimeout(tryMount, 60); return; }
    B.pending = false;
    if (briefFor(actor) !== brief) return;
    const el = mount(actor, combat, "start");
    placeStart(el);
    document.querySelector("#order-token-hud .oth-brief-btn")?.classList.add("is-waiting");
    el.addEventListener("pointerenter", () => { B.hover = true; el.classList.add("is-paused"); });
    el.addEventListener("pointerleave", () => { B.hover = false; el.classList.toggle("is-paused", el.contains(document.activeElement)); });
    el.addEventListener("focusin", () => el.classList.add("is-paused"));
    el.addEventListener("focusout", () => { if (!B.hover) el.classList.remove("is-paused"); });
    B.left = SHOW_MS; B.last = performance.now();
    const bar = el.querySelector(".oth-brief-timer i");
    B.timer = setInterval(() => {
      const now = performance.now(), dt = now - B.last;
      B.last = now;
      if (!el.isConnected) { stopTimer(); return; }
      if (el.classList.contains("is-paused")) return;
      B.left -= dt;
      if (bar) bar.style.transform = `scaleX(${Math.max(0, B.left / SHOW_MS).toFixed(3)})`;
      if (B.left <= 0) closeBrief({ collapse: true });
    }, 100);
  };
  setTimeout(tryMount, ENTER_DELAY);
}

/** Кнопка «Сводка» на HUD: открыть с живыми данными над кнопкой или закрыть. */
export function toggleBrief(actor, anchor) {
  if (B.el && B.mode === "live") { closeBrief(); sfx("wipeLow"); return; }
  if (B.el) closeBrief({ instant: true });
  if (!briefFor(actor)) return;
  const el = mount(actor, game.combat, "live");
  const r = anchor?.getBoundingClientRect?.();
  if (r?.width) {
    el.style.left = "auto"; el.style.top = "auto"; el.style.marginLeft = "0";
    el.style.right = `${Math.max(8, Math.round(innerWidth - r.right))}px`;
    el.style.bottom = `${Math.round(innerHeight - r.top + 8)}px`;
    el.style.maxHeight = `${Math.max(160, Math.round(r.top - 24))}px`;
  }
  anchor?.setAttribute("aria-expanded", "true");
  // фокус в панель: с клавиатуры дальше Tab и Esc; после клика мышью кольцо фокуса не рисуется
  el.querySelector(".oth-brief-x")?.focus({ preventScroll: true });
  sfx("popupLow");
  // клик мимо и Esc закрывают; клик по самой кнопке обрабатывает HUD
  B.onDoc = (e) => { if (!el.contains(e.target) && !e.target.closest?.(".oth-brief-btn")) closeBrief(); };
  B.onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); closeBrief(); anchor?.focus?.(); } };
  document.addEventListener("pointerdown", B.onDoc, true);
  document.addEventListener("keydown", B.onKey, true);
}

/** Живая панель следит за бойцом: урон, дебаффы и действия меняются по ходу. */
export function refreshBrief(actor) {
  if (!B.el || B.mode !== "live" || !actor || B.brief?.actorId !== actor.id) return;
  const body = B.el.querySelector(".oth-brief-body");
  const tmp = document.createElement("div");
  tmp.innerHTML = panelHTML(actor, game.combat, "live");
  const next = tmp.querySelector(".oth-brief-body");
  if (body && next && body.innerHTML !== next.innerHTML) { body.innerHTML = next.innerHTML; body.classList.add("is-static"); }
}

/** Ход сменился или бой закончился: панель и кнопка больше не про этот ход. */
export function dropStaleBrief() {
  const c = game.combat;
  if (B.brief && (!c?.started || B.brief.key !== turnKey(c))) {
    if (B.el) closeBrief({ instant: true });
    B.brief = null; B.pending = false;
  }
}

/** Панель начала хода ещё на экране: кнопка на HUD ждёт, пока панель в неё свернётся. */
export const briefStartOpen = () => B.pending || (!!B.el?.isConnected && B.mode === "start");
/** Открыта ли живая панель (по кнопке «Сводка»). */
export const briefLiveOpen = () => !!B.el?.isConnected && B.mode === "live";
/** Закрыть живую панель: HUD скрыли (сразу) или Esc (с уходом). */
export function closeLiveBrief({ instant = true } = {}) { if (B.el && B.mode === "live") closeBrief({ instant }); }

/** Значок для кнопки на HUD: есть ли урон в конце хода. */
export function briefHasDamage(actor) {
  try { return endOfTurn(actor).rows.length > 0; } catch { return false; }
}
