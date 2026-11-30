/* =========================================================================
   Order | Правила прокачки навыков и заклинаний (без DOM).
   Источники: рулбук «Система Обучения» (с. 119, 125–129) и таблицы, которые
   раньше жили в OrderPlayerSheet (потолок уровня, шкала О.О., сложность обучения).

   Что здесь есть:
   - шкала О.О. и потолок уровня по кругу, сложность и бонус обучения;
   - уровни Эволюции (нечётные с 3-го), очки круга магии;
   - список улучшений, собранный из реальных полей способности (buildOptions),
     и их применение к копии system (applyPicks);
   - характеристики: шкала как в листе, сложность 10 + значение, учитель выше 10;
   - учитель: 3d20 против сложности ученика, исход 1/2/3 успеха (с. 126);
   - версии способности (Эволюция и версии от ГМа): то же улучшение в каждой версии
     (picksForVersion) и перенос правки ГМа на все версии (propagateEdit).
   ========================================================================= */

import { evaluateDamageFormula, evaluateRangeFormula } from "../mechanics/OrderDamageFormula.js";
import { impactWord as impactWordOf } from "../core/impact.js";

/* Потолок уровня по кругу */
export const MAX_LEVEL = { 0: 3, 1: 5, 2: 7, 3: 9, 4: 11 };

/* Шкала «Процесса обучения»: сколько О.О. нужно, чтобы перейти с уровня L на L+1 */
export const SEGMENTS = {
  0: [8, 10, 12],
  1: [12, 12, 14, 16, 18],
  2: [14, 16, 18, 22, 26, 32, 38],
  3: [16, 20, 24, 30, 36, 44, 52, 62, 72],
  4: [18, 24, 30, 38, 46, 56, 66, 78, 90, 104, 118]
};

/* Шаг улучшения по кругу (рулбук с. 127). Для 0 круга рулбук значений не даёт:
   берём значения 1 круга и честно пишем это в окне. */
export const STEP = {
  damage: { 0: 5, 1: 5, 2: 10, 3: 15, 4: 20 },
  mult: { 0: 1, 1: 1, 2: 1, 3: 2, 4: 2 },
  range: { 0: 1, 1: 1, 2: 2, 3: 3, 4: 4 },
  aoe: { 0: 1, 1: 1, 2: 1, 3: 2, 4: 2 },
  down: { 0: 1, 1: 1, 2: 1, 3: 2, 4: 2 }
};

/* Переход на следующий круг (с. 125 и таблица «Расчёт навыков»): сколько очков вложить в текущий круг.
   Та же градация у классовых навыков, только вместо очков маг. прокачки — очки прокачки навыков. */
export const CIRCLE_GATE = { 1: 5, 2: 8, 3: 10 };

/* Сколько стоит открыть круг (таблица «Расчёт навыков»): очки ранга или О.О. 0 и 1 круг открываются со школой/классом. */
export const CIRCLE_OPEN_COST = { 2: { points: 1, oo: 16 }, 3: { points: 2, oo: 20 }, 4: { points: 3, oo: 24 } };

/* Вес рубежа уровня в очках круга (цвета таблицы «Расчёт навыков»: белый 1, бирюзовый 2, зелёный 3, жёлтый 4, оранжевый 5, фиолетовый 6).
   Индекс — уровень минус 1: огненный шар 1 круга на 4 уровне = 1+1+1+2 = 5 очков, этого хватает на 2 круг. */
export const LEVEL_WEIGHT = {
  0: [1, 1, 1],
  1: [1, 1, 1, 2, 2],
  2: [1, 1, 2, 3, 3, 4, 4],
  3: [1, 2, 3, 3, 4, 4, 5, 5, 5],
  4: [2, 3, 3, 4, 4, 5, 5, 5, 6, 6, 6]
};

/* Очки круга, которые даёт заклинание/навык этого круга на уровне level */
export function levelPoints(circle, level) {
  const w = LEVEL_WEIGHT[circle] ?? [];
  let s = 0;
  for (let i = 0; i < Math.min(Math.max(0, Math.trunc(num(level))), w.length); i++) s += w[i];
  return s;
}

/* Вес следующего рубежа: сколько очков круга добавит повышение с level на level + 1 */
export function nextLevelWeight(circle, level) {
  return LEVEL_WEIGHT[circle]?.[Math.max(0, Math.trunc(num(level)))] ?? 0;
}

/* Тренировок за социальный день по правилам (мягкое ограничение) */
export const DAY_LIMIT = 3;

export const CHAR = {
  Strength: "Сила", Dexterity: "Ловкость", Stamina: "Выносливость", Accuracy: "Меткость",
  Will: "Стойкость духа", Knowledge: "Знания", Charisma: "Харизма", Seduction: "Обольщение",
  Leadership: "Лидерство", Faith: "Вера", Medicine: "Медицина", Magic: "Магия", Stealth: "Скрытность"
};
export const CHAR_KEYS = Object.keys(CHAR);
/* Порядок и значки — как в листе бойца: первые семь в левой колонке, остальные в правой */
export const CHAR_ORDER = [
  "Strength", "Dexterity", "Stamina", "Accuracy", "Will", "Knowledge", "Charisma",
  "Seduction", "Leadership", "Faith", "Medicine", "Magic", "Stealth"
];
const CHAR_ICON = {
  Strength: "strength", Dexterity: "agility", Stamina: "endurance", Accuracy: "accuracy",
  Will: "willpower", Knowledge: "knowledge", Charisma: "charisma", Seduction: "seduction",
  Leadership: "leadership", Faith: "faith", Medicine: "medicine", Magic: "magic", Stealth: "stealth"
};
export const charIcon = (key) => `systems/Order/icons/tag-icons/characteristics/${CHAR_ICON[key] ?? "knowledge"}.svg`;

