/**
 * Order | Классический лист персонажа (AppV1 ActorSheet).
 * У игроков по умолчанию новый лист OrderPlayerSheetX; этот остаётся в выборе листа и служит
 * базой для листов NPC и дрона.
 * Важно: в файле также глобальные хуки ActiveEffect (create/update/delete). Они раскладывают
 * изменения `myCustomEffect.<Характеристика>Mod` (тип custom) в `system.<Характеристика>.modifiers`
 * и работают при любом открытом листе.
 */
import { createMeleeAttackMessage, createMeleeAoEAttackMessage } from "../combat/OrderMelee.js";
import { collectWeaponAoETargetIds } from "../combat/OrderWeaponAoE.js";
import { startRangedAttack } from "../combat/OrderRange.js";
import { startSpellCast } from "../spells/OrderSpell.js";
import { startSkillUse } from "../skills/OrderSkill.js";
import { buildSpellDeliveryPipeline, buildSkillDeliveryPipeline } from "../mechanics/OrderDeliveryPipeline.js";
import { getSkillCooldownView } from "../skills/OrderSkillCooldown.js";
import { OrderCharacterCreationWizard } from "../apps/OrderCharacterCreationWizard.js";
import { OrderRankUpWizard } from "../apps/OrderRankUpWizard.js";
import { buildWeaponAttackFormula, getWeaponAttackEntries, getWeaponAttackEntryLabel, resolveWeaponAttackSelection } from "../combat/OrderWeaponAttackFormula.js";
import { OrderPlayerSheetGuideApp } from "../apps/OrderPlayerSheetGuideApp.js";
import { getCharacteristicKeyFromPath, isActorCharacteristicHidden, makeAutoSuccessRoll } from "../mechanics/OrderHiddenCharacteristic.js";
import { getEffectChanges, isOrderCustomChange } from "../core/effects.js";
import { isLevelable, lvFlags } from "../leveling/rules.js";
import { preparePayment } from "../core/action-economy.js";

/* === Совместимость с Foundry VTT v13/v14 (миграция системы с v11) === */
const ActorSheet = foundry.appv1?.sheets?.ActorSheet ?? globalThis.ActorSheet;
const Dialog = foundry.appv1?.api?.Dialog ?? globalThis.Dialog;


const MASS_ATTACK_TAG_KEY = "массовая атака";
const L_SWING_TAG_KEY = "г-образный взмах";
const L_SWING_AOE_SHAPE = "l-swing";

