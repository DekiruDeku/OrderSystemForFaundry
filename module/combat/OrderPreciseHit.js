/* =========================================================================
   ОПБСАН · ЭМП — эффект меткого попадания (рулбук, «Система огнестрельного оружия»)

   Оружие дальнего боя хранит настройку в system.PreciseHit:
     { weaponType, effect, grade, threshold, armorIgnore, durability,
       minBullets, maxArmor, cells, name, text }
   Тип оружия задаёт стандартный ЭМП; редкое или уникальное оружие может взять любой
   другой эффект или «Свой эффект» с текстом.

   Срабатывание: попадание, и итог броска атаки со всеми бонусами ≥ порога.
   Крит и ЭМП срабатывают вместе (с. 139).

   Здесь только данные и расчёт, без Foundry UI: модуль используют лист предмета,
   поток дальнего боя (module/combat/OrderRange.js) и тесты в node.
   ========================================================================= */

/** Ступени эффекта. Пока описаны только у «Выстрела в брешь». */
export const PRECISE_GRADES = Object.freeze({
  simple: { label: "Простой" },
  base: { label: "" },
  advanced: { label: "Продвинутый" }
});

/**
 * Эффекты. defaults — значения при выборе эффекта; byGrade — поправки ступени.
 * auto — что система делает сама (подсказка на листе).
 */
export const PRECISE_EFFECTS = Object.freeze({
  none: { label: "Нет", defaults: {}, auto: "" },
  breach: {
    label: "Выстрел в брешь",
    defaults: { grade: "simple", threshold: 22, armorIgnore: 10 },
    byGrade: { simple: { threshold: 22, armorIgnore: 10 }, base: { threshold: 24, armorIgnore: 15 }, advanced: { threshold: 26, armorIgnore: 20 } },
    auto: "Броня цели уменьшается при расчёте урона."
  },
  shatter: {
    label: "Разбивающий выстрел",
    defaults: { grade: "simple", threshold: 22, durability: 1, minBullets: 3, maxArmor: 30 },
    auto: "В карточке урона появляется кнопка снятия прочности брони цели."
  },
  spoil: {
    label: "Портящий выстрел",
    defaults: { grade: "simple", threshold: 24, durability: 2 },
    auto: "Вместо урона: кнопка снятия прочности, предмет с модулем выбирается в окне."
  },
  knockback: {
    label: "Отталкивающий выстрел",
    defaults: { grade: "base", threshold: 22, cells: 2 },
    auto: "Кнопка отталкивает токен цели от стрелка с учётом стен."
  },
  instant: {
    label: "Мгновенный выстрел",
    defaults: { grade: "base", threshold: 24 },
    auto: "Кнопка повторного выстрела. Раз за раунд, отметка ставится сама."
  },
  aimed: {
    label: "Прицельный выстрел",
    defaults: { grade: "base", threshold: 24 },
    auto: "При защите ненадёжное укрытие не учитывается."
  },
  careful: {
    label: "Осторожный выстрел",
    defaults: { grade: "base", threshold: 24 },
    auto: "Напоминание в карточке атаки по области."
  },
  custom: {
    label: "Свой эффект",
    defaults: { grade: "base", threshold: 24 },
    auto: "Только текст в карточке атаки."
  }
});

/** Типы оружия и их стандартный ЭМП (список автора правил) */
export const PRECISE_WEAPON_TYPES = Object.freeze([
  { key: "pistol", label: "Пистолет", effect: "breach", grade: "simple" },
  { key: "smg", label: "Пистолет-пулемёт", effect: "shatter", grade: "simple" },
  { key: "rifle", label: "Штурмовая винтовка", effect: "shatter", grade: "simple" },
  { key: "marksman", label: "Марксманская винтовка", effect: "spoil", grade: "simple" },
  { key: "shotgun", label: "Дробовик", effect: "knockback" },
  { key: "revolver", label: "Револьвер", effect: "instant" },
  { key: "sniper", label: "Снайперская винтовка", effect: "aimed" },
  { key: "mg", label: "Пулемёт", effect: "shatter", grade: "simple" },
  { key: "launcher", label: "Гранатомёт", effect: "careful" },
  { key: "bow", label: "Лук", effect: "breach", grade: "simple" },
  { key: "crossbow", label: "Арбалет", effect: "breach", grade: "simple" },
  { key: "other", label: "Другое", effect: "none" }
]);

const BASE = Object.freeze({
  weaponType: "", effect: "none", grade: "base",
  threshold: 24, armorIgnore: 0, durability: 1, minBullets: 0, maxArmor: 0, cells: 2,
  name: "", text: ""
});

