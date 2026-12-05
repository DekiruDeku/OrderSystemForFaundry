/**
 * Order | Перетягивание душ, «Духовное перетягивание каната» (рулбук, с. 408–409).
 * Запускает ГМ из Пульта (apps/OrderGmConsole.js): выбирает ловца, задаёт душу и камень.
 * Игрок получает запрос и только тянет.
 *
 * Правило
 * -------
 *  - Душа бросает d20 + Стойкость духа, ловец — d20 + половина Магии (вниз) + бонус ремесла
 *    «Ловец душ». Кто перебросил, тот взял раунд; ничья раунд не засчитывает.
 *  - Побеждает тот, кто первым взял три раунда. Победил ловец — душа в камне, победила душа —
 *    она свободна. Сколько энергии душа дала камню, ГМ решает сам по таблице душ.
 *
 * Как устроено
 * ------------
 *  - Состояние держит клиент ГМа, который начал перетягивание (Map tugs); счёт виден всем
 *    в сообщениях раундов. После перезагрузки страницы ГМа перетягивание начинают заново.
 *  - Оба броска раунда кидает клиент ГМа одним сообщением: игрок жмёт «Тянуть», запрос
 *    уходит ГМу по сокету (core/socket.js, шина itemBus), обратно приходит счёт.
 *  - Карточка игрока — ui/OrderPrompt.js, она остаётся до конца перетягивания.
 */
import { registerGMHandler, sendToGM } from "../core/socket.js";
import { getActorCharacteristicTotal } from "./OrderDamageFormula.js";
import { promptCard, closePrompt } from "../ui/OrderPrompt.js";
import { OrderSfx } from "../ui/OrderSfx.js";

const BUS = "itemBus";
const T_ASK = "SOUL_TUG_ASK", T_PULL = "SOUL_TUG_PULL", T_STATE = "SOUL_TUG_STATE";
export const TUG_WINS = 3;

/** Камни душ и их ёмкость в энергии (с. 409). */
export const SOUL_STONES = [
  { id: "tiny", name: "Маленький", cap: 10 },
  { id: "small", name: "Малый", cap: 20 },
  { id: "mid", name: "Средний", cap: 50 },
  { id: "big", name: "Большой", cap: 100 },
  { id: "great", name: "Великий", cap: 1000 }
];

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const sfx = (n) => { try { OrderSfx.play(n); } catch { /* звук не ломает механику */ } };
const signed = (n) => (n < 0 ? `- ${Math.abs(n)}` : `+ ${n}`);
const ownerUser = (actor) => { try { return game.users.find((u) => u.active && !u.isGM && actor.testUserPermission(u, "OWNER")) ?? null; } catch { return null; } };

/** Половина Магии ловца, вниз. */
export const catcherMagicHalf = (actor) => Math.floor(num(getActorCharacteristicTotal(actor, "Magic")) / 2);

/** @type {Map<string, object>} перетягивания, которые ведёт этот клиент ГМа */
const tugs = new Map();
const listeners = new Set();
const changed = () => { for (const fn of listeners) { try { fn(); } catch (err) { console.warn("Order | soul tug | listener", err); } } };

/** Подписка Пульта на изменения счёта. Возвращает функцию отписки. */
export function onTugChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }

/** Текущее перетягивание этого ГМа (последнее незавершённое) или последнее завершённое. */
export function currentTug() {
  const list = Array.from(tugs.values());
  return list.filter((t) => !t.done).pop() ?? list.pop() ?? null;
}

const pips = (n) => Array.from({ length: TUG_WINS }, (_, i) => `<i class="orx-pip${i < n ? " is-on" : ""}"></i>`).join("");
const scoreHTML = (t, me = "Ловец") => `<span class="orx-tug"><span class="orx-tug-side is-soul"><em>Душа</em>${pips(t.a)}</span><span class="orx-tug-side"><em>${esc(me)}</em>${pips(t.b)}</span></span>`;

