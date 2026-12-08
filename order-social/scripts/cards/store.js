/* =========================================================================
   Order | Режим социалки: карточки. Библиотека карт, справочник сведений, показ игрокам.

   Карта — запись в настройке мира `order-social.cards`. У неё либо папка со слоями (её собирает
   tools/cards/make-card.mjs, внутри meta.json), либо одна картинка.
   Сведения — подсказки на зонах карты (должность, знак фракции, ранг, выделенные слова…).
   Тексты лежат в общем справочнике `order-social.facts` под ключами вида «faction:alpha», «rank:20».
   Зона карты по умолчанию берёт запись по своему ключу, поэтому текст, записанный один раз,
   сам появляется на всех картах с той же фракцией, рангом, должностью или словом.
   Пишет в настройки только мастер. Показ игрокам идёт по сокету модуля.
   ========================================================================= */

import { NS } from "../data.js";
import { createCardViewer } from "./viewer.js";

const SOCKET = `module.${NS}`;
export const BUNDLED = `modules/${NS}/cards`;
const TEMPLATE_CANVAS = [2062, 2803], TEMPLATE_FRAME = [104, 104, 1958, 2726];

/* Фракции и отряды из логокита: название и цвет огоньков рамки */
export const FACTIONS = {
  opbsan: ["ОПБСАН", "#41f7ff"], ulh: ["U.L.H.", "#2CC4A6"], corvus: ["Корвусы", "#E0404C"], dragonheart: ["Сердце Дракона", "#F2A93B"],
  heroes: ["Герои Америки", "#F5CB4E"], blackwolves: ["Блэквульфы", "#D7262D"], reapers: ["Жнецы", "#A6E022"], novaera: ["Нова-Эра", "#F07A2E"],
  alpha: ["Альфа", "#E0B83C"], beta: ["Бета", "#A585F0"], gamma: ["Гамма", "#3BBCE2"], delta: ["Дельта", "#8CBB62"],
  epsilon: ["Эпсилон", "#3FCB8B"], zeta: ["Дзета", "#E6AA2A"], eta: ["Эта", "#E8915A"], theta: ["Тета", "#62A9EE"],
  dojo: ["Додзё", "#EE5A3C"], police: ["Полиция", "#4F7DF5"], mercs: ["Наёмники", "#E2B04C"], darla: ["Кондитерская «У Дарлы»", "#F0A443"],
  vzlom: ["Группа «Взлом»", "#EA3A4B"], shelter: ["Приют им. Дрейка Защитника", "#E8603C"], maid: ["Мейдкафе", "#A07CE8"],
  visit: ["Кафе «Визит»", "#D8955A"], saints: ["Святые", "#EBC04A"], lynch: ["Линчеватели", "#F2404F"]
};
const SQUADS = ["alpha", "beta", "gamma", "delta", "epsilon", "zeta", "eta", "theta"];
export const factionName = (key) => FACTIONS[key]?.[0] ?? String(key ?? "");

/* Записи-примеры для пустого справочника: тексты из рулбука ОПБСАН 2.0 и из самих карт */
const SEED_FACTS = {
  "faction:alpha": { kicker: "Отряд ОПБСАН", title: "Альфа", body: "Отряд из высокоранговых бойцов с особым статусом и навыками. Альфа не закреплена за отделением или страной: её отправляют на задания мировой важности.", src: "Рулбук ОПБСАН 2.0" },
  "org:reapers": { kicker: "Организация", title: "Жнецы", body: "Террористическая организация, одна из немногих, что не боится прямых столкновений с ОПБСАН. Отличительная черта — противогаз.", src: "Рулбук ОПБСАН 2.0, стр. 110" },
  "rank:?": { kicker: "Ранг", title: "Неизвестен", body: "Знак вопроса в медальоне: ранг персонажа неизвестен или засекречен.", src: "" },
  "term:чистокровные": { kicker: "Тип высших демонов", title: "Чистокровные", body: "Рождены от двух высших демонов. Живут на первом этаже ада, во владениях Люцифера, и сотрудничают с миром людей.", src: "" },
  "term:восставшие": { kicker: "Тип высших демонов", title: "Восставшие", body: "Выросли из низших демонов за долгую эволюцию. Всю жизнь сражались и поглощали души павших врагов. С ними борются высокоранговые отряды Альфы.", src: "" }
};

const ui_ = { onChange: () => {} };
export const bind = (handlers) => Object.assign(ui_, handlers);

