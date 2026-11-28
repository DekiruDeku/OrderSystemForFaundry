/**
 * Order | Заклинание со спасброском одной цели.
 * Цель бросает спасбросок против сложности заклинания; урон и эффекты применяет GM по шине
 * spellBus (RESOLVE_SPELL_SAVE, APPLY_SPELL_SAVE_DAMAGE, APPLY_SPELL_SAVE_EFFECTS).
 */
import { registerGMHandler, sendToGM } from "../core/socket.js";
import { getBaseImpact, isHealLikeMode, isStressImpactMode, impactWord, impactApplyLabel, impactHasPierce, gmApplyStressImpact, getExtraImpacts } from "../core/impact.js";
import { renderExtraImpactsHtml, renderExtraImpactsSummary } from "../mechanics/OrderExtraImpacts.js";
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
import { isNaturalTwenty, isNaturalOne, critFailTagHtml } from "../core/dice.js";
import { armorPotentialOf } from "../core/durability.js";


const FLAG_SCOPE = "Order";
const FLAG_SAVE = "spellSave";

export function registerOrderSpellSaveHandlers() {
  $(document)
    .off("click.order-spell-save-roll")
    .on("click.order-spell-save-roll", ".order-spell-save-roll", onSaveRollClick);

  $(document)
    .off("click.order-spell-save-apply")
    .on("click.order-spell-save-apply", ".order-spell-save-apply", onApplyClick);

  $(document)
    .off("click.order-spell-save-apply-effects")
    .on("click.order-spell-save-apply-effects", ".order-spell-save-apply-effects", onApplyEffectsClick);

  console.log("OrderSpellSave | Handlers registered");
}

export function registerOrderSpellSaveBus() {
  // Запросы игроков приходят через module/core/socket.js: веб-сокет, запасной путь — скрытое
  // сообщение в чат. Исполняет один активный GM. Чужие payload.type handleGMRequest игнорирует.
  registerGMHandler("spellBus", (payload) => handleGMRequest(payload));
}

/**
 * Entry point from OrderSpell.js after successful cast.
 */
