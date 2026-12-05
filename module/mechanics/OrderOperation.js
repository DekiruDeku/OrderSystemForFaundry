/**
 * Order | Операция: брифинг, условности, разбор (рулбук, с. 100 и 400–401).
 * Окно — вкладка Пульта ГМа (apps/OrderGmConsole.js), здесь данные и действия.
 *
 * Что умеет
 * ---------
 *  - Брифинг: название, задача, противник, угроза. Уходит отряду карточкой от Оператора.
 *  - Погода (d6): шесть условностей. Числовые эффекты ложатся на бойцов обычным эффектом
 *    (модификатор характеристики, как у дебаффов), остальное — текст для ГМа.
 *  - Ситуация (d12): двенадцать событий. Кубики из описания бросаются сразу. Карта скрыта
 *    от игроков, пока ГМ её не откроет.
 *  - Разбор: выплата в ГАЦ и О.О. за заслуги по бойцам, раненые в медотдел, отчёт в чат.
 *
 * Как устроено
 * ------------
 *  - Состояние операции — настройка мира Order.operation (объект, без окна настроек).
 *  - Эффект погоды помечен флагом flags.Order.operationWeather; «Снять погоду» убирает его
 *    со всех актёров мира и токенов сцены.
 *  - О.О. вкладываются в характеристику или изучаемый навык через leveling/actions.js:
 *    свободного запаса О.О. в правилах нет.
 *  - Чего в рулбуке нет и что решает ГМ: число бонуса Скрытности в тумане, «минусы сущностям
 *    тьмы», состав врагов прорыва. Токены событий система не выставляет.
 */
import { hpContext } from "../core/hp-ledger.js";
import { CHANGE_TYPES } from "../core/effects.js";
import * as R from "../leveling/rules.js";
import { gmCharPoints, gmAddPoints } from "../leveling/actions.js";

const SYS = "Order";
const SETTING = "operation";
const WEATHER_FLAG = "operationWeather";

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const str = (v, max) => String(v ?? "").trim().slice(0, max);

export const DIFFICULTY = { easy: "Лёгкая", mid: "Средняя", hard: "Тяжёлая" };

/**
 * Погодные условности. effects — то, что система может наложить сама:
 * scope "all" — правило для всех, "picked" — только для тех, кого выберет ГМ (маги школы).
 */
export const WEATHER = [
  { id: 1, name: "Яркий день", text: "Светит яркое солнце, на небе ни облачка. Сущности тьмы получают минусы, маги Света +2 к Магии.",
    effects: [{ scope: "picked", key: "Magic", value: 2, who: "магам Света" }] },
  { id: 2, name: "Облачный день", text: "Солнце затянуто тучами, ветер вовсю разгулялся. Маги Ветра +2 к Магии.",
    effects: [{ scope: "picked", key: "Magic", value: 2, who: "магам Ветра" }] },
  { id: 3, name: "Дождь", text: "Пошёл холодный дождь, всё намокло. −2 к Меткости. Маги Воды могут применять некоторые заклинания бесплатно.",
    effects: [{ scope: "all", key: "Accuracy", value: -2, who: "всем" }] },
  { id: 4, name: "Гроза", text: "В чёрных тучах мерцают молнии, слышны раскаты грома. Маги Молнии +2 к Магии.",
    effects: [{ scope: "picked", key: "Magic", value: 2, who: "магам Молнии" }] },
  { id: 5, name: "Болото", text: "После проливных дождей земля превратилась в болото. −2 к Ловкости всем, кроме магов Земли.",
    effects: [{ scope: "all", key: "Dexterity", value: -2, who: "всем, кроме магов Земли" }] },
  { id: 6, name: "Туман", text: "Всё застлало туманом, солнечные лучи почти не достигают земли. Бонус к Скрытности (число в рулбуке пропущено, решает ГМ). Маги Света −2 к Магии.",
    effects: [{ scope: "picked", key: "Magic", value: -2, who: "магам Света" }] }
];