const publicState = (t) => ({ id: t.id, gm: t.gm, actor: t.actorUuid, name: t.name, soul: t.soul, half: t.half, craft: t.craft, a: t.a, b: t.b, line: t.line ?? "", done: t.done, won: t.won ?? null });

async function tell(t, type) {
  const data = { type, ...publicState(t) };
  let actor = null;
  try { actor = fromUuidSync(t.actorUuid); } catch { actor = null; }
  const user = actor ? ownerUser(actor) : null;
  if (user && user.id !== game.user.id) {
    const sent = await sendToGM(BUS, data, { targetUserId: user.id }).catch(() => false);
    if (sent) return;
  }
  showCard(data);
}

/**
 * ГМ начинает перетягивание.
 * @param {object} p
 * @param {Token} p.token      ловец
 * @param {string} [p.soul]    чья душа, строка для карточек
 * @param {number} [p.will]    Стойкость духа души
 * @param {number} [p.craft]   бонус ремесла «Ловец душ»
 * @param {string} [p.stone]   id камня из SOUL_STONES
 */
export async function startTug({ token, soul = "", will = 0, craft = 0, stone = "small" } = {}) {
  if (!game.user?.isGM) return null;
  const actor = token?.actor;
  if (!actor) { ui.notifications?.warn?.("Перетягивание душ: выдели токен ловца."); return null; }
  const st = SOUL_STONES.find((x) => x.id === stone) ?? SOUL_STONES[1];
  const t = {
    id: foundry.utils.randomID(12), gm: game.user.id, tokenId: token.id, scene: canvas.scene?.id ?? null, actorUuid: actor.uuid, name: token.name,
    soul: String(soul || "Душа").trim().slice(0, 60), will: Math.round(num(will)), craft: Math.round(num(craft)), half: catcherMagicHalf(actor),
    stone: st, a: 0, b: 0, round: 0, done: false, won: null, line: "", busy: false
  };
  tugs.set(t.id, t);
  await ChatMessage.create({
    speaker: { alias: "Перетягивание душ" },
    content: `<p><strong>${esc(t.name)}</strong> ловит душу: <strong>${esc(t.soul)}</strong>. Камень: ${esc(st.name)}, до ${st.cap} энергии.</p>`
      + `<p>Душа бросает d20 ${signed(t.will)}, ловец d20 ${signed(t.half + t.craft)}. Побеждает тот, кто первым возьмёт ${TUG_WINS} раунда.</p>`,
    style: CONST.CHAT_MESSAGE_STYLES.OTHER
  });
  await tell(t, T_ASK);
  sfx("attackAlarm");
  changed();
  return t;
}

/** ГМ: один раунд. Вызывается по запросу игрока или кнопкой «Тянуть за ловца» в Пульте. */
export async function pullTug(id) {
  const t = tugs.get(id);
  if (!t || t.done || t.busy) return null;
  t.busy = true;
  try {
    const soul = await new Roll(`1d20 ${signed(t.will)}`).evaluate();
    const mage = await new Roll(`1d20 ${signed(t.half + t.craft)}`).evaluate();
    const sa = num(soul.total), sb = num(mage.total);
    t.round += 1;
    let verdict;
    if (sa === sb) verdict = "Ничья, раунд не засчитан.";
    else if (sa > sb) { t.a += 1; verdict = "Раунд за душой."; }
    else { t.b += 1; verdict = "Раунд за ловцом."; }
    if (t.a >= TUG_WINS) { t.done = true; t.won = "soul"; verdict += " Душа вырвалась и свободна."; }
    if (t.b >= TUG_WINS) { t.done = true; t.won = "catcher"; verdict += ` Душа в камне. Сколько энергии она дала камню (до ${t.stone.cap}), вводит ГМ по таблице душ.`; }
    t.line = `Душа ${sa}, ловец ${sb}. ${verdict}`;
    await ChatMessage.create({
      speaker: { alias: "Перетягивание душ" },
      rolls: [soul, mage],
      sound: null,
      content: `<p>Раунд ${t.round}. Душа «${esc(t.soul)}»: <strong>${sa}</strong>. ${esc(t.name)}: <strong>${sb}</strong>. ${esc(verdict)}</p>`
        + `<p>Счёт: душа ${t.a}, ловец ${t.b}.</p>`,
      style: CONST.CHAT_MESSAGE_STYLES.OTHER
    });
    sfx(t.done ? (t.won === "catcher" ? "confirm" : "failThud") : "useLow");
  } catch (err) {
    console.error("Order | soul tug | round failed", err);
  } finally {
    t.busy = false;
  }
  await tell(t, T_STATE);
  changed();
  return t;
}