function normalizeOrderTagKey(raw) {
  const fn = game?.OrderTags?.normalize;
  if (typeof fn === "function") return fn(raw);

  return String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

function weaponHasTag(weapon, tagKey) {
  const tags = Array.isArray(weapon?.system?.tags) ? weapon.system.tags : [];
  const wanted = normalizeOrderTagKey(tagKey);
  if (!wanted) return false;
  return tags.some((tag) => normalizeOrderTagKey(tag) === wanted);
}

function weaponCanUseMassAttack(weapon) {
  if (!weaponHasTag(weapon, MASS_ATTACK_TAG_KEY)) return false;

  const shape = String(weapon?.system?.AoEShape || "").trim().toLowerCase();
  if (shape === L_SWING_AOE_SHAPE && weaponHasTag(weapon, L_SWING_TAG_KEY)) return true;

  return Number(weapon?.system?.AoESize ?? 0) > 0;
}

function applyOrderInlineBold(text) {
  if (text == null) return "";
  // Custom markup: ||text|| -> <strong>text</strong>
  // We intentionally override Foundry's potential inline-secret syntax inside system-generated chat cards.
  return String(text).replace(/\|\|([\s\S]+?)\|\|/g, "<strong>$1</strong>");
}

function _osItemRequiresAreaPlacement(item) {
  if (!item) return false;
  const sys = item?.system ?? item?.data?.system ?? {};

  let pipeline = [];
  if (item.type === "Spell") pipeline = buildSpellDeliveryPipeline(sys);
  else if (item.type === "Skill") pipeline = buildSkillDeliveryPipeline(sys);
  else return false;

  return pipeline.some((s) => s === "aoe-template" || s === "mass-save-check");
}

export default class OrderPlayerSheet extends ActorSheet {

  constructor(...args) {
    super(...args);
    /** @private */
    this._osEditMode = false;          // default: locked (read-only)
    /** @private */
    this._osEditWarnTs = 0;            // debounce warnings
    /** @private */
    this._guideApp = null;             // player sheet guide window
    /** @private */
    this._abilitySearch = "";
    /** @private */
    this._abilityTagFilters = new Set();
    /** @private */
    this._abilityFiltersOpen = false;
  }

  /** @private */
  _osCanEditActor() {
    return !!(this.actor?.isOwner && this._osEditMode);
  }

  /** @private */
  _osIsRestrictedField(name) {
    if (!name) return false;

    // Actor name (sheet header)
    if (name === "name") return true;

    // Rank
    if (name === "data.Rank") return true;

    // Biography fields
    if (name === "system.biography" || name.startsWith("system.bio.")) return true;

    // Drone-specific editable resource and inventory fields should also obey Edit mode.
    if (this.actor?.type === "Drone") {
      const droneFields = new Set([
        "data.Health.value",
        "data.Health.max",
        "data.DurabilityThreshold.value",
        "data.DurabilityThreshold.max",
        "data.DurabilityReserve.value",
        "data.DurabilityReserve.max",
        "data.OptionalModules.value",
        "data.OptionalModules.max",
        "data.Movement.value",
        "data.gacs",
        "data.carryingCapacity",
        "data.inventorySlots",
        "data.quickAccessSlots"
      ]);
      if (droneFields.has(String(name))) return true;
    }

    // Characteristic values: data.<Characteristic>.value
    const m = /^data\.([A-Za-z]+)\.value$/.exec(String(name));
    if (m) {
      const key = m[1];
      const chars = CONFIG?.Order?.Caracteristics ? Object.keys(CONFIG.Order.Caracteristics) : [];
      return chars.includes(key);
    }

    return false;
  }

  /** @private */
  _osWarnEditLocked() {
    const now = Date.now();
    if (now - (this._osEditWarnTs || 0) < 1500) return;
    this._osEditWarnTs = now;
    ui?.notifications?.warn?.("Нажмите Edit (карандаш) вверху листа, чтобы включить редактирование.");
  }

  static get defaultOptions() {
    return foundry.utils.mergeObject(super.defaultOptions, {
      classes: ["Order", "sheet", "Player"],
      template: "systems/Order/templates/sheets/Player-sheet.hbs",
      width: 1256,
      height: 715,
      resizable: true,
      // Keep scroll handling predictable in the new layout
      scrollY: [".os-left-content", ".os-meta-scroll", ".os-effects-list"]
    });
  }


  /**
   * Foundry v11 uses _getHeaderButtons (not getHeaderButtons).
   * We add an Edit toggle (pencil) right before the standard "Sheet" button.
   */
  _getHeaderButtons() {
    const buttons = super._getHeaderButtons ? super._getHeaderButtons() : super.getHeaderButtons();

    try {
      if (["Player", "NPC", "Drone"].includes(this.actor?.type) && this.actor.isOwner) {
        const editButton = {
          label: "Edit",
          // NOTE: Foundry expects a SINGLE class token here. Extra classes (like "active") can break header button lookup.
          class: "os-edit-toggle",
          // Provide both FA6 and legacy FA5 classes for maximum compatibility.
          icon: this._osEditMode
            ? "fa-solid fa-pen-to-square fas fa-pen-to-square"
            : "fa-solid fa-pen fas fa-pen",
          onclick: (ev) => {
            ev?.preventDefault?.();
            this._osEditMode = !this._osEditMode;
            this.render(false);
          }
        };

        const guideButton = {
          label: "Guide",
          class: "os-guide-toggle",
          icon: "fa-solid fa-book-open fas fa-book-open",
          onclick: (ev) => {
            ev?.preventDefault?.();
            this._openGuide();
          }
        };

        const cfgIndex = buttons.findIndex((b) => String(b.class || "").includes("configure-sheet"));
        if (cfgIndex >= 0) buttons.splice(cfgIndex, 0, editButton, guideButton);
        else buttons.unshift(guideButton, editButton);
      }
    } catch (err) {
      console.error("[Order] Could not add Edit header button", err);
    }

    return buttons;
  }


  /**
   * Restore last used sheet size (client-side) while keeping the requested default.
   */
  render(force, options = {}) {
    try {
      const saved = game.user?.getFlag("Order", "playerSheetSize");
      if (saved && Number(saved.width) > 200 && Number(saved.height) > 200) {
        options = foundry.utils.mergeObject(options, {
          width: Number(saved.width),
          height: Number(saved.height)
        }, { inplace: false });
      }
    } catch (e) {
      // ignore
    }
    return super.render(force, options);
  }

  /**
   * Persist size when user resizes the sheet.
   */
  setPosition(position = {}) {
    const pos = super.setPosition(position);
    if (position.width || position.height) {
      this._debouncedSaveSheetSize();
    }
    try {
      if (this._guideApp?.rendered) this._guideApp.applyCurrentStepHighlight?.();
    } catch (e) {
      // ignore
    }
    return pos;
  }

  _debouncedSaveSheetSize() {
    clearTimeout(this._saveSheetSizeTimeout);
    this._saveSheetSizeTimeout = setTimeout(() => {
      this._saveSheetSize();
    }, 250);
  }

  _openGuide() {
    try {
      if (this._guideApp?.rendered) {
        this._guideApp.bringToTop();
        this._guideApp.applyCurrentStepHighlight?.();
        return this._guideApp;
      }

      this._guideApp = new OrderPlayerSheetGuideApp(this);
      this._guideApp.render(true);
      return this._guideApp;
    } catch (err) {
      console.error("[Order] Failed to open player sheet guide", err);
      ui?.notifications?.error?.("Не удалось открыть Guide.");
      return null;
    }
  }

  async _saveSheetSize() {
    try {
      if (!game.user) return;
      const width = Math.round(Number(this.position?.width) || 0);
      const height = Math.round(Number(this.position?.height) || 0);
      if (width < 200 || height < 200) return;
      await game.user.setFlag("Order", "playerSheetSize", { width, height });
    } catch (e) {
      // ignore
    }
  }

  async close(options = {}) {
    try {
      if (this._guideApp?.rendered) await this._guideApp.close();
    } catch (e) {
      console.warn("[Order] Failed to close player guide", e);
    }
    this._guideApp = null;
    await this._saveSheetSize();
    return super.close(options);
  }

  getData() {
    const baseData = super.getData();
    const actorData = baseData.actor || {};
    const systemData = actorData.system || {};
    const items = this.actor.items ? Array.from(this.actor.items) : [];
    const playerColor = String(game.user.color || "#ffffff");
    // Получаем эффекты актора (v13+: описание живёт в поле description;
    // для старых эффектов, созданных до миграции, читаем legacy flags.description)
    const activeEffects = (baseData.effects || []).map((e) => {
      const legacyDesc = e?.flags?.description;
      const description = (typeof e?.description === "string" && e.description)
        ? e.description
        : (typeof legacyDesc === "string" ? legacyDesc : "");

      // Одноступенчатые дебаффы (например, "Мокрый") не имеют уровней.
      // Для legacy-эффектов без maxState сохраняем прежнее поведение и показываем controls.
      const orderFlags = e?.flags?.Order;
      const rawMaxState = Number(orderFlags?.maxState);
      const showLevelControls = !!orderFlags && (!Number.isFinite(rawMaxState) || rawMaxState > 1);

      return { ...e, description, showLevelControls };
    });

    // Добавляем эффекты в данные для шаблона
    const allSkillItems = items.filter(item => item.type === "Skill");
    const perkItems = allSkillItems.filter(it => !!it.system?.isPerk);
    const skillItems = allSkillItems.filter(it => !it.system?.isPerk);

    let sheetData = {
      owner: this.actor.isOwner,
      editable: this.isEditable,
      actor: actorData,
      osEditMode: !!this._osEditMode,
      osCanEdit: this._osCanEditActor(),
      osCharacterCreationWizardUsed: !!this.actor?.getFlag("Order", "characterCreationWizardUsed"),
      data: systemData,
      config: CONFIG.Order,
      weapons: items.filter(item => item.type === "weapon" || item.type === "meleeweapon" || item.type === "rangeweapon"),
      Skills: skillItems,
      Perks: perkItems,
      armors: items.filter(item => item.type === "Armor"),
      Spells: items.filter(item => item.type === "Spell"),
      Classes: items.filter(item => item.type === "Class"),
      Races: items.filter(item => item.type === "Race"),
      Consumables: items.filter(item => item.type === "Consumables"),
      RegularItems: items.filter(item => item.type === "RegularItem"),
      effects: activeEffects // Включаем эффекты в данные
    };

    // Снаряжение показывает только предметы, которые физически находятся при персонаже.
    // Предметы из вкладки «Хранилище» остаются в инвентаре, но не дублируются здесь.
    const isStoredEquipmentItem = (item) => item?.getFlag?.("Order", "slotType") === "storage";
    sheetData.equipmentWeapons = sheetData.weapons.filter((item) => !isStoredEquipmentItem(item));
    sheetData.equipmentArmors = sheetData.armors.filter((item) => !isStoredEquipmentItem(item));

    const npcCharacteristicKeys = [
      "Strength", "Dexterity", "Stamina", "Accuracy", "Will", "Knowledge", "Charisma",
      "Seduction", "Leadership", "Faith", "Medicine", "Magic", "Stealth"
    ];
    const hideNpcCharacteristics = ["NPC", "Drone"].includes(this.actor?.type) && !sheetData.osCanEdit;
    sheetData.hiddenNpcCharacteristics = Object.fromEntries(
      npcCharacteristicKeys.map((key) => [key, hideNpcCharacteristics && isActorCharacteristicHidden(this.actor, key)])
    );

    // Sort Skills/Spells/Perks by Circle (ascending) for UI display
    const __osCircleValue = (it) => {
      const raw = it?.system?.Circle ?? it?.system?.circle ?? it?.system?.stats?.Circle ?? it?.system?.stats?.circle;
      const n = Number(raw);
      return Number.isFinite(n) ? n : 9999;
    };

    const __osByCircleThenName = (a, b) => {
      const ca = __osCircleValue(a);
      const cb = __osCircleValue(b);
      if (ca !== cb) return ca - cb;
      const an = String(a?.name ?? "");
      const bn = String(b?.name ?? "");
      return an.localeCompare(bn, "ru", { sensitivity: "base" });
    };

    sheetData.Skills = Array.from(sheetData.Skills || []).sort(__osByCircleThenName);
    sheetData.Spells = Array.from(sheetData.Spells || []).sort(__osByCircleThenName);
    sheetData.Perks = Array.from(sheetData.Perks || []).sort(__osByCircleThenName);

    sheetData.Skills = sheetData.Skills.map(sk => {
      sk._cooldownView = getSkillCooldownView({ actor: this.actor, skillItem: sk });
      return sk;
    });

    sheetData.Perks = sheetData.Perks.map(pk => {
      pk._cooldownView = getSkillCooldownView({ actor: this.actor, skillItem: pk });
      return pk;
    });

    // Ability browser metadata: tag filters, search terms and compact training progress.
    const abilityTagDefs = game?.OrderTags?.getAll?.() ?? {};
    const usedAbilityTags = new Map();
    const decorateAbilityItem = (item) => {
      const tags = Array.from(new Set(
        (Array.isArray(item?.system?.tags) ? item.system.tags : [])
          .map(normalizeOrderTagKey)
          .filter(Boolean)
      ));

      const tagLabels = [];
      for (const key of tags) {
        const def = abilityTagDefs?.[key] ?? {};
        const entry = {
          key,
          label: String(def?.label ?? key),
          color: String(def?.color ?? "#38b9e9"),
          icon: String(def?.icon ?? "fas fa-tag")
        };
        usedAbilityTags.set(key, entry);
        tagLabels.push(entry.label);
      }

      const circle = Number(item?.system?.Circle ?? item?.system?.circle ?? 0) || 0;
      const level = Number(item?.system?.Level ?? 0) || 0;
      const filled = Math.max(0, Number(item?.system?.filledSegments ?? 0) || 0);
      const maxLevel = this._getItemMaxLevelForCircle(circle);
      const noTraining = !!item?.system?.noTraining;
      const atMax = !noTraining && maxLevel > 0 && level >= maxLevel;
      const total = (atMax || noTraining) ? 0 : Math.max(0, this._calculateItemSegments(level, circle, item));
      const percent = atMax ? 100 : (total > 0 ? Math.max(0, Math.min(100, Math.round((filled / total) * 100))) : 0);

      item._abilityFilterTags = tags.join("|~|");
      item._abilityFilterSearch = `${String(item?.name ?? "")} ${tags.join(" ")} ${tagLabels.join(" ")}`.trim().toLowerCase();
      item._trainingFilled = filled;
      item._trainingTotal = total;
      item._trainingPercent = percent;
      item._trainingAtMax = atMax;
      item._trainingTitle = atMax ? "Максимальный уровень" : `${filled} / ${total}`;
      return item;
    };

    sheetData.Skills = sheetData.Skills.map(decorateAbilityItem);
    sheetData.Spells = sheetData.Spells.map(decorateAbilityItem);
    sheetData.Perks = sheetData.Perks.map(decorateAbilityItem);

    const availableKeys = new Set(usedAbilityTags.keys());
    this._abilityTagFilters = new Set(
      Array.from(this._abilityTagFilters || []).filter((key) => availableKeys.has(key))
    );

    sheetData.AbilityTagFilters = Array.from(usedAbilityTags.values())
      .sort((a, b) => a.label.localeCompare(b.label, "ru", { sensitivity: "base" }))
      .map((entry) => ({ ...entry, active: this._abilityTagFilters.has(entry.key) }));
    sheetData.AbilityActiveFilters = sheetData.AbilityTagFilters.filter((entry) => entry.active);
    sheetData.abilityFilterCount = sheetData.AbilityActiveFilters.length;
    sheetData.abilityFiltersOpen = !!this._abilityFiltersOpen;
    // Кнопка «Прокачка» рядом с «Фильтры»: окно тренировок и улучшений (только у бойцов)
    sheetData.osLevelingEnabled = this.actor?.type === "Player";
    sheetData.osLevelingPending = sheetData.osLevelingEnabled
      ? (this.actor.items?.contents ?? []).filter((i) => isLevelable(i)).reduce((s, i) => s + lvFlags(i).pending.length, 0)
      : 0;
    sheetData.abilitySearch = String(this._abilitySearch ?? "");
    sheetData.abilityShowResultCount = !!sheetData.abilityFilterCount || !!sheetData.abilitySearch.trim();
    sheetData.abilityTotalCount = sheetData.Skills.length + sheetData.Spells.length + sheetData.Perks.length;

    // Group Skills/Spells/Perks by Circle for UI rendering.
    // This enables layouts where each circle starts on a new row (separate grid per circle).
    const __osGroupByCircle = (arr) => {
      const out = [];
      let current = null;
      for (const it of Array.from(arr || [])) {
        const c = __osCircleValue(it);
        if (!current || current.circle !== c) {
          current = { circle: c, items: [] };
          out.push(current);
        }
        current.items.push(it);
      }
      return out;
    };

    sheetData.SkillCircleGroups = __osGroupByCircle(sheetData.Skills);
    sheetData.SpellCircleGroups = __osGroupByCircle(sheetData.Spells);
    sheetData.PerkCircleGroups = __osGroupByCircle(sheetData.Perks);

    const inventoryItems = [
      ...sheetData.weapons,
      ...sheetData.armors,
      ...sheetData.Consumables,
      ...sheetData.RegularItems
    ];

    const isItemUsed = (it) => {
      const equipped = it.system?.isEquiped || it.system?.isUsed;
      const weaponUsed = ["weapon", "meleeweapon", "rangeweapon"].includes(it.type) && it.system?.inHand;
      return equipped || weaponUsed;
    };

    const carryItems = inventoryItems.filter(i => (i.getFlag("Order", "slotType") || "carry") === "carry" && !isItemUsed(i));
    const quickItems = inventoryItems.filter(i => i.getFlag("Order", "slotType") === "quick" && !isItemUsed(i));
    const flaggedOverItems = inventoryItems.filter(i => i.getFlag("Order", "slotType") === "over" && !isItemUsed(i)); const storageItems = inventoryItems.filter(i => i.getFlag("Order", "slotType") === "storage" && !isItemUsed(i));
    const usedItems = inventoryItems.filter(isItemUsed);
    const slots = [];
    const carrySlots = systemData.inventorySlots || 0;
    const quickSlots = systemData.quickAccessSlots || 0;

    const carryInSlots = carryItems.slice(0, carrySlots);
    const overflowCarryItems = carryItems.slice(carrySlots);
    const quickInSlots = quickItems.slice(0, quickSlots);
    const overflowQuickItems = quickItems.slice(quickSlots);
    const overItems = [...flaggedOverItems, ...overflowCarryItems, ...overflowQuickItems];

    const carryGrid = [];
    const quickAccessGrid = [];
    const overflowGrid = [];

    carryInSlots.forEach(it => {
      const slotData = { item: it, slotType: "carry", empty: false };
      slots.push(slotData);
      carryGrid.push(slotData);
    });
    for (let i = carryInSlots.length; i < carrySlots; i++) {
      const slotData = { item: null, slotType: "carry", empty: true };
      slots.push(slotData);
      carryGrid.push(slotData);
    }

    quickInSlots.forEach(it => {
      const slotData = { item: it, slotType: "quick", empty: false };
      slots.push(slotData);
      quickAccessGrid.push(slotData);
    });
    for (let i = quickInSlots.length; i < quickSlots; i++) {
      const slotData = { item: null, slotType: "quick", empty: true };
      slots.push(slotData);
      quickAccessGrid.push(slotData);
    }

    overItems.forEach(it => {
      const slotData = { item: it, slotType: "over", empty: false };
      slots.push(slotData);
      overflowGrid.push(slotData);
    });

    if (!slots.some(s => s.empty)) {
      slots.push({ item: null, slotType: "over", empty: true });
    }

    if (!overflowGrid.some(s => s.empty)) {
      overflowGrid.push({ item: null, slotType: "over", empty: true });
    }

    const storageSlots = storageItems.map(it => ({ item: it, slotType: "storage", empty: false }));
    storageSlots.push({ item: null, slotType: "storage", empty: true });

    const usedSlots = usedItems.map(it => ({
      item: it,
      slotType: it.getFlag("Order", "slotType") || "carry",
      empty: false,
      used: true
    }));

    if (!usedSlots.some(slot => slot.empty)) {
      usedSlots.push({ item: null, slotType: "used", empty: true, used: true });
    }

    sheetData.inventoryGrid = slots;
    sheetData.carryGrid = carryGrid;
    sheetData.quickAccessGrid = quickAccessGrid;
    sheetData.overflowGrid = overflowGrid;
    sheetData.carrySlotsUsed = carryItems.length;
    sheetData.quickAccessSlotsUsed = quickItems.length;
    sheetData.totalSlotCapacity = carrySlots + quickSlots;
    sheetData.storageGrid = storageSlots;
    sheetData.usedGrid = usedSlots;


    console.log("Data in getData():", baseData);
    console.log("Data after adding config:", sheetData);
    return sheetData;
  }

  async _promoteOverItemsToSlots(armorItem) {
    const inventorySlots = Number(armorItem?.system?.inventorySlots || 0);
    const quickSlots = Number(armorItem?.system?.quickAccessSlots || 0);
    if (!inventorySlots && !quickSlots) return;

    const inventoryItems = this.actor.items.filter((item) =>
      ["weapon", "meleeweapon", "rangeweapon", "Armor", "Consumables", "RegularItem"].includes(item.type)
    );

    const isItemUsed = (it) => {
      const equipped = it.system?.isEquiped || it.system?.isUsed;
      const weaponUsed = ["weapon", "meleeweapon", "rangeweapon"].includes(it.type) && it.system?.inHand;
      return equipped || weaponUsed;
    };

    const carryItems = inventoryItems.filter(
      (i) => (i.getFlag("Order", "slotType") || "carry") === "carry" && !isItemUsed(i)
    );
    const quickItems = inventoryItems.filter(
      (i) => i.getFlag("Order", "slotType") === "quick" && !isItemUsed(i)
    );
    const overItems = inventoryItems.filter(
      (i) => i.getFlag("Order", "slotType") === "over" && !isItemUsed(i)
    );

    const updates = [];
    const availableCarry = Math.max(0, inventorySlots - carryItems.length);
    overItems.splice(0, availableCarry).forEach((item) => {
      updates.push(item.setFlag("Order", "slotType", "carry"));
    });

    const availableQuick = Math.max(0, quickSlots - quickItems.length);
    overItems.splice(0, availableQuick).forEach((item) => {
      updates.push(item.setFlag("Order", "slotType", "quick"));
    });

    if (updates.length) await Promise.all(updates);
  }

  activateListeners(html) {
    super.activateListeners(html);

    // Здоровье: клик по названию — обычное ⇄ астральное (классический лист и лист NPC)
    html.find(".os-astral-toggle").on("click keydown", (ev) => {
      if (ev.type === "keydown" && ev.key !== "Enter" && ev.key !== " ") return;
      ev.preventDefault();
      if (!this.actor?.isOwner) return;
      this.actor.osToggleAstralHealth?.();
    });

    // Keep the header Edit button visually in sync with the current edit state.
    // (Do NOT add extra classes via header button config; Foundry uses the config class as a lookup key.)
    try {
      const headerBtn = this.element?.find?.('.window-header a.os-edit-toggle');
      if (headerBtn?.length) headerBtn.toggleClass('active', !!this._osEditMode);
    } catch (e) { /* ignore */ }


    let activeTooltip = null;
    let draggingInventory = false;
    let suppressInventoryTooltip = false;

    $(".active-tooltip").remove();
    $(".inventory-tooltip").hide();

    this._activateAbilityBrowser(html);

    // Rank-up wizard (arrow button next to Rank)
    html.find('[data-action="rank-up"]').on("click", (event) => {
      event.preventDefault();
      try {
        new OrderRankUpWizard(this.actor).render(true);
      } catch (e) {
        console.error("[Order] Failed to open RankUp wizard", e);
      }
    });

    html.find('[data-action="open-character-creation-wizard"]').on("click", (event) => {
      event.preventDefault();

      if (this.actor?.getFlag("Order", "characterCreationWizardUsed")) {
        ui?.notifications?.info?.("Мастер создания персонажа уже был использован для этого персонажа.");
        return;
      }

      try {
        new OrderCharacterCreationWizard(this.actor).render(true);
      } catch (e) {
        console.error("[Order] Failed to open Character Creation wizard", e);
      }
    });

    // При наведении на ".modifiers-wrapper"
    const bindTooltip = (wrapperSelector, tooltipSelector) => {
      html.find(wrapperSelector).on("mouseenter", (event) => {
        const target = $(event.currentTarget);
        const tooltip = target.find(tooltipSelector);

        if (activeTooltip) {
          activeTooltip.remove();
          activeTooltip = null;
        }

        // Скрываем оригинальный блок, чтобы не ломался верстка
        tooltip.hide();

        const offset = target.offset();
        activeTooltip = tooltip.clone()
          .appendTo("body")
          .addClass("active-tooltip")
          .css({
            top: offset.top + "px",
            left: offset.left + target.outerWidth() + 5 + "px",
            position: "absolute",
            display: "block",
            zIndex: 9999,
          });
      });

      // Когда уходим мышкой
      html.find(wrapperSelector).on("mouseleave", () => {
        if (activeTooltip) {
          activeTooltip.remove();
          activeTooltip = null;
        }
      });
      // Если хотим, чтобы подсказка следовала за мышкой
      html.find(wrapperSelector).on("mousemove", (event) => {
        if (activeTooltip) {
          const mouseX = event.pageX;
          const mouseY = event.pageY;
          activeTooltip.css({
            top: mouseY + "px",
            left: (mouseX + 10) + "px"
          });
        }
      });
    };

    bindTooltip(".modifiers-wrapper", ".modifiers-tooltip");
    bindTooltip(".weapon-penalty-wrapper", ".weapon-penalty-tooltip");

    html.find(".roll-dice").on("click", async (event) => {
      event.preventDefault();
      const itemId = event.currentTarget.closest(".item").dataset.itemId;
      const item = this.actor.items.get(itemId);

      if (!item) {
        ui.notifications.warn("Элемент не найден.");
        return;
      }

      // If the workflow will require placing an AoE template ("Область" / "Массовая проверка"),
      // minimize the character sheet so the user can comfortably place it on the scene.
      if (_osItemRequiresAreaPlacement(item)) {
        try {
          await this.minimize();
        } catch (e) {
          console.warn("Order | Failed to minimize actor sheet for AoE placement", e);
        }
      }

      // Skills use the old quick-roll flow.
      if (item.type === "Skill") {
        await startSkillUse({
          actor: this.actor,
          skillItem: item
        });
        return;
      }

      // Spells switch to a proper "cast" flow (dialog + costs).
      if (item.type === "Spell") {
        await startSpellCast({
          actor: this.actor,
          spellItem: item
        });

        return;
      }

    });



    // ПКМ по способности/заклинанию/перку: постим в чат карточку.
    // Требование: всегда показываем название, картинку и ОПИСАНИЕ.
    // Остальные поля должны дублировать те, что выбраны пользователем для tooltip (hover).
    html.find(".skill-card, .spell-card").on("contextmenu", async (event) => {
      event.preventDefault();

      const el = event.currentTarget;
      const itemId = el?.dataset?.itemId;
      const item = this.actor.items.get(itemId);

      if (!item) {
        ui.notifications?.warn?.("Элемент не найден.");
        return;
      }

      const data = item.system || item.data?.system || {};
      const description = applyOrderInlineBold(data.Description ?? data.description ?? "Нет описания");

      // Берём HTML tooltip прямо из карточки, чтобы гарантированно совпадало с hover-инфой.
      const $card = $(el);
      const tooltipSelector = item.type === "Spell" ? ".spell-tooltip" : ".skill-tooltip";
      let extraHtml = "";

      const $tooltip = $card.find(tooltipSelector).first().clone();
      if ($tooltip?.length) {
        // Убираем первую строку (там имя, а мы уже выводим его в заголовке сообщения).
        $tooltip.find("p").first().remove();

        // Убираем описание из tooltip, чтобы не дублировать (описание выводим всегда отдельно).
        $tooltip.find("p").filter((i, p) => {
          const strong = $(p).find("strong").first();
          const label = (strong.text() || "").trim();
          return label.startsWith("Описание");
        }).remove();

        extraHtml = applyOrderInlineBold($tooltip.html() || "");
      }

      const messageContent = `
        <div class="chat-item-message">
          <div class="item-header">
            <img src="${item.img}" alt="${item.name}" width="50" height="50">
            <h3>${item.name}</h3>
          </div>
          <div class="item-details">
            <p><strong>Описание:</strong> ${description}</p>
            ${extraHtml}
          </div>
        </div>
      `;

      await ChatMessage.create({
        speaker: ChatMessage.getSpeaker({ actor: this.actor }),
        content: messageContent,
        style: CONST.CHAT_MESSAGE_STYLES.OTHER,
      });
    });


    // NOTE: Melee damage is no longer applied by an "apply-damage" button.
    // The system now uses a full flow: attack -> defender chooses defense -> resolve -> apply damage.
    // Global handler is registered once in module/combat/OrderMelee.js.


    // Клик по названию характеристики -> тренировка. У бойца — то же окно «Прокачка»,
    // что у навыков и заклинаний (вкладка «Характеристики»); у NPC и дронов — прежний диалог.
    html.find(".train-characteristic").on("click", (ev) => {
      ev.preventDefault();
      const attribute = ev.currentTarget?.dataset?.attribute;
      if (!attribute) return;
      if (this.actor?.type === "Player" && game.OrderLeveling?.open) {
        game.OrderLeveling.open(this.actor, { charKey: attribute });
        return;
      }
      this._openTrainingDialog(attribute);
    });

    // Тренировка навыков/заклинаний (социалка): отдельная иконка "книжка" на карточке.
    html.find(".train-item").on("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const itemId = ev.currentTarget.closest(".item")?.dataset?.itemId;
      if (!itemId) return;
      const item = this.actor.items.get(itemId);
      if (!item) {
        ui.notifications?.warn?.("Элемент не найден.");
        return;
      }
      if (!["Skill", "Spell"].includes(item.type)) return;
      // Перки сюда не пускаем — у них отдельная логика прокачки.
      if (item.type === "Skill" && item.system?.isPerk) return;
      this._openItemTrainingDialog(item);
    });

    // Добавляем обработчик клика для кнопок характеристик
    html.find(".roll-characteristic").click(ev => {
      const attribute = ev.currentTarget.dataset.attribute;
      this._openRollDialog(attribute);
    });

    // Обработчик для открытия окна редактирования скилла при двойном клике
    html.find(".skill-card.item").on("dblclick", (event) => {
      const itemId = event.currentTarget.dataset.itemId;
      const item = this.actor.items.get(itemId);
      if (item) {
        item.sheet.render(true); // Открываем окно редактирования скилла
      }
    });
    // Открытие окна редактирования заклинания при двойном клике
    html.find(".spell-card.item").on("dblclick", (event) => {
      const itemId = event.currentTarget.dataset.itemId;
      const item = this.actor.items.get(itemId);
      if (item) {
        item.sheet.render(true); // Открываем окно редактирования заклинания
      }
    });

    // Обработчик для отображения подсказки
    html.find(".skill-card").on("mouseenter", (event) => {
      const target = $(event.currentTarget);
      const tooltip = target.find(".skill-tooltip");

      // Убираем активную подсказку, если она существует
      if (activeTooltip) {
        activeTooltip.remove();
        activeTooltip = null;
      }

      // Скрываем оригинальную подсказку внутри карточки
      tooltip.hide();

      // Создаем новую подсказку
      const offset = target.offset();
      const tooltipClone = tooltip.clone();
      tooltipClone.html(applyOrderInlineBold(tooltipClone.html() || ""));
      activeTooltip = tooltipClone
        .appendTo("body")
        .addClass("active-tooltip")
        .css({
          top: offset.top + "px", // Позиция сверху
          left: offset.left - tooltip.outerWidth() - 10 + "px", // Слева от карточки
          position: "absolute",
          display: "block",
          zIndex: 9999,
        });
    });

    // Обработчик для отображения подсказки для заклинаний
    html.find(".spell-card").on("mouseenter", (event) => {
      const target = $(event.currentTarget);
      const tooltip = target.find(".spell-tooltip");

      // Убираем активную подсказку, если она существует
      if (activeTooltip) {
        activeTooltip.remove();
        activeTooltip = null;
      }

      // Скрываем оригинальную подсказку внутри карточки
      tooltip.hide();

      // Создаем новую подсказку
      const offset = target.offset();
      const tooltipClone = tooltip.clone();
      tooltipClone.html(applyOrderInlineBold(tooltipClone.html() || ""));
      activeTooltip = tooltipClone
        .appendTo("body")
        .addClass("active-tooltip")
        .css({
          top: offset.top + "px", // Позиция сверху
          left: offset.left - tooltip.outerWidth() - 10 + "px", // Слева от карточки
          position: "absolute",
          display: "block",
          zIndex: 9999,
        });
    });

    // Обработчик для скрытия подсказки
    html.find(".skill-card").on("mouseleave", (event) => {
      if (activeTooltip) {
        activeTooltip.remove(); // Удаляем подсказку
        activeTooltip = null; // Сбрасываем активную подсказку
      }
    });

    // Дополнительный обработчик, чтобы скрывать подсказку при движении на другой элемент
    html.find(".skill-card").on("mousemove", (event) => {
      if (activeTooltip) {
        const offset = $(event.currentTarget).offset();
        activeTooltip.css({
          top: offset.top + "px", // Позиция сверху
          left: offset.left - activeTooltip.outerWidth() - 10 + "px", // Слева от карточки
        });
      }
    });

    // Обработчик для скрытия подсказки для заклинаний
    html.find(".spell-card").on("mouseleave", (event) => {
      if (activeTooltip) {
        activeTooltip.remove(); // Удаляем подсказку
        activeTooltip = null; // Сбрасываем активную подсказку
      }
    });

    // Дополнительный обработчик, чтобы подсказка следовала за мышкой
    html.find(".spell-card").on("mousemove", (event) => {
      if (activeTooltip) {
        const offset = $(event.currentTarget).offset();
        activeTooltip.css({
          top: offset.top + "px", // Позиция сверху
          left: offset.left - activeTooltip.outerWidth() - 10 + "px", // Слева от карточки
        });
      }
    });

    // Инвентарь: открытие предмета по двойному клику
    html.find(".inventory-slot[data-item-id]").on("dblclick", (event) => {
      const itemId = event.currentTarget.dataset.itemId;
      const item = this.actor.items.get(itemId);
      if (item) item.sheet.render(true);
    });

    // Подсказка для предметов инвентаря
    html.find(".inventory-slot[data-item-id]").on("mouseenter", (event) => {
      if (draggingInventory) return;
      const target = $(event.currentTarget);
      const tooltip = target.find(".inventory-tooltip");

      if (activeTooltip) {
        activeTooltip.remove();
        activeTooltip = null;
      }

      tooltip.hide();
      const offset = target.offset();
      activeTooltip = tooltip.clone()
        .appendTo("body")
        .addClass("active-tooltip")
        .css({
          top: offset.top + "px",
          left: offset.left - tooltip.outerWidth() - 10 + "px",
          position: "absolute",
          display: "block",
          zIndex: 9999,
        });
    });

    html.find(".inventory-slot[data-item-id]").on("mouseleave", () => {
      if (activeTooltip) {
        activeTooltip.remove();
        activeTooltip = null;
      }
    });

    html.find(".inventory-slot[data-item-id]").on("mousemove", (event) => {
      if (activeTooltip) {
        const offset = $(event.currentTarget).offset();
        activeTooltip.css({
          top: offset.top + "px",
          left: offset.left - activeTooltip.outerWidth() - 10 + "px",
        });
      }
    });

    // Drag-and-drop relocation of inventory items
    const closeTooltip = () => {
      if (activeTooltip) {
        activeTooltip.remove();
        activeTooltip = null;
      }
      $(".active-tooltip").remove();
      $(".inventory-tooltip").hide();
    };

    html.find(".inventory-icon[item-draggable]").on("dragstart", ev => {
      const slot = ev.currentTarget.closest(".inventory-slot");
      const id = slot.dataset.itemId;
      const fromType = slot.dataset.slotType;
      draggingInventory = true;
      const fromUsed = slot.classList.contains("used");
      suppressInventoryTooltip = true;
      closeTooltip();

      const dt = ev.originalEvent.dataTransfer;
      if (!dt) return;

      // 1) Foundry-standard Item drag data (so dropping to hotbar works)
      if (id) {
        const item = this.actor.items.get(id);
        if (item) {
          const dragData = (typeof item.toDragData === "function")
            ? item.toDragData()
            : { type: "Item", uuid: item.uuid };
          dt.setData("text/plain", JSON.stringify(dragData));
        }
      }

      // 2) Local inventory relocation payload (so internal DnD keeps working)
      if (id) {
        dt.setData("text/x-order-inventory", JSON.stringify({ id, fromType, fromUsed }));
      }
    });
    html.find(".inventory-icon[item-draggable]").on("dragend", () => {
      closeTooltip();
      setTimeout(() => {
        draggingInventory = false;
        suppressInventoryTooltip = false;
        closeTooltip();
      }, 200);
    });
    html.find(".inventory-slot").on("dragover", ev => ev.preventDefault());
    html.find(".inventory-slot").on("drop", async ev => {
      ev.preventDefault();
      ev.stopPropagation();
      closeTooltip();
      suppressInventoryTooltip = true;
      let data;
      try {
        const dt = ev.originalEvent.dataTransfer;
        const localRaw = dt?.getData("text/x-order-inventory");
        data = localRaw
          ? JSON.parse(localRaw)
          : JSON.parse(dt?.getData("text/plain") || "{}");
      } catch (e) {
        return;
      }
      const { id, fromType, fromUsed } = data || {};
      const targetSlot = ev.currentTarget;
      const targetType = targetSlot.dataset.slotType;
      const targetId = targetSlot.dataset.itemId;
      const targetUsed = targetSlot.classList.contains("used");
      if (!targetType) return;

      if (!id && data?.type === "Item" && data.uuid) {
        const droppedItem = await Item.fromDropData(data);
        if (!droppedItem) return;
        if (["Class", "Race"].includes(droppedItem.type)) {
          return;
        }
        const slotTypeForNew = targetUsed && targetType === "used"
          ? (droppedItem.getFlag("Order", "slotType") || "carry")
          : targetType;
        const itemData = droppedItem.toObject();
        delete itemData._id;
        itemData.flags = foundry.utils.mergeObject(itemData.flags ?? {}, {
          Order: {
            slotType: slotTypeForNew,
          },
        });
        if (targetUsed) {
          itemData.system = {
            ...(itemData.system ?? {}),
            isUsed: true,
          };
        }
        const [createdItem] = await this.actor.createEmbeddedDocuments("Item", [itemData]);
        this.render();
        if (createdItem?.type === "Armor" && targetUsed) {
          await this._promoteOverItemsToSlots(createdItem);
        }
        setTimeout(() => {
          draggingInventory = false;
          suppressInventoryTooltip = false;
          closeTooltip();
        }, 200);
        return;
      }

      if (!id) return;

      const item = this.actor.items.get(id);
      const promises = [];
      if (item) {
        let nextSlotType = targetType;
        if (targetUsed && targetType === "used") {
          nextSlotType = fromType || item.getFlag("Order", "slotType") || "carry";
        }
        promises.push(item.setFlag("Order", "slotType", nextSlotType));
        if (targetUsed) {
          promises.push(item.update({ "system.isUsed": true }));
        } else if (fromUsed) {
          promises.push(item.update({ "system.isUsed": false }));
        }
      }
      if (targetId && targetId !== id) {
        const other = this.actor.items.get(targetId);
        if (other) {
          promises.push(other.setFlag("Order", "slotType", fromType));
          if (fromUsed !== targetUsed) {
            promises.push(other.update({ "system.isUsed": fromUsed }));
          }
        }
      }
      const shouldPromote = item?.type === "Armor" && targetUsed && !fromUsed;
      if (promises.length) await Promise.all(promises);
      this.render();
      if (shouldPromote) {
        await this._promoteOverItemsToSlots(item);
      }
      setTimeout(() => {
        draggingInventory = false;
        suppressInventoryTooltip = false;
        closeTooltip();
      }, 200);
    });

    // Обработчик для удаления скилла через крестик
    html.find(".delete-skill").on("click", (event) => {
      event.preventDefault();
      if (!this._osCanEditActor()) {
        this._osWarnEditLocked();
        return;
      }
      const skillId = event.currentTarget.closest(".skill-card").dataset.itemId;

      new Dialog({
        title: "Удалить скилл",
        content: "<p>Вы уверены, что хотите удалить этот скилл?</p>",
        buttons: {
          yes: {
            icon: '<i class="fas fa-check"></i>',
            label: "Да",
            callback: async () => {
              await this.actor.deleteEmbeddedDocuments("Item", [skillId]);
              ui.notifications.info("Скилл удален.");
            },
          },
          no: {
            icon: '<i class="fas fa-times"></i>',
            label: "Нет",
          },
        },
        default: "no",
      }).render(true);
    });

    html.find(".roll-attack").click(ev => {
      const itemId = $(ev.currentTarget).data("item-id");
      const weapon = this.actor.items.get(itemId);
      if (!weapon) return;

      const characteristics = getWeaponAttackEntries(weapon);
      this._showAttackRollDialog(weapon, characteristics);
    });

    // Удаление заклинания через крестик
    html.find(".delete-spell").on("click", (event) => {
      event.preventDefault();
      if (!this._osCanEditActor()) {
        this._osWarnEditLocked();
        return;
      }
      const spellId = event.currentTarget.closest(".spell-card").dataset.itemId;

      new Dialog({
        title: "Удалить заклинание",
        content: "<p>Вы уверены, что хотите удалить это заклинание?</p>",
        buttons: {
          yes: {
            icon: '<i class="fas fa-check"></i>',
            label: "Да",
            callback: async () => {
              await this.actor.deleteEmbeddedDocuments("Item", [spellId]);
              ui.notifications.info("Заклинание удалено.");
            },
          },
          no: {
            icon: '<i class="fas fa-times"></i>',
            label: "Нет",
          },
        },
        default: "no",
      }).render(true);
    });

    // Подключение обработчиков для других элементов
    html.find(".item-edit").click(this._onItemEdit.bind(this));

    // Textareas (biography + traits etc.)
    html.find('textarea').change(this._onTextAreaChange.bind(this));

    html.find('.item-delete').click(this._onItemDelete.bind(this));
    html.find('input[type="text"]').change(this._onInputChange.bind(this));
    html.find('.weapon-inhand-checkbox').change(this._onWeaponInHandChange.bind(this));
    html.find('.is-equiped-checkbox').change(this._onEquipChange.bind(this));
    html.find('.equipment-state-toggle').click(this._onEquipmentStateToggle.bind(this));
    html.find('.equipment-modifications-open').click(this._onEquipmentModificationsOpen.bind(this));
    html.find('.apply-debuff').click(() => this._openDebuffDialog(this.actor));
    html.find('.remove-effect').click(this._onRemoveEffect.bind(this));
    html.find('.effect-level-increase').click(ev => this._onAdjustEffectLevel(ev, 1));
    html.find('.effect-level-decrease').click(ev => this._onAdjustEffectLevel(ev, -1));

    // Отдельная кнопка и отдельный сценарий для оружия дальнего боя.
    // Логику дальнего боя будем наращивать дальше (см. module/combat/OrderRange.js).
    html.find(".roll-ranged-attack").click(async (ev) => {
      const itemId = $(ev.currentTarget).data("item-id");
      const weapon = this.actor.items.get(itemId);
      if (!weapon) return;

      await startRangedAttack({ attackerActor: this.actor, weapon });
    });
    html.find(".roll-improvised-attack").click(() => this._showImprovisedAttackDialog());

    // --- Drag to hotbar (macros) ---
    // Пользователь тянет ИМЕННО за картинку. Если у <img> стоит draggable=false,
    // то dragstart не срабатывает и хотбар ничего не получает.
    // Поэтому:
    // 1) делаем иконки draggable=true
    // 2) на dragstart руками кладём Foundry-standard dragData Item'а в dataTransfer
    // 3) дополнительно оставляем draggable на .item (на случай если тянут за фон/название)

    const hotbarIconSelector = "img.skill-icon, img.spell-icon, img.os-eq-item-img";
    html.find(hotbarIconSelector)
      .attr("draggable", true)
      .off("dragstart.orderHotbarIcon")
      .on("dragstart.orderHotbarIcon", (ev) => {
        const e = ev?.originalEvent ?? ev;
        const dt = e?.dataTransfer;
        if (!dt) return;

        const itemEl = e?.currentTarget?.closest?.(".item") || ev.currentTarget?.closest?.(".item");
        const itemId = itemEl?.dataset?.itemId;
        if (!itemId) return;

        const item = this.actor.items.get(itemId);
        if (!item) return;

        const dragData = (typeof item.toDragData === "function")
          ? item.toDragData()
          : { type: "Item", uuid: item.uuid };

        dt.setData("text/plain", JSON.stringify(dragData));

        // Чтобы не срабатывал второй dragstart на родительском .item (двойная запись в dataTransfer)
        ev.stopPropagation();
      });

    html.find(".item")
      .not(".inventory-slot")
      .attr("draggable", true)
      .off("dragstart.orderHotbar")
      .on("dragstart.orderHotbar", this._onDragStart.bind(this));

    try { this._initializeTabs(html); } catch (err) { console.error("[Order] tabs init failed", err); }
    try { this._activateCircleListeners(html); } catch (err) { console.error("[Order] circle listeners failed", err); }

    try {
      if (this._guideApp?.rendered) this._guideApp.applyCurrentStepHighlight?.();
    } catch (e) {
      console.warn("[Order] Failed to refresh player guide highlight", e);
    }
  }

  async _onWeaponInHandChange(event) {
    event.preventDefault();

    const checkbox = event.currentTarget;
    const itemElement = checkbox.closest(".item");
    const itemId = itemElement?.dataset.itemId;

    if (!itemId) return;

    const inHand = checkbox.checked;

    // Allow multiple weapons to be marked as in hand.
    await this.actor.updateEmbeddedDocuments("Item", [{ _id: itemId, "system.inHand": inHand }]);
  }

  async _onEquipmentStateToggle(event) {
    event.preventDefault();
    event.stopPropagation();

    const itemElement = event.currentTarget?.closest?.(".item");
    const itemId = itemElement?.dataset?.itemId;
    const item = itemId ? this.actor.items.get(itemId) : null;
    if (!item) return;

    const kind = String(event.currentTarget?.dataset?.equipmentKind || "");
    if (kind === "armor" || item.type === "Armor") {
      const nextEquipped = !Boolean(item.system?.isEquiped);
      await this._setArmorEquipped(item, nextEquipped);
      return;
    }

    if (["weapon", "meleeweapon", "rangeweapon"].includes(item.type)) {
      const nextInHand = !Boolean(item.system?.inHand);
      await item.update({ "system.inHand": nextInHand });
    }
  }

  async _onEquipmentModificationsOpen(event) {
    event.preventDefault();
    event.stopPropagation();

    const itemElement = event.currentTarget?.closest?.(".item");
    const itemId = itemElement?.dataset?.itemId;
    const item = itemId ? this.actor.items.get(itemId) : null;
    if (!item) {
      ui.notifications?.warn?.("Предмет не найден.");
      return;
    }

    try {
      const sheet = item.sheet ?? item.getSheet?.();
      if (!sheet?.render) throw new Error("Item sheet is unavailable");
      sheet.render(true);
    } catch (err) {
      console.error("[Order] Failed to open equipment modifications", err);
      ui.notifications?.error?.("Не удалось открыть модификации предмета.");
    }
  }

  async _onRemoveEffect(event) {
    let element = event.currentTarget;
    let itemId = element.closest(".effect-item").dataset.effectId;
    let effectToDelete = this.actor.effects.get(itemId);

    // Удаляем эффект по его ID
    this.actor.deleteEmbeddedDocuments("ActiveEffect", [itemId])
      .then(() => {
        ui.notifications.info("Эффект удалён.");
      })
      .catch(err => {
        console.error(err);
        ui.notifications.error("Не удалось удалить эффект.");
      });
  }

  async _deleteClasses(classID) {
    const classesarr = this.getData().Classes;
    for (const classItem of classesarr) {
      if (classItem._id != classID) {
        await this._revertItemBonuses(classItem);
        await this.actor.deleteEmbeddedDocuments('Item', [classItem._id]);
      }
    }
  }

  async _rollAttack(weapon, characteristic, applyModifiers = true, customModifier = 0, rollMode = "normal", options = {}) {

    const stealthAttack = !!options.stealthAttack;
    const aoeAttack = weaponCanUseMassAttack(weapon) && !!options.aoeAttack;

    const dice =
      rollMode === "adv" ? "2d20kh1" :
        rollMode === "dis" ? "2d20kl1" :
          "1d20";

    // Attacker token: prefer a controlled token that belongs to this actor.
    const controlled = Array.from(canvas.tokens.controlled || []);
    const attackerToken = controlled.find(t => t.actor?.id === this.actor.id) || controlled[0] || null;
    if (!attackerToken) {
      ui.notifications.warn("Выдели своего токена (controlled), чтобы совершить атаку.");
      return;
    }

    // Targets:
    // - обычная атака: ровно 1 цель (T)
    // - AoE: выбор через шаблон и подтверждение списка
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
      const targets = Array.from(game.user.targets || []);
      if (targets.length !== 1) {
        ui.notifications.warn("Для атаки ближнего боя выбери ровно одну цель (клавиша T).");
        return;
      }
      defenderToken = targets[0];
    }

    const attackSelection = resolveWeaponAttackSelection({
      actor: this.actor,
      weapon,
      selection: characteristic,
      applyModifiers
    });

    const attackEffectMod = applyModifiers ? this._getExternalRollModifier("attack") : 0;
    const requirementMod = applyModifiers ? this._getWeaponRequirementPenalty(weapon, attackSelection.characteristic) : 0;

    const totalMod = attackSelection.characteristicModifier + attackEffectMod + requirementMod + (Number(customModifier) || 0);
    const formula = buildWeaponAttackFormula({
      rollMode,
      baseValue: attackSelection.baseValue,
      totalModifier: totalMod
    });
    const roll = await new Roll(formula).roll();

    if ((foundry.audio?.AudioHelper ?? globalThis.AudioHelper) && CONFIG?.sounds?.dice) {
      (foundry.audio?.AudioHelper ?? globalThis.AudioHelper).play({ src: CONFIG.sounds.dice });
    }

    const weaponDamage = Number(weapon.system?.Damage ?? 0) || 0;

    if (aoeAttack) {
      await createMeleeAoEAttackMessage({
        attackerActor: this.actor,
        attackerToken,
        targetTokens,
        weapon,
        characteristic: attackSelection.selectionLabel || characteristic,
        applyModifiers,
        customModifier,
        attackRoll: roll,
        damage: weaponDamage,
        rollMode,
        stealthAttack
      });
    } else {
      await createMeleeAttackMessage({
        attackerActor: this.actor,
        attackerToken,
        defenderToken,
        weapon,
        characteristic: attackSelection.selectionLabel || characteristic,
        applyModifiers,
        customModifier,
        attackRoll: roll,
        damage: weaponDamage,
        rollMode,
        stealthAttack
      });
    }
    await options.payment?.commit?.();
  }

  _getAttackEffectsBonus() {
    return this.actor.effects.reduce((total, effect) => {
      if (!effect || effect.disabled) return total;

      const changes = Array.isArray(effect.changes) ? effect.changes : [];
      const bonus = changes
        .filter(c => c.key === "flags.Order.roll.attack")
        .reduce((sum, c) => sum + (Number(c.value) || 0), 0);

      return total + bonus;
    }, 0);
  }

  _getExternalRollModifier(kind) {
    const key = kind === "attack"
      ? "flags.Order.roll.attack"
      : "flags.Order.roll.defense";

    return this.actor.effects.reduce((total, effect) => {
      if (!effect || effect.disabled) return total;
      const changes = Array.isArray(effect.changes) ? effect.changes : [];
      const bonus = changes
        .filter(c => c.key === key)
        .reduce((sum, c) => sum + (Number(c.value) || 0), 0);
      return total + bonus;
    }, 0);
  }



  _getWeaponRequirementPenalty(weapon, excludeCharacteristic = null) {
    const reqs = weapon.system.RequiresArray || [];
    const exclude = excludeCharacteristic ? String(excludeCharacteristic) : null;
    return reqs.reduce((penalty, r) => {
      const need = Number(r?.Requires) || 0;
      const c1 = String(r?.RequiresCharacteristic ?? "").trim();
      const c2 = String(r?.RequiresCharacteristicAlt ?? r?.RequiresCharacteristic2 ?? "").trim();
      const useOr = Boolean(r?.RequiresOr ?? r?.useOr ?? r?.or);

      if (!c1) return penalty;

      // OR requirement: satisfied if either characteristic meets the threshold.
      if (useOr && c2) {
        const have1 = Number(this.actor.system?.[c1]?.value ?? 0) || 0;
        const have2 = Number(this.actor.system?.[c2]?.value ?? 0) || 0;
        const best = Math.max(have1, have2);
        if (best >= need) return penalty;

        // If the chosen attack characteristic is one of the OR options, its penalty is already in char modifiers.
        if (exclude && (exclude === c1 || exclude === c2)) return penalty;

        return penalty - Math.max(0, need - best);
      }

      // Legacy/simple requirement
      if (exclude && c1 === exclude) return penalty;
      const have = Number(this.actor.system?.[c1]?.value ?? 0) || 0;
      return penalty - Math.max(0, need - have);
    }, 0);
  }

  _getWeaponRequirementBonus(weapon, characteristic) {
    const reqs = weapon.system.RequiresArray || [];
    const req = reqs.find(r => r.RequiresCharacteristic === characteristic);
    if (!req) return 0;

    const need = Number(req.Requires) || 0;
    const have = this.actor.system[characteristic]?.value || 0;
    if (have < need) return 0;

    const bonuses = weapon.system.additionalAdvantages || [];
    const entry = bonuses.find(b => b.Characteristic === characteristic);
    return entry ? Number(entry.Value) || 0 : 0;
  }

  _getImprovisedAttackProfiles() {
    return [
      {
        key: "small",
        label: "Маленькое импровизированное оружие",
        minDamage: 5,
        maxDamage: 10,
        durabilityMin: 1,
        durabilityMax: 3,
        charOptions: ["Strength", "Dexterity"],
        statMultiplier: 1,
        requiredStrength: 0,
        hands: "1 свободная рука",
        baseRangeCells: null,
        throwDamageMultiplier: 1,
        throwRangeFormula: null,
        throwAutoDisadvantage: false
      },
      {
        key: "standard",
        label: "Стандартное импровизированное оружие",
        minDamage: 10,
        maxDamage: 20,
        durabilityMin: 1,
        durabilityMax: 5,
        charOptions: ["Strength", "Dexterity"],
        statMultiplier: 2,
        requiredStrength: 1,
        hands: "1 или 2 свободные руки",
        baseRangeCells: null,
        throwDamageMultiplier: 1,
        throwRangeFormula: null,
        throwAutoDisadvantage: false
      },
      {
        key: "heavy",
        label: "Тяжелое импровизированное оружие",
        minDamage: 30,
        maxDamage: 50,
        durabilityMin: 3,
        durabilityMax: 5,
        charOptions: ["Strength"],
        statMultiplier: 3,
        requiredStrength: 7,
        hands: "2 свободные руки",
        baseRangeCells: "3 + Сила/2",
        throwDamageMultiplier: 1,
        throwRangeFormula: "2 + Сила/2",
        throwAutoDisadvantage: true
      },
      {
        key: "superheavy",
        label: "Сверхтяжелое импровизированное оружие",
        minDamage: 50,
        maxDamage: 100,
        durabilityMin: 3,
        durabilityMax: 5,
        charOptions: ["Strength"],
        statMultiplier: 5,
        requiredStrength: 10,
        hands: "2 свободные руки",
        baseRangeCells: "3 + Сила/2",
        throwDamageMultiplier: 2,
        throwRangeFormula: "1 + Сила/3",
        throwAutoDisadvantage: true,
        note: "Пока оружие в руках, перемещение не выше 2 клеток за перемещение."
      }
    ];
  }

  _buildImprovisedCharacteristicChoices(profile) {
    const actorSystem = this.actor.system || {};
    const options = [];

    for (const key of profile.charOptions) {
      const baseValue = Number(actorSystem?.[key]?.value ?? 0) || 0;
      const rollBase = Math.floor(baseValue / 2);
      options.push({ key, label: `${game.i18n.localize(key)} / 2`, baseValue, rollBase });
    }

    return options;
  }

  async _showImprovisedAttackDialog() {
    const profiles = this._getImprovisedAttackProfiles();
    const pay = preparePayment(this.actor, { kind: "improvised", name: "Импровизированная атака" });
    const profileOptions = profiles.map((p, idx) => `<option value="${idx}">${p.label}</option>`).join("");

    const renderCharacteristicOptions = (profileIdx) => {
      const profile = profiles[profileIdx] || profiles[0];
      return this._buildImprovisedCharacteristicChoices(profile)
        .map((opt) => `<option value="${opt.key}">${opt.label} (база ${opt.rollBase})</option>`)
        .join("");
    };

    const content = `
      <form>
        <div class="form-group">
          <label for="improvProfile">Шаблон:</label>
          <select id="improvProfile" style="width:100%;">${profileOptions}</select>
        </div>

        <div class="form-group">
          <label for="improvCharacteristic">Характеристика броска:</label>
          <select id="improvCharacteristic" style="width:100%;">${renderCharacteristicOptions(0)}</select>
        </div>

        <div class="form-group">
          <label for="improvDamageRoll">Базовый урон шаблона (случайный):</label>
          <input type="number" id="improvDamageRoll" value="5" step="1" style="width:80px;" />
          <small>Должен попадать в диапазон выбранного шаблона.</small>
        </div>

        <div class="form-group">
          <label for="improvDurability">Текущая прочность:</label>
          <input type="number" id="improvDurability" value="1" min="0" step="1" style="width:80px;" />
        </div>

        <div class="form-group">
          <label style="display:flex; gap:8px; align-items:center;">
            <input type="checkbox" id="improvThrown" />
            Метательная импровизированная атака
          </label>
        </div>

        <div class="form-group">
          <label style="display:flex; gap:8px; align-items:center;">
            <input type="checkbox" id="improvTargetNoDefense" />
            Цель лишена возможности использовать Защиту
          </label>
        </div>

        <div class="form-group">
          <label for="improvModifier">Ручной модификатор:</label>
          <input type="number" id="improvModifier" value="0" step="1" style="width:80px;" />
        </div>

        <div class="form-group">
          <label style="display:flex; gap:8px; align-items:center;">
            <input type="checkbox" id="improvApplyMods" checked />
            Применять активные эффекты
          </label>
        </div>
        ${pay.html}
      </form>
    `;

    const dialog = new Dialog({
      title: "Импровизированная атака",
      content,
      buttons: {
        normal: {
          label: "Обычный",
          callback: (html) => {
            const profileIdx = Number(html.find("#improvProfile").val() ?? 0) || 0;
            const profile = profiles[profileIdx] || profiles[0];
            const selectedCharacteristic = String(html.find("#improvCharacteristic").val() || profile.charOptions[0]);
            const payload = {
              profile,
              characteristic: selectedCharacteristic,
              baseDamageRoll: Number(html.find("#improvDamageRoll").val() || 0),
              durability: Number(html.find("#improvDurability").val() || 0),
              thrown: html.find("#improvThrown").is(":checked"),
              targetNoDefense: html.find("#improvTargetNoDefense").is(":checked"),
              applyModifiers: html.find("#improvApplyMods").is(":checked"),
              customModifier: Number(html.find("#improvModifier").val() || 0),
              rollMode: "normal",
              payment: pay.ticket(html)
            };
            this._rollImprovisedAttack(payload);
          }
        },
        adv: {
          label: "Преимущество",
          callback: (html) => {
            const profileIdx = Number(html.find("#improvProfile").val() ?? 0) || 0;
            const profile = profiles[profileIdx] || profiles[0];
            const selectedCharacteristic = String(html.find("#improvCharacteristic").val() || profile.charOptions[0]);
            this._rollImprovisedAttack({
              profile,
              characteristic: selectedCharacteristic,
              baseDamageRoll: Number(html.find("#improvDamageRoll").val() || 0),
              durability: Number(html.find("#improvDurability").val() || 0),
              thrown: html.find("#improvThrown").is(":checked"),
              targetNoDefense: html.find("#improvTargetNoDefense").is(":checked"),
              applyModifiers: html.find("#improvApplyMods").is(":checked"),
              customModifier: Number(html.find("#improvModifier").val() || 0),
              rollMode: "adv",
              payment: pay.ticket(html)
            });
          }
        },
        dis: {
          label: "Помеха",
          callback: (html) => {
            const profileIdx = Number(html.find("#improvProfile").val() ?? 0) || 0;
            const profile = profiles[profileIdx] || profiles[0];
            const selectedCharacteristic = String(html.find("#improvCharacteristic").val() || profile.charOptions[0]);
            this._rollImprovisedAttack({
              profile,
              characteristic: selectedCharacteristic,
              baseDamageRoll: Number(html.find("#improvDamageRoll").val() || 0),
              durability: Number(html.find("#improvDurability").val() || 0),
              thrown: html.find("#improvThrown").is(":checked"),
              targetNoDefense: html.find("#improvTargetNoDefense").is(":checked"),
              applyModifiers: html.find("#improvApplyMods").is(":checked"),
              customModifier: Number(html.find("#improvModifier").val() || 0),
              rollMode: "dis",
              payment: pay.ticket(html)
            });
          }
        }
      },
      default: "normal"
    });

    Hooks.once("renderDialog", (app, html) => {
      if (app !== dialog) return;
      const syncProfileState = () => {
        const idx = Number(html.find("#improvProfile").val() ?? 0) || 0;
        const profile = profiles[idx] || profiles[0];
        html.find("#improvCharacteristic").html(renderCharacteristicOptions(idx));
        html.find("#improvDamageRoll").attr("min", String(profile.minDamage)).attr("max", String(profile.maxDamage)).val(String(profile.minDamage));
        html.find("#improvDurability").attr("min", String(profile.durabilityMin)).attr("max", String(profile.durabilityMax)).val(String(profile.durabilityMin));
      };

      html.find("#improvProfile").on("change", syncProfileState);
      syncProfileState();
    });

    dialog.render(true);
  }

  async _rollImprovisedAttack({
    profile,
    characteristic,
    baseDamageRoll,
    durability,
    thrown,
    targetNoDefense,
    applyModifiers,
    customModifier,
    rollMode,
    payment = null
  }) {
    const profileData = profile || this._getImprovisedAttackProfiles()[0];
    const actorSystem = this.actor.system || {};
    const strengthValue = Number(actorSystem?.Strength?.value ?? 0) || 0;

    if (strengthValue < Number(profileData.requiredStrength || 0)) {
      ui.notifications.warn(`Недостаточно силы: нужно ${profileData.requiredStrength}, у вас ${strengthValue}.`);
      return;
    }

    const cappedDamage = Math.max(profileData.minDamage, Math.min(profileData.maxDamage, Number(baseDamageRoll || 0)));
    const currentDurability = Math.max(0, Number(durability || 0));

    if (currentDurability <= 0) {
      ui.notifications.warn("Импровизированное оружие сломано (прочность 0).");
      return;
    }

    let attackerToken = null;
    let defenderToken = null;
    if (!targetNoDefense) {
      const controlled = Array.from(canvas.tokens.controlled || []);
      attackerToken = controlled.find(t => t.actor?.id === this.actor.id) || controlled[0] || null;
      if (!attackerToken) {
        ui.notifications.warn("Выдели своего токена (controlled), чтобы совершить атаку.");
        return;
      }

      const targets = Array.from(game.user.targets || []);
      if (targets.length !== 1) {
        ui.notifications.warn("Для импровизированной атаки выбери ровно одну цель (клавиша T).");
        return;
      }
      defenderToken = targets[0];
    }

    const characteristicValue = Number(actorSystem?.[characteristic]?.value ?? 0) || 0;
    const charRollBase = Math.floor(characteristicValue / 2);
    const characteristicMods = applyModifiers
      ? (Array.isArray(actorSystem?.[characteristic]?.modifiers)
        ? actorSystem[characteristic].modifiers.reduce((acc, m) => acc + (Number(m?.value) || 0), 0)
        : 0) + (Number(actorSystem?.[characteristic]?.tempModifier ?? 0) || 0)
      : 0;
    const effectMods = applyModifiers ? this._getExternalRollModifier("attack") : 0;

    const forcedDisadvantage = thrown && !!profileData.throwAutoDisadvantage;
    const resolvedRollMode = forcedDisadvantage ? "dis" : (rollMode || "normal");
    const dice =
      resolvedRollMode === "adv" ? "2d20kh1" :
        resolvedRollMode === "dis" ? "2d20kl1" :
          "1d20";

    const totalMod = characteristicMods + effectMods + (Number(customModifier) || 0);
    const formulaParts = [dice];
    if (charRollBase) formulaParts.push(charRollBase > 0 ? `+ ${charRollBase}` : `- ${Math.abs(charRollBase)}`);
    if (totalMod) formulaParts.push(totalMod > 0 ? `+ ${totalMod}` : `- ${Math.abs(totalMod)}`);

    const roll = await new Roll(formulaParts.join(" ")).roll();

    const throwDamageBase = Math.max(0, cappedDamage - 10);
    const meleeStatBonus = characteristicValue * Number(profileData.statMultiplier || 1);
    const throwMultiplier = Number(profileData.throwDamageMultiplier || 1);
    const finalDamage = thrown
      ? (throwDamageBase + characteristicValue * throwMultiplier)
      : (cappedDamage + meleeStatBonus);

    const attackTotal = Number(roll.total ?? 0) || 0;
    const autoMiss = !targetNoDefense && attackTotal < 10;
    const remainingDurability = Math.max(0, currentDurability - (autoMiss ? 0 : 1));

    if (!targetNoDefense) {
      const improvisedWeapon = {
        id: null,
        uuid: null,
        name: thrown ? `${profileData.label} (метательное)` : profileData.label,
        img: "icons/svg/sword.svg",
        system: {}
      };

      await createMeleeAttackMessage({
        attackerActor: this.actor,
        attackerToken,
        defenderToken,
        weapon: improvisedWeapon,
        characteristic,
        rollMode: resolvedRollMode,
        applyModifiers,
        customModifier,
        attackRoll: roll,
        damage: finalDamage,
        stealthAttack: false
      });

      ui.notifications.info(`Прочность импровизированного оружия: ${currentDurability} -> ${remainingDurability}.`);
      await payment?.commit?.();
      return;
    }

    const rollHTML = await roll.render();

    const throwNotes = thrown
      ? `<p><strong>Метательная атака:</strong> да${forcedDisadvantage ? " (авто-помеха по правилам)" : ""}</p>
         <p><strong>Дальность броска:</strong> ${profileData.throwRangeFormula || "как у метательного оружия"}</p>
         <p><strong>Формула урона броска:</strong> (${cappedDamage} - 10) + ${game.i18n.localize(characteristic)}×${throwMultiplier}</p>`
      : "";

    const extraNote = profileData.note ? `<p><em>${profileData.note}</em></p>` : "";

    await ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ actor: this.actor }),
      style: CONST.CHAT_MESSAGE_STYLES.OTHER,
      content: `
        <div class="chat-attack-message order-melee">
          <h3 style="margin:0 0 6px 0;">${profileData.label}</h3>
          <p><strong>Атака через:</strong> ${game.i18n.localize(characteristic)} / 2 (база ${charRollBase})</p>
          <p><strong>Бросок атаки:</strong> ${attackTotal}${autoMiss ? " <span style='color:#b00;'><strong>(авто-промах &lt; 10)</strong></span>" : ""}</p>
          <div class="inline-roll">${rollHTML}</div>
          <p><strong>Урон:</strong> ${finalDamage}</p>
          <p><strong>Руки:</strong> ${profileData.hands}</p>
          <p><strong>Прочность:</strong> ${currentDurability} → ${remainingDurability}${autoMiss ? " (не тратится при промахе)" : " (−1 за успешную атаку)"}</p>
          ${throwNotes}
          ${extraNote}
        </div>
      `
    });
    await payment?.commit?.();
  }

  _showAttackRollDialog(weapon, characteristics = []) {
    const chars = Array.isArray(characteristics) ? characteristics : [];
    const pay = preparePayment(this.actor, { kind: "melee", weapon, item: weapon });
    const hasChars = chars.length > 0;

    if (!hasChars) {
      ui.notifications.warn(`Нужно добавить характеристику в оружие`);
    }

    const options = chars
      .map(char => `<option value="${char}">${getWeaponAttackEntryLabel(char)}</option>`)
      .join("");

    const charSelect = hasChars
      ? `<div class="form-group">
         <label for="characteristic">Характеристика броска:</label>
         <select id="characteristic">${options}</select>
       </div>`
      : "";

    const hasAoE = weaponCanUseMassAttack(weapon);
    const aoeBlock = hasAoE ? `
  <div class="form-group">
    <label style="display:flex; gap:8px; align-items:center;">
      <input type="checkbox" id="aoeAttack" />
      Массовая атака (через шаблон области)
    </label>
  </div>
` : "";
    const content = `
    <form>
      ${charSelect}
      ${hasChars ? "" : "<p>Нужно добавить характеристику в оружие</p>"}

      <div class="form-group">
        <label for="modifier">Ручной модификатор:</label>
        <input type="number" id="modifier" value="0" step="1" style="width: 80px;" />
      </div>

      <div class="form-group">
        <label style="display:flex; gap:8px; align-items:center;">
          <input type="checkbox" id="applyMods" checked />
          Применять активные эффекты (моды характеристики)
        </label>
      </div>
      <div class="form-group" style="display:flex; align-items:center; gap:8px;">
       <label style="display:flex; gap:8px; align-items:center;">
        <input type="checkbox" id="stealthAttack" />
            Скрытная атака (Stealth с помехой vs Knowledge цели)
        </label>
      </div>
      ${aoeBlock}
      ${pay.html}

      <p>Выберите вариант броска:</p>
    </form>
  `;

    const dialog = new Dialog({
      title: `Бросок атаки — ${weapon.name}`,
      content,
      buttons: {
        normal: {
          label: "Обычный",
          callback: html => {
            const characteristic = html.find("#characteristic").val();
            const customMod = html.find("#modifier").val();
            const applyMods = html.find("#applyMods").is(":checked");
            const stealthAttack = html.find("#stealthAttack").is(":checked");
            const aoeAttack = hasAoE && html.find("#aoeAttack").is(":checked");
            this._rollAttack(weapon, characteristic, applyMods, customMod, "normal", { stealthAttack, aoeAttack, payment: pay.ticket(html) });

          }
        },
        adv: {
          label: "Преимущество",
          callback: html => {
            const characteristic = html.find("#characteristic").val();
            const customMod = html.find("#modifier").val();
            const applyMods = html.find("#applyMods").is(":checked");
            const stealthAttack = html.find("#stealthAttack").is(":checked");
            const aoeAttack = hasAoE && html.find("#aoeAttack").is(":checked");
            this._rollAttack(weapon, characteristic, applyMods, customMod, "adv", { stealthAttack, aoeAttack, payment: pay.ticket(html) });
          }
        },
        dis: {
          label: "Помеха",
          callback: html => {
            const characteristic = html.find("#characteristic").val();
            const customMod = html.find("#modifier").val();
            const applyMods = html.find("#applyMods").is(":checked");
            const stealthAttack = html.find("#stealthAttack").is(":checked");
            const aoeAttack = hasAoE && html.find("#aoeAttack").is(":checked");
            this._rollAttack(weapon, characteristic, applyMods, customMod, "dis", { stealthAttack, aoeAttack, payment: pay.ticket(html) });
          }
        },
      },
      default: "normal"
    });

    if (!hasChars) {
      Hooks.once("renderDialog", (app, html) => {
        if (app === dialog) {
          html.find('button[data-button="normal"]').prop("disabled", true);
          html.find('button[data-button="adv"]').prop("disabled", true);
          html.find('button[data-button="dis"]').prop("disabled", true);
        }
      });
    }

    dialog.render(true);
  }


  async _deleteRaces(raceID) {
    const racesarr = this.getData().Races;
    for (const raceItem of racesarr) {
      if (raceItem._id != raceID) {
        await this._revertItemBonuses(raceItem);
        await this.actor.deleteEmbeddedDocuments('Item', [raceItem._id]);
      }
    }
  }

  async _onDrop(event) {
    event.preventDefault();
    const data = JSON.parse(event.dataTransfer.getData('text/plain'));

    // Проверяем, что это объект типа Item
    if (data.type !== 'Item' || !data.uuid) return;

    // Используем Promise.all для предотвращения дублирования
    const [item] = await Promise.all([fromUuid(data.uuid)]);
    if (item.type != 'Class' && item.type != 'Race') {
      super._onDrop(event);
      return;
    }

    // Проверка на дубликаты
    if (item && item.type === 'Class' && !this.actor.items.get(item.id)) {
      const existingClass = this.actor.items.find(i => i.type === 'Class');
      if (existingClass) {
        await this._deleteClasses(existingClass.id);
        ui.notifications.warn("This character already has a class.");
        return;
      }

      const itemData = foundry.utils.duplicate(item);
      delete itemData._id;
      const [createdItem] = await this.actor.createEmbeddedDocuments('Item', [itemData]);

      this._openSkillSelectionDialog(createdItem);
      return;
    }
    // Проверка на дубликаты
    if (item && item.type === 'Race' && !this.actor.items.get(item.id)) {
      const existingRace = this.actor.items.find(i => i.type === 'Race');
      if (existingRace) {
        await this._deleteRaces(existingRace.id);
        ui.notifications.warn("This character already has a race.");
        return;
      }

      const itemData = foundry.utils.duplicate(item);
      delete itemData._id;
      const [createdItem] = await this.actor.createEmbeddedDocuments('Item', [itemData]);

      await this._applyRaceBonuses(createdItem);
      return;
    }
  }



  _drawCircle(canvas, filledSegments, totalSegments) {
    const ctx = canvas.getContext('2d');
    const radius = Math.min(canvas.width, canvas.height) / 2 - 5; // Радиус круга
    const center = { x: canvas.width / 2, y: canvas.height / 2 }; // Центр круга

    // Угол на один сегмент
    const anglePerSegment = (2 * Math.PI) / totalSegments;

    // Получаем цвет игрока
    const playerColor = String(game.user.color || "#ffffff");

    // Очистка канваса
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // Устанавливаем чёрный фон
    ctx.beginPath();
    ctx.arc(center.x, center.y, radius, 0, 2 * Math.PI);
    ctx.fillStyle = "#000000"; // Чёрный цвет фона
    ctx.fill();

    // Рисуем сегменты
    for (let i = 0; i < totalSegments; i++) {
      const startAngle = i * anglePerSegment - Math.PI / 2; // Начало сектора
      const endAngle = startAngle + anglePerSegment; // Конец сектора

      ctx.beginPath();
      ctx.moveTo(center.x, center.y); // Центр круга
      ctx.arc(center.x, center.y, radius, startAngle, endAngle, false); // Сектор

      // Если сегмент заполнен
      if (i < filledSegments) {
        ctx.fillStyle = playerColor; // Цвет заполненного сегмента — цвет игрока
      } else {
        ctx.fillStyle = "#000000"; // Незаполненные сегменты остаются чёрными
      }
      ctx.fill();

      // Добавляем границы сектора
      ctx.lineWidth = 2; // Толщина линий
      ctx.strokeStyle = "#ffffff"; // Белая граница
      ctx.stroke();
    }
  }


  _activateCircleListeners(html) {
    // Устанавливаем Canvas для каждой характеристики
    html.find('.circle-progress').each((_, canvas) => {
      const attribute = canvas.dataset.attribute;
      const value = this.actor.system[attribute]?.value || 0;
      const filledSegments = this.actor.system[attribute]?.filledSegments || 0;
      const totalSegments = this._calculateSegments(value);

      // Устанавливаем размеры Canvas
      canvas.width = 75;
      canvas.height = 75;

      // Устанавливаем tooltip
      canvas.title = `${filledSegments} / ${totalSegments}`;

      // Рисуем круг
      this._drawCircle(canvas, filledSegments, totalSegments);
    });

    // Добавляем обработчики кликов на Canvas
    html.find('.circle-progress').on('mousedown', async event => {
      const canvas = event.currentTarget;
      const attribute = canvas.dataset.attribute;

      let value = this.actor.system[attribute]?.value || 0;
      let filledSegments = this.actor.system[attribute]?.filledSegments || 0;
      const totalSegments = this._calculateSegments(value);

      if (event.button === 0) {
        // ЛКМ: добавляем сегмент
        filledSegments++;
        if (filledSegments >= totalSegments) {
          filledSegments = 0; // Сбрасываем заполнение
          value++; // Увеличиваем значение характеристики
        }
      } else if (event.button === 2) {
        // ПКМ: убираем сегмент
        if (filledSegments > 0) {
          filledSegments--;
        } else {
          value--; // Уменьшаем значение характеристики
          filledSegments = this._calculateSegments(value) - 1; // Устанавливаем максимальные сегменты для нового значения
        }
      }

      // Обновляем данные актора
      await this.actor.update({
        [`data.${attribute}.value`]: value,
        [`data.${attribute}.filledSegments`]: filledSegments,
      });

      // Обновляем tooltip
      canvas.title = `${filledSegments} / ${this._calculateSegments(value)}`;

      // Перерисовываем круг
      this._drawCircle(canvas, filledSegments, this._calculateSegments(value));
    });

    // Следим за изменением значения в поле ввода
    html.find('input[type="text"]').on('change', async event => {
      const input = event.currentTarget;
      const nameMatch = String(input.name || "").match(/(?:data|system)\.(\w+)\.value$/);
      if (!nameMatch) return;
      const attribute = nameMatch[1];
      const newValue = parseInt(input.value, 10) || 0;

      // Сбрасываем текущие заполненные сегменты
      await this.actor.update({
        [`data.${attribute}.value`]: newValue,
        [`data.${attribute}.filledSegments`]: 0,
      });

      // Перерисовываем круг
      const canvas = html.find(`.circle-progress[data-attribute="${attribute}"]`)[0];
      if (canvas) {
        canvas.title = `0 / ${this._calculateSegments(newValue)}`;
        this._drawCircle(canvas, 0, this._calculateSegments(newValue));
      }
    });
  }


  //TODO: переделать! это говно а не код! я извращенец но не на столько!
  _calculateSegments(value) {
    switch (value) {
      // Зеркальные отрицательные значения
      case -9: return 24;
      case -8: return 20;
      case -7: return 18;
      case -6: return 16;
      case -5: return 14;
      case -4: return 12;
      case -3: return 10;
      case -2: return 8;
      case -1: return 6;

      // Ноль
      case 0: return 6;

      // Положительные значения
      case 1: return 8;
      case 2: return 10;
      case 3: return 12;
      case 4: return 14;
      case 5: return 16;
      case 6: return 18;
      case 7: return 20;
      case 8: return 24;
      case 9: return 28;

      // Всё остальное
      default: return 35;
    }
  }


  async _applyRaceBonuses(item) {
    const skills = Array.isArray(item.system?.Skills) ? item.system.Skills : [];
    const selectOne = !!item.system?.selectOneSkill;

    // Add skills from race (all, or one if the flag is enabled)
    if (selectOne && skills.length > 0) {
      const selectedSkill = (skills.length === 1) ? skills[0] : await this._openRaceSkillSelectionDialog(item);
      if (!selectedSkill) {
        // Cancelled: remove the created race to avoid half-applied state
        await this.actor.deleteEmbeddedDocuments('Item', [item.id]);
        return;
      }

      const skillData = foundry.utils.duplicate(selectedSkill);
      delete skillData._id;
      await this.actor.createEmbeddedDocuments('Item', [skillData]);
    } else {
      for (let skill of skills) {
        const skillData = foundry.utils.duplicate(skill);
        delete skillData._id;
        await this.actor.createEmbeddedDocuments('Item', [skillData]);
      }
    }

    const applied = [];
    // Добавляем актёру все бонусы характеристик
    const bonusesArr = Array.isArray(item.system?.additionalAdvantages) ? item.system.additionalAdvantages : [];
    for (let bonus of bonusesArr) {
      if (Array.isArray(bonus?.options) && bonus.options.length) {
        const res = await this._applyAlternativeRaceBonus(bonus);
        applied.push(...res);
        continue;
      }

      // "Выбрать при переносе" (flexible bonus): ask the player to pick N characteristics.
      if (bonus?.flexible) {
        const res = await this._applyFlexibleRaceBonus(bonus);
        applied.push(...res);
        continue;
      }

      if (bonus.characters) {
        const res = await this._applyFixedPairBonus(bonus);
        applied.push(...res);
        continue;
      }

      const charName = bonus.Characteristic;
      const charValue = bonus.Value;
      if (!charName) continue;
      await this._changeCharacteristic(charName, charValue);
      applied.push({ char: charName, value: charValue });
    }

    await item.update({ "system.appliedBonuses": applied });
  }


  _formatRaceBonusOption(option) {
    const o = option || {};
    const sign = (v) => (Number(v) >= 0 ? "+" : "");

    if (o.flexible) {
      const value = Number(o.value ?? o.Value ?? 0) || 0;
      const count = Number(o.count ?? 1) || 1;
      const word = count === 1 ? "характеристику" : (count >= 2 && count <= 4 ? "характеристики" : "характеристик");
      return `${sign(value)}${value} к ${count} ${word}`;
    }

    if (Array.isArray(o.characters) && o.characters.length) {
      const value = Number(o.value ?? o.Value ?? 0) || 0;
      const [c1, c2] = o.characters;
      const l1 = game.i18n?.localize?.(c1) ?? c1;
      const l2 = game.i18n?.localize?.(c2) ?? c2;
      return `${sign(value)}${value} к ${l1}${l2 ? ` / ${l2}` : ""}`;
    }

    if (o.Characteristic) {
      const value = Number(o.Value ?? o.value ?? 0) || 0;
      const label = game.i18n?.localize?.(o.Characteristic) ?? o.Characteristic;
      return `${label} ${sign(value)}${value}`;
    }

    return String(o?.label ?? o?.name ?? "Вариант");
  }

  async _applyAlternativeRaceBonus(bonus) {
    const options = Array.isArray(bonus?.options) ? bonus.options : (Array.isArray(bonus?.alternative) ? bonus.alternative : []);
    if (!options.length) return [];

    const content = `<p>Выберите вариант бонуса:</p>`;

    return new Promise(resolve => {
      const buttons = {};
      options.forEach((opt, idx) => {
        buttons[`opt_${idx}`] = {
          label: this._formatRaceBonusOption(opt),
          callback: async () => {
            let res = [];
            if (opt?.flexible) res = await this._applyFlexibleRaceBonus(opt);
            else if (opt?.characters) res = await this._applyFixedPairBonus(opt);
            else if (opt?.Characteristic) {
              const charName = opt.Characteristic;
              const charValue = Number(opt.Value ?? opt.value ?? 0) || 0;
              if (charName && Number.isFinite(charValue)) {
                await this._changeCharacteristic(charName, charValue);
                res = [{ char: charName, value: charValue }];
              }
            }
            resolve(res);
          }
        };
      });

      new Dialog({
        title: "Бонус расы",
        content,
        buttons,
        default: Object.keys(buttons)[0]
      }).render(true);
    });
  }

  async _applyFlexibleRaceBonus(bonus) {
    const count = bonus.count || 1;
    const value = bonus.value || 0;
    const characteristics = [
      "Strength", "Dexterity", "Stamina", "Accuracy", "Will", "Knowledge",
      "Charisma", "Seduction", "Leadership", "Faith", "Medicine", "Magic", "Stealth"
    ];

    let selects = "";
    for (let i = 0; i < count; i++) {
      selects += `<select class="flex-char" data-index="${i}">` +
        characteristics
          .map(c => {
            const label = game.i18n?.localize?.(c) ?? c;
            return `<option value="${c}">${label}</option>`;
          })
          .join('') +
        `</select>`;
    }

    const action = value >= 0 ? "бонус" : "штраф";
    const content = `<form><p>Выберите характеристики, на которые будет применён ${action}:</p>${selects}</form>`;

    return new Promise(resolve => {
      new Dialog({
        title: "Выбор характеристик",
        content,
        buttons: {
          ok: {
            label: "OK",
            callback: async html => {
              const result = [];
              const chosen = [];
              for (let i = 0; i < count; i++) {
                const char = html.find(`select[data-index='${i}']`).val();
                if (chosen.includes(char)) {
                  ui.notifications.warn("Выберите разные характеристики.");
                  return false;
                }
                chosen.push(char);
              }

              for (const char of chosen) {
                await this._changeCharacteristic(char, value);
                result.push({ char, value });
              }
              resolve(result);
            }
          }
        },
        default: "ok"
      }).render(true);
    });
  }

  async _applyFixedPairBonus(bonus) {
    const [c1, c2] = bonus.characters;
    const value = bonus.value || 0;

    if (!c1 || !c2) return;

    return new Promise(resolve => {
      new Dialog({
        title: "Бонус расы",
        content: `<p>Выберите распределение бонуса:</p>`,
        buttons: {
          first: {
            label: `${value >= 0 ? '+' : ''}${value} к ${c1}`,
            callback: async () => { await this._changeCharacteristic(c1, value); resolve([{ char: c1, value }]); }
          },
          second: {
            label: `${value >= 0 ? '+' : ''}${value} к ${c2}`,
            callback: async () => { await this._changeCharacteristic(c2, value); resolve([{ char: c2, value }]); }
          },
          both: {
            label: `${value >= 0 ? '+' : ''}${value / 2} к ${c1} и ${c2}`,
            callback: async () => {
              await this._changeCharacteristic(c1, value / 2);
              await this._changeCharacteristic(c2, value / 2);
              resolve([{ char: c1, value: value / 2 }, { char: c2, value: value / 2 }]);
            }
          }
        },
        default: "first"
      }).render(true);
    });
  }

  async _changeCharacteristic(charName, delta) {
    const current = this.actor.system[charName]?.value || 0;
    await this.actor.update({ [`data.${charName}.value`]: current + delta });
  }

  async _revertItemBonuses(item) {
    const applied = item.system.appliedBonuses;
    if (Array.isArray(applied)) {
      for (const b of applied) {
        await this._changeCharacteristic(b.char, -b.value);
      }
      return;
    }

    // fallback for old data
    for (let bonus of item.system.additionalAdvantages || []) {
      const charName = bonus.Characteristic;
      const charValue = bonus.Value;
      if (!charName) continue;
      await this._changeCharacteristic(charName, -charValue);
    }
  }


  async _openSkillSelectionDialog(classItem) {
    const skills = classItem.system.Skills;

    const content = `<form>
      <div class="form-group">
        <label for="skills">${game.i18n.localize("Select Skill")}</label>
        <select id="skills" name="skills">
          ${skills.map(skill => `<option value="${skill._id}">${skill.name}</option>`).join('')}
        </select>
      </div>
    </form>`;

    new Dialog({
      title: game.i18n.localize("Select Skill"),
      content: content,
      buttons: {
        ok: {
          icon: '<i class="fas fa-check"></i>',
          label: "OK",
          callback: (html) => this._applyClassBonuses(html, classItem)
        },
        cancel: {
          icon: '<i class="fas fa-times"></i>',
          label: "Cancel",
          callback: async () => await this._deleteClasses(classItem.id)
        }
      },
      default: "ok"
    }).render(true);
  }

  /**
   * Ask player to pick ONE skill from a Race item.
   * Returns the selected Skill source object or null if cancelled.
   */
  async _openRaceSkillSelectionDialog(raceItem) {
    const skills = Array.isArray(raceItem.system?.Skills) ? raceItem.system.Skills : [];
    if (!skills.length) return null;

    const content = `<form>
      <div class="form-group">
        <label for="race-skill">Выберите навык расы</label>
        <select id="race-skill" name="race-skill">
          ${skills.map(s => `<option value="${s._id}">${s.name}</option>`).join('')}
        </select>
      </div>
    </form>`;

    return new Promise(resolve => {
      let resolved = false;
      const dlg = new Dialog({
        title: "Выбор навыка расы",
        content,
        buttons: {
          ok: {
            icon: '<i class="fas fa-check"></i>',
            label: "OK",
            callback: (html) => {
              const selectedId = html.find('select[name="race-skill"]').val();
              const selected = skills.find(s => s._id === selectedId) || null;
              resolved = true;
              resolve(selected);
            }
          },
          cancel: {
            icon: '<i class="fas fa-times"></i>',
            label: "Отмена",
            callback: () => {
              resolved = true;
              resolve(null);
            }
          }
        },
        default: "ok",
        close: () => {
          if (!resolved) resolve(null);
        }
      });
      dlg.render(true);
    });
  }

  async _applyClassBonuses(html, classItem) {
    const selectedSkillId = html.find('select[name="skills"]').val();
    const selectedSkill = classItem.system.Skills.find(skill => skill._id === selectedSkillId);

    if (selectedSkill) {
      const skillData = foundry.utils.duplicate(selectedSkill);
      delete skillData._id;
      await this.actor.createEmbeddedDocuments('Item', [skillData]);
    }

    for (let perk of classItem.system.basePerks) {
      const perkData = foundry.utils.duplicate(perk);
      delete perkData._id;
      await this.actor.createEmbeddedDocuments('Item', [perkData]);
    }

    const perkPointBudget = Number(classItem.system?.perkPointBudget ?? 0) || 0;
    const specializedCourses = Array.isArray(classItem.system?.specializedFighterCourses) ? classItem.system.specializedFighterCourses : [];
    const specializedCourse = classItem.system?.specializedFighterCourse ?? {};
    const hasSpecializedAllocation = perkPointBudget > 0 || specializedCourses.length > 0 || !!specializedCourse.packCollection;
    if (hasSpecializedAllocation) {
      ui.notifications.info("Базовые перки класса выданы автоматически. Дополнительные выборы за О.П. доступны через помощник создания персонажа.");
    }

    // Применение бонусов характеристик
    for (let bonus of classItem.system.additionalAdvantages) {
      const charName = bonus.Characteristic;
      const charValue = bonus.Value;
      switch (charName) {
        case "Accuracy":
          await this.actor.update({
            "data.Accuracy.value": this.actor.system.Accuracy.value + charValue
          });
          break;
        case "Strength":
          await this.actor.update({
            "data.Strength.value": this.actor.system.Strength.value + charValue
          });
          break;
        case "Will":
          await this.actor.update({
            "data.Will.value": this.actor.system.Will.value + charValue
          });
          break;
        case "Dexterity":
          await this.actor.update({
            "data.Dexterity.value": this.actor.system.Dexterity.value + charValue
          });
          break;
        case "Knowledge":
          await this.actor.update({
            "data.Knowledge.value": this.actor.system.Knowledge.value + charValue
          });
          break;
        case "Seduction":
          await this.actor.update({
            "data.Seduction.value": this.actor.system.Seduction.value + charValue
          });
          break;
        case "Charisma":
          await this.actor.update({
            "data.Charisma.value": this.actor.system.Charisma.value + charValue
          });
          break;
        case "Leadership":
          await this.actor.update({
            "data.Leadership.value": this.actor.system.Leadership.value + charValue
          });
          break;
        case "Faith":
          await this.actor.update({
            "data.Faith.value": this.actor.system.Faith.value + charValue
          });
          break;
        case "Medicine":
          await this.actor.update({
            "data.Medicine.value": this.actor.system.Medicine.value + charValue
          });
          break;
        case "Magic":
          await this.actor.update({
            "data.Magic.value": this.actor.system.Magic.value + charValue
          });
          break;
        case "Stealth":
          await this.actor.update({
            "data.Stealth.value": this.actor.system.Stealth.value + charValue
          });
          break;
        case "Stamina":
          await this.actor.update({
            "data.Stamina.value": this.actor.system.Stamina.value + charValue
          });
        default:
          break;
      }
    }

  }

  async _onInputChange(event) {
    const input = event.currentTarget;
    const name = input?.name;
    if (!name) return;

    if (!this._osCanEditActor() && this._osIsRestrictedField(name)) {
      this._osWarnEditLocked();
      this.render(false);
      return;
    }
    const dtype = (input.dataset?.dtype || input.getAttribute("data-dtype") || "").toLowerCase();
    const rawValue = String(input.value ?? "");
    const characteristicKey = ["NPC", "Drone"].includes(this.actor?.type) ? getCharacteristicKeyFromPath(name) : "";

    // Default to string updates; only coerce to number when explicitly asked.
    let value;
    if (characteristicKey && rawValue.trim() === "-") {
      value = "-";
    } else if (dtype === "number") {
      const n = Number(rawValue.replace(",", "."));
      value = Number.isFinite(n) ? n : 0;
    } else {
      value = rawValue;
    }

    await this.actor.update({ [name]: value });
  }

  async _onTextAreaChange(event) {
    const input = event.currentTarget;
    const name = input?.name;
    if (!name) return;

    if (!this._osCanEditActor() && this._osIsRestrictedField(name)) {
      this._osWarnEditLocked();
      this.render(false);
      return;
    }
    // Backward compatibility: older templates used "biography" or "data.biography".
    if (name === "biography" || name === "data.biography") {
      await this.actor.update({ "system.biography": input.value });
      return;
    }

    await this.actor.update({ [name]: input.value });
  }

  async _onBiographyChange(event) {
    const input = event.currentTarget;
    await this.actor.update({ 'system.biography': input.value });
  }

  async _onItemEdit(event) {
    event.preventDefault();
    let element = event.currentTarget;
    let itemId = element.closest(".item").dataset.itemId;
    let item = this.actor.items.get(itemId);

    item.sheet.render(true);
  }

  async _onItemDelete(event) {
    event.preventDefault();
    let element = event.currentTarget;
    let itemId = element.closest(".item").dataset.itemId;
    let itemName = this.actor.items.get(itemId).name;
    let itemToDelete = this.actor.items.get(itemId);


    if (!itemToDelete) return;

    if (!this._osCanEditActor() && ["Race", "Class", "Skill", "Spell"].includes(itemToDelete.type)) {
      this._osWarnEditLocked();
      return;
    }
    new Dialog({
      title: `Удалить «${itemName}»?`,
      content: `<p>Вы уверены, что хотите удалить <strong>${itemName}</strong>?</p>`,
      buttons: {
        yes: {
          icon: '<i class="fas fa-check"></i>',
          label: "Да",
          callback: async () => {
            // Если это не Class и не Race — просто удаляем.
            if (itemToDelete.type !== "Class" && itemToDelete.type !== "Race") {
              this.actor.deleteEmbeddedDocuments("Item", [itemId]);
            } else {
              // Если Class или Race

              // Убираем доп. бонусы к характеристикам (и для Class, и для Race):
              for (let bonus of itemToDelete.system.additionalAdvantages) {
                const charName = bonus.Characteristic;
                const charValue = bonus.Value;
                switch (charName) {
                  case "Accuracy":
                    this.actor.update({
                      "data.Accuracy.value": this.actor.system.Accuracy.value - charValue
                    });
                    break;
                  case "Strength":
                    this.actor.update({
                      "data.Strength.value": this.actor.system.Strength.value - charValue
                    });
                    break;
                  case "Will":
                    this.actor.update({
                      "data.Will.value": this.actor.system.Will.value - charValue
                    });
                    break;
                  case "Dexterity":
                    this.actor.update({
                      "data.Dexterity.value": this.actor.system.Dexterity.value - charValue
                    });
                    break;
                  case "Knowledge":
                    this.actor.update({
                      "data.Knowledge.value": this.actor.system.Knowledge.value - charValue
                    });
                    break;
                  case "Seduction":
                    this.actor.update({
                      "data.Seduction.value": this.actor.system.Seduction.value - charValue
                    });
                    break;
                  case "Charisma":
                    this.actor.update({
                      "data.Charisma.value": this.actor.system.Charisma.value - charValue
                    });
                    break;
                  case "Leadership":
                    this.actor.update({
                      "data.Leadership.value": this.actor.system.Leadership.value - charValue
                    });
                    break;
                  case "Faith":
                    this.actor.update({
                      "data.Faith.value": this.actor.system.Faith.value - charValue
                    });
                    break;
                  case "Medicine":
                    this.actor.update({
                      "data.Medicine.value": this.actor.system.Medicine.value - charValue
                    });
                    break;
                  case "Magic":
                    this.actor.update({
                      "data.Magic.value": this.actor.system.Magic.value - charValue
                    });
                    break;
                  case "Stealth":
                    this.actor.update({
                      "data.Stealth.value": this.actor.system.Stealth.value - charValue
                    });
                    break;
                  case "Stamina":
                    this.actor.update({
                      "data.Stamina.value": this.actor.system.Stamina.value - charValue
                    });
                    break;
                  default:
                    break;
                }
              }
              // Наконец — удаляем сам Item (Class или Race)
              this.actor.deleteEmbeddedDocuments("Item", [itemId]);
            }
          }
        },
        no: {
          icon: '<i class="fas fa-times"></i>',
          label: "No"
        }
      },
      default: "no"
    }).render(true);
  }


  /* ===========================
     Training system (click on stat name)
     =========================== */

  _trainingFlagScope() {
    return game.system?.id ?? "Order";
  }

  _loadTrainingDialogState(kind) {
    try {
      const scope = this._trainingFlagScope();
      return game.user?.getFlag(scope, `trainingDialog.${kind}`) ?? null;
    } catch (e) {
      return null;
    }
  }

  _saveTrainingDialogState(kind, app) {
    try {
      const scope = this._trainingFlagScope();
      const pos = app?.position ?? {};
      // Best-effort persistence; do not block UI on close.
      return game.user?.setFlag(scope, `trainingDialog.${kind}`, {
        width: pos.width,
        height: pos.height,
        left: pos.left,
        top: pos.top
      });
    } catch (e) {
      return null;
    }
  }

  _getTrainingDiceCount() {
    const k = Number(this.actor?.system?.Knowledge?.value ?? this.actor?.data?.system?.Knowledge?.value ?? 0) || 0;
    return (k >= 7) ? 4 : 3;
  }

  _computeTrainingBonus(statValue) {
    const v = Number(statValue) || 0;
    if (v <= 3) return v;                 // -10..+3 -> full
    if (v <= 6) return Math.floor(v / 2); // 4..6 -> /2
    return Math.floor(v / 3);             // 7..10 -> /3
  }

  _getCharacteristicLabel(attribute) {
    const map = {
      Strength: "Сила",
      Dexterity: "Ловкость",
      Stamina: "Выносливость",
      Accuracy: "Меткость",
      Will: "Стойкость духа",
      Knowledge: "Знания",
      Charisma: "Харизма",
      Seduction: "Обольщение",
      Leadership: "Лидерство",
      Faith: "Вера",
      Medicine: "Медицина",
      Magic: "Магия",
      Stealth: "Скрытность"
    };
    return map[attribute] ?? attribute;
  }

  _formatSigned(n) {
    const v = Number(n) || 0;
    if (v === 0) return "+0";
    return v > 0 ? `+${v}` : `${v}`;
  }

  _trainingDialogOptions(kind, defaults) {
    const saved = this._loadTrainingDialogState(kind);

    const rawW = Number(saved?.width) || defaults.width;
    const rawH = Number(saved?.height) || defaults.height;

    // Clamp to reasonable bounds so the dialog never opens "gigantic" by accident.
    const maxW = Math.min(window.innerWidth - 60, 980);
    const maxH = Math.min(window.innerHeight - 80, 760);
    const minW = 440;
    const minH = 240;

    const width = Math.max(minW, Math.min(rawW, maxW));
    const height = Math.max(minH, Math.min(rawH, maxH));

    const opts = {
      classes: ["os-ccw", "os-training"],
      resizable: true,
      width,
      height
    };

    if (Number.isFinite(saved?.left)) opts.left = saved.left;
    if (Number.isFinite(saved?.top)) opts.top = saved.top;

    return opts;
  }

  _openTrainingDialog(attribute) {
    try {
      const label = this._getCharacteristicLabel(attribute);
      const characteristic = this.actor?.system?.[attribute] ?? this.actor?.data?.system?.[attribute] ?? {};
      const value = Number(characteristic.value ?? 0) || 0;
      const filled = Number(characteristic.filledSegments ?? 0) || 0;
      const total = this._calculateSegments(value);

      const dc = 10 + Math.max(0, value);
      const bonus = this._computeTrainingBonus(value);
      const diceCount = this._getTrainingDiceCount();

      const bonusStr = this._formatSigned(bonus);
      const chips = `
        <div class="os-ccw-inline" style="margin-top:8px;">
          <span class="os-ccw-chip">Показатель: <strong>${value}</strong></span>
          <span class="os-ccw-chip">Круг: <strong>${filled}/${total}</strong></span>
          <span class="os-ccw-chip">Кубики: <strong>${diceCount}d20</strong></span>
        </div>
      `;

      const content = `
        <form class="os-ccw">
          <header class="os-ccw-header">
            <h2 class="os-ccw-title">Серия бросков</h2>
            <div class="os-ccw-progress">СЛ ${dc} · Бонус ${bonusStr} · ${diceCount} броска</div>
            ${chips}
          </header>

          <section class="os-ccw-body">
            <p style="margin-top:0;">Окей, давай прокачаем <strong>${label}</strong>. Ты делаешь серию бросков, и за удачные попытки получаешь очки обучения (О.О).</p>

            <p class="notes" style="margin-bottom:6px;">
              <strong>Успех</strong> даёт +1 О.О, <strong>чистая 20</strong> даёт +2 О.О, а <strong>чистая 1</strong> — риск: можно потерять О.О или вообще прервать тренировку.
            </p>

            <p class="notes" style="margin:0;">
              Нажми <strong>«Бросить»</strong> — броски улетят в чат, а потом появится окно с итогом и кнопкой <strong>«Применить»</strong>.
            </p>
          </section>

        </form>
      `;

      let dlg;
      dlg = new Dialog({
        title: `Тренировка: ${label}`,
        content,
        buttons: {
          roll: {
            label: "Бросить",
            callback: async () => {
              await this._rollTraining(attribute, { label, value, dc, bonus, diceCount });
            }
          },
          cancel: { label: "Отмена" }
        },
        default: "roll",
        close: () => { this._saveTrainingDialogState("series", dlg); }
      }, this._trainingDialogOptions("series", { width: 620, height: 420 }));

      dlg.render(true);
    } catch (err) {
      console.error("[Order] Training dialog failed", err);
      ui.notifications?.error?.("Не удалось открыть окно тренировки. Проверь консоль (F12).");
    }
  }

  async _rollTraining(attribute, { label, value, dc, bonus, diceCount }) {
    const speaker = ChatMessage.getSpeaker({ actor: this.actor });
    const bonusStr = this._formatSigned(bonus);
    const formula = `1d20${bonus === 0 ? "" : (bonus > 0 ? ` + ${bonus}` : ` - ${Math.abs(bonus)}`)}`;

    const results = [];
    let totalPoints = 0;
    let critFails = 0;

    for (let i = 1; i <= diceCount; i++) {
      const roll = await (new Roll(formula)).evaluate();
      const nat = roll?.dice?.[0]?.results?.[0]?.result ?? null;
      const total = Number(roll.total ?? 0) || 0;

      const isCritSuccess = nat === 20;
      const isCritFail = nat === 1;
      const isSuccess = isCritSuccess || (!isCritFail && total >= dc);

      let points = 0;
      if (isCritSuccess) points = 2;
      else if (isSuccess) points = 1;

      if (isCritFail) critFails += 1;

      totalPoints += points;
      results.push({ index: i, nat, total, isCritSuccess, isCritFail, isSuccess, points });

      await roll.toMessage({
        speaker,
        flavor: `Тренировка: ${label} (${i}/${diceCount}) — СЛ ${dc} · Бонус ${bonusStr}`
      });
    }

    await this._openTrainingResultDialog(attribute, { label, dc, bonus, diceCount, results, totalPoints, critFails });
  }

  async _openTrainingResultDialog(attribute, { label, dc, bonus, diceCount, results, totalPoints, critFails }) {
    const characteristic = this.actor?.system?.[attribute] ?? this.actor?.data?.system?.[attribute] ?? {};
    const value = Number(characteristic.value ?? 0) || 0;
    const filled = Number(characteristic.filledSegments ?? 0) || 0;
    const total = this._calculateSegments(value);

    const bonusStr = this._formatSigned(bonus);

    const rows = results.map(r => {
      const natStr = (r.nat ?? "?");
      const outcome = r.isCritSuccess
        ? `<span style="color:#77ff77;"><strong>КРИТ. УСПЕХ</strong></span>`
        : (r.isCritFail
          ? `<span style="color:#ff7777;"><strong>КРИТ. ПРОВАЛ</strong></span>`
          : (r.isSuccess
            ? `<span style="color:#77ff77;">Успех</span>`
            : `<span style="color:#bbbbbb;">Провал</span>`));
      const pts = r.points ? `<strong>+${r.points}</strong>` : "0";
      return `<li>Бросок ${r.index}: <code>${natStr} ${bonusStr} = ${r.total}</code> → ${outcome} → О.О: ${pts}</li>`;
    }).join("");

    const critBlock = (critFails > 0) ? `
      <hr style="opacity:0.25;margin:10px 0;" />
      <div class="notes" style="display:flex;flex-direction:column;gap:6px;">
        <div>Выпало критических провалов (чистая 1): <strong>${critFails}</strong>.</div>
        <div>Мастер решает, что происходит:</div>
        <label style="display:flex;gap:8px;align-items:center;">
          <input type="radio" name="critfail-mode" value="lose" checked />
          Потерять <strong>${critFails}</strong> О.О
        </label>
        <label style="display:flex;gap:8px;align-items:center;">
          <input type="radio" name="critfail-mode" value="abort" />
          Прервать тренировку (О.О не получать)
        </label>
      </div>
    ` : `<input type="hidden" name="critfail-mode" value="none" />`;

    const content = `
      <form class="os-ccw">
        <header class="os-ccw-header">
          <h2 class="os-ccw-title">Итог тренировки</h2>
          <div class="os-ccw-progress">СЛ ${dc} · Бонус ${bonusStr} · ${diceCount} броска</div>
          <div class="os-ccw-inline" style="margin-top:8px;">
            <span class="os-ccw-chip">Текущий круг: <strong>${filled}/${total}</strong></span>
            <span class="os-ccw-chip">О.О (до штрафов): <strong>${totalPoints}</strong></span>
          </div>
        </header>

        <section class="os-ccw-body">
          <ol style="margin:0 0 0 18px; padding:0; display:flex; flex-direction:column; gap:4px;">
            ${rows}
          </ol>

          ${critBlock}

          <hr style="opacity:0.25;margin:10px 0;" />
          <p class="notes" style="margin:0;">
            Нажми <strong>«Применить»</strong>, чтобы добавить (или убрать) О.О на круге обучения <strong>${label}</strong>.
          </p>
        </section>

      </form>
    `;

    let dlg;
    dlg = new Dialog({
      title: `Тренировка: результат — ${label}`,
      content,
      buttons: {
        apply: {
          label: "Применить",
          callback: async (html) => {
            const mode = html.find('input[name="critfail-mode"]:checked')?.val?.() || "none";
            if (mode === "abort") {
              ui.notifications?.info?.("Тренировка прервана: очки обучения не применены.");
              return;
            }
            const penaltyLoss = (mode === "lose") ? Number(critFails || 0) : 0;
            const net = Number(totalPoints || 0) - penaltyLoss;

            if (!net) {
              ui.notifications?.info?.("Очки обучения не изменились.");
              return;
            }
            await this._applyTrainingProgress(attribute, net);
          }
        },
        cancel: { label: "Не применять" }
      },
      default: "apply",
      close: () => { this._saveTrainingDialogState("result", dlg); }
    }, this._trainingDialogOptions("result", { width: 620, height: 420 }));

    dlg.render(true);
  }

  async _applyTrainingProgress(attribute, deltaSegments) {
    const delta = Number(deltaSegments || 0);
    if (!Number.isFinite(delta) || delta === 0) return;

    const characteristic = this.actor?.system?.[attribute] ?? this.actor?.data?.system?.[attribute] ?? {};
    let value = Number(characteristic.value ?? 0) || 0;
    let filled = Number(characteristic.filledSegments ?? 0) || 0;

    filled += delta;

    // Forward (gain)
    while (filled >= this._calculateSegments(value)) {
      const segs = this._calculateSegments(value);
      filled -= segs;
      value += 1;
    }

    // Backward (loss)
    while (filled < 0) {
      value -= 1;
      const segsPrev = this._calculateSegments(value);
      filled += segsPrev;
    }

    // Clamp filled into [0..segs-1]
    const segsNow = this._calculateSegments(value);
    filled = Math.max(0, Math.min(segsNow - 1, filled));

    await this.actor.update({
      [`system.${attribute}.value`]: value,
      [`system.${attribute}.filledSegments`]: filled
    });

    ui.notifications?.info?.(`О.О применены: ${this._getCharacteristicLabel(attribute)} (${delta > 0 ? "+" : ""}${delta})`);
  }


  /* ===========================
     Training system for Skills/Spells (social phase)
     =========================== */

  _getItemMaxLevelForCircle(circle) {
    const maxLevels = { 0: 3, 1: 5, 2: 7, 3: 9, 4: 11 };
    return maxLevels[Number(circle)] ?? 0;
  }

  _calculateItemSegments(level, circle, item) {
    const c = Number(circle);
    const lvl = Number(level);
    if (!Number.isFinite(c) || !Number.isFinite(lvl) || lvl < 0) return 0;

    const max = this._getItemMaxLevelForCircle(c);
    if (max > 0 && lvl >= max) return 0;

    // Perk override (kept for future safety; perks are not trained via this UI).
    const isPerkSkill = item?.type === "Skill" && !!item?.system?.isPerk;
    if (isPerkSkill && lvl === 0) {
      const raw = Number(item?.system?.perkTrainingPoints ?? 0);
      const custom = Number.isFinite(raw) ? Math.trunc(raw) : 0;
      if (custom > 0) return custom;
    }

    const trainingSegmentsByCircle = {
      0: [8, 10, 12],
      1: [12, 12, 14, 16, 18],
      2: [14, 16, 18, 22, 26, 32, 38],
      3: [16, 20, 24, 30, 36, 44, 52, 62, 72],
      4: [18, 24, 30, 38, 46, 56, 66, 78, 90, 104, 118]
    };

    return trainingSegmentsByCircle[c]?.[lvl] ?? 0;
  }

  _getItemTrainingDC(circle, currentLevel) {
    const c = Number(circle);
    const lvl = Number(currentLevel);
    if (!Number.isFinite(c) || !Number.isFinite(lvl) || lvl < 0) return 10;
    const base = 10 + 2 * c; // 1→12, 2→14, 3→16, 4→18 (0→10)
    const targetLevel = lvl + 1; // DC depends on the level you are trying to reach
    return base + 2 * Math.floor(Math.max(0, targetLevel - 1) / 2);
  }

  _getTrainingAttributeKeys() {
    return [
      "Strength",
      "Dexterity",
      "Stamina",
      "Accuracy",
      "Will",
      "Knowledge",
      "Charisma",
      "Seduction",
      "Leadership",
      "Faith",
      "Medicine",
      "Magic",
      "Stealth"
    ];
  }

  /**
   * Тренировка заклинания или навыка. У бойца — окно «Прокачка» на этой способности
   * (бросок, шкала, выбор улучшения). У NPC и дронов, а также если окно не загрузилось, —
   * прежний диалог _openItemTrainingDialogLegacy.
   */
  _openItemTrainingDialog(item) {
    if (item?.system?.noTraining) {
      ui.notifications?.info?.(`«${item.name}» нельзя тренировать.`);
      return;
    }
    if (this.actor?.type === "Player" && isLevelable(item) && game.OrderLeveling?.open) {
      game.OrderLeveling.open(this.actor, { itemId: item.id });
      return;
    }
    return this._openItemTrainingDialogLegacy(item);
  }

  _openItemTrainingDialogLegacy(item) {
    try {
      const circle = Number(item?.system?.Circle ?? 0) || 0;
      const level = Number(item?.system?.Level ?? 0) || 0;
      const filled = Number(item?.system?.filledSegments ?? 0) || 0;

      const maxLevel = this._getItemMaxLevelForCircle(circle);
      if (maxLevel > 0 && level >= maxLevel) {
        ui.notifications?.info?.("Максимальный уровень: тренировка не требуется.");
        return;
      }

      const total = this._calculateItemSegments(level, circle, item);
      const dc = this._getItemTrainingDC(circle, level);
      const diceCount = this._getTrainingDiceCount();

      // Build attribute options
      const options = this._getTrainingAttributeKeys().map(k => {
        const val = Number(this.actor?.system?.[k]?.value ?? this.actor?.data?.system?.[k]?.value ?? 0) || 0;
        const b = this._computeTrainingBonus(val);
        const label = this._getCharacteristicLabel(k);
        const valStr = this._formatSigned(val);
        const bStr = this._formatSigned(b);
        const extra = (b !== val) ? ` → бонус ${bStr}` : ` → бонус ${bStr}`;
        return `<option value="${k}">${label} (${valStr}${extra})</option>`;
      }).join("");

      const chips = `
        <div class="os-ccw-inline" style="margin-top:8px;">
          <span class="os-ccw-chip">Круг: <strong>${circle}</strong></span>
          <span class="os-ccw-chip">Уровень: <strong>${level}/${maxLevel}</strong></span>
          <span class="os-ccw-chip">Прогресс: <strong>${filled}/${total || 0}</strong></span>
          <span class="os-ccw-chip">Кубики: <strong>${diceCount}d20</strong></span>
        </div>
      `;

      const content = `
        <form class="os-ccw">
          <header class="os-ccw-header">
            <h2 class="os-ccw-title">Тренировка навыка/заклинания</h2>
            <div class="os-ccw-progress">СЛ ${dc} · ${diceCount} броска</div>
            ${chips}
          </header>

          <section class="os-ccw-body">
            <p style="margin-top:0;">Выбери характеристику для бонуса обучения и сделай серию бросков. За каждый <strong>успех</strong> получаешь +1 О.О, за <strong>чистую 20</strong> — +2 О.О.</p>
            <p class="notes" style="margin:0;">За <strong>чистую 1</strong> мастер решает: либо <em>−1 О.О</em>, либо <em>тренировка прерывается</em>.</p>
            <hr style="opacity:0.25;margin:10px 0;" />
            <div class="form-group" style="display:flex;gap:10px;align-items:center;">
              <label style="flex:0 0 auto;"><strong>Бонус обучения:</strong></label>
              <select name="training-attribute" style="flex:1 1 auto;">${options}</select>
            </div>
          </section>
        </form>
      `;

      let dlg;
      dlg = new Dialog({
        title: `Тренировка: ${item.name}`,
        content,
        buttons: {
          roll: {
            label: "Бросить",
            callback: async (html) => {
              const attr = html.find('select[name="training-attribute"]').val();
              await this._rollItemTraining(item, attr);
            }
          },
          cancel: { label: "Отмена" }
        },
        default: "roll",
        close: () => { this._saveTrainingDialogState("itemSeries", dlg); }
      }, this._trainingDialogOptions("itemSeries", { width: 640, height: 460 }));

      dlg.render(true);
    } catch (err) {
      console.error("[Order] Item training dialog failed", err);
      ui.notifications?.error?.("Не удалось открыть окно тренировки навыка/заклинания. Проверь консоль (F12).");
    }
  }

  async _rollItemTraining(item, attributeKey) {
    const attr = String(attributeKey || "").trim();
    if (!attr) return;

    const attrValue = Number(this.actor?.system?.[attr]?.value ?? this.actor?.data?.system?.[attr]?.value ?? 0) || 0;
    const bonus = this._computeTrainingBonus(attrValue);
    const bonusStr = this._formatSigned(bonus);

    const circle = Number(item?.system?.Circle ?? 0) || 0;
    const level = Number(item?.system?.Level ?? 0) || 0;
    const dc = this._getItemTrainingDC(circle, level);
    const diceCount = this._getTrainingDiceCount();

    const formula = `1d20${bonus === 0 ? "" : (bonus > 0 ? ` + ${bonus}` : ` - ${Math.abs(bonus)}`)}`;
    const speaker = ChatMessage.getSpeaker({ actor: this.actor });
    const label = this._getCharacteristicLabel(attr);

    const results = [];
    let totalPoints = 0;
    let critFails = 0;

    for (let i = 1; i <= diceCount; i++) {
      const roll = await (new Roll(formula)).evaluate();
      const nat = roll?.dice?.[0]?.results?.[0]?.result ?? null;
      const total = Number(roll.total ?? 0) || 0;

      const isCritSuccess = nat === 20;
      const isCritFail = nat === 1;
      const isSuccess = isCritSuccess || (!isCritFail && total >= dc);

      let points = 0;
      if (isCritSuccess) points = 2;
      else if (isSuccess) points = 1;

      if (isCritFail) critFails += 1;
      totalPoints += points;
      results.push({ index: i, nat, total, isCritSuccess, isCritFail, isSuccess, points });

      await roll.toMessage({
        speaker,
        flavor: `Тренировка: ${item.name} (${i}/${diceCount}) — ${label} · СЛ ${dc} · Бонус ${bonusStr}`
      });
    }

    await this._openItemTrainingResultDialog(item, { label, dc, bonus, diceCount, results, totalPoints, critFails, attributeKey: attr });
  }

  async _openItemTrainingResultDialog(item, { label, dc, bonus, diceCount, results, totalPoints, critFails, attributeKey }) {
    const circle = Number(item?.system?.Circle ?? 0) || 0;
    const level = Number(item?.system?.Level ?? 0) || 0;
    const filled = Number(item?.system?.filledSegments ?? 0) || 0;
    const total = this._calculateItemSegments(level, circle, item);
    const maxLevel = this._getItemMaxLevelForCircle(circle);
    const bonusStr = this._formatSigned(bonus);

    const rows = results.map(r => {
      const natStr = (r.nat ?? "?");
      const outcome = r.isCritSuccess
        ? `<span style="color:#77ff77;"><strong>КРИТ. УСПЕХ</strong></span>`
        : (r.isCritFail
          ? `<span style="color:#ff7777;"><strong>КРИТ. ПРОВАЛ</strong></span>`
          : (r.isSuccess
            ? `<span style="color:#77ff77;">Успех</span>`
            : `<span style="color:#bbbbbb;">Провал</span>`));
      const pts = r.points ? `<strong>+${r.points}</strong>` : "0";
      return `<li>Бросок ${r.index}: <code>${natStr} ${bonusStr} = ${r.total}</code> → ${outcome} → О.О: ${pts}</li>`;
    }).join("");

    const critBlock = (critFails > 0) ? `
      <hr style="opacity:0.25;margin:10px 0;" />
      <div class="notes" style="display:flex;flex-direction:column;gap:6px;">
        <div>Выпало критических провалов (чистая 1): <strong>${critFails}</strong>.</div>
        <div>Мастер решает, что происходит:</div>
        <label style="display:flex;gap:8px;align-items:center;">
          <input type="radio" name="critfail-mode" value="lose" checked />
          Потерять <strong>${critFails}</strong> О.О
        </label>
        <label style="display:flex;gap:8px;align-items:center;">
          <input type="radio" name="critfail-mode" value="abort" />
          Прервать тренировку (О.О не получать)
        </label>
      </div>
    ` : `<input type="hidden" name="critfail-mode" value="none" />`;

    const chips = `
      <div class="os-ccw-inline" style="margin-top:8px;">
        <span class="os-ccw-chip">Круг: <strong>${circle}</strong></span>
        <span class="os-ccw-chip">Уровень: <strong>${level}/${maxLevel}</strong></span>
        <span class="os-ccw-chip">Прогресс: <strong>${filled}/${total || 0}</strong></span>
        <span class="os-ccw-chip">О.О (до штрафов): <strong>${totalPoints}</strong></span>
      </div>
    `;

    const content = `
      <form class="os-ccw">
        <header class="os-ccw-header">
          <h2 class="os-ccw-title">Итог тренировки</h2>
          <div class="os-ccw-progress">СЛ ${dc} · ${diceCount} броска · ${label}</div>
          ${chips}
        </header>
        <section class="os-ccw-body">
          <ol style="margin:0 0 0 18px; padding:0; display:flex; flex-direction:column; gap:4px;">
            ${rows}
          </ol>
          ${critBlock}
          <hr style="opacity:0.25;margin:10px 0;" />
          <p class="notes" style="margin:0;">Нажми <strong>«Применить»</strong>, чтобы добавить (или убрать) О.О к прогрессу <strong>${item.name}</strong>.</p>
        </section>
      </form>
    `;

    let dlg;
    dlg = new Dialog({
      title: `Тренировка: результат — ${item.name}`,
      content,
      buttons: {
        apply: {
          label: "Применить",
          callback: async (html) => {
            const mode = html.find('input[name="critfail-mode"]:checked')?.val?.() || "none";
            if (mode === "abort") {
              ui.notifications?.info?.("Тренировка прервана: очки обучения не применены.");
              return;
            }
            const penaltyLoss = (mode === "lose") ? Number(critFails || 0) : 0;
            const net = Number(totalPoints || 0) - penaltyLoss;
            if (!net) {
              ui.notifications?.info?.("Очки обучения не изменились.");
              return;
            }
            await this._applyItemTrainingProgress(item, net);
          }
        },
        cancel: { label: "Не применять" }
      },
      default: "apply",
      close: () => { this._saveTrainingDialogState("itemResult", dlg); }
    }, this._trainingDialogOptions("itemResult", { width: 680, height: 520 }));

    dlg.render(true);
  }

  _getLevelUpOptionsByCircle(circle) {
    const c = Number(circle) || 0;
    const damage = { 1: 5, 2: 10, 3: 15, 4: 20 };
    const mult = { 1: 1, 2: 1, 3: 2, 4: 2 };
    const range = { 1: 1, 2: 2, 3: 3, 4: 4 };
    const aoe = { 1: 1, 2: 1, 3: 2, 4: 2 };
    const down = { 1: 1, 2: 1, 3: 2, 4: 2 };
    return {
      damage: damage[c] ?? 0,
      mult: mult[c] ?? 0,
      range: range[c] ?? 0,
      aoe: aoe[c] ?? 0,
      down: down[c] ?? 0
    };
  }

  async _applyItemTrainingProgress(item, deltaSegments) {
    const delta = Number(deltaSegments || 0);
    if (!Number.isFinite(delta) || delta === 0) return;

    const circle = Number(item?.system?.Circle ?? 0) || 0;
    const max = this._getItemMaxLevelForCircle(circle);

    let level = Number(item?.system?.Level ?? 0) || 0;
    let filled = Number(item?.system?.filledSegments ?? 0) || 0;
    const oldLevel = level;

    filled += delta;

    // Forward (gain)
    while (filled >= 0 && (max <= 0 || level < max)) {
      const segs = this._calculateItemSegments(level, circle, item);
      if (!segs || segs <= 0) break;
      if (filled < segs) break;
      filled -= segs;
      level += 1;
      if (max > 0 && level >= max) {
        level = max;
        filled = 0;
        break;
      }
    }

    // Backward (loss)
    while (filled < 0) {
      if (level <= 0) {
        level = 0;
        filled = 0;
        break;
      }
      level -= 1;
      const segsPrev = this._calculateItemSegments(level, circle, item);
      filled += (segsPrev || 0);
    }

    // Clamp filled into [0..segs-1] unless max level
    if (max > 0 && level >= max) {
      filled = 0;
    } else {
      const segsNow = this._calculateItemSegments(level, circle, item);
      if (segsNow > 0) filled = Math.max(0, Math.min(segsNow - 1, filled));
      else filled = 0;
    }

    await item.update({
      "system.Level": level,
      "system.filledSegments": filled
    });

    // Rerender sheet to update tooltips/progress
    this.render(false);

    ui.notifications?.info?.(`О.О применены: ${item.name} (${delta > 0 ? "+" : ""}${delta})`);

    // Level-up summary popup is handled globally via hooks (see module/apps/OrderLevelUpSummary.js)
    // so it will appear for any level increase, not only from training.
  }

  _openRollDialog(attribute) {
    const characteristicModifiers = this.actor.system[attribute]?.modifiers;
    let customMods = [];
    const dialog = new Dialog({
      title: `Бросок кубика на ${attribute}`,
      content: `
       <div class="form-group">
          <label for="modifier">Ручной модификатор:</label>
          <input type="number" id="modifier" value="0" style="width: 50px;" />
          <select id="modifier-type">
            <option value="circumstance">Circumstance</option>
            <option value="item">Item</option>
            <option value="other">Other</option>
          </select>
          <button id="add-modifier">+ ADD</button>
           <div id="custom-mod-list" style="margin-top:5px;"></div>
        </div>
      <p>Выберите вариант броска:</p>
      `,
      buttons: {
        normal: {
          label: "Обычный",
          callback: () => {
            const totalCustom = customMods.reduce((acc, m) => acc + (Number(m.value) || 0), 0);
            this._rollCharacteristic(attribute, characteristicModifiers, totalCustom, "normal");
          },
        },
        adv: {
          label: "Преимущество",
          callback: () => {
            const totalCustom = customMods.reduce((acc, m) => acc + (Number(m.value) || 0), 0);
            this._rollCharacteristic(attribute, characteristicModifiers, totalCustom, "adv");
          }
        },
        dis: {
          label: "Помеха",
          callback: () => {
            const totalCustom = customMods.reduce((acc, m) => acc + (Number(m.value) || 0), 0);
            this._rollCharacteristic(attribute, characteristicModifiers, totalCustom, "dis");
          }
        },
      },
      default: "normal",
      render: html => {
        html.find('#add-modifier').click(ev => {
          ev.preventDefault();
          const val = parseInt(html.find('#modifier').val() || 0, 10);
          const type = html.find('#modifier-type').val();
          if (!isNaN(val) && val !== 0) {
            customMods.push({ value: val, type });
            const modList = html.find('#custom-mod-list');
            modList.append(`<div>${type}: ${val > 0 ? '+' : ''}${val}</div>`);
          }
          html.find('#modifier').val(0);
        });
      }
    });
    dialog.render(true);
  }
  _rollCharacteristic(attribute, baseArray = [], customTotal = 0, rollMode = "normal") {
    if (["NPC", "Drone"].includes(this.actor?.type) && isActorCharacteristicHidden(this.actor, attribute)) {
      const autoRoll = makeAutoSuccessRoll(this.actor, attribute, {
        flavor: `Бросок на ${game.i18n?.localize?.(attribute) ?? attribute}`
      });
      autoRoll.toMessage({
        speaker: ChatMessage.getSpeaker({ actor: this.actor }),
        flavor: `Бросок на ${game.i18n?.localize?.(attribute) ?? attribute}`
      });
      return;
    }

    const characteristicValue = this.actor.system[attribute]?.value || 0;

    // Берём массив
    const modifiersArray = Array.isArray(baseArray)
      ? baseArray
      : this.actor.system[attribute]?.modifiers || [];

    // Суммируем
    const baseModifiers = modifiersArray.reduce((acc, m) => acc + (Number(m.value) || 0), 0);
    const tempModifier = Number(this.actor.system?.[attribute]?.tempModifier ?? 0) || 0;
    const totalModifiers = baseModifiers + tempModifier + Number(customTotal || 0);

    const d20Formula =
      rollMode === "adv" ? "2d20kh1" :
        rollMode === "dis" ? "2d20kl1" :
          "1d20";
    const rollModeLabel =
      rollMode === "adv" ? "Преимущество" :
        rollMode === "dis" ? "Помеха" :
          "Обычный";

    // Формируем формулу броска динамически, исключая нулевые значения
    const parts = [d20Formula];
    if (characteristicValue !== 0) {
      parts.push(
        characteristicValue > 0
          ? `+ ${characteristicValue}`
          : `- ${Math.abs(characteristicValue)}`
      );
    }
    if (totalModifiers !== 0) {
      parts.push(
        totalModifiers > 0
          ? `+ ${totalModifiers}`
          : `- ${Math.abs(totalModifiers)}`
      );
    }
    const diceFormula = parts.join(" ");

    const roll = new Roll(diceFormula);
    roll.roll().then(result => {
      result.toMessage({
        speaker: ChatMessage.getSpeaker({ actor: this.actor }),
        flavor: `${totalModifiers !== 0 ? `Бросок с бонусами (${totalModifiers})` : "Бросок без бонусов"} | ${rollModeLabel}`,
      });
    });
  }

  async _selectCharacteristic(options = []) {
    return await new Promise(resolve => {
      const opts = options.map(o => `<option value="${o}">${o}</option>`).join('');
      new Dialog({
        title: "Выбор характеристики",
        content: `<div class="form-group"><select id="char-select">${opts}</select></div>`,
        buttons: {
          ok: { label: "OK", callback: html => resolve(html.find('#char-select').val()) },
          cancel: { label: "Отмена", callback: () => resolve(null) }
        },
        default: "ok",
        close: () => resolve(null)
      }).render(true);
    });
  }

  _activateAbilityBrowser(html) {
    const root = html.find(".os-ability-browser");
    if (!root.length) return;

    const search = root.find(".ability-search-input");
    search.val(this._abilitySearch || "");
    search.on("input", (event) => {
      this._abilitySearch = String(event.currentTarget?.value ?? "");
      this._applyAbilityFilters(root);
    });

    root.find(".ability-filter-toggle").on("click", (event) => {
      event.preventDefault();
      this._abilityFiltersOpen = !this._abilityFiltersOpen;
      this._renderAbilityFilterState(root);
    });

    // «Прокачка»: окно всех заклинаний и навыков бойца (module/leveling)
    root.find(".ability-leveling-open").on("click", (event) => {
      event.preventDefault();
      game.OrderLeveling?.open?.(this.actor);
    });

    root.find(".ability-filter-option").on("click", (event) => {
      event.preventDefault();
      const key = normalizeOrderTagKey(event.currentTarget?.dataset?.tagKey);
      if (!key) return;
      if (this._abilityTagFilters.has(key)) this._abilityTagFilters.delete(key);
      else this._abilityTagFilters.add(key);
      this._renderAbilityFilterState(root);
      this._applyAbilityFilters(root);
    });

    root.on("click", ".ability-active-filter", (event) => {
      event.preventDefault();
      const key = normalizeOrderTagKey(event.currentTarget?.dataset?.tagKey);
      if (!key) return;
      this._abilityTagFilters.delete(key);
      this._renderAbilityFilterState(root);
      this._applyAbilityFilters(root);
    });

    root.find(".ability-filter-reset").on("click", (event) => {
      event.preventDefault();
      this._abilityTagFilters.clear();
      this._renderAbilityFilterState(root);
      this._applyAbilityFilters(root);
    });

    this._renderAbilityFilterState(root);
    this._applyAbilityFilters(root);
  }

  _renderAbilityFilterState(root) {
    const count = this._abilityTagFilters.size;
    root.find(".ability-filter-panel").toggleClass("is-open", !!this._abilityFiltersOpen);
    root.find(".ability-filter-toggle").toggleClass("active", !!this._abilityFiltersOpen);

    const badge = root.find(".ability-filter-count");
    badge.text(String(count)).toggleClass("is-visible", count > 0);
    root.find(".ability-filter-reset").prop("disabled", count === 0);

    root.find(".ability-filter-option").each((_, el) => {
      const key = normalizeOrderTagKey(el?.dataset?.tagKey);
      const active = this._abilityTagFilters.has(key);
      $(el).toggleClass("active", active).attr("aria-pressed", active ? "true" : "false");
    });

    const defs = game?.OrderTags?.getAll?.() ?? {};
    const activeWrap = root.find(".ability-active-filters-list");
    activeWrap.empty();
    for (const key of this._abilityTagFilters) {
      const def = defs?.[key] ?? {};
      const color = String(def?.color ?? "#38b9e9");
      const icon = String(def?.icon ?? "fas fa-tag");
      const label = String(def?.label ?? key);
      const button = $("<button>", {
        type: "button",
        class: "ability-active-filter",
        title: "Убрать фильтр"
      }).attr("data-tag-key", key).css("--tag-color", color);
      const dot = $("<span>", { class: "ability-filter-dot" });
      if (icon) {
        const isSvg = icon.startsWith("systems/Order/icons/tag-icons/") && icon.toLowerCase().endsWith(".svg");
        if (isSvg) dot.append($("<img>", { class: "ability-tag-svg-icon", src: icon, alt: "", "aria-hidden": "true" }));
        else dot.append($("<i>", { class: icon }));
      }
      button.append(dot);
      button.append(document.createTextNode(label));
      button.append($("<i>", { class: "fas fa-times ability-active-filter-x" }));
      activeWrap.append(button);
    }
    root.find(".ability-no-active-filters").toggle(count === 0);
  }

  _applyAbilityFilters(root) {
    const query = String(this._abilitySearch ?? "").trim().toLowerCase();
    const active = Array.from(this._abilityTagFilters || []);
    let visibleCount = 0;

    root.find(".skill-card.item, .spell-card.item").each((_, card) => {
      const haystack = String(card?.dataset?.filterSearch ?? "").toLowerCase();
      const tags = new Set(
        String(card?.dataset?.filterTags ?? "")
          .split("|~|")
          .map(normalizeOrderTagKey)
          .filter(Boolean)
      );
      const matchesSearch = !query || haystack.includes(query);
      const matchesTags = active.every((key) => tags.has(key));
      const visible = matchesSearch && matchesTags;
      $(card).toggleClass("os-filter-hidden", !visible);
      if (visible) visibleCount += 1;
    });

    root.find(".skills-circle-group").each((_, group) => {
      const hasVisible = $(group).find(".skill-card.item:not(.os-filter-hidden), .spell-card.item:not(.os-filter-hidden)").length > 0;
      $(group).toggleClass("os-filter-hidden", !hasVisible);
    });

    root.find(".ability-kind-section").each((_, section) => {
      const hasVisible = $(section).find(".skill-card.item:not(.os-filter-hidden), .spell-card.item:not(.os-filter-hidden)").length > 0;
      $(section).toggleClass("os-filter-hidden", !hasVisible);
    });

    root.find(".ability-found-count").text(String(visibleCount));
    const showResultCount = active.length > 0 || !!query;
    root.find(".ability-results-row").toggleClass("is-hidden", !showResultCount);
    root.find(".ability-no-results").toggleClass("is-visible", visibleCount === 0);
  }

  _initializeTabs(html) {
    const tabLinks = html.find('.tabs_side-menu .navbar');
    const tabs = html.find('.tab-bar');

    const lastActiveTab = localStorage.getItem('lastActiveTab');

    tabLinks.click(event => {
      event.preventDefault();
      const targetTab = $(event.currentTarget).data('tab');

      localStorage.setItem('lastActiveTab', targetTab);

      tabs.removeClass('active');
      tabLinks.removeClass('active');

      $(event.currentTarget).addClass('active');
      html.find(`#${targetTab}`).addClass('active');
    });

    const hasLast = lastActiveTab && html.find(`#${lastActiveTab}`).length;

    if (hasLast) {
      html.find(`#${lastActiveTab}`).addClass('active');
      tabLinks.filter(`[data-tab="${lastActiveTab}"]`).addClass('active');
    } else {
      tabLinks.first().addClass('active');
      tabs.first().addClass('active');
    }
  }

  async _setArmorEquipped(armorItem, isEquiped) {
    if (!armorItem) return;

    const wasEquipped = Boolean(armorItem.system?.isEquiped);
    const nextEquipped = Boolean(isEquiped);
    if (wasEquipped === nextEquipped) return;

    await armorItem.update({ "system.isEquiped": nextEquipped });

    // Сохраняем прежнюю механику: надетая броня добавляет защиту персонажу,
    // снятая — убирает ровно то же значение.
    const defense = Number(armorItem.system?.Deffensepotential ?? armorItem.system?.Defense ?? 0) || 0;
    const currentArmor = Number(this.actor.system?.attributes?.armor?.value ?? 0) || 0;
    await this.actor.update({
      "data.attributes.armor.value": currentArmor + (nextEquipped ? defense : -defense)
    });
  }

  async _onEquipChange(event) {
    event.preventDefault();
    const isEquiped = event.currentTarget.checked;
    const itemId = event.currentTarget.closest(".item")?.dataset?.itemId;
    const armorItem = itemId ? this.actor.items.get(itemId) : null;
    await this._setArmorEquipped(armorItem, isEquiped);
  }

  async _openDebuffDialog(actor) {
    const systemStates = await this._fetchDebuffData();
    if (!systemStates) return;

    // Получаем ключи дебаффов
    const debuffKeys = Object.keys(systemStates);

    // Формируем контент диалога
    let content = `<form>`;
    content += `<div class="form-group">
                  <label>Выберите дебафф:</label>
                  <select id="debuff-key">`;
    for (const key of debuffKeys) {
      content += `<option value="${key}">${systemStates[key].name}</option>`;
    }
    content += `</select>
                </div>
                <div class="form-group" id="debuff-state-group">
                  <label>Выберите уровень:</label>
                  <select id="debuff-state"></select>
                </div>`;
    content += `</form>`;

    // Создаем и отображаем диалог
    new Dialog({
      title: "Добавить дебафф",
      content: content,
      buttons: {
        apply: {
          label: "Применить",
          callback: (html) => {
            const debuffKey = html.find("#debuff-key").val();
            const stateKey = html.find("#debuff-state").val() || "1";
            this.applyDebuff(actor, debuffKey, stateKey);
          }
        }
      },
      render: (html) => {
        const debuffSelect = html.find("#debuff-key");
        const stateSelect = html.find("#debuff-state");
        const stateGroup = html.find("#debuff-state-group");

        const syncStates = () => {
          const key = String(debuffSelect.val() || "");
          const stateKeys = Object.keys(systemStates?.[key]?.states || {})
            .sort((a, b) => Number(a) - Number(b));
          const availableStates = stateKeys.length ? stateKeys : ["1"];

          stateSelect.empty();
          for (const stateKey of availableStates) {
            stateSelect.append(`<option value="${stateKey}">${stateKey}</option>`);
          }

          // У одноступенчатых дебаффов уровня как отдельного выбора нет.
          stateGroup.toggle(availableStates.length > 1);
        };

        debuffSelect.off("change.orderDebuffStates").on("change.orderDebuffStates", syncStates);
        syncStates();
      }
    }).render(true);
  }


  async applyDebuff(actor, debuffKey, stateKey) {
    if (typeof actor?._applyDebuff === "function") {
      await actor._applyDebuff(debuffKey, String(stateKey));
      return;
    }

    const systemStates = await this._fetchDebuffData();
    if (!systemStates) return;

    const debuff = systemStates[debuffKey];
    if (!debuff || !debuff.states[stateKey]) {
      ui.notifications.error("Invalid debuff or state");
      return;
    }
    const stageChanges = Array.isArray(debuff.changes?.[stateKey])
      ? debuff.changes[stateKey].map(change => ({ ...change }))
      : [];

    const maxState = Object.keys(debuff.states || {}).length;
    const existingEffect = actor.effects.find(e => e.getFlag("Order", "debuffKey") === debuffKey);
    const updateData = {
      changes: stageChanges,
      name: `${debuff.name}`,
      img: debuff.icon || "icons/svg/skull.svg",
      description: debuff.states[stateKey],
      'flags.Order.debuffKey': debuffKey,
      'flags.Order.stateKey': Number(stateKey),
      'flags.Order.maxState': maxState
    };

    if (existingEffect) {
      await existingEffect.update(updateData);
    } else {
      const effectData = {
        name: `${debuff.name}`,
        img: debuff.icon || "icons/svg/skull.svg",
        changes: stageChanges,
        duration: {
          rounds: 1 // Пример длительности
        },
        description: debuff.states[stateKey],
        flags: {
          Order: {
            debuffKey,
            stateKey: Number(stateKey),
            maxState
          }
        }
      };

      await actor.createEmbeddedDocuments("ActiveEffect", [effectData]);
    }
  }


  async _onAdjustEffectLevel(event, delta) {
    event.preventDefault();

    const effectElement = event.currentTarget.closest(".effect-item");
    const effectId = effectElement?.dataset.effectId;
    if (!effectId) return;

    const effect = this.actor.effects.get(effectId);
    if (!effect) return;

    const debuffKey = effect.getFlag("Order", "debuffKey");
    if (!debuffKey) {
      ui.notifications.warn("Этот эффект нельзя изменить таким образом.");
      return;
    }
    const systemStates = await this._fetchDebuffData();
    if (!systemStates) return;
    const debuff = systemStates[debuffKey];
    if (!debuff) {
      ui.notifications.error("Не удалось найти данные дебаффа.");
      return;
    }
    const maxState = Object.keys(debuff.states || {}).length || effect.getFlag("Order", "maxState") || 1;
    const currentState = Number(effect.getFlag("Order", "stateKey")) || 1;
    const newState = Math.min(Math.max(currentState + delta, 1), maxState);

    if (newState === currentState) return;

    if (typeof this.actor?._applyDebuff === "function") {
      await this.actor._applyDebuff(debuffKey, String(newState));
      return;
    }

    const stageChanges = Array.isArray(debuff.changes?.[newState])
      ? debuff.changes[newState].map(change => ({ ...change }))
      : [];

    await effect.update({
      changes: stageChanges,
      description: debuff.states[newState],
      'flags.Order.stateKey': newState,
      'flags.Order.maxState': maxState
    });
  }

  async _fetchDebuffData() {
    try {
      const response = await fetch("systems/Order/module/debuffs.json");
      if (!response.ok) throw new Error("Failed to load debuffs.json");
      return await response.json();
    } catch (err) {
      console.error(err);
      ui.notifications.error("Не удалось загрузить состояния дебаффов.");
      return null;
    }
  }
}

