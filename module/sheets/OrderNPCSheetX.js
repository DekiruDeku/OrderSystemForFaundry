/**
 * Order | Лист NPC «стат-блок».
 *
 * Вся боевая часть врага на одном узком экране, в порядке шаблона бестиария из рулбука (с. 393):
 * ресурсы, характеристики, действия хода, атаки и способности, пассивные свойства, эффекты.
 * Атака и применение способности — один клик прямо из стат-блока.
 *
 * Наследует классический лист NPC (OrderNPCSheet → OrderPlayerSheet): окна бросков, тренировок,
 * дебаффы и правила правки остаются теми же, меняется только шаблон. Поэтому в шаблоне оставлены
 * классы, к которым привязаны обработчики базового листа: .roll-characteristic, .os-astral-toggle,
 * .apply-debuff, .effect-item, .remove-effect, .effect-level-*, поля name="data.…".
 * Инвентарь, снаряжение и биография остаются в классическом листе: кнопка «Полный лист».
 *
 * Регистрация — Order.js (init); по умолчанию для NPC его делает настройка мира npcStatBlock.
 * Шаблон: templates/sheets/NPC-sheet-x.hbs, стили: styles/order-npc-x.css.
 */
import OrderNPCSheet from "./OrderNPCSheet.js";
import { ActionEconomy as AE } from "../core/action-economy.js";
import { bestWornArmorValue } from "../core/durability.js";
import { getActorArmorDefenseBonus } from "../combat/OrderArmorDefenseBuff.js";
import { isActorCharacteristicHidden } from "../mechanics/OrderHiddenCharacteristic.js";

const SYS = "Order";
const TURN_FLAG = "npcTurn";   // { key, instant, defense }: отметки «Мгновенное» и «Защита» на текущий ход
const ROLE_FLAG = "npcRole";
const DANGER_FLAG = "npcDanger";
const HP_STEP = 5;

const CHARS = [
  ["Strength", "Сила"], ["Dexterity", "Ловкость"], ["Stamina", "Выносливость"], ["Accuracy", "Меткость"],
  ["Will", "Стойкость духа"], ["Knowledge", "Знания"], ["Charisma", "Харизма"], ["Seduction", "Обольщение"],
  ["Leadership", "Лидерство"], ["Faith", "Вера"], ["Medicine", "Медицина"], ["Magic", "Магия"], ["Stealth", "Скрытность"]
];

const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const sumMods = (l) => (Array.isArray(l) ? l.reduce((a, m) => a + (Number(m?.value) || 0), 0) : 0);
const signed = (n) => (n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : "0");
const plain = (html) => String(html ?? "").replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** Ключ текущего хода актёра: по нему сбрасываются отметки «Мгновенное» и «Защита». */
function turnKey(actor) {
  try { return AE.readState(actor)?.key ?? "free"; } catch { return "free"; }
}

function turnMarks(actor) {
  let raw = null;
  try { raw = actor.getFlag(SYS, TURN_FLAG); } catch { raw = null; }
  const key = turnKey(actor);
  const fresh = raw && raw.key === key;
  return { key, instant: fresh && !!raw.instant, defense: fresh && !!raw.defense };
}

function weaponLine(item) {
  const s = item.system ?? {};
  const parts = [];
  const dmg = num(s.Damage ?? s.damage, NaN);
  if (Number.isFinite(dmg) && dmg) parts.push(`${dmg} урона`);
  const range = s.Range ?? s.range ?? s.Distance;
  if (range !== undefined && range !== null && String(range).trim() !== "" && String(range) !== "0") parts.push(`дальность ${range}`);
  const desc = plain(s.Description ?? s.description);
  if (desc) parts.push(cut(desc, 90));
  return parts.join(". ");
}

function abilityLine(item) {
  const s = item.system ?? {};
  const parts = [];
  const cost = String(s.ActionCost ?? s.actionCost ?? "").trim();
  if (cost) parts.push(cost);
  const desc = plain(s.Description ?? s.description);
  if (desc) parts.push(cut(desc, 110));
  return parts.join(". ");
}

export default class OrderNPCSheetX extends OrderNPCSheet {
  static get defaultOptions() {
    return foundry.utils.mergeObject(super.defaultOptions, {
      // без класса «Order»: старые стили листа (Order.css) сюда не попадают
      classes: ["sheet", "actor", "osn"],
      template: "systems/Order/templates/sheets/NPC-sheet-x.hbs",
      width: 480,
      height: 720,
      resizable: true
    });
  }

