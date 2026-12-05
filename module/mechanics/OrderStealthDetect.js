/**
 * Order | Обнаружение скрытых: «Искать» и Пассивная внимательность (рулбук, с. 247 и 261).
 *
 * Скрытый токен — это токен с включённым «Спрятать токен» (флаг flags.Order.stealthHidden,
 * mechanics/OrderTokenStealth.js). Здесь решается, останется ли он скрытым.
 *
 * Правила
 * -------
 *  - Пассивная внимательность: радиус 1 + Знания клеток (перк «Наблюдательность» даёт +3).
 *  - Скрытый входит в зону Пассивной внимательности врага: бросок Скрытности против броска
 *    Знаний врага. Проиграл — обнаружен, скрытность снимается.
 *  - «Искать» (основное действие): боец бросает d20 + Знания открыто. Каждый скрытый враг в его
 *    зоне Пассивной внимательности бросает Скрытность против этого результата. Выбросил столько
 *    же или больше — остался скрытым, меньше — обнаружен.
 *  - Тот же бросок используют реакции: скрытый, вошедший в зону «Поиска цели»
 *    (combat/OrderOverwatch.js), сначала проверяется здесь.
 *
 * Кто что видит
 * -------------
 * Броски Скрытности и Знаний наблюдателя кидает клиент активного ГМа, сообщение уходит шёпотом
 * ГМам. Игроки видят только итог: «обнаружен» — или ничего. Ответ на «Искать» одинаков и когда
 * рядом никого нет, и когда скрытый выиграл бросок: так поиск не выдаёт, что кто-то прячется.
 */
import { getActorCharacteristicTotal } from "./OrderDamageFormula.js";
import { cellsBetween, tokenCenter, pulseZone, zoneColor } from "../ui/OrderZones.js";
import { registerGMHandler, sendToGM } from "../core/socket.js";
import { OrderSfx } from "../ui/OrderSfx.js";

const SYS = "Order";
const BUS = "itemBus";
const SEARCH = "STEALTH_SEARCH";
const SETTING = "stealthAutoDetect";
const NAME_SEARCH = /^искать(?!\s*[-–—]\s*соц)/u;
const NAME_OBSERVANT = /^наблюдательность/u;
const SAME_PAIR_MS = 1500;

const lc = (s) => String(s ?? "").toLocaleLowerCase("ru-RU").replace(/ё/g, "е").trim();
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const sfx = (n) => { try { OrderSfx.play(n); } catch { /* звук не ломает механику */ } };
const isExecutor = () => { try { return !!game.users.activeGM?.isSelf; } catch { return !!game.user?.isGM; } };
const gmIds = () => game.users.filter((u) => u.isGM).map((u) => u.id);
const autoOn = () => { try { return game.settings.get(SYS, SETTING) !== false; } catch { return true; } };

/* ------------------------------------------------------------------ флаг скрытности */
// Флаг ставит и рисует mechanics/OrderTokenStealth.js. Тот файл подключён отдельной строкой
// в system.json, поэтому здесь его не импортируем (второй экземпляр модуля удвоил бы его хуки),
// а читаем и пишем тот же флаг напрямую.
const STEALTH_FLAG = "stealthHidden";

/** Скрыт ли токен кнопкой «Спрятать токен». */
export const isStealthHidden = (tokenDoc) => { try { return !!tokenDoc?.getFlag?.(SYS, STEALTH_FLAG); } catch { return false; } };

async function setStealthHidden(tokenDoc, hidden) {
  if (!tokenDoc || isStealthHidden(tokenDoc) === !!hidden) return false;
  await tokenDoc.setFlag(SYS, STEALTH_FLAG, !!hidden);
  return true;
}

/* ------------------------------------------------------------------ кто кому враг */

export const teamOf = (tokenDoc) => (num(tokenDoc?.disposition) < 0 ? "enemies" : "players");
export const hostile = (a, b) => teamOf(a) !== teamOf(b);

const alive = (actor) => num(actor?.system?.Health?.value, 1) > 0;

