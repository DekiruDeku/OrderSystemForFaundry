/**
 * Order | Заклинание с массовым спасброском.
 * Каждая цель в области бросает спасбросок; последствия применяет GM по шине spellBus
 * (RESOLVE_SPELL_MASS_SAVE_TARGET, APPLY_SPELL_MASS_SAVE_TARGET_ACTION).
 */
import { registerGMHandler, sendToGM } from "../core/socket.js";
import { getBaseImpact, isHealLikeMode, isStressImpactMode, impactWord, impactApplyLabel, impactHasPierce, gmApplyStressImpact, getExtraImpacts } from "../core/impact.js";
import { renderExtraImpactsHtml, renderExtraImpactsSummary } from "../mechanics/OrderExtraImpacts.js";
import { collectItemAoETargetIds } from "../combat/OrderItemAoE.js";
import { applySpellEffects, buildConfiguredEffectsListHtml } from "./OrderSpellEffects.js";
import { buildCombatRollFlavor, formatSigned } from "../mechanics/OrderRollFlavor.js";
import { evaluateDamageFormula } from "../mechanics/OrderDamageFormula.js";
import { getDefenseD20Formula, promptDefenseRollSetup } from "../apps/OrderDefenseRollDialog.js";
import { formatCharacteristicCheckTotal, isActorCharacteristicHidden, makeAutoSuccessRoll } from "../mechanics/OrderHiddenCharacteristic.js";
import {
  localizeSaveAbilityList,
  pickAllowedSaveAbility,
  resolveSaveAbilities
} from "../mechanics/OrderSaveAbility.js";
import { getActorArmorDefenseBonus } from "../combat/OrderArmorDefenseBuff.js";
import { isNaturalTwenty, isNaturalOne, critFailTagHtml, critFailAoECell } from "../core/dice.js";
import { armorPotentialOf } from "../core/durability.js";

const FLAG_SCOPE = "Order";
const FLAG_MASS_SAVE = "spellMassSave";

function getSystem(obj) {
  return obj?.system ?? obj?.data?.system ?? {};
}

function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function getBaseImpactFromSystem(sys) {
  const amount = Math.max(0, Number(sys?.Damage ?? 0) || 0);
  const { mode, signed } = getBaseImpact(sys);
  return { amount, mode, signed };
}

function parseDCFormula(formula, casterActor, spellItem) {
  const f = String(formula ?? "").trim();
  if (!f) return NaN;
  const val = evaluateDamageFormula(f, casterActor, spellItem);
  return Number.isFinite(val) ? val : NaN;
}

function getCharacteristicValueAndMods(actor, key) {
  const sys = getSystem(actor);
  const obj = sys?.[key] ?? null;
  const value = Number(obj?.value ?? 0) || 0;

  const localModsArray = obj?.modifiers ?? [];
  const localSum = Array.isArray(localModsArray)
    ? localModsArray.reduce((acc, m) => acc + (Number(m?.value) || 0), 0)
    : 0;
  const tempModifier = Number(obj?.tempModifier ?? 0) || 0;

  const globalModsArray = sys?.MaxModifiers ?? [];
  const globalSum = Array.isArray(globalModsArray)
    ? globalModsArray.reduce((acc, m) => {
      const v = Number(m?.value) || 0;
      const k = m?.characteristic ?? m?.Characteristic ?? m?.key ?? null;
      return String(k) === String(key) ? acc + v : acc;
    }, 0)
    : 0;

  return { value, mods: localSum + globalSum + tempModifier };
}

async function rollActorCharacteristic(actor, attribute, { rollMode = "normal", manualModifier = 0 } = {}) {
  if (isActorCharacteristicHidden(actor, attribute)) {
    return makeAutoSuccessRoll(actor, attribute, { flavor: `Проверка цели: ${game.i18n?.localize?.(attribute) ?? attribute}` });
  }
  const { value, mods } = getCharacteristicValueAndMods(actor, attribute);

  const parts = [getDefenseD20Formula(rollMode)];
  if (value) parts.push(value > 0 ? `+ ${value}` : `- ${Math.abs(value)}`);
  if (mods) parts.push(mods > 0 ? `+ ${mods}` : `- ${Math.abs(mods)}`);
  if (manualModifier) parts.push(manualModifier > 0 ? `+ ${manualModifier}` : `- ${Math.abs(manualModifier)}`);

  return new Roll(parts.join(" ")).roll();
}

