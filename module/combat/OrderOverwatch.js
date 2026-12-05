/**
 * Order | Реакции вне своего хода: «Поиск цели» → «Приговор», «Наказание», «Осторожность»
 * (рулбук, с. 220 и 247–249).
 *
 * Правила, которые здесь автоматизированы
 * ---------------------------------------
 *  - Поиск цели: 2 Бонусных, боец называет оружие (или заклинание) и условие. Заготовку видят все:
 *    зона на сцене (ui/OrderZones.js), значок «На изготовке» на токене и карточка в чат.
 *    Действует до срабатывания или до начала следующего хода бойца; вне боя — пока её не снимут.
 *  - Приговор: враждебный токен вошёл в зону — стрелок получает запрос. Условие записано словами,
 *    поэтому решает человек: система только замечает вход в зону и спрашивает. Если условие
 *    не про движение, стрелок запускает Приговор сам: выбирает цель и жмёт «Приговор»
 *    в действиях защиты. Согласие запускает обычную атаку, заготовка снимается.
 *  - Скрытый враг (включён «Спрятать токен») запроса не вызывает, пока его не обнаружили:
 *    при входе в зону он кидает Скрытность против Знаний стрелка, бросок видит только ГМ
 *    (mechanics/OrderStealthDetect.js). Проиграл — скрытность снята, запрос уходит стрелку.
 *  - Наказание (с. 252): враг в досягаемости ближнего оружия бойца в свой ход перемещается,
 *    делает действие из списка рулбука или создаёт заклинание за 2 Бонусных — боец получает
 *    запрос на одну атаку. По одной цели Наказание бывает один раз, пока к бойцу не вернулся
 *    ход. Вручную: выбрать цель и нажать «Наказание».
 *  - Осторожность: 2 Бонусных. До конца хода Наказаний по бойцу нет, а запрос Приговора
 *    предупреждает о помехе.
 * Приговор и Наказание — действия Защиты, а не обычная атака. Окно атаки открывается в режиме
 * реакции (combat/OrderReaction.js): названо «Наказание: Молот», действий хода не списывает,
 * атакующего и цель берёт из запроса, а не из выделения, по осторожной цели заранее ставит
 * помеху; карточка атаки в чате подписана. Заклинание как Приговор идёт обычным окном
 * заклинания без оплаты действий (ActionEconomy.freeNextUse).
 *
 * Как устроено
 * ------------
 *  - Состояние — флаги актёра flags.Order.overwatch и flags.Order.caution, их пишет владелец.
 *  - Зону рисует каждый клиент у себя по флагу актёра (syncZones).
 *  - Вход в зону и уход из досягаемости замечает один клиент — активный ГМ (хук moveToken).
 *    Приговор проверяется при любом перемещении враждебного токена, в бою и вне боя.
 *    Наказание — только в начатом бою и только в ход того, кто двигается.
 *  - Запрос уходит владельцу бойца по сокету (core/socket.js, шина itemBus); за NPC отвечает ГМ.
 *    Запрос — карточка сверху (ui/OrderPrompt.js), она сама уходит через REACT_MS.
 *  - Базовые действия HUD сообщают о себе хуком orderBaseAction (OrderTokenHudActions.js):
 *    по имени действия открывается заготовка, включается Осторожность, запускается Приговор
 *    или Наказание. Обработчик возвращает false, когда берёт действие на себя.
 * Стили карточки запроса: styles/order-reactions.css.
 */
import { registerGMHandler, sendToGM } from "../core/socket.js";
import { ActionEconomy as AE, freeNextUse } from "../core/action-economy.js";
import { OrderSfx } from "../ui/OrderSfx.js";
import { cellsBetween, tokenCenter, setZone, clearZone, zoneKeys, zoneColor, pulseZone } from "../ui/OrderZones.js";
import { promptCard } from "../ui/OrderPrompt.js";
import { hostile, detectContest, isStealthHidden } from "../mechanics/OrderStealthDetect.js";