/* Поля, которые меняют улучшения. По ним же идёт синхронизация с вариантами Эволюции. */
export const UPGRADE_FIELDS = [
  "DamageFormulas", "DamageFormula", "Damage", "Multiplier", "RangeFormula", "Range", "AreaSize",
  "SaveDCFormula", "EffectThreshold", "UsageThreshold", "Duration", "additionalFields"
];

export const num = (v, d = 0) => {
  const n = Number(String(v ?? "").replace(",", ".").trim());
  return Number.isFinite(n) ? n : d;
};
const sysOf = (item) => item?.system ?? {};
const circleOf = (item) => Math.max(0, Math.min(4, Math.trunc(num(sysOf(item).Circle))));
const clone = (v) => (typeof structuredClone === "function" ? structuredClone(v) : JSON.parse(JSON.stringify(v)));

/* ---------- флаги прокачки на предмете ---------- */
export function lvFlags(item) {
  const f = item?.flags?.Order?.leveling ?? {};
  const pending = Array.isArray(f.pending) ? f.pending.filter((p) => p && Number.isFinite(Number(p.level))) : [];
  return {
    history: Array.isArray(f.history) ? f.history : [],
    pending: pending.map((p) => ({ level: Number(p.level), source: p.source ?? "", replace: !!p.replace })),
    evolutionOf: f.evolutionOf ?? null,
    evoLevel: f.evoLevel ?? null
  };
}

export const isPerk = (item) => item?.type === "Skill" && !!sysOf(item).isPerk;
export const isRacial = (item) => item?.type === "Skill" && !!sysOf(item).isRacial;
export const isVariant = (item) => !!lvFlags(item).evolutionOf;
/* Галочка «Нельзя тренировать» на листе способности (видна только в режиме правки) */
export const isNoTraining = (item) => (item?.type === "Spell" || item?.type === "Skill") && !!sysOf(item).noTraining;
/* Что показывается в окне прокачки: заклинания и навыки, кроме перков (у них своя логика)
   и способностей с галочкой «Нельзя тренировать» */
export const isLevelable = (item) => (item?.type === "Spell" || item?.type === "Skill") && !isPerk(item) && !isNoTraining(item);
/* Что тренируется: всё прокачиваемое, кроме расовых навыков и вариантов Эволюции */
export const isTrainable = (item) => isLevelable(item) && !isRacial(item) && !isVariant(item);

/* ---------- способности класса ---------- */
/* Всё из компендиума классовых навыков прокачивается очком классового навыка, даже если это Spell:
   молитвы Священника по рулбуку — «Навыки для Священника», а не магия. */
export const CLASS_SKILL_PACK = "klassovye-navyki";
const nameKey = (s) => String(s ?? "").replace(/\*\s*$/, "").trim().toLowerCase();
export const sourceOf = (item) => String(item?._stats?.compendiumSource || item?.flags?.core?.sourceId || item?.flags?.Order?.sourceUuid || "");

function classSkillPack() {
  const packs = globalThis.game?.packs;
  if (!packs) return null;
  return packs.get(`Order.${CLASS_SKILL_PACK}`) || packs.get(`world.${CLASS_SKILL_PACK}`)
    || [...packs].find((p) => p.metadata?.name === CLASS_SKILL_PACK) || null;
}

/* Имена заклинаний из компендиума классовых навыков (индекс пака сервер присылает при загрузке мира) */
let SPELL_NAMES = { size: -1, names: new Set() };
function classSpellNames() {
  const index = classSkillPack()?.index;
  const size = index?.size ?? 0;
  if (size !== SPELL_NAMES.size) {
    const names = new Set();
    for (const e of index ?? []) if (e?.type === "Spell") names.add(nameKey(e.name));
    SPELL_NAMES = { size, names };
  }
  return SPELL_NAMES.names;
}

/* Заклинание, которое на деле способность класса: взято из компендиума классовых навыков или носит имя оттуда */
export function isClassSpell(item) {
  if (item?.type !== "Spell") return false;
  const mark = `.${CLASS_SKILL_PACK}.`;
  if (sourceOf(item).includes(mark) || String(item.uuid ?? "").includes(mark)) return true;
  return classSpellNames().has(nameKey(item.name));
}
/* Что берут и повышают очком классового навыка: навыки и перки (кроме расовых) и заклинания-способности класса */
export const isClassAbility = (item) => (item?.type === "Skill" && !isRacial(item)) || isClassSpell(item);
/* Что берут и повышают очком маг. прокачки: заклинания, кроме способностей класса */
export const isMagicSpell = (item) => item?.type === "Spell" && !isClassSpell(item);

export function maxLevel(item) { return MAX_LEVEL[circleOf(item)] ?? 0; }

export function segmentsFor(item, level = num(sysOf(item).Level)) {
  const max = maxLevel(item);
  if (level >= max) return 0;
  return SEGMENTS[circleOf(item)]?.[Math.max(0, level)] ?? 0;
}

/* Сложность обучения: 10 + 2·круг, +2 за каждый нечётный уровень кроме первого.
   Считается от уровня, к которому идёт тренировка. */
export function trainingDC(item, level = num(sysOf(item).Level)) {
  const target = level + 1;
  return 10 + 2 * circleOf(item) + 2 * Math.floor(Math.max(0, target - 1) / 2);
}

/* Бонус обучения: полный до +3, половина на 4–6, треть на 7–10 */
export function trainingBonus(value) {
  const v = num(value);
  if (v <= 3) return v;
  if (v <= 6) return Math.floor(v / 2);
  return Math.floor(v / 3);
}

