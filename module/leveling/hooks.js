/* =========================================================================
   Order | Прокачка: глобальные хуки.
   1. Уровень заклинания или навыка вырос не через окно (кольцо в листе способности,
      мастер повышения ранга, ручная правка) — добавляем «ждёт выбора улучшения»
      и открываем окно «Прокачка» с кат-ином и выбором.
   2. ГМ что-то поменял у способности игрока (уровень, откат, решение по заявке) —
      клиент игрока по метке ping открывает окно сам.
   3. Карточки чата: кнопки ГМа видит только ГМ, «Откатить» — только у последнего выбора.
      Карточка учителя (только ГМ): сюда перетаскивают персонажа-учителя.
   4. Учитель ответил — у игрока, который просил, открывается окно на этой тренировке.
   5. Версии способности (versions.js): докладывание пака, плашка «На все версии».
   Свои записи окно помечает опцией { osLeveling: true }: здесь они пропускаются.
   ========================================================================= */

import * as R from "./rules.js";
import * as A from "./actions.js";
import * as T from "./teacher.js";
import { CARD_FLAG } from "./chat.js";
import { registerVersionHooks } from "./versions.js";
import OrderLevelingApp from "./OrderLevelingApp.js";

const PREV = "osLvPrev";
/* Уровень «до» ещё и здесь, по uuid: если опции операции вернутся с сервера без нашего ключа,
   смена уровня всё равно не потеряется. Пишет и читает только клиент, который меняет предмет. */
const prevLevels = new Map();

/** Новая прокачка работает у бойцов (Player); у NPC и дронов остаётся прежний диалог */
export function usesLevelingWindow(actor) { return actor?.documentName === "Actor" && actor.type === "Player"; }

/** Открыть окно «Прокачка» персонажа, при необходимости — сразу на способности */
export function openLeveling(actor, opts = {}) {
  if (!actor) return null;
  return OrderLevelingApp.open(actor, opts);
}

function watched(item) {
  const actor = item?.parent;
  return !!actor && usesLevelingWindow(actor) && R.isLevelable(item) && !R.isVariant(item);
}

/* лист способности открыт — у него свой кат-ин уровня, второй не нужен */
function sheetIsOpen(item) { return !!item?.sheet?.rendered; }

async function onLevelChanged(item, prev, options) {
  const actor = item.parent;
  const level = R.num(item.system.Level);
  const lv = R.lvFlags(item);

  if (level < prev) {
    /* уровень понизили руками: выбор за снятые уровни больше не нужен */
    const pending = lv.pending.filter((p) => p.level <= level);
    if (pending.length !== lv.pending.length) await item.update({ "flags.Order.leveling.pending": pending }, A.opt());
    await A.syncVariantLevels(actor, item, level);
    return;
  }

  const source = options?.osRankUpOpenSheet ? A.SOURCE.rank : A.SOURCE.manual;
  const fresh = [];
  for (let n = Math.max(2, prev + 1); n <= level; n++) {
    /* за уровень уже выбрано (понизили и подняли обратно) или он уже ждёт — не дублируем */
    if (lv.history.some((h) => h.level === n) || lv.pending.some((p) => p.level === n)) continue;
    fresh.push({ level: n, source, replace: false });
  }
  await A.syncVariantLevels(actor, item, level);
  if (!fresh.length) return;

  const players = game.user.isGM ? A.activePlayerOwners(actor) : [];
  const upd = { "flags.Order.leveling.pending": [...lv.pending, ...fresh] };
  if (players.length) {
    upd["flags.Order.leveling.ping"] = {
      id: foundry.utils.randomID(8), by: game.user.id, kind: "levelup",
      levels: fresh.map((f) => f.level), at: Date.now(), cutin: true
    };
  }
  await item.update(upd, A.opt());

  if (players.length) {
    ui.notifications?.info?.(`${item.name}: уровень ${level}. ${players.map((u) => u.name).join(", ")} выберет улучшение в окне «Прокачка».`);
    return;
  }
  openLeveling(actor, { itemId: item.id, levelUp: { cutin: !sheetIsOpen(item), source } });
}

