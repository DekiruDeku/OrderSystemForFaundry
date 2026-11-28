/* =========================================================================
   Order | Прокачка: тренировка с учителем (рулбук с. 126).

   Как идёт запрос:
   1. Игрок ставит галочку «Есть учитель?» под кнопкой броска (она не сохраняется)
      и жмёт «Тренироваться». На актёра ложится флаг ожидания
      flags.Order.leveling.teach = { reqId, status: "waiting", target, by }, а ГМу по шине
      levelingBus уходит запрос.
   2. Клиент ГМа создаёт карточку, которую видит только ГМ: сюда перетаскивают учителя
      (актёра) или просто вписывают его Знания. Кнопки: «Бросить за учителя» и «Учителя нет».
   3. ГМ бросает 3d20 без бонуса в формуле. Бонус учителя прибавляется только в карточке ГМа;
      в общий чат уходят кубики учителя, число успехов и что получил ученик.
   4. Итог ложится на актёра (status "ready" или "none"), окно игрока продолжает тренировку:
      бонус к кубикам +1/+2/+3, доп. О.О. На 3 успехах ГМ выдаёт ещё 1 О.О. в смежное дело,
      крит учителя даёт +1 О.О. ученику и учителю (в Знания).
   Все записи помечены { osLeveling: true }.
   ========================================================================= */

import * as R from "./rules.js";
import { postCard, setCardStatus, CARD_FLAG } from "./chat.js";
import * as A from "./actions.js";
import { sendToGM, registerGMHandler } from "../core/socket.js";
import OrderSfx from "../ui/OrderSfx.js";

export const BUS = "levelingBus";
const opt = () => ({ osLeveling: true });
const RollClass = () => foundry?.dice?.Roll ?? globalThis.Roll;

/* ---------- флаг на актёре ---------- */
export function teachState(actor) {
  const f = actor?.flags?.Order?.leveling?.teach;
  return f && typeof f === "object" && f.reqId && f.target ? f : null;
}
export function sameTarget(a, b) {
  return !!a && !!b && a.kind === b.kind && (a.kind === "char" ? a.key === b.key : a.id === b.id);
}

/* Что тренируется: подписи и сложность для карточек */
export function targetInfo(actor, target) {
  if (target?.kind === "char") {
    const st = R.charState(actor, target.key);
    return {
      name: st.label, img: R.charIcon(target.key), what: "Характеристика",
      dc: R.charTrainingDC(st.value), needsTeacher: R.charNeedsTeacher(st.value)
    };
  }
  const item = actor?.items?.get(target?.id);
  return {
    name: item?.name ?? "Способность", img: item?.img ?? "icons/svg/book.svg",
    what: item?.type === "Spell" ? "Заклинание" : "Навык",
    dc: item ? R.trainingDC(item) : 10, needsTeacher: false
  };
}

/* =========================================================================
   Игрок
   ========================================================================= */
export async function requestTeacher(actor, target) {
  if (!game.users?.activeGM) return { ok: false, reason: "Учителя подтверждает ГМ, а его сейчас нет в игре." };
  const reqId = foundry.utils.randomID(12);
  await actor.update({
    "flags.Order.leveling.teach": { reqId, status: "waiting", target, by: game.user.id, at: Date.now() }
  }, opt());
  const payload = { type: "teachRequest", reqId, actorUuid: actor.uuid, target, userId: game.user.id };
  if (game.user.isGM) {
    await onTeachRequest(payload);
    return { ok: true, reqId };
  }
  const sent = await sendToGM(BUS, payload, { chatContent: "<p>Order: запрос учителя</p>" });
  if (!sent) {
    await actor.update({ "flags.Order.leveling.teach": null }, opt());
    return { ok: false, reason: "Запрос не ушёл: ГМ вышел из игры." };
  }
  return { ok: true, reqId };
}