/* ---------- настройки ---------- */
export function registerSettings() {
  const changed = () => ui_.onChange();
  game.settings.register(NS, "cards", { scope: "world", config: false, type: Object, default: {}, onChange: changed });
  game.settings.register(NS, "facts", { scope: "world", config: false, type: Object, default: {}, onChange: changed });
  game.settings.register(NS, "factsSeeded", { scope: "world", config: false, type: Boolean, default: false });
  game.settings.register(NS, "cardsRoot", {
    name: "ORDER_SOCIAL.Settings.CardsRoot.Name", hint: "ORDER_SOCIAL.Settings.CardsRoot.Hint",
    scope: "world", config: true, type: String, default: "order-cards"
  });
  game.settings.register(NS, "cardSound", {
    name: "ORDER_SOCIAL.Settings.CardSound.Name", hint: "ORDER_SOCIAL.Settings.CardSound.Hint",
    scope: "client", config: true, type: Boolean, default: true
  });
  game.settings.register(NS, "cardDepth", {
    name: "ORDER_SOCIAL.Settings.CardDepth.Name", hint: "ORDER_SOCIAL.Settings.CardDepth.Hint",
    scope: "client", config: true, type: Number, default: 1, range: { min: 0.4, max: 1.8, step: 0.1 }
  });
}
const read = (key, fallback) => { try { return foundry.utils.deepClone(game.settings.get(NS, key)) ?? fallback; } catch { return fallback; } };
export const cards = () => read("cards", {});
export const facts = () => read("facts", {});
export const card = (id) => cards()[id] ?? null;
export const cardList = () => Object.values(cards()).sort((a, b) => String(a.title).localeCompare(String(b.title), "ru"));

async function writeCards(map) { await game.settings.set(NS, "cards", map); }
export async function saveCard(rec) { const map = cards(); map[rec.id] = rec; await writeCards(map); return rec; }
export async function removeCard(id) { const map = cards(); delete map[id]; await writeCards(map); }
export async function saveFact(key, fact) {
  const map = facts();
  map[key] = { kicker: String(fact.kicker ?? "").trim(), title: String(fact.title ?? "").trim(), body: String(fact.body ?? "").trim(), src: String(fact.src ?? "").trim() };
  await game.settings.set(NS, "facts", map);
}
export async function removeFact(key) { const map = facts(); delete map[key]; await game.settings.set(NS, "facts", map); }
/* Пустой справочник один раз получает записи-примеры */
export async function seedFacts(force = false) {
  if (!game.user.isGM) return false;
  if (!force && (read("factsSeeded", false) || Object.keys(facts()).length)) return false;
  await game.settings.set(NS, "facts", { ...SEED_FACTS, ...facts() });
  await game.settings.set(NS, "factsSeeded", true);
  return true;
}

/* ---------- ключи справочника ---------- */
const norm = (v) => String(v ?? "").trim().toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ");
export const factKey = (type, value) => `${type}:${norm(value)}`;
export const KEY_TYPES = { role: "Должность", faction: "Фракция", rank: "Ранг", person: "Персонаж", org: "Организация", threat: "Противник", term: "Слово", note: "Заметка" };
export function keyLabel(key) {
  const i = String(key).indexOf(":"), type = key.slice(0, i), value = key.slice(i + 1);
  const shown = type === "faction" || type === "org" ? factionName(value) : value;
  return `${KEY_TYPES[type] ?? type}: ${shown}`;
}

/* ---------- зоны карты ----------
   Вид зоны задаёт: подпись в окне мастера, подсказку «что это» и ключ справочника по умолчанию. */
const ZONE_KINDS = {
  role:   { label: "Должность", kicker: "Должность", key: (c) => c.data?.role && factKey("role", c.data.role), title: (c) => c.data?.role },
  socket: { label: "Знак фракции", kicker: (c) => (SQUADS.includes(c.data?.faction) ? "Отряд ОПБСАН" : "Фракция"), key: (c) => c.data?.faction && factKey("faction", c.data.faction), title: (c) => factionName(c.data?.faction) },
  medal:  { label: "Ранг", kicker: "Ранг", key: (c) => (c.data?.rank ?? "") !== "" && factKey("rank", c.data.rank), title: (c) => c.data?.rank },
  name:   { label: "Имя", kicker: "Персонаж", key: (c) => c.title && factKey("person", c.title), title: (c) => c.title },
  tplate: { label: "Название", kicker: "Противник", key: (c) => c.title && factKey("threat", c.title), title: (c) => c.title },
  org:    { label: "Знак организации", kicker: "Организация", key: (c) => c.data?.org && factKey("org", c.data.org), title: (c) => factionName(c.data?.org) }
};
const val = (v, c) => (typeof v === "function" ? v(c) : v);