export { cellsBetween };

const Dialog = foundry.appv1?.api?.Dialog ?? globalThis.Dialog;

const SYS = "Order";
const OVERWATCH = "overwatch";   // { itemId, itemName, cond, cells, combat, round }
const CAUTION = "caution";       // { combat, round, turn }
const PUNISHED = "punished";     // [id токенов]: кого боец уже наказал, пока к нему не вернулся ход
const MARK = "reactionMark";     // флаг эффекта-значка: "overwatch" | "caution"
const BUS = "itemBus";
const REQUEST = "REACTION_PROMPT";
const REACT_MS = 15000;
const MELEE_REACH = 1;           // клеток: досягаемость ближнего оружия для Наказания
const THROTTLE_MS = 4000;
const ZONE = "ow.";              // префикс ключей зон в ui/OrderZones.js

/**
 * Базовые действия, которые провоцируют Наказание (триггеры Наказания, с. 252).
 * Перемещения из того же списка (Перемещение, Прыжок, Плавание, Полет, Планирование, Ползание,
 * Карабканье) здесь нет нарочно: их ловит само движение токена, иначе запрос приходил бы дважды.
 */
const PROVOKES = /^(?:скрыться|первая помощь|стабилизация|использование предмета|достать(?:\s*\/\s*убрать)? предмет из хранилища|поднять(?:\s*\/\s*снять)? габаритный предмет|поднять предмет|быстро достать|удерживать вес|поднять\s*\/\s*переместить вес|перезарядка)/u;
const NAME_OVERWATCH = /^поиск цели/u;
const NAME_CAUTION = /^осторожность/u;
const NAME_SENTENCE = /^приговор/u;
const NAME_PUNISH = /^наказание/u;

const lc = (s) => String(s ?? "").toLocaleLowerCase("ru-RU").replace(/ё/g, "е").trim();
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const sfx = (n, a) => { try { OrderSfx.play(n, a); } catch { /* звук не ломает механику */ } };
const flag = (doc, key) => { try { return doc?.getFlag?.(SYS, key) ?? null; } catch { return null; } };
const tokenOf = (actor) => actor?.token?.object ?? actor?.getActiveTokens?.()?.[0] ?? null;

/* ------------------------------------------------------------------ значки на токене */

async function setMark(actor, kind, data) {
  try {
    const old = actor.effects?.filter?.((e) => e.getFlag?.(SYS, MARK) === kind) ?? [];
    if (old.length) await actor.deleteEmbeddedDocuments("ActiveEffect", old.map((e) => e.id));
    if (!data) return;
    await actor.createEmbeddedDocuments("ActiveEffect", [{
      name: data.name, img: data.img, description: data.description ?? "",
      showIcon: CONST.ACTIVE_EFFECT_SHOW_ICON?.ALWAYS ?? 2,
      flags: { [SYS]: { [MARK]: kind } }
    }]);
  } catch (err) {
    console.warn("Order | overwatch | mark failed", err);
  }
}

/* ------------------------------------------------------------------ зона на сцене */

/** Привести зоны «На изготовке» на этой сцене к флагам актёров. Вызывает каждый клиент у себя. */
function syncZones() {
  if (!canvas?.ready) return;
  const keep = new Set();
  for (const t of canvas.tokens.placeables) {
    const ow = flag(t.actor, OVERWATCH);
    if (!ow || !(num(ow.cells) > 0)) continue;
    const key = ZONE + t.id;
    keep.add(key);
    setZone(key, {
      tokenId: t.id,
      cells: num(ow.cells),
      color: zoneColor(t.document),
      label: `На изготовке · ${ow.itemName ?? ""} · ${num(ow.cells)} кл.`
    });
  }
  for (const key of zoneKeys(ZONE)) if (!keep.has(key)) clearZone(key);
}

let syncTimer = 0;
const scheduleSync = () => { if (!syncTimer) syncTimer = setTimeout(() => { syncTimer = 0; try { syncZones(); } catch (err) { console.warn("Order | overwatch | zones", err); } }, 60); };