export async function startSpellSaveWorkflow({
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
  targetTokenOverride = null,
  pipelineContinuation = null
}) {
  const s = getSystem(spellItem);
  const isConsumableWorkflow = String(spellItem?.type ?? "").trim().toLowerCase() === "consumables";
  const delivery = String(s.DeliveryType || "utility");
  if (!pipelineMode && delivery !== "save-check") return false;

  let targetToken = targetTokenOverride ?? null;
  if (targetToken && typeof targetToken === "string") {
    targetToken = canvas.tokens.get(String(targetToken)) ?? null;
  }

  if (!targetToken) {
    const targets = Array.from(game.user.targets ?? []);
    if (targets.length !== 1) {
      ui.notifications.warn("Для заклинания с проверкой нужно выбрать ровно 1 цель (target).");
      return false;
    }
    targetToken = targets[0];
  }

  const targetActor = targetToken?.actor;
  if (!targetActor) {
    ui.notifications.warn("Цель не имеет актёра.");
    return false;
  }

  const saveAbilities = resolveSaveAbilities(s);
  if (!saveAbilities.length) {
    ui.notifications.warn("У заклинания не задана характеристика проверки (SaveAbility/SaveAbilities).");
    return false;
  }
  const saveAbilityLabel = localizeSaveAbilityList(saveAbilities);

  const dcFormulaRaw = String(s.SaveDCFormula || "").trim();
  const dcFormula = (dcFormulaRaw.includes(",")
    ? (dcFormulaRaw.split(",").map(t => t.trim()).filter(Boolean).pop() || "")
    : dcFormulaRaw
  );

  const dc = parseDCFormula(dcFormula, casterActor, spellItem);

  if (!Number.isFinite(dc)) {
    ui.notifications.warn(`Не удалось вычислить DC из формулы: "${dcFormula}".`);
    return false;
  }

  const nat20 = castRoll ? isNaturalTwenty(castRoll) : !!rollSnapshot?.nat20;
  const nat1 = castRoll ? isNaturalOne(castRoll) : !!rollSnapshot?.nat1;
  const rollHTML = castRoll ? await castRoll.render() : String(rollSnapshot?.html ?? "");
  const rollFormulaExtra = rollFormulaRaw
    ? [`формула: ${rollFormulaRaw} = ${formatSigned(rollFormulaValue)}`]
    : [];

  const castFlavor = buildCombatRollFlavor({
    scene: "Магия",
    action: "Каст",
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


  const ctx = {
    casterTokenId: casterToken?.id ?? null,
    casterActorId: casterActor?.id ?? null,

    targetTokenId: targetToken?.id ?? null,
    targetActorId: targetActor?.id ?? null,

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

    ...(() => { const impact = getBaseImpactFromSystem(s); const perkSpellDmg = Number(casterActor?.system?._perkBonuses?.SpellDamage ?? 0) || 0; const signed = (impact.mode === "damage" ? (impact.signed + perkSpellDmg) : impact.signed); return { baseDamage: signed, damageMode: impact.mode, extraImpacts: getExtraImpacts(s) }; })(),
    state: "awaitingSave",
    createdAt: Date.now()
  };
  const casterLabel = isConsumableWorkflow ? "Использовал" : "Кастер";
  const castResultLabel = isConsumableWorkflow ? "Результат броска" : "Результат каста";
  const effectsPreviewHtml = buildConfiguredEffectsListHtml(spellItem, { title: "Эффекты заклинания" });

  const content = `
    <div class="order-spell-save-card">
      <div style="display:flex; gap:8px; align-items:center;">
        <img src="${ctx.spellImg}" width="50" height="50" style="object-fit:cover;">
        <h3 style="margin:0;">${ctx.spellName}</h3>
      </div>

      <p><strong>${casterLabel}:</strong> ${casterToken?.name ?? casterActor.name}</p>
      <p><strong>Цель:</strong> ${targetToken?.name ?? targetActor.name}</p>
      <p><strong>Проверка цели:</strong> ${saveAbilityLabel}</p>
      <p><strong>Сложность (DC):</strong> ${dc} <span style="opacity:.8;">(${escapeHtml(dcFormula)})</span></p>

      <p><strong>${castResultLabel}:</strong> ${ctx.castTotal}${ctx.nat20 ? ` <span style="color:#c00;font-weight:700;">[КРИТ]</span>` : ""}${ctx.nat1 ? critFailTagHtml() : ""}</p>
      <p class="order-roll-flavor">${castFlavor}</p>
      <div class="inline-roll">${rollHTML}</div>

      ${ctx.baseDamage ? `<p><strong>Базовое ${impactWord(ctx.damageMode)}:</strong> ${Math.abs(ctx.baseDamage)}</p>` : ""}
      ${renderExtraImpactsSummary(ctx.extraImpacts)}
      ${effectsPreviewHtml}

      <hr/>
      <p><strong>Действие цели:</strong></p>
      <button class="order-spell-save-roll">Сделать проверку${saveAbilities.length > 1 ? " (выбор характеристики)" : ` (${saveAbilityLabel})`}</button>
    </div>
  `;

  await ChatMessage.create({
    speaker: ChatMessage.getSpeaker({ actor: casterActor, token: casterToken }),
    content,
    style: CONST.CHAT_MESSAGE_STYLES.OTHER,
    flags: {
      Order: {
        [FLAG_SAVE]: ctx,
        ...(pipelineContinuation ? { pipelineContinuation } : {})
      }
    }
  });

  return true;
}

/* ----------------------------- UI handlers ----------------------------- */

async function onSaveRollClick(event) {
  event.preventDefault();

  const messageId = event.currentTarget.closest?.(".message")?.dataset?.messageId;
  if (!messageId) return ui.notifications.error("Не удалось определить сообщение.");

  const message = game.messages.get(messageId);
  const ctx = message?.getFlag(FLAG_SCOPE, FLAG_SAVE);
  if (!ctx) return ui.notifications.error("В сообщении нет контекста save-check.");

  if (ctx.state !== "awaitingSave") {
    ui.notifications.warn("Эта проверка уже разрешена.");
    return;
  }

  const targetToken = canvas.tokens.get(ctx.targetTokenId);
  const targetActor = targetToken?.actor ?? game.actors.get(ctx.targetActorId);
  if (!targetActor) return ui.notifications.error("Не найден актёр цели.");

  // Only target owner (or GM)
  if (!(game.user.isGM || targetActor.isOwner)) {
    ui.notifications.warn("Проверку может сделать только владелец цели (или GM).");
    return;
  }

  const availableSaveAbilities = resolveSaveAbilities(ctx);
  if (!availableSaveAbilities.length) {
    ui.notifications.warn("В сообщении не задана характеристика проверки.");
    return;
  }

  const defaultSaveAbility = pickAllowedSaveAbility(ctx.saveAbilityUsed ?? ctx.saveAbility, availableSaveAbilities);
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
  const total = Number(roll.total ?? 0);

  await emitToGM({
    type: "RESOLVE_SPELL_SAVE",
    messageId,
    saveTotal: total,
    saveNat1: isNaturalOne(roll),
    saveAbility: selectedSaveAbility
  });
}

async function onApplyClick(event) {
  event.preventDefault();
  const mode = event.currentTarget.dataset.mode; // armor | pierce

  const messageId = event.currentTarget.closest?.(".message")?.dataset?.messageId;
  if (!messageId) return;

  const message = game.messages.get(messageId);
  const dmgCtx = message?.getFlag("Order", "spellSaveDamage");
  if (!dmgCtx) return ui.notifications.error("В сообщении нет контекста урона save-check.");

  const casterToken = canvas.tokens.get(dmgCtx.casterTokenId);
  const casterActor = casterToken?.actor ?? game.actors.get(dmgCtx.casterActorId);
  if (!(game.user.isGM || casterActor?.isOwner)) {
    return ui.notifications.warn("Применить урон/лечение может GM или владелец кастера.");
  }

  await emitToGM({
    type: "APPLY_SPELL_SAVE_DAMAGE",
    sourceMessageId: dmgCtx.sourceMessageId,
    targetTokenId: dmgCtx.targetTokenId,
    baseDamage: dmgCtx.baseDamage,
    nat20: !!dmgCtx.nat20,
    mode
  });
}

async function onApplyEffectsClick(event) {
  event.preventDefault();

  const messageId = event.currentTarget.closest?.(".message")?.dataset?.messageId;
  if (!messageId) return;

  const message = game.messages.get(messageId);
  const effCtx = message?.getFlag("Order", "spellSaveEffects");
  if (!effCtx) return ui.notifications.error("В сообщении нет контекста эффектов.");

  const casterToken = canvas.tokens.get(effCtx.casterTokenId);
  const casterActor = casterToken?.actor ?? game.actors.get(effCtx.casterActorId);
  if (!(game.user.isGM || casterActor?.isOwner)) {
    return ui.notifications.warn("Применить эффекты может GM или владелец кастера.");
  }

  await emitToGM({
    type: "APPLY_SPELL_SAVE_EFFECTS",
    sourceMessageId: effCtx.sourceMessageId,
    casterActorId: effCtx.casterActorId,
    casterTokenId: effCtx.casterTokenId,
    targetActorId: effCtx.targetActorId,
    targetTokenId: effCtx.targetTokenId,
    spellId: effCtx.spellId,
    castTotal: effCtx.castTotal
  });
}

/* ----------------------------- GM bus ----------------------------- */

/** Запрос на исполнение GM. Если я GM — исполняю сразу, иначе отправляю (см. module/core/socket.js). */
async function emitToGM(payload) {
  if (game.user.isGM) return handleGMRequest(payload);
  const sent = await sendToGM("spellBus", payload);
  if (!sent) ui.notifications.error("Не найден GM для отправки запроса.");
}

async function handleGMRequest(payload) {
  const type = payload?.type;
  if (!type) return;

  if (type === "RESOLVE_SPELL_SAVE") return gmResolveSpellSave(payload);
  if (type === "APPLY_SPELL_SAVE_DAMAGE") return gmApplySpellSaveDamage(payload);
  if (type === "APPLY_SPELL_SAVE_EFFECTS") return gmApplySpellSaveEffects(payload);
}

async function gmResolveSpellSave({ messageId, saveTotal, saveNat1 = false, saveAbility }) {
  const message = game.messages.get(messageId);
  const ctx = message?.getFlag(FLAG_SCOPE, FLAG_SAVE);
  if (!message || !ctx) return;

  if (ctx.state === "resolved") return;

  const targetToken = canvas.tokens.get(ctx.targetTokenId);
  const targetActor = targetToken?.actor ?? game.actors.get(ctx.targetActorId);
  const casterToken = canvas.tokens.get(ctx.casterTokenId);
  const casterActor = casterToken?.actor ?? game.actors.get(ctx.casterActorId);
  if (!targetActor || !casterActor) return;

  const availableSaveAbilities = resolveSaveAbilities(ctx);
  const resolvedSaveAbility = pickAllowedSaveAbility(saveAbility ?? ctx.saveAbilityUsed ?? ctx.saveAbility, availableSaveAbilities);
  const dc = Number(ctx.dc ?? 0) || 0;
  const total = Number(saveTotal ?? 0) || 0;
  const totalText = formatCharacteristicCheckTotal(total);

  const success = total >= dc;

  await message.update({
    [`flags.${FLAG_SCOPE}.${FLAG_SAVE}.state`]: "resolved",
    [`flags.${FLAG_SCOPE}.${FLAG_SAVE}.saveTotal`]: total,
    [`flags.${FLAG_SCOPE}.${FLAG_SAVE}.success`]: success,
    [`flags.${FLAG_SCOPE}.${FLAG_SAVE}.saveAbilityUsed`]: resolvedSaveAbility
  });

  const abilityLabel = resolvedSaveAbility ? game.i18n.localize(resolvedSaveAbility) : "—";
  await ChatMessage.create({
    speaker: ChatMessage.getSpeaker({ actor: targetActor, token: targetToken }),
    content: `<p><strong>${targetToken?.name ?? targetActor.name}</strong> делает проверку <strong>${abilityLabel}</strong>: ${totalText} против DC ${dc} → <strong>${success ? "УСПЕХ" : "ПРОВАЛ"}</strong>${saveNat1 ? critFailTagHtml() : ""}.</p>`,
    style: CONST.CHAT_MESSAGE_STYLES.OTHER
  });

  // По твоим правилам нет "половины урона при успехе".
  // Поэтому базовый урон/лечение и эффекты даём кнопками только на ПРОВАЛ (MVP).
  if (success) return;

  const baseDamage = Number(ctx.baseDamage ?? 0) || 0;
  const nat20 = !!ctx.nat20;

  if (baseDamage || ctx.extraImpacts?.length) {
    const critNote = nat20 ? `<p style="color:#c00;"><strong>КРИТ:</strong> урон/лечение ×2.</p>` : "";
    await ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ actor: casterActor, token: casterToken }),
      content: `
        <div class="order-spell-save-apply-card">
          <p><strong>Применить урон/лечение:</strong> ${ctx.spellName}</p>
          <p><strong>Цель:</strong> ${targetToken?.name ?? targetActor.name}</p>
          ${baseDamage ? `<p><strong>База (${impactWord(ctx.damageMode)}):</strong> ${Math.abs(baseDamage)}</p>` : ""}
          ${critNote}
          ${baseDamage ? `<button class="order-spell-save-apply" data-mode="armor">${impactApplyLabel(ctx.damageMode)}</button>` : ""}
          ${!baseDamage || !impactHasPierce(ctx.damageMode) ? "" : `<button class="order-spell-save-apply" data-mode="pierce">Урон сквозь броню</button>`}
${renderExtraImpactsHtml(ctx.extraImpacts, { targetTokenId: ctx.targetTokenId ?? "", targetActorId: ctx.targetActorId ?? "", attackerActorId: ctx.casterActorId ?? "", nat20: !!ctx.nat20, source: ctx.spellName ?? "" })}
        </div>
      `,
      style: CONST.CHAT_MESSAGE_STYLES.OTHER,
      flags: {
        Order: {
          spellSaveDamage: {
            sourceMessageId: messageId,
            casterTokenId: ctx.casterTokenId,
            casterActorId: ctx.casterActorId,
            targetTokenId: ctx.targetTokenId,
            baseDamage,
            damageMode: ctx.damageMode || "damage",
            nat20
          }
        }
      }
    });
  }

  // Эффекты (debuff/text) — тоже только на провал (MVP)
  await ChatMessage.create({
    speaker: ChatMessage.getSpeaker({ actor: casterActor, token: casterToken }),
    content: `
      <div class="order-spell-save-effects-card">
        <p><strong>Эффекты заклинания:</strong> ${ctx.spellName}</p>
        <p><strong>Цель:</strong> ${targetToken?.name ?? targetActor.name}</p>
        <button class="order-spell-save-apply-effects">Применить эффекты</button>
      </div>
    `,
    style: CONST.CHAT_MESSAGE_STYLES.OTHER,
    flags: {
      Order: {
        spellSaveEffects: {
          sourceMessageId: messageId,
          casterTokenId: ctx.casterTokenId,
          casterActorId: ctx.casterActorId,
          targetTokenId: ctx.targetTokenId,
          targetActorId: ctx.targetActorId,
          spellId: ctx.spellId,
          castTotal: ctx.castTotal
        }
      }
    }
  });
}