/** Радиус Пассивной внимательности в клетках: 1 + Знания, «Наблюдательность» даёт ещё 3. */
export function passiveCells(actor) {
  if (!actor) return 0;
  const observant = Array.from(actor.items ?? []).some((i) => NAME_OBSERVANT.test(lc(i.name)));
  return Math.max(0, 1 + num(getActorCharacteristicTotal(actor, "Knowledge")) + (observant ? 3 : 0));
}

/* ------------------------------------------------------------------ закрытые броски */

const signed = (n) => (n < 0 ? `- ${Math.abs(n)}` : `+ ${n}`);

async function rollCheck(actor, key, { dis = false } = {}) {
  const bonus = num(getActorCharacteristicTotal(actor, key));
  const roll = await new Roll(`${dis ? "2d20kl1" : "1d20"} ${signed(bonus)}`).evaluate();
  return { roll, total: num(roll.total), bonus, die: num(roll.total) - bonus };
}

const rollText = (r) => `${r.total} <span style="opacity:.7">(${r.die} ${signed(r.bonus)})</span>`;

/** @type {Map<string, {at: number, result: Promise<object>}>} пара «скрытый:наблюдатель» → недавний бросок */
const recent = new Map();

/**
 * Проверка обнаружения: Скрытность скрытого против Знаний наблюдателя. Только на клиенте
 * активного ГМа. Скрытый остаётся скрытым, если выбросил столько же или больше.
 *
 * @param {object} p
 * @param {TokenDocument} p.hidden          скрытый токен
 * @param {TokenDocument} p.watcher         кто может заметить
 * @param {number|null} [p.watcherTotal]    готовый результат наблюдателя («Искать»); иначе Знания кидаются здесь
 * @param {string} [p.why]                  из-за чего проверка — строка для ГМа
 * @param {boolean} [p.dis]                 Скрытность с помехой (атака из скрытности)
 * @returns {Promise<{found: boolean, skipped?: boolean}>}
 */
export async function detectContest({ hidden, watcher, watcherTotal = null, why = "", dis = false } = {}) {
  if (!isExecutor() || !hidden?.actor || !watcher?.actor || !isStealthHidden(hidden)) return { found: false, skipped: true };
  // одно перемещение может зацепить и Пассивную внимательность, и зону «Поиска цели» того же бойца:
  // бросок на пару один. «Искать» приходит со своим результатом и кидается всегда.
  const moving = watcherTotal === null || watcherTotal === undefined;
  const pair = `${hidden.id}:${watcher.id}`;
  const prev = moving ? recent.get(pair) : null;
  if (prev && Date.now() - prev.at < SAME_PAIR_MS) return prev.result;

  const result = (async () => {
    const st = await rollCheck(hidden.actor, "Stealth", { dis });
    let wTotal = watcherTotal, wText = `${num(watcherTotal)}`, rolls = [st.roll];
    if (wTotal === null || wTotal === undefined) {
      const kn = await rollCheck(watcher.actor, "Knowledge");
      wTotal = kn.total; wText = rollText(kn); rolls.push(kn.roll);
    }
    const found = st.total < num(wTotal);
    await ChatMessage.create({
      whisper: gmIds(),
      speaker: { alias: "Скрытность" },
      rolls,
      sound: null,
      content: `<div class="order-stealth-check"><p><strong>${esc(hidden.name)}</strong>: Скрытность ${rollText(st)}${dis ? ", с помехой" : ""} против Знаний <strong>${esc(watcher.name)}</strong> ${wText}.</p>`
        + `<p><strong>${found ? "Обнаружен" : "Остаётся скрытым"}</strong>${why ? `. ${esc(why)}` : ""}.</p></div>`,
      flags: { [SYS]: { stealthCheck: { hidden: hidden.id, watcher: watcher.id, found } } }
    });
    if (found) await reveal(hidden, watcher);
    return { found };
  })();
  if (moving) recent.set(pair, { at: Date.now(), result });
  if (recent.size > 200) for (const [k, v] of recent) if (Date.now() - v.at > SAME_PAIR_MS) recent.delete(k);
  return result;
}

