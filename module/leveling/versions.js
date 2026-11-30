/* =========================================================================
   Order | Версии способности: несколько вариантов одного заклинания или навыка.

   Пример: заклинание 0 круга в базовой версии без МУ и усиленная версия за МУ
   с другими числами. Это одна способность: уровень, шкала, тренировки и история
   у исходной (основы), каждая версия хранит свои поля. Улучшение за уровень
   применяется ко всем версиям сразу (actions.applyChoice → rules.picksForVersion),
   варианты Эволюции — такие же версии.

   Связи:
   - flags.Order.versions = { group, label, primary } — общая метка пака (мир, компендиум, актёр);
   - на актёре версия ещё ссылается на основу: flags.Order.leveling.evolutionOf = id основы.
   Перетащили одну версию из пака на персонажа — недостающие версии пака доезжают сами
   и связываются (relinkFamily). ГМ правит одну версию — после правки в листе появляется
   плашка «Изменено: … · На все версии»; по умолчанию правка остаётся только у этой версии.
   Все свои записи помечаем { osLeveling: true, osVersions: true }.
   ========================================================================= */

import * as R from "./rules.js";

const opt = () => ({ osLeveling: true, osVersions: true });
const clone = (v) => foundry.utils.deepClone(v);
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const isAbility = (item) => item?.type === "Spell" || item?.type === "Skill";
const actorOf = (item) => (item?.parent?.documentName === "Actor" ? item.parent : null);
/* мастер создания пишет источник во flags.Order.sourceUuid, перетаскивание — в _stats.compendiumSource */
const sourceOf = (doc) => doc?._stats?.compendiumSource || doc?.flags?.core?.sourceId || doc?.flags?.Order?.sourceUuid || null;

/* =========================================================================
   Семья версий
   ========================================================================= */
export function rootOf(actor, item) {
  const id = R.lvFlags(item).evolutionOf;
  return (id && actor?.items?.get(id)) || item;
}

/* На актёре: основа первой, дальше версии по порядку */
export function membersOnActor(actor, item) {
  if (!actor || !item) return item ? [item] : [];
  const root = rootOf(actor, item);
  const vars = actor.items
    .filter((i) => i.id !== root.id && R.lvFlags(i).evolutionOf === root.id)
    .sort((a, b) => ((a.sort ?? 0) - (b.sort ?? 0)) || a.name.localeCompare(b.name, "ru"));
  return [root, ...vars];
}

/* Вне актёра (мир или компендиум): по метке группы. Записи компендиума — из индекса. */
async function membersOutside(item) {
  const { group } = R.versionFlags(item);
  if (!group) return [entryOf(item)];
  let list;
  if (item.pack) {
    const pack = game.packs.get(item.pack);
    const index = pack ? await pack.getIndex({ fields: ["flags.Order.versions", "sort", "type"] }) : [];
    list = [...index].filter((e) => e.flags?.Order?.versions?.group === group).map((e) => ({
      uuid: e.uuid ?? `Compendium.${item.pack}.Item.${e._id}`, id: e._id, name: e.name, sort: e.sort ?? 0, flags: e.flags
    }));
  } else {
    list = (game.items?.contents ?? []).filter((i) => R.versionFlags(i).group === group).map(entryOf);
  }
  if (!list.some((e) => e.uuid === item.uuid)) list.push(entryOf(item));
  return list.sort((a, b) => (Number(!!b.flags?.Order?.versions?.primary) - Number(!!a.flags?.Order?.versions?.primary)) || (a.sort - b.sort) || a.name.localeCompare(b.name, "ru"));
}
function entryOf(doc) { return { uuid: doc.uuid, id: doc.id, name: doc.name, sort: doc.sort ?? 0, flags: doc.flags, doc }; }

