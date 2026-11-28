/* Прочность предметов: «Броня», «Оружие ближнего боя», «Оружие дальнего боя».

   Поля в system предмета:
     Durability     — текущая прочность (запас прочности)
     DurabilityMax  — максимальная прочность. 0 — максимум ещё не задан: тогда он
                      считается равным текущей, а при первой правке прочности
                      запоминается (хук preUpdateItem в module/items/OrderDurability.js).

   Правила (рулбук, с. 140): когда запас прочности брони падает до 0, показатель Брони
   тоже равен 0. Броня без заданной прочности (0 из 0) не ломается: так ведут себя
   старые предметы, у которых прочность не заполняли.

   Здесь только чистая логика без Foundry UI: её используют боевые потоки и тесты в node. */

export const DURABLE_TYPES = Object.freeze(["Armor", "meleeweapon", "rangeweapon"]);

export const DURABLE_TYPE_LABELS = Object.freeze({
  Armor: "Броня",
  meleeweapon: "Ближний бой",
  rangeweapon: "Дальний бой"
});

const int = (v) => {
  const n = Math.trunc(Number(v));
  return Number.isFinite(n) ? n : 0;
};

export const isDurableItem = (item) => DURABLE_TYPES.includes(String(item?.type ?? ""));

/** Текущая и максимальная прочность. tracked — прочность у предмета вообще задана. */
export function getDurability(sys) {
  const value = Math.max(0, int(sys?.Durability));
  const rawMax = Math.max(0, int(sys?.DurabilityMax));
  const max = Math.max(rawMax, value);
  const tracked = max > 0;
  return { value, max, tracked, broken: tracked && value <= 0 };
}

/** «5/5» для значков; пустая строка, если прочность не задана */
export function formatDurability(sys) {
  const d = getDurability(sys);
  return d.tracked ? `${d.value}/${d.max}` : "";
}

/** Предмет экипирован: броня надета, оружие в руках (как в инвентаре листа персонажа) */
export function isItemEquipped(item) {
  const s = item?.system ?? {};
  if (s.isEquiped || s.isUsed) return true;
  return ["weapon", "meleeweapon", "rangeweapon"].includes(String(item?.type ?? "")) && !!s.inHand;
}

const TYPE_ORDER = { Armor: 0, meleeweapon: 1, rangeweapon: 2 };

/** Всё экипированное с прочностью: сначала броня, потом оружие */
export function listEquippedDurables(actor) {
  const items = Array.from(actor?.items ?? []);
  return items
    .filter((i) => isDurableItem(i) && isItemEquipped(i))
    .sort((a, b) => (TYPE_ORDER[a.type] - TYPE_ORDER[b.type]) || String(a.name ?? "").localeCompare(String(b.name ?? ""), "ru"));
}

/** Показатель брони предмета с учётом поломки: сломанная броня даёт 0 */
export function armorPotentialOf(item) {
  const s = item?.system ?? {};
  if (getDurability(s).broken) return 0;
  return Number(s.Deffensepotential ?? 0) || 0;
}

/** Броня считается активной: надета и одновременно используется (так считали все потоки урона) */
export const isArmorWorn = (item) => item?.type === "Armor" && !!item.system?.isEquiped && !!item.system?.isUsed;

/** Лучший показатель надетой брони актора (сломанная броня не считается). Без перков. */
export function bestWornArmorValue(actor) {
  let best = 0;
  for (const it of actor?.items ?? []) {
    if (!isArmorWorn(it)) continue;
    best = Math.max(best, armorPotentialOf(it));
  }
  return best;
}

/** Есть ли надетая броня, которая не сломана */
export const hasIntactArmor = (actor) => Array.from(actor?.items ?? []).some((it) => isArmorWorn(it) && !getDurability(it.system).broken);

/** Итог снятия прочности: before → after из max; broke — предмет сломался именно сейчас */
export function computeDurabilityLoss(sys, amount) {
  const d = getDurability(sys);
  const loss = Math.max(0, int(amount));
  const after = Math.max(0, d.value - loss);
  return { before: d.value, after, max: d.max, lost: d.value - after, broke: d.max > 0 && d.value > 0 && after <= 0 };
}

/**
 * Согласовать текущую и максимальную прочность при правке предмета.
 * oldSys — system до правки, change — { Durability?, DurabilityMax? } из правки.
 * Возвращает поправки { Durability?, DurabilityMax? } или null, если править нечего.
 *  · максимум не задан и его не трогают → запоминаем большее из старой и новой прочности;
 *  · текущую подняли выше максимума → максимум растёт вместе с ней;
 *  · максимум опустили ниже текущей → текущая опускается до максимума.
 */
export function durabilityUpdatePatch(oldSys, change) {
  const hasDur = change?.Durability !== undefined;
  const hasMax = change?.DurabilityMax !== undefined;
  if (!hasDur && !hasMax) return null;

  const oldVal = Math.max(0, int(oldSys?.Durability));
  const oldMax = Math.max(0, int(oldSys?.DurabilityMax));
  const askedVal = hasDur ? Math.max(0, int(change.Durability)) : oldVal;
  const askedMax = hasMax ? Math.max(0, int(change.DurabilityMax)) : oldMax;
  let val = askedVal;
  let max = askedMax;

  const durChanged = hasDur && askedVal !== oldVal;
  const maxChanged = hasMax && askedMax !== oldMax;

  if (max <= 0 && !maxChanged) max = Math.max(oldVal, val);
  else if (max > 0 && val > max) {
    if (durChanged && !maxChanged) max = val;
    else val = max;
  }

  const patch = {};
  if (val !== (hasDur ? int(change.Durability) : oldVal)) patch.Durability = val;
  if (max !== (hasMax ? int(change.DurabilityMax) : oldMax)) patch.DurabilityMax = max;
  return Object.keys(patch).length ? patch : null;
}
