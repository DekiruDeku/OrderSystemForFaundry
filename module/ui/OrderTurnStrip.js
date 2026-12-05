/* ============================================================================
   OrderTurnStrip.js — лента хода: кто ходит, кто ждёт, кто уже ходил.

   Заменяет окно «Передать инициативу» со списком имён. Лента видна всем:
   - ГМ передаёт ход кликом по портрету того, кто ещё не ходил;
   - игрок кликом по своему портрету ставит метку «Готов» (ГМ её видит);
   - когда ГМ жмёт «Следующий ход» в трекере, лента ждёт его выбора.

   Данные — только из боя, своего лента не считает:
   - состояние команд: флаг боя flags.Order.teamInitiative (documents/OrderCombat.js):
     acted — кто сходил, turnOf — чей ход идёт, choosing — из кого сейчас выбирает ГМ;
   - метка «Готов»: флаг участника боя flags.Order.turnReady = номер раунда. Игрок пишет
     его сам: владельцу участника ядро разрешает менять flags (BaseCombatant.#canUpdate).
   Порядок хода по-прежнему решает ГМ; запись хода делает OrderCombat на клиенте ГМа.

   Плашки живут между отрисовками (обновляются по ключу участника), поэтому смена
   состояния идёт CSS-переходом, а не перерисовкой. Стили: styles/order-turn-strip.css.
   Токены цвета — как у HUD (.oth-surface), плашка «ходит» — в цвете игрока.
   ============================================================================ */
import { OrderSfx } from "./OrderSfx.js";

const ID = "order-turn-strip";
const SYS = "Order";
const STATE_FLAG = "teamInitiative";
const READY_FLAG = "turnReady";
const SETTING = "turnStrip";
const STATE_LABEL = { now: "ходит", wait: "ждёт", done: "ходил", out: "выбыл" };
const TEAM_LABEL = { players: "Отряд", enemies: "Враги" };
const TEAM_SHOW = { players: "Показать отряд", enemies: "Показать врагов" };
const TEAM_HIDE = { players: "Скрыть отряд", enemies: "Скрыть врагов" };

const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const calm = () => { try { return matchMedia("(prefers-reduced-motion: reduce)").matches || document.body.classList.contains("order-no-animations"); } catch { return false; } };
const sfx = (n, a) => { try { OrderSfx.play(n, a); } catch { /* звук не ломает ленту */ } };
const isGM = () => !!globalThis.game?.user?.isGM;

/* состояние ленты на этом клиенте */
const S = {
  el: null,          // корень ленты
  pick: null,        // ожидание выбора ГМа: { combatId, ids:Set, resolve }
  peek: null,        // ГМ смотрит другую команду: "players" | "enemies" | null
  sig: "",           // подпись последней отрисовки: одинаковое состояние не трогает DOM
  nowId: undefined,  // чей ход был в прошлой отрисовке (для звука и вспышки)
  combatId: null,
  busy: false        // идёт передача хода по клику: второй клик ждёт
};

/* ------------------------------------------------------------------ данные */

function enabled() {
  try { return game.settings.get(SYS, SETTING) !== false; } catch { return true; }
}

/** Бой, который показывает лента: начатый бой текущей сцены. */
function activeCombat() {
  const c = globalThis.game?.combat;
  return c?.started && c.combatants?.size ? c : null;
}

function teamOf(combat, c) {
  try { return combat._getTeamKey(c); } catch { return c?.actor?.hasPlayerOwner ? "players" : "enemies"; }
}

/** Кому можно передать ход прямо сейчас (те же правила, что в OrderCombat.nextTurn). */
function candidates(combat) {
  try { return combat.osPreviewCandidates?.() ?? { team: null, ids: [] }; } catch { return { team: null, ids: [] }; }
}

function portrait(c) {
  return c?.actor?.img || c?.img || c?.token?.texture?.src || "icons/svg/mystery-man.svg";
}