/* ------------------------------------------------------------------ Поиск цели */

function overwatchItems(actor) {
  return Array.from(actor?.items ?? []).filter((i) => i.type === "rangeweapon" || i.type === "Spell");
}
function defaultCells(item) {
  const s = item?.system ?? {};
  return Math.max(0, num(s.Effectivefiringrange ?? s.Range ?? s.range ?? 0));
}

/**
 * Окно заготовки: чем стрелять, при каком условии, на сколько клеток.
 * Если боец уже на изготовке, окно предлагает переставить заготовку или снять её.
 * @param {Actor} actor
 * @param {{paid?: boolean}} [opts] paid — действия уже списаны (базовое действие из HUD)
 */
export async function prepareOverwatch(actor, { paid = false } = {}) {
  if (!actor?.isOwner) return null;
  const items = overwatchItems(actor);
  if (!items.length) { ui.notifications?.warn?.(`${actor.name}: для Поиска цели нужно дальнобойное оружие или заклинание.`); return null; }
  const token = tokenOf(actor);
  const current = flag(actor, OVERWATCH);
  // рулбук: рядом не должно быть врагов — предупреждаем, решение остаётся за столом
  let adjacent = false;
  try {
    adjacent = !!token && canvas.tokens.placeables.some((t) => t.id !== token.id && t.actor && hostile(t.document, token.document) && cellsBetween(t.center, token.center) <= 1.5);
  } catch { adjacent = false; }

  const picked0 = current ? items.find((i) => i.id === current.itemId) : null;
  const first = picked0 ?? items[0];
  const options = items.map((i) => `<option value="${esc(i.id)}" data-cells="${defaultCells(i)}"${i.id === first.id ? " selected" : ""}>${esc(i.name)}${i.type === "Spell" ? " (заклинание)" : ""}</option>`).join("");
  const content = `<form class="order-overwatch-form">
    ${current ? `<p class="notes">${esc(actor.name)} уже на изготовке: ${esc(current.itemName)}, зона ${num(current.cells)} кл. Можно переставить заготовку или снять её.</p>` : ""}
    ${adjacent ? `<p class="notes">В соседней клетке враг: по правилу Поиск цели сейчас недоступен. Решение за ГМом.</p>` : ""}
    <div class="form-group"><label>Чем</label><select name="item">${options}</select></div>
    <div class="form-group"><label>Условие</label><input type="text" name="cond" maxlength="140" value="${esc(current?.cond ?? "")}" placeholder="например: враг выйдет из-за контейнера" autofocus></div>
    <div class="form-group"><label>Зона, клеток</label><input type="number" name="cells" min="0" step="1" value="${current ? num(current.cells) : defaultCells(first)}"></div>
    <p class="notes">Зону видят все на сцене. Когда враждебный токен войдёт в неё, придёт запрос на Приговор. Если условие не про движение, выбери цель и нажми «Приговор» в действиях защиты.</p>
  </form>`;

  const picked = await new Promise((resolve) => {
    const buttons = {
      ok: {
        label: current ? "Переставить" : "Встать на изготовку",
        callback: (html) => resolve({
          itemId: String(html.find('[name="item"]').val() ?? ""),
          cond: String(html.find('[name="cond"]').val() ?? "").trim(),
          cells: Math.max(0, Math.trunc(num(html.find('[name="cells"]').val())))
        })
      }
    };
    if (current) buttons.drop = { label: "Снять изготовку", callback: () => resolve({ drop: true }) };
    buttons.cancel = { label: "Отмена", callback: () => resolve(null) };
    new Dialog({
      title: "Поиск цели: заготовка",
      content,
      buttons,
      default: "ok",
      close: () => resolve(null),
      render: (html) => {
        // смена оружия подставляет его эффективную дальность
        html.find('[name="item"]').on("change", (ev) => {
          const opt = ev.currentTarget.selectedOptions?.[0];
          if (opt) html.find('[name="cells"]').val(opt.dataset.cells ?? 0);
        });
      }
    }).render(true);
  });
  if (picked?.drop) { await clearOverwatch(actor); sfx("dialogOut"); return null; }
  if (!picked?.itemId) return null;
  const item = actor.items.get(picked.itemId);
  if (!item) return null;

  if (!paid && !current && AE.tracking(actor)) {
    const res = await AE.spend(actor, { bonus: 2 });
    if (!res.ok) ui.notifications?.warn?.(`${actor.name}: на Поиск цели не хватило Бонусных действий. Заготовка всё равно поставлена.`);
  }
  const c = game.combat?.started ? game.combat : null;
  const data = { itemId: item.id, itemName: item.name, cond: picked.cond, cells: picked.cells, combat: c?.id ?? null, round: num(c?.round) };
  await actor.setFlag(SYS, OVERWATCH, data);
  await setMark(actor, "overwatch", {
    name: "На изготовке", img: "icons/svg/target.svg",
    description: `${item.name}${picked.cond ? `. Условие: ${picked.cond}` : ""}${picked.cells ? `. Зона: ${picked.cells} кл.` : ""}`
  });
  await ChatMessage.create({
    speaker: ChatMessage.getSpeaker({ actor }),
    content: `<p><strong>${esc(actor.name)}</strong> на изготовке: <strong>${esc(item.name)}</strong>.${picked.cond ? ` Условие: «${esc(picked.cond)}».` : ""}${picked.cells ? ` Зона: ${picked.cells} кл.` : ""}</p>`,
    style: CONST.CHAT_MESSAGE_STYLES.OTHER
  });
  sfx("useLow");
  if (!picked.cells) ui.notifications?.info?.(`${actor.name}: зона 0 клеток, запрос сам не придёт. Приговор запускается кнопкой «Приговор» по выбранной цели.`);
  return data;
}

