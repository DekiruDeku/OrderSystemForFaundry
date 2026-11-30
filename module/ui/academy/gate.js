/* «Далее» под замком: пока обязательное на шаге не сделано, кнопка не срабатывает,
   а подсказка над ней перечисляет, чего не хватает. Проверки повторяют системные из _onNext
   (OrderCharacterCreationWizard: _applyPerkPointSelections, _applyBaseEquipmentSelections,
   _applySpecializedEquipmentSelections, _applyAttributePicks, _applyMagicProgression, _applySkillProgression),
   но считаются заранее — по состоянию мастера и данным последнего рендера. Системные проверки остаются
   последним рубежом: если здесь что-то не учтено, «Далее» сработает и система покажет своё предупреждение. */

import { ic, esc } from "./kit.js";

/** Шаги мастера создания (совпадают с CCW_STEPS) */
export const STEP = { INTRO: 0, MAG_POTENTIAL: 1, MAG_AFFINITY: 2, RACE: 3, CLASS: 4, PERK_POINTS: 5, BASE_EQUIPMENT: 6, SPECIALIZED_EQUIPMENT: 7, ACADEMY: 8, RANK_UP: 9, SUMMARY: 10 };

const TIP_MAX = 5;

const charLabel = (k) => {
  try { return game.i18n?.localize?.(k) ?? k; } catch (e) { return k; }
};

function readRoll(app, raw, faces) {
  try { return app._readManualRoll(raw, faces); } catch (e) { return null; }
}

function picksMissing(app, st, slots, rankOverride = null) {
  const out = [];
  const chosen = slots.map((k) => st[k]).filter(Boolean);
  const need = slots.length - chosen.length;
  if (need === slots.length) out.push(`Выберите ${slots.length} характеристики для прокачки`);
  else if (need > 0) out.push(`Выберите ещё ${need} ${need === 1 ? "характеристику" : "характеристики"} для прокачки`);
  if (new Set(chosen).size !== chosen.length) out.push("Характеристики в прокачке не должны повторяться");
  const sys = app.actor?.system ?? {};
  const rank = rankOverride ?? (Number(sys.Rank ?? 0) || 0);
  let limit = 5;
  try { limit = app._rankLimiter(rank); } catch (e) { /* лимитер по умолчанию */ }
  for (const c of new Set(chosen)) {
    const v = Number(sys?.[c]?.value ?? 0) || 0;
    if (v >= limit) out.push(`${charLabel(c)} уже на лимитере +${limit}: выберите другую`);
  }
  return out;
}

function progressionMissing(st, { newUuid, upgrade, skipped }, what) {
  if (st[newUuid] && st[upgrade]) return [`${what}: оставьте что-то одно — новое или повышение`];
  if (st[skipped]) return [];
  if (!st[newUuid] && !st[upgrade]) return [`${what}: выберите или нажмите «Пропустить»`];
  return [];
}

function magicMissing(app, st, keys) {
  let can = true;
  try { can = app._canUseMagicProgression(); } catch (e) { /* считаем, что магия есть */ }
  return can ? progressionMissing(st, keys, "Маг. прокачка") : [];
}

/** Варианты с покупками: курс О.П. и спец. экипировка устроены одинаково */
function purchasesMissing(alloc, { unit, thing }) {
  const out = [];
  if (!alloc) return out;
  if ((Number(alloc.spent) || 0) > (Number(alloc.budget) || 0)) out.push(`Потрачено больше ${unit}, чем есть: ${alloc.spent} из ${alloc.budget}`);
  const list = alloc.courses || alloc.entries || [];
  for (const v of list) if (v.required && !v.selectedCount) out.push(`Обязательный выбор: «${v.label}»`);
  for (const v of list) {
    if (!v.selectedCount) continue;
    if (v.missingConfiguredFolder) out.push(`«${v.label}»: в классе не настроена папка — сообщите ГМу`);
    else if (v.needsFolderSelection) out.push(`«${v.label}»: выберите папку`);
    else if (!v.count) out.push(`«${v.label}»: в папке пусто — сообщите ГМу`);
    else if (!v.grantAll && (v.purchases || []).some((p) => !p.selectedUuid)) out.push(`«${v.label}»: выберите ${thing}`);
  }
  return out;
}

