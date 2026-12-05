import { registerGMHandler, sendToGM } from "../core/socket.js";
import { castDefensiveSpellDefense, getDefensiveReactionSpells } from "../spells/OrderSpellDefenseReaction.js";
import { rollDefensiveSkillDefense, getDefensiveReactionSkills } from "../skills/OrderSkillDefenseReaction.js";
import { buildCombatRollFlavor } from "../mechanics/OrderRollFlavor.js";
import { collectWeaponAoETargetIds } from "./OrderWeaponAoE.js";
import { getDefenseD20Formula, promptDefenseRollSetup } from "../apps/OrderDefenseRollDialog.js";
import { coverNote, withCoverNote } from "./OrderCover.js";
import { buildWeaponAttackFormula, getWeaponAttackEntries, getWeaponAttackEntryLabel, resolveWeaponAttackSelection } from "./OrderWeaponAttackFormula.js";
import { applyComputedDamageToItem } from "../mechanics/OrderDamageFormula.js";
import { applySpellEffects, normalizeConfiguredEffects } from "../spells/OrderSpellEffects.js";
import { formatCharacteristicCheckTotal, isActorCharacteristicHidden, makeAutoSuccessRoll } from "../mechanics/OrderHiddenCharacteristic.js";
import { getStoredDodgeState, storeDodgeState, summarizeDefenseRoll } from "./OrderDodgeState.js";
import { getActorArmorDefenseBonus } from "./OrderArmorDefenseBuff.js";
import { isNaturalOne, resolveDefenseHit, critFailDefenseHtml, critFailAoECell, critFailTagHtml } from "../core/dice.js";
import { getExternalRollModifierFromEffects } from "../core/effects.js";
import { attackLedgerHTML, bindAttackLedger, readAttackLedger } from "./OrderAttackLedger.js";
import { preparePayment } from "../core/action-economy.js";
import { armorPotentialOf } from "../core/durability.js";
import { normalizePreciseHit, resolvePreciseHit } from "./OrderPreciseHit.js";
import { renderDurabilityButton } from "../items/OrderDurability.js";
import { exchangeFlags } from "../mechanics/OrderExchange.js";
import { hpContext, damageNote } from "../core/hp-ledger.js";
import { normalizeReaction, REACTION_PAY, reactionTitle, reactionBannerHTML, reactionTokens, reactionRollMode, reactionCardLine } from "./OrderReaction.js";

/* === Совместимость с Foundry VTT v13/v14 (миграция системы с v11) === */
const Dialog = foundry.appv1?.api?.Dialog ?? globalThis.Dialog;



/**
 * OrderRanged.js
 * Диалог настройки атаки дальнего боя + создание чат-сообщения атаки.
 * (Дальнейшая обработка попадания/защиты будет добавлена позже.)
 */

const FLAG_SCOPE = "Order";
const FLAG_KEY = "rangedAttack";
const AUTO_FAIL_ATTACK_BELOW = 10;
const MASS_ATTACK_TAG_KEY = "массовая атака";
const L_SWING_TAG_KEY = "г-образный взмах";
const L_SWING_AOE_SHAPE = "l-swing";

export function registerOrderRangedHandlers() {
  $(document)
    .off("click.order-ranged-defense")
    .on("click.order-ranged-defense", ".order-ranged-defense", onRangedDefenseClick);

  $(document)
    .off("click.order-ranged-apply-damage")
    .on("click.order-ranged-apply-damage", ".order-ranged-apply-damage", onApplyRangedDamageClick);

  $(document)
    .off("click.order-ranged-stealth")
    .on("click.order-ranged-stealth", ".order-ranged-stealth", onRangedStealthClick);

  // ЭМП: отталкивание цели и мгновенный повторный выстрел
  $(document)
    .off("click.order-ranged-precise-knockback")
    .on("click.order-ranged-precise-knockback", ".order-ranged-precise-knockback", onPreciseKnockbackClick);
  $(document)
    .off("click.order-ranged-precise-instant")
    .on("click.order-ranged-precise-instant", ".order-ranged-precise-instant", onPreciseInstantClick);

  console.log("OrderRanged | Handlers registered");
}


export function registerOrderRangedBus() {
  // Запросы игроков приходят через module/core/socket.js: веб-сокет, запасной путь — скрытое
  // сообщение в чат. Исполняет один активный GM. Чужие payload.type handleGMRequest игнорирует.
  registerGMHandler("rangedBus", (payload) => handleGMRequest(payload));
}



function getGmWhisperRecipients() {
  const gmIds = game.users?.filter(u => u.isGM).map(u => u.id) ?? [];
  // чтобы атакующий тоже видел "скрытую" атаку
  const selfId = game.user?.id ? [game.user.id] : [];
  return Array.from(new Set([...gmIds, ...selfId]));
}

function clampInt(n, min, max) {
  // n может быть строкой/пустым/NaN — нормализуем
  const x = Number.parseInt(String(n ?? "").trim(), 10);
  const safe = Number.isFinite(x) ? x : min;
  return Math.min(max, Math.max(min, safe));
}


function getWeaponRateOfFire(weapon) {
  // Поддерживаем оба варианта ключа (старый и текущий из листа)
  const raw =
    weapon?.system?.Rateoffire ??
    weapon?.system?.["Rate of fire"] ??
    0;

  const rof = Number(raw);
  return Number.isFinite(rof) && rof > 0 ? Math.floor(rof) : 1;
}


function getWeaponAmmo(weapon) {
  // В template.json это поле называется "Magazine"
  const ammo = Number(weapon?.system?.["Magazine"] ?? 0);
  return Number.isFinite(ammo) ? Math.floor(ammo) : 0;
}

function normalizeTagKeySafe(raw) {
  // Используем общий нормализатор из registry, если он доступен
  const fn = game?.OrderTags?.normalize;
  if (typeof fn === "function") return fn(raw);

  // Fallback (если registry ещё не инициализирован)
  return String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

function weaponHasTag(weapon, tagKey) {
  const tags = Array.isArray(weapon?.system?.tags) ? weapon.system.tags : [];
  const want = normalizeTagKeySafe(tagKey);
  if (!want) return false;
  return tags.some(t => normalizeTagKeySafe(t) === want);
}

const ARMOR_IGNORE_TAG_PREFIXES = Object.freeze([
  "игнорирование брони",
  "игнорировнаие брони"
]);

const LEGACY_FIXED_IGNORE_ARMOR_TAGS = Object.freeze([
  "пронзание",
  "удар в сочленение"
]);

const AUTO_FIRE_TAG_PREFIXES = Object.freeze([
  "автомат"
]);

function extractArmorIgnoreValueFromTag(rawTag) {
  const normalized = normalizeTagKeySafe(rawTag);
  if (!normalized) return 0;

  if (LEGACY_FIXED_IGNORE_ARMOR_TAGS.includes(normalized)) return 10;

  const matchedPrefix = ARMOR_IGNORE_TAG_PREFIXES.find((prefix) =>
    normalized === prefix ||
    normalized.startsWith(`${prefix} `) ||
    normalized.startsWith(`${prefix}:`)
  );
  if (!matchedPrefix) return 0;

  const tail = normalized.slice(matchedPrefix.length);
  const match = tail.match(/-?\d+(?:[.,]\d+)?/);
  if (!match) return 0;

  const parsed = Number(String(match[0]).replace(",", "."));
  if (!Number.isFinite(parsed)) return 0;

  return Math.max(0, Math.floor(parsed));
}

function getWeaponArmorIgnoreValue(weapon) {
  const sys = getItemSystem(weapon);
  const tags = Array.isArray(sys?.tags) ? sys.tags : [];

  let best = 0;
  for (const tag of tags) {
    const value = extractArmorIgnoreValueFromTag(tag);
    if (value > best) best = value;
  }

  return best;
}

function extractAutoFireBonusFromTag(rawTag) {
  const normalized = normalizeTagKeySafe(rawTag);
  if (!normalized) return 0;

  const matchedPrefix = AUTO_FIRE_TAG_PREFIXES.find((prefix) =>
    normalized === prefix ||
    normalized.startsWith(`${prefix} `) ||
    normalized.startsWith(`${prefix}:`)
  );
  if (!matchedPrefix) return 0;

  const tail = normalized.slice(matchedPrefix.length);
  const match = tail.match(/-?\d+(?:[.,]\d+)?/);
  if (!match) return 1;

  const parsed = Number(String(match[0]).replace(",", "."));
  if (!Number.isFinite(parsed)) return 1;

  return Math.max(0, Math.floor(parsed));
}

function getWeaponAutoFireBonus(weapon) {
  const sys = getItemSystem(weapon);
  const tags = Array.isArray(sys?.tags) ? sys.tags : [];

  let best = 0;
  for (const tag of tags) {
    const value = extractAutoFireBonusFromTag(tag);
    if (value > best) best = value;
  }

  return best;
}

function weaponCanUseMassAttack(weapon) {
  if (!weaponHasTag(weapon, MASS_ATTACK_TAG_KEY)) return false;

  const shape = String(weapon?.system?.AoEShape || "").trim().toLowerCase();
  if (shape === L_SWING_AOE_SHAPE && weaponHasTag(weapon, L_SWING_TAG_KEY)) return true;

  return Number(weapon?.system?.AoESize ?? 0) > 0;
}

/**
 * Рассчитать модификаторы атаки аналогично melee (как в OrderPlayerSheet._rollAttack),
 * но дополнительно учесть штраф за количество пуль.
 */
function buildRangedAttackRollFormula({
  attackerActor,
  weapon,
  characteristic,
  applyModifiers,
  customModifier,
  rollMode,
  bullets,
  bulletPenaltyPerExtra = 1,
  effectMod = null
}) {
  const attackSelection = resolveWeaponAttackSelection({
    actor: attackerActor,
    weapon,
    selection: characteristic,
    applyModifiers
  });

  // внешний мод атаки (AE): из окна атаки (игрок мог снять отдельный эффект), иначе все включённые
  const attackEffectMod = !applyModifiers ? 0
    : Number.isFinite(effectMod) ? effectMod : getExternalRollModifierFromEffects(attackerActor, "attack");

  // Штраф за доп. пули: каждая пуля сверх первой даёт -1 к итогу,
  // но некоторые теги (например "Крупный калибр") могут усиливать штраф.
  const bulletsCount = Math.max(1, Number(bullets) || 1);
  const perExtra = Math.max(1, Number(bulletPenaltyPerExtra) || 1);
  const bulletPenalty = -Math.max(0, bulletsCount - 1) * perExtra;
  const autoFireBonus = bulletsCount > 1 ? getWeaponAutoFireBonus(weapon) : 0;

  const totalMod =
    (Number(attackSelection.characteristicModifier) || 0) +
    (Number(attackEffectMod) || 0) +
    (Number(customModifier) || 0) +
    (Number(bulletPenalty) || 0) +
    (Number(autoFireBonus) || 0);

  return {
    formula: buildWeaponAttackFormula({
      rollMode,
      baseValue: attackSelection.baseValue,
      totalModifier: totalMod
    }),
    bulletPenalty,
    autoFireBonus,
    attackEffectMod,
    attackSelection
  };
}

/**
 * Создать чат-сообщение атаки дальнего боя (пока без защиты/попадания).
 */
async function createRangedAttackMessage({
  attackerActor,
  attackerToken,
  defenderToken,
  weapon,
  characteristic,
  attackRoll,

  rollMode = "normal",
  applyModifiers = true,
  customModifier = 0,
  attackEffectMod = 0,

  bullets,
  bulletPenalty,
  autoFireBonus = 0,
  baseDamage,
  hidden,
  isCrit,
  reaction = null
}) {

  const attackTotal = Number(attackRoll?.total ?? 0);
  const attackNat1 = isNaturalOne(attackRoll);
  const autoFail = attackTotal < AUTO_FAIL_ATTACK_BELOW;

  const bulletsCount = Number(bullets) || 1;
  const weaponDamage = (Number(baseDamage) || 0) + (Number(attackerActor?.system?._perkBonuses?.WeaponDamage ?? 0) || 0);
  const damagePotential = weaponDamage * bulletsCount;

  const charText = String(characteristic ?? "").trim() || "—";

  const cardFlavor = buildCombatRollFlavor({
    scene: "Дальний бой",
    action: reaction ? reaction.label : (hidden ? "Атака (скрытная)" : "Атака"),
    source: `Оружие: ${weapon?.name ?? "—"}`,
    rollMode,
    characteristic,
    applyModifiers: !!applyModifiers,
    manualMod: Number(customModifier) || 0,
    effectsMod: (applyModifiers ? Number(attackEffectMod) || 0 : 0),
    extra: [
      `пули: ${bulletsCount}${bulletPenalty ? ` (штраф ${bulletPenalty})` : ""}${autoFireBonus ? ` (автомат +${autoFireBonus})` : ""}`,
      characteristic && characteristic !== "—" ? `основа: ${characteristic}` : ""
    ].filter(Boolean),
    isCrit: !!isCrit,
    isCritFail: attackNat1
  });
  const rollHTML = attackRoll ? await attackRoll.render() : "";

  const defenderActor = defenderToken?.actor ?? game.actors.get(defenderToken?.actor?.id ?? null);
  const shieldAvailable = defenderActor ? actorHasEquippedWeaponTag(defenderActor, "shield") : false;

  // ЭМП: порог и условия считаем сразу, при попадании карточка урона покажет кнопки эффекта
  const precise = buildPreciseCtx(weapon, { attackTotal, bullets: bulletsCount, defenderActor, autoFail });


  const staminaBlockBtn = shieldAvailable
    ? `<button class="order-ranged-defense" data-defense="block-stamina">Блок (Stamina)</button>`
    : "";

  const strengthBlockBtn = shieldAvailable
    ? `<button class="order-ranged-defense" data-defense="block-strength">Блок (Strength)</button>`
    : "";

  const stealthSection = hidden ? `
    <hr/>
    <div class="stealth-buttons">
      <p><strong>Скрытая атака:</strong> выбери вариант проверки</p>
      <button class="order-ranged-stealth" data-stealth="dis">Помеха</button>
      <button class="order-ranged-stealth" data-stealth="normal">Обычный</button>
      <div style="font-size:12px; opacity:0.8; margin-top:6px;">
        Проверка: <strong>Stealth</strong> атакующего против <strong>Knowledge</strong> цели.
        Успех только если Stealth &gt; Knowledge (равенство = провал).
        При успехе урон каждой пули × 1.5.
      </div>
    </div>
  ` : "";


  const content = `
    <div class="chat-attack-message order-ranged" data-order-ranged-attack="1">
      <div class="attack-header" style="display:flex; gap:8px; align-items:center;">
        <img src="${weapon?.img ?? ""}" alt="${weapon?.name ?? ""}" width="50" height="50" style="object-fit:cover;">
        <h3 style="margin:0;">${reaction ? `${reaction.label}: ` : ""}${weapon?.name ?? "Дальняя атака"}</h3>
      </div>

      <div class="attack-details">
        ${reactionCardLine(reaction)}
        <p><strong>Цель:</strong> ${defenderToken?.name ?? "—"}</p>
        <p><strong>Характеристика атаки:</strong> ${charText}</p>
        <p><strong>Пули:</strong> ${bulletsCount} (штраф к броску: ${bulletPenalty})</p>
        ${autoFireBonus ? `<p><strong>Автомат:</strong> бонус к броску +${autoFireBonus}</p>` : ""}
        <p><strong>Урон оружия (база):</strong> ${weaponDamage}</p>
        <p><strong>Урон (потенциал):</strong> ${damagePotential}</p>
        <p><strong>Результат атаки:</strong> ${attackTotal}${attackNat1 ? critFailTagHtml() : ""}</p>
        ${autoFail ? `<p style="color:#b00;"><strong>Авто-провал:</strong> итог < ${AUTO_FAIL_ATTACK_BELOW}</p>` : ""}
        <p class="order-roll-flavor">${cardFlavor}</p>
        <div class="inline-roll">${rollHTML}</div>
      </div>
      ${renderPreciseBlock(precise, { phase: "attack" })}

      ${stealthSection}

      
      <hr/>

      ${autoFail
      ? `<p style="color:#b00;"><strong>Атака автоматически провалена</strong> (итог ${attackTotal} < ${AUTO_FAIL_ATTACK_BELOW}). Реакции цели не применяются.</p>`
      : `
          <div class="defense-buttons">
                <p><strong>Защита цели:</strong> выбери реакцию</p>
              <button class="order-ranged-defense" data-defense="dodge">Уворот (Dexterity)</button>
              ${strengthBlockBtn}
              ${staminaBlockBtn}
              <div class="order-defense-spell-row" style="display:none; gap:6px; align-items:center; margin-top:6px;">
                <select class="order-defense-spell-select" style="min-width:220px;"></select>
                <button class="order-ranged-defense" data-defense="spell">Защита заклинанием</button>
              </div>
              <div class="order-defense-skill-row" style="display:none; gap:6px; align-items:center; margin-top:6px;">
                <select class="order-defense-skill-select" style="flex:1; min-width:180px;"></select>
                <button class="order-ranged-defense" data-defense="skill" style="flex:0 0 auto; white-space:nowrap;">
                  Защита навыком
                </button>
              </div>
          </div>
        `
    }
    </div>
  `;

  const ctx = {
    attackerTokenId: attackerToken?.id ?? null,
    attackerActorId: attackerActor?.id ?? null,

    defenderTokenId: defenderToken?.id ?? null,
    defenderActorId: defenderToken?.actor?.id ?? null,

    weaponId: weapon?.id ?? null,
    sourceItemType: String(weapon?.type ?? ""),
    weaponName: weapon?.name ?? "",
    weaponImg: weapon?.img ?? "",
    weaponUuid: weapon?.uuid ?? null,

    characteristic: characteristic ?? null,
    attackTotal,
    isCrit: !!isCrit,
    attackNat1,
    hidden: !!hidden,
    damageMultiplier: 1,
    stealth: null,
    bullets: bulletsCount,
    bulletPenalty: Number(bulletPenalty) || 0,
    autoFireBonus: Number(autoFireBonus) || 0,
    baseDamage: weaponDamage,
    damageMode: "damage",
    damagePotential,
    precise,

    autoFail,
    state: autoFail ? "resolved" : "awaitingDefense",
    hit: autoFail ? false : undefined,

    createdAt: Date.now(),
    rollMode,
    applyModifiers: !!applyModifiers,
    customModifier: Number(customModifier) || 0,
    attackEffectMod: Number(attackEffectMod) || 0
  };


  await ChatMessage.create({
    user: game.user.id,
    speaker: ChatMessage.getSpeaker({ actor: attackerActor, token: attackerToken }),
    content,
    flags: {
      Order: {
        [FLAG_KEY]: ctx
      }
    }
  });

  // Если авто-провал — сразу сообщим в чат отдельной строкой (как в melee стиле)
  if (autoFail) {
    await ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ actor: attackerActor, token: attackerToken }),
      content: `<p><strong>${attackerToken?.name ?? attackerActor.name}</strong> совершает дальнюю атаку: <strong>АВТО-ПРОВАЛ</strong> (итог ${attackTotal} < ${AUTO_FAIL_ATTACK_BELOW}).</p>`,
      style: CONST.CHAT_MESSAGE_STYLES.OTHER
    });
  }
}

