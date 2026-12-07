/* =========================================================================
   Order | Режим социалки: правила без DOM (рулбук ОПБСАН 2.0).
   - с. 222 «Социалка»: за этап 1 встреча + 1 тренировка, либо 1 ивент, либо 1 сеанс восстановления;
     встреча: игрок кидает любой кубик, мастер тасует колоду столько раз и тянет карту;
     восстановление: кубик + Выносливость или Стойкость духа против 12;
     сон: кубик + ½ Стойкости духа, 1–8 кошмар, 9–16 обычный, 17–20 хороший.
   - с. 229–232 «Система обучения»: 3 кубика (4 при Знаниях 7+), успех 1 О.О., чистая 20 — 2, чистая 1 — −1;
     учитель бросает 3 кубика со Знаниями против сложности ученика.
   Шкалы навыков и заклинаний берутся из окна «Прокачка» системы (module/leveling/rules.js), если оно есть;
   иначе работают те же таблицы, записанные здесь. Шкала характеристик — как в листе бойца
   (OrderPlayerSheet._calculateSegments).
   ========================================================================= */

export const CHAR = {
  Strength: "Сила", Dexterity: "Ловкость", Stamina: "Выносливость", Accuracy: "Меткость",
  Will: "Стойкость духа", Knowledge: "Знания", Charisma: "Харизма", Seduction: "Обольщение",
  Leadership: "Лидерство", Faith: "Вера", Medicine: "Медицина", Magic: "Магия", Stealth: "Скрытность"
};
export const CHAR_KEYS = Object.keys(CHAR);

export const num = (v, d = 0) => {
  const n = Number(String(v ?? "").replace(",", ".").trim());
  return Number.isFinite(n) ? n : d;
};
export const sign = (n) => (n > 0 ? `+${n}` : `${n}`);
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/* Правила прокачки системы: подставляются при старте, если модуль прокачки на месте */
let LR = null;
export const setLeveling = (rules) => { LR = rules ?? null; };

export const charValue = (actor, key) => num(actor?.system?.[key]?.value);
export const diceCount = (actor) => (charValue(actor, "Knowledge") >= 7 ? 4 : 3);
export function trainingBonus(value) {
  const v = num(value);
  if (v <= 3) return v;
  if (v <= 6) return Math.floor(v / 2);
  return Math.floor(v / 3);
}

/* ---------- характеристики ---------- */
/* Сколько О.О. нужно, чтобы поднять значение value на 1 (как в листе бойца) */
export function charSegments(value) {
  const v = Math.trunc(num(value));
  const up = { 0: 6, 1: 8, 2: 10, 3: 12, 4: 14, 5: 16, 6: 18, 7: 20, 8: 24, 9: 28 };
  const down = { "-1": 6, "-2": 8, "-3": 10, "-4": 12, "-5": 14, "-6": 16, "-7": 18, "-8": 20, "-9": 24 };
  return up[v] ?? down[v] ?? 35;
}
export const charDC = (value) => 10 + Math.max(0, num(value));

/* Записать О.О. в шкалу характеристики: остаток переносится, ниже нуля шкала не уходит */
export function applyCharPoints(value, filled, delta) {
  let v = Math.trunc(num(value)), f = Math.max(0, num(filled) + delta);
  const gained = [];
  while (f >= charSegments(v)) { f -= charSegments(v); v += 1; gained.push(v); }
  return { value: v, filled: f, gained };
}

/* ---------- навыки и заклинания: запасные таблицы (совпадают с module/leveling/rules.js) ---------- */
const MAX_LEVEL = { 0: 3, 1: 5, 2: 7, 3: 9, 4: 11 };
const SEGMENTS = {
  0: [8, 10, 12],
  1: [12, 12, 14, 16, 18],
  2: [14, 16, 18, 22, 26, 32, 38],
  3: [16, 20, 24, 30, 36, 44, 52, 62, 72],
  4: [18, 24, 30, 38, 46, 56, 66, 78, 90, 104, 118]
};
const circleOf = (item) => clamp(Math.trunc(num(item?.system?.Circle)), 0, 4);
export const itemMax = (item) => (LR ? LR.maxLevel(item) : MAX_LEVEL[circleOf(item)] ?? 0);
export function itemNeed(item) {
  if (LR) return LR.segmentsFor(item);
  const lvl = num(item?.system?.Level);
  return lvl >= itemMax(item) ? 0 : SEGMENTS[circleOf(item)]?.[Math.max(0, lvl)] ?? 0;
}
export function itemDC(item) {
  if (LR) return LR.trainingDC(item);
  const target = num(item?.system?.Level) + 1;
  return 10 + 2 * circleOf(item) + 2 * Math.floor(Math.max(0, target - 1) / 2);
}
/* Характеристика для бонуса обучения: из «Условий применения», иначе Магия для заклинаний */
export function itemStat(item) {
  if (LR) return LR.defaultTrainingChar(item);
  const s = item?.system ?? {};
  const rolls = Array.isArray(s.RollFormulas) ? s.RollFormulas : Object.values(s.RollFormulas ?? {});
  const hay = [...rolls, s.UsageConditions || "", s.EffectConditions || ""].join(" ");
  const low = hay.toLowerCase();
  for (const k of CHAR_KEYS) if (new RegExp(`\\b${k}\\b`, "i").test(hay) || low.includes(CHAR[k].toLowerCase())) return k;
  return item?.type === "Spell" ? "Magic" : "Strength";
}
/* Что тренируется: навыки и заклинания, кроме перков, расовых навыков и вариантов Эволюции */
export function isTrainable(item) {
  if (LR) return LR.isTrainable(item);
  if (item?.type !== "Spell" && item?.type !== "Skill") return false;
  return !item.system?.isPerk && !item.system?.isRacial && !item.flags?.Order?.leveling?.evolutionOf;
}
export function addItemPoints(item, delta) {
  if (LR) return LR.addPoints(item, delta);
  let level = num(item?.system?.Level), filled = Math.max(0, num(item?.system?.filledSegments) + delta);
  const gained = [], max = itemMax(item);
  while (level < max) {
    const need = level >= max ? 0 : SEGMENTS[circleOf(item)]?.[Math.max(0, level)] ?? 0;
    if (!need || filled < need) break;
    filled -= need; level += 1; gained.push(level);
  }
  if (level >= max) filled = 0;
  return { level, filled, gained };
}