/** Снять заготовку. */
export async function clearOverwatch(actor) {
  if (!actor?.isOwner || !flag(actor, OVERWATCH)) return false;
  await actor.unsetFlag(SYS, OVERWATCH);
  await setMark(actor, "overwatch", null);
  return true;
}

/* ------------------------------------------------------------------ Осторожность */

/** Включить Осторожность до конца хода. paid — действия уже списаны базовым действием HUD. */
export async function setCaution(actor, { paid = false } = {}) {
  if (!actor?.isOwner) return false;
  if (!paid && AE.tracking(actor)) {
    const res = await AE.spend(actor, { bonus: 2 });
    if (!res.ok) ui.notifications?.warn?.(`${actor.name}: на Осторожность не хватило Бонусных действий.`);
  }
  const c = game.combat?.started ? game.combat : null;
  await actor.setFlag(SYS, CAUTION, { combat: c?.id ?? null, round: num(c?.round), turn: num(c?.turn) });
  await setMark(actor, "caution", { name: "Осторожность", img: "icons/svg/shield.svg", description: "До конца хода: Наказаний нет, Приговор по бойцу идёт с помехой." });
  await ChatMessage.create({
    speaker: ChatMessage.getSpeaker({ actor }),
    content: `<p><strong>${esc(actor.name)}</strong> действует осторожно: до конца хода Наказаний по бойцу нет, Приговор идёт с помехой.</p>`,
    style: CONST.CHAT_MESSAGE_STYLES.OTHER
  });
  return true;
}

async function clearCaution(actor) {
  if (!flag(actor, CAUTION)) return;
  try { await actor.unsetFlag(SYS, CAUTION); await setMark(actor, "caution", null); } catch (err) { console.warn("Order | overwatch | caution clear", err); }
}

/* ------------------------------------------------------------------ запросы */

const lastAsk = new Map();
function throttled(key) {
  const now = Date.now(), at = lastAsk.get(key) ?? 0;
  if (now - at < THROTTLE_MS) return true;
  lastAsk.set(key, now);
  return false;
}