function kitMissing(alloc) {
  const out = [];
  for (const e of alloc?.entries || []) {
    if (e.exchanged) continue;
    const swap = e.exchangeable ? " или обменяйте на О.Э." : "";
    if (e.missingConfiguredFolder) out.push(`«${e.label}»: в классе не настроена папка${swap || " — сообщите ГМу"}`);
    else if (e.needsFolderSelection) out.push(`«${e.label}»: выберите папку${swap}`);
    else if (!e.count) out.push(`«${e.label}»: в папке пусто${swap || " — сообщите ГМу"}`);
    else if (!e.grantAll && !e.selectedUuid) out.push(`«${e.label}»: выберите предмет${swap}`);
  }
  return out;
}

/**
 * Что не сделано на текущем шаге мастера создания.
 * env: { step, data (последний getData), st (состояние с учётом формы), keys ({ academySpell, rankSpell, rankSkill }), merged (общий «Арсенал») }
 */
export function missingFor(app, { step, data = {}, st = {}, keys, merged = false }) {
  switch (step) {
    case STEP.MAG_POTENTIAL:
      return readRoll(app, st.manualD20, 20) ?? (Number(st.magPotentialRoll) || null) ? [] : ["Бросьте d20 или впишите результат вручную"];
    case STEP.MAG_AFFINITY:
      if (st.magPotentialTier === "Без магии") return [];
      return readRoll(app, st.manualD12, 12) ?? (Number(st.magAffinityRoll) || null) ? [] : ["Бросьте d12 или впишите результат вручную"];
    case STEP.RACE:
      return st.raceUuid ? [] : ["Выберите расу"];
    case STEP.CLASS:
      return st.classUuid ? [] : ["Выберите класс"];
    case STEP.PERK_POINTS:
      return data.isPerkPoints ? purchasesMissing(data.perkAllocation, { unit: "О.П.", thing: "элемент" }) : [];
    case STEP.BASE_EQUIPMENT: {
      if (!data.isBaseEquipment) return [];
      const out = kitMissing(data.baseEquipmentAllocation);
      if (merged && st.classUsesSpecializedEquipment) out.push(...purchasesMissing(data.specializedEquipmentAllocation, { unit: "О.Э.", thing: "предмет" }));
      return out;
    }
    case STEP.SPECIALIZED_EQUIPMENT:
      return data.isSpecializedEquipment ? purchasesMissing(data.specializedEquipmentAllocation, { unit: "О.Э.", thing: "предмет" }) : [];
    case STEP.ACADEMY:
      return [...picksMissing(app, st, ["academy1", "academy2", "academy3"]), ...magicMissing(app, st, keys.academySpell)];
    case STEP.RANK_UP:
      return [...picksMissing(app, st, ["rank1", "rank2"], 1), ...magicMissing(app, st, keys.rankSpell), ...progressionMissing(st, keys.rankSkill, "Классовый навык")];
    default:
      return [];
  }
}

function tipInner(missing) {
  const shown = missing.slice(0, TIP_MAX);
  const more = missing.length - shown.length;
  return `<strong>Чтобы продолжить</strong>
    <ul>${shown.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>
    ${more > 0 ? `<span class="osa-nextgate-more">и ещё ${more}</span>` : ""}`;
}

/** Кнопка «Далее» с замком и подсказкой. id подсказки уникален для окна. */
export function gateHTML({ appId, label, last, missing }) {
  const locked = missing.length > 0;
  const tipId = `osa-nextgate-tip-${appId}`;
  return `<span class="osa-nextgate${locked ? " is-locked" : ""}">
    <button type="button" class="osa-btn os-ccw-primary" data-action="next"${locked ? ` aria-disabled="true" aria-describedby="${tipId}"` : ""}>
      ${esc(label)}${ic(locked ? "i-lock" : last ? "i-check" : "i-arrow-r")}<b class="osa-nextgate-n" aria-hidden="true">${locked ? missing.length : ""}</b>
    </button>
    <span class="osa-nextgate-tip" id="${tipId}" role="tooltip">${locked ? tipInner(missing) : ""}</span>
  </span>`;
}