/* Как в листе: значение характеристики без модификаторов */
export function charValue(actor, key) { return num(actor?.system?.[key]?.value); }
export function diceCount(actor) { return charValue(actor, "Knowledge") >= 7 ? 4 : 3; }

/* Эволюция: нечётные уровни начиная с 3 (рулбук с. 129) */
export function isEvolutionLevel(level) { return level >= 3 && level % 2 === 1; }

/* Бонус обучения берётся от характеристики из «Условий применения» (с. 128).
   В данных она чаще всего стоит в RollFormulas; если нет — Магия для заклинаний. */
export function defaultTrainingChar(item) {
  const s = sysOf(item);
  const rolls = Array.isArray(s.RollFormulas) ? s.RollFormulas : Object.values(s.RollFormulas ?? {});
  const hay = [...rolls, s.UsageConditions || "", s.EffectConditions || ""].join(" ");
  const low = hay.toLowerCase();
  for (const k of CHAR_KEYS) {
    if (new RegExp(`\\b${k}\\b`, "i").test(hay) || low.includes(CHAR[k].toLowerCase())) return k;
  }
  return item?.type === "Spell" ? "Magic" : "Strength";
}

/* Добавить О.О. и посчитать переходы уровней. Остаток переносится дальше, ниже нуля шкала не уходит. */
export function addPoints(item, delta) {
  let level = num(sysOf(item).Level);
  let filled = Math.max(0, num(sysOf(item).filledSegments) + delta);
  const gained = [];
  const max = maxLevel(item);
  while (level < max) {
    const need = segmentsFor(item, level);
    if (!need || filled < need) break;
    filled -= need;
    level += 1;
    gained.push(level);
  }
  if (level >= max) filled = 0;
  return { level, filled, gained };
}

/* Очки, вложенные в круг: каждый достигнутый уровень даёт вес своего рубежа (LEVEL_WEIGHT).
   Варианты Эволюции не считаются: они делят уровень с исходным заклинанием. */
export function circleInvested(items, circle) {
  return items.filter((i) => num(sysOf(i).Circle) === circle && !isVariant(i))
    .reduce((s, i) => s + levelPoints(circle, num(sysOf(i).Level)), 0);
}

/* =========================================================================
   Характеристики (рулбук с. 127)
   ========================================================================= */

/* Шкала О.О. от текущего значения до следующего. Таблица та же, что в листе бойца
   (OrderPlayerSheet._calculateSegments): так решили, чтобы кольца в листе и окно совпадали. */
const CHAR_SEGMENTS = { 0: 6, 1: 8, 2: 10, 3: 12, 4: 14, 5: 16, 6: 18, 7: 20, 8: 24, 9: 28 };
const CHAR_SEGMENTS_NEG = { 1: 6, 2: 8, 3: 10, 4: 12, 5: 14, 6: 16, 7: 18, 8: 20, 9: 24 };
export function charSegments(value) {
  const v = Math.trunc(num(value));
  if (v >= 0) return CHAR_SEGMENTS[v] ?? 35;
  return CHAR_SEGMENTS_NEG[-v] ?? 35;
}
/* Сложность обучения характеристики: 10 + значение, отрицательное считается нулём */
export function charTrainingDC(value) { return 10 + Math.max(0, Math.trunc(num(value))); }
/* «Наличие умелого учителя обязательно при прокачке характеристик выше 10» */
export const CHAR_TEACHER_FROM = 10;
export function charNeedsTeacher(value) { return num(value) >= CHAR_TEACHER_FROM; }

export function charState(actor, key) {
  const c = actor?.system?.[key] ?? {};
  const value = Math.trunc(num(c.value));
  return { key, label: CHAR[key] ?? key, value, filled: Math.max(0, num(c.filledSegments)), need: charSegments(value) };
}
/* Есть ли у актёра такая характеристика (у старых NPC часть может отсутствовать) */
export const hasChar = (actor, key) => !!actor?.system?.[key] && typeof actor.system[key] === "object";

/* Добавить О.О. характеристике. Как у способностей: остаток переносится, ниже нуля шкала не уходит,
   значение от потери очков не падает. */
export function charAddPoints(value, filled, delta) {
  let v = Math.trunc(num(value));
  let f = Math.max(0, num(filled) + num(delta));
  const gained = [];
  for (let guard = 0; guard < 50; guard++) {
    const need = charSegments(v);
    if (f < need) break;
    f -= need;
    v += 1;
    gained.push(v);
  }
  return { value: v, filled: f, gained };
}

/* =========================================================================
   Учитель (рулбук с. 126): учитель бросает 3d20 с бонусом (обычно Знания)
   против сложности обучения ученика. Бонус к кубикам ученика: +1 / +2 / +3.
   ========================================================================= */
export const TEACH_DICE = 3;
export const TEACH_TIERS = {
  0: { bonus: 0, extra: 0, adjacent: false, text: "Учитель не помог: обычная тренировка." },
  1: { bonus: 1, extra: 0, adjacent: false, text: "Небольшой бонус к кубикам тренировки." },
  2: { bonus: 2, extra: 1, adjacent: false, text: "Бонус к кубикам и 1 доп. О.О." },
  3: { bonus: 3, extra: 1, adjacent: true, text: "Хороший бонус, 1 доп. О.О. и 1 О.О. в смежное дело." }
};

/* Исход броска учителя. nats — натуральные значения кубиков. Крит учителя (чистая 20)
   — успех и +1 О.О. ученику и учителю (в Знания); чистая 1 — провал. */