/* Все зоны карты: из шаблона, выделенные слова описания и свои зоны мастера */
export function zonesOf(c) {
  const out = [];
  const add = (id, zone, k) => out.push({ id, zone, label: k.label, kicker: val(k.kicker, c) || "", defKey: val(k.key, c) || null, defTitle: String(val(k.title, c) ?? "") });
  if (c.kind === "npc") for (const id of ["role", "socket", "medal", "name"]) add(id, id, ZONE_KINDS[id]);
  if (c.kind === "villain") {
    add("tplate", "tplate", ZONE_KINDS.tplate);
    if (c.data?.org) add("org", "org", ZONE_KINDS.org);
    for (const t of c.terms ?? []) out.push({ id: `term:${t.text}`, zone: `term:${t.text}`, label: `Слово «${t.text}»`, kicker: "Слово", defKey: factKey("term", t.text), defTitle: t.text, rects: t.rects });
  }
  for (const z of c.custom ?? []) out.push({ id: z.id, box: z.box, label: z.label || "Своя зона", kicker: "", defKey: null, defTitle: z.label || "", custom: true });
  return out.map((z) => ({ ...z, ...(c.zones?.[z.id] ?? {}) }));
}
/* Какой ключ справочника у зоны сейчас: выбранный мастером или по умолчанию. null — своя запись или пусто */
export const zoneKey = (z) => (z.own ? null : z.fact ?? z.defKey);
/* Сведения зоны: своя запись карты или запись справочника. Пустая зона подсказку не показывает. */
export function factFor(z, map = facts()) {
  if (z.off) return null;
  const f = z.own ?? map[zoneKey(z)];
  if (!f || !(f.title || f.body)) return null;
  return { kicker: f.kicker || z.kicker || "", title: f.title || z.defTitle || "", body: f.body || "", src: f.src || "" };
}
/* На скольких картах используется запись справочника */
export function factUsage(key) {
  return cardList().filter((c) => zonesOf(c).some((z) => !z.off && zoneKey(z) === key)).map((c) => c.title);
}

/* ---------- описание карты для просмотрщика ---------- */
const isTemplate = (c) => c.kind === "npc" || c.kind === "villain";
export function imageMeta(c) {
  const templ = isTemplate(c), size = c.size ?? TEMPLATE_CANVAS;
  return {
    id: c.id, kind: c.kind === "villain" ? "villain" : "npc", mode: "flat",
    canvas: templ ? TEMPLATE_CANVAS : size, frame: templ ? TEMPLATE_FRAME : [0, 0, size[0], size[1]],
    layers: [{ id: "full", url: c.image, box: null }], data: c.data ?? {}, terms: c.terms ?? []
  };
}
export function viewerDef(c) {
  const map = facts(), hot = [];
  for (const z of zonesOf(c)) {
    const f = factFor(z, map);
    if (f) hot.push({ ...(z.box ? { box: z.box } : { zone: z.zone }), ...f });
  }
  const def = { id: c.id, title: c.title, tier: c.tier || "flat", accent: c.accent || "#41f7ff", hot };
  if (c.base) def.base = c.base; else def.meta = imageMeta(c);
  return def;
}
export const thumbOf = (c) => (c.base ? `${c.base}/full.webp` : c.image);