/** Ситуации. dice — кубики из описания: [подпись, формула]. */
export const EVENTS = [
  { id: 1, name: "Малый демонический прорыв", text: "Посреди боя откроется демонический разрыв, из которого полезут низшие демоны.", dice: [["Низших демонов", "1d8"]] },
  { id: 2, name: "Гражданские", text: "На поле боя оказались мирные граждане. Они напуганы и не знают, что делать.", dice: [["Гражданских", "1d8"]] },
  { id: 3, name: "Ошибка разведки", text: "В поле зрения разведчиков попали далеко не все враги. Добавь противников в соответствии с имеющимися.", dice: [["Противников сверху", "1d4"]] },
  { id: 4, name: "Средний демонический прорыв", text: "Посреди боя откроется демонический разрыв: низшие демоны и выходцы бездны.", dice: [["Низших демонов", "1d4"], ["Выходцев бездны", "1d2"]] },
  { id: 5, name: "Место магической силы", text: "Один тип магии получает здесь +3 к Магии. Какой — по таблице d12 из создания персонажа.", dice: [["Строка таблицы магии", "1d12"]] },
  { id: 6, name: "Патрульные полицейские", text: "В горячее событие вмешаются полицейские, по машине на пару.", dice: [["Патрульных", "1d6"]] },
  { id: 7, name: "Опасный демонический прорыв", text: "Посреди боя возникают выходцы бездны.", dice: [["Выходцев бездны", "1d4"]] },
  { id: 8, name: "Странствующий гуль", text: "На запах крови явились изголодавшиеся гули. Они хотят свежего мяса.", dice: [["Тип гуля", "1d4"], ["Гулей", "1d4"]] },
  { id: 9, name: "Сильный случайный прохожий", text: "Крути колоду Гильдии или Наёмников. Захочет ли он кому-то помочь или пойдёт по своим делам — его дело.", dice: [] },
  { id: 10, name: "Странствующий вампир", text: "На запах крови явился зависимый вампир, и он хочет пить.", dice: [] },
  { id: 11, name: "Подкрепление", text: "Вам поможет ближайший отряд бойцов ОПБСАН.", dice: [["Через ходов", "1d8"]] },
  { id: 12, name: "Жнецы", text: "Рядом с полем боя мелькают жнецы. Что они сделают — неизвестно.", dice: [] }
];

const EMPTY = Object.freeze({ name: "", task: "", enemy: "", diff: "mid", weather: 0, event: 0, eventNote: "", eventOpen: false, sent: false });

/* ------------------------------------------------------------------ состояние */

export function getOperation() {
  let raw = null;
  try { raw = game.settings.get(SYS, SETTING); } catch { raw = null; }
  const o = raw && typeof raw === "object" ? raw : {};
  return {
    name: str(o.name, 60), task: str(o.task, 160), enemy: str(o.enemy, 160),
    diff: DIFFICULTY[o.diff] ? o.diff : "mid",
    weather: WEATHER.some((w) => w.id === num(o.weather)) ? num(o.weather) : 0,
    event: EVENTS.some((e) => e.id === num(o.event)) ? num(o.event) : 0,
    eventNote: str(o.eventNote, 200), eventOpen: !!o.eventOpen, sent: !!o.sent
  };
}

export async function saveOperation(patch = {}) {
  if (!game.user?.isGM) return getOperation();
  const next = { ...getOperation(), ...patch };
  await game.settings.set(SYS, SETTING, next);
  return next;
}

export const weatherOf = (op = getOperation()) => WEATHER.find((w) => w.id === op.weather) ?? null;
export const eventOf = (op = getOperation()) => EVENTS.find((e) => e.id === op.event) ?? null;

/* ------------------------------------------------------------------ колоды */

async function d(formula) { const r = await new Roll(formula).evaluate(); return num(r.total); }

/** Вытянуть погоду. Прежний эффект погоды снимается: условность на операцию одна. */
export async function drawWeather() {
  if (!game.user?.isGM) return null;
  await clearWeather();
  const id = await d("1d6");
  await saveOperation({ weather: id });
  return WEATHER.find((w) => w.id === id) ?? null;
}

/** Вытянуть ситуацию: кубики описания бросаются сразу, карта остаётся закрытой от игроков. */
export async function drawEvent() {
  if (!game.user?.isGM) return null;
  const id = await d("1d12");
  const ev = EVENTS.find((e) => e.id === id);
  const parts = [];
  for (const [label, formula] of ev?.dice ?? []) parts.push(`${label}: ${await d(formula)}`);
  await saveOperation({ event: id, eventNote: parts.join(". "), eventOpen: false });
  return ev ?? null;
}