function renderRangedAoEDefenseButtons({ tokenId, disabled = false, canBlock = false } = {}) {
  const dis = disabled ? "disabled" : "";
  const base = `class="order-ranged-defense order-aoe-btn" data-defender-token-id="${tokenId}"`;

  return `
    <div class="order-aoe-actions">
      <button ${base} data-defense="dodge" title="Уворот (Dexterity)" ${dis}><i class="fas fa-person-running"></i></button>
      ${canBlock ? `<button ${base} data-defense="block-strength" title="Блок (Strength)" ${dis}><i class="fas fa-shield-halved"></i></button>` : ``}
      ${canBlock ? `<button ${base} data-defense="block-stamina" title="Блок (Stamina)" ${dis}><i class="fas fa-shield"></i></button>` : ``}
      <button ${base} data-defense="spell" title="Защита заклинанием" ${dis}><i class="fas fa-wand-magic-sparkles"></i></button>
      <button ${base} data-defense="skill" title="Защита навыком" ${dis}><i class="fas fa-hand-fist"></i></button>
    </div>
  `;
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

function renderRangedAoETargetActionButtons({
  tokenId,
  sourceMessageId,
  baseDamage,
  bullets,
  damageMultiplier,
  damageDisabled = false,
  effectsDisabled = false,
  showCrit = false
} = {}) {
  const disDamage = damageDisabled ? "disabled" : "";
  const disEffects = effectsDisabled ? "disabled" : "";
  const disCrit = damageDisabled ? "disabled" : "";
  const dmg = Number(baseDamage ?? 0) || 0;
  const shots = Math.max(1, Number(bullets ?? 1) || 1);
  const mult = Number(damageMultiplier ?? 1) || 1;

  const mk = (mode, title, disabled, crit = false) => `
    <button
      class="order-ranged-apply-damage order-aoe-btn"
      data-mode="${mode}"
      data-token-id="${tokenId}"
      data-dmg="${dmg}"
      data-bullets="${shots}"
      data-crit="${crit ? "1" : "0"}"
      data-mult="${mult}"
      data-src="${sourceMessageId}"
      title="${title}"
      ${disabled}
    >${renderActionIcon(mode)}</button>
  `;

  return `
    <div class="order-aoe-damage">
      ${mk("armor", "Урон (наносит полный урон цели с учетом брони)", disDamage)}
      ${mk("half", "Половина (наносит половину урона цели с учетом брони)", disDamage)}
      ${mk("effects", "Эффекты (накладывает эффекты на цель)", disEffects)}
      ${mk("pierce", "Урон сквозь броню (наносит полный урон сквозь броню)", disDamage)}
      ${showCrit ? mk("crit", "Крит (броня цели игнорируется, урон не удваивается)", disCrit, true) : ""}
    </div>
  `;
}
function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function formatDefenseEntryTitle(entry) {
  const kind = String(entry?.defenseType || "");
  if (kind === "spell") {
    const name = entry?.defenseSpellName || "заклинание";
    const total = entry?.defenseCastTotal;
    const failed = entry?.defenseCastFailed;
    let castInfo = "";
    if (total != null) {
      const status = (failed === true) ? "провал" : (failed === false ? "успех" : "");
      castInfo = `, каст: ${total}${status ? ` (${status})` : ""}`;
    }
    return `Защита: ${name}${castInfo}`;
  }
  if (kind === "skill") return `Защита: ${entry?.defenseSkillName || "навык"}`;
  if (kind === "dodge") return "Защита: уворот";
  if (kind === "block" || kind === "block-strength") return "Защита: блок (Strength)";
  if (kind === "block-stamina") return "Защита: блок (Stamina)";
  return "Защита";
}

function renderRangedAoEResultCell(entry, { autoFail = false } = {}) {
  if (autoFail) return `<span class=\"order-aoe-result order-aoe-result--miss\" title=\"Авто-провал атаки\">Авто</span>`;

  if (!entry || entry.state !== "resolved") {
    return `<span class=\"order-aoe-result order-aoe-result--pending\" title=\"Ожидается защита\">—</span>`;
  }

  const val = Number(entry.defenseTotal ?? 0) || 0;
  const valText = formatCharacteristicCheckTotal(val);
  const miss = entry.hit === false;
  const crit = critFailAoECell(entry);
  const cls = (miss ? "order-aoe-result--miss" : "order-aoe-result--hit") + crit.cls;
  const title = escapeHtml(formatDefenseEntryTitle(entry) + crit.title);
  return `<span class=\"order-aoe-result ${cls}\" title=\"${title}\">${valText}</span>`;
}

function renderRangedAoEContent(ctx) {
  const weaponImg = ctx.weaponImg ?? "";
  const weaponName = ctx.weaponName ?? "Дальняя атака";
  const attackTotal = Number(ctx.attackTotal ?? 0) || 0;
  const autoFail = !!ctx.autoFail;

  const charText = String(ctx.characteristic ?? "").trim() || "—";
  const bullets = Math.max(1, Number(ctx.bullets ?? 1) || 1);
  const bulletPenalty = Number(ctx.bulletPenalty ?? 0) || 0;
  const autoFireBonus = Number(ctx.autoFireBonus ?? 0) || 0;
  const baseDamage = Number(ctx.baseDamage ?? 0) || 0;
  const damagePotential = Number(ctx.damagePotential ?? 0) || (baseDamage * bullets);

  const rollHTML = String(ctx.attackRollHTML ?? "");
  const cardFlavor = String(ctx.cardFlavor ?? "");
  const stealthSection = ctx.hidden ? `
    <hr/>
    <div class="stealth-buttons">
      <p><strong>Скрытая атака:</strong> выбери вариант проверки</p>
      <button class="order-ranged-stealth" data-stealth="dis">Помеха</button>
      <button class="order-ranged-stealth" data-stealth="normal">Обычный</button>
      <div style="font-size:12px; opacity:0.8; margin-top:6px;">
        Проверка: <strong>Stealth</strong> атакующего против <strong>Knowledge</strong> цели.
        Успех только если Stealth &gt; Knowledge (равенство = провал).
        При успехе урон каждой пули Г— 1.5.
      </div>
    </div>
  ` : "";

  const targets = Array.isArray(ctx.targets) ? ctx.targets : [];
  const perTarget = (ctx.perTarget && typeof ctx.perTarget === "object") ? ctx.perTarget : {};
  const isConsumableWorkflow = String(ctx?.sourceItemType ?? "").trim().toLowerCase() === "consumables";
  const showCritAction = !!ctx.isCrit && !isConsumableWorkflow;

  const rows = targets.map(t => {
    const tokenId = String(t.tokenId);
    const name = t.tokenName ?? "—";
    const img = t.tokenImg ?? "";
    const entry = perTarget[tokenId] || {};

    const defenseDisabled = autoFail || entry.state === "resolved";
    const actionsVisible = String(entry.state) === "resolved";
    const actionButtons = actionsVisible
      ? renderRangedAoETargetActionButtons({
        tokenId,
        sourceMessageId: ctx.messageId ?? "",
        baseDamage: Number(entry.baseDamage ?? baseDamage) || 0,
        bullets: Number(entry.bullets ?? bullets) || bullets,
        damageMultiplier: Number(ctx.damageMultiplier ?? 1) || 1,
        damageDisabled: !!entry.damageApplied || !(Number(entry.baseDamage ?? baseDamage) || 0),
        effectsDisabled: !!entry.effectsApplied,
        showCrit: showCritAction
      }) + renderPreciseAoETargetButtons(ctx, tokenId, entry)
      : "";

    const dmgState = entry.damageApplied
      ? `<span class="order-aoe-damage-applied" title="Урон уже применен"><i class="fas fa-check"></i></span>`
      : "";

    return `
      <div class="order-aoe-row" data-token-id="${tokenId}">
        <div class="order-aoe-left">
          <img class="order-aoe-portrait" src="${img}" />
          <span class="order-aoe-name">${name}</span>
        </div>
        <div class="order-aoe-right">
          ${renderRangedAoEResultCell(entry, { autoFail })}
          ${actionsVisible ? "" : renderRangedAoEDefenseButtons({ tokenId, disabled: defenseDisabled, canBlock: !!t.shieldInHand })}
          ${actionButtons}
          ${dmgState}
        </div>
      </div>
    `;
  }).join("");

  return `
    <div class="chat-attack-message order-ranged order-aoe" data-order-ranged-attack="1" data-order-aoe="1">
      <div class="attack-header" style="display:flex; gap:8px; align-items:center;">
        <img src="${weaponImg}" alt="${weaponName}" width="50" height="50" style="object-fit:cover;">
        <h3 style="margin:0;">${weaponName}</h3>
      </div>

      <div class="attack-details">
        <p><strong>Характеристика атаки:</strong> ${charText}</p>
        <p><strong>Пули:</strong> ${bullets} (штраф к броску: ${bulletPenalty}${autoFireBonus ? `, автомат +${autoFireBonus}` : ""})</p>
        <p><strong>Урон оружия (база):</strong> ${baseDamage}</p>
        <p><strong>Урон (потенциал):</strong> ${damagePotential}</p>
        <p><strong>Результат атаки:</strong> ${attackTotal}${ctx.isCrit ? ' <span style="color:#b00;"><strong>(КРИТ 20)</strong></span>' : ""}${ctx.attackNat1 ? critFailTagHtml() : ""}</p>
        ${autoFail ? `<p style="color:#b00;"><strong>Авто-провал:</strong> итог &lt; ${AUTO_FAIL_ATTACK_BELOW}. По всем целям промах.</p>` : ""}
        <p class="order-roll-flavor">${cardFlavor}</p>
        <div class="inline-roll">${rollHTML}</div>
      </div>
      ${renderPreciseAoEBlock(ctx)}

      ${stealthSection}

      <hr/>

      <div class="order-aoe-targets">
        <div class="order-aoe-head">
          <span>Цель</span>
          <span class="order-aoe-head-right">Защита / Действия</span>
        </div>
        ${rows || `<div class="order-aoe-empty">Нет целей</div>`}
      </div>
    </div>
  `;
}

async function promptPickItem({ title, items = [], emptyWarning = "Нет доступных вариантов." } = {}) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) {
    ui.notifications.warn(emptyWarning);
    return null;
  }
  if (list.length === 1) return list[0];

  const options = list.map(i => `<option value="${i.id}">${i.name}</option>`).join("");

  return await new Promise(resolve => {
    new Dialog({
      title,
      content: `<div class="form-group"><select id="pick-item" style="width:100%;">${options}</select></div>`,
      buttons: {
        ok: { label: "OK", callback: html => resolve(list.find(x => x.id === html.find("#pick-item").val()) || null) },
        cancel: { label: "Отмена", callback: () => resolve(null) }
      },
      default: "ok",
      close: () => resolve(null)
    }).render(true);
  });
}