function onPing(item, ping) {
  if (!ping || ping.by === game.user.id || game.user.isGM) return;
  const actor = item.parent;
  if (!actor?.isOwner || !usesLevelingWindow(actor)) return;
  const lvl = (ping.levels ?? []).join(", ");
  switch (ping.kind) {
    case "levelup":
      openLeveling(actor, { itemId: item.id, levelUp: { cutin: ping.cutin !== false, notice: `ГМ поднял уровень: ${item.name}` } });
      break;
    case "revert":
      ui.notifications?.info?.(`ГМ откатил выбор улучшения «${item.name}» за уровень ${lvl}. Выбери заново.`);
      openLeveling(actor, { itemId: item.id, levelUp: { cutin: false, notice: `ГМ откатил выбор уровня ${lvl}` } });
      break;
    case "declined":
      ui.notifications?.warn?.(`ГМ отклонил заявку «${item.name}» (уровень ${lvl}). Выбери обычное улучшение.`);
      openLeveling(actor, { itemId: item.id, levelUp: { cutin: false, notice: `Заявка отклонена, уровень ${lvl}` } });
      break;
    case "approved":
      ui.notifications?.info?.(ping.request === "evo"
        ? `ГМ одобрил Эволюцию «${item.name}»: вариант появился в списке способностей.`
        : `ГМ одобрил улучшение «${item.name}» (уровень ${lvl}).`);
      break;
    default: break;
  }
}

/* ---------- карточки чата ---------- */
function decorateCard(message, root) {
  const f = message?.flags?.Order?.[CARD_FLAG];
  const card = root?.querySelector?.(".lvx-cm");
  if (!f || !card) return;
  const isGM = !!game.user?.isGM;
  /* карточка целиком для ГМа (запрос учителя с его бонусом): у игрока не показываем вовсе */
  if (!isGM && card.matches("[data-lvx-gm]")) { card.remove(); root.style.display = "none"; return; }
  card.querySelectorAll(isGM ? "[data-lvx-player]" : "[data-lvx-gm]").forEach((n) => n.remove());

  const actor = f.actorUuid ? fromUuidSync(f.actorUuid) : null;
  const item = actor?.items?.get?.(f.itemId ?? (f.target?.kind === "item" ? f.target.id : null)) ?? null;

  /* «Откатить» — только у последнего выбора, пока способность есть, и на самой свежей карточке
     этого уровня (после замены отклонённой заявки карточек уровня две) */
  if (f.type === "level") {
    const newest = (game.messages?.contents ?? []).filter((m) => {
      const g = m.flags?.Order?.[CARD_FLAG];
      return g?.type === "level" && g.itemId === f.itemId && g.level === f.level && g.actorUuid === f.actorUuid && g.status !== "void";
    }).at(-1);
    const ok = isGM && item && f.status !== "void" && A.latestLevel(item) === f.level && (!newest || newest.id === message.id);
    if (!ok) card.querySelector('[data-lvx-act="revert"]')?.closest(".lvx-cm-actions")?.remove();
  }

  /* шапка карточки открывает окно «Прокачка» на этой способности */
  const head = card.querySelector(".lvx-cm-head");
  const charKey = f.kind === "char" ? f.charKey : f.target?.kind === "char" ? f.target.key : null;
  if (head && (item || charKey) && actor?.isOwner && usesLevelingWindow(actor)) {
    head.style.cursor = "pointer";
    head.title = "Открыть окно «Прокачка»";
    head.addEventListener("click", () => openLeveling(actor, item ? { itemId: item.id } : { charKey }));
  }

  if (f.type === "teach" && isGM) decorateTeachCard(message, card, f, actor);

  card.querySelectorAll("[data-lvx-act]").forEach((btn) => {
    btn.addEventListener("click", async (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (!game.user?.isGM) return;
      const act = btn.dataset.lvxAct;
      card.querySelectorAll("[data-lvx-act]").forEach((b) => { b.disabled = true; });
      try {
        if (act === "approve" || act === "decline") {
          await A.resolveRequest(message, act === "approve");
        } else if (act === "teach-roll") {
          const bonus = Number(card.querySelector('[data-lvx-f="bonus"]')?.value ?? 0) || 0;
          await T.gmTeachRoll(message, { bonus });
        } else if (act === "teach-none") {
          await T.gmTeachNone(message);
        } else if (act === "teach-clear") {
          await T.gmClearTeacher(message);
        } else if (act === "teach-adjacent") {
          const spec = card.querySelector('[data-lvx-f="adjacent"]')?.value;
          if (spec) await T.gmTeachAdjacent(message, spec);
        } else if (act === "revert") {
          if (!item) { ui.notifications?.warn?.("Способность уже удалена."); return; }
          if (A.latestLevel(item) !== f.level) { ui.notifications?.warn?.("Откатить можно только последний выбор."); return; }
          const done = await A.revertLevel(actor, item, f.level);
          if (done) { try { globalThis.OrderSfx?.play?.("lvRevert"); } catch (e) { /* ignore */ } }
        }
      } catch (err) {
        console.error("Order | Leveling | действие из чата", err);
        ui.notifications?.error?.("Не удалось выполнить действие прокачки.");
      } finally {
        card.querySelectorAll("[data-lvx-act]").forEach((b) => { if (b.isConnected) b.disabled = false; });
      }
    });
  });
}