export function teachOutcome(nats, bonus, dc) {
  const rolls = (nats ?? []).map((n) => {
    const nat = Math.trunc(num(n));
    const total = nat + num(bonus);
    const crit = nat === 20, one = nat === 1;
    return { nat, total, crit, one, ok: crit || (!one && total >= dc) };
  });
  const successes = rolls.filter((r) => r.ok).length;
  const crits = rolls.filter((r) => r.crit).length;
  const tier = Math.min(3, successes);
  const t = TEACH_TIERS[tier];
  return {
    rolls, successes, crits, tier,
    diceBonus: t.bonus,
    extraPoints: t.extra + crits,
    adjacent: t.adjacent,
    teacherPoints: crits,
    text: t.text
  };
}

/* =========================================================================
   Формулы
   ========================================================================= */

/* DamageFormulas может прийти массивом, объектом {0:…} или строкой; первая формула дублируется в DamageFormula */
export function damageFormulas(sys) {
  const raw = sys?.DamageFormulas;
  let arr = [];
  if (Array.isArray(raw)) arr = raw;
  else if (raw && typeof raw === "object") {
    arr = Object.keys(raw).filter((k) => String(Number(k)) === k).map(Number).sort((a, b) => a - b).map((k) => raw[k]);
  } else if (typeof raw === "string") arr = [raw];
  const out = arr.map((v) => String(v ?? ""));
  const legacy = String(sys?.DamageFormula ?? "").trim();
  if (legacy && !out.some((v) => v.trim() === legacy)) out.unshift(legacy);
  return out.filter((v) => v.trim());
}
function setDamageFormulas(sys, arr) {
  sys.DamageFormulas = arr.map((v) => String(v ?? ""));
  sys.DamageFormula = String(arr[0] ?? "");
}

const CHAR_WORDS = /\b(Strength|Dexterity|Stamina|Accuracy|Will|Knowledge|Charisma|Seduction|Leadership|Faith|Medicine|Magic|Stealth|Multiplier)\b/g;
export function prettyFormula(f) {
  return String(f || "")
    .replace(CHAR_WORDS, (m) => (m === "Multiplier" ? "Множитель" : CHAR[m]))
    .replace(/@/g, "")
    .replace(/\s*[*×]\s*/g, " × ")
    .replace(/\s+/g, " ")
    .trim();
}
export const hasLetters = (f) => /[A-Za-zА-Яа-яЁё]/.test(String(f ?? ""));
const MULT_WORD = /(множитель|multiplier)/i;

/* Вычислить формулу так же, как это делает система в бою */
export function evalDamage(f, actor, sys) {
  if (!String(f ?? "").trim()) return 0;
  try { return evaluateDamageFormula(f, actor, { system: sys }); } catch (e) { return 0; }
}
export function evalRange(f, actor, sys) {
  if (!String(f ?? "").trim()) return 0;
  try { return evaluateRangeFormula(f, actor, { system: sys }); } catch (e) { return 0; }
}
/* КС: если в формуле несколько частей через запятую, система берёт последнюю */
const dcPart = (f) => {
  const s = String(f ?? "").trim();
  return s.includes(",") ? (s.split(",").map((t) => t.trim()).filter(Boolean).pop() || "") : s;
};
export function evalDC(f, actor, sys) { return evalDamage(dcPart(f), actor, sys); }

const LEAD = /^(\s*)(\d+(?:[.,]\d+)?)/;
const MULT = /[*×]\s*(\d+(?:[.,]\d+)?)/;

export function leadingNumber(f) { const m = String(f || "").match(LEAD); return m ? num(m[2]) : null; }
export function bumpLeading(f, by) {
  const s = String(f || "");
  if (LEAD.test(s)) return s.replace(LEAD, (_, sp, n) => `${sp}${fmtNum(num(n) + by)}`);
  return s.trim() ? `${by} + ${s.trim()}` : String(by);
}
function bumpDC(f, by) {
  const s = String(f || "");
  if (!s.includes(",")) return bumpLeading(s, by);
  const i = s.lastIndexOf(",");
  return `${s.slice(0, i + 1)} ${bumpLeading(s.slice(i + 1).trim(), by)}`;
}
export function formulaMult(f) {
  const s = String(f || "");
  if (MULT_WORD.test(s)) return null; // множитель берётся из поля Multiplier
  const m = s.match(MULT);
  return m ? num(m[1]) : null;
}
export function bumpMult(f, by) { return String(f).replace(MULT, (_, n) => `* ${fmtNum(num(n) + by)}`); }

function plural(n, forms) {
  const a = Math.abs(n) % 100, b = a % 10;
  if (a > 10 && a < 20) return forms[2];
  if (b > 1 && b < 5) return forms[1];
  if (b === 1) return forms[0];
  return forms[2];
}
export function bumpDuration(text, by) {
  return String(text).replace(/^(\s*)(\d+)(\s*)(ход\S*|раунд\S*|минут\S*|час\S*)?/i, (_, sp, n, gap, word) => {
    const v = num(n) + by;
    if (!word) return `${sp}${v}${gap}`;
    const w = word.toLowerCase();
    const forms = w.startsWith("ход") ? ["ход", "хода", "ходов"]
      : w.startsWith("раунд") ? ["раунд", "раунда", "раундов"]
        : w.startsWith("час") ? ["час", "часа", "часов"]
          : ["минута", "минуты", "минут"];
    return `${sp}${v}${gap}${plural(v, forms)}`;
  });
}

function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }
export function fmtNum(n) { return Number.isInteger(n) ? String(n) : String(Number(n.toFixed(2))).replace(".", ","); }
export const hidden = (s, key) => !!(s?.hiddenDefaults && Object.prototype.hasOwnProperty.call(s.hiddenDefaults, key));

