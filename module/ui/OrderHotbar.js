/**
 * Order | Хотбар.
 * Предметы с листа перетаскиваются на панель макросов; макрос навыка, заклинания или оружия
 * запускает обычный поток броска. Подключается через registerOrderHotbarSupport() в Order.js.
 */
import { startSpellCast } from "../spells/OrderSpell.js";
import { startSkillUse } from "../skills/OrderSkill.js";
import { preparePayment } from "../core/action-economy.js";
import { startRangedAttack } from "../combat/OrderRange.js";
import { createMeleeAttackMessage } from "../combat/OrderMelee.js";
import { startConsumableUse } from "../items/OrderConsumable.js";
import { buildWeaponAttackFormula, getWeaponAttackEntries, getWeaponAttackEntryLabel, resolveWeaponAttackSelection } from "../combat/OrderWeaponAttackFormula.js";
import { attackLedgerHTML, bindAttackLedger, readAttackLedger } from "../combat/OrderAttackLedger.js";
import { getExternalRollModifierFromEffects } from "../core/effects.js";
import { normalizeReaction, REACTION_PAY, reactionTitle, reactionBannerHTML, reactionTokens, reactionRollMode } from "../combat/OrderReaction.js";

/* === Совместимость с Foundry VTT v13/v14 (миграция системы с v11) === */
const Dialog = foundry.appv1?.api?.Dialog ?? globalThis.Dialog;
const TextEditor = foundry.applications?.ux?.TextEditor?.implementation ?? globalThis.TextEditor;


const MODULE_ID = "Order";

function applyOrderInlineBold(text) {
  if (text == null) return "";
  // Custom markup: ||text|| -> <strong>text</strong>
  return String(text).replace(/\|\|([\s\S]+?)\|\|/g, "<strong>$1</strong>");
}


/**
 * Enables dragging items from the Order actor sheet to the Foundry hotbar.
 * When a macro is executed:
 *  - Skills/Spells/Weapons that can roll will perform the roll flow.
 *  - Everything else logs a simple message to chat.
 */
export function registerOrderHotbarSupport() {
  // 1) Hotbar drop handler (intercepts the default Item->Macro creation)
  // IMPORTANT: Foundry Hooks are synchronous; returning a Promise does NOT block default behavior.
  // Therefore this handler MUST be sync and return false immediately when we decide to handle the drop.
  Hooks.on("hotbarDrop", (bar, data, slot) => {
    try {
      if (!data || data.type !== "Item" || !data.uuid) return;

      // Resolve synchronously (v11 has fromUuidSync). For embedded items dragged from an actor sheet
      // this should be available instantly.
      const item = (typeof fromUuidSync === "function") ? fromUuidSync(data.uuid) : null;
      if (!item) return;

      // Only handle embedded items (dragged from actor sheets)
      if (!(item.parent instanceof Actor)) return;

      // Fire-and-forget (we already returned false to cancel default macro creation)
      _createOrAssignItemMacro(item, slot);
      return false;
    } catch (err) {
      console.error("Order | hotbarDrop handler error", err);
    }
  });

  // 2) Public macro API (called by the created macros)
  Hooks.once("ready", () => {
    try {
      game.Order = game.Order || {};
      game.Order.macros = game.Order.macros || {};
      game.Order.macros.useItem = _useOrderItemMacro;
    } catch (err) {
      console.error("Order | Could not register macro API", err);
    }
  });
}

async function _createOrAssignItemMacro(item, slot) {
  const uuid = item.uuid;
  const command = `(async () => { await game.Order?.macros?.useItem?.("${uuid}"); })();`;

  let macro = game.macros?.find((m) => m?.type === "script" && m?.command === command);
  if (!macro) {
    macro = await Macro.create(
      {
        name: item.name,
        type: "script",
        img: item.img,
        command,
        flags: {
          [MODULE_ID]: {
            itemMacro: { uuid }
          }
        }
      },
      { displaySheet: false }
    );
  } else {
    // Keep macro visuals in sync (helps when items were dragged before and macro got a default icon)
    const updates = {};
    if (macro.name !== item.name) updates.name = item.name;
    if (macro.img !== item.img) updates.img = item.img;
    if (Object.keys(updates).length) await macro.update(updates);
  }

  await game.user.assignHotbarMacro(macro, slot);
  return macro;
}

/**
 * Применить предмет актёра. options.reaction — реакция вне своего хода («Приговор», «Наказание»,
 * combat/OrderReaction.js): окно атаки оружием открывается в режиме реакции.
 */
