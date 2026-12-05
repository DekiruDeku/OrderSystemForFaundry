/**
 * Order | Журнал ХП: квитанции и отмена применённого урона.
 *
 * Что делает
 * ----------
 *  - Любое изменение ХП, астрального ХП или стресса актёра попадает в его журнал
 *    (флаг flags.Order.hpLog, последние MAX_ENTRIES записей): было, стало, откуда.
 *  - Если изменение пришло с карточки чата, на карточке появляется квитанция
 *    (флаг сообщения flags.Order.receipts) с кнопкой «Отменить» у ГМа.
 *  - Отмена возвращает разницу (а не старое число: то, что случилось позже, не теряется),
 *    помечает запись отменённой и снова разрешает применить урон с той же карточки.
 *
 * Как устроено
 * ------------
 * Журнал пишется в том же обновлении актёра, что меняет ХП: хук preUpdateActor на клиенте,
 * который делает запись, дописывает flags.Order.hpLog в changes. Отдельной записи в базу нет,
 * и неважно, какой поток изменил ХП: атака, заклинание, конец хода, правка в листе или HUD.
 * Для токенов без связи с актёром ядро вызывает тот же хук (ActorDelta._preUpdate).
 *
 * Потоки урона передают, откуда пришло изменение, в опциях обновления:
 *   await actor.update({ "system.Health.value": hp }, hpContext({ label, by, note, msg, key }));
 * Без контекста запись всё равно появится, просто без подписи.
 *
 * Отменяет только ХП, астрал и стресс. Дебаффы, прочность брони и патроны отмена не трогает.
 */

const SYS = "Order";
const LOG_FLAG = "hpLog";
const RECEIPTS_FLAG = "receipts";
const MAX_ENTRIES = 20;
const MAX_RECEIPTS = 40;

/** Что отслеживается. path — куда писать при отмене. */
export const HP_KINDS = Object.freeze({
  hp: { path: "system.Health.value", label: "ХП", unit: "ХП" },
  astral: { path: "system.AstralHealth.value", label: "Астрал", unit: "астр. ХП" },
  stress: { path: "system.Stress.value", label: "Стресс", unit: "стресса" }
});

const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const str = (v, max = 120) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const randomId = () => {
  try { return foundry.utils.randomID(8); } catch { return Math.random().toString(36).slice(2, 10); }
};
const warn = (msg) => { try { ui.notifications?.warn?.(msg); } catch { /* нет UI */ } };

/* ------------------------------------------------------------------ контекст для потоков */

/**
 * Опции обновления актёра с подписью для журнала.
 * @param {object} ctx
 * @param {string} [ctx.label]  чем: «Пресекатель», «Огненный шип», «Горение II», «Падение»
 * @param {string} [ctx.by]     кто: имя атакующего или лекаря
 * @param {string} [ctx.note]   расклад: «урон 40, броня 10», «крит ×2», «сквозь броню»
 * @param {string} [ctx.msg]    id карточки чата, с которой применили (на ней появится квитанция)
 * @param {string} [ctx.key]    id токена цели в карточке на несколько целей (строка АоЕ)
 * @param {boolean} [ctx.lock]  карточка после применения запретила повтор (флаг damageApplied):
 *                              отмена этот флаг снимет, и урон можно будет применить снова
 * @param {string} [ctx.tag]    метка применения внутри карточки (например "preempt" — урон удара
 *                              на опережение), по ней скин понимает, какие кнопки урона уже нажаты
 * @returns {{orderHp: object}}
 */
export function hpContext(ctx = {}) {
  const out = {};
  if (ctx.label) out.label = str(ctx.label, 80);
  if (ctx.by) out.by = str(ctx.by, 60);
  if (ctx.note) out.note = str(ctx.note, 160);
  if (ctx.msg) out.msg = String(ctx.msg);
  if (ctx.key) out.key = String(ctx.key);
  if (ctx.lock) out.lock = true;
  if (ctx.tag) out.tag = str(ctx.tag, 24);
  return { orderHp: out };
}