async function promptPickDefensiveSpell(actor) {
  const spells = getDefensiveReactionSpells(actor);
  return await promptPickItem({
    title: "Выбор защитного заклинания",
    items: spells,
    emptyWarning: "У персонажа нет защитных заклинаний (defensive-reaction)."
  });
}

async function promptPickDefensiveSkill(actor) {
  const skills = getDefensiveReactionSkills(actor);
  return await promptPickItem({
    title: "Выбор защитного навыка",
    items: skills,
    emptyWarning: "У персонажа нет защитных навыков (defensive-reaction)."
  });
}

export async function createRangedAoEAttackMessage({
  attackerActor,
  attackerToken,
  targetTokens = [],
  weapon,
  characteristic,
  attackRoll,
  rollMode = "normal",
  applyModifiers = true,
  customModifier = 0,
  attackEffectMod = 0,
  bullets,
  bulletPenalty,
  autoFireBonus = 0,
  baseDamage,
  hidden,
  isCrit
}) {
  const attackTotal = Number(attackRoll?.total ?? 0);
  const attackNat1 = isNaturalOne(attackRoll);
  const autoFail = attackTotal < AUTO_FAIL_ATTACK_BELOW;
  const bulletsCount = Number(bullets) || 1;
  const weaponDamage = (Number(baseDamage) || 0) + (Number(attackerActor?.system?._perkBonuses?.WeaponDamage ?? 0) || 0);
  const damagePotential = weaponDamage * bulletsCount;
  const rollHTML = attackRoll ? await attackRoll.render() : "";

  const cardFlavor = buildCombatRollFlavor({
    scene: "Дальний бой",
    action: hidden ? "Атака (скрытная, AoE)" : "Атака (AoE)",
    source: `Оружие: ${weapon?.name ?? "—"}`,
    rollMode,
    characteristic,
    applyModifiers: !!applyModifiers,
    manualMod: Number(customModifier) || 0,
    effectsMod: (applyModifiers ? Number(attackEffectMod) || 0 : 0),
    extra: [
      `пули: ${bulletsCount}${bulletPenalty ? ` (штраф ${bulletPenalty})` : ""}${autoFireBonus ? ` (автомат +${autoFireBonus})` : ""}`,
      characteristic ? `основа: ${characteristic}` : ""
    ].filter(Boolean),
    isCrit: !!isCrit,
    isCritFail: attackNat1
  });

  const targets = (Array.isArray(targetTokens) ? targetTokens : []).map(t => {
    const actor = t?.actor ?? null;
    return {
      tokenId: t?.id ?? null,
      tokenName: t?.name ?? (actor?.name ?? "—"),
      tokenImg: t?.document?.texture?.src ?? actor?.img ?? "",
      actorId: actor?.id ?? null,
      shieldInHand: actor ? actorHasEquippedWeaponTag(actor, "shield") : false
    };
  }).filter(t => !!t.tokenId);

  const perTarget = {};
  for (const t of targets) {
    perTarget[String(t.tokenId)] = {
      state: autoFail ? "resolved" : "awaitingDefense",
      defenseType: null,
      defenseTotal: null,
      hit: autoFail ? false : null,
      damageApplied: false,
      effectsApplied: false,
      baseDamage: weaponDamage,
      bullets: bulletsCount
    };
  }

  const firstTarget = targets[0] ?? null;
  // ЭМП в атаке по области: броню для «Разбивающего» проверяем по каждой цели при отрисовке
  const precise = buildPreciseCtx(weapon, { attackTotal, bullets: bulletsCount, defenderActor: null, autoFail });

  const ctx = {
    isAoE: true,
    attackerTokenId: attackerToken?.id ?? null,
    attackerActorId: attackerActor?.id ?? null,

    defenderTokenId: firstTarget?.tokenId ?? null,
    defenderActorId: firstTarget?.actorId ?? null,

    weaponId: weapon?.id ?? null,
    sourceItemType: String(weapon?.type ?? ""),
    weaponName: weapon?.name ?? "",
    weaponImg: weapon?.img ?? "",
    weaponUuid: weapon?.uuid ?? null,

    characteristic: characteristic ?? null,
    attackTotal,
    isCrit: !!isCrit,
    attackNat1,
    hidden: !!hidden,
    damageMultiplier: 1,
    stealth: null,
    bullets: bulletsCount,
    bulletPenalty: Number(bulletPenalty) || 0,
    autoFireBonus: Number(autoFireBonus) || 0,
    baseDamage: weaponDamage,
    damagePotential,
    precise,

    autoFail,
    state: autoFail ? "resolved" : "awaitingDefense",
    hit: autoFail ? false : undefined,

    createdAt: Date.now(),
    rollMode,
    applyModifiers: !!applyModifiers,
    customModifier: Number(customModifier) || 0,
    attackEffectMod: Number(attackEffectMod) || 0,

    attackRollHTML: rollHTML,
    cardFlavor,

    targets,
    perTarget
  };

  const message = await ChatMessage.create({
    user: game.user.id,
    speaker: ChatMessage.getSpeaker({ actor: attackerActor, token: attackerToken }),
    content: `<div class="order-aoe-loading">Создаем AoE атаку…</div>`,
    flags: { [FLAG_SCOPE]: { [FLAG_KEY]: ctx } }
  });

  const ctx2 = foundry.utils.duplicate(ctx);
  ctx2.messageId = message.id;

  await message.update({
    content: renderRangedAoEContent(ctx2),
    [`flags.${FLAG_SCOPE}.${FLAG_KEY}`]: ctx2
  });
}


/**
 * Entry point: открыть диалог и создать атаку дальнего боя.
 */
/**
 * Окно дальней атаки. reaction — реакция вне своего хода («Приговор», combat/OrderReaction.js):
 * без оплаты действий хода, атакующий и цель берутся из реакции, карточка подписана.
 */
export async function startRangedAttack({ attackerActor, weapon, instant = false, reaction: rawReaction = null } = {}) {
  if (!attackerActor || !weapon) return;
  const reaction = normalizeReaction(rawReaction);

  if (weapon.type !== "rangeweapon") {
    ui.notifications?.warn?.("Это не оружие дальнего боя.");
    return;
  }

  // 2) Нельзя атаковать если боезапас 0
  const ammo = getWeaponAmmo(weapon);
  if (ammo <= 0) {
    ui.notifications?.warn?.(`Боезапас оружия "${weapon.name}" равен 0. Атака невозможна.`);
    return;
  }

  const characteristics = getWeaponAttackEntries(weapon);

  if (characteristics.length === 0) {
    ui.notifications?.warn?.(`Нужно добавить характеристику атаки в оружие "${weapon.name}".`);
    return;
  }

  const rof = getWeaponRateOfFire(weapon);
  // реакция бьёт по одной названной цели: массовая атака в ней не предлагается
  const hasAoE = !reaction && weaponCanUseMassAttack(weapon);

  // Теги оружия могут менять механику стрельбы очередью.
  // "Крупный калибр": штраф за каждую пулю после первой становится -3 вместо -1.
  const hasLargeCaliber = weaponHasTag(weapon, "крупный калибр");
  const bulletPenaltyPerExtra = hasLargeCaliber ? 3 : 1;
  const autoFireTagBonus = getWeaponAutoFireBonus(weapon);
  // Мгновенный выстрел (ЭМП револьвера) — мгновенное действие: пулы действий не тратит
  const pay = instant
    ? { active: false, html: "", ticket: () => ({ plan: null, commit: async () => null }) }
    : reaction ? REACTION_PAY
    : preparePayment(attackerActor, { kind: "ranged", weapon, item: weapon });

  // «Из чего сложится бросок»: очередь и тег «автомат» — строками в общем блоке
  const ledgerCtx = {
    actor: attackerActor,
    weapon,
    kind: "ranged",
    characteristics,
    extras: (form) => {
      const raw = form?.querySelector?.("#bullets")?.value;
      const b = clampInt(raw ?? 1, 1, rof);
      if (b <= 1) return [];
      return [
        { ic: "bolt", label: `Очередь: ${b} ${b % 10 === 1 && b % 100 !== 11 ? "пуля" : b % 10 >= 2 && b % 10 <= 4 && (b % 100 < 12 || b % 100 > 14) ? "пули" : "пуль"}`, note: hasLargeCaliber ? `крупный калибр, −${bulletPenaltyPerExtra} за каждую пулю после первой` : "−1 за каждую пулю после первой", value: -(b - 1) * bulletPenaltyPerExtra },
        { ic: "star", label: "Тег «автомат»", note: "очередь из 2+ пуль", value: autoFireTagBonus }
      ];
    }
  };

  // поле очереди стоит в блоке броска сразу под характеристикой: оно меняет строки ниже
  ledgerCtx.controlsHTML = rof > 1
    ? `<div class="form-group oal-bullets">
        <label for="bullets">Пуль за атаку</label>
        <input type="number" id="bullets" value="1" min="1" max="${rof}" step="1" inputmode="numeric" />
        <p class="notes">До ${rof} (скорострельность). Урон умножается на число пуль.</p>
      </div>`
    : `<input type="hidden" id="bullets" value="1" />`;

  const content = `
    <form>
      ${reactionBannerHTML(reaction)}
      ${attackLedgerHTML(ledgerCtx)}

      <div class="form-group">
        <label style="display:flex; gap:8px; align-items:center;">
          <input type="checkbox" id="hiddenAttack" />
          Скрытая атака
        </label>
      </div>

      ${hasAoE ? `
      <div class="form-group">
        <label style="display:flex; gap:8px; align-items:center;">
          <input type="checkbox" id="aoeAttack" />
          Массовая атака (AoE)
        </label>
      </div>
      ` : ``}
      ${pay.html}
    </form>
  `;

  const doRoll = async (html) => {
    const L = readAttackLedger(html);
    const characteristic = L.characteristic;
    // Приговор по осторожной цели: к выбору игрока добавляется помеха
    const rollMode = reactionRollMode(reaction, L.rollMode);
    const customMod = L.customModifier;
    const applyMods = true;
    const hidden = html.find("#hiddenAttack").is(":checked");
    const aoeAttack = hasAoE && html.find("#aoeAttack").is(":checked");

    // 1) Ограничение по скорострельности
    const $bullets = html.find("#bullets");
    const bullets = clampInt($bullets?.val?.() ?? $bullets?.[0]?.value, 1, rof);

    // на всякий случай сразу же синхронизируем UI (если пользователь ввёл криво)
    if ($bullets?.length) $bullets.val(bullets);

    // Меткое действие по рулбуку — только 1 патрон из одноручного оружия: не мешаем, но напоминаем
    const payTicket = pay.ticket(html);
    if (payTicket.plan?.spend?.precise && bullets > 1) {
      ui.notifications?.warn?.("Меткое действие — только 1 патрон. Очередь решает ГМ.");
    }


    // ещё раз проверим боезапас на момент клика (на всякий случай)
    const ammoNow = getWeaponAmmo(weapon);
    if (ammoNow <= 0) {
      ui.notifications?.warn?.(`Боезапас оружия "${weapon.name}" равен 0. Атака невозможна.`);
      return;
    }

    // 3) Боезапас уменьшается на 1 (только если нажали кнопку броска, т.е. не отменили)
    await weapon.update({ "system.Magazine": Math.max(0, ammoNow - 1) });

    const { formula, bulletPenalty, autoFireBonus, attackEffectMod, attackSelection } = buildRangedAttackRollFormula({
      attackerActor,
      weapon,
      characteristic,
      applyModifiers: applyMods,
      customModifier: customMod,
      rollMode,
      bullets,
      bulletPenaltyPerExtra,
      effectMod: L.effectMod
    });

    const roll = new Roll(formula);
    const result = await roll.roll();
    const keptD20 = getKeptD20Result(result, rollMode);
    const isCrit = keptD20 === 20;


    if ((foundry.audio?.AudioHelper ?? globalThis.AudioHelper) && CONFIG?.sounds?.dice) {
      (foundry.audio?.AudioHelper ?? globalThis.AudioHelper).play({ src: CONFIG.sounds.dice });
    }

    // Реакция идёт вне своего хода: атакующего и цель называет она сама, а не выделение.
    const viaReaction = reaction ? reactionTokens(reaction) : null;
    const controlled = Array.from(canvas.tokens.controlled || []);
    const attackerToken = viaReaction?.attacker || controlled.find(t => t.actor?.id === attackerActor.id) || controlled[0] || null;
    if (!attackerToken) {
      ui.notifications.warn("Выдели своего токена (controlled), чтобы совершить атаку.");
      return;
    }

    let defenderToken = null;
    let targetTokens = [];

    if (aoeAttack) {
      const { targetTokenIds } = await collectWeaponAoETargetIds({
        weaponItem: weapon,
        attackerToken,
        dialogTitle: "Цели атаки"
      });

      targetTokens = (Array.isArray(targetTokenIds) ? targetTokenIds : [])
        .map(id => canvas.tokens.get(String(id)))
        .filter(t => !!t);

      if (!targetTokens.length) {
        ui.notifications.warn("В области нет целей для атаки.");
        return;
      }
    } else {
      // По аналогии с melee: одна цель через T
      const targets = Array.from(game.user.targets || []);
      if (!viaReaction?.defender && targets.length !== 1) {
        ui.notifications.warn("Для атаки выбери ровно одну цель (клавиша T).");
        return;
      }
      defenderToken = viaReaction?.defender ?? targets[0];
    }

    const baseDamage = getWeaponBaseDamage(weapon, attackerActor);

    if (aoeAttack) {
      await createRangedAoEAttackMessage({
        attackerActor,
        attackerToken,
        targetTokens,
        weapon,
        characteristic: attackSelection.selectionLabel || characteristic,
        attackRoll: result,
        rollMode,
        applyModifiers: applyMods,
        customModifier: customMod,
        attackEffectMod,
        bullets,
        bulletPenalty,
        autoFireBonus,
        baseDamage,
        hidden,
        isCrit
      });
    } else {
      await createRangedAttackMessage({
        attackerActor,
        attackerToken,
        defenderToken,
        weapon,
        characteristic: attackSelection.selectionLabel || characteristic,
        attackRoll: result,

        // ДОБАВИЛИ ДЛЯ FLAVOR
        rollMode,
        applyModifiers: applyMods,
        customModifier: customMod,
        attackEffectMod,

        bullets,
        bulletPenalty,
        autoFireBonus,
        baseDamage,
        hidden,
        isCrit,
        reaction
      });
    }
    await payTicket.commit();
    if (instant) await markInstantShotUsed(attackerActor);
  };

  const dlg = new Dialog({
    title: instant ? `Мгновенный выстрел: ${weapon.name}` : reaction ? reactionTitle(reaction, weapon.name) : `Дальняя атака: ${weapon.name}`,
    content,
    buttons: {
      roll: {
        label: instant ? "Выстрелить" : "Атаковать",
        callback: html => doRoll(html)
      },
      cancel: { label: "Отмена" }
    },
    default: "roll",
    render: html => bindAttackLedger(html, ledgerCtx)
  });

  // Рендерим и после этого цепляем живую валидацию ввода
  dlg.render(true);

  // Важно: element появляется после render, поэтому в микротаск/таймаут
  setTimeout(() => {
    const $el = dlg.element;
    if (!$el?.length) return;

    const $bullets = $el.find("#bullets");
    if (!$bullets?.length) return;

    const sanitize = () => {
      const before = String($bullets.val());
      const v = clampInt($bullets.val(), 1, rof);
      $bullets.val(v);
      // строка очереди в блоке броска пересчитывается от поля
      if (before !== String(v)) $bullets[0]?.dispatchEvent(new Event("input", { bubbles: true }));
    };

    // Нормализуем сразу (на случай странного состояния)
    sanitize();

    // Динамическая обработка: игрок не сможет оставить <1 или >rof
    $bullets.on("input change blur", sanitize);
  }, 0);

}


