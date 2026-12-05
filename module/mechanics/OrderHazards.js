/**
 * Order | Опасности среды: падение и вода (рулбук, с. 403–404). Запускает ГМ из Пульта
 * (apps/OrderGmConsole.js), игрок получает запрос и бросает сам.
 *
 * Падение
 * -------
 *  - До 3 м без последствий. Выше: сложность 10 + метры сверх 3, урон 10 × метры сверх 3.
 *  - «Сгруппироваться» — бросок Ловкости. Успех: половина урона. 20 на кубике: урона нет.
 *    1 на кубике: урон вдвое. Провал: ещё и очки травмы конечности, по одному за каждые 5 м.
 *  - Броня учитывается: вычитается из урона после множителя.
 *  - Вместо броска боец может спасаться заклинанием или гаджетом — тогда исход решает ГМ.
 *
 * Вода
 * ----
 *  - Воздуха хватает на Стойкость духа / 2 + Выносливость / 2 + 3 хода (половины вниз).
 *  - Счётчик убывает в конце хода бойца (хук orderTurnEnd из documents/OrderCombat.js) или
 *    кнопкой «Ход прошёл» в Пульте. Урон под водой обнуляет его сразу.
 *  - Воздух кончился: в конце следующего хода 30 урона сквозь броню и по очку Страха, «Опутан»
 *    и Ослепления; дальше каждый ход урон на 10 больше и ещё очко Страха.
 *
 * Как устроено
 * ------------
 *  - Всё считает и применяет клиент активного ГМа. Игрок присылает только свой бросок.
 *  - Запрос игроку — карточка ui/OrderPrompt.js, транспорт core/socket.js (шина itemBus).
 *  - Урон идёт с подписью для журнала ХП и квитанцией на карточке в чате (core/hp-ledger.js).
 *  - Вода хранится во флаге актёра flags.Order.underwater { max, left, over } и видна значком
 *    «Под водой» на токене.
 */
import { registerGMHandler, sendToGM } from "../core/socket.js";
import { hpContext } from "../core/hp-ledger.js";
import { keptD20Results } from "../core/dice.js";
import { bestWornArmorValue, isArmorWorn } from "../core/durability.js";
import { getActorArmorDefenseBonus } from "../combat/OrderArmorDefenseBuff.js";
import { getActorCharacteristicTotal } from "./OrderDamageFormula.js";
import { promptCard } from "../ui/OrderPrompt.js";
import { OrderSfx } from "../ui/OrderSfx.js";

const SYS = "Order";
const BUS = "itemBus";
const WATER = "underwater";
const MARK = "hazardMark";
const T_ASK = "HAZARD_FALL_ASK", T_ROLL = "HAZARD_FALL_ROLL", T_SKIP = "HAZARD_FALL_SKIP", T_TURN = "HAZARD_TURN_END";
export const FALL_FREE_METRES = 3;

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const sfx = (n) => { try { OrderSfx.play(n); } catch { /* звук не ломает механику */ } };
const isExecutor = () => { try { return !!game.users.activeGM?.isSelf; } catch { return !!game.user?.isGM; } };
const signed = (n) => (n < 0 ? `- ${Math.abs(n)}` : `+ ${n}`);
const turnsWord = (n) => { const a = Math.abs(n) % 100, b = a % 10; return a > 10 && a < 20 ? "ходов" : b === 1 ? "ход" : b >= 2 && b <= 4 ? "хода" : "ходов"; };
const ownerUser = (actor) => { try { return game.users.find((u) => u.active && !u.isGM && actor.testUserPermission(u, "OWNER")) ?? null; } catch { return null; } };
const tokenOf = (actor) => actor?.token?.object ?? actor?.getActiveTokens?.()?.[0] ?? null;

/** Броня бойца так же, как её считает урон от атак: лучшая надетая, перки и временные бонусы. */
export function armorOf(actor) {
  const buff = num(getActorArmorDefenseBonus(actor));
  const worn = Array.from(actor?.items ?? []).some(isArmorWorn);
  return worn ? bestWornArmorValue(actor) + num(actor?.system?._perkBonuses?.Armor) + buff : buff;
}