/* Данные для полосы версий в листе способности */
export async function stripData(item, { canEdit = false } = {}) {
  if (!isAbility(item)) return null;
  const actor = actorOf(item);
  const isGM = !!game.user?.isGM;
  let members, root;
  if (actor) {
    members = membersOnActor(actor, item).map(entryOf);
    root = members[0]?.doc ?? item;
  } else {
    members = await membersOutside(item);
    root = members[0]?.doc ?? item;
  }
  const many = members.length > 1;
  const canManage = isGM && canEdit && !(item.pack && game.packs.get(item.pack)?.locked);
  if (!many && !canManage) return null;
  const rootName = members[0]?.name ?? item.name;
  const out = members.map((m, i) => {
    const vf = m.flags?.Order?.versions ?? {};
    const label = String(vf.label ?? "").trim() || (m.doc ? R.versionLabel(m.doc, root) : (i === 0 ? "Базовая" : "Версия"));
    return { ref: m.uuid, label, name: m.name, current: m.uuid === item.uuid, primary: i === 0 };
  });
  const cur = out.find((m) => m.current);
  const edit = actor && isGM ? pendingEdit(item) : null;
  return {
    many, canManage, onActor: !!actor, inPack: !!item.pack,
    isVariant: !!actor ? R.isVariant(item) : (many && !out[0]?.current),
    label: cur?.label ?? "", rootName,
    members: out,
    count: out.length,
    edit: edit ? {
      lines: edit.lines.slice(0, 3).map((l) => ({ label: l.label, from: l.from, to: l.to, long: l.from === null || l.to === null })),
      more: Math.max(0, edit.lines.length - 3),
      siblings: out.length - 1
    } : null
  };
}

/* =========================================================================
   Создать, подписать, отделить версию
   ========================================================================= */
function nextLabel(labels) {
  for (let n = 2; n < 99; n++) { const l = `Версия ${n}`; if (!labels.includes(l)) return l; }
  return "Новая версия";
}
function stripLabelFromName(name, label) {
  const tail = ` (${label})`;
  return label && String(name).endsWith(tail) ? String(name).slice(0, -tail.length) : String(name);
}

/* Новая версия — копия той, что открыта: так проще сделать «усиленную» из базовой */
export async function createVersion(item, { label = "" } = {}) {
  if (!game.user?.isGM || !isAbility(item)) return null;
  const actor = actorOf(item);
  if (item.pack && game.packs.get(item.pack)?.locked) {
    ui.notifications?.warn?.("Компендиум закрыт для правки: открой замок, чтобы добавить версию.");
    return null;
  }
  if (actor) {
    const root = rootOf(actor, item);
    const members = membersOnActor(actor, item);
    const lbl = label.trim() || nextLabel(members.map((m) => R.versionLabel(m, root)));
    const rf = R.versionFlags(root);
    const group = rf.group ?? foundry.utils.randomID(12);
    if (!rf.group || !rf.primary) await root.update({ "flags.Order.versions": { group, label: rf.label || "Базовая", primary: true } }, opt());
    const data = item.toObject();
    delete data._id;
    data.name = `${root.name} (${lbl})`;
    data.sort = Math.max(...members.map((m) => m.sort ?? 0)) + 1;
    data.system.Level = R.num(root.system.Level);
    data.system.filledSegments = 0;
    foundry.utils.setProperty(data, "flags.Order.leveling", { evolutionOf: root.id, evoLevel: null, history: [], pending: [] });
    foundry.utils.setProperty(data, "flags.Order.versions", { group, label: lbl, primary: false });
    const [created] = await actor.createEmbeddedDocuments("Item", [data], opt());
    return created ?? null;
  }
  const members = await membersOutside(item);
  const rootEntry = members[0];
  const rf = R.versionFlags(item);
  const group = rf.group ?? foundry.utils.randomID(12);
  if (!rf.group) await item.update({ "flags.Order.versions": { group, label: rf.label || "Базовая", primary: true } }, opt());
  const labels = members.map((m, i) => String(m.flags?.Order?.versions?.label ?? "").trim() || (i === 0 ? "Базовая" : "Версия"));
  const lbl = label.trim() || nextLabel(labels);
  const rootLabel = String(rootEntry?.flags?.Order?.versions?.label ?? "").trim();
  const baseName = stripLabelFromName(rootEntry?.name ?? item.name, rootLabel);
  const data = item.toObject();
  delete data._id;
  data.name = `${baseName} (${lbl})`;
  data.sort = (item.sort ?? 0) + 1;
  if (data.flags?.Order?.leveling) delete data.flags.Order.leveling;
  foundry.utils.setProperty(data, "flags.Order.versions", { group, label: lbl, primary: false });
  const created = await Item.implementation.create(data, { ...opt(), ...(item.pack ? { pack: item.pack } : {}) });
  return created ?? null;
}