function getActorSystem(actor) {
  return actor?.system ?? actor?.data?.system ?? {};
}

function shouldPostHpChatLog(actor) {
  return String(actor?.type ?? "").trim().toLowerCase() !== "npc";
}

function getItemSystem(item) {
  return item?.system ?? item?.data?.system ?? {};
}

function getWeaponBaseDamage(weapon, attackerActor = null) {
  if (!weapon) return 0;

  try {
    applyComputedDamageToItem({
      item: weapon,
      actor: attackerActor ?? weapon?.actor ?? weapon?.parent ?? null
    });
  } catch (err) {
    console.warn("OrderRanged | Failed to compute weapon damage from formula", err);
  }

  const sys = getItemSystem(weapon);
  const candidates = [
    sys?.Damage,
    sys?.damage,
    sys?.stats?.Damage,
    sys?.stats?.damage
  ];

  let fallback = 0;
  let hasFallback = false;

  for (const raw of candidates) {
    const value = Number(raw);
    if (!Number.isFinite(value)) continue;
    if (!hasFallback) {
      fallback = value;
      hasFallback = true;
    }
    if (value !== 0) return value;
  }

  return hasFallback ? fallback : 0;
}

function getCharacteristicValueAndMods(actor, key) {
  const sys = getActorSystem(actor);
  const obj = sys?.[key] ?? null;
  const value = Number(obj?.value ?? 0) || 0;

  const localModsArray =
    obj?.modifiers ??
    obj?.maxModifiers ??
    obj?.MaxModifiers ??
    [];

  let localSum = 0;
  if (Array.isArray(localModsArray)) {
    localSum = localModsArray.reduce((acc, m) => acc + (Number(m?.value) || 0), 0);
  }

  const globalModsArray = sys?.MaxModifiers ?? sys?.maxModifiers ?? [];
  let globalSum = 0;

  if (Array.isArray(globalModsArray)) {
    globalSum = globalModsArray.reduce((acc, m) => {
      const v = Number(m?.value) || 0;
      const k =
        m?.characteristic ??
        m?.Characteristic ??
        m?.key ??
        m?.attr ??
        m?.attribute ??
        null;

      if (!k) return acc;
      return String(k) === String(key) ? acc + v : acc;
    }, 0);
  }

  return { value, mods: localSum + globalSum };
}

async function rollActorCharacteristic(actor, attribute, {
  scene = "Дальний бой",
  action = "Защита",
  source = null,
  toMessage = true,
  rollMode = "normal",
  manualModifier = 0,
  coverBonus = 0,
  coverText = "",
  exchange = null   // { root, stage }: бросок встаёт этапом в карточку атаки (mechanics/OrderExchange.js)
} = {}) {
  const xFlags = exchange?.root ? { flags: { Order: exchangeFlags(exchange.root, exchange.stage) } } : {};
  const externalDefenseMod = getExternalRollModifierFromEffects(actor, "defense");
  const flavor = buildCombatRollFlavor({
    scene,
    action,
    source: source ?? `Характеристика: ${attribute}`,
    rollMode,
    characteristic: attribute,
    applyModifiers: true,
    manualMod: Number(manualModifier ?? 0) || 0,
    effectsMod: externalDefenseMod,
    extra: coverText ? [coverText] : []
  });
  coverBonus = Number(coverBonus ?? 0) || 0;

  if (isActorCharacteristicHidden(actor, attribute)) {
    const autoRoll = makeAutoSuccessRoll(actor, attribute, { flavor });
    if (toMessage) {
      await autoRoll.toMessage({
        speaker: ChatMessage.getSpeaker({ actor }),
        flavor,
        ...xFlags
      });
    }
    return autoRoll;
  }

  const { value, mods } = getCharacteristicValueAndMods(actor, attribute);

  const parts = [getDefenseD20Formula(rollMode)];
  if (value !== 0) parts.push(value > 0 ? `+ ${value}` : `- ${Math.abs(value)}`);
  if (mods !== 0) parts.push(mods > 0 ? `+ ${mods}` : `- ${Math.abs(mods)}`);
  if (externalDefenseMod !== 0) parts.push(externalDefenseMod > 0 ? `+ ${externalDefenseMod}` : `- ${Math.abs(externalDefenseMod)}`);
  if (manualModifier !== 0) parts.push(manualModifier > 0 ? `+ ${manualModifier}` : `- ${Math.abs(manualModifier)}`);
  if (coverBonus > 0) parts.push(`+ ${coverBonus}`);

  const roll = await new Roll(parts.join(" ")).roll();

  if (toMessage) {
    await roll.toMessage({
      speaker: ChatMessage.getSpeaker({ actor }),
      flavor,
      ...xFlags
    });
  }

  return roll;
}


function actorHasEquippedWeaponTag(actor, tag) {
  const items = actor?.items ?? [];
  return items.some(i => {
    if (!i) return false;
    if (i.type !== "meleeweapon" && i.type !== "rangeweapon") return false;

    const sys = getItemSystem(i);
    const equipped = !!(sys?.inHand);
    if (!equipped) return false;

    const tags = Array.isArray(sys?.tags) ? sys.tags : [];
    return tags.includes(tag);
  });
}

/** Запрос на исполнение GM. Если я GM — исполняю сразу, иначе отправляю (см. module/core/socket.js). */
async function emitToGM(payload) {
  if (game.user.isGM) return handleGMRequest(payload);
  const sent = await sendToGM("rangedBus", payload);
  if (!sent) ui.notifications.error("Не найден GM для отправки запроса.");
}

