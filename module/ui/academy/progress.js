/* Данные для витрин «Академии» без DOM: индекс компендиумов, разбор названий «[Тип] Имя», характеристики
   оружия и брони, владение оружием по перкам «Базовое/Спец. владение - Тип» и модель лестницы кругов
   для маг. прокачки и классовых навыков. Правила кругов берутся из module/leveling/rules.js. */

import * as R from "../../leveling/rules.js";

/* ================================================================== мелочи */

const norm = (s) => String(s ?? "").toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ").trim();

export function plural(n, one, few, many) {
  const a = Math.abs(Number(n) || 0) % 100, b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b === 1) return one;
  if (b >= 2 && b <= 4) return few;
  return many;
}

/** «[Пистолет] Глок-17» → { kind: "Пистолет", name: "Глок-17" } */
export function splitName(name) {
  const s = String(name ?? "").trim();
  const m = s.match(/^\[([^\]]+)\]\s*(.+)$/);
  return m ? { kind: m[1].trim(), name: m[2].trim() } : { kind: "", name: s };
}

/** Документы, которые мастер уже загрузил для вариантов класса: uuid → документ */
export function wizardDocs(app) {
  const out = new Map();
  for (const docs of app?._ccwCache?.courseDocs?.values?.() ?? []) {
    for (const d of Array.isArray(docs) ? docs : []) if (d?.uuid) out.set(d.uuid, d);
  }
  return out;
}

/* ================================================================== индекс компендиума */

const LOADING = new Map();
const READY = new Map();
const FAILED = new Set();

export const packIndexSync = (collection) => READY.get(collection) ?? null;
/** Загрузка индекса завершена: он есть, компендиума нет или чтение упало. Повторно не грузим. */
export const packIndexSettled = (collection) => !collection || READY.has(collection) || FAILED.has(collection) || !game.packs?.get(collection);

/** Индекс с папками; кэшируется на сессию. Для синхронного getData сначала вызвать и дождаться. */
export function ensurePackIndex(collection) {
  if (!collection) return Promise.resolve(null);
  if (READY.has(collection)) return Promise.resolve(READY.get(collection));
  if (FAILED.has(collection)) return Promise.resolve(null);
  if (LOADING.has(collection)) return LOADING.get(collection);
  const pack = game.packs?.get(collection);
  if (!pack) return Promise.resolve(null);
  const job = (async () => {
    const idx = await pack.getIndex({ fields: ["folder", "img", "type", "system.Circle", "system.Level", "system.isPerk", "flags.Order.versions"] });
    const folders = new Map();
    for (const f of pack.folders ?? []) folders.set(f.id, { id: f.id, name: String(f.name ?? ""), parent: f.folder?.id ?? f.folder ?? null });
    const entries = [...idx].map((e) => {
      const v = R.versionFlags(e);
      return {
        uuid: e.uuid || `Compendium.${collection}.Item.${e._id}`,
        id: e._id, name: String(e.name ?? ""), img: e.img || "", type: e.type || "",
        folder: e.folder?.id ?? e.folder ?? null,
        circle: e.system?.Circle, level: e.system?.Level, isPerk: !!e.system?.isPerk,
        // семья версий: в лестнице одна запись (основа), остальные версии приходят вместе с ней
        vgroup: v.group, vprimary: v.primary, vlabel: v.label
      };
    });
    const out = { collection, label: pack.metadata?.label || pack.title || collection, folders, entries, tree: null };
    READY.set(collection, out);
    return out;
  })().catch((err) => {
    console.warn("[Академия] индекс компендиума", collection, err);
    LOADING.delete(collection);
    FAILED.add(collection);
    return null;
  });
  LOADING.set(collection, job);
  return job;
}

function folderChain(ix, folderId) {
  const out = [];
  let id = folderId, guard = 0;
  while (id && guard++ < 16) {
    const f = ix.folders.get(id);
    if (!f) break;
    out.unshift(f);
    id = f.parent;
  }
  return out;
}

const CIRCLE_RX = /^\s*(\d+)/;

/**
 * Дерево «верхняя папка → круг → записи»: «Магия огня / 1 круг», «Священник / 1 Послушник».
 * Подпапки «(шаблон)» и записи «(Оружие) …» пропускаются.
 */