function floatText(actor, text, fill = "#ffffff") {
  try {
    const token = tokenOf(actor);
    if (token) canvas.interface.createScrollingText(token.center, text, { fontSize: 30, fill, stroke: "#000000", strokeThickness: 4, jitter: 0.4 });
  } catch { /* подпись над токеном не обязательна */ }
}

/** Списать урон среды. Сообщение message получит квитанцию с отменой. */
async function applyDamage(actor, amount, { label, note, message = null } = {}) {
  const dmg = Math.max(0, Math.round(num(amount)));
  if (!dmg) return 0;
  const cur = num(actor.system?.Health?.value);
  await actor.update({ "system.Health.value": Math.max(0, cur - dmg) }, { ...hpContext({ label, note, msg: message?.id ?? null }), orderHazard: true });
  floatText(actor, `-${dmg}`, "#ff3b3b");
  return dmg;
}

async function addDebuff(actor, key, points) {
  if (!(points > 0) || typeof actor?._addDebuff !== "function") return;
  try { await actor._addDebuff(key, points); } catch (err) { console.warn("Order | hazards | debuff failed", key, err); }
}

/* ====================================================================== падение */

/**
 * Расчёт падения.
 * @param {number} metres
 * @param {{dcMod?: number, dmgMod?: number}} [mods] поправки ГМа: мягкое приземление, зацепился
 */
export function fallMath(metres, { dcMod = 0, dmgMod = 0 } = {}) {
  const h = Math.max(0, Math.round(num(metres)));
  const over = Math.max(0, h - FALL_FREE_METRES);
  return { h, over, dc: Math.max(0, 10 + over + Math.round(num(dcMod))), dmg: Math.max(0, 10 * over + Math.round(num(dmgMod))), trauma: Math.floor(h / 5) };
}

/**
 * Исход «Сгруппироваться».
 * @returns {{kind: "crit"|"ok"|"fail"|"critfail", base: number, final: number, trauma: number}}
 */
export function fallOutcome(calc, { die, total, armor = 0 }) {
  const a = Math.max(0, num(armor));
  if (die === 20) return { kind: "crit", base: 0, final: 0, trauma: 0 };
  if (die === 1) { const base = calc.dmg * 2; return { kind: "critfail", base, final: Math.max(0, base - a), trauma: calc.trauma }; }
  if (total >= calc.dc) { const base = Math.ceil(calc.dmg / 2); return { kind: "ok", base, final: Math.max(0, base - a), trauma: 0 }; }
  return { kind: "fail", base: calc.dmg, final: Math.max(0, calc.dmg - a), trauma: calc.trauma };
}

/** @type {Map<string, {tokenId: string, scene: string|null, calc: object}>} запросы, которые ждут броска (на клиенте ГМа) */
const pendingFalls = new Map();

/**
 * ГМ отправляет падение выбранным токенам.
 * @param {Token[]} tokens
 * @param {number} metres
 * @param {{dcMod?: number, dmgMod?: number}} [mods]
 * @returns {Promise<number>} сколько запросов ушло
 */
export async function sendFall(tokens, metres, mods = {}) {
  if (!game.user?.isGM) return 0;
  const calc = fallMath(metres, mods);
  const list = (tokens ?? []).filter((t) => t?.actor);
  if (!list.length) { ui.notifications?.warn?.("Падение: выдели на сцене тех, кто падает."); return 0; }
  if (!calc.over) { ui.notifications?.info?.(`Падение с ${calc.h} м обходится без последствий: до ${FALL_FREE_METRES} м урона нет.`); return 0; }
  await ChatMessage.create({
    speaker: { alias: "Падение" },
    content: `<p><strong>${list.map((t) => esc(t.name)).join(", ")}</strong>: падение с ${calc.h} м. Сложность ${calc.dc}, урон ${calc.dmg}${calc.trauma ? `, при провале травма конечности +${calc.trauma}` : ""}.</p>`,
    style: CONST.CHAT_MESSAGE_STYLES.OTHER
  });
  for (const t of list) {
    const id = foundry.utils.randomID(12);
    pendingFalls.set(id, { tokenId: t.id, scene: canvas.scene?.id ?? null, calc });
    const data = { type: T_ASK, id, gm: game.user.id, actor: t.actor.uuid, name: t.name, h: calc.h, dc: calc.dc, dmg: calc.dmg, trauma: calc.trauma, armor: armorOf(t.actor) };
    const user = ownerUser(t.actor);
    if (user && user.id !== game.user.id) {
      const sent = await sendToGM(BUS, data, { targetUserId: user.id }).catch(() => false);
      if (!sent) showFallAsk(data);
    } else showFallAsk(data);
  }
  sfx("attackAlarm");
  return list.length;
}