async function onRangedDefenseClick(event) {
  event.preventDefault();

  const button = event.currentTarget;
  const messageEl = button.closest?.(".message");
  const messageId = messageEl?.dataset?.messageId;
  if (!messageId) return ui.notifications.error("Не удалось определить сообщение атаки.");

  const message = game.messages.get(messageId);
  const ctx = message?.getFlag(FLAG_SCOPE, FLAG_KEY);
  if (!ctx) return ui.notifications.error("В сообщении нет контекста дальнобойной атаки.");

  const isAoE = !!ctx.isAoE;
  const defenderTokenId = isAoE
    ? String(button.dataset.defenderTokenId || "")
    : String(ctx.defenderTokenId || "");

  if (isAoE && !defenderTokenId) {
    ui.notifications.error("Не удалось определить цель AoE защиты.");
    return;
  }

  if (isAoE) {
    const entry = ctx?.perTarget?.[defenderTokenId];
    if (!entry) {
      ui.notifications.warn("Эта цель не найдена в списке AoE атаки.");
      return;
    }
    if (ctx.autoFail || (Number(ctx.attackTotal) || 0) < AUTO_FAIL_ATTACK_BELOW) {
      ui.notifications.info("Атака уже завершена (авто-провал). Реакции не применяются.");
      return;
    }
    if (String(entry.state) !== "awaitingDefense") {
      ui.notifications.warn("Для этой цели защита уже выбрана или атака разрешена.");
      return;
    }
  } else {
    if (ctx.state !== "awaitingDefense") {
      ui.notifications.warn("Эта атака уже разрешена или ожидает другой шаг.");
      return;
    }
    if (ctx.autoFail || (Number(ctx.attackTotal) || 0) < AUTO_FAIL_ATTACK_BELOW) {
      ui.notifications.info("Атака уже завершена (авто-провал). Реакции не применяются.");
      return;
    }
  }

  const defenderToken = defenderTokenId ? canvas.tokens.get(defenderTokenId) : canvas.tokens.get(ctx.defenderTokenId);
  const defenderActorId = isAoE
    ? (ctx.targets?.find(t => String(t.tokenId) === defenderTokenId)?.actorId ?? null)
    : (ctx.defenderActorId ?? null);
  const defenderActor = defenderToken?.actor ?? (defenderActorId ? game.actors.get(defenderActorId) : null);
  if (!defenderActor) return ui.notifications.error("Не найден защитник.");

  // Защиту выбирает владелец цели (или GM)
  if (!(defenderActor.isOwner || game.user.isGM)) {
    ui.notifications.warn("Защиту может выбрать только владелец цели (или GM).");
    return;
  }

  const defenseType = String(button.dataset.defense || "");

  if (defenseType === "spell") {
    const spellItem = isAoE
      ? await promptPickDefensiveSpell(defenderActor)
      : (() => {
        const select = messageEl?.querySelector?.(".order-defense-spell-select");
        const spellId = String(select?.value || "");
        return spellId ? defenderActor.items.get(spellId) : null;
      })();
    if (!spellItem) {
      if (!isAoE) ui.notifications.warn("Выбранное заклинание не найдено у персонажа.");
      return;
    }

    const res = await castDefensiveSpellDefense({
      actor: defenderActor,
      token: defenderToken,
      spellItem,
      silent: isAoE
    });
    if (!res) return;

    await emitToGM({
      type: "RESOLVE_RANGED_DEFENSE",
      messageId,
      defenderTokenId: isAoE ? defenderTokenId : undefined,
      defenseType: "spell",
      defenseTotal: res.defenseTotal,
      defenderUserId: game.user.id,

      defenseSpellId: res.spellId,
      defenseSpellName: res.spellName,
      defenseCastFailed: res.castFailed,
      defenseCastTotal: res.castTotal,
      defenseNat1: !!res.defenseNat1,
      defenseRollSummary: res.defenseRollSummary || `каст: ${Number(res.castTotal ?? res.defenseTotal ?? 0) || 0}; итог защиты: ${Number(res.defenseTotal ?? 0) || 0}`
    });
    return;
  }

  if (defenseType === "skill") {
    const skillItem = isAoE
      ? await promptPickDefensiveSkill(defenderActor)
      : (() => {
        const select = messageEl?.querySelector?.(".order-defense-skill-select");
        const skillId = String(select?.value || "");
        return skillId ? defenderActor.items.get(skillId) : null;
      })();
    if (!skillItem) {
      if (!isAoE) ui.notifications.warn("Выберите защитный навык в списке.");
      return;
    }

    const res = await rollDefensiveSkillDefense({
      actor: defenderActor,
      token: defenderToken,
      skillItem,
      scene: "Дальний бой",
      toMessage: !isAoE
    });
    if (!res) return;

    await emitToGM({
      type: "RESOLVE_RANGED_DEFENSE",
      messageId,
      defenderTokenId: isAoE ? defenderTokenId : undefined,
      defenseType: "skill",
      defenseTotal: res.defenseTotal,
      defenderUserId: game.user.id,
      defenseSkillId: res.skillId,
      defenseSkillName: res.skillName,
      defenseNat1: !!res.defenseNat1,
      defenseRollSummary: res.defenseRollSummary || `итог защиты: ${Number(res.defenseTotal ?? 0) || 0}`
    });

    return;
  }

  let defenseAttr = null;
  if (defenseType === "dodge") defenseAttr = "Dexterity";
  if (defenseType === "block-stamina") defenseAttr = "Stamina";
  if (defenseType === "block-strength") defenseAttr = "Strength";

  if (!defenseAttr) return;

  if (defenseType === "block-stamina" || defenseType === "block-strength") {
    const hasShield = actorHasEquippedWeaponTag(defenderActor, "shield");
    if (!hasShield) {
      ui.notifications.warn("Блок доступен только при экипированном щите (tag: shield).");
      return;
    }
  }

  const label =
    defenseType === "dodge" ? "Уворот" :
      defenseType === "block-strength" ? "Блок (Strength)" :
        defenseType === "block-stamina" ? "Блок (Stamina)" :
          "Защита";

  if (defenseType === "dodge") {
    const storedDodge = getStoredDodgeState({ actor: defenderActor, token: defenderToken });
    if (storedDodge) {
      await emitToGM({
        type: "RESOLVE_RANGED_DEFENSE",
        messageId,
        defenderTokenId: isAoE ? defenderTokenId : undefined,
        defenseType,
        defenseTotal: storedDodge.total,
        defenseRollSummary: storedDodge.rollSummary,
        defenseNat1: !!storedDodge.nat1,
        dodgeReused: true,
        defenderUserId: game.user.id
      });
      return;
    }
  }

  const defenseSetup = await promptDefenseRollSetup({
    title: `Защитный бросок: ${label}`,
    cover: {
      defender: defenderToken,
      attacker: canvas.tokens.get(ctx.attackerTokenId),
      attack: "ranged",
      // ЭМП «Прицельный выстрел»: ненадёжное укрытие не даёт бонуса к защите
      ignoreUnreliable: !!(ctx.precise?.triggered && ctx.precise.effect === "aimed"),
      ignoreReason: ctx.precise?.triggered && ctx.precise.effect === "aimed" ? `${ctx.precise.name}: ненадёжное укрытие бонуса не даёт.` : ""
    }
  });
  if (!defenseSetup) return;

  const defenseRoll = await rollActorCharacteristic(defenderActor, defenseAttr, {
    scene: "Дальний бой",
    action: "Защита",
    source: label,
    toMessage: !isAoE,
    rollMode: defenseSetup.rollMode,
    manualModifier: defenseSetup.manualModifier,
    coverBonus: defenseSetup.coverBonus,
    coverText: coverNote(defenseSetup.cover),
    exchange: { root: messageId, stage: "defense-roll" }
  });

  const defenseInfo = summarizeDefenseRoll(defenseRoll);
  const defenseTotal = Number(defenseInfo.total ?? defenseRoll.total ?? 0);
  const defenseSummary = withCoverNote(defenseInfo.text, defenseSetup);

  if (defenseType === "dodge") {
    await storeDodgeState(
      { actor: defenderActor, token: defenderToken },
      { total: defenseTotal, rollSummary: defenseSummary, nat1: defenseInfo.nat1 }
    );
  }

  await emitToGM({
    type: "RESOLVE_RANGED_DEFENSE",
    messageId,
    defenderTokenId: isAoE ? defenderTokenId : undefined,
    defenseType,
    defenseTotal,
    defenseRollSummary: defenseSummary,
    defenseNat1: !!defenseInfo.nat1,
    dodgeReused: false,
    defenderUserId: game.user.id
  });
}

async function handleGMRequest(payload) {
  try {
    const { type } = payload ?? {};
    if (!type) return;

    if (type === "RESOLVE_RANGED_DEFENSE") return await gmResolveRangedDefense(payload);
    if (type === "APPLY_RANGED_DAMAGE") return await gmApplyRangedDamage(payload);
    if (type === "PRECISE_KNOCKBACK") return await gmPreciseKnockback(payload);
  } catch (e) {
    console.error("OrderRanged | handleGMRequest error", e, payload);
  }
}

async function gmResolveRangedDefense(payload) {
  try {
    const {
      messageId,
      defenderTokenId,
      defenseType,
      defenseTotal,
      defenderUserId,          // если есть
      defenseSpellId,
      defenseSpellName,
      defenseCastFailed,
      defenseCastTotal,
      defenseSkillId,
      defenseSkillName,
      defenseRollSummary,
      defenseNat1,
      dodgeReused
    } = payload;

    if (!messageId) return;

    const message = game.messages.get(messageId);
    const ctx = message?.getFlag(FLAG_SCOPE, FLAG_KEY);
    if (!message || !ctx) return;
    const isAoE = !!ctx.isAoE || !!defenderTokenId;

    if (isAoE) {
      const tid = String(defenderTokenId || "");
      if (!tid) return;

      const attackTotal = Number(ctx.attackTotal) || 0;
      const autoFail = (attackTotal < AUTO_FAIL_ATTACK_BELOW) || !!ctx.autoFail;

      const perTarget = (ctx.perTarget && typeof ctx.perTarget === "object") ? ctx.perTarget : {};
      const entry = perTarget[tid];
      if (!entry) return;
      if (String(entry.state) === "resolved") return;

      const attackerToken = canvas.tokens.get(ctx.attackerTokenId);
      const attackerActor = attackerToken?.actor ?? game.actors.get(ctx.attackerActorId);
      const defenderToken = canvas.tokens.get(tid);
      const defenderActor =
        defenderToken?.actor ??
        (() => {
          const actorId = ctx.targets?.find(t => String(t.tokenId) === tid)?.actorId;
          return actorId ? game.actors.get(actorId) : null;
        })();

      if (!attackerActor || !defenderActor) return;

      const def = Number(defenseTotal) || 0;
      const hit = resolveDefenseHit({ attackTotal, defenseTotal: def, defenseNat1, autoFail });

      const newEntry = {
        ...entry,
        state: "resolved",
        defenseType: String(defenseType || ""),
        defenseTotal: def,
        hit,
        defenseSpellId: defenseType === "spell" ? (defenseSpellId || null) : null,
        defenseSpellName: defenseType === "spell" ? (defenseSpellName || null) : null,
        defenseCastFailed: defenseType === "spell" ? !!defenseCastFailed : null,
        defenseCastTotal: defenseType === "spell" ? (Number(defenseCastTotal ?? 0) || 0) : null,
        defenseSkillId: defenseType === "skill" ? (defenseSkillId || null) : null,
        defenseSkillName: defenseType === "skill" ? (defenseSkillName || null) : null,
        defenseRollSummary: defenseRollSummary || null,
        defenseNat1: !!defenseNat1,
        dodgeReused: defenseType === "dodge" ? !!dodgeReused : null,
        baseDamage: Number(entry.baseDamage ?? ctx.baseDamage ?? 0) || 0,
        bullets: Number(entry.bullets ?? ctx.bullets ?? 1) || 1
      };

      const ctx2 = foundry.utils.duplicate(ctx);
      ctx2.messageId = message.id;
      ctx2.perTarget = {
        ...(ctx2.perTarget || {}),
        [tid]: newEntry
      };

      await message.update({
        content: renderRangedAoEContent(ctx2),
        [`flags.${FLAG_SCOPE}.${FLAG_KEY}`]: ctx2
      });
      return;
    }

    if (ctx.state === "resolved") return;

    const attackerToken = canvas.tokens.get(ctx.attackerTokenId);
    const defenderToken = canvas.tokens.get(ctx.defenderTokenId);

    const attackerActor = attackerToken?.actor ?? game.actors.get(ctx.attackerActorId);
    const defenderActor = defenderToken?.actor ?? game.actors.get(ctx.defenderActorId);
    if (!attackerActor || !defenderActor) return;

    const attackTotal = Number(ctx.attackTotal) || 0;

    // Авто-провал < 10 (на GM стороне тоже фиксируем)
    if (attackTotal < AUTO_FAIL_ATTACK_BELOW) {
      await message.update({
        [`flags.${FLAG_SCOPE}.${FLAG_KEY}.state`]: "resolved",
        [`flags.${FLAG_SCOPE}.${FLAG_KEY}.autoFail`]: true,
        [`flags.${FLAG_SCOPE}.${FLAG_KEY}.hit`]: false,
        [`flags.Order.rangedAttack.defenseSkillId`]: defenseType === "skill" ? (defenseSkillId || null) : null,
        [`flags.Order.rangedAttack.defenseSkillName`]: defenseType === "skill" ? (defenseSkillName || null) : null
      });

      await ChatMessage.create({
        speaker: ChatMessage.getSpeaker({ actor: attackerActor }),
        content: `<p><strong>Дальняя атака</strong>: авто-провал (итог ${attackTotal} < ${AUTO_FAIL_ATTACK_BELOW}).</p>`,
        style: CONST.CHAT_MESSAGE_STYLES.OTHER
      });
      return;
    }

    const def = Number(defenseTotal) || 0;

    // Защита успешна при результате, равном или большем атаки.
    // Чистая 1 на защите — критический провал: защита не срабатывает.
    const hit = resolveDefenseHit({ attackTotal, defenseTotal: def, defenseNat1 });

    const defenseLabel =
      defenseType === "spell" ? `заклинание: ${defenseSpellName || "—"}` :
        defenseType === "skill" ? `навык: ${defenseSkillName || "—"}` :
          defenseType;

    const defenseSummaryText = String(defenseRollSummary || `итог защиты: ${def}`);
    const dodgeText = defenseType === "dodge"
      ? `<p><strong>Уворот:</strong> ${dodgeReused ? "используется сохранённое значение" : "новый бросок"} — <strong>${formatCharacteristicCheckTotal(def)}</strong> (${defenseSummaryText}). Результат защиты: <strong>${hit ? "ПРОВАЛ" : "УСПЕХ"}</strong>.</p>`
      : `<p><strong>Бросок защиты:</strong> ${defenseSummaryText}</p>`;

    await message.update({
      [`flags.${FLAG_SCOPE}.${FLAG_KEY}.state`]: "resolved",
      [`flags.${FLAG_SCOPE}.${FLAG_KEY}.defenseType`]: defenseType,
      [`flags.${FLAG_SCOPE}.${FLAG_KEY}.defenseTotal`]: def,
      [`flags.${FLAG_SCOPE}.${FLAG_KEY}.hit`]: hit,
      "flags.Order.rangedAttack.defenseSpellId": defenseType === "spell" ? (defenseSpellId || null) : null,
      "flags.Order.rangedAttack.defenseSpellName": defenseType === "spell" ? (defenseSpellName || null) : null,
      "flags.Order.rangedAttack.defenseCastFailed": defenseType === "spell" ? !!defenseCastFailed : null,
      "flags.Order.rangedAttack.defenseCastTotal": defenseType === "spell" ? (Number(defenseCastTotal ?? 0) || 0) : null,
      "flags.Order.rangedAttack.defenseSkillId": defenseType === "skill" ? (defenseSkillId || null) : null,
      "flags.Order.rangedAttack.defenseSkillName": defenseType === "skill" ? (defenseSkillName || null) : null,
      "flags.Order.rangedAttack.defenseRollSummary": defenseSummaryText,
      "flags.Order.rangedAttack.defenseNat1": !!defenseNat1,
      "flags.Order.rangedAttack.dodgeReused": defenseType === "dodge" ? !!dodgeReused : null
    });

    await ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ actor: defenderActor }),
      content: `<p><strong>${defenderToken?.name ?? defenderActor.name}</strong> выбрал защиту: <strong>${defenseLabel}</strong>. Защита: <strong>${formatCharacteristicCheckTotal(def)}</strong>.</p>${dodgeText}${defenseNat1 ? critFailDefenseHtml() : ""}<p><strong>Итог атаки:</strong> <strong>${hit ? "ПОПАДАНИЕ" : "ПРОМАХ"}</strong>.</p>`,
      style: CONST.CHAT_MESSAGE_STYLES.OTHER,
      flags: { Order: exchangeFlags(messageId, "defense") }
    });

    // Как в melee: кнопки нанесения урона отдельным новым сообщением после результата попадания/промаха
    if (hit) {
      const isCrit = !!ctx.isCrit;
      const isConsumableAttack = String(ctx?.sourceItemType ?? "").trim().toLowerCase() === "consumables";
      const critNote = isCrit
        ? (isConsumableAttack
          ? `<p style="color:#b00;"><strong>КРИТ:</strong> урон удваивается.</p>`
          : `<p style="color:#b00;"><strong>КРИТ:</strong> броня цели игнорируется, урон не удваивается.</p>`)
        : "";
      // ЭМП пересчитываем с бронёй цели на момент попадания
      const precise = preciseForTarget(ctx, defenderActor);
      const preciseHtml = renderPreciseBlock(precise, {
        phase: "damage",
        body: precise?.triggered ? preciseDamageNote(precise) : "",
        actions: renderPreciseHitActions(precise, {
          ctx,
          defenderTokenId: ctx.defenderTokenId,
          defenderActorId: ctx.defenderActorId ?? defenderActor?.id ?? "",
          sourceMessageId: messageId
        })
      });

      // --- Эффекты "по попаданию" ---
      // 1) Логика тегов (спец-правила)
      await handleStunDischargeOnHit({
        ctx,
        defenderActor,
        defenderToken,
        attackerActor
      });

      // 2) Универсальные эффекты оружия (OnHitEffects: debuff + уровень)
      await handleWeaponOnHitEffects({
        ctx,
        defenderActor,
        attackTotal
      });

      const attackItem = await getAttackWeaponFromCtx(ctx);
      await applyConfiguredConsumableEffectsOnHit({
        item: attackItem,
        sourceActor: attackerActor,
        targetActor: defenderActor,
        attackTotal
      });

      // Кнопки несут свой контекст в data-атрибутах: карточка урона встаёт этапом в карточку атаки
      // (mechanics/OrderExchange.js), и флагов отдельного сообщения у неё там уже нет.
      const rangedDamageAttrs = `data-src="${escapeHtml(messageId)}" data-token-id="${escapeHtml(ctx.defenderTokenId ?? "")}" data-dmg="${Number(ctx.baseDamage ?? 0) || 0}" data-bullets="${Math.max(1, Number(ctx.bullets ?? 1) || 1)}" data-crit="${isCrit ? 1 : 0}" data-mult="${Number(ctx.damageMultiplier ?? 1) || 1}"`;
      await ChatMessage.create({
        speaker: ChatMessage.getSpeaker({ actor: attackerActor, token: attackerToken }),
        content: `
      <div class="order-ranged-damage-card">
        <p><strong>Нанести урон цели:</strong> ${defenderToken?.name ?? defenderActor.name}</p>
        ${critNote}
        <button class="order-ranged-apply-damage" data-mode="armor" ${rangedDamageAttrs}>Урон с учётом брони</button>
        <button class="order-ranged-apply-damage" data-mode="pierce" ${rangedDamageAttrs}>Урон сквозь броню</button>
        ${preciseHtml}
      </div>
    `,
        style: CONST.CHAT_MESSAGE_STYLES.OTHER,
        flags: {
          Order: {
            ...exchangeFlags(messageId, "damage"),
            rangedDamage: {
              // Минимальный контекст для кнопок
              sourceMessageId: messageId,
              defenderTokenId: ctx.defenderTokenId,
              attackerTokenId: ctx.attackerTokenId,
              attackerActorId: ctx.attackerActorId,
              baseDamage: ctx.baseDamage,
              bullets: ctx.bullets,
              isCrit: isCrit,
              damageMultiplier: Number(ctx.damageMultiplier ?? 1) || 1
            }
          }
        }
      });
    }
  } catch (e) {
    console.error("OrderRanged | gmResolveRangedDefense error", e, payload);
  }
}