/* Игрок передумал ждать: снимаем ожидание. Карточка ГМа станет неактивной, когда он нажмёт кнопку. */
export async function cancelTeacher(actor) {
  const f = teachState(actor);
  if (!f || f.status !== "waiting") return false;
  await actor.update({ "flags.Order.leveling.teach": null }, opt());
  return true;
}

/* =========================================================================
   ГМ
   ========================================================================= */
async function onTeachRequest(payload) {
  if (!game.user.isGM || payload?.type !== "teachRequest") return;
  const actor = payload.actorUuid ? fromUuidSync(payload.actorUuid) : null;
  if (!actor) return;
  const info = targetInfo(actor, payload.target);
  await postCard(actor, {
    type: "teach", status: "pending", reqId: payload.reqId, target: payload.target, userId: payload.userId,
    name: info.name, img: info.img, what: info.what, dc: info.dc, needsTeacher: info.needsTeacher,
    teacher: null, bonus: 0
  }, { whisperGM: true });
  try { OrderSfx.play("lvMentor"); } catch (e) { /* звук не обязателен */ }
}

/* Запрос ещё ждёт ответа? Игрок мог отменить его или уже потренироваться */
function liveRequest(message) {
  const f = message?.flags?.Order?.[CARD_FLAG];
  if (!f || f.type !== "teach" || f.status !== "pending") return null;
  const actor = f.actorUuid ? fromUuidSync(f.actorUuid) : null;
  const cur = teachState(actor);
  if (!actor || !cur || cur.reqId !== f.reqId || cur.status !== "waiting") return { f, actor, stale: true };
  return { f, actor, cur, stale: false };
}

/* Учителя перетащили на карточку: запоминаем его и подставляем Знания */
export async function gmSetTeacher(message, teacherActor) {
  const f = message?.flags?.Order?.[CARD_FLAG];
  if (!game.user.isGM || !f || f.status !== "pending" || !teacherActor) return;
  const know = R.hasChar(teacherActor, "Knowledge") ? R.charValue(teacherActor, "Knowledge") : 0;
  await setCardStatus(message, "pending", {
    teacher: { uuid: teacherActor.uuid, name: teacherActor.name, img: teacherActor.img, know },
    bonus: know
  });
}

export async function gmClearTeacher(message) {
  const f = message?.flags?.Order?.[CARD_FLAG];
  if (!game.user.isGM || !f || f.status !== "pending") return;
  await setCardStatus(message, "pending", { teacher: null, bonus: 0 });
}

/* Бросок учителя. Формула без бонуса: в общем чате видны только кубики. */
export async function gmTeachRoll(message, { bonus = 0 } = {}) {
  if (!game.user.isGM) return false;
  const live = liveRequest(message);
  if (!live) return false;
  if (live.stale) {
    await setCardStatus(message, "void");
    ui.notifications?.warn?.("Игрок уже отменил запрос учителя или потренировался без него.");
    return false;
  }
  const { f, actor, cur } = live;
  const b = Math.trunc(R.num(bonus));
  const roll = await new (RollClass())(`${R.TEACH_DICE}d20`).evaluate();
  const nats = (roll.dice?.[0]?.results ?? []).map((r) => Number(r.result));
  const out = R.teachOutcome(nats, b, f.dc);
  const teacherName = f.teacher?.name || ""; // пусто, если ГМ ввёл бонус без персонажа

  /* крит учителя: +1 О.О. ему в Знания, если учитель — персонаж мира */
  let teacherGain = null;
  const teacherActor = f.teacher?.uuid ? fromUuidSync(f.teacher.uuid) : null;
  if (out.teacherPoints && teacherActor && R.hasChar(teacherActor, "Knowledge")) {
    const st = R.charState(teacherActor, "Knowledge");
    const res = R.charAddPoints(st.value, st.filled, out.teacherPoints);
    try {
      await teacherActor.update({ "system.Knowledge.value": res.value, "system.Knowledge.filledSegments": res.filled }, opt());
      teacherGain = { points: out.teacherPoints, value: res.value, up: res.gained.length > 0 };
    } catch (err) { console.error("Order | Leveling | О.О. учителю", err); }
  }

  await actor.update({
    "flags.Order.leveling.teach": {
      ...cur, status: "ready", tier: out.tier, successes: out.successes, crits: out.crits,
      diceBonus: out.diceBonus, extraPoints: out.extraPoints, adjacent: out.adjacent,
      teacherName, at: Date.now()
    }
  }, opt());

  await setCardStatus(message, "rolled", {
    bonus: b,
    result: { rolls: out.rolls, successes: out.successes, tier: out.tier, diceBonus: out.diceBonus, extraPoints: out.extraPoints, adjacent: out.adjacent, crits: out.crits },
    teacherGain, adjacentDone: null
  });

  await postCard(actor, {
    type: "teach-result", reqId: f.reqId, target: f.target, name: f.name, img: f.teacher?.img || f.img,
    teacherName, what: f.what,
    dice: out.rolls.map((r) => ({ nat: r.nat, cls: r.crit ? "is-crit" : r.one ? "is-fail" : r.ok ? "is-ok" : "" })),
    successes: out.successes, tier: out.tier, diceBonus: out.diceBonus, extraPoints: out.extraPoints,
    adjacent: out.adjacent, crits: out.crits, teacherGain: teacherGain ? { points: teacherGain.points } : null
  }, { rolls: [roll] });
  return true;
}