Handlebars.registerHelper("let", function (...args) {
  const options = args.pop(); // Последний аргумент — это объект Handlebars
  const context = options.data.root;

  for (let i = 0; i < args.length; i += 2) {
    const key = args[i];
    const value = args[i + 1];
    context[key] = value; // Добавляем переменную в контекст
  }

  return options.fn(this); // Выполняем блок внутри хелпера
});

Handlebars.registerHelper("mod", function (a, b) {
  return a % b;
});

Handlebars.registerHelper("sub", function (a, b) {
  return a - b;
});

Handlebars.registerHelper("add", function (a, b) {
  return (Number(a) || 0) + (Number(b) || 0);
});

Handlebars.registerHelper("let", function (...args) {
  const options = args.pop();
  const context = options.data.root;

  for (let i = 0; i < args.length; i += 2) {
    const key = args[i];
    const value = args[i + 1];
    context[key] = value;
  }

  return options.fn(this);
});

Handlebars.registerHelper("range", function (start, end) {
  let result = [];
  for (let i = start; i < end; i++) {
    result.push(i);
  }
  return result;
});


// Регистрация листа перенесена в Order.js (хук init). Раньше она выполнялась прямо при
// импорте модуля через устаревшие глобалы Actors/ActorSheet и давала предупреждения v14.