async function gmApplySpellSaveDamage({ sourceMessageId, targetTokenId, baseDamage, damageMode, nat20, mode }) {
  // anti-double apply on source message
  if (sourceMessageId) {
    const src = game.messages.get(sourceMessageId);
    const ctx = src?.getFlag(FLAG_SCOPE, FLAG_SAVE);
    if (ctx?.damageApplied) return;
    if (src) await src.update({ [`flags.${FLAG_SCOPE}.${FLAG_SAVE}.damageApplied`]: true });
  }

  const token = canvas.tokens.get(targetTokenId);
  const actor = token?.actor;
  if (!token || !actor) return;

  const raw = Number(baseDamage ?? 0) || 0;

  const critMult = nat20 ? 2 : 1;

  if (isStressImpactMode(damageMode)) {
    await gmApplyStressImpact({ token, actor, amount: Math.abs(raw) * critMult, mode: damageMode, nat20 });
    return;
  }

  // convention: positive = damage, negative = healing
  const isHeal = String(damageMode || "damage") === "heal";

  if (isHeal) {
    const heal = Math.abs(raw) * critMult;
    await applyHeal(actor, heal);
    canvas.interface.createScrollingText(token.center, `+${heal}`, { fontSize: 32, strokeThickness: 4 });
    if (shouldPostHpChatLog(actor)) {
      await ChatMessage.create({
        speaker: ChatMessage.getSpeaker({ actor }),
        content: `<p><strong>${token.name}</strong> получает лечение: <strong>${heal}</strong>${nat20 ? " <strong>(КРИТ ×2)</strong>" : ""}.</p>`,
        style: CONST.CHAT_MESSAGE_STYLES.OTHER
      });
    }
    return;
  }

  const damageBase = raw * critMult;
  const armor = (mode === "armor") ? getArmorValueFromItems(actor) : 0;
  const applied = Math.max(0, damageBase - armor);

  await applyDamage(actor, applied);
  canvas.interface.createScrollingText(token.center, `-${applied}`, { fontSize: 32, strokeThickness: 4 });

  if (shouldPostHpChatLog(actor)) {
    await ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ actor }),
      content: `<p><strong>${token.name}</strong> получает урон: <strong>${applied}</strong>${nat20 ? " <strong>(КРИТ ×2)</strong>" : ""}${mode === "armor" ? ` (броня ${armor})` : " (сквозь броню)"}.</p>`,
      style: CONST.CHAT_MESSAGE_STYLES.OTHER
    });
  }
}