function getArmorValueFromItems(actor) {
  const items = actor?.items ?? [];
  const equipped = items.filter((i) => {
    if (!i) return false;
    if (i.type !== "Armor") return false;
    const sys = i.system ?? i.data?.system ?? {};
    return !!(sys?.isEquiped && sys?.isUsed);
  });

  let best = 0;
  for (const a of equipped) {
    const sys = a.system ?? a.data?.system ?? {};
    const val = armorPotentialOf(a);
    if (val > best) best = val;
  }
  return best + (Number(actor?.system?._perkBonuses?.Armor ?? 0) || 0) + getActorArmorDefenseBonus(actor);
}

async function applyDamage(actor, amount) {
  const sys = getSystem(actor);
  const cur = Number(sys?.Health?.value ?? 0);
  const next = Math.max(0, cur - (Number(amount) || 0));
  await actor.update({ "system.Health.value": next });
}

async function applyHeal(actor, amount) {
  const sys = getSystem(actor);
  const cur = Number(sys?.Health?.value ?? 0);
  const max = Number(sys?.Health?.max ?? 0);
  const rawNext = cur + (Number(amount) || 0);
  const next = max > 0 ? Math.min(rawNext, max) : rawNext;
  await actor.update({ "system.Health.value": next });
}

function getUnresolvedCount(ctx) {
  const perTarget = (ctx?.perTarget && typeof ctx.perTarget === "object") ? ctx.perTarget : {};
  return Object.values(perTarget).filter((entry) => String(entry?.state) !== "resolved").length;
}

function getFailedTargetIds(ctx) {
  const ids = Array.isArray(ctx?.targetTokenIds) ? ctx.targetTokenIds.map((x) => String(x)) : [];
  if (!ids.length) return [];

  const perTarget = (ctx?.perTarget && typeof ctx.perTarget === "object") ? ctx.perTarget : {};
  return ids.filter((id) => {
    const entry = perTarget[id];
    return entry && String(entry.state) === "resolved" && entry.success === false;
  });
}

function renderActionIcon(mode) {
  const iconByMode = {
    armor: "icons/svg/sword.svg",
    half: "icons/svg/downgrade.svg",
    effects: "icons/svg/aura.svg",
    pierce: "icons/svg/fire.svg",
    crit: "icons/svg/upgrade.svg"
  };
  const src = iconByMode[mode] || iconByMode.armor;
  return `<img class="order-aoe-icon" src="${src}" alt="" aria-hidden="true">`;
}

function renderTargetActionButtons({
  tokenId,
  damageDisabled = false,
  effectsDisabled = false,
  showCrit = false
} = {}) {
  const base = `class="order-spell-mass-save-action order-aoe-btn" data-target-token-id="${tokenId}"`;
  const disDamage = damageDisabled ? "disabled" : "";
  const disEffects = effectsDisabled ? "disabled" : "";
  const disCrit = damageDisabled ? "disabled" : "";

  return `
    <div class="order-aoe-actions">
      <button ${base} data-mode="armor" title="Урон (наносит полный урон цели с учетом брони)" ${disDamage}>${renderActionIcon("armor")}</button>
      <button ${base} data-mode="half" title="Половина (наносит половину урона цели с учетом брони)" ${disDamage}>${renderActionIcon("half")}</button>
      <button ${base} data-mode="effects" title="Эффекты (накладывает эффекты на цель)" ${disEffects}>${renderActionIcon("effects")}</button>
      <button ${base} data-mode="pierce" title="Урон сквозь броню (наносит полный урон сквозь броню)" ${disDamage}>${renderActionIcon("pierce")}</button>
      ${showCrit ? `<button ${base} data-mode="crit" title="Крит урон (наносит удвоенный урон)" ${disCrit}>${renderActionIcon("crit")}</button>` : ""}
    </div>
  `;
}