/* additionalFields тоже бывает объектом {0:…} */
export function additionalFields(sys) {
  const raw = sys?.additionalFields;
  const arr = Array.isArray(raw) ? raw : (raw && typeof raw === "object")
    ? Object.keys(raw).sort((a, b) => Number(a) - Number(b)).map((k) => raw[k]) : [];
  return arr.map((f) => (f && typeof f === "object" ? f : {}));
}
const NUMERIC_VALUE = /^\s*[+-]?\d+(?:[.,]\d+)?\s*$/;

/* Использует ли способность множитель */
export function multInfo(s) {
  const forms = damageFormulas(s);
  const byWord = forms.some((f) => MULT_WORD.test(f));
  const lit = forms.length ? formulaMult(forms[0]) : null;
  if (byWord) return { kind: "field", value: num(s.Multiplier) };
  if (lit !== null) return { kind: "literal", value: lit };
  return null;
}

/* =========================================================================
   Варианты улучшения
   Каждый вариант знает, что поменяет в system и как это выглядит «было → станет».
   Список строится из реальных полей способности: нет зоны — нет варианта «зона».
   ========================================================================= */
export function buildOptions(item, actor) {
  const s = sysOf(item);
  const c = circleOf(item);
  const max = maxLevel(item);
  const out = [];
  const impactWord = impactWordOf(s.DamageMode);
  const forms = damageFormulas(s);

  if (!hidden(s, "DamageFormula")) {
    forms.forEach((f, idx) => {
      const by = STEP.damage[c];
      const nf = bumpLeading(f, by);
      const after = { ...s }; setDamageFormulas(after, forms.map((x, i) => (i === idx ? nf : x)));
      out.push({
        key: `damage:${idx}`, kind: "damage", icon: "burst",
        title: forms.length > 1 ? `${cap(impactWord)} · формула ${idx + 1}` : cap(impactWord),
        delta: `+${by}`,
        from: evalDamage(f, actor, s), to: evalDamage(nf, actor, after),
        fromNote: hasLetters(f) ? prettyFormula(f) : "", toNote: hasLetters(nf) ? prettyFormula(nf) : "",
        apply: (sys, times) => {
          const arr = damageFormulas(sys);
          let x = arr[idx] ?? f;
          for (let i = 0; i < times; i++) x = bumpLeading(x, by);
          arr[idx] = x;
          setDamageFormulas(sys, arr);
        }
      });
    });
    if (!forms.length && num(s.Damage) > 0) {
      const by = STEP.damage[c];
      out.push({
        key: "damage:value", kind: "damage", icon: "burst", title: cap(impactWord), delta: `+${by}`,
        from: num(s.Damage), to: num(s.Damage) + by,
        apply: (sys, times) => { sys.Damage = num(sys.Damage) + by * times; }
      });
    }
  }

  const mi = multInfo(s);
  if (mi && !hidden(s, "DamageFormula")) {
    const by = STEP.mult[c];
    const can1 = mi.value + by <= max, can2 = mi.value + 2 * by <= max;
    const after = { ...s };
    if (mi.kind === "field") after.Multiplier = mi.value + by;
    else setDamageFormulas(after, forms.map((f) => (formulaMult(f) !== null ? bumpMult(f, by) : f)));
    const base = forms[0] ?? "";
    const baseAfter = damageFormulas(after)[0] ?? "";
    out.push({
      key: "mult", kind: "mult", icon: "times",
      title: "Множитель характеристики", delta: `×${by}`,
      from: `×${fmtNum(mi.value)}`, to: `×${fmtNum(mi.value + by)}`,
      fromNote: `${impactWord} ${evalDamage(base, actor, s)}`, toNote: `${impactWord} ${evalDamage(baseAfter, actor, after)}`,
      disabled: !can1 ? `Множитель не выше макс. уровня (${max})` : null,
      maxTimes: can2 ? 2 : 1,
      apply: (sys, times) => {
        if (mi.kind === "field") sys.Multiplier = num(sys.Multiplier) + by * times;
        else {
          setDamageFormulas(sys, damageFormulas(sys).map((f) => (formulaMult(f) !== null ? bumpMult(f, by * times) : f)));
          if (num(sys.Multiplier) > 0) sys.Multiplier = num(sys.Multiplier) + by * times;
        }
      }
    });
  }

  if (!hidden(s, "Range") && !hidden(s, "RangeFormula") && (String(s.RangeFormula ?? "").trim() || num(s.Range) > 0)) {
    const by = STEP.range[c];
    const rf = String(s.RangeFormula ?? "").trim();
    const from = rf ? evalRange(rf, actor, s) : num(s.Range);
    out.push({
      key: "range", kind: "range", icon: "range", title: "Дальность", delta: `+${by} кл.`,
      from: `${from} кл.`, to: `${from + by} кл.`,
      fromNote: hasLetters(rf) ? prettyFormula(rf) : "",
      toNote: hasLetters(rf) ? prettyFormula(bumpLeading(rf, by)) : "",
      apply: (sys, times) => {
        if (String(sys.RangeFormula ?? "").trim()) sys.RangeFormula = bumpLeading(sys.RangeFormula, by * times);
        else sys.Range = num(sys.Range) + by * times;
      }
    });
  }

  if (!hidden(s, "AreaSize") && num(s.AreaSize) > 0) {
    const by = STEP.aoe[c];
    out.push({
      key: "aoe", kind: "aoe", icon: "aoe", title: "Зона поражения", delta: `+${by} кл.`,
      from: `${fmtNum(num(s.AreaSize))} кл.`, to: `${fmtNum(num(s.AreaSize) + by)} кл.`,
      apply: (sys, times) => { sys.AreaSize = num(sys.AreaSize) + by * times; }
    });
  }

  if (!hidden(s, "SaveDCFormula") && String(s.SaveDCFormula ?? "").trim()) {
    const nf = bumpDC(s.SaveDCFormula, 1);
    out.push({
      key: "dc", kind: "dc", icon: "shield", title: "Сложность проверки для врагов", delta: "+1",
      from: evalDC(s.SaveDCFormula, actor, s), to: evalDC(nf, actor, s),
      fromNote: hasLetters(dcPart(s.SaveDCFormula)) ? prettyFormula(dcPart(s.SaveDCFormula)) : "",
      toNote: hasLetters(dcPart(nf)) ? prettyFormula(dcPart(nf)) : "",
      apply: (sys, times) => { sys.SaveDCFormula = bumpDC(sys.SaveDCFormula, times); }
    });
  }

  if (!hidden(s, "EffectThreshold") && num(s.EffectThreshold) > 1) {
    const by = STEP.down[c];
    const to = Math.max(1, num(s.EffectThreshold) - by);
    out.push({
      key: "effect", kind: "effect", icon: "down", title: "Порог срабатывания эффекта", delta: `−${by}`,
      from: num(s.EffectThreshold), to,
      fromNote: "эффект срабатывает от", toNote: "эффект срабатывает от",
      maxTimes: num(s.EffectThreshold) - 2 * by >= 1 ? 2 : 1,
      apply: (sys, times) => { sys.EffectThreshold = Math.max(1, num(sys.EffectThreshold) - by * times); }
    });
  }

  if (!hidden(s, "UsageThreshold") && num(s.UsageThreshold) > 0) {
    const by = STEP.down[c];
    out.push({
      key: "usage", kind: "usage", icon: "down", title: "Условие применения", delta: `−${by}`,
      from: num(s.UsageThreshold), to: Math.max(0, num(s.UsageThreshold) - by),
      fromNote: "минимум на броске", toNote: "минимум на броске",
      maxTimes: num(s.UsageThreshold) - 2 * by >= 0 ? 2 : 1,
      apply: (sys, times) => { sys.UsageThreshold = Math.max(0, num(sys.UsageThreshold) - by * times); }
    });
  }

  if (!hidden(s, "Duration") && /^\s*\d+/.test(String(s.Duration ?? ""))) {
    out.push({
      key: "duration", kind: "duration", icon: "hourglass", title: "Длительность эффекта", delta: "+1",
      from: String(s.Duration).trim(), to: bumpDuration(String(s.Duration).trim(), 1),
      apply: (sys, times) => { sys.Duration = bumpDuration(sys.Duration, times); }
    });
  }

  additionalFields(s).forEach((f, idx) => {
    if (f.hidden || !NUMERIC_VALUE.test(String(f.value ?? ""))) return;
    const raw = String(f.value).trim();
    const v = num(raw.replace("+", ""));
    const sign = raw.startsWith("+") ? "+" : "";
    out.push({
      key: `bonus:${idx}`, kind: "bonus", icon: "plus", title: String(f.name || `Поле ${idx + 1}`), delta: "+1",
      from: `${sign}${fmtNum(v)}`, to: `${sign}${fmtNum(v + 1)}`,
      apply: (sys, times) => {
        const arr = additionalFields(sys).map((x) => ({ ...x }));
        if (!arr[idx]) return;
        const cur = num(String(arr[idx].value).replace("+", ""));
        arr[idx].value = `${sign}${fmtNum(cur + times)}`;
        sys.additionalFields = arr;
      }
    });
  });

  out.push({
    key: "custom", kind: "custom", icon: "pen", title: "Другое улучшение", delta: "заявка",
    from: "", to: "", custom: true, maxTimes: 1,
    note: "Опиши, что меняется. Уйдёт ГМу на согласование."
  });

  return out;
}