async function _useOrderItemMacro(uuid, options = {}) {
  const reaction = normalizeReaction(options?.reaction);
  const item = await fromUuid(uuid);
  if (!item) {
    ui.notifications?.warn?.("Предмет не найден.");
    return;
  }

  const actor = item.parent;
  if (!actor) {
    ui.notifications?.warn?.("Актёр не найден.");
    return;
  }

  // --- Roll-capable entities ---
  if (item.type === "Skill") {
    return startSkillUse({ actor, skillItem: item });
  }

  if (item.type === "Spell") {
    return startSpellCast({ actor, spellItem: item });
  }

  if (item.type === "rangeweapon") {
    return startRangedAttack({ attackerActor: actor, weapon: item, reaction });
  }

  if (["weapon", "meleeweapon"].includes(item.type)) {
    return _showMeleeAttackRollDialog({ actor, weapon: item, reaction });
  }

  if (item.type === "Consumables") {
    return startConsumableUse({ actor, consumableItem: item });
  }

  // --- No dice -> just a chat log ---
  return _logItemToChat({ actor, item });
}

async function _logItemToChat({ actor, item }) {
  const speaker = ChatMessage.getSpeaker({ actor });
  const desc = await _extractDescription(item);

  const content = `
    <div class="chat-item-message">
      <div class="item-header" style="display:flex; gap:8px; align-items:center;">
        <img src="${item.img}" alt="${item.name}" width="36" height="36" style="border:0;"/>
        <h3 style="margin:0;">${item.name}</h3>
      </div>
      <p style="margin:6px 0 0 0;"><em>Действие выполнено.</em></p>
      ${desc ? `<hr/><div>${desc}</div>` : ""}
    </div>
  `;

  return ChatMessage.create({ speaker, content });
}

async function _extractDescription(item) {
  const sys = item?.system ?? {};
  const candidate =
    sys.Description ??
    sys.description ??
    sys.details ??
    sys?.data?.Description ??
    sys?.data?.description ??
    "";
  const raw = String(candidate ?? "").trim();
  const withBold = applyOrderInlineBold(raw);
  return withBold ? await TextEditor.enrichHTML(withBold) : "";
}

/* -------------------------------------------- */
/*  Melee weapon macro (dialog + roll + flow)    */
/* -------------------------------------------- */

function _showMeleeAttackRollDialog({ actor, weapon, reaction = null }) {
  const chars = getWeaponAttackEntries(weapon);
  // реакция — действие Защиты: выбора действия хода в окне нет
  const pay = reaction ? REACTION_PAY : preparePayment(actor, { kind: "melee", weapon, item: weapon });

  const hasChars = chars.length > 0;
  // «Из чего сложится бросок»: тот же блок, что в окне атаки с листа
  const ledgerCtx = { actor, weapon, kind: "melee", characteristics: chars };

  const content = `
    <form>
      ${reactionBannerHTML(reaction)}
      ${hasChars ? attackLedgerHTML(ledgerCtx) : "<p>Нужно добавить характеристику в оружие</p>"}
      <div class="form-group" style="display:flex; align-items:center; gap:8px;">
        <label style="display:flex; gap:8px; align-items:center;">
          <input type="checkbox" id="stealthAttack" />
          Скрытная атака (Скрытность с помехой против Знаний цели)
        </label>
      </div>
      ${pay.html}
    </form>
  `;

  const dialog = new Dialog({
    title: reaction ? reactionTitle(reaction, weapon.name) : `Атака — ${weapon.name}`,
    content,
    buttons: {
      roll: {
        label: "Атаковать",
        callback: (html) => {
          const L = readAttackLedger(html);
          const stealthAttack = html.find("#stealthAttack").is(":checked");
          _rollMeleeAttack({ actor, weapon, characteristic: L.characteristic, applyMods: true, customModifier: L.customModifier, rollMode: reactionRollMode(reaction, L.rollMode), stealthAttack, payment: pay.ticket(html), effectMod: L.effectMod, reaction });
        }
      },
      cancel: { label: "Отмена" }
    },
    default: "roll",
    render: (html) => { if (hasChars) bindAttackLedger(html, ledgerCtx); }
  });

  if (!hasChars) {
    Hooks.once("renderDialog", (app, html) => {
      if (app === dialog) html.find('button[data-button="roll"]').prop("disabled", true);
    });
  }

  dialog.render(true);
}