function showFallAsk(p) {
  let actor = null;
  try { actor = fromUuidSync(p.actor); } catch { actor = null; }
  if (!actor?.isOwner) return;
  const answer = async (payload) => {
    // исход считает тот ГМ, который отправил падение
    if (game.user.id === p.gm) await onBus(payload);
    else {
      const sent = await sendToGM(BUS, payload, { targetUserId: p.gm ?? null }).catch(() => false);
      if (!sent) ui.notifications?.warn?.("ГМ не в сети: исход падения применить некому.");
    }
  };
  promptCard({
    id: `fall:${p.id}`,
    title: "Падение",
    who: p.name,
    tone: "red",
    ms: 0,
    html: `<b>${esc(p.name)}</b> падает с ${num(p.h)} м. Сложность <b>${num(p.dc)}</b>. Урон <b>${num(p.dmg)}</b>, броня ${num(p.armor)}.`,
    note: `Сгруппироваться — бросок Ловкости. Успех: половина урона. 20 на кубике: урона нет. 1 на кубике: урон вдвое.${num(p.trauma) ? ` Провал: травма конечности +${num(p.trauma)}.` : ""}`,
    buttons: [
      {
        label: "Сгруппироваться", primary: true,
        action: async () => {
          const bonus = num(getActorCharacteristicTotal(actor, "Dexterity"));
          const roll = await new Roll(`1d20 ${signed(bonus)}`).evaluate();
          await roll.toMessage({ speaker: ChatMessage.getSpeaker({ actor }), flavor: `<strong>Сгруппироваться</strong>: Ловкость против ${num(p.dc)}` });
          await answer({ type: T_ROLL, id: p.id, die: keptD20Results(roll)[0] ?? (num(roll.total) - bonus), total: num(roll.total) });
        }
      },
      { label: "Заклинание или гаджет", action: () => answer({ type: T_SKIP, id: p.id }) }
    ]
  });
}

async function resolveFall(p) {
  const req = pendingFalls.get(p.id);
  if (!req) return;
  pendingFalls.delete(p.id);
  const token = canvas.scene?.id === req.scene || !req.scene ? canvas.tokens?.get(req.tokenId) : null;
  const actor = token?.actor;
  if (!actor) return;
  const name = token.name;
  if (p.type === T_SKIP) {
    await ChatMessage.create({ speaker: { alias: "Падение" }, content: `<p><strong>${esc(name)}</strong> спасается заклинанием или гаджетом. Исход падения с ${req.calc.h} м решает ГМ.</p>`, style: CONST.CHAT_MESSAGE_STYLES.OTHER });
    return;
  }
  const armor = armorOf(actor);
  const out = fallOutcome(req.calc, { die: num(p.die), total: num(p.total), armor });
  const head = `<strong>${esc(name)}</strong>, падение с ${req.calc.h} м: на кубике ${num(p.die)}, итог ${num(p.total)} против ${req.calc.dc}.`;
  const tail = out.final > 0 ? ` Урон ${out.base}, броня ${armor}: в ХП уходит <strong>${out.final}</strong>.` : out.base > 0 ? ` Урон ${out.base} гасит броня ${armor}.` : "";
  const text = {
    crit: " Критический успех: урона нет.",
    ok: " Сгруппировался: половина урона.",
    fail: " Не вышло: полный урон.",
    critfail: " Критический провал: урон вдвое."
  }[out.kind];
  const trauma = out.trauma ? ` Травма конечности: +${out.trauma}.` : "";
  const message = await ChatMessage.create({ speaker: { alias: "Падение" }, content: `<p>${head}${text}${tail}${trauma}</p>`, style: CONST.CHAT_MESSAGE_STYLES.OTHER });
  const note = `${req.calc.h} м, урон ${out.base}${armor ? `, броня ${armor}` : ""}${out.kind === "ok" ? ", половина" : out.kind === "critfail" ? ", вдвое" : ""}`;
  await applyDamage(actor, out.final, { label: "Падение", note, message });
  await addDebuff(actor, "Trauma", out.trauma);
  sfx(out.kind === "crit" || out.kind === "ok" ? "confirm" : "failThud");
}