/* Применить выбор к копии system. picks: [{key, times}] */
export function applyPicks(item, actor, picks) {
  const before = clone(sysOf(item));
  const sys = clone(sysOf(item));
  const opts = buildOptions(item, actor);
  for (const p of picks) {
    const o = opts.find((x) => x.key === p.key);
    if (o?.apply) o.apply(sys, p.times || 1);
  }
  return { before, after: sys };
}

/* Значение «станет» для одного варианта, взятого times раз (для карточек и истории) */
export function pickResult(item, actor, key, times = 1) {
  const { after } = applyPicks(item, actor, [{ key, times }]);
  const o = buildOptions({ type: item?.type, system: after }, actor).find((x) => x.key === key);
  return o ? o.from : null;
}

export function doubleDelta(d) { return String(d).replace(/(\d+)/, (n) => String(Number(n) * 2)); }

/* =========================================================================
   Изменённые поля
   ========================================================================= */
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/* Патч обновления: только поля улучшений, которые реально поменялись */
export function diffPatch(before, after) {
  const patch = {};
  for (const k of UPGRADE_FIELDS) {
    if (!same(before?.[k], after?.[k])) patch[k] = clone(after?.[k]);
  }
  return patch;
}

/* Значения тех же полей «до» — чтобы откатить */
export function pickFields(sys, keys) {
  const out = {};
  for (const k of keys) out[k] = clone(sys?.[k] ?? null);
  return out;
}

/* =========================================================================
   Версии способности
   Версии — исходная способность и её варианты: версии, которые ГМ сделал в листе
   или привёз паком из компендиума, и варианты Эволюции. Это одна система.
   На актёре вариант ссылается на исходную через flags.Order.leveling.evolutionOf
   (уровень, тренировки и история — у исходной), общая метка пака —
   flags.Order.versions = { group, label, primary }.
   ========================================================================= */
export function versionFlags(item) {
  const f = item?.flags?.Order?.versions ?? {};
  return { group: f.group ? String(f.group) : null, label: String(f.label ?? "").trim(), primary: !!f.primary };
}