/** Всё, что нужно для отрисовки. */
function collect(combat) {
  const st = combat.getFlag(SYS, STATE_FLAG) ?? {};
  const acted = {
    players: new Set(Array.isArray(st.acted?.players) ? st.acted.players : []),
    enemies: new Set(Array.isArray(st.acted?.enemies) ? st.acted.enemies : [])
  };
  const round = num(combat.round);
  const choosing = Array.isArray(st.choosing?.ids) && st.choosing.ids.length ? st.choosing : null;
  // бой начат до обновления системы — флага turnOf ещё нет: берём текущего участника
  const turnOf = "turnOf" in st ? (st.turnOf ?? null) : (choosing ? null : combat.combatant?.id ?? null);
  const gm = isGM();
  const cand = gm ? candidates(combat) : { team: null, ids: [] };
  const candIds = new Set(cand.ids ?? []);

  const rows = [];
  for (const c of combat.combatants) {
    const team = teamOf(combat, c);
    if (!gm && (team !== "players" || c.hidden)) continue;
    const state = c.id === turnOf ? "now" : acted[team].has(c.id) ? "done" : c.isDefeated ? "out" : "wait";
    const ready = state === "wait" && round > 0 && num(c.getFlag?.(SYS, READY_FLAG)) === round;
    rows.push({
      id: c.id, team, state, ready,
      name: c.name ?? c.actor?.name ?? "—",
      img: portrait(c),
      mine: !gm && !!c.isOwner,
      cand: gm && candIds.has(c.id) && state !== "now"
    });
  }

  const turnTeam = turnOf && combat.combatants.get(turnOf) ? teamOf(combat, combat.combatants.get(turnOf)) : null;
  const activeTeam = choosing?.team ?? turnTeam ?? st.activeTeam ?? st.firstTeam ?? "players";
  return { rows, round, activeTeam, choosing: !!choosing, turnOf, gm, candTeam: cand.team ?? null, newRound: !!cand.newRound };
}

/* ------------------------------------------------------------------ отрисовка */

function mountPoint() {
  return document.getElementById("ui-top") ?? document.body;
}

function ensureEl() {
  if (S.el?.isConnected) return S.el;
  const el = document.createElement("section");
  el.id = ID;
  el.className = "oth-surface order-turn-strip";
  el.setAttribute("aria-label", "Лента хода");
  try { el.dataset.scheme = localStorage.getItem("osx-scheme") ?? "order"; } catch { el.dataset.scheme = "order"; }
  el.innerHTML = `<div class="ots-bar">`
    + `<div class="ots-head"><span class="ots-round"></span>`
    + `<button type="button" class="ots-swap" data-act="peek" hidden></button></div>`
    + `<div class="ots-lines"></div>`
    + `<div class="ots-hint" role="status" hidden><span class="ots-hint-t"></span>`
    + `<button type="button" class="ots-auto" data-act="auto" title="Не выбирать: ход получит первый по инициативе из тех, кто ещё не ходил" hidden>по порядку</button></div>`
    + `</div>`;
  el.addEventListener("click", onClick);
  mountPoint().appendChild(el);
  S.el = el;
  // появление: один раз на бой
  if (!calm()) { el.classList.add("is-enter"); setTimeout(() => el.classList.remove("is-enter"), 1000); }
  return el;
}

/** Сорвать ожидание выбора: false — «ничего не делать» (не путать с null — «по порядку»). */
function abortPick() {
  const p = S.pick;
  if (!p) return;
  S.pick = null;
  try { p.resolve(false); } catch { /* */ }
}

function unmount() {
  abortPick();
  S.el?.remove();
  S.el = null; S.sig = ""; S.nowId = undefined; S.peek = null; S.combatId = null;
}

function tipOf(r) {
  if (r.cand) return `${r.name}: передать ход`;
  if (r.mine && r.state === "wait") return r.ready ? `${r.name}: снять метку «Готов»` : `${r.name}: отметить «Готов»`;
  return `${r.name}: ${STATE_LABEL[r.state]}`;
}