export function circleTree(ix) {
  if (!ix) return new Map();
  if (ix.tree) return ix.tree;
  const tree = new Map();
  for (const e of ix.entries) {
    if (e.type !== "Spell" && e.type !== "Skill") continue;
    if (/^\(оружие\)/i.test(e.name)) continue;
    const ch = folderChain(ix, e.folder);
    if (!ch.length || ch.some((f) => /шаблон/i.test(f.name))) continue;
    const ci = ch.findIndex((f, i) => i > 0 && CIRCLE_RX.test(f.name));
    let circle = ci > 0 ? Number(ch[ci].name.match(CIRCLE_RX)[1]) : NaN;
    if (!Number.isFinite(circle) && e.circle !== undefined && e.circle !== null && e.circle !== "") circle = R.num(e.circle, NaN);
    if (!Number.isFinite(circle)) continue;
    circle = Math.max(0, Math.min(4, Math.trunc(circle)));
    const top = ch[0].name.trim();
    const branch = ci > 0 ? ch[ci].name.replace(CIRCLE_RX, "").replace(/^\s*круг\s*/i, "").trim() : "";
    if (!tree.has(top)) tree.set(top, { name: top, key: norm(top), circles: new Map() });
    const g = tree.get(top);
    if (!g.circles.has(circle)) g.circles.set(circle, []);
    g.circles.get(circle).push({ ...e, circle, school: top, branch });
  }
  // версии одной способности — одна ступень: основа с подписями всех версий
  const famFlags = (e) => ({ group: e.vgroup, primary: e.vprimary });
  for (const g of tree.values()) {
    for (const [c, list] of g.circles) {
      const heads = R.familyHeads(list, famFlags).map((e) => (e.vgroup
        ? { ...e, versions: R.familyLabels(list, e, famFlags, (x) => x.vlabel || x.name) }
        : e));
      heads.sort((a, b) => a.name.localeCompare(b.name, "ru"));
      g.circles.set(c, heads);
    }
  }
  ix.tree = tree;
  return tree;
}

/* ================================================================== школы магии */

const SCHOOL_EL = {
  "антимагия": "el-any", "магия воды": "el-water", "магия воздуха": "el-air", "магия земли": "el-earth", "магия колдовства": "el-hex",
  "магия молнии": "el-bolt", "магия музыки": "el-music", "магия огня": "el-fire", "магия света": "el-light", "магия телекинеза": "el-tk",
  "магия тьмы": "el-dark", "магия хаоса": "el-chaos"
};
export const schoolIcon = (name) => SCHOOL_EL[norm(name)] ?? "i-rune";
export const schoolShort = (name) => String(name ?? "").replace(/^Магия\s+/i, "");

/* ================================================================== оружие и броня */

const isArmorDoc = (doc) => doc?.type === "Armor" || Object.prototype.hasOwnProperty.call(doc?.system ?? {}, "Deffensepotential");
export const isWeaponDoc = (doc) => !isArmorDoc(doc) && (/weapon/i.test(doc?.type || "") || Object.prototype.hasOwnProperty.call(doc?.system ?? {}, "Damage"));

/** Тип оружия для владения: из «[Тип] Имя» или поля weaponType */
export function weaponKind(doc) {
  if (!isWeaponDoc(doc)) return "";
  return splitName(doc.name).kind || String(doc.system?.weaponType ?? "").trim();
}

const PROF_RX = /^(базовое|спец\.?|специализированное)\s+владение\s*[-–—]\s*(.+)$/i;

/** Владение по списку названий перков: "spec" | "base" | false (нет) | null (не оружие) */
export function profState(names, kind) {
  if (!kind) return null;
  const k = norm(kind);
  let st = false;
  for (const n of names) {
    const m = String(n ?? "").trim().match(PROF_RX);
    if (!m || norm(m[2]) !== k) continue;
    if (/^спец/i.test(m[1])) return "spec";
    st = "base";
  }
  return st;
}

const filled = (v) => { const t = String(v ?? "").trim(); return t && t !== "0" ? t : ""; };

/** Короткие характеристики предмета для сравнения: [{ key, label, short, value, n }] */
export function itemStats(doc) {
  const s = doc?.system ?? {};
  const out = [];
  const add = (key, label, short, v) => { const t = filled(v); if (t) out.push({ key, label, short, value: t, n: R.num(t, NaN) }); };
  const dur = filled(s.DurabilityMax) || filled(s.Durability);
  if (isArmorDoc(doc)) {
    add("def", "Защита", "Защ.", s.Deffensepotential);
    add("dur", "Прочность", "Прочн.", dur);
    add("inv", "Инвентарь", "Инв.", s.inventorySlots);
    add("quick", "Быстрый доступ", "Быстр.", s.quickAccessSlots);
    add("mods", "Слоты модулей", "Модули", s.Modificationslots);
  } else if (isWeaponDoc(doc)) {
    add("dmg", "Урон", "Урон", filled(s.Damage) || filled(s.DamageFormula));
    add("dur", "Прочность", "Прочн.", dur);
    add("mag", "Магазин", "Маг.", filled(s.MagazineSize) || filled(s.Magazine));
    const eff = filled(s.Effectivefiringrange), max = filled(s.Maximumfiringrange);
    add("rng", "Дальность", "Дальн.", eff && max ? `${eff}/${max}` : eff || max);
    add("mods", "Слоты модулей", "Модули", s.Modificationslots);
  }
  return out;
}