/* Подпись версии: метка ГМа, иначе хвост имени после имени исходной, иначе «Базовая» / «Версия» */
export function versionLabel(item, root = null) {
  const { label } = versionFlags(item);
  if (label) return label;
  if (!isVariant(item)) return "Базовая";
  const name = String(item?.name ?? ""), rn = String(root?.name ?? "");
  if (rn && name.startsWith(rn)) {
    const rest = name.slice(rn.length).replace(/^[\s:·—–(-]+/, "").replace(/[)\s]+$/, "");
    if (rest) return rest;
  }
  return "Версия";
}

/* Список из компендиума (папка круга, индекс): по одной записи на семью версий — основу.
   Если основы в списке нет, остаётся первая версия семьи. Записи без группы не трогаем.
   flagsOf(e) → { group, primary }; по умолчанию читает flags.Order.versions документа или записи индекса. */
export function familyHeads(list, flagsOf = versionFlags) {
  const arr = Array.isArray(list) ? list : [...(list ?? [])];
  const head = new Map();
  for (const e of arr) {
    const f = flagsOf(e) ?? {};
    if (!f.group) continue;
    const cur = head.get(f.group);
    if (!cur || (f.primary && !(flagsOf(cur) ?? {}).primary)) head.set(f.group, e);
  }
  return arr.filter((e) => { const g = (flagsOf(e) ?? {}).group; return !g || head.get(g) === e; });
}

/* Подписи всех версий семьи в списке, основа первой: ["Базовый", "Усиленный"] */
export function familyLabels(list, item, flagsOf = versionFlags, labelOf = (e) => versionFlags(e).label) {
  const g = (flagsOf(item) ?? {}).group;
  if (!g) return [];
  return [...(list ?? [])].filter((e) => (flagsOf(e) ?? {}).group === g)
    .sort((a, b) => Number(!!(flagsOf(b) ?? {}).primary) - Number(!!(flagsOf(a) ?? {}).primary))
    .map((e) => String(labelOf(e) ?? "").trim()).filter(Boolean);
}

/* То же улучшение для версии. Улучшение применяется к её собственным полям:
   +5 урона у исходной даёт +5 и версии, даже если формулы у них разные.
   Урон — формула с тем же номером (или единственная, если и у исходной одна);
   доп. поле — по имени; остальное — тот же вид улучшения. Чего у версии нет — пропускаем. */
export function picksForVersion(rootItem, versionItem, actor, picks) {
  const rootOpts = buildOptions(rootItem, actor);
  const vOpts = buildOptions(versionItem, actor);
  const usable = (k) => vOpts.some((o) => o.key === k && !o.custom && !o.disabled);
  const out = [], skipped = [];
  for (const p of picks ?? []) {
    if (!p || p.key === "custom") continue;
    const [kind, idx] = String(p.key).split(":");
    let key = null;
    if (kind === "damage") {
      const rootDmg = rootOpts.filter((o) => o.kind === "damage");
      const vDmg = vOpts.filter((o) => o.kind === "damage");
      if (usable(p.key)) key = p.key;
      else if (idx === "value" && usable("damage:0")) key = "damage:0";
      else if (idx === "0" && usable("damage:value")) key = "damage:value";
      else if (rootDmg.length === 1 && vDmg.length === 1) key = vDmg[0].key;
    } else if (kind === "bonus") {
      const name = String(additionalFields(sysOf(rootItem))[Number(idx)]?.name ?? "");
      const j = additionalFields(sysOf(versionItem)).findIndex((f) => String(f.name ?? "") === name);
      if (j >= 0 && usable(`bonus:${j}`)) key = `bonus:${j}`;
    } else if (usable(p.key)) key = p.key;
    if (key) out.push({ key, times: p.times || 1 });
    else skipped.push(rootOpts.find((o) => o.key === p.key)?.title ?? p.key);
  }
  return { picks: out, skipped };
}

/* ---------- правка ГМа: «только эта версия» или «на все версии» ---------- */
const NO_SYNC = new Set(["Level", "filledSegments", "noTraining"]);
export const FIELD_LABEL = {
  Damage: "Урон", DamageFormula: "Урон", DamageFormulas: "Урон", Multiplier: "Множитель",
  Range: "Дальность", RangeFormula: "Дальность", AreaSize: "Зона", AreaShape: "Форма зоны",
  AreaWidth: "Ширина зоны", AreaAngle: "Угол зоны", AreaPersistent: "Зона остаётся", AreaColor: "Цвет зоны",
  SaveDCFormula: "Сложность проверки", SaveAbility: "Проверка", SaveAbilities: "Проверка",
  EffectThreshold: "Порог эффекта", UsageThreshold: "Условие применения", Duration: "Длительность",
  UsageCost: "Цена применения", ActionCost: "Действия", Cooldown: "Перезарядка", Effects: "Эффекты",
  DeliveryType: "Способ применения", DeliveryPipeline: "Способ применения", RollFormulas: "Броски",
  EffectConditions: "Эффект", UsageConditions: "Условия применения", additionalFields: "Доп. поля",
  description: "Описание", Circle: "Круг", TypeOFAbility: "Тип", tags: "Теги", isRacial: "Расовый",
  displayFields: "Показ полей", hiddenDefaults: "Скрытые поля", SummonActorUuid: "Призыв",
  SummonCount: "Призыв", SummonDeleteOnExpiry: "Призыв", SummonDisposition: "Призыв", DamageMode: "Тип воздействия"
};
export const fieldLabel = (k) => FIELD_LABEL[k] ?? k;

/* Какие поля system поменялись (верхний уровень, без уровня и шкалы) */
export function changedSystemKeys(before, after) {
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  return [...keys].filter((k) => !NO_SYNC.has(k) && !same(before?.[k], after?.[k]));
}