/** Плашка участника: создаётся один раз, дальше только обновляется. */
function syncPlate(row, r, i) {
  let b = S.el.querySelector(`.ots-who[data-id="${CSS.escape(r.id)}"]`);
  if (!b) {
    b = document.createElement("button");
    b.type = "button";
    b.dataset.id = r.id;
    b.innerHTML = `<span class="ots-ready" aria-hidden="true">готов</span><span class="ots-ph"><img alt="" loading="lazy"></span><span class="ots-nm"></span><span class="ots-st"></span>`;
  }
  const act = r.cand ? "pass" : (r.mine && r.state === "wait") ? "ready" : "";
  const cls = ["ots-who", `is-${r.state}`, r.ready ? "is-ready" : "", r.cand ? "is-cand" : "", r.mine ? "is-mine" : "", act ? "is-act" : ""].filter(Boolean).join(" ");
  // служебные классы анимации (is-arrive) переживают обновление
  b.className = b.classList.contains("is-arrive") ? `${cls} is-arrive` : cls;
  b.dataset.act = act;
  b.tabIndex = act ? 0 : -1;
  b.setAttribute("aria-disabled", act ? "false" : "true");
  const tip = tipOf(r);
  if (b.title !== tip) { b.title = tip; b.setAttribute("aria-label", tip); }
  b.style.setProperty("--i", String(i));
  const img = b.querySelector("img");
  if (img.getAttribute("src") !== r.img) img.setAttribute("src", r.img);
  const nm = b.querySelector(".ots-nm");
  if (nm.textContent !== r.name) nm.textContent = r.name;
  const st = b.querySelector(".ots-st");
  if (st.textContent !== STATE_LABEL[r.state]) st.textContent = STATE_LABEL[r.state];
  // порядок в ленте — порядок участников боя
  if (row.children[i] !== b) row.insertBefore(b, row.children[i] ?? null);
  return b;
}