/* Подпись версии. Если имя кончается старой подписью в скобках — переименуем и его. */
export async function setVersionLabel(item, label) {
  if (!game.user?.isGM) return;
  const lbl = String(label ?? "").trim().slice(0, 40);
  const vf = R.versionFlags(item);
  if (lbl === vf.label) return;
  const upd = { "flags.Order.versions.label": lbl };
  if (!vf.group) upd["flags.Order.versions.group"] = foundry.utils.randomID(12);
  if (vf.label && String(item.name).endsWith(` (${vf.label})`) && lbl) upd.name = `${stripLabelFromName(item.name, vf.label)} (${lbl})`;
  await item.update(upd, opt());
}

/* Отделить версию: станет самостоятельной способностью со своим уровнем */
export async function detachVersion(item) {
  if (!game.user?.isGM) return false;
  const actor = actorOf(item);
  if (actor && !R.isVariant(item)) {
    ui.notifications?.warn?.("Основу отделить нельзя: отдели версии от неё.");
    return false;
  }
  const upd = { "flags.Order.versions": null };
  if (actor) { upd["flags.Order.leveling.evolutionOf"] = null; upd["flags.Order.leveling.evoLevel"] = null; }
  await item.update(upd, opt());
  return true;
}

/* =========================================================================
   Перетащили версию на персонажа: доложить остальные версии пака и связать
   ========================================================================= */
async function sourceMembers(item, group) {
  const src = sourceOf(item);
  let parsed = null;
  try { parsed = src ? foundry.utils.parseUuid(src) : null; } catch (e) { parsed = null; }
  const fromPack = async (pack) => {
    if (!pack || pack.documentName !== "Item") return [];
    const index = await pack.getIndex({ fields: ["flags.Order.versions"] });
    const ids = [...index].filter((e) => e.flags?.Order?.versions?.group === group).map((e) => e._id);
    if (!ids.length) return [];
    return pack.getDocuments({ _id__in: ids });
  };
  if (parsed?.collection instanceof foundry.documents.collections.CompendiumCollection) return fromPack(parsed.collection);
  if (parsed?.collection?.metadata) return fromPack(parsed.collection);
  const world = (game.items?.contents ?? []).filter((i) => R.versionFlags(i).group === group);
  if (world.length) return world;
  for (const pack of game.packs ?? []) {
    if (pack.documentName !== "Item") continue;
    const found = await fromPack(pack);
    if (found.length) return found;
  }
  return [];
}

function cleanForActor(doc) {
  const data = doc.pack && game.items?.fromCompendium ? game.items.fromCompendium(doc, { clearFolder: true }) : doc.toObject();
  delete data._id;
  delete data.folder;
  if (data.flags?.Order?.leveling) delete data.flags.Order.leveling;
  if (data.system) data.system.filledSegments = 0;
  if (!data._stats?.compendiumSource && doc.pack) foundry.utils.setProperty(data, "_stats.compendiumSource", doc.uuid);
  return data;
}

/* Основа семьи на актёре: отмеченная primary, иначе та, что ни на кого не ссылается */
export async function relinkFamily(actor, group) {
  const fam = actor.items.filter((i) => R.versionFlags(i).group === group);
  if (fam.length < 2) return;
  const primary = fam.find((i) => R.versionFlags(i).primary)
    ?? fam.find((i) => { const p = R.lvFlags(i).evolutionOf; return !p || !actor.items.get(p); })
    ?? fam[0];
  const level = R.num(primary.system.Level);
  const upd = [];
  for (const i of fam) {
    const lv = R.lvFlags(i), vf = R.versionFlags(i);
    if (i.id === primary.id) {
      if (lv.evolutionOf || !vf.primary) upd.push({ _id: i.id, "flags.Order.leveling.evolutionOf": null, "flags.Order.versions.primary": true });
    } else if (lv.evolutionOf !== primary.id || vf.primary || R.num(i.system.Level) !== level) {
      upd.push({ _id: i.id, "flags.Order.leveling.evolutionOf": primary.id, "flags.Order.versions.primary": false, "system.Level": level, "system.filledSegments": 0 });
    }
  }
  if (upd.length) await actor.updateEmbeddedDocuments("Item", upd, opt());
}