function meleeWeaponOf(actor) {
  const list = Array.from(actor?.items ?? []).filter((i) => i.type === "meleeweapon");
  return list.find((i) => i.system?.inHand) ?? list.find((i) => i.system?.isEquiped && i.system?.isUsed) ?? list[0] ?? null;
}

/** Кому показать запрос: активный игрок-владелец, иначе ГМ (этот клиент). */
function ownerUser(actor) {
  try { return game.users.find((u) => u.active && !u.isGM && actor.testUserPermission(u, "OWNER")) ?? null; } catch { return null; }
}

/** Кого боец уже наказал с начала своего прошлого хода. */
const punishedBy = (actor) => { const v = flag(actor, PUNISHED); return Array.isArray(v) ? v.map(String) : []; };

async function ask(reactor, payload) {
  // по одной цели Наказание бывает один раз, пока к бойцу не вернулся ход
  if (payload.kind === "punish" && punishedBy(reactor.actor).includes(String(payload.targetId))) return;
  if (throttled(`${payload.kind}:${reactor.id}:${payload.targetId}`)) return;
  const data = { type: REQUEST, actor: reactor.actor.uuid, reactorId: reactor.id, ...payload };
  const user = ownerUser(reactor.actor);
  if (user && user.id !== game.user.id) {
    try { await sendToGM(BUS, data, { targetUserId: user.id }); } catch (err) { console.warn("Order | overwatch | prompt send", err); }
  } else {
    showPrompt(data);
  }
}

/** Враг вошёл в зону заготовки. Скрытого сначала надо обнаружить — бросок видит только ГМ. */
async function sentenceFor(watcher, doc, ow, cautious) {
  if (isStealthHidden(doc)) {
    const res = await detectContest({ hidden: doc, watcher: watcher.document, why: `Вошёл в зону «Поиска цели», ${num(ow.cells)} кл.` });
    if (!res.found) return;
  }
  await ask(watcher, { kind: "sentence", targetId: doc.id, targetName: doc.name, itemId: ow.itemId, itemName: ow.itemName, cond: ow.cond ?? "", dis: cautious });
}

/** Проверка после движения: Приговор тем, кто на изготовке, и Наказание тем, от кого уходят. */
function checkMovement(doc, movement) {
  if (!canvas?.ready || doc.parent?.id !== canvas.scene?.id) return;
  const actor = doc.actor;
  if (!actor) return;
  const origin = tokenCenter(doc, movement?.origin ?? doc);
  const dest = tokenCenter(doc, movement?.destination ?? doc);
  if (cellsBetween(origin, dest) < 0.01) return;
  const combat = game.combat?.started ? game.combat : null;
  const ownTurn = !!combat && combat.combatant?.tokenId === doc.id;
  const cautious = !!flag(actor, CAUTION);
  for (const t of canvas.tokens.placeables) {
    if (t.id === doc.id || !t.actor || !hostile(t.document, doc)) continue;
    const ow = flag(t.actor, OVERWATCH);
    if (ow && num(ow.cells) > 0 && cellsBetween(t.center, dest) <= num(ow.cells)) {
      sentenceFor(t, doc, ow, cautious).catch((err) => console.warn("Order | overwatch | sentence", err));
      continue;
    }
    // Наказание — правило боя: враг уходит из-под удара в свой ход
    if (!ownTurn || cautious || isStealthHidden(doc)) continue;
    const weapon = meleeWeaponOf(t.actor);
    if (weapon && cellsBetween(t.center, origin) <= MELEE_REACH + 0.5) {
      ask(t, { kind: "punish", targetId: doc.id, targetName: doc.name, itemId: weapon.id, itemName: weapon.name, why: "уходит из-под удара" });
    }
  }
}