/* «Учителя нет»: тренировка идёт по обычным правилам (выше 10 — не идёт вовсе) */
export async function gmTeachNone(message) {
  if (!game.user.isGM) return false;
  const live = liveRequest(message);
  if (!live) return false;
  if (live.stale) { await setCardStatus(message, "void"); return false; }
  const { actor, cur } = live;
  await actor.update({ "flags.Order.leveling.teach": { ...cur, status: "none", at: Date.now() } }, opt());
  await setCardStatus(message, "none");
  return true;
}

/* 3 успеха: ещё 1 О.О. в смежную характеристику или способность (выбор ГМа) */
export async function gmTeachAdjacent(message, spec) {
  const f = message?.flags?.Order?.[CARD_FLAG];
  if (!game.user.isGM || !f || f.status !== "rolled" || !f.result?.adjacent || f.adjacentDone) return false;
  const actor = f.actorUuid ? fromUuidSync(f.actorUuid) : null;
  if (!actor || !spec) return false;
  const [kind, id] = String(spec).split(":");
  let label = "";
  if (kind === "char" && R.hasChar(actor, id)) {
    const st = R.charState(actor, id);
    const res = R.charAddPoints(st.value, st.filled, 1);
    await actor.update({ [`system.${id}.value`]: res.value, [`system.${id}.filledSegments`]: res.filled }, opt());
    label = st.label;
  } else if (kind === "item") {
    const item = actor.items.get(id);
    if (!item) return false;
    await A.gmAddPoints(actor, item, 1);
    label = item.name;
  } else return false;
  await setCardStatus(message, "rolled", { adjacentDone: label });
  return true;
}

/* Варианты для «смежного О.О.»: характеристики и тренируемые способности ученика */
export function adjacentOptions(actor, target) {
  const out = [];
  for (const k of R.CHAR_ORDER) {
    if (!R.hasChar(actor, k) || (target?.kind === "char" && target.key === k)) continue;
    out.push({ value: `char:${k}`, label: R.CHAR[k], group: "Характеристики" });
  }
  for (const it of actor?.items?.contents ?? []) {
    if (!R.isTrainable(it) || (target?.kind === "item" && target.id === it.id)) continue;
    if (R.num(it.system.Level) >= R.maxLevel(it)) continue;
    out.push({ value: `item:${it.id}`, label: it.name, group: it.type === "Spell" ? "Заклинания" : "Навыки" });
  }
  return out;
}

export function registerTeacherBus() {
  registerGMHandler(BUS, async (payload) => {
    if (payload?.type === "teachRequest") await onTeachRequest(payload);
  });
}