function renderResultCell(entry) {
  if (!entry || String(entry.state) !== "resolved") {
    return `<span class="order-aoe-result order-aoe-result--pending">—</span>`;
  }

  const total = Number(entry.saveTotal ?? 0) || 0;
  const totalText = formatCharacteristicCheckTotal(total);
  const abilityLabel = entry?.saveAbility ? ` (${escapeHtml(game.i18n.localize(entry.saveAbility))})` : "";
  // In AoE palette: miss=green (target defended), hit=red (target failed defense).
  const crit = critFailAoECell(entry);
  const cls = (entry.success ? "order-aoe-result--miss" : "order-aoe-result--hit") + crit.cls;
  return `<span class="order-aoe-result ${cls}" title="${entry.success ? "Успех сейва" : "Провал сейва"}${abilityLabel}${crit.title}">${totalText}</span>`;
}

function renderAppliedEffectsSummary(ctx) {
  const rows = Array.isArray(ctx?.effectsSummary?.rows) ? ctx.effectsSummary.rows : [];
  if (!rows.length) return "";

  const body = rows.map((row) => {
    const targetName = escapeHtml(row?.targetName ?? "—");
    const logs = Array.isArray(row?.appliedLogs) ? row.appliedLogs : [];
    const logsHtml = logs.length
      ? logs.map((line) => `<div>${escapeHtml(line)}</div>`).join("")
      : `<div style="opacity:.8;">Нет эффектов для применения.</div>`;

    return `
      <div style="padding:6px 8px; border:1px solid rgba(255,255,255,.15); border-radius:6px;">
        <div><strong>${targetName}</strong></div>
        ${logsHtml}
      </div>
    `;
  }).join("");

  return `
    <div class="order-mass-save-effects-summary">
      <p><strong>Применённые эффекты:</strong></p>
      <div style="display:grid; gap:6px;">${body}</div>
    </div>
  `;
}