async function _rollMeleeAttack({ actor, weapon, characteristic, applyMods = true, customModifier = 0, rollMode = "normal", stealthAttack = false, payment = null, effectMod = null, reaction = null }) {
  const attackSelection = resolveWeaponAttackSelection({
    actor,
    weapon,
    selection: characteristic,
    applyModifiers: applyMods
  });

  // эффекты атаки: из окна (игрок мог снять отдельный эффект), иначе все включённые
  const attackEffectMod = !applyMods ? 0
    : Number.isFinite(effectMod) ? effectMod : getExternalRollModifierFromEffects(actor, "attack");
  // Same rule as in the sheet: apply penalties from OTHER unmet requirements.
  const requirementMod = applyMods
    ? _getWeaponRequirementPenalty({ actor, weapon, excludeCharacteristic: attackSelection.characteristic })
    : 0;

  const totalMod = attackSelection.characteristicModifier + attackEffectMod + requirementMod + (Number(customModifier) || 0);
  const formula = buildWeaponAttackFormula({
    rollMode,
    baseValue: attackSelection.baseValue,
    totalModifier: totalMod
  });

  const result = await new Roll(formula).roll();
  try {
    if ((foundry.audio?.AudioHelper ?? globalThis.AudioHelper) && CONFIG?.sounds?.dice) {
      (foundry.audio?.AudioHelper ?? globalThis.AudioHelper).play({ src: CONFIG.sounds.dice });
    }
  } catch (e) {
    // noop
  }

  // Реакция («Приговор», «Наказание») идёт вне своего хода: у ГМа выделен токен того, кто
  // ходит, а не того, кто отвечает. Поэтому атакующего и цель реакция называет сама.
  const viaReaction = reaction ? reactionTokens(reaction) : null;
  const targets = Array.from(game.user.targets || []);
  if (!viaReaction?.defender && targets.length !== 1) {
    ui.notifications.warn("Для атаки ближнего боя выбери ровно одну цель (клавиша T).");
    return;
  }
  const defenderToken = viaReaction?.defender ?? targets[0];

  const controlled = Array.from(canvas.tokens.controlled || []);
  const attackerToken = viaReaction?.attacker || controlled.find((t) => t.actor?.id === actor.id) || controlled[0] || null;
  if (!attackerToken) {
    ui.notifications.warn("Выдели своего токена (controlled), чтобы совершить атаку.");
    return;
  }

  const weaponDamage = weapon.system?.Damage || 0;

  await createMeleeAttackMessage({
    attackerActor: actor,
    attackerToken,
    defenderToken,
    weapon,
    characteristic: attackSelection.selectionLabel || characteristic,
    rollMode,
    applyModifiers: applyMods,
    customModifier,
    attackEffectMod,
    attackRoll: result,
    damage: weaponDamage,
    stealthAttack,
    reaction
  });
  await payment?.commit?.();
}

function _getExternalRollModifier(actor, kind) {
  const key = kind === "attack" ? "flags.Order.roll.attack" : "flags.Order.roll.defense";

  return Array.from(actor.effects ?? []).reduce((total, effect) => {
    if (!effect || effect.disabled) return total;
    const changes = Array.isArray(effect.changes) ? effect.changes : [];
    const bonus = changes
      .filter((c) => c.key === key)
      .reduce((sum, c) => sum + (Number(c.value) || 0), 0);
    return total + bonus;
  }, 0);
}

function _getWeaponRequirementPenalty({ actor, weapon, excludeCharacteristic = null }) {
  const reqs = Array.isArray(weapon.system?.RequiresArray) ? weapon.system.RequiresArray : [];
  const exclude = excludeCharacteristic ? String(excludeCharacteristic) : null;

  return reqs.reduce((penalty, r) => {
    const need = Number(r?.Requires) || 0;
    const c1 = String(r?.RequiresCharacteristic ?? "").trim();
    const c2 = String(r?.RequiresCharacteristicAlt ?? r?.RequiresCharacteristic2 ?? "").trim();
    const useOr = Boolean(r?.RequiresOr ?? r?.useOr ?? r?.or);

    if (!c1) return penalty;

    // OR requirement: satisfied if either characteristic meets the threshold.
    if (useOr && c2) {
      const have1 = Number(actor.system?.[c1]?.value ?? 0) || 0;
      const have2 = Number(actor.system?.[c2]?.value ?? 0) || 0;
      const best = Math.max(have1, have2);
      if (best >= need) return penalty;

      // If the chosen attack characteristic is one of the OR options, its penalty is already in char modifiers.
      if (exclude && (exclude === c1 || exclude === c2)) return penalty;

      return penalty - Math.max(0, need - best);
    }

    // Legacy/simple requirement
    if (exclude && c1 === exclude) return penalty;
    const have = Number(actor.system?.[c1]?.value ?? 0) || 0;
    return penalty - Math.max(0, need - have);
  }, 0);
}