/* ---------- добавление карт ---------- */
const slug = (s) => norm(s).replace(/[^a-z0-9а-я]+/gi, "-").replace(/^-+|-+$/g, "") || "card";
function freeId(want) {
  const map = cards();
  let id = slug(want), n = 2;
  while (map[id]) id = `${slug(want)}-${n++}`;
  return id;
}
/* Папка со слоями: читаем meta.json и заводим запись */
export async function addPack(base) {
  base = String(base).replace(/\/+$/, "");
  const known = cardList().find((c) => c.base === base);
  if (known) return known;
  const r = await fetch(`${base}/meta.json`, { cache: "no-store" });
  if (!r.ok) throw new Error(`В папке ${base} нет meta.json`);
  const m = await r.json();
  const kind = m.kind === "villain" ? "villain" : m.kind === "npc" ? "npc" : "none";
  const title = m.data?.name || m.data?.title || m.id;
  const rec = {
    id: freeId(m.id || title), title, base, kind, mode: m.mode || "flat",
    tier: m.mode === "pop" ? (kind === "villain" ? "foe" : "pop") : "flat",
    accent: m.accent || FACTIONS[m.data?.faction]?.[1] || (kind === "villain" ? "#ff2448" : "#41f7ff"),
    data: { role: m.data?.role ?? "", faction: m.data?.faction ?? "", rank: m.data?.rank ?? "", org: m.data?.org ?? "" },
    terms: m.terms ?? [], zones: {}, custom: []
  };
  return saveCard(rec);
}
const imageSize = (src) => new Promise((res, rej) => { const im = new Image(); im.onload = () => res([im.naturalWidth, im.naturalHeight]); im.onerror = () => rej(new Error(`Картинка не открылась: ${src}`)); im.src = src; });
/* Одна картинка: обычная карта. Если пропорции как у карт из генератора, зоны шаблона встают сами. */
export async function addImage(src, title = "") {
  const size = await imageSize(src);
  const like = Math.abs(size[0] / size[1] - TEMPLATE_CANVAS[0] / TEMPLATE_CANVAS[1]) < 0.012;
  const name = title || decodeURIComponent(String(src).split("/").pop().replace(/\.[a-z0-9]+$/i, ""));
  const rec = { id: freeId(name), title: name, base: null, image: src, size, kind: like ? "npc" : "none", mode: "flat", tier: "flat", accent: "#41f7ff",
    data: { role: "", faction: "", rank: "", org: "" }, terms: [], zones: {}, custom: [] };
  return saveCard(rec);
}
/* Поиск папок с картами: встроенные примеры и папка из настройки. Возвращает, сколько карт добавлено. */
export async function scan() {
  const FP = foundry.applications?.apps?.FilePicker?.implementation ?? globalThis.FilePicker;
  if (!FP?.browse) throw new Error("Не удалось открыть список файлов Foundry.");
  const roots = [BUNDLED, String(read("cardsRoot", "order-cards") || "").replace(/^\/+|\/+$/g, "")].filter(Boolean);
  let added = 0;
  const problems = [], checked = [];
  for (const root of roots) {
    let dirs = null;
    try {
      const res = await FP.browse("data", root);
      /* на несуществующую папку ядро может ответить списком корня: такой ответ папкой не считаем */
      const got = String(res?.target ?? root).replace(/^\/+|\/+$/g, "");
      if (got === root) dirs = res?.dirs ?? [];
    } catch { dirs = null; }                                                      // папки может не быть: это не ошибка
    checked.push({ root, found: dirs !== null, dirs: dirs?.length ?? 0 });
    if (!dirs) continue;
    for (const dir of dirs) {
      const base = decodeURIComponent(String(dir)).replace(/\/+$/, "");
      if (cardList().some((c) => c.base === base)) continue;
      try { await addPack(base); added++; } catch (e) { problems.push(e.message); }
    }
  }
  return { added, problems, checked };
}

/* ---------- связь с актёром ---------- */
export function cardOfActor(a) {
  if (!a) return null;
  const own = a.getFlag?.(NS, "card") ?? a.flags?.[NS]?.card;
  if (own === "none") return null;
  const map = cards();
  if (own && map[own]) return map[own];
  const name = norm(a.name);
  return Object.values(map).find((c) => norm(c.title) === name) ?? null;      // без явной привязки — карта с тем же именем
}
export const linkActor = (a, id) => (id ? a.setFlag(NS, "card", id) : a.unsetFlag(NS, "card"));

/* ---------- показ ---------- */
let viewer = null;
const V = () => (viewer ??= createCardViewer());
function calm() {
  try { if (!game.settings.get(NS, "motion")) return true; } catch { /* настройка ещё не готова */ }
  return matchMedia("(prefers-reduced-motion: reduce)").matches;
}
/* Открыть карту у себя */
export function open(cardOrId, opts = {}) {
  const c = typeof cardOrId === "string" ? card(cardOrId) : cardOrId;
  if (!c) return null;
  return V().show(viewerDef(c), {
    sound: read("cardSound", true), depth: Number(read("cardDepth", 1)) || 1, calm: calm(),
    from: opts.from, zones: !!opts.zones, hint: opts.hint, onClose: opts.onClose
  });
}
export const close = () => V().close();
export const isOpen = () => !!viewer?.open;
/* Мастер показывает карту всем: у каждого игрока она открывается на весь экран */
export function showToAll(id) {
  if (!game.user.isGM || !card(id)) return;
  game.socket.emit(SOCKET, { kind: "card", id, by: game.user.id });
  open(id);
}
export function closeForAll() {
  if (!game.user.isGM) return;
  game.socket.emit(SOCKET, { kind: "cardClose", by: game.user.id });
  close();
}
export function listen() {
  game.socket.on(SOCKET, (msg) => {
    if (!msg || msg.by === game.user.id) return;
    if (msg.kind === "card") open(String(msg.id));
    else if (msg.kind === "cardClose") close();
  });
}