/** Перерисовать ленту по текущему бою. */
export function render() {
  const combat = enabled() ? activeCombat() : null;
  if (!combat) { unmount(); return; }
  if (S.combatId && S.combatId !== combat.id) unmount();
  S.combatId = combat.id;

  const v = collect(combat);
  if (!v.rows.length) { unmount(); return; }
  // ожидание выбора относится к конкретному бою
  if (S.pick && S.pick.combatId !== combat.id) abortPick();
  // Какие команды показать. Игрок видит только отряд. ГМ видит команду, чей ход идёт,
  // а когда ход переходит к другой команде (или начинается новый раунд) — ещё и тех,
  // из кого выбирать следующего. Кнопка в шапке показывает вторую команду по желанию.
  const picking = v.gm && !!S.pick;
  const otherOf = (t) => (t === "players" ? "enemies" : "players");
  const has = (t) => v.rows.some((r) => r.team === t);
  let teams = ["players"];
  let swapTeam = null, swapHide = false;
  if (v.gm) {
    const primary = v.activeTeam;
    teams = [primary];
    if (v.candTeam && v.candTeam !== primary && has(v.candTeam)) teams.push(v.candTeam);
    const peeked = !!S.peek && !teams.includes(S.peek) && has(S.peek);
    if (peeked) teams.push(S.peek);
    teams = teams.filter(has);
    if (!teams.length) teams = [has("players") ? "players" : "enemies"];
    const hidden = otherOf(teams[0]);
    if (teams.length === 1 && has(hidden)) swapTeam = hidden;
    else if (peeked) { swapTeam = S.peek; swapHide = true; }
  }

  let hint = "";
  if (picking) hint = "Кому передать ход?";
  else if (v.gm && v.choosing) hint = "Ход никому не передан: кликни по портрету";
  else if (v.gm && v.newRound) hint = "Последний ход раунда. Кликни, кто начнёт следующий";
  else if (!v.gm && v.choosing) hint = "ГМ выбирает, кто ходит";
  else if (!v.gm && v.activeTeam === "enemies") hint = "Ход врагов";

  const shown = v.rows.filter((r) => teams.includes(r.team));
  const sig = JSON.stringify([combat.id, v.round, teams, swapTeam, swapHide, picking, hint, shown.map((r) => [r.id, r.state, r.ready, r.cand, r.mine, r.name, r.img])]);
  const el = ensureEl();
  if (sig === S.sig) return;
  S.sig = sig;

  el.querySelector(".ots-bar").classList.toggle("is-picking", picking);
  el.querySelector(".ots-round").textContent = `Раунд ${v.round || 1}`;
  const swap = el.querySelector(".ots-swap");
  swap.hidden = !swapTeam;
  if (swapTeam) {
    swap.dataset.team = swapTeam;
    swap.textContent = (swapHide ? TEAM_HIDE : TEAM_SHOW)[swapTeam];
    swap.setAttribute("aria-pressed", String(swapHide));
  }

  // строки команд: создаются по ключу команды, плашки переезжают между ними без пересоздания
  const lines = el.querySelector(".ots-lines");
  const keep = new Set();
  let row = null;
  teams.forEach((team, t) => {
    let line = lines.querySelector(`:scope > .ots-line[data-team="${team}"]`);
    if (!line) {
      line = document.createElement("div");
      line.className = "ots-line";
      line.dataset.team = team;
      line.innerHTML = `<span class="ots-team"></span><div class="ots-row" role="group"></div>`;
    }
    if (lines.children[t] !== line) lines.insertBefore(line, lines.children[t] ?? null);
    line.classList.toggle("is-next", t > 0);
    line.querySelector(".ots-team").textContent = t > 0 && team === v.candTeam ? `Дальше: ${TEAM_LABEL[team]}` : (TEAM_LABEL[team] ?? team);
    row = line.querySelector(".ots-row");
    row.setAttribute("aria-label", `${TEAM_LABEL[team] ?? team}: порядок хода`);
    v.rows.filter((r) => r.team === team).forEach((r, i) => keep.add(syncPlate(row, r, i)));
  });
  for (const line of [...lines.children]) if (!teams.includes(line.dataset.team)) line.remove();
  for (const plate of [...lines.querySelectorAll(".ots-who")]) if (!keep.has(plate)) plate.remove();

  const hintEl = el.querySelector(".ots-hint");
  hintEl.hidden = !hint;
  el.querySelector(".ots-hint-t").textContent = hint;
  el.querySelector(".ots-auto").hidden = !picking;

  // ход перешёл: вспышка на плашке и тихий щелчок
  const nowId = v.turnOf ?? null;
  if (S.nowId !== undefined && nowId && nowId !== S.nowId) {
    const now = lines.querySelector(".ots-who.is-now");
    if (now && !calm()) { now.classList.remove("is-arrive"); void now.offsetWidth; now.classList.add("is-arrive"); setTimeout(() => now.classList.remove("is-arrive"), 560); }
    sfx("tabLow");
  }
  S.nowId = nowId;
}

/* ------------------------------------------------------------------ действия */