async function reveal(hidden, watcher) {
  try {
    await setStealthHidden(hidden, false);
    const token = hidden.object;
    if (token) canvas.interface.createScrollingText(token.center, "ОБНАРУЖЕН", { fontSize: 28, fill: "#ffffff", stroke: "#000000", strokeThickness: 4, jitter: 0.25 });
    await ChatMessage.create({
      speaker: { alias: "Скрытность" },
      content: `<p><strong>${esc(hidden.name)}</strong> обнаружен${watcher ? `: заметил <strong>${esc(watcher.name)}</strong>` : ""}. Скрытность снята.</p>`,
      style: CONST.CHAT_MESSAGE_STYLES.OTHER
    });
    sfx("attackAlarm");
  } catch (err) {
    console.warn("Order | stealth | reveal failed", err);
  }
}

/* ------------------------------------------------------------------ «Искать» */

/**
 * Боевое действие «Искать»: открытый бросок Знаний, вспышка зоны Пассивной внимательности у всех,
 * закрытые броски скрытых врагов в зоне — у ГМа. Действие оплачивает вызывающий (HUD).
 * @param {Actor} actor
 * @returns {Promise<boolean>}
 */
export async function searchForHidden(actor) {
  if (!actor?.isOwner) return false;
  const token = actor.token?.object ?? actor.getActiveTokens?.()?.[0] ?? null;
  if (!token) { ui.notifications?.warn?.(`${actor.name}: для «Искать» нужен токен на сцене.`); return false; }
  const blinded = actor.effects?.some?.((e) => e.getFlag?.(SYS, "debuffKey") === "Blinded");
  if (blinded) ui.notifications?.warn?.(`${actor.name}: по правилу «Искать» недоступно при Ослеплении. Решение за ГМом.`);

  const cells = passiveCells(actor);
  const bonus = num(getActorCharacteristicTotal(actor, "Knowledge"));
  const roll = await new Roll(`1d20 ${signed(bonus)}`).evaluate();
  await roll.toMessage({
    speaker: ChatMessage.getSpeaker({ actor, token: token.document }),
    flavor: `<strong>Искать</strong>: бросок Знаний. Зона Пассивной внимательности ${cells} кл.`,
    flags: { [SYS]: { zonePulse: { scene: canvas.scene?.id ?? null, token: token.id, cells, label: `Искать · ${cells} кл.` } } }
  });
  const payload = { type: SEARCH, scene: canvas.scene?.id ?? null, token: token.id, total: num(roll.total) };
  if (isExecutor()) await resolveSearch(payload);
  else {
    const sent = await sendToGM(BUS, payload).catch(() => false);
    if (!sent) ui.notifications?.warn?.("ГМ не в сети: скрытых проверить некому.");
  }
  return true;
}

async function resolveSearch(p) {
  if (!isExecutor() || !canvas?.ready || (p.scene && p.scene !== canvas.scene?.id)) return;
  const seeker = canvas.tokens.get(p.token);
  if (!seeker?.actor) return;
  const cells = passiveCells(seeker.actor);
  let found = 0;
  for (const t of canvas.tokens.placeables) {
    if (t.id === seeker.id || !t.actor || !isStealthHidden(t.document) || !hostile(t.document, seeker.document)) continue;
    if (cellsBetween(seeker.center, t.center) > cells) continue;
    const res = await detectContest({ hidden: t.document, watcher: seeker.document, watcherTotal: num(p.total), why: `«Искать», зона ${cells} кл.` });
    if (res.found) found += 1;
  }
  // один и тот же ответ, когда в зоне пусто и когда скрытый выиграл бросок
  if (!found) {
    await ChatMessage.create({
      speaker: { alias: "Скрытность" },
      content: `<p><strong>${esc(seeker.name)}</strong> никого не обнаруживает.</p>`,
      style: CONST.CHAT_MESSAGE_STYLES.OTHER
    });
  }
}

