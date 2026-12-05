/**
 * Order | Экономика действий хода.
 *
 * Что считает модуль
 * ------------------
 * Пулы действий бойца на текущий ход:
 *  - Основное и Бонусное (Спешка: 1 Основное → ещё 1 Бонусное);
 *  - особые действия от мастерства характеристик (рулбук, «Перки мастерства»):
 *      Ловкость 7/10  → 1/2 «Ловких бонусных»: Отход на 1 кл. или 1 атака одноручным холодным;
 *                       при 10 два Ловких можно обменять на «Сверхскоростное» (3+Ловкость кл., преимущество
 *                       на первую атаку, перезарядка 3 хода);
 *      Меткость 7/10  → 1/2 «Метких бонусных»: Смена оружия или 1 патрон из одноручного дальнобойного;
 *                       при 10 два Метких → «Сверхточное» (1 атака на макс. дистанции, перезарядка 3 хода);
 *      Магия 7        → «Магическая защита» (только заклинание за 1 Защиту) — пассивно, не тратится здесь;
 *      Магия 10       → «Магическое бонусное» (заклинание за 1 Бонусное); Бонусное + Магическое бонусное →
 *                       «Магическое основное» (заклинание за 1 Основное);
 *      Скрытность 10  → «Скрытое бонусное»: попытка скрыться или скрытое перемещение в скрытности.
 *  - Оглушение: 1 — минус 1 Бонусное, 2 — минус Основное, 3 — действий нет совсем.
 *
 * Где хранится
 * ------------
 * flags.Order.actionState = { combat, key, spent{пул}, gained{пул}, move{cells, free, paid[], over}, cd{}, adv }.
 * Максимумы не хранятся: их всегда считают из характеристик и Оглушения, поэтому смена Оглушения
 * или характеристики сразу меняет доступные действия без записей в базу.
 * Старые флаги HUD (othMainAction / othBonusAction) читаются один раз, пока нового флага нет.
 *
 * Кто пишет
 * ---------
 *  - трату — клиент того, кто применяет навык, заклинание, атаку или двигает токен (он владелец);
 *  - сброс в начале хода — ровно один клиент (shouldPersistActorSideEffects: активный GM, иначе владелец);
 *  - записи одного актёра идут строго по очереди (локальная очередь промисов).
 *
 * Трата идёт только в начатом бою, где у актёра есть участник боя. Вне боя диалоги не показывают выбор,
 * а HUD позволяет отмечать действия руками, как раньше.
 */
import { shouldPersistActorSideEffects } from "./side-effects.js";
import { buildSkillDeliveryPipeline } from "../mechanics/OrderDeliveryPipeline.js";

const SYS = "Order";
const FLAG = "actionState";
const LEGACY_MAIN = "othMainAction";
const LEGACY_BONUS = "othBonusAction";
const STATE_VERSION = 1;
const COOLDOWN_TURNS = 3;
const MOVE_METHODS = new Set(["dragging", "keyboard", "hud", "undo"]);

/** Описание пулов. kind: core — обычные, extra — от мастерства, made — получены обменом. */
export const POOLS = Object.freeze({
  main: { key: "main", label: "Основное", full: "Основное действие", kind: "core" },
  bonus: { key: "bonus", label: "Бонусное", full: "Бонусное действие", kind: "core" },
  agile: { key: "agile", label: "Ловкое", full: "Ловкое бонусное действие", kind: "extra", char: "Dexterity", charLabel: "Ловкость" },
  precise: { key: "precise", label: "Меткое", full: "Меткое бонусное действие", kind: "extra", char: "Accuracy", charLabel: "Меткость" },
  arcane: { key: "arcane", label: "Магическое", full: "Магическое бонусное действие", kind: "extra", char: "Magic", charLabel: "Магия" },
  shadow: { key: "shadow", label: "Скрытое", full: "Скрытое бонусное действие", kind: "extra", char: "Stealth", charLabel: "Скрытность" },
  arcaneMain: { key: "arcaneMain", label: "Маг. основное", full: "Магическое основное действие", kind: "made" },
  hyperShot: { key: "hyperShot", label: "Сверхточное", full: "Сверхточное бонусное действие", kind: "made" }
});
export const POOL_KEYS = Object.freeze(Object.keys(POOLS));
const CD_KEYS = ["hyperSpeed", "hyperShot"];
const GAIN_KEYS = ["bonus", "arcaneMain", "hyperShot"];

/** Обмены, которые игрок запускает сам (кнопкой в HUD или в составе плана оплаты). */
export const CONVERSIONS = Object.freeze({
  haste: { key: "haste", label: "Спешка", hint: "1 Основное → ещё 1 Бонусное на этот ход" },
  hyperSpeed: { key: "hyperSpeed", label: "Сверхскорость", hint: "2 Ловких → перемещение на 3+Ловкость кл. без реакций и преимущество на первую атаку. Перезарядка 3 хода" },
  hyperShot: { key: "hyperShot", label: "Сверхточность", hint: "2 Метких → 1 атака на максимальную дистанцию (она считается эффективной). Перезарядка 3 хода" },
  arcaneMain: { key: "arcaneMain", label: "Маг. основное", hint: "Бонусное + Магическое бонусное → Магическое основное (только заклинание за 1 Основное)" }
});

/* ------------------------------------------------------------------ утилиты */
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const sumMods = (l) => (Array.isArray(l) ? l.reduce((a, m) => a + (Number(m?.value) || 0), 0) : 0);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const lc = (s) => String(s ?? "").toLocaleLowerCase("ru-RU").replace(/ё/g, "е");
const zeroPools = () => Object.fromEntries(POOL_KEYS.map((k) => [k, 0]));
const plural = (n, one, few, many) => {
  const v = Math.abs(n) % 100, d = v % 10;
  if (v > 10 && v < 20) return many;
  if (d === 1) return one;
  if (d >= 2 && d <= 4) return few;
  return many;
};
const warn = (msg) => { try { ui.notifications?.warn?.(msg); } catch { /* нет UI (тесты) */ } };
const info = (msg) => { try { ui.notifications?.info?.(msg); } catch { /* нет UI (тесты) */ } };
const setting = (key, fallback = true) => {
  try { return game.settings.get(SYS, key); } catch { return fallback; }
};