/** Колонки таблицы сравнения: только те, что заполнены хотя бы у одного предмета */
export function compareCols(docs) {
  const order = [];
  const seen = new Map();
  for (const d of docs) for (const st of itemStats(d)) if (!seen.has(st.key)) { seen.set(st.key, st); order.push(st.key); }
  const best = {};
  for (const key of order) {
    const nums = docs.map((d) => itemStats(d).find((x) => x.key === key)?.n).filter((n) => Number.isFinite(n));
    best[key] = nums.length > 1 ? Math.max(...nums) : NaN;
  }
  return order.slice(0, 4).map((key) => ({ key, short: seen.get(key).short, label: seen.get(key).label, best: best[key] }));
}

/** Описание без разметки, обрезанное до n символов */
export function plainText(html, n = 420) {
  const t = String(html ?? "").replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
}

/* ================================================================== лестница кругов */

const srcOf = (item) => item?._stats?.compendiumSource || item?.flags?.core?.sourceId || item?.flags?.Order?.sourceUuid || "";

/**
 * Что персонаж уже знает, кроме вариантов Эволюции. Для заклинаний — без способностей класса (молитвы Священника
 * лежат типом Spell, но прокачиваются очком классового навыка), для навыков — без расовых, зато с этими молитвами.
 */
export function knownItems(actor, kind) {
  const fits = kind === "spell" ? R.isMagicSpell : R.isClassAbility;
  return [...(actor?.items ?? [])].filter((i) => fits(i) && !R.isVariant(i));
}

/**
 * Модель лестницы.
 * kind: "spell" | "skill"; ix: индекс компендиума; groups: названия верхних папок (школы / класс), которые показать;
 * pick: { newUuid, upgradeId } — текущий выбор очка.
 */
export function ladderModel({ actor, kind, ix, groups = [], pick = {} }) {
  const tree = circleTree(ix);
  const items = knownItems(actor, kind);
  const levelables = items.filter((i) => R.isLevelable(i));
  const wanted = groups.map(norm).filter(Boolean);
  const shown = [...tree.values()].filter((g) => wanted.includes(g.key));

  // соответствие: запись компендиума ↔ предмет персонажа
  const byUuid = new Map(), byName = new Map();
  for (const it of items) {
    const src = srcOf(it);
    if (src) byUuid.set(src, it);
    byName.set(norm(it.name), it);
  }
  const used = new Set();
  const match = (e) => {
    const it = byUuid.get(e.uuid) || byName.get(norm(e.name)) || null;
    if (it) used.add(it.id);
    return it;
  };

  const invested = {}, open = {};
  for (let c = 0; c <= 4; c++) invested[c] = R.circleInvested(levelables, c);
  for (let c = 0; c <= 4; c++) {
    const gate = R.CIRCLE_GATE[c - 1];
    open[c] = c <= 1 || !gate || invested[c - 1] >= gate || items.some((i) => R.num(i.system?.Circle) === c && !R.isPerk(i));
  }

  const circles = new Map();
  for (const g of shown) {
    for (const [c, list] of g.circles) {
      if (!circles.has(c)) circles.set(c, []);
      for (const e of list) circles.get(c).push(nodeOf({ e, item: match(e), c, open: open[c], pick, school: g.name, multi: shown.length > 1 }));
    }
  }
  // известные, но не найденные в выбранных папках: перки, навыки другого класса, предметы вне компендиума
  const extras = items.filter((i) => !used.has(i.id)).map((i) => {
    const c = Math.max(0, Math.min(4, Math.trunc(R.num(i.system?.Circle))));
    return nodeOf({ e: { uuid: "", name: i.name, img: i.img, circle: c, school: "" }, item: i, c, open: true, pick, perk: R.isPerk(i) });
  }).sort((a, b) => a.circle - b.circle || a.name.localeCompare(b.name, "ru"));

  // сколько выбор добавит к порогу круга
  let add = { circle: null, pts: 0 };
  if (pick.upgradeId) {
    const it = items.find((i) => i.id === pick.upgradeId);
    if (it && R.isLevelable(it)) { const c = R.num(it.system?.Circle); add = { circle: c, pts: R.nextLevelWeight(c, R.num(it.system?.Level)) }; }
  } else if (pick.newUuid) {
    // новое заклинание встаёт с уровнем из компендиума: столько очков круга оно и даст
    const circle = findCircle(tree, pick.newUuid);
    const e = ix?.entries?.find((x) => x.uuid === pick.newUuid);
    if (circle !== null) add = { circle, pts: R.levelPoints(circle, Math.max(1, R.num(e?.level))) };
  }

  const rows = [...circles.keys()].sort((a, b) => a - b).map((c) => {
    const need = circles.has(c + 1) ? (R.CIRCLE_GATE[c] ?? 0) : 0;
    const have = invested[c] || 0;
    const after = have + (add.circle === c ? add.pts : 0);
    return {
      c, max: R.MAX_LEVEL[c] ?? 0, open: open[c],
      will: !open[c] && add.circle === c - 1 && (invested[c - 1] || 0) + add.pts >= (R.CIRCLE_GATE[c - 1] ?? Infinity),
      nodes: circles.get(c),
      gate: need ? { need, have, after, adds: after - have, isOpen: !!open[c + 1] || have >= need, will: !open[c + 1] && have < need && after >= need } : null,
      openCost: R.CIRCLE_OPEN_COST[c] ?? null
    };
  });

  return { kind, rows, extras, invested, open, add, knownCount: items.length, groups: shown.map((g) => g.name) };
}