/* =========================================================================
   ЭМП — эффект меткого попадания (module/combat/OrderPreciseHit.js)
   ========================================================================= */

/** ЭМП для карточки атаки: настройка оружия и расчёт по итогу броска. null — у оружия ЭМП нет. */
function buildPreciseCtx(weapon, { attackTotal = 0, bullets = 1, defenderActor = null, autoFail = false } = {}) {
  if (String(weapon?.type ?? "") !== "rangeweapon") return null;
  const cfg = normalizePreciseHit(getItemSystem(weapon)?.PreciseHit);
  if (cfg.effect === "none") return null;
  const targetArmor = defenderActor ? getArmorValueFromItems(defenderActor) : null;
  const res = resolvePreciseHit(cfg, { attackTotal, bullets, targetArmor });
  if (autoFail && res.triggered) Object.assign(res, { triggered: false, armorIgnore: 0, reason: "атака провалена автоматически" });
  return { cfg, ...res };
}

/** ЭМП для конкретной цели: «Разбивающий» зависит от её брони на момент попадания */
function preciseForTarget(ctx, defenderActor) {
  const p = ctx?.precise;
  if (!p?.cfg) return null;
  if (ctx.autoFail) return { ...p, triggered: false, armorIgnore: 0 };
  const targetArmor = defenderActor ? getArmorValueFromItems(defenderActor) : null;
  return { cfg: p.cfg, ...resolvePreciseHit(p.cfg, { attackTotal: Number(ctx.attackTotal) || 0, bullets: Number(ctx.bullets) || 1, targetArmor }) };
}

/** Сколько брони снимает ЭМП при уроне этой цели: только «Выстрел в брешь» и только при попадании */
function preciseArmorIgnoreFor(ctx, defenderTokenId) {
  const p = ctx?.precise;
  if (!p?.triggered || p.effect !== "breach") return 0;
  if (ctx.isAoE) {
    if (ctx.perTarget?.[defenderTokenId]?.hit !== true) return 0;
  } else if (ctx.hit === false) return 0;
  return Math.max(0, Number(p.armorIgnore) || 0);
}

function renderPreciseBlock(p, { phase = "attack", body = "", actions = "" } = {}) {
  if (!p?.on) return "";
  const status = p.triggered
    ? (phase === "attack" ? "Сработает при попадании." : "Сработал.")
    : `Не сработал: ${escapeHtml(p.reason || "условия не выполнены")}.`;
  return `
    <div class="order-precise${p.triggered ? "" : " is-off"}">
      <div class="order-precise-head"><span>ЭМП · ${escapeHtml(p.name)}</span><span class="order-precise-th">${Number(p.threshold) || 0}+</span></div>
      <p>${escapeHtml(p.text)}</p>
      <p><em>${status}</em></p>
      ${body}
      ${actions ? `<div class="order-precise-actions">${actions}</div>` : ""}
    </div>`;
}

/** Пояснение в карточке урона: что уже сделано и что делать руками */
function preciseDamageNote(p) {
  switch (p?.effect) {
    case "breach": return `<p>Игнор ${Number(p.armorIgnore) || 0} брони уже учтён в кнопке «Урон с учётом брони».</p>`;
    case "spoil": return "<p>Вместо урона: снимите прочность предмета, в котором стоит модуль, и не наносите урон.</p>";
    case "aimed": return "<p>При защите ненадёжное укрытие не учитывалось.</p>";
    case "instant": return "<p>Повторный выстрел не тратит действия. Отметка «использован в этом раунде» ставится после броска.</p>";
    default: return "";
  }
}

function knockbackButton({ ctx, tokenId, cells, sourceMessageId, icon = false }) {
  const label = `Оттолкнуть на ${cells} кл.`;
  const attrs = `data-src="${escapeHtml(sourceMessageId)}" data-attacker-token-id="${escapeHtml(ctx.attackerTokenId ?? "")}" data-token-id="${escapeHtml(tokenId)}" data-cells="${Number(cells) || 0}"`;
  return icon
    ? `<button type="button" class="order-ranged-precise-knockback order-aoe-btn" ${attrs} title="${label}" aria-label="${label}"><i class="fas fa-arrows-left-right" aria-hidden="true"></i></button>`
    : `<button type="button" class="order-ranged-precise-knockback" ${attrs}><i class="fas fa-arrows-left-right" aria-hidden="true"></i> ${label}</button>`;
}

function instantShotButton(sourceMessageId) {
  return `<button type="button" class="order-ranged-precise-instant" data-src="${escapeHtml(sourceMessageId)}"><i class="fas fa-bolt" aria-hidden="true"></i> Мгновенный выстрел</button>`;
}

/** Кнопки ЭМП в карточке урона одной цели */
function renderPreciseHitActions(p, { ctx, defenderTokenId, defenderActorId, sourceMessageId }) {
  if (!p?.triggered) return "";
  const common = { targetTokenId: defenderTokenId, targetActorId: defenderActorId, attackerActorId: ctx.attackerActorId ?? "", source: p.name };
  switch (p.effect) {
    case "shatter":
      return renderDurabilityButton({ ...common, amount: p.durability, preselect: ["Armor"], label: `Прочность брони −${p.durability}` });
    case "spoil":
      return renderDurabilityButton({ ...common, amount: p.durability, preselect: [], label: `Прочность модуля −${p.durability}` });
    case "knockback":
      return knockbackButton({ ctx, tokenId: defenderTokenId, cells: p.cells, sourceMessageId });
    case "instant":
      return instantShotButton(sourceMessageId);
    default:
      return "";
  }
}

/** Значки ЭМП в строке цели атаки по области (после защиты, только при попадании) */
function renderPreciseAoETargetButtons(ctx, tokenId, entry) {
  const base = ctx?.precise;
  if (!base?.triggered || entry?.hit !== true) return "";
  if (!["shatter", "spoil", "knockback"].includes(base.effect)) return "";
  const actor = canvas?.tokens?.get?.(tokenId)?.actor ?? null;
  const p = base.effect === "shatter" ? (preciseForTarget(ctx, actor) ?? base) : base;
  if (!p.triggered) return "";
  const actorId = ctx.targets?.find((t) => String(t.tokenId) === String(tokenId))?.actorId ?? actor?.id ?? "";
  const common = { targetTokenId: tokenId, targetActorId: actorId, attackerActorId: ctx.attackerActorId ?? "", source: p.name, icon: true };
  // значки стилизуются только внутри .order-aoe-actions
  const wrap = (html) => `<div class="order-aoe-actions order-precise-aoe" role="group" aria-label="${escapeHtml(p.name)}">${html}</div>`;
  if (p.effect === "shatter") return wrap(renderDurabilityButton({ ...common, amount: p.durability, preselect: ["Armor"], label: `${p.name}: прочность брони −${p.durability}` }));
  if (p.effect === "spoil") return wrap(renderDurabilityButton({ ...common, amount: p.durability, preselect: [], label: `${p.name}: прочность модуля −${p.durability}` }));
  return wrap(knockbackButton({ ctx, tokenId, cells: p.cells, sourceMessageId: ctx.messageId ?? "", icon: true }));
}

/** Блок ЭМП в карточке атаки по области */
function renderPreciseAoEBlock(ctx) {
  const p = ctx?.precise;
  if (!p?.on) return "";
  const per = ctx.perTarget && typeof ctx.perTarget === "object" ? Object.values(ctx.perTarget) : [];
  const anyHit = per.some((e) => e?.hit === true);
  const actions = p.triggered && p.effect === "instant" && anyHit ? instantShotButton(ctx.messageId ?? "") : "";
  let body = "";
  if (p.triggered && p.effect === "breach") body = "<p>Игнор брони учитывается в кнопках урона по каждой цели, в которую попали.</p>";
  if (p.triggered && ["shatter", "spoil", "knockback"].includes(p.effect)) body = "<p>Кнопка эффекта появится в строке цели после попадания.</p>";
  return renderPreciseBlock(p, { phase: anyHit ? "damage" : "attack", body, actions });
}

/* ---------- Отталкивающий выстрел ---------- */

async function onPreciseKnockbackClick(event) {
  event.preventDefault();
  const btn = event.currentTarget;
  const attackerTokenId = String(btn.dataset.attackerTokenId || "");
  const defenderTokenId = String(btn.dataset.tokenId || "");
  const cells = Math.max(0, Number(btn.dataset.cells ?? 0) || 0);
  const attackerActor = canvas.tokens.get(attackerTokenId)?.actor;
  if (!(game.user.isGM || attackerActor?.isOwner)) {
    return ui.notifications.warn("Оттолкнуть цель может GM или владелец атакующего.");
  }
  if (!defenderTokenId || !cells) return;
  await emitToGM({ type: "PRECISE_KNOCKBACK", attackerTokenId, defenderTokenId, cells, sourceMessageId: String(btn.dataset.src || "") });
}

/** Упрётся ли токен в стену на отрезке (центр → центр). Без API столкновений считаем, что путь свободен. */
function knockbackBlocked(token, from, to) {
  try {
    if (typeof token?.checkCollision === "function") return !!token.checkCollision(to, { origin: from, type: "move", mode: "any" });
  } catch (e) { /* другой формат API: пробуем запасной путь */ }
  try {
    const backend = CONFIG.Canvas?.polygonBackends?.move;
    if (backend?.testCollision) return !!backend.testCollision(from, to, { type: "move", mode: "any" });
  } catch (e) { /* нет запасного пути */ }
  return false;
}

/** GM: оттолкнуть цель от стрелка на N клеток, останавливаясь у стены и края сцены */
async function gmPreciseKnockback({ attackerTokenId, defenderTokenId, cells }) {
  const att = canvas.tokens.get(attackerTokenId);
  const def = canvas.tokens.get(defenderTokenId);
  if (!att || !def) return ui.notifications?.warn?.("Стрелок или цель не найдены на текущей сцене.");
  const n = Math.min(20, Math.max(0, Math.trunc(Number(cells) || 0)));
  if (!n) return;

  const gs = canvas.grid.size;
  const dx = def.center.x - att.center.x;
  const dy = def.center.y - att.center.y;
  const len = Math.hypot(dx, dy);
  if (!len) return;

  // На квадратной сетке толкаем по одному из 8 направлений, иначе — по прямой от стрелка
  const gridless = canvas.grid.isGridless ?? (canvas.grid.type === CONST.GRID_TYPES.GRIDLESS);
  const square = canvas.grid.isSquare ?? (canvas.grid.type === CONST.GRID_TYPES.SQUARE);
  let step;
  if (square && !gridless) {
    const oct = Math.round(Math.atan2(dy, dx) / (Math.PI / 4));
    step = { x: Math.round(Math.cos(oct * Math.PI / 4)) * gs, y: Math.round(Math.sin(oct * Math.PI / 4)) * gs };
  } else {
    step = { x: (dx / len) * gs, y: (dy / len) * gs };
  }

  const doc = def.document;
  const off = { x: def.center.x - doc.x, y: def.center.y - doc.y };
  const dims = canvas.dimensions;
  const w = (Number(doc.width) || 1) * gs;
  const h = (Number(doc.height) || 1) * gs;
  let dest = { x: doc.x, y: doc.y };
  let moved = 0;
  for (let i = 1; i <= n; i++) {
    let cand = { x: doc.x + step.x * i, y: doc.y + step.y * i };
    if (!square && !gridless && typeof canvas.grid.getCenterPoint === "function") {
      const c = canvas.grid.getCenterPoint({ x: cand.x + off.x, y: cand.y + off.y });
      cand = { x: c.x - off.x, y: c.y - off.y };
    }
    const out = cand.x < dims.sceneX || cand.y < dims.sceneY || cand.x + w > dims.sceneX + dims.sceneWidth || cand.y + h > dims.sceneY + dims.sceneHeight;
    if (out) break;
    const from = { x: dest.x + off.x, y: dest.y + off.y };
    const to = { x: cand.x + off.x, y: cand.y + off.y };
    if (knockbackBlocked(def, from, to)) break;
    dest = cand;
    moved = i;
  }

  const name = def.name ?? def.actor?.name ?? "Цель";
  if (!moved) {
    await ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ token: att.document }),
      content: `<p><strong>${escapeHtml(name)}</strong> не сдвигается: сразу за целью стена или край сцены.</p>`,
      style: CONST.CHAT_MESSAGE_STYLES.OTHER
    });
    return;
  }
  await doc.update({ x: Math.round(dest.x), y: Math.round(dest.y) }, { orderKnockback: true });
  await ChatMessage.create({
    speaker: ChatMessage.getSpeaker({ token: att.document }),
    content: `<p><strong>${escapeHtml(name)}</strong> отброшен на ${moved} кл.${moved < n ? ` из ${n}: дальше препятствие` : ""}. Наказания не провоцирует.</p>`,
    style: CONST.CHAT_MESSAGE_STYLES.OTHER
  });
}