function renderContent(ctx) {
  const spellImg = String(ctx?.spellImg ?? "");
  const spellName = String(ctx?.spellName ?? "Массовая проверка");
  const isConsumableWorkflow = !!ctx?.isConsumableWorkflow;
  const casterLabel = isConsumableWorkflow ? "Использовал" : "Кастер";
  const castResultLabel = isConsumableWorkflow ? "Результат броска" : "Результат каста";
  const castTotal = Number(ctx?.castTotal ?? 0) || 0;
  const nat20 = !!ctx?.nat20;
  const nat1 = !!ctx?.nat1;
  const rollHTML = String(ctx?.rollHTML ?? "");
  const cardFlavor = String(ctx?.cardFlavor ?? "");
  const saveAbilities = resolveSaveAbilities(ctx);
  const saveAbilityLabel = localizeSaveAbilityList(saveAbilities);
  const dc = Number(ctx?.dc ?? 0) || 0;
  const dcFormula = String(ctx?.dcFormula ?? "");
  const unresolved = getUnresolvedCount(ctx);
  const failedCount = getFailedTargetIds(ctx).length;
  const baseDamage = Number(ctx?.baseDamage ?? 0) || 0;
  const isDamageMode = !isHealLikeMode(ctx?.damageMode);
  const showCritAction = !!ctx?.nat20 && !isConsumableWorkflow && isDamageMode;
  const effectsSummaryHtml = renderAppliedEffectsSummary(ctx);
  const configuredEffectsHtml = buildConfiguredEffectsListHtml(resolveSpellItemFromCtx(ctx), { title: "Эффекты заклинания" });

  const targets = Array.isArray(ctx?.targets) ? ctx.targets : [];
  const perTarget = (ctx?.perTarget && typeof ctx.perTarget === "object") ? ctx.perTarget : {};

  const rows = targets.map((t) => {
    const tokenId = String(t.tokenId);
    const entry = perTarget[tokenId] || {};
    const resolved = String(entry.state) === "resolved";
    const disabled = resolved ? "disabled" : "";

    return `
      <div class="order-aoe-row" data-token-id="${tokenId}">
        <div class="order-aoe-left">
          <img class="order-aoe-portrait" src="${t.tokenImg ?? ""}" />
          <span class="order-aoe-name">${escapeHtml(t.tokenName ?? "—")}</span>
        </div>
        <div class="order-aoe-right">
          ${renderResultCell(entry)}
          ${resolved
      ? renderTargetActionButtons({
        tokenId,
        damageDisabled: !!entry.damageApplied || !baseDamage,
        effectsDisabled: !!entry.effectsApplied,
        showCrit: showCritAction
      }) + (entry.success === false ? renderExtraImpactsHtml(ctx?.extraImpacts, { targetTokenId: tokenId, targetActorId: t.actorId ?? "", attackerActorId: ctx?.casterActorId ?? "", nat20: !!ctx?.nat20, source: ctx?.spellName ?? "", compact: true }) : "")
      : `<div class="order-aoe-actions">
              <button
                class="order-spell-mass-save-roll order-aoe-btn"
                data-target-token-id="${tokenId}"
                title="Проверка (${escapeHtml(saveAbilityLabel)})"
                ${disabled}
              ><i class="fas fa-dice-d20"></i></button>
            </div>`
    }
        </div>
      </div>
    `;
  }).join("");

  return `
    <div class="chat-attack-message order-ranged order-aoe" data-order-spell-mass-save="1">
      <div class="attack-header" style="display:flex; gap:8px; align-items:center;">
        <img src="${spellImg}" alt="${escapeHtml(spellName)}" width="50" height="50" style="object-fit:cover;">
        <h3 style="margin:0;">${escapeHtml(spellName)}</h3>
      </div>

      <div class="attack-details">
        <p><strong>${casterLabel}:</strong> ${escapeHtml(resolveCasterName(ctx))}</p>
        <p><strong>Проверка цели:</strong> ${escapeHtml(saveAbilityLabel)}</p>
        <p><strong>Сложность (DC):</strong> ${dc} <span style="opacity:.8;">(${escapeHtml(dcFormula)})</span></p>
        <p><strong>${castResultLabel}:</strong> ${castTotal}${nat20 ? ` <span style="color:#c00;font-weight:700;">[КРИТ]</span>` : ""}${nat1 ? critFailTagHtml() : ""}</p>
        ${baseDamage ? `<p><strong>Базовое значение:</strong> ${Math.abs(baseDamage)}${nat20 ? ` <span class="order-aoe-x2">x2</span>` : ""}</p>` : ""}
        ${renderExtraImpactsSummary(ctx?.extraImpacts)}
        ${configuredEffectsHtml}
        <p><strong>Статус проверок:</strong> ${unresolved ? `ожидаются (${unresolved})` : "завершены"}; непрошли: ${failedCount}</p>
        <p class="order-roll-flavor">${cardFlavor}</p>
        <div class="inline-roll">${rollHTML}</div>
      </div>

      ${effectsSummaryHtml ? `<hr/>${effectsSummaryHtml}` : ""}

      <hr/>

      <div class="order-aoe-targets">
        <div class="order-aoe-head">
          <span>Цель</span>
          <span class="order-aoe-head-right">Сейв / Действия</span>
        </div>
        ${rows || `<div class="order-aoe-empty">Нет целей</div>`}
      </div>
    </div>
  `;
}

function resolveCasterName(ctx) {
  const casterToken = ctx?.casterTokenId ? canvas.tokens.get(ctx.casterTokenId) : null;
  const casterActor = casterToken?.actor ?? (ctx?.casterActorId ? game.actors.get(ctx.casterActorId) : null);
  return casterToken?.name ?? casterActor?.name ?? "—";
}

function resolveSpellItemFromCtx(ctx) {
  const casterToken = ctx?.casterTokenId ? canvas.tokens.get(ctx.casterTokenId) : null;
  const casterActor = casterToken?.actor ?? (ctx?.casterActorId ? game.actors.get(ctx.casterActorId) : null);
  const spellId = String(ctx?.spellId ?? "");
  if (!casterActor || !spellId) return null;
  return casterActor.items?.get?.(spellId) ?? null;
}

function getTargetActorFromCtx(ctx, tokenId) {
  const actorId = ctx?.targets?.find((t) => String(t.tokenId) === String(tokenId))?.actorId;
  return actorId ? game.actors.get(actorId) : null;
}