/* Карточка учителя у ГМа: перетаскивание персонажа и список «смежного О.О.» */
function decorateTeachCard(message, card, f, actor) {
  if (f.status === "pending") {
    const drop = card.querySelector("[data-lvx-drop]");
    if (drop) {
      drop.addEventListener("dragover", (ev) => { ev.preventDefault(); drop.classList.add("is-over"); });
      drop.addEventListener("dragleave", () => drop.classList.remove("is-over"));
      drop.addEventListener("drop", async (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        drop.classList.remove("is-over");
        const TE = foundry.applications?.ux?.TextEditor?.implementation ?? globalThis.TextEditor;
        const data = TE?.getDragEventData?.(ev) ?? {};
        let teacher = null;
        try {
          const doc = data?.uuid ? await fromUuid(data.uuid) : null;
          teacher = doc?.documentName === "Actor" ? doc : doc?.actor ?? null;
        } catch (e) { teacher = null; }
        if (!teacher) { ui.notifications?.warn?.("Перетащи персонажа из списка актёров или токен со сцены."); return; }
        await T.gmSetTeacher(message, teacher);
      });
    }
  }
  if (f.status === "rolled" && f.result?.adjacent && !f.adjacentDone && actor) {
    const sel = card.querySelector('[data-lvx-f="adjacent"]');
    if (sel) {
      const opts = T.adjacentOptions(actor, f.target);
      const groups = [...new Set(opts.map((o) => o.group))];
      sel.innerHTML = groups.map((g) => `<optgroup label="${g}">${opts.filter((o) => o.group === g)
        .map((o) => `<option value="${o.value}">${foundry.utils.escapeHTML(o.label)}</option>`).join("")}</optgroup>`).join("");
    }
  }
}

/* Учитель ответил: у того, кто просил, окно открывается на этой тренировке */
function onTeachChanged(actor, teach) {
  if (!teach || teach.by !== game.user?.id || !actor?.isOwner || !usesLevelingWindow(actor)) return;
  if (teach.status !== "ready" && teach.status !== "none") return;
  const open = OrderLevelingApp.instances.get(actor.uuid);
  if (open?.rendered) return; // окно само продолжит тренировку
  ui.notifications?.info?.(teach.status === "ready"
    ? `Учитель ответил: ${teach.diceBonus > 0 ? `+${teach.diceBonus} к кубикам` : "без бонуса"}. Тренировка ждёт в окне «Прокачка».`
    : "ГМ: учителя нет. Тренировка по обычным правилам.");
  const t = teach.target ?? {};
  openLeveling(actor, t.kind === "char" ? { charKey: t.key } : { itemId: t.id });
}

/* ========================================================================= */

export function registerOrderLevelingHooks() {
  registerVersionHooks();
  T.registerTeacherBus();

  Hooks.on("updateActor", (actor, changes) => {
    try {
      const teach = foundry.utils.getProperty(changes, "flags.Order.leveling.teach");
      if (teach) onTeachChanged(actor, actor.flags?.Order?.leveling?.teach ?? teach);
    } catch (err) {
      console.error("Order | Leveling | ответ учителя", err);
    }
  });

  Hooks.on("preUpdateItem", (item, changes, options) => {
    try {
      if (options?.osLeveling || !watched(item)) return;
      if (foundry.utils.getProperty(changes, "system.Level") === undefined) return;
      const prev = R.num(item.system.Level);
      prevLevels.set(item.uuid, prev);
      options[PREV] = options[PREV] || {};
      options[PREV][item.id] = prev;
    } catch (e) { /* не мешаем обновлению */ }
  });

  Hooks.on("updateItem", (item, changes, options, userId) => {
    try {
      const ping = foundry.utils.getProperty(changes, "flags.Order.leveling.ping");
      if (ping) onPing(item, ping);
      if (userId !== game.user?.id) return;
      const stored = prevLevels.get(item.uuid);
      prevLevels.delete(item.uuid);
      if (options?.osLeveling || !watched(item)) return;
      if (foundry.utils.getProperty(changes, "system.Level") === undefined) return;
      const prev = options?.[PREV]?.[item.id] ?? stored;
      if (prev === undefined) return;
      const level = R.num(item.system.Level);
      if (level === prev) return;
      onLevelChanged(item, prev, options).catch((err) => console.error("Order | Leveling | смена уровня", err));
    } catch (err) {
      console.error("Order | Leveling | updateItem", err);
    }
  });

  Hooks.on("renderChatMessageHTML", (message, html) => {
    try {
      const root = html instanceof HTMLElement ? html : html?.[0];
      decorateCard(message, root);
    } catch (err) {
      console.error("Order | Leveling | карточка чата", err);
    }
  });

  /* API для макросов и других частей системы */
  game.OrderLeveling = { open: openLeveling, App: OrderLevelingApp, rules: R, actions: A, teacher: T };
}
