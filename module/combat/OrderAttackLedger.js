/**
 * Order | Окно атаки оружием: «из чего сложится бросок».
 *
 * Общий блок для трёх окон атаки: с листа (OrderPlayerSheet), из HUD и хотбара (OrderHotbar)
 * и дальнего боя (OrderRange). Механику не меняет: считает те же слагаемые, что функции броска,
 * и отдаёт им выбранные значения. Каждое слагаемое — своя строка:
 *  - характеристика атаки и её модификаторы с листа (перки, броня, требования оружия в руке…);
 *  - эффекты атаки (flags.Order.roll.attack) — по одному, любой можно снять галочкой;
 *  - штраф за невыполненные требования оружия по другим характеристикам (ближний бой);
 *  - строки окна дальнего боя (очередь, тег «автомат») — через ctx.extras;
 *  - ручная правка.
 * Режим броска подсказывают поводы, которые система видит сама:
 *  - нет перка владения типом оружия → помеха (рулбук, «Перки владения оружием»);
 *  - отметка преимущества от Сверхскорости (core/action-economy.js) → преимущество.
 * Шансов и процентов блок не показывает.
 */
import { resolveWeaponAttackSelection, getWeaponAttackEntryLabel } from "./OrderWeaponAttackFormula.js";
import { getEffectChanges } from "../core/effects.js";
import { ActionEconomy as AE } from "../core/action-economy.js";
import { weaponKind, profState } from "../ui/academy/progress.js";
import OrderSfx from "../ui/OrderSfx.js";
// OrderItemSheetX статически не импортируем: он наследует OrderItemSheet, а тот через боевые модули
// доходит до этого файла. Цикл ломал загрузку Order.js (TDZ «OrderItemSheet before initialization»),
// и листы не регистрировались. Спрайт значков подгружаем лениво; разметка значка — та же, что osiIcon.
const osiIcon = (name, cls = "ic") => `<svg class="${cls}" aria-hidden="true" focusable="false"><use href="#osi-i-${name}"/></svg>`;
const ensureOsiSprite = () => {
  if (document.getElementById("osi-sprite")) return;
  import("../sheets/OrderItemSheetX.js").then((m) => m.ensureOsiSprite?.()).catch(() => { /* значки не обязательны */ });
};

const ATTACK_KEY = "flags.Order.roll.attack";
const MODES = [
  { v: "normal", l: "Обычный", die: "d20", ic: "dice" },
  { v: "adv", l: "Преимущество", die: "2d20, больший", ic: "up" },
  { v: "dis", l: "Помеха", die: "2d20, меньший", ic: "down" }
];
const STATE = new WeakMap(); // корень .oal → { ctx, off: Set<id эффекта> }

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const signed = (n) => (n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : "0");
const ic = (name) => osiIcon(name, "ic oal-ic");
const sfx = (name, arg) => { try { OrderSfx.play(name, arg); } catch { /* звук не ломает окно */ } };
const charLabel = (key) => getWeaponAttackEntryLabel(key) || String(key ?? "");
const charValue = (actor, key) => num(actor?.system?.[key]?.value);
const rootOf = (html) => {
  const el = html?.[0] ?? html;
  if (!(el instanceof HTMLElement)) return null;
  return el.matches(".oal") ? el : el.querySelector(".oal") ?? el.closest(".app")?.querySelector(".oal") ?? null;
};

/* ------------------------------------------------------------------ данные */

/** Эффекты актёра с модификатором атаки: [{ id, name, value }] — как getExternalRollModifierFromEffects, по одному. */
export function attackEffects(actor) {
  const out = [];
  for (const ef of actor?.effects ?? []) {
    if (!ef || ef.disabled) continue;
    let value = 0;
    for (const ch of getEffectChanges(ef)) {
      if (ch?.key !== ATTACK_KEY) continue;
      const n = Number(ch.value);
      if (!Number.isNaN(n)) value += n;
    }
    if (value) out.push({ id: ef.id, name: ef.name || "Эффект", value });
  }
  return out;
}

/** Штраф за требования оружия по другим характеристикам — те же правила, что _getWeaponRequirementPenalty. */
export function requirementRows(actor, weapon, exclude = null) {
  const reqs = Array.isArray(weapon?.system?.RequiresArray) ? weapon.system.RequiresArray : [];
  const ex = exclude ? String(exclude) : null;
  const rows = [];
  for (const r of reqs) {
    const need = num(r?.Requires);
    const c1 = String(r?.RequiresCharacteristic ?? "").trim();
    const c2 = String(r?.RequiresCharacteristicAlt ?? r?.RequiresCharacteristic2 ?? "").trim();
    const useOr = Boolean(r?.RequiresOr ?? r?.useOr ?? r?.or);
    if (!c1) continue;
    if (useOr && c2) {
      const best = Math.max(charValue(actor, c1), charValue(actor, c2));
      if (best >= need || (ex && (ex === c1 || ex === c2))) continue;
      rows.push({ value: -(need - best), note: `нужно: ${charLabel(c1)} или ${charLabel(c2)} ${need}, у тебя ${best}` });
      continue;
    }
    if (ex && c1 === ex) continue;
    const have = charValue(actor, c1);
    if (have >= need) continue;
    rows.push({ value: -(need - have), note: `нужно: ${charLabel(c1)} ${need}, у тебя ${have}` });
  }
  return rows;
}