/** Запрос на исполнение GM. Если я GM — исполняю сразу, иначе отправляю (см. module/core/socket.js). */
async function emitToGM(payload) {
  if (game.user.isGM) return handleGMRequest(payload);
  const sent = await sendToGM("spellBus", payload);
  if (!sent) ui.notifications.error("Не найден GM для отправки запроса.");
}

async function handleGMRequest(payload) {
  const type = payload?.type;
  if (!type) return;

  if (type === "RESOLVE_SPELL_MASS_SAVE_TARGET") return gmResolveTargetSave(payload);
  if (type === "APPLY_SPELL_MASS_SAVE_TARGET_ACTION") return gmApplyTargetAction(payload);
}

export function registerOrderSpellMassSaveHandlers() {
  $(document)
    .off("click.order-spell-mass-save-roll")
    .on("click.order-spell-mass-save-roll", ".order-spell-mass-save-roll", onTargetSaveRollClick);

  $(document)
    .off("click.order-spell-mass-save-action")
    .on("click.order-spell-mass-save-action", ".order-spell-mass-save-action", onTargetActionClick);

  console.log("OrderSpellMassSave | Handlers registered");
}

export function registerOrderSpellMassSaveBus() {
  // Запросы игроков приходят через module/core/socket.js: веб-сокет, запасной путь — скрытое
  // сообщение в чат. Исполняет один активный GM. Чужие payload.type handleGMRequest игнорирует.
  registerGMHandler("spellBus", (payload) => handleGMRequest(payload));
}