async function onCreateItem(item, options, userId) {
  if (userId !== game.user?.id || options?.osVersions || options?.osLeveling) return;
  const actor = actorOf(item);
  if (!actor || !isAbility(item)) return;
  const vf = R.versionFlags(item);
  if (!vf.group) return;
  const others = actor.items.filter((i) => i.id !== item.id && R.versionFlags(i).group === vf.group);
  const src = sourceOf(item);

  /* та же версия уже есть у персонажа — копия становится отдельной способностью */
  const dupe = others.find((i) => (src && sourceOf(i) === src) || R.versionFlags(i).label === vf.label);
  if (dupe) {
    await item.update({ "flags.Order.versions": null, "flags.Order.leveling.evolutionOf": null }, opt());
    ui.notifications?.info?.(`«${item.name}»: эта версия уже есть у ${actor.name}, копия стала отдельной способностью.`);
    return;
  }

  let outside = [];
  try { outside = await sourceMembers(item, vf.group); } catch (err) { console.warn("Order | Versions | поиск пака", err); }
  const have = [...others, item];
  const haveSrc = new Set(have.map(sourceOf).filter(Boolean));
  const haveLabels = new Set(have.map((i) => R.versionFlags(i).label));
  const missing = outside.filter((d) => d.uuid !== src && !haveSrc.has(d.uuid) && !haveLabels.has(R.versionFlags(d).label));
  if (missing.length) {
    try {
      await actor.createEmbeddedDocuments("Item", missing.map(cleanForActor), opt());
    } catch (err) {
      console.error("Order | Versions | не удалось добавить версии", err);
    }
  }
  /* у копии, приехавшей с другого персонажа, ссылка на основу указывает в никуда — чиним связью по группе */
  await relinkFamily(actor, vf.group);
  if (missing.length) {
    ui.notifications?.info?.(`«${item.name}»: добавлены остальные версии (${missing.map((d) => R.versionFlags(d).label || d.name).join(", ")}).`);
  }
}

/* =========================================================================
   Пак версий в компендиум
   ========================================================================= */
export async function exportFamily(item, packId) {
  const pack = game.packs.get(packId);
  if (!pack || pack.documentName !== "Item") throw new Error("Нет такого компендиума предметов");
  if (pack.locked) throw new Error("Компендиум закрыт для правки");
  const actor = actorOf(item);
  let docs;
  if (actor) docs = membersOnActor(actor, item);
  else {
    const list = await membersOutside(item);
    docs = (await Promise.all(list.map((e) => e.doc ?? fromUuid(e.uuid)))).filter(Boolean);
  }
  if (!docs.length) return null;
  const root = docs[0];
  const group = foundry.utils.randomID(12);
  const FolderCls = foundry.documents?.Folder ?? globalThis.Folder;
  let folder = null;
  if (docs.length > 1) {
    try { folder = await FolderCls.implementation.create({ name: root.name, type: "Item", sorting: "m" }, { pack: pack.collection }); }
    catch (err) { console.warn("Order | Versions | папка в компендиуме", err); }
  }
  const data = docs.map((d, i) => {
    const o = d.toObject();
    delete o._id;
    o.folder = folder?.id ?? null;
    o.sort = (i + 1) * 100;
    if (o.system) o.system.filledSegments = 0;
    if (o.flags?.Order?.leveling) delete o.flags.Order.leveling;
    foundry.utils.setProperty(o, "flags.Order.versions", { group, label: R.versionLabel(d, root), primary: i === 0 });
    return o;
  });
  await Item.implementation.createDocuments(data, { pack: pack.collection, ...opt() });
  return { pack, folder, count: data.length };
}