function modNote(m) {
  if (m?.weaponRequirementPenalty) return "требование оружия в руке";
  if (m?.armorPenalty) return "требование брони";
  if (m?.perkBonus) return "перк";
  return "модификатор листа";
}

/** Поводы для режима броска, которые видит система. */
export function modeReasons(actor, weapon) {
  const out = [];
  if (actor?.type === "Player") {
    const kind = weaponKind(weapon);
    const names = [...(actor.items ?? [])].filter((i) => i.type === "Skill").map((i) => i.name);
    if (kind && profState(names, kind) === false) {
      out.push({ mode: "dis", text: `Нет перка владения «${kind}»`, note: "без владения атака идёт с помехой (рулбук, «Перки владения оружием»)" });
    }
  }
  try {
    if (AE.combatContext(actor) && AE.readState(actor)?.adv) {
      out.push({ mode: "adv", text: "Сверхскорость: преимущество на первую атаку", note: "после атаки сними отметку на HUD" });
    }
  } catch { /* учёт действий выключен или актёр без боя */ }
  return out;
}

function suggestedMode(reasons) {
  const dis = reasons.some((r) => r.mode === "dis"), adv = reasons.some((r) => r.mode === "adv");
  if (dis && adv) return "normal"; // оба повода: правила на этот случай нет, режим выбирает игрок
  return dis ? "dis" : adv ? "adv" : "normal";
}

/**
 * Все строки броска для выбранной характеристики.
 * @returns {{ rows: object[], fixed: number, effects: object[] }} fixed — всё, кроме эффектов и ручной правки
 */
function compute(ctx, selection, form) {
  const { actor, weapon, kind } = ctx;
  const sel = resolveWeaponAttackSelection({ actor, weapon, selection, applyModifiers: true });
  const rows = [];
  let fixed = 0;
  const push = (row) => { rows.push(row); fixed += row.value; };

  if (sel.isFormula) {
    push({ ic: "wand", label: "Формула оружия", note: sel.rollFormulaRaw, value: num(sel.baseValue), base: true });
  } else if (sel.characteristic) {
    push({ ic: kind === "ranged" ? "target" : "strike", label: sel.selectionLabel || charLabel(sel.characteristic), note: "характеристика", value: num(sel.baseValue), base: true });
    const data = actor?.system?.[sel.characteristic] ?? {};
    let listed = 0;
    for (const m of Array.isArray(data.modifiers) ? data.modifiers : []) {
      const v = num(m?.value);
      if (!v) continue;
      listed += v;
      push({ ic: m?.weaponRequirementPenalty || m?.armorPenalty ? "hand" : "star", label: String(m?.effectName || "Модификатор"), note: modNote(m), value: v });
    }
    const temp = num(data.tempModifier);
    if (temp) { listed += temp; push({ ic: "star", label: "Временный модификатор", note: "модификатор листа", value: temp }); }
    // на случай нечисловых записей итог берём из той же функции, что и бросок
    const rest = num(sel.characteristicModifier) - listed;
    if (rest) push({ ic: "star", label: "Прочие модификаторы", note: "модификатор листа", value: rest });
  }

  if (kind !== "ranged") {
    for (const r of requirementRows(actor, weapon, sel.characteristic)) push({ ic: "hand", label: "Требование оружия", note: r.note, value: r.value });
  }
  for (const r of (typeof ctx.extras === "function" ? ctx.extras(form) : []) ?? []) {
    if (num(r?.value)) push({ ic: r.ic || "bolt", label: r.label, note: r.note || "", value: num(r.value) });
  }
  return { rows, fixed, effects: attackEffects(actor) };
}

/* ------------------------------------------------------------------ разметка */