const int = (v, d = 0) => {
  const n = Math.trunc(Number(v));
  return Number.isFinite(n) ? n : d;
};
const clampInt = (v, lo, hi, d) => Math.min(hi, Math.max(lo, int(v, d)));

const lowerFirst = (s) => (s ? s.charAt(0).toLowerCase() + s.slice(1) : s);

/** Значения эффекта (с поправкой ступени) */
function effectDefaults(effect, grade) {
  const def = PRECISE_EFFECTS[effect] ?? PRECISE_EFFECTS.none;
  const g = grade ?? def.defaults.grade ?? "base";
  return { ...BASE, ...def.defaults, ...(def.byGrade?.[g] ?? {}), effect, grade: g };
}

/** Настройка по типу оружия: его стандартный эффект и ступень */
export function presetForWeaponType(weaponType) {
  const wt = PRECISE_WEAPON_TYPES.find((w) => w.key === weaponType);
  if (!wt) return { ...BASE };
  return { ...effectDefaults(wt.effect, wt.grade), weaponType: wt.key };
}

/** Привести сырое system.PreciseHit к полной настройке */
export function normalizePreciseHit(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const effect = PRECISE_EFFECTS[r.effect] ? r.effect : "none";
  const grade = PRECISE_GRADES[r.grade] ? r.grade : undefined;
  const base = effectDefaults(effect, grade);
  const pick = (k, lo, hi) => (r[k] === undefined || r[k] === "" || r[k] === null ? base[k] : clampInt(r[k], lo, hi, base[k]));
  return {
    weaponType: PRECISE_WEAPON_TYPES.some((w) => w.key === r.weaponType) ? r.weaponType : "",
    effect,
    grade: base.grade,
    threshold: pick("threshold", 1, 99),
    armorIgnore: pick("armorIgnore", 0, 999),
    durability: pick("durability", 0, 99),
    minBullets: pick("minBullets", 0, 99),
    maxArmor: pick("maxArmor", 0, 999),
    cells: pick("cells", 0, 20),
    name: String(r.name ?? "").trim().slice(0, 80),
    text: String(r.text ?? "").trim().slice(0, 600)
  };
}

/**
 * Применить правку поля на листе. Смена типа оружия ставит его стандартный ЭМП,
 * смена эффекта или ступени — значения этого эффекта; остальные поля правятся как есть.
 */
export function applyPreciseHitEdit(raw, key, value) {
  const cur = normalizePreciseHit(raw);
  if (key === "weaponType") return normalizePreciseHit(presetForWeaponType(String(value)));
  if (key === "effect") {
    const next = effectDefaults(PRECISE_EFFECTS[value] ? value : "none");
    return normalizePreciseHit({ ...next, weaponType: cur.weaponType, name: value === "custom" ? cur.name : "", text: value === "custom" ? cur.text : "" });
  }
  if (key === "grade") {
    const next = effectDefaults(cur.effect, PRECISE_GRADES[value] ? value : "base");
    return normalizePreciseHit({ ...cur, ...next, weaponType: cur.weaponType, name: cur.name, text: cur.text });
  }
  return normalizePreciseHit({ ...cur, [key]: value });
}

/** «Простой выстрел в брешь», «Мгновенный выстрел», своё имя */
export function preciseHitName(cfg) {
  const c = normalizePreciseHit(cfg);
  if (c.effect === "none") return "";
  if (c.effect === "custom") return c.name || "Свой эффект";
  const label = PRECISE_EFFECTS[c.effect].label;
  const g = PRECISE_GRADES[c.grade]?.label ?? "";
  return g ? `${g} ${lowerFirst(label)}` : label;
}

const cellsWord = (n) => {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return "клеток";
  if (b === 1) return "клетку";
  if (b >= 2 && b <= 4) return "клетки";
  return "клеток";
};