/** Открыть ситуацию игрокам карточкой в чат. */
export async function revealEvent() {
  if (!game.user?.isGM) return false;
  const op = getOperation();
  const ev = eventOf(op);
  if (!ev) return false;
  await ChatMessage.create({
    speaker: { alias: "Оператор" },
    content: `<p><strong>Ситуация: ${esc(ev.name)}</strong></p><p>${esc(ev.text)}</p>${op.eventNote ? `<p>${esc(op.eventNote)}.</p>` : ""}`,
    style: CONST.CHAT_MESSAGE_STYLES.OTHER
  });
  await saveOperation({ eventOpen: true });
  return true;
}

/* ------------------------------------------------------------------ эффект погоды */

function everyActor() {
  const seen = new Set(), out = [];
  const push = (a) => { if (a && !seen.has(a.uuid ?? a.id)) { seen.add(a.uuid ?? a.id); out.push(a); } };
  for (const a of game.actors ?? []) push(a);
  for (const t of canvas?.tokens?.placeables ?? []) push(t.actor);
  return out;
}

const weatherEffects = (actor) => actor?.effects?.filter?.((e) => e.getFlag?.(SYS, WEATHER_FLAG)) ?? [];

/**
 * Наложить эффект погоды на актёров.
 * @param {number} index  номер эффекта в WEATHER[].effects
 * @param {Actor[]} actors
 * @returns {Promise<number>} на скольких бойцов лёг эффект
 */
export async function applyWeather(index, actors) {
  if (!game.user?.isGM) return 0;
  const w = weatherOf();
  const fx = w?.effects?.[index];
  if (!fx) return 0;
  const tag = `${w.id}.${index}`;
  let n = 0;
  for (const actor of actors ?? []) {
    if (!actor || weatherEffects(actor).some((e) => e.getFlag(SYS, WEATHER_FLAG) === tag)) continue;
    try {
      await actor.createEmbeddedDocuments("ActiveEffect", [{
        name: `Погода: ${w.name}`,
        img: "icons/svg/windmill.svg",
        description: `${R.CHAR[fx.key] ?? fx.key} ${fx.value > 0 ? "+" : "−"}${Math.abs(fx.value)}. Условность операции, снимается из Пульта ГМа.`,
        changes: [{ key: `myCustomEffect.${fx.key}Mod`, type: CHANGE_TYPES.CUSTOM, value: String(fx.value) }],
        flags: { [SYS]: { [WEATHER_FLAG]: tag } }
      }]);
      n += 1;
    } catch (err) {
      console.warn("Order | operation | weather effect failed", actor?.name, err);
    }
  }
  return n;
}

/** Снять погодные эффекты со всех. */
export async function clearWeather() {
  if (!game.user?.isGM) return 0;
  let n = 0;
  for (const actor of everyActor()) {
    const ids = weatherEffects(actor).map((e) => e.id);
    if (!ids.length) continue;
    try { await actor.deleteEmbeddedDocuments("ActiveEffect", ids); n += 1; } catch (err) { console.warn("Order | operation | weather clear failed", actor?.name, err); }
  }
  return n;
}

/** На скольких бойцах сейчас лежит эффект погоды. */
export const weatherCount = () => everyActor().filter((a) => weatherEffects(a).length).length;

/* ------------------------------------------------------------------ брифинг */

/** Текст брифинга для предпросмотра и для чата. */
export function briefingHTML(op = getOperation()) {
  const w = weatherOf(op);
  const row = (k, v) => `<tr><th style="text-align:left;padding-right:10px;font-weight:600">${k}</th><td>${v}</td></tr>`;
  return `<p><strong>Оператор:</strong> Отряд, есть работа${op.name ? `. Операция «${esc(op.name)}»` : ""}. Сбор в арсенале.</p>`
    + `<table>${row("Задача", esc(op.task) || "уточняется")}${row("Противник", esc(op.enemy) || "уточняется")}${row("Угроза", DIFFICULTY[op.diff])}${row("Погода", w ? `${esc(w.name)}. ${esc(w.text)}` : "сводки пока нет")}</table>`;
}

/** Отправить брифинг отряду. */
export async function sendBriefing() {
  if (!game.user?.isGM) return false;
  const op = getOperation();
  await ChatMessage.create({ speaker: { alias: "Оператор" }, content: briefingHTML(op), style: CONST.CHAT_MESSAGE_STYLES.OTHER });
  await saveOperation({ sent: true });
  return true;
}

/* ------------------------------------------------------------------ разбор */

/** Отряд: бойцы игроков. */
export function squad() {
  return Array.from(game.actors ?? []).filter((a) => a.type === "Player" && a.hasPlayerOwner).sort((a, b) => String(a.name).localeCompare(String(b.name), "ru"));
}