function rowHTML(r) {
  const tone = r.base ? "" : r.value > 0 ? " is-pos" : r.value < 0 ? " is-neg" : "";
  return `<div class="oal-row">${ic(r.ic)}<span class="oal-l">${esc(r.label)}${r.note ? `<small>${esc(r.note)}</small>` : ""}</span><span class="oal-v${tone}">${r.base ? esc(r.value) : signed(r.value)}</span></div>`;
}
function effectHTML(e, on) {
  return `<label class="oal-row is-toggle${on ? "" : " is-off"}"><input type="checkbox" class="oal-eff" data-eff="${esc(e.id)}"${on ? " checked" : ""} aria-label="Учитывать «${esc(e.name)}»"><span class="oal-l">${esc(e.name)}<small>${on ? "эффект" : "эффект снят на этот бросок"}</small></span><span class="oal-v ${e.value > 0 ? "is-pos" : "is-neg"}">${signed(e.value)}</span></label>`;
}
function rowsHTML(calc, off) {
  return calc.rows.map(rowHTML).join("") + calc.effects.map((e) => effectHTML(e, !off.has(e.id))).join("");
}
function reasonsHTML(reasons, mode) {
  if (!reasons.length) return "";
  // поводы и на помеху, и на преимущество: правила на этот случай нет, режим выбирает игрок
  const both = reasons.some((r) => r.mode === "dis") && reasons.some((r) => r.mode === "adv");
  return `<ul class="oal-reasons">${reasons.map((r) => {
    const live = r.mode === mode;
    const note = live ? r.note : both && mode === "normal" ? "есть поводы и на помеху, и на преимущество: режим выбери сам" : "повод не учтён: режим выбран вручную";
    return `<li class="oal-reason is-${r.mode}${live ? "" : " is-dropped"}">${ic(r.mode === "dis" ? "down" : "up")}<span><b>${r.mode === "dis" ? "Помеха" : "Преимущество"}</b> ${esc(r.text)}<small>${esc(note)}</small></span></li>`;
  }).join("")}</ul>`;
}
function targetHTML(aoe) {
  if (aoe) return `<div class="oal-target">${ic("target")}<span>Цели — по шаблону области</span></div>`;
  const list = [...(game.user?.targets ?? [])];
  if (list.length === 1) return `<div class="oal-target">${ic("target")}<span>Цель: <b>${esc(list[0]?.name ?? list[0]?.document?.name ?? "—")}</b></span></div>`;
  const msg = list.length ? `Выбрано целей: ${list.length}. Для обычной атаки нужна одна (клавиша T)` : "Цель не выбрана: наведи на врага и нажми T";
  return `<div class="oal-target is-warn">${ic("alert")}<span>${esc(msg)}</span></div>`;
}

/** Текст формулы: «2d20, меньший + 3». */
export function formulaText(mode, total) {
  const die = (MODES.find((m) => m.v === mode) ?? MODES[0]).die;
  return total ? `${die} ${total > 0 ? "+" : "−"} ${Math.abs(total)}` : die;
}

/**
 * Разметка блока. Поле #characteristic и поле #modifier остаются с прежними id.
 * @param {{actor: Actor, weapon: Item, kind?: "melee"|"ranged", characteristics?: string[], extras?: Function, controlsHTML?: string}} ctx
 *   extras(form) → строки, которые добавляет само окно; controlsHTML — его поля над строками (очередь)
 */
export function attackLedgerHTML(ctx) {
  try { ensureOsiSprite(); } catch { /* спрайт нужен только для значков */ }
  const chars = Array.isArray(ctx.characteristics) ? ctx.characteristics : [];
  const first = chars[0] ?? "";
  const reasons = modeReasons(ctx.actor, ctx.weapon);
  const mode = suggestedMode(reasons);
  const calc = compute(ctx, first, null);
  const total = calc.fixed + calc.effects.reduce((s, e) => s + e.value, 0);
  const pick = chars.length > 1
    ? `<div class="form-group oal-char"><label for="characteristic">Характеристика броска</label><select id="characteristic">${chars.map((c) => `<option value="${esc(c)}">${esc(charLabel(c))}</option>`).join("")}</select></div>`
    : `<input type="hidden" id="characteristic" value="${esc(first)}">`;
  return `<div class="oal" data-kind="${esc(ctx.kind || "melee")}">
    <div class="oal-target-slot">${targetHTML(false)}</div>
    ${pick}
    ${ctx.controlsHTML ?? ""}
    <div class="oal-ledger" role="group" aria-label="Из чего сложится бросок">
      <div class="oal-rows">${rowsHTML(calc, new Set())}</div>
      <div class="oal-row oal-man">${ic("edit")}<span class="oal-l"><label for="modifier">Ручная правка</label><small>укрытие, решение ГМа</small></span>
        <span class="oal-step advantage-modifier"><button type="button" data-oal-step="-1" aria-label="Минус 1">−</button><input type="number" id="modifier" value="0" step="1" inputmode="numeric"><button type="button" data-oal-step="1" aria-label="Плюс 1">+</button></span>
      </div>
      <div class="oal-sum"><span>Итог броска</span><b class="oal-formula">${esc(formulaText(mode, total))}</b></div>
    </div>
    <div class="oal-mode" role="radiogroup" aria-label="Режим броска">
      ${MODES.map((m) => `<label class="oal-seg is-${m.v}"><span class="oal-seg-in"><input type="radio" class="oal-radio" name="oalMode" value="${m.v}"${m.v === mode ? " checked" : ""}>${ic(m.ic)}<span>${m.l}</span></span></label>`).join("")}
    </div>
    <div class="oal-reasons-slot">${reasonsHTML(reasons, mode)}</div>
  </div>`;
}

