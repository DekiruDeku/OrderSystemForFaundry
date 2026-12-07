/* =========================================================================
   Order | Режим социалки: всё, что зависит от системы Order и соседних модулей.
   Здесь собраны обращения к данным актёров, к окну «Прокачка», к портрету Token HUD
   и к модулю Visual Novel Maker. Остальной код режима про систему не знает.
   ========================================================================= */

import { NS } from "./data.js";
import * as R from "./rules.js";

export const SYSTEM_ID = "Order";
export const PC_TYPE = "Player";
export const NPC_TYPE = "NPC";
const VN_ID = "visual-novel-maker";

let LA = null; // module/leveling/actions.js системы, если есть

/* Подключить правила и запись прокачки системы. Без них работают запасные таблицы из rules.js. */
export async function init() {
  const at = (path) => foundry.utils.getRoute(`systems/${SYSTEM_ID}/${path}`);
  try {
    const rules = await import(at("module/leveling/rules.js"));
    LA = await import(at("module/leveling/actions.js"));
    R.setLeveling(rules);
  } catch (e) {
    LA = null;
    R.setLeveling(null);
    console.info(`${NS} | окно «Прокачка» не найдено, тренировка навыков пишется напрямую в предмет`);
  }
}

/* ---------- кто есть кто ---------- */
export const actor = (id) => game.actors.get(id) ?? null;
const cssColor = (c) => String(c?.css ?? c ?? "") || "#e3172f";

/* Игрок персонажа: сначала тот, у кого он назначен, потом любой владелец не из мастеров */
export function ownerOf(a) {
  if (!a) return null;
  return game.users.find((u) => !u.isGM && u.character?.id === a.id)
    ?? game.users.find((u) => !u.isGM && a.testUserPermission(u, "OWNER")) ?? null;
}
export const colorOf = (a) => cssColor(ownerOf(a)?.color ?? game.users.activeGM?.color);
export const userColor = (u = game.user) => cssColor(u?.color);
export const ownerName = (a) => ownerOf(a)?.name ?? "мастер";
export const canControl = (user, a) => !!a && (user.isGM || a.testUserPermission(user, "OWNER"));

/* Отряд: список из состояния, а если он пуст — назначенные персонажи игроков, затем все бойцы с владельцем */
export function party(state) {
  const listed = (state?.party ?? []).map(actor).filter(Boolean);
  if (listed.length) return listed;
  const assigned = [...new Set(game.users.filter((u) => !u.isGM && u.character).map((u) => u.character))];
  if (assigned.length) return assigned;
  return game.actors.filter((a) => a.type === PC_TYPE && a.hasPlayerOwner);
}
export const partyCandidates = () => game.actors.filter((a) => a.type === PC_TYPE).sort((a, b) => a.name.localeCompare(b.name, "ru"));

/* ---------- портрет и спрайт ---------- */
/* Портрет в режиме: свой флаг order-social.portrait = { src, x, y, zoom }, его задаёт мастер
   на полосе выбора. Без него берётся кадр Token HUD системы (Order.tokenHudPortrait), затем картинка актёра.
   src "" — картинка не своя. x/y — точка кадра в процентах, zoom — масштаб. */
const flag = (a, key) => { try { return a?.getFlag(NS, key); } catch { return undefined; } };
export const PORTRAIT_ZOOM = [1, 4];
const cleanSrc = (v) => (typeof v === "string" ? v.trim() : "");
export function portraitOf(a) {
  let hud = null;
  try { hud = a?.getFlag(SYSTEM_ID, "tokenHudPortrait") ?? null; } catch { hud = null; }
  const own = flag(a, "portrait") ?? null, d = own ?? hud;
  return {
    src: cleanSrc(own?.src) || cleanSrc(hud?.src) || a?.img || "icons/svg/mystery-man.svg",
    x: R.clamp(R.num(d?.x, 50), 0, 100), y: R.clamp(R.num(d?.y, 14), 0, 100),
    zoom: R.clamp(R.num(d?.zoom, 1), PORTRAIT_ZOOM[0], PORTRAIT_ZOOM[1]),
    own: cleanSrc(own?.src), custom: !!own
  };
}
/* d = { src, x, y, zoom } или null — вернуть кадр Token HUD */
export const setPortrait = (a, d) => (d
  ? a.setFlag(NS, "portrait", { src: cleanSrc(d.src), x: +R.num(d.x, 50).toFixed(1), y: +R.num(d.y, 14).toFixed(1), zoom: +R.num(d.zoom, 1).toFixed(2) })
  : a.unsetFlag(NS, "portrait"));
/* Спрайт в полный рост. Порядок: свой флаг режима → спрайт актёра из Visual Novel Maker
   (флаг vnStanding, в самом модуле он задаётся как «стоячий» портрет) → картинка актёра. */