/**
 * ActiveEffect hooks are broadcast to every connected client in Foundry.
 * The synchronization below writes data back to the Actor, so it must be
 * performed by exactly one client. Otherwise every player attempts the same
 * update and synthetic Actors cause a forbidden Token update on their Scene.
 */
function canUserUpdateCustomEffectActor(actor, user) {
  if (!actor || !user) return false;

  try {
    // For an unlinked Token Actor, actor.update() is persisted through the
    // parent TokenDocument/ActorDelta, therefore Token permission is decisive.
    if (actor.isToken && actor.token?.canUserModify) {
      return actor.token.canUserModify(user, "update");
    }

    if (actor.canUserModify) return actor.canUserModify(user, "update");
    if (actor.testUserPermission) return actor.testUserPermission(user, "OWNER");
  } catch (err) {
    console.warn("Order | Unable to check custom ActiveEffect sync permission", err);
  }

  return false;
}

function shouldRunCustomEffectSync(actor, userId) {
  const currentUser = game.user;
  if (!currentUser) return false;

  const activeUsers = Array.from(game.users?.contents ?? [])
    .filter((user) => user?.active)
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));

  // Prefer one deterministic active GM. This avoids duplicate updates when
  // several GMs are connected and guarantees permission for synthetic Actors.
  const primaryGM = activeUsers.find((user) => user.isGM);
  if (primaryGM) return primaryGM.id === currentUser.id;

  // Worlds can temporarily run without a connected GM. In that case, prefer
  // the user who initiated the effect operation, but only if they can update
  // the actual backing document.
  const initiatingUser = userId ? game.users?.get(userId) : null;
  if (initiatingUser?.active && canUserUpdateCustomEffectActor(actor, initiatingUser)) {
    return initiatingUser.id === currentUser.id;
  }

  // Final fallback: elect one active owner deterministically.
  const responsibleOwner = activeUsers.find((user) => canUserUpdateCustomEffectActor(actor, user));
  return responsibleOwner?.id === currentUser.id;
}