function findCircle(tree, uuid) {
  for (const g of tree.values()) for (const [c, list] of g.circles) if (list.some((e) => e.uuid === uuid)) return c;
  return null;
}

function nodeOf({ e, item, c, open, pick, school = "", multi = false, perk = false }) {
  const max = R.MAX_LEVEL[c] ?? 0;
  const level = item ? Math.max(0, Math.trunc(R.num(item.system?.Level))) : 0;
  let state = "learn";
  if (item) state = !perk && max && level >= max ? "max" : "known";
  else if (!open) state = "locked";
  const pressed = item ? (!!pick.upgradeId && pick.upgradeId === item.id) : (!!pick.newUuid && pick.newUuid === e.uuid);
  const total = item && !perk ? (R.SEGMENTS[c]?.[level] ?? 0) : 0;
  const filledOO = item ? Math.max(0, R.num(item.system?.filledSegments)) : 0;
  return {
    uuid: e.uuid, name: item?.name || e.name, img: item?.img || e.img, circle: c, school: multi ? school : "", branch: e.branch || "",
    itemId: item?.id || "", state, pressed, level, max: perk ? 0 : max, perk,
    oo: filledOO, ooTotal: total, nextEvo: !!item && !perk && R.isEvolutionLevel(level + 1),
    racial: !!item && R.isRacial(item),
    versions: Array.isArray(e.versions) ? e.versions : []
  };
}

/** Школы, которые стоит показать магу: школы известных заклинаний и школа предрасположенности */
export function spellGroups(actor, ix, affinityName = "") {
  const tree = circleTree(ix);
  const out = new Set();
  const items = knownItems(actor, "spell");
  const srcs = new Set(items.map(srcOf).filter(Boolean));
  const names = new Set(items.map((i) => norm(i.name)));
  for (const g of tree.values()) {
    for (const list of g.circles.values()) {
      if (list.some((e) => srcs.has(e.uuid) || names.has(norm(e.name)))) { out.add(g.name); break; }
    }
  }
  const aff = norm(affinityName);
  if (aff && !/любая/.test(aff)) for (const g of tree.values()) if (g.key === aff) out.add(g.name);
  return [...out];
}

/** Ветка класса в классовых навыках: верхняя папка с именем класса */
export function classGroups(actor, ix) {
  const tree = circleTree(ix);
  const cls = [...(actor?.items ?? [])].find((i) => i.type === "Class");
  const name = norm(cls?.name);
  if (!name) return [];
  const exact = [...tree.values()].filter((g) => g.key === name);
  if (exact.length) return exact.map((g) => g.name);
  return [...tree.values()].filter((g) => g.key.startsWith(name) || name.startsWith(g.key)).map((g) => g.name);
}

/** Заклинания 0 круга других школ: «открыть новую школу» */
export function otherSchools(ix, known = []) {
  const tree = circleTree(ix);
  const k = new Set(known.map(norm));
  return [...tree.values()].filter((g) => !k.has(g.key) && (g.circles.get(0)?.length || 0) > 0)
    .map((g) => ({ name: g.name, spells: g.circles.get(0) }))
    .sort((a, b) => a.name.localeCompare(b.name, "ru"));
}