async function gmApplySpellSaveEffects({ sourceMessageId, casterActorId, casterTokenId, targetActorId, targetTokenId, spellId, castTotal }) {
  // anti-double apply on source
  if (sourceMessageId) {
    const src = game.messages.get(sourceMessageId);
    const ctx = src?.getFlag(FLAG_SCOPE, FLAG_SAVE);
    if (ctx?.effectsApplied) return;
    if (src) await src.update({ [`flags.${FLAG_SCOPE}.${FLAG_SAVE}.effectsApplied`]: true });
  }

  const casterToken = canvas.tokens.get(casterTokenId);
  const casterActor = casterToken?.actor ?? game.actors.get(casterActorId);

  const targetToken = canvas.tokens.get(targetTokenId);
  const targetActor = targetToken?.actor ?? game.actors.get(targetActorId);

  if (!casterActor || !targetActor) return;

  const spellItem = casterActor.items.get(spellId);
  if (!spellItem) {
    ui.notifications?.warn?.("Заклинание не найдено у кастера.");
    return;
  }

  await applySpellEffects({
    casterActor,
    targetActor,
    spellItem,
    attackTotal: Number(castTotal ?? 0) || 0
  });
}

/* ----------------------------- DC parser ----------------------------- */

function parseDCFormula(formula, casterActor, spellItem) {
  const f = String(formula ?? "").trim();
  if (!f) return NaN;

  const val = evaluateDamageFormula(f, casterActor, spellItem);
  return Number.isFinite(val) ? val : NaN;
}