  /** Классический лист подставляет общий сохранённый размер листа игрока — стат-блоку он не подходит. */
  render(force, options = {}) {
    return foundry.appv1.sheets.ActorSheet.prototype.render.call(this, force, options);
  }

  /** …и запоминает размер в тот же флаг. Стат-блок свой размер не сохраняет. */
  setPosition(position = {}) {
    return foundry.appv1.sheets.ActorSheet.prototype.setPosition.call(this, position);
  }

  getData() {
    const data = super.getData();
    const actor = this.actor;
    const sys = actor.system ?? {};
    const canEdit = !!data.osCanEdit;

    const chars = CHARS.map(([key, label]) => {
      const raw = sys[key]?.value;
      const empty = raw === "-" || raw === "" || raw === null || raw === undefined;
      const value = empty ? 0 : num(raw);
      const mod = sumMods(sys[key]?.modifiers);
      const hidden = !canEdit && isActorCharacteristicHidden(actor, key);
      return {
        key, label, raw: empty ? "-" : raw, value, mod,
        text: empty ? "—" : signed(value + mod),
        note: mod ? `${signed(value)} и ${signed(mod)} от эффектов` : "",
        hidden,
        // в режиме просмотра пустые и нулевые характеристики уходят под кнопку «все»
        minor: empty || (!value && !mod)
      };
    }).filter((c) => !c.hidden);

    let snap = null;
    try { snap = AE.snapshot(actor); } catch { snap = null; }
    const marks = turnMarks(actor);
    const pool = (key, label) => {
      const max = num(snap?.max?.[key]), left = num(snap?.left?.[key]);
      return { key, label, left, max, off: !left, count: max > 1 ? `${left}/${max}` : "", tip: left ? `${label}: доступно. Клик — потратить` : `${label}: потрачено. Клик — вернуть` };
    };
    const mark = (key, label) => ({ key, label, left: marks[key] ? 0 : 1, max: 1, off: !!marks[key], count: "", tip: marks[key] ? `${label}: потрачено. Клик — вернуть` : `${label}: доступно. Клик — отметить` });

    const items = Array.from(actor.items ?? []);
    const byName = (a, b) => String(a.name ?? "").localeCompare(String(b.name ?? ""), "ru");
    const weapons = items.filter((i) => i.type === "meleeweapon" || i.type === "rangeweapon").sort(byName)
      .map((i) => ({ id: i.id, name: i.name, img: i.img, kind: i.type === "rangeweapon" ? "Дальний бой" : "Ближний бой", line: weaponLine(i), action: "Атака" }));
    const abilities = items.filter((i) => (i.type === "Skill" && !i.system?.isPerk) || i.type === "Spell").sort(byName)
      .map((i) => ({ id: i.id, name: i.name, img: i.img, kind: i.type === "Spell" ? "Заклинание" : "Навык", line: abilityLine(i), action: "Применить" }));
    const consumables = items.filter((i) => i.type === "Consumables").sort(byName)
      .map((i) => ({ id: i.id, name: i.name, img: i.img, kind: "Расходник", line: abilityLine(i), action: "Применить" }));
    const passives = items.filter((i) => i.type === "Skill" && i.system?.isPerk).sort(byName)
      .map((i) => ({ id: i.id, name: i.name, line: cut(plain(i.system?.Description ?? i.system?.description), 140) }));

    const role = String(actor.getFlag(SYS, ROLE_FLAG) ?? "").trim();
    const dangerRaw = actor.getFlag(SYS, DANGER_FLAG);
    const danger = dangerRaw === undefined || dangerRaw === null || dangerRaw === "" ? "" : String(dangerRaw);

    data.osn = {
      chars,
      minorCount: chars.filter((c) => c.minor).length,
      showAllChars: canEdit || !!this._osnAllChars,
      armor: bestWornArmorValue(actor) + num(sys._perkBonuses?.Armor) + getActorArmorDefenseBonus(actor),
      speed: num(sys.Movement?.value) + sumMods(sys.Movement?.modifiers),
      actions: [pool("main", "Основное"), pool("bonus", "Бонусное"), mark("instant", "Мгновенное"), mark("defense", "Защита")],
      weapons, abilities, consumables, passives,
      hasAttacks: weapons.length + abilities.length + consumables.length > 0,
      role, danger,
      hpStep: HP_STEP,
      astral: !!sys.AstralHealth?.active
    };
    return data;
  }