/** ГМ прерывает перетягивание без исхода. */
export async function cancelTug(id) {
  const t = tugs.get(id);
  if (!t || t.done) return false;
  t.done = true; t.won = null; t.line = "Перетягивание прервано.";
  await ChatMessage.create({ speaker: { alias: "Перетягивание душ" }, content: `<p>Перетягивание души «${esc(t.soul)}» прервано. Счёт: душа ${t.a}, ловец ${t.b}.</p>`, style: CONST.CHAT_MESSAGE_STYLES.OTHER });
  await tell(t, T_STATE);
  changed();
  return true;
}

/* ------------------------------------------------------------------ карточка ловца */

/** @type {Map<string, {setHtml: Function, setNote: Function, close: Function, el: HTMLElement}>} */
const cards = new Map();

function showCard(p) {
  let actor = null;
  try { actor = fromUuidSync(p.actor); } catch { actor = null; }
  if (!actor?.isOwner) return;
  const html = `Душа: <b>${esc(p.soul)}</b>. Твой бросок: d20 ${signed(num(p.half))} (половина Магии) ${signed(num(p.craft))} (ремесло).${scoreHTML(p, "Ты")}`;
  const note = p.line ? esc(p.line) : `Побеждает тот, кто первым возьмёт ${TUG_WINS} раунда.`;
  let card = cards.get(p.id);
  if (card && !card.el.isConnected) { cards.delete(p.id); card = null; }
  if (!card) {
    if (p.done) return;
    card = promptCard({
      id: `soul:${p.id}`,
      title: "Перетягивание душ",
      who: p.name,
      ms: 0,
      html, note,
      buttons: [{
        label: "Тянуть", primary: true, keep: true,
        action: async (el) => {
          const btn = el.querySelector(".orx-go");
          if (btn) btn.disabled = true;
          const payload = { type: T_PULL, id: p.id };
          if (game.user.isGM) await onBus(payload);
          else {
            // раунд бросает тот ГМ, который начал перетягивание
            const sent = await sendToGM(BUS, payload, { targetUserId: p.gm ?? null }).catch(() => false);
            if (!sent) { ui.notifications?.warn?.("ГМ не в сети: раунд бросить некому."); if (btn) btn.disabled = false; }
          }
        }
      }]
    });
    cards.set(p.id, card);
    return;
  }
  card.setHtml(html);
  card.setNote(note);
  const btn = card.el.querySelector(".orx-go");
  if (p.done) {
    if (btn) btn.remove();
    cards.delete(p.id);
    setTimeout(() => closePrompt(`soul:${p.id}`), 6000);
  } else if (btn) {
    btn.disabled = false;
    btn.focus({ preventScroll: true });
  }
}

/* ------------------------------------------------------------------ шина и регистрация */

async function onBus(payload) {
  if (!payload?.type) return;
  if (payload.type === T_ASK || payload.type === T_STATE) { showCard(payload); return; }
  // раунд бросает тот клиент ГМа, который ведёт это перетягивание
  if (payload.type === T_PULL && tugs.has(payload.id)) await pullTug(payload.id);
}

/** Вызывается из ready системы на каждом клиенте. */
export function registerOrderSoulTugBus() {
  registerGMHandler(BUS, onBus);
  game.Order = game.Order || {};
  game.Order.soulTug = { start: startTug, pull: pullTug, cancel: cancelTug, current: currentTug, stones: SOUL_STONES };
}