export const isEvolutionLevel = (level) => (LR?.isEvolutionLevel ? LR.isEvolutionLevel(level) : level >= 3 && level % 2 === 1);
export const dayLimit = () => num(LR?.DAY_LIMIT, 3) || 3;

/* ---------- что можно тренировать ---------- */
export const TABS = [["char", "Характеристики"], ["skill", "Навыки"], ["spell", "Заклинания"]];
export function trainKeys(actor, tab) {
  if (tab === "char") return CHAR_KEYS.map((k) => `char:${k}`);
  const type = tab === "spell" ? "Spell" : "Skill";
  return actor.items.filter((i) => i.type === type && isTrainable(i)).map((i) => `item:${i.id}`);
}

/* Единое описание цели тренировки: характеристика, навык или заклинание.
   statOverride — характеристика для бонуса обучения навыка или заклинания, если её выбрали вручную. */
export function target(actor, key, statOverride = null) {
  const [kind, id] = String(key ?? "").split(":");
  if (kind === "char" && CHAR_KEYS.includes(id)) {
    const c = actor?.system?.[id] ?? {};
    const value = Math.trunc(num(c.value));
    return { key, kind: "char", id, name: CHAR[id], value, filled: num(c.filledSegments), need: charSegments(value), dc: charDC(value),
      bonus: trainingBonus(value), stat: id, max: false, item: null };
  }
  const item = kind === "item" ? actor?.items?.get(id) : null;
  if (!item) return null;
  const stat = CHAR_KEYS.includes(statOverride) ? statOverride : itemStat(item), level = num(item.system?.Level);
  return { key, kind: item.type === "Spell" ? "spell" : "skill", id, name: item.name, value: level, filled: num(item.system?.filledSegments),
    need: itemNeed(item), dc: itemDC(item), bonus: trainingBonus(charValue(actor, stat)), stat, max: level >= itemMax(item), item,
    maxLevel: itemMax(item), circle: circleOf(item), img: item.img };
}

/* ---------- броски ---------- */
export function trainingResult(nats, bonus, dc) {
  const res = nats.map((d) => {
    const total = d + bonus;
    if (d === 20) return { d, total, kind: "crit", pts: 2 };
    if (d === 1) return { d, total, kind: "fumble", pts: -1 };
    return total >= dc ? { d, total, kind: "ok", pts: 1 } : { d, total, kind: "miss", pts: 0 };
  });
  return { res, pts: res.reduce((a, r) => a + r.pts, 0) };
}

/* Бонус учителя к кубикам +1/+2/+3 — допущение: рулбук говорит «небольшой / нормальный / хороший» */
export const TEACHER_BONUS = [0, 1, 2, 3];
export function teacherResult(nats, knowledge, dc) {
  const k = num(knowledge);
  const res = nats.map((d) => ({ d, total: d + k, ok: d === 20 || (d !== 1 && d + k >= dc), crit: d === 20 }));
  const wins = res.filter((r) => r.ok).length;
  const crit = res.some((r) => r.crit);
  return { res, wins, crit, knowledge: k, diceBonus: TEACHER_BONUS[Math.min(3, wins)], extraPoints: (wins >= 2 ? 1 : 0) + (crit ? 1 : 0), related: wins >= 3 };
}

export function sleepResult(d, will) {
  const bonus = Math.floor(num(will) / 2), total = d + bonus;
  if (total <= 8) return { d, bonus, total, kind: "nightmare", label: "Кошмар", sign: 1 };
  if (total <= 16) return { d, bonus, total, kind: "normal", label: "Обычный сон", sign: 0 };
  return { d, bonus, total, kind: "good", label: "Хороший сон", sign: -1 };
}
export const RECOVERY_DC = 12;

/* ---------- колода ---------- */
export function shuffle(list) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
/* тасуем times раз и снимаем верхнюю карту */
export function drawCard(deck, times) {
  let a = deck.slice();
  for (let i = 0; i < clamp(Math.trunc(num(times, 1)), 1, 40); i++) a = shuffle(a);
  return a[0] ?? null;
}