  activateListeners(html) {
    super.activateListeners(html);
    const root = html?.[0] ?? html;
    const app = this.element?.[0];
    // цвет игрока: выбранное и активное — в нём, как на листе бойца и в HUD
    try { app?.style.setProperty("--osn-acc", String(game.user?.color ?? "#3fb7ff")); } catch { /* */ }
    if (!(root instanceof HTMLElement)) return;

    root.addEventListener("click", (ev) => {
      const el = ev.target.closest?.("[data-osn]");
      if (!el || !root.contains(el)) return;
      const act = el.dataset.osn;
      if (act === "use") { ev.preventDefault(); this._osnUse(el.dataset.itemId); }
      else if (act === "open") { ev.preventDefault(); this.actor.items.get(el.dataset.itemId)?.sheet?.render(true); }
      else if (act === "hp") { ev.preventDefault(); this._osnStepHp(num(el.dataset.step) * (ev.shiftKey ? 1 : HP_STEP)); }
      else if (act === "action") { ev.preventDefault(); this._osnToggleAction(el.dataset.key); }
      else if (act === "chars") { ev.preventDefault(); this._osnAllChars = !this._osnAllChars; this.render(false); }
      else if (act === "full") { ev.preventDefault(); this._osnOpenFull(); }
    });
    // ПКМ по строке атаки или способности — её лист
    root.addEventListener("contextmenu", (ev) => {
      const row = ev.target.closest?.("[data-osn-row]");
      if (!row) return;
      ev.preventDefault();
      this.actor.items.get(row.dataset.itemId)?.sheet?.render(true);
    });
  }

  /** Атака или применение: тот же общий запуск предмета, что у HUD и хотбара. */
  async _osnUse(itemId) {
    const item = this.actor.items.get(itemId);
    if (!item) return;
    if (!this.actor.isOwner) return ui.notifications?.warn?.("Применять может только владелец.");
    const use = game.Order?.macros?.useItem;
    if (typeof use !== "function") { item.sheet?.render(true); return; }
    try { await use(item.uuid); } catch (err) { console.error("Order | NPC stat block | use failed", err); }
  }

  /** ХП шагом: идёт обычным обновлением, поэтому попадает в журнал ХП и отменяется оттуда. */
  async _osnStepHp(delta) {
    if (!delta || !this.actor.isOwner) return;
    const hp = this.actor.system?.Health ?? {};
    const max = num(hp.max);
    const next = Math.max(0, max > 0 ? Math.min(max, num(hp.value) + delta) : num(hp.value) + delta);
    if (next === num(hp.value)) return;
    await this.actor.update({ "system.Health.value": next }, { orderHp: { label: "Лист NPC", note: delta < 0 ? "снято вручную" : "возвращено вручную" } });
  }

  async _osnToggleAction(key) {
    const actor = this.actor;
    if (!actor.isOwner) return;
    if (key === "main" || key === "bonus") {
      let snap = null;
      try { snap = AE.snapshot(actor); } catch { snap = null; }
      if (!snap) return;
      if (num(snap.left?.[key]) > 0) await AE.spend(actor, { [key]: 1 });
      else if (num(snap.restorable?.[key] ?? snap.spent?.[key]) > 0) await AE.restore(actor, key, 1);
      else if (num(snap.max?.[key]) === 0) ui.notifications?.info?.("Этого действия сейчас нет: проверьте Оглушение.");
      return;
    }
    if (key !== "instant" && key !== "defense") return;
    const m = turnMarks(actor);
    await actor.setFlag(SYS, TURN_FLAG, { key: m.key, instant: key === "instant" ? !m.instant : m.instant, defense: key === "defense" ? !m.defense : m.defense });
  }

  /** Классический лист того же NPC: инвентарь, снаряжение, биография. */
  _osnOpenFull() {
    try {
      this._osnFull = this._osnFull?.rendered ? this._osnFull : new OrderNPCSheet(this.actor);
      this._osnFull.render(true);
    } catch (err) {
      console.error("Order | NPC stat block | full sheet failed", err);
    }
  }
}