export function vnSprite(a) {
  let v = "";
  try { v = a?.getFlag?.(VN_ID, "vnStanding") ?? ""; } catch { v = a?.flags?.[VN_ID]?.vnStanding ?? ""; }
  return typeof v === "string" ? v.trim() : "";
}
export const spriteOf = (a) => flag(a, "sprite") || vnSprite(a) || a?.img || "icons/svg/mystery-man.svg";
/* масштаб спрайта из того же модуля (vnScale), в разумных пределах */
export const vnScale = (a) => R.clamp(R.num(a?.flags?.[VN_ID]?.vnScale, 1) || 1, 0.5, 2);
/* откуда взят спрайт: "own" | "vn" | "img" — портрет без вырезки ставится в рамку */
export const spriteSource = (a) => (flag(a, "sprite") ? "own" : vnSprite(a) ? "vn" : "img");
export const setSprite = (a, src) => (src ? a.setFlag(NS, "sprite", src) : a.unsetFlag(NS, "sprite"));

/* ---------- НПС как карты колоды ---------- */
export const isNpc = (a) => a?.type === NPC_TYPE;
export const npcActors = () => game.actors.filter(isNpc).sort((a, b) => a.name.localeCompare(b.name, "ru"));
/* Пулы — папки актёров, в которых есть НПС */
export function pools() {
  return game.folders.filter((f) => f.type === "Actor" && f.contents.some(isNpc))
    .map((f) => ({ id: f.id, name: f.name, ids: f.contents.filter(isNpc).map((a) => a.id) }));
}
export function npcInfo(a) {
  if (!a) return null;
  const race = flag(a, "race") || a.items?.find((i) => i.type === "Race")?.name || "";
  return { id: a.id, name: a.name, img: spriteOf(a), role: flag(a, "role") || "", race, tint: flag(a, "tint") || "#e3172f",
    knowledge: R.charValue(a, "Knowledge") };
}
/* Подписи карты, как их задал мастер: без подстановок. raceItem — раса из предмета актёра, она показывается, если своя не задана. */
export function npcTags(a) {
  return { role: String(flag(a, "role") ?? ""), race: String(flag(a, "race") ?? ""), raceItem: a?.items?.find((i) => i.type === "Race")?.name ?? "" };
}
export function setNpcTag(a, key, value) {
  const v = String(value ?? "").trim().slice(0, 40);
  return v ? a.setFlag(NS, key, v) : a.unsetFlag(NS, key);
}
/* Чем занят НПС: заготовка из флага (строка или таблица по id точки) */
export function doingOf(a, pointId) {
  const d = flag(a, "doing");
  if (typeof d === "string") return d;
  return d?.[pointId] ?? d?._ ?? "";
}

/* ---------- запись в актёров ---------- */
export const stressOf = (a) => R.num(a?.system?.Stress?.value);
export const setStress = (a, value) => a.update({ "system.Stress.value": Math.round(value) });

export async function commitCharTraining(a, key, upd) {
  await a.update({ [`system.${key}.value`]: upd.value, [`system.${key}.filledSegments`]: upd.filled });
}
/* Тренировка навыка или заклинания. С окном «Прокачка» запись идёт через него: шкала, уровни,
   выбор улучшения и своя карточка в чате. Возвращает { level, filled, gained, card }.
   Если запись системы упала уже после обновления предмета, второй раз очки не начисляются. */
export async function commitItemTraining(a, item, t, net) {
  const expect = R.addItemPoints(item, net);
  if (LA?.commitTraining) {
    try {
      const res = await LA.commitTraining(a, item, {
        charKey: t.stat, bonus: t.bonus, mod: t.mod, dc: t.dc, roll: null,
        rolls: t.dice.map((r) => ({ nat: r.d, total: r.total, crit: r.kind === "crit", one: r.kind === "fumble", ok: r.kind === "ok" || r.kind === "crit" }))
      }, { net });
      return { level: res.level, filled: res.filled, gained: res.gained ?? [], card: true };
    } catch (e) {
      console.warn(`${NS} | запись тренировки через окно «Прокачка» не удалась`, e);
      if (R.num(item.system?.Level) === expect.level && R.num(item.system?.filledSegments) === expect.filled) return { ...expect, card: false };
    }
  }
  await item.update({ "system.Level": expect.level, "system.filledSegments": expect.filled });
  return { ...expect, card: false };
}
/* Снимок навыка или заклинания перед тренировкой: по нему мастер отменяет её итог */
export function itemSnapshot(a, item) {
  return {
    level: R.num(item?.system?.Level), filled: R.num(item?.system?.filledSegments),
    pending: foundry.utils.deepClone(item?.flags?.[SYSTEM_ID]?.leveling?.pending ?? []),
    day: R.num(a?.flags?.[SYSTEM_ID]?.leveling?.day?.count), viaSystem: !!LA?.commitTraining
  };
}
/* Вернуть навык или заклинание к снимку. Если за это время игрок уже выбрал улучшение нового уровня,
   сначала откатываем этот выбор средствами окна «Прокачка», потом возвращаем уровень и шкалу. */