export async function startSpellMassSaveWorkflow({
  casterActor,
  casterToken,
  spellItem,
  castRoll,
  rollSnapshot = null,
  rollMode,
  manualMod,
  rollFormulaRaw,
  rollFormulaValue,
  pipelineMode = false,
  pipelineContinuation = null,
  existingTemplateId = null
} = {}) {
  if (!casterActor || !spellItem) return false;

  const s = getSystem(spellItem);
  const isConsumableWorkflow = String(spellItem?.type ?? "").trim().toLowerCase() === "consumables";
  const delivery = String(s.DeliveryType || "utility").trim().toLowerCase();
  if (!pipelineMode && delivery !== "mass-save-check") return false;

  const saveAbilities = resolveSaveAbilities(s);
  if (!saveAbilities.length) {
    ui.notifications?.warn?.("У заклинания не задана характеристика проверки (SaveAbility/SaveAbilities).");
    return false;
  }

  const dcFormulaRaw = String(s.SaveDCFormula || "").trim();
  const dcFormula = (dcFormulaRaw.includes(",")
    ? (dcFormulaRaw.split(",").map((t) => t.trim()).filter(Boolean).pop() || "")
    : dcFormulaRaw
  );
  const dc = parseDCFormula(dcFormula, casterActor, spellItem);
  if (!Number.isFinite(dc)) {
    ui.notifications.warn(`Не удалось вычислить DC из формулы: "${dcFormula}".`);
    return false;
  }

  const { targetTokenIds } = await collectItemAoETargetIds({
    item: spellItem,
    casterToken,
    dialogTitle: "Цели заклинания",
    itemTypeLabel: "заклинания",
    existingTemplateId
  });

  const targets = (Array.isArray(targetTokenIds) ? targetTokenIds : [])
    .map((id) => canvas.tokens.get(String(id)))
    .filter((t) => !!t);

  if (!targets.length) {
    ui.notifications?.warn?.("Не выбрано ни одной цели для массовой проверки.");
    return false;
  }

  const nat20 = castRoll ? isNaturalTwenty(castRoll) : !!rollSnapshot?.nat20;
  const nat1 = castRoll ? isNaturalOne(castRoll) : !!rollSnapshot?.nat1;
  const rollHTML = castRoll ? await castRoll.render() : String(rollSnapshot?.html ?? "");
  const rollFormulaExtra = rollFormulaRaw
    ? [`формула: ${rollFormulaRaw} = ${formatSigned(rollFormulaValue)}`]
    : [];

  const cardFlavor = buildCombatRollFlavor({
    scene: "Магия",
    action: "Каст (массовая проверка)",
    source: `Заклинание: ${spellItem?.name ?? "—"}`,
    rollMode: rollMode ?? "normal",
    characteristic: rollFormulaRaw ? "формула" : "Magic",
    applyModifiers: true,
    manualMod: Number(manualMod ?? 0) || 0,
    effectsMod: 0,
    extra: [...rollFormulaExtra, `DC: ${dc}`],
    isCrit: nat20,
    isCritFail: nat1
  });

  const impact = getBaseImpactFromSystem(s);
  const extraImpacts = getExtraImpacts(s);
  let baseDamage = impact.signed;
  const perkSpellDmg = Number(casterActor?.system?._perkBonuses?.SpellDamage ?? 0) || 0;
  if (impact.mode === "damage" && perkSpellDmg) baseDamage += perkSpellDmg;

  const targetsCtx = targets.map((token) => {
    const actor = token?.actor ?? null;
    return {
      tokenId: token?.id ?? null,
      tokenName: token?.name ?? actor?.name ?? "—",
      tokenImg: token?.document?.texture?.src ?? actor?.img ?? "",
      actorId: actor?.id ?? null
    };
  }).filter((t) => !!t.tokenId);

  const perTarget = {};
  for (const target of targetsCtx) {
    perTarget[String(target.tokenId)] = {
      state: "awaitingSave",
      saveTotal: null,
      success: null,
      damageApplied: false,
      effectsApplied: false
    };
  }

  const ctx = {
    casterTokenId: casterToken?.id ?? null,
    casterActorId: casterActor?.id ?? null,
    spellId: spellItem?.id ?? null,
    spellName: spellItem?.name ?? "",
    spellImg: spellItem?.img ?? "",
    saveAbility: saveAbilities[0],
    saveAbilities,
    dcFormula,
    dc,
    castTotal: Number(castRoll?.total ?? rollSnapshot?.total ?? 0) || 0,
    nat20,
    nat1,
    isConsumableWorkflow,
    rollHTML,
    cardFlavor,
    baseDamage,
    damageMode: impact.mode,
    extraImpacts,
    targetTokenIds: targetsCtx.map((t) => t.tokenId),
    targets: targetsCtx,
    perTarget,
    effectsSummary: null,
    createdAt: Date.now()
  };

  const message = await ChatMessage.create({
    speaker: ChatMessage.getSpeaker({ actor: casterActor, token: casterToken }),
    content: `<div class="order-aoe-loading">Создаём массовую проверку...</div>`,
    style: CONST.CHAT_MESSAGE_STYLES.OTHER,
    flags: {
      Order: {
        [FLAG_MASS_SAVE]: ctx,
        ...(pipelineContinuation ? { pipelineContinuation } : {})
      }
    }
  });

  const ctx2 = foundry.utils.duplicate(ctx);
  ctx2.messageId = message.id;

  await message.update({
    content: renderContent(ctx2),
    [`flags.${FLAG_SCOPE}.${FLAG_MASS_SAVE}`]: ctx2
  });

  return true;
}

async function onTargetSaveRollClick(event) {
  event.preventDefault();

  const button = event.currentTarget;
  const messageId = button.closest?.(".message")?.dataset?.messageId;
  if (!messageId) return ui.notifications.error("Не удалось определить сообщение массовой проверки.");

  const message = game.messages.get(messageId);
  const ctx = message?.getFlag(FLAG_SCOPE, FLAG_MASS_SAVE);
  if (!ctx) return ui.notifications.error("Нет контекста массовой проверки.");

  const targetTokenId = String(button.dataset.targetTokenId || "");
  if (!targetTokenId) return ui.notifications.error("Не удалось определить цель проверки.");

  const entry = ctx?.perTarget?.[targetTokenId];
  if (!entry) return ui.notifications.warn("Эта цель не входит в массовую проверку.");
  if (String(entry.state) !== "awaitingSave") return ui.notifications.warn("Для этой цели проверка уже выполнена.");

  const targetToken = canvas.tokens.get(targetTokenId);
  const targetActor = targetToken?.actor ?? getTargetActorFromCtx(ctx, targetTokenId);
  if (!targetActor) return ui.notifications.error("Не найден актёр цели.");

  if (!(game.user.isGM || targetActor.isOwner)) {
    return ui.notifications.warn("Проверку может сделать только владелец цели (или GM).");
  }

  const availableSaveAbilities = resolveSaveAbilities(ctx);
  if (!availableSaveAbilities.length) {
    ui.notifications.warn("В сообщении не задана характеристика проверки.");
    return;
  }

  const defaultSaveAbility = pickAllowedSaveAbility(entry?.saveAbility ?? ctx.saveAbility, availableSaveAbilities);
  const defenseSetup = await promptDefenseRollSetup({
    title: `Защитный бросок: ${localizeSaveAbilityList(availableSaveAbilities)}`,
    characteristics: availableSaveAbilities,
    defaultCharacteristic: defaultSaveAbility
  });
  if (!defenseSetup) return;

  const selectedSaveAbility = pickAllowedSaveAbility(defenseSetup.characteristic, availableSaveAbilities);
  const roll = await rollActorCharacteristic(targetActor, selectedSaveAbility, {
    rollMode: defenseSetup.rollMode,
    manualModifier: defenseSetup.manualModifier
  });

  await emitToGM({
    type: "RESOLVE_SPELL_MASS_SAVE_TARGET",
    messageId,
    targetTokenId,
    saveTotal: Number(roll?.total ?? 0) || 0,
    saveNat1: isNaturalOne(roll),
    saveAbility: selectedSaveAbility
  });
}