/** Действие из списка рулбука (или заклинание за 2 Бонусных) сделано рядом с врагом: Наказание. */
function checkProvokingAction(actor, name, { spell = false } = {}) {
  const combat = game.combat;
  if (!combat?.started || !canvas?.ready || flag(actor, CAUTION)) return;
  const token = tokenOf(actor);
  if (!token || isStealthHidden(token.document)) return;
  for (const t of canvas.tokens.placeables) {
    if (t.id === token.id || !t.actor || !hostile(t.document, token.document)) continue;
    const weapon = meleeWeaponOf(t.actor);
    if (weapon && cellsBetween(t.center, token.center) <= MELEE_REACH + 0.5) {
      ask(t, { kind: "punish", targetId: token.id, targetName: token.name, itemId: weapon.id, itemName: weapon.name, why: spell ? name : `действие «${name}»` });
    }
  }
}

/* ------------------------------------------------------------------ карточка запроса и атака */

function showPrompt(p) {
  let actor = null;
  try { actor = fromUuidSync(p.actor); } catch { actor = null; }
  if (!actor?.isOwner) return;
  const sentence = p.kind === "sentence";
  // Наказание: на пару секунд видно, докуда достаёт ближнее оружие бойца
  if (!sentence && p.reactorId) pulseZone({ tokenId: p.reactorId, cells: MELEE_REACH, color: 0xe3172f, label: "Наказание" }, 3200);
  promptCard({
    id: `${p.kind}:${actor.id}:${p.targetId}`,
    title: sentence ? "Условие сработало?" : "Наказание",
    who: actor.name,
    tone: sentence ? "acc" : "red",
    ms: REACT_MS,
    html: sentence
      ? `<b>${esc(p.targetName)}</b> в зоне: ${esc(p.itemName)}.${p.cond ? ` Условие: «${esc(p.cond)}».` : ""}`
      : `<b>${esc(p.targetName)}</b> в досягаемости: ${esc(p.why ?? "действует рядом")}. ${esc(p.itemName)}.`,
    note: sentence
      ? `Действие Защиты: действия хода не тратятся.${p.dis ? " Цель действует осторожно: бросок с помехой." : ""}`
      : "Одна атака, действие Защиты: действия хода не тратятся. Попадание может прервать действие цели. По этой цели больше не накажешь, пока к тебе не вернётся ход.",
    buttons: [
      { label: sentence ? "Привести Приговор в исполнение" : "Наказать", primary: true, action: () => execute(actor, p) },
      { label: sentence ? "Не стрелять" : "Пропустить", action: () => sfx("dialogOut") }
    ]
  });
}

/**
 * Запустить атаку реакции. Оружие открывается в режиме реакции (combat/OrderReaction.js):
 * своё название окна, без оплаты действий хода, атакующий и цель — из запроса.
 */
async function execute(actor, p) {
  const item = actor.items.get(p.itemId);
  const sentence = p.kind === "sentence";
  if (!item) { ui.notifications?.warn?.("Оружие для реакции не найдено."); return; }
  const self = (p.reactorId ? canvas.tokens?.get(p.reactorId) : null) ?? tokenOf(actor);
  try { canvas.tokens.get(p.targetId)?.setTarget(true, { releaseOthers: true }); } catch { /* цель назовёт сама реакция */ }
  if (sentence) await clearOverwatch(actor);
  else if (game.combat?.started) {
    // по этой цели больше не наказать, пока к бойцу не вернулся ход
    try { await actor.setFlag(SYS, PUNISHED, Array.from(new Set([...punishedBy(actor), String(p.targetId)]))); } catch (err) { console.warn("Order | overwatch | punished mark", err); }
  }
  const reaction = { kind: sentence ? "sentence" : "punish", attackerTokenId: self?.id ?? null, targetId: p.targetId, targetName: p.targetName, dis: sentence && !!p.dis };
  const weapon = item.type === "meleeweapon" || item.type === "weapon" || item.type === "rangeweapon";
  if (!weapon) {
    // заклинание или навык: у них своё окно, поэтому о реакции говорит строка в чат,
    // а действия хода окно не спишет
    await ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ actor }),
      content: `<p><strong>${esc(actor.name)}</strong>: ${sentence ? "Приговор" : "Наказание"} по цели <strong>${esc(p.targetName)}</strong>, ${esc(item.name)}. Действие Защиты${reaction.dis ? ". Бросок с помехой: цель действует осторожно" : ""}.</p>`,
      style: CONST.CHAT_MESSAGE_STYLES.OTHER
    });
    freeNextUse(actor);
  }
  const use = game.Order?.macros?.useItem;
  if (typeof use === "function") {
    try { await use(item.uuid, { reaction }); } catch (err) { console.error("Order | overwatch | attack failed", err); }
  } else {
    item.sheet?.render(true);
  }
}