/* ---------- Мгновенный выстрел ---------- */

const INSTANT_FLAG = "preciseInstantRound";
const currentRoundKey = () => (game.combat?.started ? `${game.combat.id}:${game.combat.round}` : "");

async function markInstantShotUsed(actor) {
  const key = currentRoundKey();
  if (!key || !actor?.isOwner) return;
  try { await actor.setFlag(FLAG_SCOPE, INSTANT_FLAG, key); } catch (e) { console.warn("OrderRanged | instant shot flag", e); }
}

async function onPreciseInstantClick(event) {
  event.preventDefault();
  const btn = event.currentTarget;
  const srcId = String(btn.dataset.src || "");
  const ctx = game.messages.get(srcId)?.getFlag(FLAG_SCOPE, FLAG_KEY);
  if (!ctx) return ui.notifications.error("Не найден контекст исходной атаки.");
  const attackerToken = canvas.tokens.get(ctx.attackerTokenId);
  const attackerActor = attackerToken?.actor ?? game.actors.get(ctx.attackerActorId);
  if (!attackerActor) return ui.notifications.warn("Стрелок не найден.");
  if (!(game.user.isGM || attackerActor.isOwner)) return ui.notifications.warn("Стрелять может GM или владелец стрелка.");

  const key = currentRoundKey();
  if (key && attackerActor.getFlag(FLAG_SCOPE, INSTANT_FLAG) === key) {
    return ui.notifications.warn("Мгновенный выстрел уже был в этом раунде.");
  }
  const weapon = (ctx.weaponUuid ? await fromUuid(ctx.weaponUuid).catch(() => null) : null) ?? attackerActor.items.get(ctx.weaponId);
  if (!weapon) return ui.notifications.warn("Оружие для повторного выстрела не найдено.");
  await startRangedAttack({ attackerActor, weapon, instant: true });
}

function getKeptD20Result(roll, rollMode) {
  const d20 = roll?.dice?.find(d => d?.faces === 20);
  if (!d20?.results?.length) return null;

  const results = d20.results.map(r => Number(r.result ?? 0));

  if (rollMode === "adv") return Math.max(...results);
  if (rollMode === "dis") return Math.min(...results);

  return results[0] ?? null;
}

function getArmorValueFromItems(actor) {
  const items = actor?.items ?? [];
  const equipped = items.filter(i => {
    if (!i) return false;
    if (i.type !== "Armor") return false;
    const sys = getItemSystem(i);
    return !!(sys?.isEquiped && sys?.isUsed);
  });

  if (!equipped.length) return getActorArmorDefenseBonus(actor);

  let best = 0;
  for (const a of equipped) {
    const sys = getItemSystem(a);
    const val = armorPotentialOf(a);
    if (val > best) best = val;
  }
  return best + (Number(actor?.system?._perkBonuses?.Armor ?? 0) || 0) + getActorArmorDefenseBonus(actor);
}

function actorHasActiveArmor(actor) {
  const items = actor?.items ?? [];
  return items.some(i => {
    if (!i) return false;
    if (i.type !== "Armor") return false;
    const sys = getItemSystem(i);
    return !!(sys?.isEquiped && sys?.isUsed);
  });
}

/**
 * Накладывает дебафф так, чтобы НЕ понижать стадию, если она уже выше.
 * Например, если уже Dizziness 2, то попытка наложить Dizziness 1 ничего не сделает.
 */
async function applyDebuffAtLeast(actor, debuffKey, desiredState) {
  const want = Math.max(1, Number(desiredState) || 1);
  const existing = actor?.effects?.find(e => e?.getFlag?.("Order", "debuffKey") === debuffKey);
  const cur = Number(existing?.getFlag?.("Order", "stateKey") ?? 0) || 0;

  const next = Math.max(cur, want);
  if (next === cur) return;

  if (typeof actor?._applyDebuff === "function") {
    await actor._applyDebuff(debuffKey, String(next));
  } else {
    console.warn(`Order | _applyDebuff not found on actor for ${debuffKey}`);
  }
}

async function getAttackWeaponFromCtx(ctx) {
  // Предпочтительно — по UUID из исходного сообщения атаки
  if (ctx?.weaponUuid) {
    try {
      const doc = await fromUuid(ctx.weaponUuid);
      if (doc) return doc;
    } catch (e) {
      console.warn("OrderRange | fromUuid weapon failed", e);
    }
  }

  // Фолбэк — по attackerActorId + weaponId (если UUID отсутствует)
  const attackerActor =
    game.actors.get(ctx?.attackerActorId) ??
    canvas.tokens.get(ctx?.attackerTokenId)?.actor ??
    null;

  return attackerActor?.items?.get(ctx?.weaponId) ?? null;
}

async function applyConfiguredConsumableEffectsOnHit({ item, sourceActor, targetActor, attackTotal } = {}) {
  try {
    if (!item || String(item?.type || "") !== "Consumables" || !targetActor) return;

    const configuredEffects = normalizeConfiguredEffects(item?.system?.Effects);
    if (!configuredEffects.length) return;

    const threshold = Number(item?.system?.EffectThreshold ?? 0) || 0;
    const total = Number(attackTotal ?? 0) || 0;
    if (total <= threshold) return;

    await applySpellEffects({
      casterActor: sourceActor ?? targetActor,
      targetActor,
      spellItem: item,
      attackTotal: total,
      silent: true
    });
  } catch (e) {
    console.error("OrderRanged | applyConfiguredConsumableEffectsOnHit failed", e);
  }
}

function getWeaponEffectThreshold(weapon) {
  const raw = weapon?.system?.EffectThreshold ?? 0;
  const n = Number(raw);
  return Number.isFinite(n) ? n : 0;
}

function getWeaponOnHitEffects(weapon) {
  const raw = weapon?.system?.OnHitEffects;
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === "object") {
    return Object.entries(raw)
      .filter(([k]) => /^\d+$/.test(String(k)))
      .sort((a, b) => Number(a[0]) - Number(b[0]))
      .map(([, v]) => v);
  }
  return [];
}

/**
 * Универсальные эффекты оружия при попадании (выбор дебаффа + уровень на листе оружия).
 * Правило как в melee:
 * - эффекты срабатывают только если итог атаки > порога EffectThreshold
 * - stateKey трактуем как "сколько стадий добавить" (стакуем, кап = 3)
 */
async function handleWeaponOnHitEffects({ ctx, defenderActor, attackTotal }) {
  try {
    const weapon = await getAttackWeaponFromCtx(ctx);
    if (!weapon || !defenderActor) return;

    const effects = getWeaponOnHitEffects(weapon)
      .filter(e => e && typeof e === "object" && e.debuffKey);
    if (!effects.length) return;

    const threshold = getWeaponEffectThreshold(weapon);
    const total = Number(attackTotal) || 0;
    if (total <= threshold) return;

    for (const entry of effects) {
      const debuffKey = String(entry.debuffKey ?? "").trim();
      if (!debuffKey) continue;

      const addStates = Math.max(1, Math.min(3, Number(entry.stateKey ?? 1) || 1));

      // Prefer the system helper (stacks + respects maxState), fallback to "set stage".
      if (typeof defenderActor?._addDebuff === "function") {
        await defenderActor._addDebuff(debuffKey, addStates);
      } else if (typeof defenderActor?._applyDebuff === "function") {
        await defenderActor._applyDebuff(debuffKey, String(addStates));
      }
    }
  } catch (e) {
    console.error("OrderRanged | handleWeaponOnHitEffects failed", e);
  }
}

/**
 * Логика тега "Оглушающий разряд":
 * - без брони: <10 => Stunned(3), 10-13 => Dizziness(1), 14+ => ничего
 * - в броне:  <6 => Stunned(3), 6-9   => Dizziness(1), 10+ => ничего
 */
async function handleStunDischargeOnHit({ ctx, defenderActor, defenderToken, attackerActor, suppressChat = false }) {
  // ВАЖНО: weaponHasTag/normalizeTagKeySafe у тебя уже есть из пункта 2 (Крупный калибр).
  // Если по какой-то причине их нет — скажи, я дам короткий fallback.
  const weapon = await getAttackWeaponFromCtx(ctx);
  if (!weapon) return;

  const hasTag = typeof weaponHasTag === "function"
    ? weaponHasTag(weapon, "оглушающий разряд")
    : (Array.isArray(weapon?.system?.tags) && weapon.system.tags.includes("оглушающий разряд"));

  if (!hasTag) return;

  const armored = actorHasActiveArmor(defenderActor);

  const dcUnconscious = armored ? 6 : 10;
  const dcDizziness = armored ? 10 : 14;

  // Бросаем проверку Выносливости (Stamina) — как “защита/проверка” с учётом модов и AE
  const saveRoll = await rollActorCharacteristic(defenderActor, "Stamina", {
    scene: "Оглушающий разряд",
    action: "Проверка",
    source: `Смиритель (${armored ? "цель в броне" : "без брони"})`,
    toMessage: !suppressChat
  });

  const total = Number(saveRoll?.total ?? 0) || 0;

  let applied = null;

  if (total < dcUnconscious) {
    // “без сознания” = Оглушение 3 степени
    await defenderActor._addDebuff("Stunned", 3);     // +3 стадий, кап 3 => фактически станет 3
    applied = "Stunned (3)";
  } else if (total < dcDizziness) {
    // “ошеломление” = Dizziness 1
    await defenderActor._addDebuff("Dizziness", 1);   // +1 стадия, кап 3
    applied = "Dizziness (1)";
  }

  const attackerName =
    attackerActor?.name ??
    canvas.tokens.get(ctx?.attackerTokenId)?.name ??
    "Атакующий";

  const targetName = defenderToken?.name ?? defenderActor?.name ?? "Цель";

  const resultText = applied
    ? `получает <strong>${applied}</strong>.`
    : `устоял и не получает эффектов.`;

  if (!suppressChat) {
    await ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ actor: defenderActor, token: defenderToken }),
      content: `
        <p><strong>Оглушающий разряд:</strong> ${attackerName} → ${targetName}.<br/>
        Проверка <strong>Stamina</strong>: <strong>${total}</strong> (пороги: ${dcUnconscious}/${dcDizziness}) → ${resultText}
        </p>
      `,
      style: CONST.CHAT_MESSAGE_STYLES.OTHER
    });
  }
}

async function onApplyRangedDamageClick(event) {
  event.preventDefault();

  const button = event.currentTarget;
  const mode = button.dataset.mode; // "armor" | "pierce"
  if (!mode) return;

  const messageEl = button.closest?.(".message");
  const messageId = messageEl?.dataset?.messageId;
  if (!messageId) return ui.notifications.error("Не удалось определить сообщение атаки.");

  const message = game.messages.get(messageId);

  const dmgCtx = message?.getFlag("Order", "rangedDamage");
  if (dmgCtx) {
    // Старый формат: кнопки урона в отдельном сообщении
    const attackerToken = canvas.tokens.get(dmgCtx.attackerTokenId);
    const attackerActor = attackerToken?.actor ?? game.actors.get(dmgCtx.attackerActorId);
    if (!(game.user.isGM || attackerActor?.isOwner)) {
      return ui.notifications.warn("Наносить урон может GM или владелец атакующего.");
    }

    await emitToGM({
      type: "APPLY_RANGED_DAMAGE",
      sourceMessageId: dmgCtx.sourceMessageId,
      defenderTokenId: dmgCtx.defenderTokenId,
      baseDamage: dmgCtx.baseDamage,
      bullets: dmgCtx.bullets,
      mode,
      isCrit: !!dmgCtx.isCrit,
      damageMultiplier: Number(dmgCtx.damageMultiplier ?? 1) || 1
    });
    return;
  }

  // AoE формат: кнопки урона живут в исходной карточке атаки (в строке цели)
  const sourceMessageId = String(button.dataset.src || "");
  const defenderTokenId = String(button.dataset.tokenId || "");
  const baseDamage = Number(button.dataset.dmg ?? 0) || 0;
  const bullets = Math.max(1, Number(button.dataset.bullets ?? 1) || 1);
  const isCrit = button.dataset.crit === "1";
  const damageMultiplier = Number(button.dataset.mult ?? 1) || 1;

  if (!sourceMessageId || !defenderTokenId) {
    return ui.notifications.error("Недостаточно данных для применения урона.");
  }

  const srcMsg = game.messages.get(sourceMessageId);
  const srcCtx = srcMsg?.getFlag(FLAG_SCOPE, FLAG_KEY);
  if (!srcCtx) {
    return ui.notifications.error("Не найден контекст исходной атаки.");
  }

  const attackerToken = canvas.tokens.get(srcCtx.attackerTokenId);
  const attackerActor = attackerToken?.actor ?? game.actors.get(srcCtx.attackerActorId);
  if (!(game.user.isGM || attackerActor?.isOwner)) {
    return ui.notifications.warn("Наносить урон может GM или владелец атакующего.");
  }

  await emitToGM({
    type: "APPLY_RANGED_DAMAGE",
    sourceMessageId,
    defenderTokenId,
    baseDamage,
    bullets,
    mode,
    isCrit,
    damageMultiplier
  });

}