const isNumLike = (v) => typeof v === "number" || (typeof v === "string" && NUMERIC_VALUE.test(v));
const numOf = (v) => num(String(v ?? "").replace("+", ""));
const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);

/* Перенести одну правку (было b → стало a) на значение версии s.
   Совпадало с «было» — ставим «стало». Число или формула с ведущим числом — тот же сдвиг
   (урон 10 → 15 у одной версии даёт +5 и другой). Массивы и объекты — поштучно. Иначе — «стало». */
export function propagateValue(b, a, s) {
  if (same(b, a)) return clone(s ?? null);
  if (s === undefined || same(s, b)) return clone(a ?? null);
  if (isNumLike(b) && isNumLike(a) && isNumLike(s)) {
    const v = numOf(s) + (numOf(a) - numOf(b));
    if (typeof s === "number") return v;
    return `${String(s).trim().startsWith("+") && v >= 0 ? "+" : ""}${fmtNum(v)}`;
  }
  if (typeof b === "string" && typeof a === "string" && typeof s === "string") {
    const lb = leadingNumber(b), la = leadingNumber(a);
    const restB = b.replace(LEAD, "$1").trim(), restA = a.replace(LEAD, "$1").trim();
    if (lb !== null && la !== null && restB === restA && leadingNumber(s) !== null) return bumpLeading(s, la - lb);
    return a;
  }
  if (Array.isArray(a) && Array.isArray(s)) {
    const bb = Array.isArray(b) ? b : [];
    const out = s.map((x) => clone(x));
    a.forEach((av, i) => {
      if (i >= bb.length) out.push(clone(av));
      else if (i < out.length) out[i] = propagateValue(bb[i], av, out[i]);
    });
    for (let i = bb.length - 1; i >= a.length; i--) if (i < out.length && same(out[i], bb[i])) out.splice(i, 1);
    return out;
  }
  if (isObj(a) && isObj(s)) {
    const bb = isObj(b) ? b : {};
    const out = clone(s);
    for (const k of new Set([...Object.keys(bb), ...Object.keys(a)])) {
      if (!(k in a)) { if (same(out[k], bb[k])) delete out[k]; continue; }
      out[k] = propagateValue(bb[k], a[k], out[k]);
    }
    return out;
  }
  return clone(a ?? null);
}

/* Доп. поля сопоставляем по имени: у версий порядок может отличаться */
function propagateFields(b, a, s) {
  const bb = additionalFields({ additionalFields: b }), aa = additionalFields({ additionalFields: a });
  const ss = additionalFields({ additionalFields: s }).map((x) => ({ ...x }));
  aa.forEach((af, i) => {
    const bf = bb[i];
    if (bf && same(bf, af)) return;
    const name = String((bf ?? af).name ?? "");
    const j = ss.findIndex((x) => String(x.name ?? "") === name);
    if (!bf) { if (j < 0) ss.push(clone(af)); return; }
    if (j >= 0) ss[j] = propagateValue(bf, af, ss[j]);
  });
  bb.slice(aa.length).forEach((bf) => {
    const j = ss.findIndex((x) => String(x.name ?? "") === String(bf.name ?? "") && same(x.value, bf.value));
    if (j >= 0) ss.splice(j, 1);
  });
  return ss;
}

/* Патч для версии: та же правка, перенесённая на её поля */
export function propagateEdit(before, after, sibling, keys = changedSystemKeys(before, after)) {
  const patch = {};
  for (const k of keys) {
    if (NO_SYNC.has(k)) continue;
    const v = k === "additionalFields"
      ? propagateFields(before?.[k], after?.[k], sibling?.[k])
      : propagateValue(before?.[k], after?.[k], sibling?.[k]);
    if (!same(v, sibling?.[k])) patch[k] = v;
  }
  return patch;
}

/* Короткая строка значения для плашки «Изменено: Урон 10 → 15». null — значение длинное, пишем «изменено» */
export function shortValue(v, key = "") {
  if (key === "description" || key === "EffectConditions" || key === "UsageConditions") return null;
  if (v === null || v === undefined || v === "") return "—";
  if (typeof v === "boolean") return v ? "да" : "нет";
  if (typeof v === "object") {
    const arr = Array.isArray(v) ? v : Object.values(v);
    const parts = arr.map((x) => (x && typeof x === "object"
      ? (x.name !== undefined ? `${x.name}${x.value !== undefined && x.value !== "" ? ` ${x.value}` : ""}` : null)
      : prettyFormula(String(x)))).filter(Boolean);
    const s = parts.join(", ");
    return s ? (s.length > 42 ? `${s.slice(0, 41)}…` : s) : null;
  }
  const s = prettyFormula(String(v).replace(/<[^>]+>/g, " "));
  return s.length > 42 ? `${s.slice(0, 41)}…` : s;
}

export function editSummary(before, after, keys = changedSystemKeys(before, after)) {
  const seen = new Set();
  const out = [];
  for (const k of keys) {
    if (k === "DamageFormula" && keys.includes("DamageFormulas")) continue;
    const label = fieldLabel(k);
    if (seen.has(label)) continue;
    seen.add(label);
    out.push({ key: k, label, from: shortValue(before?.[k], k), to: shortValue(after?.[k], k) });
  }
  return out;
}

/* Сдвиг уровня и шкалы при уровне «за О.М.П.»: как в мастере ранга, О.О. сохраняются, кроме максимума */
export function levelByAward(item) {
  const max = maxLevel(item);
  const level = num(sysOf(item).Level);
  if (level >= max) return null;
  const next = level + 1;
  const filled = next >= max ? 0 : Math.min(num(sysOf(item).filledSegments), Math.max(0, segmentsFor(item, next) - 1));
  return { level: next, filled };
}