/* ------------------------------------------------------------------ поведение */

function setButton(appEl, text) {
  const btn = appEl?.querySelector('.dialog-button[data-button="roll"]');
  if (!btn) return;
  let sub = btn.querySelector(".oal-btn-sub");
  if (!sub) {
    sub = document.createElement("small");
    sub.className = "oal-btn-sub";
    btn.append(sub);
  }
  sub.textContent = text;
}

/**
 * Подключить блок к окну. Вызывать из render-колбэка Dialog.
 * @param {jQuery|HTMLElement} html
 * @param {{actor: Actor, weapon: Item, kind?: string, extras?: Function}} ctx
 */
export function bindAttackLedger(html, ctx) {
  const root = rootOf(html);
  if (!root || STATE.has(root)) return;
  const form = root.closest("form") ?? root.parentElement ?? root;
  const st = { ctx, off: new Set() };
  STATE.set(root, st);
  const reasons = modeReasons(ctx.actor, ctx.weapon);

  const update = ({ rows = true } = {}) => {
    const sel = root.querySelector("#characteristic")?.value ?? "";
    const mode = root.querySelector('input[name="oalMode"]:checked')?.value ?? "normal";
    const calc = compute(ctx, sel, form);
    if (rows) root.querySelector(".oal-rows").innerHTML = rowsHTML(calc, st.off);
    const man = Math.trunc(num(root.querySelector("#modifier")?.value));
    const eff = calc.effects.reduce((s, e) => s + (st.off.has(e.id) ? 0 : e.value), 0);
    const text = formulaText(mode, calc.fixed + eff + man);
    const out = root.querySelector(".oal-formula");
    if (out.textContent !== text) {
      out.textContent = text;
      out.classList.remove("is-tick"); void out.offsetWidth; out.classList.add("is-tick");
    }
    root.querySelector(".oal-reasons-slot").innerHTML = reasonsHTML(reasons, mode);
    root.querySelector(".oal-target-slot").innerHTML = targetHTML(!!form.querySelector("#aoeAttack")?.checked);
    setButton(root.closest(".app"), text);
  };

  form.addEventListener("change", (ev) => {
    const t = ev.target;
    if (t.matches?.(".oal-eff")) {
      if (t.checked) st.off.delete(t.dataset.eff); else st.off.add(t.dataset.eff);
      sfx("toggleLow", t.checked ? 1 : -1);
      update();
      return;
    }
    if (t.matches?.('input[name="oalMode"]')) sfx("tabLow");
    update({ rows: !t.matches?.('input[name="oalMode"], #modifier') });
  });
  form.addEventListener("input", (ev) => {
    if (ev.target.matches?.("#modifier")) update({ rows: false });
    else if (ev.target.matches?.("#bullets")) update();
  });
  root.addEventListener("click", (ev) => {
    const b = ev.target.closest?.("[data-oal-step]");
    if (!b) return;
    ev.preventDefault();
    const inp = root.querySelector("#modifier");
    inp.value = String(Math.trunc(num(inp.value)) + Math.trunc(num(b.dataset.oalStep)));
    inp.classList.remove("is-bump"); void inp.offsetWidth; inp.classList.add("is-bump");
    update({ rows: false });
  });
  // скин окна перестраивает кнопки после render — подпись ставим следом
  setTimeout(() => update({ rows: false }), 0);
}

/**
 * Что выбрал игрок.
 * @returns {{ characteristic: string, rollMode: "normal"|"adv"|"dis", customModifier: number, effectMod: number }}
 */
export function readAttackLedger(html) {
  const root = rootOf(html);
  const st = root ? STATE.get(root) : null;
  const off = st?.off ?? new Set();
  const actor = st?.ctx?.actor ?? null;
  return {
    characteristic: root?.querySelector("#characteristic")?.value ?? "",
    rollMode: root?.querySelector('input[name="oalMode"]:checked')?.value ?? "normal",
    customModifier: Math.trunc(num(root?.querySelector("#modifier")?.value)),
    effectMod: attackEffects(actor).reduce((s, e) => s + (off.has(e.id) ? 0 : e.value), 0)
  };
}