/** Описание эффекта для листа и карточки атаки */
export function describePreciseHit(cfg) {
  const c = normalizePreciseHit(cfg);
  const th = `${c.threshold}+`;
  switch (c.effect) {
    case "breach":
      return `Попадание на ${th} игнорирует ${c.armorIgnore} брони цели.`;
    case "shatter":
      return `Попадание на ${th}${c.minBullets > 0 ? ` очередью от ${c.minBullets} пуль` : ""} снижает запас прочности брони цели на ${c.durability}.`
        + (c.maxArmor > 0 ? ` Не действует на броню ${c.maxArmor} и выше.` : "");
    case "spoil":
      return `Попадание на ${th} вместо урона снижает запас прочности одного модуля врага на ${c.durability}. Модуль может стоять в оружии или броне.`;
    case "knockback":
      return `Попадание на ${th} отталкивает цель на ${c.cells} ${cellsWord(c.cells)} от стрелка. Цель не провоцирует Наказания.`;
    case "instant":
      return `Попадание на ${th}: стрелок может выстрелить ещё раз мгновенным действием. Не чаще раза за раунд и не во время Приговора.`;
    case "aimed":
      return `Попадание на ${th}: враг не получает бонус к защите от ненадёжного укрытия.`;
    case "careful":
      return `Попадание на ${th}: одна цель в зоне взрыва получает Преимущество на проверку против эффектов снаряда.`;
    case "custom":
      return c.text ? `Попадание на ${th}: ${lowerFirst(c.text)}` : `Попадание на ${th}.`;
    default:
      return "";
  }
}

/**
 * Сработал ли ЭМП. Попадание проверяет вызывающий код; здесь — порог и условия эффекта.
 * @param {object} cfg          system.PreciseHit
 * @param {object} o
 * @param {number} o.attackTotal  итог броска атаки со всеми бонусами
 * @param {number} [o.bullets=1]  пуль в атаке (очередь)
 * @param {number|null} [o.targetArmor=null] показатель брони цели, если известен
 * @returns {{ on: boolean, effect: string, name: string, threshold: number, triggered: boolean,
 *            reason: string, armorIgnore: number, durability: number, cells: number, text: string }}
 */
export function resolvePreciseHit(cfg, { attackTotal = 0, bullets = 1, targetArmor = null } = {}) {
  const c = normalizePreciseHit(cfg);
  const on = c.effect !== "none";
  const total = Number(attackTotal) || 0;
  let triggered = on && total >= c.threshold;
  let reason = "";
  if (on && !triggered) reason = `итог ${total} ниже порога ${c.threshold}`;
  if (triggered && c.effect === "shatter") {
    const shots = Math.max(1, int(bullets, 1));
    if (c.minBullets > 0 && shots < c.minBullets) {
      triggered = false;
      reason = `нужно от ${c.minBullets} пуль в атаке, было ${shots}`;
    } else if (c.maxArmor > 0 && targetArmor !== null && Number(targetArmor) >= c.maxArmor) {
      triggered = false;
      reason = `броня цели ${Number(targetArmor)}, эффект не действует на броню ${c.maxArmor} и выше`;
    }
  }
  return {
    on,
    effect: c.effect,
    name: preciseHitName(c),
    threshold: c.threshold,
    triggered,
    reason,
    armorIgnore: triggered && c.effect === "breach" ? c.armorIgnore : 0,
    durability: c.durability,
    cells: c.cells,
    minBullets: c.minBullets,
    maxArmor: c.maxArmor,
    text: describePreciseHit(c)
  };
}

/** Данные для вкладки «ЭМП» на листе оружия */
export function buildPreciseHitView(raw) {
  const c = normalizePreciseHit(raw);
  const def = PRECISE_EFFECTS[c.effect];
  const wt = PRECISE_WEAPON_TYPES.find((w) => w.key === c.weaponType);
  const standard = wt ? wt.effect === c.effect : true;
  return {
    ...c,
    on: c.effect !== "none",
    title: preciseHitName(c),
    description: describePreciseHit(c),
    auto: def?.auto ?? "",
    nonStandard: !!wt && !standard,
    standardName: wt ? preciseHitName(presetForWeaponType(wt.key)) : "",
    weaponTypeLabel: wt?.label ?? "",
    hasGrades: c.effect === "breach" || c.effect === "shatter" || c.effect === "spoil",
    show: {
      armorIgnore: c.effect === "breach",
      durability: c.effect === "shatter" || c.effect === "spoil",
      minBullets: c.effect === "shatter",
      maxArmor: c.effect === "shatter",
      cells: c.effect === "knockback",
      custom: c.effect === "custom"
    },
    weaponTypes: [{ key: "", label: "Не выбран" }, ...PRECISE_WEAPON_TYPES].map((w) => ({ ...w, selected: w.key === c.weaponType })),
    effects: Object.entries(PRECISE_EFFECTS).map(([key, e]) => ({ key, label: e.label, selected: key === c.effect })),
    grades: Object.entries(PRECISE_GRADES).map(([key, g]) => ({ key, label: g.label || "Обычный", selected: key === c.grade }))
  };
}