/** Цель реакции, запущенной вручную: первая выбранная цель этого игрока, кроме самого бойца. */
function manualTarget(actor) {
  const self = tokenOf(actor);
  return Array.from(game.user?.targets ?? []).find((t) => t?.id !== self?.id) ?? null;
}

/** Кнопка «Приговор» в действиях защиты: стрелок сам решил, что условие сработало. */
async function manualSentence(actor) {
  const ow = flag(actor, OVERWATCH);
  if (!ow) { ui.notifications?.warn?.(`${actor.name}: Приговор готовится действием «Поиск цели».`); return; }
  const target = manualTarget(actor);
  if (!target) { ui.notifications?.warn?.("Выбери цель Приговора (клавиша T по токену) и нажми «Приговор» ещё раз."); return; }
  await execute(actor, { kind: "sentence", reactorId: tokenOf(actor)?.id ?? null, targetId: target.id, targetName: target.name, itemId: ow.itemId, itemName: ow.itemName, cond: ow.cond ?? "", dis: !!flag(target.actor, CAUTION) });
}

/** Кнопка «Наказание» в действиях защиты: атака ближним оружием по выбранной цели. */
async function manualPunish(actor) {
  const weapon = meleeWeaponOf(actor);
  if (!weapon) { ui.notifications?.warn?.(`${actor.name}: для Наказания нужно оружие ближнего боя.`); return; }
  const target = manualTarget(actor);
  if (!target) { ui.notifications?.warn?.("Выбери цель Наказания (клавиша T по токену) и нажми «Наказание» ещё раз."); return; }
  if (punishedBy(actor).includes(String(target.id))) { ui.notifications?.warn?.(`${actor.name}: по цели ${target.name} Наказание уже было. Снова можно, когда к бойцу вернётся ход.`); return; }
  if (flag(target.actor, CAUTION)) ui.notifications?.info?.(`${target.name} действует осторожно: по правилу Наказания по нему сейчас нет. Решение за ГМом.`);
  const self = tokenOf(actor);
  if (self && cellsBetween(self.center, target.center) > MELEE_REACH + 0.5) ui.notifications?.info?.(`${target.name} дальше досягаемости ближнего оружия. Решение за ГМом.`);
  if (self) pulseZone({ tokenId: self.id, cells: MELEE_REACH, color: 0xe3172f, label: "Наказание" }, 3200);
  await execute(actor, { kind: "punish", reactorId: self?.id ?? null, targetId: target.id, targetName: target.name, itemId: weapon.id, itemName: weapon.name });
}

/* ------------------------------------------------------------------ регистрация */
let registered = false;
const isExecutor = () => { try { return !!game.users.activeGM?.isSelf; } catch { return !!game.user?.isGM; } };