/** Короткий расклад урона для квитанции: «урон 40, броня 10», «урон 40 ×2, сквозь броню». */
export function damageNote({ base = 0, crit = false, armor = null, ignored = 0, pierce = false, half = false, extra = "" } = {}) {
  const parts = [`урон ${num(base)}${crit ? " ×2" : ""}`];
  if (pierce) parts.push("сквозь броню");
  else if (armor !== null && armor !== undefined) parts.push(ignored > 0 ? `броня ${num(armor)} (игнор ${num(ignored)})` : `броня ${num(armor)}`);
  if (half) parts.push("половина");
  if (extra) parts.push(str(extra, 60));
  return parts.join(", ");
}

/* ------------------------------------------------------------------ чтение */

/** Журнал актёра: копия, старые записи первыми. */
export function readHpLog(actor) {
  try {
    const raw = actor?.getFlag?.(SYS, LOG_FLAG);
    return Array.isArray(raw) ? raw.filter((e) => e && typeof e === "object" && e.id && HP_KINDS[e.k]) : [];
  } catch { return []; }
}

export function findHpEntry(actor, entryId) {
  return readHpLog(actor).find((e) => e.id === entryId) ?? null;
}

/** Квитанции карточки чата. */
export function readReceipts(message) {
  const raw = message?.flags?.[SYS]?.[RECEIPTS_FLAG];
  return Array.isArray(raw) ? raw.filter((r) => r && typeof r === "object" && r.id) : [];
}

function currentOf(actor, kind) {
  const sys = actor?.system ?? {};
  const src = actor?._source?.system ?? {};
  if (kind === "astral") return num(sys.AstralHealth?.value);
  if (kind === "stress") return num(src.Stress?.value ?? sys.Stress?.value);
  // обычное ХП: из базы, даже когда на экране астрал
  return num(src.Health?.value ?? sys._physicalHealth?.value ?? sys.Health?.value);
}
function maxOf(actor, kind) {
  const sys = actor?.system ?? {};
  if (kind === "astral") return num(sys.AstralHealth?.max);
  if (kind === "stress") return num(sys.Stress?.max);
  return num(sys._physicalHealth?.max ?? sys.Health?.max);
}

/** Строка для журнала и квитанции: «−30 ХП», «+12 ХП», «+5 стресса». */
export function deltaText(entry) {
  const d = num(entry?.to) - num(entry?.from);
  const unit = HP_KINDS[entry?.k]?.unit ?? "";
  return `${d > 0 ? "+" : "−"}${Math.abs(d)} ${unit}`.trim();
}

/* ------------------------------------------------------------------ запись журнала */