async function onTargetActionClick(event) {
  event.preventDefault();

  const button = event.currentTarget;
  const messageId = button.closest?.(".message")?.dataset?.messageId;
  if (!messageId) return;

  const message = game.messages.get(messageId);
  const ctx = message?.getFlag(FLAG_SCOPE, FLAG_MASS_SAVE);
  if (!ctx) return ui.notifications.error("Нет контекста массовой проверки.");

  const casterToken = canvas.tokens.get(ctx.casterTokenId);
  const casterActor = casterToken?.actor ?? game.actors.get(ctx.casterActorId);
  if (!(game.user.isGM || casterActor?.isOwner)) {
    return ui.notifications.warn("Применить действие может GM или владелец кастера.");
  }

  const targetTokenId = String(button.dataset.targetTokenId || "");
  if (!targetTokenId) return ui.notifications.error("Не удалось определить цель.");
  const mode = String(button.dataset.mode || "armor").trim().toLowerCase();
  if (!mode) return;

  await emitToGM({
    type: "APPLY_SPELL_MASS_SAVE_TARGET_ACTION",
    messageId,
    targetTokenId,
    mode
  });
}

async function gmResolveTargetSave({ messageId, targetTokenId, saveTotal, saveNat1 = false, saveAbility }) {
  const message = game.messages.get(messageId);
  const ctx = message?.getFlag(FLAG_SCOPE, FLAG_MASS_SAVE);
  if (!message || !ctx) return;

  const tid = String(targetTokenId || "");
  if (!tid) return;

  const entry = ctx?.perTarget?.[tid];
  if (!entry) return;
  if (String(entry.state) === "resolved") return;

  const availableSaveAbilities = resolveSaveAbilities(ctx);
  const resolvedSaveAbility = pickAllowedSaveAbility(saveAbility ?? entry?.saveAbility ?? ctx.saveAbility, availableSaveAbilities);
  const total = Number(saveTotal ?? 0) || 0;
  const dc = Number(ctx.dc ?? 0) || 0;
  const success = total >= dc;

  const ctx2 = foundry.utils.duplicate(ctx);
  ctx2.messageId = message.id;
  ctx2.perTarget = {
    ...(ctx2.perTarget || {}),
    [tid]: {
      ...entry,
      state: "resolved",
      saveTotal: total,
      saveNat1: !!saveNat1,
      success,
      saveAbility: resolvedSaveAbility
    }
  };

  await message.update({
    content: renderContent(ctx2),
    [`flags.${FLAG_SCOPE}.${FLAG_MASS_SAVE}`]: ctx2
  });
}