async function gmApplyRangedDamage({ defenderTokenId, baseDamage, bullets, mode, isCrit, damageMultiplier, sourceMessageId }) {
  try {
    const token = canvas.tokens.get(defenderTokenId);
    const actor = token?.actor;
    if (!token || !actor) return;

    let srcMsg = null;
    let ctx = null;
    if (sourceMessageId) {
      srcMsg = game.messages.get(sourceMessageId);
      ctx = srcMsg?.getFlag(FLAG_SCOPE, FLAG_KEY) ?? null;
    }

    const isAoE = !!ctx?.isAoE;
    const normalizedMode = String(mode === "true" ? "pierce" : (mode || "armor")).trim().toLowerCase();
    const isEffectsMode = normalizedMode === "effects";
    const isCritMode = normalizedMode === "crit";
    const isConsumableWorkflow = String(ctx?.sourceItemType ?? "").trim().toLowerCase() === "consumables";
    if (isCritMode && isConsumableWorkflow) return;

    // Anti-double apply: помечаем в исходном сообщении
    if (srcMsg && ctx) {
      if (isAoE) {
        const entry = ctx?.perTarget?.[defenderTokenId];
        if (!entry) return;
        if (isEffectsMode ? !!entry.effectsApplied : !!entry.damageApplied) return;

        const ctx2 = foundry.utils.duplicate(ctx);
        ctx2.messageId = srcMsg.id;
        ctx2.perTarget = foundry.utils.mergeObject(foundry.utils.duplicate(ctx.perTarget || {}), {
          [defenderTokenId]: {
            ...(ctx.perTarget?.[defenderTokenId] || {}),
            damageApplied: isEffectsMode ? !!entry.damageApplied : true,
            effectsApplied: isEffectsMode ? true : !!entry.effectsApplied
          }
        }, { inplace: false });

        await srcMsg.update({
          content: renderRangedAoEContent(ctx2),
          [`flags.${FLAG_SCOPE}.${FLAG_KEY}`]: ctx2
        });
      } else {
        if (isEffectsMode) return;
        if (ctx?.damageApplied) return;
        await srcMsg.update({ [`flags.${FLAG_SCOPE}.${FLAG_KEY}.damageApplied`]: true });
      }
    }

    if (isEffectsMode) {
      if (!ctx || !isAoE) return;

      const attackerToken = canvas.tokens.get(ctx.attackerTokenId);
      const attackerActor = attackerToken?.actor ?? game.actors.get(ctx.attackerActorId);
      const attackTotal = Number(ctx.attackTotal) || 0;
      if (!attackerActor) return;

      await handleStunDischargeOnHit({
        ctx,
        defenderActor: actor,
        defenderToken: token,
        attackerActor,
        suppressChat: true
      });

      await handleWeaponOnHitEffects({
        ctx,
        defenderActor: actor,
        attackTotal
      });

      const attackItem = await getAttackWeaponFromCtx(ctx);
      await applyConfiguredConsumableEffectsOnHit({
        item: attackItem,
        sourceActor: attackerActor,
        targetActor: actor,
        attackTotal
      });
      return;
    }

    const dmg = Math.max(0, Number(baseDamage) || 0);
    const shots = Math.max(1, Number(bullets) || 1);

    // Крит огнестрельного оружия (рулбук, с. 139): урон НЕ удваивается, броня цели игнорируется.
    // Броня при этом у цели есть: двойной урон «по цели без брони» крит не включает.
    // Расходники (гранаты) сохраняют прежнее правило: крит удваивает урон.
    const applyCrit = !!isCrit || isCritMode;
    const critDoubles = applyCrit && isConsumableWorkflow;
    const critIgnoresArmor = applyCrit && !isConsumableWorkflow;
    const mult = Number(damageMultiplier ?? 1);
    const safeMult = Number.isFinite(mult) && mult > 0 ? mult : 1;

    // урон за пулю с учётом скрытности (×1.5 при успехе)
    // Требование: урон всегда целый, округление ВВЕРХ
    const perShotBase = Math.ceil(dmg * safeMult * (critDoubles ? 2 : 1));

    const armor = getArmorValueFromItems(actor);
    const attackWeapon = await getAttackWeaponFromCtx(ctx);
    const tagIgnore = getWeaponArmorIgnoreValue(attackWeapon);
    // ЭМП «Выстрел в брешь»: сработал при попадании — броня цели меньше на N (складывается с тегами)
    const preciseIgnore = preciseArmorIgnoreFor(ctx, defenderTokenId);
    const armorIgnore = tagIgnore + preciseIgnore;
    const effectiveArmor = critIgnoresArmor ? 0 : Math.max(0, armor - armorIgnore);
    const ignoredArmor = armor - effectiveArmor;

    // Отличие ranged:
    // - armor mode: считаем по каждой пуле отдельно: max(0, perShotBase - effectiveArmor) * shots
    // - pierce: броню игнорируем всегда
    // - крит: броня игнорируется даже в armor mode (по ТЗ)
    let totalDamage = 0;

    if (normalizedMode === "pierce") {
      totalDamage = perShotBase * shots;
    } else if (normalizedMode === "half" && isConsumableWorkflow) {
      // Grenades: halve the incoming damage first, then subtract FULL armor.
      // This avoids implicitly halving armor via (damage - armor) / 2.
      const perShotHalfBase = Math.ceil(perShotBase / 2);
      const perShotAfterArmor = Math.max(0, perShotHalfBase - effectiveArmor);
      totalDamage = perShotAfterArmor * shots;
    } else {
      const perShotAfterArmor = Math.max(0, perShotBase - effectiveArmor);
      totalDamage = perShotAfterArmor * shots;
      if (normalizedMode === "half") totalDamage = Math.ceil(totalDamage / 2);
    }

    const sys = getActorSystem(actor);
    const currentHealth = Number(sys?.Health?.value ?? 0);
    const newHealth = Math.max(0, currentHealth - totalDamage);

    // Журнал ХП и квитанция на карточке атаки (core/hp-ledger.js)
    await actor.update({ "system.Health.value": newHealth }, hpContext({
      label: ctx?.weaponName || attackWeapon?.name || "Дальняя атака",
      by: canvas.tokens.get(ctx?.attackerTokenId)?.name ?? game.actors.get(ctx?.attackerActorId)?.name ?? "",
      note: damageNote({
        base: Math.ceil(dmg * safeMult),
        crit: !!critDoubles,
        armor,
        ignored: ignoredArmor,
        pierce: normalizedMode === "pierce",
        half: normalizedMode === "half",
        extra: [shots > 1 ? `пуль ${shots}` : "", critIgnoresArmor ? "крит: броня не считается" : ""].filter(Boolean).join(", ")
      }),
      msg: sourceMessageId || null,
      key: isAoE ? defenderTokenId : null,
      lock: !!(srcMsg && ctx)
    }));

    canvas.interface.createScrollingText(token.center, `-${totalDamage}`, {
      fontSize: 32,
      fill: "#ff0000",
      stroke: "#000000",
      strokeThickness: 4,
      jitter: 0.5
    });

    const preciseName = preciseIgnore > 0 ? String(ctx?.precise?.name ?? "ЭМП") : "";
    const armorInfo = (normalizedMode !== "pierce")
      ? (critIgnoresArmor
        ? ` (броня ${armor} игнорируется: крит)`
        : ignoredArmor > 0
          ? ` (броня ${armor} − игнор ${ignoredArmor}${preciseName ? `, из них ${Math.min(preciseIgnore, ignoredArmor)} — ${escapeHtml(preciseName)}` : ""} = ${effectiveArmor})`
          : ` (броня ${armor})`)
      : "";
    const critInfo = critDoubles ? ` <strong>(КРИТ ×2)</strong>` : (applyCrit ? ` <strong>(КРИТ)</strong>` : "");
    const halfInfo = normalizedMode === "half" ? ` <strong>(половина)</strong>` : "";

    if (!isAoE && shouldPostHpChatLog(actor)) {
      await ChatMessage.create({
        speaker: ChatMessage.getSpeaker({ actor }),
        content: `<p><strong>${token.name}</strong> получает урон: <strong>${totalDamage}</strong>${halfInfo}${critInfo}${armorInfo}. (пули: ${shots})</p>`,
        style: CONST.CHAT_MESSAGE_STYLES.OTHER,
        // в карточке атаки эту строку заменяет квитанция; без карточки сообщение остаётся
        flags: { Order: exchangeFlags(sourceMessageId, "log") }
      });
    }
  } catch (e) {
    console.error("OrderRanged | gmApplyRangedDamage ERROR", e);
  }
}

async function rollActorCharacteristicWithMode(actor, attribute, rollMode, kind, {
  scene = "Дальний бой",
  action = "Проверка",
  source = null
} = {}) {
  const { value, mods } = getCharacteristicValueAndMods(actor, attribute);
  const external = getExternalRollModifierFromEffects(actor, kind);

  const dice =
    rollMode === "dis" ? "2d20kl1" :
      rollMode === "adv" ? "2d20kh1" :
        "1d20";

  const parts = [dice];
  if (value !== 0) parts.push(value > 0 ? `+ ${value}` : `- ${Math.abs(value)}`);
  if (mods !== 0) parts.push(mods > 0 ? `+ ${mods}` : `- ${Math.abs(mods)}`);
  if (external !== 0) parts.push(external > 0 ? `+ ${external}` : `- ${Math.abs(external)}`);

  const roll = await new Roll(parts.join(" ")).roll();

  const flavor = buildCombatRollFlavor({
    scene,
    action,
    source: source ?? `Характеристика: ${attribute}`,
    rollMode,
    characteristic: attribute,
    applyModifiers: true,
    effectsMod: external
  });

  await roll.toMessage({
    speaker: ChatMessage.getSpeaker({ actor }),
    flavor
  });

  return roll;
}

async function onRangedStealthClick(event) {
  event.preventDefault();

  const button = event.currentTarget;
  const mode = button.dataset.stealth; // "dis" | "normal"
  if (!mode) return;

  const messageEl = button.closest?.(".message");
  const messageId = messageEl?.dataset?.messageId;
  if (!messageId) return ui.notifications.error("Не удалось определить сообщение атаки.");

  const message = game.messages.get(messageId);
  const ctx = message?.getFlag(FLAG_SCOPE, FLAG_KEY);
  if (!ctx) return ui.notifications.error("В сообщении нет контекста дальнобойной атаки.");

  if (!ctx.hidden) {
    ui.notifications.warn("Это не скрытая атака.");
    return;
  }

  // Разрешаем делать проверку только 1 раз
  if (ctx.stealth?.resolved) {
    ui.notifications.info("Проверка скрытности уже выполнена.");
    return;
  }

  // Выполнять может владелец атакующего или GM
  // ВАЖНО: для скрытности бросает атакующий, поэтому берём actor строго по attackerActorId
  const attackerActor = game.actors.get(ctx.attackerActorId) ?? canvas.tokens.get(ctx.attackerTokenId)?.actor;
  const attackerToken = canvas.tokens.get(ctx.attackerTokenId) ?? attackerActor?.getActiveTokens?.()[0] ?? null;

  if (!attackerActor) return ui.notifications.error("Не найден атакующий для проверки скрытности.");

  const defenderActor = game.actors.get(ctx.defenderActorId) ?? canvas.tokens.get(ctx.defenderTokenId)?.actor;
  const defenderToken = canvas.tokens.get(ctx.defenderTokenId) ?? defenderActor?.getActiveTokens?.()[0] ?? null;

  if (!defenderActor) return ui.notifications.error("Не найден защитник для проверки скрытности.");


  // Stealth атакующего: normal или disadv
  const attackerRoll = await rollActorCharacteristicWithMode(
    attackerActor,
    "Stealth",
    mode === "dis" ? "dis" : "normal",
    "attack",
    { scene: "Дальний бой", action: "Проверка", source: "Скрытность" }
  );

  const defenderRoll = await rollActorCharacteristicWithMode(
    defenderActor,
    "Knowledge",
    "normal",
    "defense",
    { scene: "Дальний бой", action: "Проверка", source: "Знания цели" }
  );

  const a = Number(attackerRoll.total ?? 0);
  const d = Number(defenderRoll.total ?? 0);

  // успех только если строго >
  const success = a > d;
  const multiplier = success ? 1.5 : 1;

  // Сохраняем в флаги исходного сообщения атаки
  await message.update({
    [`flags.${FLAG_SCOPE}.${FLAG_KEY}.stealth`]: {
      resolved: true,
      mode: mode === "dis" ? "dis" : "normal",
      attackerTotal: a,
      defenderTotal: d,
      success
    },
    [`flags.${FLAG_SCOPE}.${FLAG_KEY}.damageMultiplier`]: multiplier
  });

  // Пишем краткий результат в чат (как в melee стиле)
  await ChatMessage.create({
    speaker: ChatMessage.getSpeaker({ actor: attackerActor, token: attackerToken }),
    content: `<p><strong>Скрытность:</strong> Stealth ${a} vs Knowledge ${d} → <strong>${success ? "УСПЕХ" : "ПРОВАЛ"}</strong>${success ? " (урон каждой пули × 1.5)" : ""}.</p>`,
    style: CONST.CHAT_MESSAGE_STYLES.OTHER
  });
}