function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

/* ----------------------------- Common helpers ----------------------------- */

function getSystem(obj) {
  return obj?.system ?? obj?.data?.system ?? {};
}

function shouldPostHpChatLog(actor) {
  return String(actor?.type ?? "").trim().toLowerCase() !== "npc";
}


function getBaseImpactFromSystem(sys) {
  const amount = Math.max(0, Number(sys?.Damage ?? 0) || 0);
  const { mode, signed } = getBaseImpact(sys);
  return { amount, mode, signed };
}

function getItemSystem(item) {
  return item?.system ?? item?.data?.system ?? {};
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
  const flavor = buildCombatRollFlavor({
    scene: "Магия",
    action: "Сейв",
    source: "Проверка цели",
    rollMode,
    characteristic: attribute,
    applyModifiers: true,
    manualMod: Number(manualModifier ?? 0) || 0
  });

  if (isActorCharacteristicHidden(actor, attribute)) {
    const autoRoll = makeAutoSuccessRoll(actor, attribute, { flavor });
    await autoRoll.toMessage({
      speaker: ChatMessage.getSpeaker({ actor }),
      flavor
    });
    return autoRoll;
  }

  const { value, mods } = getCharacteristicValueAndMods(actor, attribute);

  const parts = [getDefenseD20Formula(rollMode)];
  if (value) parts.push(value > 0 ? `+ ${value}` : `- ${Math.abs(value)}`);
  if (mods) parts.push(mods > 0 ? `+ ${mods}` : `- ${Math.abs(mods)}`);
  if (manualModifier) parts.push(manualModifier > 0 ? `+ ${manualModifier}` : `- ${Math.abs(manualModifier)}`);

  const roll = await new Roll(parts.join(" ")).roll();

  await roll.toMessage({
    speaker: ChatMessage.getSpeaker({ actor }),
    flavor
  });

  return roll;
}

function getArmorValueFromItems(actor) {
  const items = actor?.items ?? [];
  const equipped = items.filter(i => {
    if (!i) return false;
    if (i.type !== "Armor") return false;
    const sys = getItemSystem(i);
    return !!(sys?.isEquiped && sys?.isUsed);
  });

  let best = 0;
  for (const a of equipped) {
    const sys = getItemSystem(a);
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