async function gmApplyTargetAction({ messageId, targetTokenId, mode }) {
  const message = game.messages.get(messageId);
  const ctx = message?.getFlag(FLAG_SCOPE, FLAG_MASS_SAVE);
  if (!message || !ctx) return;

  const tid = String(targetTokenId || "");
  if (!tid) return;
  const entry = ctx?.perTarget?.[tid];
  if (!entry) return;
  if (String(entry.state) !== "resolved") return;

  const casterToken = canvas.tokens.get(ctx.casterTokenId);
  const casterActor = casterToken?.actor ?? game.actors.get(ctx.casterActorId);
  if (!casterActor) return;

  const spellItem = casterActor.items.get(ctx.spellId);
  if (!spellItem) return ui.notifications.warn("Заклинание не найдено у кастера.");

  const token = canvas.tokens.get(tid);
  const actor = token?.actor ?? getTargetActorFromCtx(ctx, tid);
  if (!actor) return;

  const normalizedMode = String(mode || "armor").trim().toLowerCase();
  if (normalizedMode === "effects") {
    if (entry.effectsApplied) return;

    const effectResult = await applySpellEffects({
      casterActor,
      targetActor: actor,
      spellItem,
      attackTotal: Number(ctx.castTotal ?? 0) || 0,
      silent: true
    });

    const appliedLogs = Array.isArray(effectResult?.appliedLogs)
      ? effectResult.appliedLogs.map((line) => String(line ?? "").trim()).filter(Boolean)
      : [];

    const rows = Array.isArray(ctx?.effectsSummary?.rows)
      ? foundry.utils.duplicate(ctx.effectsSummary.rows)
      : [];
    const row = {
      tokenId: tid,
      targetName: token?.name ?? actor?.name ?? "—",
      appliedLogs
    };
    const existingIndex = rows.findIndex((r) => String(r?.tokenId ?? "") === tid);
    if (existingIndex >= 0) rows[existingIndex] = row;
    else rows.push(row);

    const ctx2 = foundry.utils.duplicate(ctx);
    ctx2.messageId = message.id;
    ctx2.perTarget = {
      ...(ctx2.perTarget || {}),
      [tid]: {
        ...entry,
        effectsApplied: true
      }
    };
    ctx2.effectsSummary = { rows };
    await message.update({
      content: renderContent(ctx2),
      [`flags.${FLAG_SCOPE}.${FLAG_MASS_SAVE}`]: ctx2
    });
    return;
  }

  if (entry.damageApplied) return;

  const raw = Number(ctx.baseDamage ?? 0) || 0;
  if (!raw) return;

  const isHeal = String(ctx?.damageMode || "damage") === "heal";
  const isStress = isStressImpactMode(ctx?.damageMode);
  const isCritMode = normalizedMode === "crit";
  const damageBase = Math.abs(raw * (isCritMode ? 2 : 1));
  let applied = 0;
  if (isHeal || isStress) {
    applied = damageBase;
    if (normalizedMode === "half") applied = Math.ceil(applied / 2);
  } else {
    const armor = normalizedMode === "pierce" ? 0 : getArmorValueFromItems(actor);
    if (normalizedMode === "half" && ctx?.isConsumableWorkflow) {
      // Grenades: halve the incoming damage first, then subtract FULL armor.
      // This avoids implicitly halving armor via (damage - armor) / 2.
      applied = Math.max(0, Math.ceil(damageBase / 2) - armor);
    } else {
      applied = Math.max(0, damageBase - armor);
      if (normalizedMode === "half") applied = Math.ceil(applied / 2);
    }
  }

  if (isStress) {
    await gmApplyStressImpact({ token, actor, amount: applied, mode: ctx.damageMode, nat20: isCritMode, postChat: false });
  } else if (isHeal) {
    await applyHeal(actor, applied);
    canvas.interface.createScrollingText(token.center, `+${applied}`, { fontSize: 32, strokeThickness: 4 });
  } else {
    await applyDamage(actor, applied);
    canvas.interface.createScrollingText(token.center, `-${applied}`, { fontSize: 32, strokeThickness: 4 });
  }

  const ctx2 = foundry.utils.duplicate(ctx);
  ctx2.messageId = message.id;
  ctx2.perTarget = {
    ...(ctx2.perTarget || {}),
    [tid]: {
      ...entry,
      damageApplied: true
    }
  };
  await message.update({
    content: renderContent(ctx2),
    [`flags.${FLAG_SCOPE}.${FLAG_MASS_SAVE}`]: ctx2
  });
}