function pickChange(changes, path) {
  let v;
  try { v = foundry.utils.getProperty(changes, path); } catch { v = undefined; }
  if (v === undefined && changes && Object.prototype.hasOwnProperty.call(changes, path)) v = changes[path];
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function combatRound(actor) {
  try {
    const c = game.combat;
    if (!c?.started) return null;
    return c.combatants?.some?.((x) => x.actor === actor || (x.actor?.uuid && x.actor.uuid === actor?.uuid)) ? num(c.round) : null;
  } catch { return null; }
}

function onPreUpdateActor(actor, changes, options, userId) {
  try {
    if (!actor || !changes || userId !== game.user?.id) return;
    const ctx = (options?.orderHp && typeof options.orderHp === "object") ? options.orderHp : {};
    if (ctx.silent) return;

    let log = readHpLog(actor);

    // отмена: запись не добавляется, старая помечается
    if (ctx.undo) {
      if (!log.some((e) => e.id === ctx.undo && !e.undone)) return;
      log = log.map((e) => (e.id === ctx.undo ? { ...e, undone: true } : e));
      foundry.utils.setProperty(changes, `flags.${SYS}.${LOG_FLAG}`, log);
      return;
    }

    const added = [];
    for (const [k, def] of Object.entries(HP_KINDS)) {
      const to = pickChange(changes, def.path);
      if (to === null) continue;
      const from = currentOf(actor, k);
      if (to === from) continue;
      const e = { id: randomId(), t: Date.now(), k, from, to, user: userId };
      const round = combatRound(actor);
      if (round !== null) e.round = round;
      for (const f of ["label", "by", "note", "msg", "key", "lock", "tag"]) if (ctx[f]) e[f] = ctx[f];
      added.push(e);
    }
    if (!added.length) return;

    log = [...log, ...added].slice(-MAX_ENTRIES);
    foundry.utils.setProperty(changes, `flags.${SYS}.${LOG_FLAG}`, log);
  } catch (err) {
    console.warn("Order | hp-ledger | preUpdateActor", err);
  }
}

/* ------------------------------------------------------------------ квитанции на карточке чата */

const queues = new Map();
/** Записи одного сообщения идут по очереди: две квитанции подряд не затирают друг друга. */
function enqueue(key, fn) {
  const prev = queues.get(key) ?? Promise.resolve();
  const next = prev.catch(() => null).then(fn);
  queues.set(key, next);
  next.finally(() => { if (queues.get(key) === next) queues.delete(key); }).catch(() => null);
  return next;
}

function displayName(actor) {
  try { return actor?.token?.name ?? actor?.getActiveTokens?.()?.[0]?.name ?? actor?.name ?? "—"; } catch { return actor?.name ?? "—"; }
}

function onUpdateActor(actor, changed, options, userId) {
  try {
    // квитанцию пишет тот же клиент, что применил изменение (опции обновления приходят всем)
    if (userId !== game.user?.id) return;
    const ctx = options?.orderHp;
    const msgId = ctx?.msg;
    if (!msgId || ctx.undo) return;
    if (!changed?.flags?.[SYS] || !(LOG_FLAG in changed.flags[SYS])) return;
    const message = game.messages?.get?.(msgId);
    if (!message || !(game.user.isGM || message.isOwner)) return;
    const name = displayName(actor);
    const key = ctx.key ?? null;
    enqueue(msgId, async () => {
      const fresh = game.messages?.get?.(msgId);
      if (!fresh) return;
      const have = readReceipts(fresh);
      const known = new Set(have.map((r) => r.id));
      // записи этого применения: та же карточка и цель, ещё без квитанции
      const entries = readHpLog(actor).filter((e) => e.msg === msgId && (e.key ?? null) === key && e.user === userId && !e.undone && !known.has(e.id));
      if (!entries.length) return;
      const next = [
        ...have,
        ...entries.map((e) => ({ id: e.id, a: actor.uuid, n: name, k: e.k, d: num(e.to) - num(e.from), ...(e.note ? { note: e.note } : {}), ...(e.key ? { key: e.key } : {}), ...(e.tag ? { tag: e.tag } : {}) }))
      ].slice(-MAX_RECEIPTS);
      await fresh.update({ [`flags.${SYS}.${RECEIPTS_FLAG}`]: next });
    }).catch((err) => console.warn("Order | hp-ledger | receipt", err));
  } catch (err) {
    console.warn("Order | hp-ledger | updateActor", err);
  }
}

/* ------------------------------------------------------------------ отмена */

/** В карточке на несколько целей снова включить кнопки урона у строки цели. */
function reenableRow(html, tokenId) {
  try {
    const doc = new DOMParser().parseFromString(`<body>${String(html ?? "")}</body>`, "text/html");
    const row = [...doc.querySelectorAll(".order-aoe-row[data-token-id]")].find((r) => r.dataset.tokenId === String(tokenId));
    if (!row) return null;
    row.querySelectorAll("button[disabled]").forEach((b) => {
      if (b.dataset.mode === "effects" || /effects/.test(b.className)) return;
      b.removeAttribute("disabled");
    });
    row.querySelectorAll(".order-aoe-damage-applied").forEach((n) => n.remove());
    return doc.body.innerHTML;
  } catch (err) {
    console.warn("Order | hp-ledger | reenableRow", err);
    return null;
  }
}

/** Карточка-источник: пометить квитанцию отменённой и снова разрешить применить урон. */
async function releaseSource(entry) {
  const message = game.messages?.get?.(entry.msg);
  if (!message) return;
  await enqueue(entry.msg, async () => {
    const fresh = game.messages?.get?.(entry.msg);
    if (!fresh) return;
    const flags = fresh.flags?.[SYS] ?? {};
    const update = {};
    const receipts = readReceipts(fresh);
    if (receipts.some((r) => r.id === entry.id)) {
      update[`flags.${SYS}.${RECEIPTS_FLAG}`] = receipts.map((r) => (r.id === entry.id ? { ...r, undone: true } : r));
    }
    // Флаг «уже применено» снимаем, только если это применение его ставило (entry.lock).
    // Потоки системы используют один флаг damageApplied и для урона, и для лечения.
    let row = false;
    for (const [k, v] of Object.entries(entry.lock ? flags : {})) {
      if (!v || typeof v !== "object" || k === RECEIPTS_FLAG) continue;
      if (entry.key && v.perTarget?.[entry.key]?.damageApplied === true) {
        update[`flags.${SYS}.${k}.perTarget.${entry.key}.damageApplied`] = false;
        row = true;
      } else if (!entry.key && v.damageApplied === true) {
        update[`flags.${SYS}.${k}.damageApplied`] = false;
      }
    }
    if (row) {
      const content = reenableRow(fresh.content, entry.key);
      if (content) update.content = content;
    }
    if (Object.keys(update).length) await fresh.update(update);
  });
}

/**
 * Отменить запись журнала: вернуть разницу, пометить отменённой, освободить карточку.
 * Только ГМ. Повторная отмена ничего не делает.
 * @returns {Promise<boolean>}
 */
export async function undoHpEntry(actor, entryId) {
  if (!game.user?.isGM) { warn("Отменить изменение может только ГМ."); return false; }
  const entry = findHpEntry(actor, entryId);
  if (!entry) { warn("Запись не найдена: журнал хранит только последние изменения."); return false; }
  if (entry.undone) return false;
  const def = HP_KINDS[entry.k];
  const delta = num(entry.to) - num(entry.from);
  const cur = currentOf(actor, entry.k);
  const max = maxOf(actor, entry.k);
  const next = Math.max(0, max > 0 ? Math.min(max, cur - delta) : cur - delta);
  const data = { [def.path]: next };
  const options = { orderHp: { undo: entry.id } };
  try {
    // обычное ХП, пока на экране астрал: OrderActor.update увёл бы запись в астрал — пишем мимо него
    if (entry.k === "hp" && actor.osAstralActive) {
      const base = Object.getPrototypeOf(Object.getPrototypeOf(actor));
      await base.update.call(actor, data, options);
    } else {
      await actor.update(data, options);
    }
  } catch (err) {
    console.error("Order | hp-ledger | undo failed", err);
    warn("Не удалось отменить изменение.");
    return false;
  }
  if (entry.msg) {
    try { await releaseSource(entry); } catch (err) { console.warn("Order | hp-ledger | release", err); }
  }
  return true;
}

/** Отмена по квитанции с карточки чата. */
export async function undoReceipt(message, receiptId) {
  const r = readReceipts(message).find((x) => x.id === receiptId);
  if (!r || r.undone) return false;
  let actor = null;
  try { actor = fromUuidSync(r.a); } catch { actor = null; }
  if (!actor) { warn("Цель квитанции не найдена: токен или актёр удалён."); return false; }
  return undoHpEntry(actor, r.id);
}

/* ------------------------------------------------------------------ регистрация */
let registered = false;

/** Вызывается из init системы. */
export function registerHpLedger() {
  if (registered) return;
  registered = true;
  Hooks.on("preUpdateActor", onPreUpdateActor);
  Hooks.on("updateActor", onUpdateActor);
  game.Order = game.Order || {};
  game.Order.hp = HpLedger;
}

export const HpLedger = Object.freeze({
  HP_KINDS, hpContext, damageNote, readHpLog, findHpEntry, readReceipts, deltaText, undoHpEntry, undoReceipt
});

export default HpLedger;