/* ------------------------------------------------------------------ вход в зону Пассивной внимательности */

let chain = Promise.resolve();
const queue = (fn) => { chain = chain.then(fn).catch((err) => console.warn("Order | stealth | check failed", err)); return chain; };

function checkMovement(doc, movement) {
  if (!canvas?.ready || doc.parent?.id !== canvas.scene?.id || !doc.actor) return;
  const origin = tokenCenter(doc, movement?.origin ?? doc);
  const dest = tokenCenter(doc, movement?.destination ?? doc);
  if (cellsBetween(origin, dest) < 0.01) return;

  if (isStealthHidden(doc)) {
    // скрытый подошёл к врагу
    for (const t of canvas.tokens.placeables) {
      if (t.id === doc.id || !t.actor || !hostile(t.document, doc) || !alive(t.actor)) continue;
      const cells = passiveCells(t.actor);
      if (cellsBetween(t.center, dest) > cells || cellsBetween(t.center, origin) <= cells) continue;
      queue(() => detectContest({ hidden: doc, watcher: t.document, why: `Вошёл в зону Пассивной внимательности, ${cells} кл.` }));
    }
    return;
  }
  // боец подошёл к скрытому врагу: тот оказался в его зоне
  if (!alive(doc.actor)) return;
  const cells = passiveCells(doc.actor);
  for (const t of canvas.tokens.placeables) {
    if (t.id === doc.id || !t.actor || !isStealthHidden(t.document) || !hostile(t.document, doc)) continue;
    if (cellsBetween(dest, t.center) > cells || cellsBetween(origin, t.center) <= cells) continue;
    queue(() => detectContest({ hidden: t.document, watcher: doc, why: `Оказался в зоне Пассивной внимательности, ${cells} кл.` }));
  }
}

/* ------------------------------------------------------------------ регистрация */
let registered = false;

/** Вызывается из init системы: настройка, хуки движения, базового действия и вспышки зоны. */
export function registerOrderStealthDetect() {
  if (registered) return;
  registered = true;

  game.settings.register(SYS, SETTING, {
    name: "Скрытность: проверка при входе в зону внимательности",
    hint: "Когда скрытый токен входит в зону Пассивной внимательности врага (1 + Знания клеток), система сама кидает Скрытность против Знаний. Бросок видит только ГМ. Проигравший теряет скрытность.",
    scope: "world", config: true, type: Boolean, default: true
  });

  Hooks.on("moveToken", (doc, movement) => {
    try { if (isExecutor() && autoOn()) checkMovement(doc, movement); } catch (err) { console.warn("Order | stealth | move check", err); }
  });

  // «Искать - боевое действие» из HUD. false — действие обработано, обычная карточка не нужна.
  Hooks.on("orderBaseAction", (actor, item) => {
    if (!actor || !NAME_SEARCH.test(lc(item?.name))) return;
    searchForHidden(actor).catch((err) => console.warn("Order | stealth | search failed", err));
    return false;
  });

  // вспышка зоны у всех, кто видит сообщение о поиске
  Hooks.on("createChatMessage", (message) => {
    try {
      const z = message?.flags?.[SYS]?.zonePulse;
      if (!z || !canvas?.ready || (z.scene && z.scene !== canvas.scene?.id)) return;
      const token = canvas.tokens.get(z.token);
      if (!token) return;
      pulseZone({ tokenId: token.id, cells: num(z.cells), color: zoneColor(token.document), label: String(z.label ?? "") });
    } catch (err) {
      console.warn("Order | stealth | pulse", err);
    }
  });

  game.Order = game.Order || {};
  game.Order.stealth = { search: searchForHidden, passiveCells, contest: detectContest };
}

/** Вызывается из ready системы: запрос «Искать» от игрока исполняет ГМ. */
export function registerOrderStealthDetectBus() {
  registerGMHandler(BUS, async (payload) => {
    if (payload?.type === SEARCH) await resolveSearch(payload);
  });
}