/* ------------------------------------------------------------------ разбор стоимости */

/** Слово действия: «основное», «осн.», «бонусных», «бон.», «мгновенное», «защита». */
const ACT_RE = /(?:(\d+)\s*)?(?<![а-я])(основн[а-я]*|осн(?:\.|(?![а-я]))|бонус[а-я]*|бон(?:\.|(?![а-я]))|мгновенн[а-я]*|защит[а-я]*)/gu;
const kindOf = (w) => (w.startsWith("осн") ? "main" : w.startsWith("бон") ? "bonus" : w.startsWith("мгнов") ? "instant" : "defense");
const ACTION_AHEAD = String.raw`(?=\s*(?:\(?опц|\d|основн|осн\.|бонус|бон\.|мгновенн|защит))`;
const SPLIT_AND = new RegExp(String.raw`\s+и\s+${ACTION_AHEAD}`, "u");
const SPLIT_SLASH = new RegExp(String.raw`\/${ACTION_AHEAD}`, "u");
const TIME_ONLY_LABEL = /^(?:в\s+)?(?:час|минут[ау]?|ход|раунд)$/u;

function labelOf(clause) {
  let t = clause
    .replace(ACT_RE, " ")
    .replace(/действи[а-я]*/gu, " ")
    .replace(/\(?\s*опционально\s*\)?/gu, " ")
    .replace(/[+()"«»]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  t = t.replace(/^[/\-–—:]+\s*/u, "").replace(/^на\s+/u, "").trim();
  if (TIME_ONLY_LABEL.test(t)) return "";
  return t;
}

/**
 * Разобрать строку «Стоимость действия» из предмета в варианты оплаты.
 * Каждый вариант: { main, bonus, instant, defense, extra:{main, bonus}, label }.
 *  - «или», «,», «;» дают отдельные варианты (создание / поддержание и т.п.);
 *  - «+» складывает части одного варианта, часть с «опционально» уходит в extra;
 *  - время («10 минут», «час») и пустые строки вариантов не дают.
 * @param {string} raw
 * @returns {{raw: string, options: object[], empty: boolean}}
 */
export function parseActionCost(raw) {
  let s = lc(raw).replace(/[  ]/gu, " ").replace(/\s+/gu, " ").trim();
  if (!s || /^[∅\-–—]$/u.test(s)) return { raw: String(raw ?? ""), options: [], empty: true };
  s = s.replace(/и\s*\/\s*или/gu, " и ");
  const clauses = [];
  for (const a of s.split(/[;,]|\sили\s/u)) {
    for (const b of a.split(SPLIT_AND)) {
      for (const c of b.split(SPLIT_SLASH)) clauses.push(c.trim());
    }
  }
  const options = [];
  const seen = new Set();
  for (const clause of clauses) {
    if (!clause) continue;
    const o = { main: 0, bonus: 0, instant: 0, defense: 0, extra: { main: 0, bonus: 0 }, label: "" };
    let any = false;
    for (const part of clause.split("+")) {
      const optional = /опцион/u.test(part);
      for (const m of part.matchAll(ACT_RE)) {
        const n = m[1] ? Math.max(1, Math.min(9, parseInt(m[1], 10) || 1)) : 1;
        const kind = kindOf(m[2]);
        if (optional && (kind === "main" || kind === "bonus")) o.extra[kind] += n;
        else o[kind] += n;
        any = true;
      }
    }
    if (!any) continue;
    o.label = labelOf(clause);
    const sig = `${o.main}|${o.bonus}|${o.instant}|${o.defense}|${o.extra.main}|${o.extra.bonus}|${o.label}`;
    if (seen.has(sig)) continue;
    seen.add(sig);
    options.push(o);
  }
  return { raw: String(raw ?? ""), options, empty: false };
}

/** «Основное», «2 бонусных», «Основное + Бонусное». */
export function costLabel({ main = 0, bonus = 0 } = {}) {
  const parts = [];
  if (main) parts.push(main === 1 ? "Основное" : `${main} ${plural(main, "основное", "основных", "основных")}`);
  if (bonus) parts.push(bonus === 1 ? "Бонусное" : `${bonus} ${plural(bonus, "бонусное", "бонусных", "бонусных")}`);
  return parts.join(" + ") || "Без действий";
}

/* ------------------------------------------------------------------ бой и состояние */
const sameActor = (a, b) => !!a && !!b && (a === b || (!!a.uuid && a.uuid === b.uuid));

/**
 * Начатый бой, где у актёра есть участник. Сначала активный бой сцены, затем остальные.
 * @returns {{combat: Combat, combatant: Combatant, isTurn: boolean}|null}
 */
export function combatContext(actor) {
  if (!actor) return null;
  let list = [];
  try { list = [game.combat, ...(game.combats?.contents ?? [])].filter(Boolean); } catch { return null; }
  for (const c of list) {
    if (!c?.started) continue;
    const cb = c.combatants?.find?.((x) => sameActor(x.actor, actor));
    if (cb) return { combat: c, combatant: cb, isTurn: c.combatant?.id === cb.id };
  }
  return null;
}

/** Стадия Оглушения 0–3 (как в HUD: включённый эффект с flags.Order.debuffKey = "Stunned"). */
export function stunLevel(actor) {
  try {
    const ef = Array.from(actor?.effects ?? []).find((e) => e?.getFlag?.(SYS, "debuffKey") === "Stunned" && e?.disabled !== true && e?.isSuppressed !== true);
    const s = num(ef?.getFlag?.(SYS, "stateKey"));
    return s >= 1 && s <= 3 ? s : 0;
  } catch { return 0; }
}

function blank(combatId = null, key = null) {
  return {
    v: STATE_VERSION, combat: combatId, key,
    spent: zeroPools(),
    locked: zeroPools(), // потрачено обменами: кнопкой не возвращается
    gained: Object.fromEntries(GAIN_KEYS.map((k) => [k, 0])),
    move: { cells: 0, free: 0, paid: [], over: 0 },
    cd: Object.fromEntries(CD_KEYS.map((k) => [k, 0])),
    adv: 0
  };
}

function normalize(raw) {
  const st = blank(raw?.combat ?? null, raw?.key ?? null);
  for (const k of POOL_KEYS) st.spent[k] = Math.max(0, Math.trunc(num(raw?.spent?.[k])));
  for (const k of POOL_KEYS) st.locked[k] = Math.min(st.spent[k], Math.max(0, Math.trunc(num(raw?.locked?.[k]))));
  for (const k of GAIN_KEYS) st.gained[k] = Math.max(0, Math.trunc(num(raw?.gained?.[k])));
  for (const k of CD_KEYS) st.cd[k] = Math.max(0, Math.trunc(num(raw?.cd?.[k])));
  st.move.cells = Math.max(0, num(raw?.move?.cells));
  st.move.free = Math.max(0, num(raw?.move?.free));
  st.move.paid = Array.isArray(raw?.move?.paid) ? raw.move.paid.filter((p) => POOL_KEYS.includes(p)).slice(0, 20) : [];
  st.move.over = Math.max(0, num(raw?.move?.over));
  st.adv = raw?.adv ? 1 : 0;
  return st;
}

function getFlagSafe(actor, key) {
  try { return actor?.getFlag?.(SYS, key); } catch { return undefined; }
}

/** Текущее состояние (копия). Новый бой → чистое состояние; старые флаги HUD → один раз переносятся. */
export function readState(actor) {
  const ctx = combatContext(actor);
  const raw = getFlagSafe(actor, FLAG);
  if (raw && typeof raw === "object") {
    const st = normalize(raw);
    if (ctx && st.combat && st.combat !== ctx.combat.id) return blank(ctx.combat.id);
    if (!ctx && st.combat) return blank(); // бой закончился: вне боя всё снова доступно
    return st;
  }
  const st = blank(ctx?.combat?.id ?? null);
  if (getFlagSafe(actor, LEGACY_MAIN) === false) st.spent.main = 1;
  if (getFlagSafe(actor, LEGACY_BONUS) === false) st.spent.bonus = 1;
  return st;
}

const charValue = (actor, key) => num(actor?.system?.[key]?.value);
const tier = (v) => (v >= 10 ? 2 : v >= 7 ? 1 : 0);

/** Максимумы пулов на ход с учётом мастерства, обменов и Оглушения. */
export function maxima(actor, st = readState(actor), stun = stunLevel(actor)) {
  const m = {
    main: 1,
    bonus: 1 + st.gained.bonus,
    agile: tier(charValue(actor, "Dexterity")),
    precise: tier(charValue(actor, "Accuracy")),
    arcane: charValue(actor, "Magic") >= 10 ? 1 : 0,
    shadow: charValue(actor, "Stealth") >= 10 ? 1 : 0,
    arcaneMain: st.gained.arcaneMain,
    hyperShot: st.gained.hyperShot
  };
  if (stun === 1) m.bonus = Math.max(0, m.bonus - 1);
  if (stun === 2) m.main = 0;
  if (stun >= 3) for (const k of POOL_KEYS) m[k] = 0;
  return m;
}

const leftOf = (max, st) => Object.fromEntries(POOL_KEYS.map((k) => [k, Math.max(0, max[k] - st.spent[k])]));

/** Клеток за одно Бонусное на перемещение. В скрытности — 3+Скрытность/2 (рулбук, «Перемещение»). */
export function speedOf(actor, tokenDoc = null) {
  const hidden = isHidden(actor, tokenDoc);
  if (hidden) return 3 + Math.ceil(charValue(actor, "Stealth") / 2);
  return Math.max(0, num(actor?.system?.Movement?.value) + sumMods(actor?.system?.Movement?.modifiers));
}

function tokenOf(actor) {
  try { return actor?.token ?? actor?.getActiveTokens?.()?.[0]?.document ?? null; } catch { return null; }
}
export function isHidden(actor, tokenDoc = null) {
  try { return !!(tokenDoc ?? tokenOf(actor))?.getFlag?.(SYS, "stealthHidden"); } catch { return false; }
}

/* ------------------------------------------------------------------ запись: очередь на актёра */
const queues = new Map();
function enqueue(actor, fn) {
  const k = actor?.uuid ?? actor?.id ?? "?";
  const prev = queues.get(k) ?? Promise.resolve();
  const next = prev.catch(() => null).then(fn);
  queues.set(k, next);
  next.finally(() => { if (queues.get(k) === next) queues.delete(k); }).catch(() => null);
  return next;
}

/**
 * Изменить состояние: fn(state, max, left) меняет state на месте.
 * Вернуть false — ничего не записывать. Иначе результат fn (или true) уходит наружу.
 */
async function mutate(actor, fn) {
  if (!actor?.isOwner) return false;
  return enqueue(actor, async () => {
    const st = readState(actor);
    const ctx = combatContext(actor);
    if (ctx && !st.combat) st.combat = ctx.combat.id;
    const stun = stunLevel(actor);
    const max = maxima(actor, st, stun);
    const res = fn(st, max, leftOf(max, st), stun);
    if (res === false) return false;
    try {
      await actor.setFlag(SYS, FLAG, st);
    } catch (err) {
      console.warn("Order | actions | write failed", err);
      return false;
    }
    return res ?? true;
  });
}

/* ------------------------------------------------------------------ обмены */
function conversionCheck(actor, kind, st, max, left) {
  switch (kind) {
    case "haste":
      return left.main >= 1 ? { ok: true } : { ok: false, reason: "Нет Основного действия" };
    case "arcaneMain":
      if (max.arcane < 1) return { ok: false, reason: "Нужна Магия 10" };
      if (left.arcane < 1) return { ok: false, reason: "Магическое бонусное уже потрачено" };
      return left.bonus >= 1 ? { ok: true } : { ok: false, reason: "Нет Бонусного действия" };
    case "hyperSpeed":
      if (max.agile < 2) return { ok: false, reason: "Нужна Ловкость 10" };
      if (st.cd.hyperSpeed > 0) return { ok: false, reason: `Перезарядка: ${st.cd.hyperSpeed} ${plural(st.cd.hyperSpeed, "ход", "хода", "ходов")}` };
      return left.agile >= 2 ? { ok: true } : { ok: false, reason: "Нужно 2 Ловких действия" };
    case "hyperShot":
      if (max.precise < 2) return { ok: false, reason: "Нужна Меткость 10" };
      if (st.cd.hyperShot > 0) return { ok: false, reason: `Перезарядка: ${st.cd.hyperShot} ${plural(st.cd.hyperShot, "ход", "хода", "ходов")}` };
      return left.precise >= 2 ? { ok: true } : { ok: false, reason: "Нужно 2 Метких действия" };
    default:
      return { ok: false, reason: "Неизвестный обмен" };
  }
}

/** Применить обмен к состоянию (на месте). Возвращает {ok, reason}. */
function applyConversion(actor, st, kind, stun) {
  const max = maxima(actor, st, stun);
  const left = leftOf(max, st);
  const chk = conversionCheck(actor, kind, st, max, left);
  if (!chk.ok) return chk;
  switch (kind) {
    case "haste": st.spent.main += 1; st.locked.main += 1; st.gained.bonus += 1; break;
    case "arcaneMain": st.spent.bonus += 1; st.spent.arcane += 1; st.locked.bonus += 1; st.locked.arcane += 1; st.gained.arcaneMain += 1; break;
    case "hyperSpeed":
      st.spent.agile += 2;
      st.locked.agile += 2;
      st.move.free += 3 + charValue(actor, "Dexterity");
      st.adv = 1;
      st.cd.hyperSpeed = COOLDOWN_TURNS;
      break;
    case "hyperShot": st.spent.precise += 2; st.locked.precise += 2; st.gained.hyperShot += 1; st.cd.hyperShot = COOLDOWN_TURNS; break;
  }
  return { ok: true };
}

/** Можно ли сейчас выполнить обмен. */
export function canConvert(actor, kind) {
  const st = readState(actor);
  const max = maxima(actor, st);
  return conversionCheck(actor, kind, st, max, leftOf(max, st));
}

/** Выполнить обмен (кнопка HUD). */
export async function convert(actor, kind) {
  const res = await mutate(actor, (st, _max, _left, stun) => {
    const r = applyConversion(actor, st, kind, stun);
    return r.ok ? r : false;
  });
  if (res && res.ok) return { ok: true };
  const chk = canConvert(actor, kind);
  return { ok: false, reason: chk.reason ?? "Обмен недоступен" };
}

/* ------------------------------------------------------------------ трата, возврат, сброс */

/**
 * Потратить действия. Не хватает — тратится, что есть, остальное возвращается в short.
 * @param {Actor} actor
 * @param {Record<string, number>} cost  {main: 1, agile: 1, ...}
 * @returns {Promise<{ok: boolean, short: Record<string, number>}>}
 */
export async function spend(actor, cost = {}, { pre = [], moveFree = 0 } = {}) {
  const res = await mutate(actor, (st, _max, _left, stun) => {
    for (const c of pre) applyConversion(actor, st, c, stun);
    const left = leftOf(maxima(actor, st, stun), st);
    const short = {};
    for (const [k, n] of Object.entries(cost)) {
      if (!POOL_KEYS.includes(k) || !(n > 0)) continue;
      const take = Math.min(n, left[k]);
      st.spent[k] += take;
      if (take < n) short[k] = n - take;
    }
    if (moveFree > 0) st.move.free += moveFree;
    return { ok: !Object.keys(short).length, short };
  });
  return res && typeof res === "object" ? res : { ok: false, short: { ...cost } };
}

/**
 * Вернуть действие пула (ошибка игрока или отмена). Потраченное обменом не возвращается:
 * иначе Спешка или Сверхскорость давали бы действие даром. Возврат Бонусного,
 * оплатившего перемещение, снимает его и из оплаты перемещения (если вручную потраченных не осталось).
 */
export async function restore(actor, pool, n = 1) {
  if (!POOL_KEYS.includes(pool)) return false;
  return mutate(actor, (st) => {
    const free = st.spent[pool] - st.locked[pool];
    if (free <= 0) return false;
    const k = Math.min(n, free);
    st.spent[pool] -= k;
    const m = st.move;
    // сначала возвращаются потраченные вручную; оплату перемещения трогаем, только если иначе нечего
    const count = () => m.paid.filter((p) => p === pool).length;
    while (count() > st.spent[pool] - st.locked[pool]) m.paid.splice(m.paid.lastIndexOf(pool), 1);
    const speed = speedOf(actor);
    m.over = Math.max(0, Math.round((m.cells - m.free - m.paid.length * speed) * 100) / 100);
    return true;
  });
}

/** Снять напоминание о преимуществе от Сверхскорости. */
export async function clearAdvantage(actor) {
  return mutate(actor, (st) => {
    if (!st.adv) return false;
    st.adv = 0;
    return true;
  });
}

/** Начало хода актёра: всё свежее, перезарядки −1. Повтор того же хода игнорируется. */
export async function resetTurn(actor, combat) {
  if (!actor || !combat) return false;
  const key = `${combat.id}:${combat.round}:${combat.turn}`;
  return mutate(actor, (st) => {
    if (st.key === key) return false;
    const sameCombat = st.combat === combat.id;
    const cd = Object.fromEntries(CD_KEYS.map((k) => [k, sameCombat ? Math.max(0, st.cd[k] - 1) : 0]));
    Object.assign(st, blank(combat.id, key), { cd });
    return true;
  });
}

/** Полный сброс вручную (ГМ или владелец): как в начале хода, без перезарядок. */
export async function resetManual(actor) {
  return mutate(actor, (st) => {
    const cd = { ...st.cd };
    Object.assign(st, blank(st.combat, st.key), { cd });
    return true;
  });
}

/* ------------------------------------------------------------------ снимок для HUD */

/**
 * Всё, что нужно HUD: пулы, перемещение, обмены, перезарядки.
 * @returns {object}
 */
export function snapshot(actor) {
  const st = readState(actor);
  const stun = stunLevel(actor);
  const max = maxima(actor, st, stun);
  const cap = stun ? maxima(actor, st, 0) : max; // без Оглушения: какие пулы у бойца вообще есть
  const left = leftOf(max, st);
  const ctx = combatContext(actor);
  const speed = speedOf(actor);
  const conv = {};
  for (const k of Object.keys(CONVERSIONS)) conv[k] = conversionCheck(actor, k, st, max, left);
  const paidCells = st.move.free + st.move.paid.length * speed;
  return {
    inCombat: !!ctx, isTurn: !!ctx?.isTurn, tracking: !!ctx && autoEnabled(),
    stun, max, cap, left, spent: { ...st.spent }, restorable: Object.fromEntries(POOL_KEYS.map((k) => [k, st.spent[k] - st.locked[k]])), gained: { ...st.gained }, cd: { ...st.cd }, adv: !!st.adv,
    move: { cells: st.move.cells, free: st.move.free, paid: st.move.paid.length, over: st.move.over, speed, paidCells, hidden: isHidden(actor) },
    conv,
    passive: { arcaneDefenseKnown: charValue(actor, "Magic") >= 7, arcaneDefense: charValue(actor, "Magic") >= 7 && stun < 3 }
  };
}

/* ------------------------------------------------------------------ планы оплаты */
const autoEnabled = () => setting("actionsAuto", true) !== false;
const moveEnabled = () => setting("actionsMove", true) !== false;

/** Ведёт ли модуль учёт действий этого актёра прямо сейчас (бой начат, настройка включена). */
export function tracking(actor) {
  return autoEnabled() && !!combatContext(actor);
}

function itemCost(item) {
  return String(item?.system?.ActionCost ?? item?.system?.actionCost ?? "").trim();
}
function tagSet(item) {
  const raw = Array.isArray(item?.system?.tags) ? item.system.tags : [];
  return new Set(raw.map((t) => lc(typeof t === "string" ? t : t?.name ?? t?.key ?? "").replace(/\s+/gu, " ").trim()).filter(Boolean));
}
/** Одноручное: тег «1 рука» или нет тега «2 руки». */
export function isOneHanded(item) {
  const t = tagSet(item);
  if (t.has("1 рука")) return true;
  return !t.has("2 руки");
}
function skillHasMeleeAttack(item) {
  try { return buildSkillDeliveryPipeline(item?.system ?? {}).includes("attack-melee"); } catch { return false; }
}

const BASE = {
  hide: /^скрыть/u,
  swap: /(?:переключ|смен)[а-я]*\s.*(?:оруж|слот)|(?:оруж|слот)[а-я]*\s.*(?:переключ|смен)/u,
  haste: /^спешка/u
};
/** Перемещения из базовых действий: сколько клеток даёт одно применение (рулбук, «Бонусное действие»). */
const MOVE_ACTIONS = [
  { re: /^прыжок с разбегом/u, cells: (sp) => 2 * sp + 1 },
  { re: /^перемещение/u, cells: (sp) => sp },
  { re: /^ползание/u, cells: (sp) => Math.ceil(1 + sp / 2) },
  { re: /^карабканье/u, cells: (sp) => Math.ceil(1 + sp / 2) },
  { re: /^плавание/u, cells: (sp) => Math.ceil(1 + sp / 2) },
  { re: /^прыжок/u, cells: (sp) => Math.ceil(1 + sp / 2) },
  { re: /^пол[её]т/u, cells: (sp) => 1 + sp },
  { re: /^планирование/u, cells: () => 10 }
];
export function baseMoveCells(name, speed) {
  const n = lc(name).trim();
  const hit = MOVE_ACTIONS.find((m) => m.re.test(n));
  return hit ? Math.max(0, hit.cells(Math.max(0, speed))) : 0;
}

/** Варианты стоимости для применения: из ActionCost предмета или по умолчанию для атак. */
function costOptionsFor(use) {
  const raw = use.cost ?? itemCost(use.item);
  const parsed = parseActionCost(raw);
  let opts = parsed.options.map((o) => ({ ...o, extra: { ...o.extra } }));
  const attack = use.kind === "melee" || use.kind === "ranged" || use.kind === "improvised";
  if (attack && !opts.some((o) => o.main || o.bonus)) opts = [{ main: 1, bonus: 0, instant: 0, defense: 0, extra: { main: 0, bonus: 0 }, label: "" }];
  // «Быстрое» оружие: атака за 1 Бонусное (рулбук, «Быстрая атака оружием»)
  if (attack && use.weapon && tagSet(use.weapon).has("быстрое") && !opts.some((o) => !o.main && o.bonus === 1)) {
    opts.push({ main: 0, bonus: 1, instant: 0, defense: 0, extra: { main: 0, bonus: 0 }, label: "быстрая атака" });
  }
  return { raw: parsed.raw, opts, unknown: !opts.length };
}

function freeLabel(o) {
  if (o.instant && o.defense) return "Мгновенное / Защита";
  if (o.instant) return "Мгновенное";
  return "Защита";
}

/** Проверить план на копии состояния. */
function simulate(actor, st0, plan, stun) {
  const st = normalize(st0);
  const fails = [];
  for (const c of plan.pre ?? []) {
    const r = applyConversion(actor, st, c, stun);
    if (!r.ok) fails.push(r.reason);
  }
  const left = leftOf(maxima(actor, st, stun), st);
  const short = {};
  for (const [k, n] of Object.entries(plan.spend ?? {})) if (n > left[k]) short[k] = n - left[k];
  return { ok: !fails.length && !Object.keys(short).length, short, fails };
}

const shortText = (short) => Object.entries(short).map(([k, n]) => `${POOLS[k]?.label ?? k}${n > 1 ? ` ×${n}` : ""}`).join(", ");

/**
 * Построить варианты оплаты для применения.
 * @param {Actor} actor
 * @param {{kind: string, item?: Item, weapon?: Item, cost?: string, name?: string, prefer?: string}} use
 */
export function buildPlans(actor, use = {}) {
  const st = readState(actor);
  const stun = stunLevel(actor);
  const max = maxima(actor, st, stun);
  const { raw, opts, unknown } = costOptionsFor(use);
  const plans = [];
  const add = (p) => { if (!plans.some((x) => x.id === p.id)) plans.push({ pre: [], spend: {}, ...p }); };
  const kind = use.kind;
  const name = lc(use.name ?? use.item?.name ?? "");
  const hidden = isHidden(actor);

  opts.forEach((o, i) => {
    const tag = o.label ? ` · ${o.label}` : "";
    if (!o.main && !o.bonus) {
      // есть платный вариант — бесплатный (Защита/Мгновенное) не выбираем сами: это реакция, а не ход
      const paid = opts.some((x) => x.main || x.bonus);
      add({ id: `free${i}`, label: `${freeLabel(o)}${tag}`, tone: "free", free: true, rank: paid ? 2.5 : 0, noDefault: paid });
      return;
    }
    // особые пулы: подходят только на одно действие ровно этого вида
    if (o.main === 1 && !o.bonus) {
      if (kind === "melee" && isOneHanded(use.weapon ?? use.item)) add({ id: `agile${i}`, label: `Ловкое${tag}`, tone: "extra", spend: { agile: 1 }, rank: 1, hint: "Атака одноручным холодным оружием" });
      if (kind === "skill" && skillHasMeleeAttack(use.item)) add({ id: `agile${i}`, label: `Ловкое${tag}`, tone: "extra", spend: { agile: 1 }, rank: 6, noDefault: true, hint: "Только приём ближнего боя через Ловкость" });
      if (kind === "ranged") {
        add({ id: `hyper${i}`, label: `Сверхточное${tag}`, tone: "made", spend: { hyperShot: 1 }, rank: 0.5, hint: "Максимальная дистанция считается эффективной" });
        if (isOneHanded(use.weapon ?? use.item)) add({ id: `precise${i}`, label: `Меткое${tag}`, tone: "extra", spend: { precise: 1 }, rank: 1, hint: "Только 1 патрон из одноручного оружия" });
        add({ id: `hyperx${i}`, label: `Сверхточность${tag}`, tone: "made", pre: ["hyperShot"], spend: { hyperShot: 1 }, rank: 4.6, noDefault: true, hint: "Обмен 2 Метких на Сверхточное: максимальная дистанция считается эффективной" });
      }
      if (kind === "spell") {
        add({ id: `amain${i}`, label: `Маг. основное${tag}`, tone: "made", spend: { arcaneMain: 1 }, rank: 0.5 });
        add({ id: `amainx${i}`, label: `Бон. + Маг. бон. → Маг. основное${tag}`, tone: "made", pre: ["arcaneMain"], spend: { arcaneMain: 1 }, rank: 4.5, hint: "Бонусное и Магическое бонусное станут Магическим основным" });
      }
      if (kind === "base" && BASE.hide.test(name)) add({ id: `shadow${i}`, label: `Скрытое${tag}`, tone: "extra", spend: { shadow: 1 }, rank: 1 });
    }
    if (!o.main && o.bonus === 1) {
      if (kind === "spell") add({ id: `arcane${i}`, label: `Магическое${tag}`, tone: "extra", spend: { arcane: 1 }, rank: 1 });
      if (kind === "base" && BASE.swap.test(name)) add({ id: `precise${i}`, label: `Меткое${tag}`, tone: "extra", spend: { precise: 1 }, rank: 1 });
      if (kind === "move" && hidden) add({ id: `shadow${i}`, label: `Скрытое${tag}`, tone: "extra", spend: { shadow: 1 }, rank: 1 });
    }
    const base = { main: o.main, bonus: o.bonus };
    add({ id: `std${i}`, label: `${costLabel(base)}${tag}`, tone: "core", spend: { ...(o.main ? { main: o.main } : {}), ...(o.bonus ? { bonus: o.bonus } : {}) }, rank: 2 });
    if (!o.main && o.bonus >= 1) add({ id: `haste${i}`, label: `Спешка → ${costLabel(base)}${tag}`, tone: "core", pre: ["haste"], spend: { bonus: o.bonus }, rank: 4, hint: "Основное превращается в ещё одно Бонусное" });
    if (o.extra.main || o.extra.bonus) {
      const full = { main: o.main + o.extra.main, bonus: o.bonus + o.extra.bonus };
      add({ id: `opt${i}`, label: `${costLabel(full)}${tag} (с опцией)`, tone: "core", spend: { ...(full.main ? { main: full.main } : {}), ...(full.bonus ? { bonus: full.bonus } : {}) }, rank: 5, noDefault: true });
    }
  });
  if (unknown) {
    add({ id: "manMain", label: "Основное", tone: "core", spend: { main: 1 }, rank: 7, noDefault: true });
    add({ id: "manBonus", label: "Бонусное", tone: "core", spend: { bonus: 1 }, rank: 7, noDefault: true });
  }
  add({ id: "none", label: "Не тратить", tone: "none", none: true, rank: 9 });

  for (const p of plans) {
    if (p.none || p.free) { p.ok = true; p.short = {}; continue; }
    const sim = simulate(actor, st, p, stun);
    p.ok = sim.ok;
    p.short = sim.short;
    p.fails = sim.fails;
  }
  // особые пулы, которых нет совсем (не та характеристика), не показываем
  const visible = plans.filter((p) => {
    if (p.pre?.includes("arcaneMain")) return max.arcane > 0;
    if (p.pre?.includes("hyperShot")) return max.precise >= 2;
    return Object.keys(p.spend ?? {}).every((k) => POOLS[k]?.kind === "core" || max[k] > 0);
  });
  const ordered = visible.slice().sort((a, b) => a.rank - b.rank);
  const preferPool = use.prefer;
  let def = null;
  if (unknown) def = visible.find((p) => p.id === "none");
  if (!def && preferPool) def = ordered.find((p) => p.ok && !p.noDefault && !p.none && (p.spend?.[preferPool] > 0));
  if (!def) def = ordered.find((p) => p.ok && !p.noDefault && !p.none);
  if (!def) def = visible.find((p) => p.id.startsWith("std")) ?? visible.find((p) => p.id === "none");
  return { raw, plans: visible, defaultId: def?.id ?? "none", unknown, max, left: leftOf(max, st), stun };
}

/* ------------------------------------------------------------------ поле в диалоге */
function fieldHtml(built, use) {
  const { plans, defaultId, raw, unknown, stun } = built;
  const opts = plans.map((p) => {
    const short = !p.ok && !p.none && !p.free;
    const why = short ? (p.fails?.length ? p.fails.join("; ") : `Не хватает: ${shortText(p.short)}`) : (p.hint ?? "");
    const cls = ["order-pay-opt", `is-${p.tone}`, short ? "is-short" : ""].filter(Boolean).join(" ");
    return `<label class="${cls}"${why ? ` title="${esc(why)}"` : ""}><input type="radio" name="orderPay" value="${esc(p.id)}"${p.id === defaultId ? " checked" : ""}><span class="order-pay-name">${esc(p.label)}</span>${short ? `<span class="order-pay-flag">нет</span>` : ""}</label>`;
  }).join("");
  const costLine = unknown
    ? "Стоимость действия не указана — выберите сами"
    : `Стоимость: ${esc(raw)}`;
  const stunLine = stun ? `<span class="order-pay-stun">Оглушение ${stun}</span>` : "";
  return `<div class="form-group order-pay" data-order-pay="${esc(use.kind ?? "")}">
    <label>Действие хода</label>
    <div class="order-pay-opts" role="radiogroup" aria-label="Чем оплатить">${opts}</div>
    <p class="order-pay-cost">${costLine}${stunLine}</p>
    <p class="order-pay-warn" role="alert">Подходящего действия не осталось. Применить всё равно можно — потратится то, что есть.</p>
  </div>`;
}

/** Найти DOM-корень в аргументе колбэка V1 Dialog (jQuery или элемент). */
const rootOf = (html) => (html?.jquery ? html[0] : html) ?? null;

/**
 * Подготовить выбор оплаты для диалога. Вне боя и для защитных реакций — пустышка.
 * @returns {{active: boolean, html: string, read: Function, commit: Function, ticket: Function}}
 */
export function preparePayment(actor, use = {}) {
  const inactive = { active: false, html: "", plans: [], read: () => null, commit: async () => null, ticket: () => ({ plan: null, commit: async () => null }) };
  if (!actor || use.context === "defense" || !actor.isOwner || !tracking(actor)) return inactive;
  // реакция вне своего хода (Приговор, Наказание): это действие Защиты, действия хода не тратятся
  if (takeFreeUse(actor)) return inactive;
  const prefer = use.prefer ?? takePreference(actor);
  const built = buildPlans(actor, { ...use, prefer });
  const read = (html) => {
    const root = rootOf(html);
    const id = root?.querySelector?.('input[name="orderPay"]:checked')?.value ?? built.defaultId;
    return built.plans.find((p) => p.id === id) ?? null;
  };
  const commit = (plan) => payPlan(actor, plan, use);
  return {
    active: true,
    html: fieldHtml(built, use),
    plans: built.plans,
    read,
    commit,
    ticket(html) {
      const plan = read(html);
      let done = false;
      return { plan, commit: async () => { if (done) return null; done = true; return commit(plan); } };
    }
  };
}

/** Оплатить выбранный план. Нехватка — предупреждение, но действие уже применено. */
export async function payPlan(actor, plan, use = {}) {
  if (!actor || !plan || plan.none || plan.free) return { ok: true, short: {} };
  const res = await spend(actor, plan.spend ?? {}, { pre: plan.pre ?? [], moveFree: use.moveFree ?? 0 });
  // действие оплачено: по трате механики узнают, что боец сделал (заклинание за 2 Бонусных
  // провоцирует «Наказание» — combat/OrderOverwatch.js)
  try { Hooks.callAll("orderActionPaid", actor, { spend: plan.spend ?? {}, use }); } catch (err) { console.warn("Order | actions | paid hook", err); }
  if (!res.ok && Object.keys(res.short).length) {
    warn(`${actor.name}: не хватило действий (${shortText(res.short)}) — «${use.name ?? use.item?.name ?? "действие"}» применено без них.`);
  }
  return res;
}

/** Без диалога (utility-навык, базовое действие): оплатить вариант по умолчанию. */
export async function autoPay(actor, use = {}, { notify = true } = {}) {
  if (!actor || use.context === "defense" || !actor.isOwner || !tracking(actor)) return null;
  if (takeFreeUse(actor)) return null;
  const built = buildPlans(actor, { ...use, prefer: use.prefer ?? takePreference(actor) });
  const plan = built.plans.find((p) => p.id === built.defaultId);
  if (!plan || plan.none) return null;
  if (plan.free) {
    if (use.moveFree > 0) await spend(actor, {}, { moveFree: use.moveFree });
    return { ok: true, short: {}, plan };
  }
  const res = await payPlan(actor, plan, use);
  if (notify && res.ok) info(`${actor.name}: ${use.name ?? use.item?.name ?? "действие"} — ${plan.label}.`);
  return { ...res, plan };
}

/* --- реакция вне своего хода: следующее применение предмета этим актёром действий хода не тратит.
   Ставит combat/OrderOverwatch.js перед атакой Приговора или Наказания; метка одноразовая
   и живёт недолго, чтобы не достаться обычной атаке, если окно реакции закрыли. --- */
const freeUses = new Map();
export function freeNextUse(actor) {
  if (actor?.uuid) freeUses.set(actor.uuid, Date.now());
}
function takeFreeUse(actor) {
  const at = freeUses.get(actor?.uuid);
  if (!at) return false;
  freeUses.delete(actor.uuid);
  return Date.now() - at < 20000;
}

/* --- подсказка из HUD: «применяю из списка Основных» → по возможности платить Основным --- */
const prefs = new Map();
export function preferNext(actor, pool) {
  if (!actor || !POOL_KEYS.includes(pool)) return;
  prefs.set(actor.uuid, { pool, at: Date.now() });
}
function takePreference(actor) {
  const p = prefs.get(actor?.uuid);
  if (!p) return null;
  prefs.delete(actor.uuid);
  return Date.now() - p.at < 15000 ? p.pool : null;
}

/* ------------------------------------------------------------------ перемещение */
function measuredCells(doc, section) {
  const grid = num(doc?.parent?.grid?.distance, 0);
  const cost = num(section?.cost, NaN);
  if (Number.isFinite(cost) && cost > 0 && grid > 0) return cost / grid;
  const spaces = num(section?.spaces, NaN);
  if (Number.isFinite(spaces) && spaces > 0) return spaces;
  const dist = num(section?.distance, NaN);
  return Number.isFinite(dist) && grid > 0 ? dist / grid : 0;
}

async function onMoveToken(doc, movement, _operation, user) {
  try {
    if (!user?.isSelf || !moveEnabled() || !autoEnabled()) return;
    const method = movement?.method;
    if (!MOVE_METHODS.has(method)) return;
    const actor = doc?.actor;
    if (!actor?.isOwner) return;
    const ctx = combatContext(actor);
    if (!ctx?.isTurn) return;
    const cells = measuredCells(doc, movement.passed);
    if (!(cells > 0)) return;
    const speed = speedOf(actor, doc);
    if (!(speed > 0)) return;
    const hidden = isHidden(actor, doc);
    const res = await mutate(actor, (st, max, left) => {
      const m = st.move;
      const before = { over: m.over };
      m.cells = Math.max(0, Math.round((m.cells + (method === "undo" ? -cells : cells)) * 100) / 100);
      const need = Math.max(0, Math.ceil((m.cells - m.free) / speed - 1e-6));
      const added = [], refunded = [];
      const avail = { ...left };
      while (m.paid.length < need) {
        const pool = hidden && avail.shadow > 0 ? "shadow" : avail.bonus > 0 ? "bonus" : null;
        if (!pool) break;
        avail[pool] -= 1;
        st.spent[pool] += 1;
        m.paid.push(pool);
        added.push(pool);
      }
      while (m.paid.length > need) {
        const pool = m.paid.pop();
        st.spent[pool] = Math.max(0, st.spent[pool] - 1);
        refunded.push(pool);
      }
      m.over = Math.max(0, Math.round((m.cells - m.free - m.paid.length * speed) * 100) / 100);
      return { added, refunded, over: m.over, overBefore: before.over, cells: m.cells, budget: m.free + m.paid.length * speed };
    });
    if (!res || typeof res !== "object") return;
    const fmt = (n) => (Math.round(n * 10) / 10).toString().replace(".", ",");
    const paid = res.added.map((p) => POOLS[p].label).join(", ");
    if (res.over > 0 && res.over > res.overBefore) {
      warn(`${actor.name}: пройдено ${fmt(res.cells)} кл., бонусных действий хватает на ${fmt(res.budget)} — лишних ${fmt(res.over)} кл.${paid ? ` Потрачено: ${paid}.` : ""}`);
    } else if (paid) {
      info(`${actor.name}: на перемещение потрачено ${paid} (пройдено ${fmt(res.cells)} из ${fmt(res.budget)} кл.).`);
    }
  } catch (err) {
    console.warn("Order | actions | moveToken", err);
  }
}

/* ------------------------------------------------------------------ регистрация */
let registered = false;

/** Вызывается из init системы: настройки, хуки хода и перемещения, API game.Order.actions. */
export function registerActionEconomy() {
  if (registered) return;
  registered = true;

  game.settings.register(SYS, "actionsAuto", {
    name: "Учёт действий в бою",
    hint: "Навыки, заклинания и атаки сами тратят Основное, Бонусное и особые действия; в начале хода всё восстанавливается. Вне боя ничего не тратится.",
    scope: "world", config: true, type: Boolean, default: true
  });
  game.settings.register(SYS, "actionsMove", {
    name: "Учёт перемещения в бою",
    hint: "Перетаскивание токена в свой ход тратит Бонусное действие на каждые «Скорость» клеток. Если действий не хватает — только предупреждение, токен не останавливается.",
    scope: "world", config: true, type: Boolean, default: true
  });

  Hooks.on("updateCombat", (combat, changed) => {
    try {
      if (!combat?.started) return;
      const has = (k) => Object.prototype.hasOwnProperty.call(changed ?? {}, k);
      if (!has("turn") && !has("round")) return;
      const actor = combat.combatant?.actor;
      if (!actor || !shouldPersistActorSideEffects(actor)) return;
      resetTurn(actor, combat);
    } catch (err) {
      console.warn("Order | actions | turn reset", err);
    }
  });
  Hooks.on("moveToken", onMoveToken);

  game.Order = game.Order || {};
  game.Order.actions = ActionEconomy;
}

/**
 * Базовое действие из HUD: Спешка — обмен, перемещения дают запас клеток, остальное — оплата по стоимости.
 * Вне боя ничего не тратит.
 */
export async function payBaseAction(actor, { name = "", cost = "" } = {}) {
  if (!actor || !tracking(actor)) return null;
  if (BASE.haste.test(lc(name).trim())) {
    const r = await convert(actor, "haste");
    if (r.ok) info(`${actor.name}: Спешка — Основное стало ещё одним Бонусным.`);
    else warn(`${actor.name}: Спешка недоступна — ${r.reason}.`);
    return r;
  }
  const moveFree = baseMoveCells(name, speedOf(actor));
  return autoPay(actor, { kind: "base", name, cost, moveFree });
}

export const ActionEconomy = Object.freeze({
  POOLS, POOL_KEYS, CONVERSIONS,
  parseActionCost, costLabel, combatContext, stunLevel, readState, maxima, speedOf, isHidden, isOneHanded,
  snapshot, tracking, buildPlans, preparePayment, payPlan, autoPay, preferNext, freeNextUse,
  spend, restore, convert, canConvert, clearAdvantage, resetTurn, resetManual, baseMoveCells, payBaseAction
});

export default ActionEconomy;