/** Куда можно вложить О.О. бойца: характеристики и то, что он изучает. */
export function trainTargets(actor) {
  const chars = R.CHAR_ORDER.map((key) => ({ id: `char:${key}`, name: R.CHAR[key] }));
  const items = Array.from(actor?.items ?? []).filter((i) => R.isTrainable(i)).map((i) => ({ id: `item:${i.id}`, name: i.name })).sort((a, b) => a.name.localeCompare(b.name, "ru"));
  return { chars, items };
}

/** Очки эффектов бойца для таблицы разбора: [{name, state}]. */
export function debuffsOf(actor) {
  return (actor?.effects?.filter?.((e) => e.getFlag?.(SYS, "debuffKey")) ?? []).map((e) => ({ name: e.name, state: num(e.getFlag(SYS, "stateKey"), 1) }));
}

/**
 * Выдать выплату и О.О.
 * @param {Array<{actorId: string, gac?: number, oo?: number, target?: string, merit?: string}>} rows
 */
export async function payout(rows) {
  if (!game.user?.isGM) return 0;
  const lines = [];
  for (const row of rows ?? []) {
    const actor = game.actors.get(row.actorId);
    if (!actor) continue;
    const gac = Math.max(0, num(row.gac));
    const oo = Math.max(0, Math.trunc(num(row.oo)));
    const parts = [];
    if (gac > 0) {
      await actor.update({ "system.gacs": Math.round((num(actor.system?.gacs) + gac) * 100) / 100 });
      parts.push(`${gac.toLocaleString("ru-RU")} ГАЦ`);
    }
    if (oo > 0 && row.target) {
      const [kind, id] = String(row.target).split(":");
      try {
        if (kind === "char" && R.CHAR[id]) { await gmCharPoints(actor, id, oo); parts.push(`${oo} О.О. в «${R.CHAR[id]}»`); }
        else if (kind === "item") { const item = actor.items.get(id); if (item) { await gmAddPoints(actor, item, oo); parts.push(`${oo} О.О. в «${item.name}»`); } }
      } catch (err) {
        console.warn("Order | operation | training points failed", actor.name, err);
      }
    }
    if (!parts.length) continue;
    const merit = str(row.merit, 80);
    lines.push(`<li><strong>${esc(actor.name)}</strong>: ${esc(parts.join(", "))}${merit ? ` — ${esc(merit)}` : ""}</li>`);
  }
  if (!lines.length) return 0;
  const op = getOperation();
  await ChatMessage.create({
    speaker: { alias: "Оператор" },
    content: `<p><strong>Разбор операции${op.name ? ` «${esc(op.name)}»` : ""}</strong></p><ul>${lines.join("")}</ul>`,
    style: CONST.CHAT_MESSAGE_STYLES.OTHER
  });
  return lines.length;
}

/** Медотдел: раненым бойцам возвращается полное ХП. Эффекты и стресс остаются — их лечат отдельно. */
export async function medbay(actors) {
  if (!game.user?.isGM) return 0;
  const lines = [];
  for (const actor of actors ?? []) {
    const hp = actor?.system?.Health;
    if (!hp) continue;
    const before = num(hp.value), max = num(hp.max);
    if (before >= max) continue;
    await actor.update({ "system.Health.value": max }, hpContext({ label: "Медотдел", note: "лечение после операции" }));
    const left = debuffsOf(actor);
    lines.push(`<li><strong>${esc(actor.name)}</strong>: ХП ${before} → ${max}${left.length ? `. Остаются: ${esc(left.map((x) => x.name).join(", "))}` : ""}</li>`);
  }
  if (!lines.length) return 0;
  await ChatMessage.create({ speaker: { alias: "Медотдел" }, content: `<p><strong>Медотдел</strong></p><ul>${lines.join("")}</ul>`, style: CONST.CHAT_MESSAGE_STYLES.OTHER });
  return lines.length;
}

/** Закрыть операцию: снять погоду и очистить брифинг. */
export async function closeOperation() {
  if (!game.user?.isGM) return;
  await clearWeather();
  await game.settings.set(SYS, SETTING, { ...EMPTY });
}

/** Вызывается из init системы: настройка-хранилище операции. */
export function registerOrderOperation() {
  game.settings.register(SYS, SETTING, { name: "Операция", scope: "world", config: false, type: Object, default: { ...EMPTY } });
}