async function onClick(e) {
  const b = e.target.closest?.("[data-act]");
  if (!b || !S.el?.contains(b)) return;
  const act = b.dataset.act;
  if (!act) return;
  e.preventDefault();
  const combat = activeCombat();
  if (!combat) return;

  if (act === "peek") {
    const t = b.dataset.team === "enemies" ? "enemies" : "players";
    S.peek = S.peek === t ? null : t;
    sfx("moveLow");
    S.sig = ""; render();
    return;
  }
  if (act === "auto") {
    // «по порядку»: ход получает первый по инициативе из тех, кому его можно передать
    const p = S.pick;
    if (!p) return;
    S.pick = null;
    const first = combat.turns?.find?.((t) => p.ids.has(t.id))?.id ?? [...p.ids][0] ?? null;
    sfx("useLow");
    p.resolve(first);
    return;
  }
  const id = b.dataset.id;
  if (!id) return;

  if (act === "ready") {
    const c = combat.combatants.get(id);
    if (!c?.isOwner) return;
    const round = num(combat.round);
    const on = num(c.getFlag(SYS, READY_FLAG)) === round;
    try {
      await c.setFlag(SYS, READY_FLAG, on ? 0 : round);
      sfx(on ? "toggleOff" : "useLow");
    } catch (err) {
      console.warn("Order | TurnStrip | ready failed", err);
      ui.notifications?.warn?.("Не удалось отметить готовность.");
    }
    return;
  }

  if (act === "pass") {
    if (!isGM()) return;
    if (S.pick) {
      // ГМ уже нажал «Следующий ход»: это ответ на его запрос
      if (!S.pick.ids.has(id)) return;
      const p = S.pick; S.pick = null;
      sfx("useLow");
      p.resolve(id);
      return;
    }
    if (S.busy) return;
    S.busy = true;
    sfx("useLow");
    try {
      await combat.osPassTurnTo?.(id);
    } catch (err) {
      console.warn("Order | TurnStrip | pass failed", err);
    } finally {
      S.busy = false;
    }
  }
}

/**
 * ГМ нажал «Следующий ход»: лента ждёт клика по портрету.
 * @returns {Promise<string|null|false>} id участника; null — «по порядку инициативы»;
 *          false — выбор сорван (бой закончился или сменился), ничего делать не надо
 */
function pick(combat, teamKey, list) {
  const ids = new Set((list ?? []).map((c) => c.id));
  if (!ids.size) return Promise.resolve(null);
  abortPick();
  return new Promise((resolve) => {
    S.pick = { combatId: combat.id, ids, resolve };
    S.peek = null;
    S.sig = "";
    render();
    // бой не начат или лента не смогла встать — ждать нечего
    if (!S.el) { S.pick = null; resolve(null); return; }
    sfx("popupLow");
  });
}

/* ------------------------------------------------------------------ регистрация */
let registered = false;

/** Вызывается из init системы: настройка клиента, хуки боя, API для OrderCombat. */
export function registerOrderTurnStrip() {
  if (registered) return;
  registered = true;

  game.settings.register(SYS, SETTING, {
    name: "Лента хода",
    hint: "Портреты отряда вверху экрана: кто ходит, кто ждёт, кто уже ходил. ГМ передаёт ход кликом по портрету, игрок отмечает «Готов». Если выключить, ГМ снова выбирает следующего в окне со списком.",
    scope: "client", config: true, type: Boolean, default: true,
    onChange: () => { S.sig = ""; render(); }
  });

  game.Order = game.Order || {};
  game.Order.turnStrip = { enabled, pick, render };

  const rerender = () => { try { render(); } catch (err) { console.warn("Order | TurnStrip | render failed", err); } };
  Hooks.once("ready", rerender);
  Hooks.on("canvasReady", rerender);
  Hooks.on("createCombat", rerender);
  Hooks.on("updateCombat", rerender);
  Hooks.on("deleteCombat", rerender);
  Hooks.on("createCombatant", rerender);
  Hooks.on("deleteCombatant", rerender);
  Hooks.on("updateCombatant", (c, changed) => {
    // игрок отметил готовность — ГМ слышит тихий щелчок
    try {
      const flag = changed?.flags?.[SYS]?.[READY_FLAG];
      if (isGM() && flag && num(flag) === num(c.combat?.round)) sfx("moveLow");
    } catch { /* */ }
    rerender();
  });
  // имя, портрет и скрытность участника приходят из актёра и токена
  Hooks.on("updateActor", (a, changed) => { if (S.el && ("img" in (changed ?? {}) || "name" in (changed ?? {}))) rerender(); });
  Hooks.on("updateToken", (t, changed) => { if (S.el && ("disposition" in (changed ?? {}) || "hidden" in (changed ?? {}) || "name" in (changed ?? {}))) rerender(); });
}

export default registerOrderTurnStrip;