Hooks.on("createActiveEffect", async (effect, options, userId) => {
  const actor = effect.parent;
  if (!(actor instanceof Actor)) return;
  if (!shouldRunCustomEffectSync(actor, userId)) return;
  await syncCustomEffectEntries(actor, effect);
});

Hooks.on("updateActiveEffect", async (effect, changes, options, userId) => {
  const actor = effect.parent;
  if (!(actor instanceof Actor)) return;
  if (!shouldRunCustomEffectSync(actor, userId)) return;

  // v14: изменения эффекта лежат в system.changes, тип изменения — строка ("custom").
  // Синхронизируем, если у эффекта есть custom-изменения сейчас, если в этом обновлении
  // трогали список изменений (могли убрать последнее custom) или включение/длительность.
  const hasCustomNow = getEffectChanges(effect).some(isOrderCustomChange);
  const changesTouched = Array.isArray(changes?.changes) || Array.isArray(changes?.system?.changes);
  const activationTouched =
    Object.prototype.hasOwnProperty.call(changes ?? {}, "disabled") ||
    Object.prototype.hasOwnProperty.call(changes ?? {}, "duration");

  if (!hasCustomNow && !changesTouched && !activationTouched) return;
  await syncCustomEffectEntries(actor, effect);
});

async function handleCustomEffectChange(actor, effect, change) {
  // Пример: key = "myCustomEffect.strengthMod"
  // => Нужно извлечь "strength" из ключа, чтобы понять, куда писать
  // Разделим строку по точке:
  // "myCustomEffect" [0], "strengthMod" [1]
  const [prefix, charKeyAndSuffix] = change.key.split(".");

  const charKey = charKeyAndSuffix.replace("Mod", ""); // strength
  const movementValue = Number(actor.system?.Movement?.value) || 0;
  let modValue;

  if (change.value === "@halfMovement") {
    modValue = -movementValue / 2;
  } else if (change.value === "@fullMovement") {
    modValue = -movementValue;
  } else {
    const numericValue = Number(change.value);
    modValue = Number.isNaN(numericValue) ? 0 : numericValue;
  }

  // Создаем объект, который положим в массив:
  const entry = {
    effectId: effect.id,
    effectName: effect.name,
    value: modValue,
    source: prefix
  };

  // Путь к массиву (!!!важно):
  const path = `system.${charKey}.modifiers`;

  let currentArray = foundry.utils.getProperty(actor, path);
  if (!Array.isArray(currentArray)) {
    currentArray = [];
  }

  currentArray = currentArray.filter((e) => !(e?.effectId === effect.id && e?.source === prefix));
  currentArray.push(entry);

  // И обновляем актёра
  await actor.update({ [path]: currentArray });
}