/* ====================================================================== вода */

/** На сколько ходов бойцу хватает воздуха. */
export function airTurns(actor) {
  return Math.max(0, Math.floor(num(getActorCharacteristicTotal(actor, "Will")) / 2) + Math.floor(num(getActorCharacteristicTotal(actor, "Stamina")) / 2) + 3);
}

/** Состояние бойца под водой или null. */
export function waterState(actor) {
  try { const s = actor?.getFlag?.(SYS, WATER); return s && typeof s === "object" ? { max: num(s.max), left: num(s.left), over: num(s.over) } : null; } catch { return null; }
}

/** Урон удушья на очередном ходу без воздуха (over = 1 — первый такой ход). */
export const suffocationDamage = (over) => 30 + Math.max(0, num(over) - 1) * 10;

async function setWaterMark(actor, state) {
  try {
    const old = actor.effects?.filter?.((e) => e.getFlag?.(SYS, MARK) === "water") ?? [];
    const name = !state ? "" : state.left > 0 ? `Под водой: воздух ${state.left} из ${state.max}` : "Под водой: задыхается";
    if (!state) { if (old.length) await actor.deleteEmbeddedDocuments("ActiveEffect", old.map((e) => e.id)); return; }
    const description = state.left > 0 ? `Воздуха на ${state.left} ${turnsWord(state.left)}. Урон под водой обнуляет счётчик.` : "Воздух кончился: в конце каждого хода урон сквозь броню.";
    if (old[0]) { await old[0].update({ name, description }); return; }
    await actor.createEmbeddedDocuments("ActiveEffect", [{
      name, img: "icons/svg/waterfall.svg", description,
      showIcon: CONST.ACTIVE_EFFECT_SHOW_ICON?.ALWAYS ?? 2,
      flags: { [SYS]: { [MARK]: "water" } }
    }]);
  } catch (err) {
    console.warn("Order | hazards | water mark failed", err);
  }
}

/** ГМ: боец уходит под воду. */
export async function dive(actor) {
  if (!game.user?.isGM || !actor || waterState(actor)) return null;
  const max = airTurns(actor);
  const state = { max, left: max, over: 0 };
  await actor.setFlag(SYS, WATER, state);
  await setWaterMark(actor, state);
  await ChatMessage.create({ speaker: { alias: "Вода" }, content: `<p><strong>${esc(tokenOf(actor)?.name ?? actor.name)}</strong> под водой. Воздуха на ${max} ${turnsWord(max)}.</p>`, style: CONST.CHAT_MESSAGE_STYLES.OTHER });
  floatText(actor, `воздух ${max}`, "#8ab9ff");
  return state;
}

/** ГМ: боец всплыл, счётчик снят. */
export async function surface(actor) {
  if (!game.user?.isGM || !actor || !waterState(actor)) return false;
  await actor.unsetFlag(SYS, WATER);
  await setWaterMark(actor, null);
  await ChatMessage.create({ speaker: { alias: "Вода" }, content: `<p><strong>${esc(tokenOf(actor)?.name ?? actor.name)}</strong> всплывает. Счётчик воздуха снят.</p>`, style: CONST.CHAT_MESSAGE_STYLES.OTHER });
  return true;
}

/**
 * ГМ: у бойца под водой прошёл ход. Воздух убывает; когда его нет — удушье.
 * @returns {Promise<{left: number, over: number, damage: number}|null>}
 */