export async function exportFamilyDialog(item) {
  if (!game.user?.isGM) return;
  const packs = (game.packs?.contents ?? []).filter((p) => p.documentName === "Item" && !p.locked);
  if (!packs.length) {
    ui.notifications?.warn?.("Нет открытого компендиума предметов. Создай его во вкладке «Компендиумы» или открой замок у существующего.");
    return;
  }
  const esc = foundry.utils.escapeHTML;
  const options = packs.map((p) => `<option value="${esc(p.collection)}">${esc(p.title)}</option>`).join("");
  const DialogV2 = foundry.applications.api.DialogV2;
  const packId = await DialogV2.prompt({
    window: { title: "Пак версий в компендиум" },
    content: `<p>Все версии «${esc(rootOf(actorOf(item), item)?.name ?? item.name)}» лягут в выбранный компендиум отдельной папкой. Уровень и шкала обучения не копируются как прогресс: О.О. обнулятся, история улучшений не переносится.</p>
      <div class="form-group"><label>Компендиум</label><select name="pack">${options}</select></div>`,
    ok: { label: "Сохранить пак", callback: (event, button) => button.form.elements.pack.value },
    rejectClose: false
  });
  if (!packId) return;
  try {
    const res = await exportFamily(item, packId);
    if (res) ui.notifications?.info?.(`Пак версий сохранён в «${res.pack.title}»: ${res.count} шт.`);
  } catch (err) {
    console.error("Order | Versions | экспорт", err);
    ui.notifications?.error?.(`Не удалось сохранить пак: ${err.message}`);
  }
}

/* =========================================================================
   Правка ГМа: «только эта версия» (по умолчанию) или «на все версии»
   ========================================================================= */
const edits = new Map(); // uuid версии → { before: { ключ system: значение до первой правки } }

function systemKeysOf(changes) {
  const flat = foundry.utils.flattenObject(changes ?? {});
  const keys = new Set();
  for (const k of Object.keys(flat)) {
    const m = k.match(/^(?:system|data)\.([^.]+)/);
    if (m) keys.add(m[1]);
  }
  for (const k of ["Level", "filledSegments", "noTraining"]) keys.delete(k);
  return [...keys];
}

export function pendingEdit(item) {
  const rec = edits.get(item?.uuid);
  if (!rec) return null;
  const now = item._source?.system ?? item.system ?? {};
  const keys = Object.keys(rec.before).filter((k) => !same(rec.before[k], now?.[k]));
  if (!keys.length) return null;
  return { keys, before: rec.before, after: now, lines: R.editSummary(rec.before, now, keys) };
}

export function dismissEdit(item) { edits.delete(item?.uuid); }

/* Перенести правку на остальные версии: числа и ведущие числа формул — тем же сдвигом */
export async function applyEditToFamily(item) {
  const pe = pendingEdit(item);
  const actor = actorOf(item);
  if (!pe || !actor) return [];
  const root = rootOf(actor, item);
  const upd = [], names = [];
  for (const s of membersOnActor(actor, item)) {
    if (s.id === item.id) continue;
    const patch = R.propagateEdit(pe.before, pe.after, s._source?.system ?? s.system, pe.keys);
    const keys = Object.keys(patch);
    if (!keys.length) continue;
    const u = { _id: s.id };
    for (const k of keys) u[`system.${k}`] = patch[k];
    upd.push(u);
    names.push(R.versionLabel(s, root));
  }
  if (upd.length) await actor.updateEmbeddedDocuments("Item", upd, opt());
  edits.delete(item.uuid);
  return names;
}

export function registerVersionHooks() {
  /* в индексе компендиума нужна метка группы: по ней собираем пак при перетаскивании */
  try {
    const f = CONFIG.Item.compendiumIndexFields;
    if (Array.isArray(f) && !f.includes("flags.Order.versions")) f.push("flags.Order.versions");
  } catch (e) { /* не критично: индекс подгрузим с полями сами */ }

  Hooks.on("preUpdateItem", (item, changes, options) => {
    try {
      if (!game.user?.isGM || options?.osLeveling || options?.osVersions) return;
      const actor = actorOf(item);
      if (!actor || !isAbility(item) || membersOnActor(actor, item).length < 2) return;
      const keys = systemKeysOf(changes);
      if (!keys.length) return;
      const rec = edits.get(item.uuid) ?? { before: {} };
      const src = item._source?.system ?? item.system ?? {};
      for (const k of keys) if (!(k in rec.before)) rec.before[k] = clone(src[k] ?? null);
      edits.set(item.uuid, rec);
    } catch (err) { /* учёт правки не мешает обновлению */ }
  });

  Hooks.on("deleteItem", (item) => { edits.delete(item?.uuid); });

  Hooks.on("createItem", (item, options, userId) => {
    onCreateItem(item, options, userId).catch((err) => console.error("Order | Versions | новая способность", err));
  });
}