function isCustomEffectActive(effect) {
  if (!effect) return false;
  if (effect.disabled) return false;
  if (effect.isSuppressed) return false;
  if (typeof effect.active === "boolean") return effect.active;
  return true;
}

async function syncCustomEffectEntries(actor, effect) {
  await removeCustomEffectEntries(actor, effect);
  if (!isCustomEffectActive(effect)) return;

  for (const change of getEffectChanges(effect)) {
    if (isOrderCustomChange(change)) {
      await handleCustomEffectChange(actor, effect, change);
    }
  }
}

async function removeCustomEffectEntries(actor, effect) {
  const charKeys = [
    "Strength",
    "Dexterity",
    "Stamina",
    "Accuracy",
    "Will",
    "Knowledge",
    "Charisma",
    "Seduction",
    "Leadership",
    "Faith",
    "Medicine",
    "Magic",
    "Stealth",
    "Movement"
  ];

  let updates = {};

  for (const charKey of charKeys) {
    const path = `system.${charKey}.modifiers`;
    let arr = foundry.utils.getProperty(actor, path);
    if (!Array.isArray(arr) || arr.length === 0) continue;
    // Отфильтруем
    const newArr = arr.filter(entry => entry.effectId !== effect.id);

    if (newArr.length !== arr.length) {
      // Значит, что-то удалили
      updates[path] = newArr;
    }
  }

  // Если есть, что обновлять, делаем update
  if (Object.keys(updates).length > 0) {
    await actor.update(updates);
  }
}


Handlebars.registerHelper("sumModifiers", function (modifiers) {
  if (!Array.isArray(modifiers)) return 0;
  return modifiers.reduce((acc, entry) => acc + (Number(entry.value) || 0), 0);
});


Handlebars.registerHelper("length", function (arr) {
  if (!arr) return 0;
  return arr.length;
});

Hooks.on("deleteActiveEffect", async (effect, options, userId) => {
  const actor = effect.parent;
  if (!(actor instanceof Actor)) return;
  if (!shouldRunCustomEffectSync(actor, userId)) return;

  // Убираем записи из массивов
  await removeCustomEffectEntries(actor, effect);
});