export async function waterTurn(actor) {
  if (!game.user?.isGM || !actor) return null;
  const s = waterState(actor);
  if (!s) return null;
  const name = tokenOf(actor)?.name ?? actor.name;
  if (s.left > 0) {
    const next = { ...s, left: s.left - 1 };
    await actor.setFlag(SYS, WATER, next);
    await setWaterMark(actor, next);
    floatText(actor, next.left > 0 ? `воздух ${next.left}` : "воздух кончился", "#8ab9ff");
    if (!next.left) await ChatMessage.create({ speaker: { alias: "Вода" }, content: `<p><strong>${esc(name)}</strong>: воздух кончился. Со следующего хода задыхается.</p>`, style: CONST.CHAT_MESSAGE_STYLES.OTHER });
    return { left: next.left, over: 0, damage: 0 };
  }
  const over = s.over + 1;
  const damage = suffocationDamage(over);
  await actor.setFlag(SYS, WATER, { ...s, over });
  const message = await ChatMessage.create({
    speaker: { alias: "Вода" },
    content: `<p><strong>${esc(name)}</strong> задыхается: <strong>${damage}</strong> урона сквозь броню. ${over === 1 ? "По очку Страха, «Опутан» и Ослепления." : "Ещё очко Страха."}</p>`,
    style: CONST.CHAT_MESSAGE_STYLES.OTHER
  });
  await applyDamage(actor, damage, { label: "Удушье", note: `ход ${over} без воздуха, сквозь броню`, message });
  await addDebuff(actor, "Fear", 1);
  if (over === 1) { await addDebuff(actor, "Captured", 1); await addDebuff(actor, "Blinded", 1); }
  sfx("failThud");
  return { left: 0, over, damage };
}

/** Урон под водой: боец сбивает дыхание, счётчик обнуляется. */
async function breakBreath(actor) {
  const s = waterState(actor);
  if (!s || s.left <= 0) return;
  const next = { ...s, left: 0 };
  await actor.setFlag(SYS, WATER, next);
  await setWaterMark(actor, next);
  await ChatMessage.create({ speaker: { alias: "Вода" }, content: `<p><strong>${esc(tokenOf(actor)?.name ?? actor.name)}</strong> получает урон под водой и сбивает дыхание. Со следующего хода задыхается.</p>`, style: CONST.CHAT_MESSAGE_STYLES.OTHER });
}

/* ====================================================================== шина и регистрация */

async function onBus(payload) {
  if (!payload?.type) return;
  if (payload.type === T_ASK) { showFallAsk(payload); return; }
  if (payload.type === T_ROLL || payload.type === T_SKIP) { await resolveFall(payload); return; }
  if (!isExecutor()) return;
  if (payload.type === T_TURN) {
    let actor = null;
    try { actor = fromUuidSync(payload.actor); } catch { actor = null; }
    if (actor) await waterTurn(actor);
  }
}

let registered = false;

/** Вызывается из init системы: счётчик воздуха в конце хода и при уроне, API game.Order.hazards. */
export function registerOrderHazards() {
  if (registered) return;
  registered = true;

  // конец хода бойца (documents/OrderCombat.js): считает клиент активного ГМа
  Hooks.on("orderTurnEnd", (_combat, combatant) => {
    try {
      const actor = combatant?.actor;
      if (!actor || !waterState(actor)) return;
      if (isExecutor()) waterTurn(actor).catch((err) => console.warn("Order | hazards | water turn", err));
      else sendToGM(BUS, { type: T_TURN, actor: actor.uuid }).catch(() => null);
    } catch (err) {
      console.warn("Order | hazards | turn end", err);
    }
  });

  // ХП упали, пока боец под водой: дыхание сбито. Собственный урон удушья не считается.
  // Прежнее значение ХП помним сами: в хуке updateActor его уже нет.
  const knownHp = new Map();
  Hooks.on("updateActor", (actor, changed, options) => {
    try {
      if (!isExecutor()) return;
      const key = actor.uuid ?? actor.id;
      const state = waterState(actor);
      const cur = num(actor.system?.Health?.value);
      if (!state) { knownHp.delete(key); return; }
      const prev = knownHp.get(key);
      knownHp.set(key, cur);
      if (prev === undefined || options?.orderHazard || options?.orderHp?.undo) return;
      if (foundry.utils.getProperty(changed ?? {}, "system.Health.value") === undefined) return;
      if (cur < prev) breakBreath(actor).catch((err) => console.warn("Order | hazards | breath", err));
    } catch (err) {
      console.warn("Order | hazards | hp watch", err);
    }
  });

  game.Order = game.Order || {};
  game.Order.hazards = { fallMath, fallOutcome, sendFall, airTurns, waterState, dive, surface, waterTurn, armorOf };
}

/** Вызывается из ready системы на каждом клиенте: запросы и ответы падения, конец хода от игрока. */
export function registerOrderHazardsBus() {
  registerGMHandler(BUS, onBus);
}