/**
 * Обновляет кнопку на месте (после ввода в поле, без перерисовки окна).
 * Возвращает true, если замок только что снялся — для короткого отклика «можно дальше».
 */
export function syncGate(root, missing, { last = false } = {}) {
  const gate = root?.querySelector?.(".osa-nextgate");
  const btn = gate?.querySelector('[data-action="next"]');
  const tip = gate?.querySelector(".osa-nextgate-tip");
  if (!gate || !btn || !tip) return false;
  const locked = missing.length > 0;
  const was = gate.classList.contains("is-locked");
  gate.classList.toggle("is-locked", locked);
  if (locked) {
    btn.setAttribute("aria-disabled", "true");
    btn.setAttribute("aria-describedby", tip.id);
    tip.innerHTML = tipInner(missing);
  } else {
    btn.removeAttribute("aria-disabled");
    btn.removeAttribute("aria-describedby");
    tip.innerHTML = "";
    gate.classList.remove("is-open");
  }
  const n = btn.querySelector(".osa-nextgate-n");
  if (n) n.textContent = locked ? String(missing.length) : "";
  const icon = btn.querySelector("svg.ic use");
  const want = `#osa-${locked ? "i-lock" : last ? "i-check" : "i-arrow-r"}`;
  if (icon && icon.getAttribute("href") !== want) icon.setAttribute("href", want);
  return was && !locked;
}

/** Состояние мастера с учётом того, что уже введено в форму, но ещё не дошло до state */
export function liveState(app) {
  const st = { ...(app.state || {}) };
  let fd = {};
  try { fd = app._getSubmitData?.() || {}; } catch (e) { /* форма ещё не готова */ }
  for (const k of Object.keys(st)) if (k in fd) st[k] = fd[k];
  return st;
}

/**
 * Живой замок: ввод в форме пересчитывает кнопку без перерисовки окна.
 * memo хранит { step, locked } между рендерами, чтобы заметить «замок снялся» и после перерисовки.
 */
export function bindGate(form, { memo, step, last = false, check, onReady }) {
  const isLocked = () => !!form.querySelector(".osa-nextgate.is-locked");
  const was = memo.gate;
  if (was && was.step === step && !isLocked()) {
    if (was.locked) onReady?.(false);
    // замок снялся от ввода, и сразу пришла перерисовка: вспышка оборвалась, повторяем её без звука
    else if (was.freedAt && performance.now() - was.freedAt < 600) onReady?.(true);
  }
  memo.gate = { step, locked: isLocked() };
  const refresh = () => {
    if (!form.isConnected) return;
    const freed = syncGate(form, check(), { last });
    memo.gate = { step, locked: isLocked(), freedAt: freed ? performance.now() : 0 };
    if (freed) onReady?.(false);
  };
  form.addEventListener("input", refresh);
  form.addEventListener("change", refresh);
}

/** Мастер повышения ранга: 0 характеристики, 1 маг. прокачка, 2 классовый навык, 3 итог. «Пропустить» там отдельная кнопка. */
export function rankUpMissing(app, st = app.state || {}) {
  const sys = app.actor?.system ?? {};
  const newRank = (Number(sys.Rank ?? 0) || 0) + 1;
  switch (app.step) {
    case 0: return picksMissing(app, st, ["stat1", "stat2"], newRank);
    case 1: return progressionMissing(st, { newUuid: "spellNewUuid", upgrade: "spellUpgradeId" }, "Маг. прокачка");
    case 2: return progressionMissing(st, { newUuid: "skillNewUuid", upgrade: "skillUpgradeId" }, "Классовый навык");
    default: return [];
  }
}

/** Нажали на закрытую кнопку: подсказка остаётся открытой пару секунд */
export function flashGate(root) {
  const gate = root?.querySelector?.(".osa-nextgate");
  if (!gate) return;
  gate.classList.add("is-open");
  clearTimeout(gate._osaTip);
  gate._osaTip = setTimeout(() => gate.classList.remove("is-open"), 2800);
}