/** Вызывается из init системы: хуки движения, базовых действий и хода, API game.Order.overwatch. */
export function registerOrderOverwatch() {
  if (registered) return;
  registered = true;

  Hooks.on("moveToken", (doc, movement) => {
    try { if (isExecutor()) checkMovement(doc, movement); } catch (err) { console.warn("Order | overwatch | move check", err); }
  });

  // зона на сцене у каждого клиента: по флагу актёра
  Hooks.on("canvasReady", scheduleSync);
  Hooks.on("createToken", scheduleSync);
  Hooks.on("deleteToken", scheduleSync);
  Hooks.on("updateActor", (actor, changed) => {
    if (foundry.utils.hasProperty(changed ?? {}, `flags.${SYS}`)) scheduleSync();
  });

  // базовые действия HUD: заготовка, Осторожность, Приговор и Наказание вручную,
  // действия, провоцирующие Наказание. false — действие взято на себя, обычная карточка не нужна.
  Hooks.on("orderBaseAction", (actor, item) => {
    try {
      const name = lc(item?.name);
      if (!actor || !name) return;
      if (NAME_OVERWATCH.test(name)) { prepareOverwatch(actor, { paid: true }); return false; }
      if (NAME_CAUTION.test(name)) { setCaution(actor, { paid: true }); return false; }
      if (NAME_SENTENCE.test(name)) { manualSentence(actor); return false; }
      if (NAME_PUNISH.test(name)) { manualPunish(actor); return false; }
      if (PROVOKES.test(name) && isExecutor()) checkProvokingAction(actor, item.name);
      else if (PROVOKES.test(name)) sendToGM(BUS, { type: "REACTION_PROVOKE", actor: actor.uuid, name: item.name }).catch(() => null);
    } catch (err) {
      console.warn("Order | overwatch | base action", err);
    }
  });

  // заклинание за 2 Бонусных рядом с врагом тоже провоцирует Наказание (core/action-economy.js)
  Hooks.on("orderActionPaid", (actor, paid) => {
    try {
      const spend = paid?.spend ?? {};
      if (paid?.use?.kind !== "spell" || num(spend.bonus) < 2 || num(spend.main) > 0) return;
      const name = `заклинание «${paid.use.item?.name ?? "без названия"}»`;
      if (isExecutor()) checkProvokingAction(actor, name, { spell: true });
      else sendToGM(BUS, { type: "REACTION_PROVOKE", actor: actor.uuid, name, spell: true }).catch(() => null);
    } catch (err) {
      console.warn("Order | overwatch | paid action", err);
    }
  });

  // ход сменился: Осторожность кончилась у всех; заготовка кончается, когда к бойцу вернулся ход
  Hooks.on("updateCombat", (combat, changed) => {
    try {
      const has = (k) => Object.prototype.hasOwnProperty.call(changed ?? {}, k);
      if (!combat?.started || (!has("turn") && !has("round")) || !isExecutor()) return;
      for (const c of combat.combatants) {
        const a = c.actor;
        if (!a) continue;
        if (flag(a, CAUTION)) clearCaution(a);
        // к бойцу вернулся ход: он снова может наказывать тех же врагов
        if (c.id === combat.combatant?.id && punishedBy(a).length) a.unsetFlag(SYS, PUNISHED).catch(() => null);
        const ow = flag(a, OVERWATCH);
        if (ow && c.id === combat.combatant?.id && (ow.combat !== combat.id || num(ow.round) !== num(combat.round))) {
          a.unsetFlag(SYS, OVERWATCH).then(() => setMark(a, "overwatch", null)).catch(() => null);
        }
      }
    } catch (err) {
      console.warn("Order | overwatch | turn", err);
    }
  });

  game.Order = game.Order || {};
  game.Order.overwatch = { prepare: prepareOverwatch, clear: clearOverwatch, caution: setCaution, sentence: manualSentence, punish: manualPunish };
}

/** Вызывается из ready системы на каждом клиенте: запросы приходят тому, кому адресованы. */
export function registerOrderOverwatchBus() {
  registerGMHandler(BUS, async (payload) => {
    if (payload?.type === REQUEST) { showPrompt(payload); return; }
    if (payload?.type === "REACTION_PROVOKE" && isExecutor()) {
      let actor = null;
      try { actor = fromUuidSync(payload.actor); } catch { actor = null; }
      if (actor) checkProvokingAction(actor, payload.name, { spell: !!payload.spell });
    }
  });
  scheduleSync();
}