export async function undoItemTraining(a, snap) {
  const item = a?.items?.get(snap.id);
  if (!item) throw new Error("item not found");
  const opt = LA?.opt ? LA.opt() : {};
  if (LA?.revertLevel) {
    for (let lvl = R.num(item.system?.Level); lvl > snap.level; lvl--) {
      const picked = (item.flags?.[SYSTEM_ID]?.leveling?.history ?? []).some((h) => h.level === lvl);
      if (picked) { try { await LA.revertLevel(a, item, lvl); } catch (e) { console.warn(`${NS} | откат выбора улучшения`, e); } }
    }
  }
  const upd = { "system.Level": snap.level, "system.filledSegments": snap.filled };
  if (snap.viaSystem) upd[`flags.${SYSTEM_ID}.leveling.pending`] = snap.pending ?? [];
  await item.update(upd, opt);
  if (snap.viaSystem) {
    try { await LA?.syncVariantLevels?.(a, item, snap.level); } catch (e) { console.warn(`${NS} | уровни вариантов`, e); }
    /* keepDay: очко выдано мимо счётчика тренировок за день (смежное от учителя) */
    if (!snap.keepDay) await a.update({ [`flags.${SYSTEM_ID}.leveling.day.count`]: snap.day }, opt);
  }
}
/* Выдать О.О. навыку или заклинанию без тренировки: через окно «Прокачка», если оно есть
   (новый уровень тогда ждёт выбора улучшения), иначе прямо в предмет. Возвращает { level, filled, gained }. */
export async function grantItemPoints(a, item, n) {
  if (LA?.gmAddPoints) { const res = await LA.gmAddPoints(a, item, n); if (res) return res; }
  const res = R.addItemPoints(item, n);
  await item.update({ "system.Level": res.level, "system.filledSegments": res.filled });
  return res;
}
/* Тренировки за социальный день из окна «Прокачка»: { used, limit } или null, если окна в системе нет */
export function dayInfo(a) {
  if (!LA?.dayCount) return null;
  return { used: R.num(LA.dayCount(a)), limit: R.dayLimit() };
}

/* Новый день: счётчик тренировок окна «Прокачка» */
export async function newDay(actors) {
  if (!LA?.newDay) return;
  for (const a of actors) { try { await LA.newDay(a); } catch (e) { console.warn(`${NS} | newDay`, e); } }
}

/* ---------- Visual Novel Maker ---------- */
const vnApi = () => { const m = game.modules.get(VN_ID); return m?.active ? m.api ?? null : null; };
export const vnAvailable = () => !!vnApi()?.liveController;
export const vnActive = () => { try { return !!vnApi()?.liveController?.isActive(); } catch { return false; } };

/* Начать живую сцену модуля: фон локации, название места, персонаж игрока и НПС */
export async function vnStart({ bg, title, actors }) {
  const api = vnApi(), live = api?.liveController;
  if (!live) return false;
  if (!live.isActive()) await live.start({ broadcasting: true });
  if (bg) live.setBackground(bg);
  if (title) live.setLocation(title);
  for (const a of actors.filter(Boolean)) {
    const own = flag(a, "sprite");
    const vnFlags = a.flags?.[VN_ID];
    if (!own && vnFlags && Object.keys(vnFlags).length && api.addCharacterToStage) api.addCharacterToStage(a);
    else await live.enterCharacter({ id: a.id, src: spriteOf(a), name: a.name, scale: R.num(vnFlags?.vnScale, 1) });
  }
  try { api.openDirector?.(); } catch { /* панель режиссёра откроется из инструментов сцены */ }
  return true;
}
export async function vnEnd() {
  try { await vnApi()?.liveController?.end(); } catch (e) { console.warn(`${NS} | vnEnd`, e); }
}

/* ---------- кубики ---------- */
/* Бросок на клиенте того, кто нажал. С Dice So Nice кости видят все. Возвращает выпавшие грани. */
export async function roll(formula) {
  const r = await new foundry.dice.Roll(formula).evaluate();
  try { if (game.dice3d?.showForRoll) await game.dice3d.showForRoll(r, game.user, true); } catch { /* без 3D-костей */ }
  return (r.dice?.[0]?.results ?? []).map((x) => Number(x.result));
}

/* Выбор картинки: окно файлов Foundry */
export function pickImage(current, callback) {
  const FP = foundry.applications?.apps?.FilePicker?.implementation ?? globalThis.FilePicker;
  if (!FP) return ui.notifications.warn("Не удалось открыть выбор файла.");
  new FP({ type: "image", current: current || "", callback }).browse();
}
