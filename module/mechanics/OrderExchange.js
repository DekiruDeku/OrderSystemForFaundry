/**
 * Order | Размен ударами в одной карточке чата.
 *
 * Зачем
 * -----
 * Один удар оставлял в чате до шести сообщений: карточку атаки, бросок защиты, «выбрал защиту»,
 * кнопки урона, «получает урон». Теперь всё, что относится к одному размену, дописывается
 * в исходную карточку атаки этапами, а закрытый размен скин чата сворачивает в строку.
 *
 * Как устроено
 * ------------
 * Потоки урона почти не меняются. Сообщение, которое продолжает размен, создаётся как раньше,
 * но с меткой: flags.Order.exchange = { root: id карточки атаки, stage: имя этапа }.
 * Хук preCreateChatMessage на клиенте автора видит метку, отменяет создание и дописывает
 * содержимое в карточку:
 *   - ГМ дописывает сам;
 *   - игрок не может менять чужую карточку и отправляет этап ГМу по шине itemBus.
 * Если карточки уже нет, разменов в одной карточке не хотят (настройка мира) или сообщение
 * личное — метка ничего не делает, сообщение создаётся отдельным, как до этого.
 *
 * Этапы (stage):
 *   defense-roll   бросок защиты (кубики с раскладом)
 *   defense        кто чем защитился и итог атаки
 *   preempt-roll   бросок удара на опережение
 *   preempt        итог удара на опережение; с кнопками выбора — stage "preempt-choice"
 *   damage         кнопки урона
 *   log            «получает урон: N» — в карточку не идёт: его заменяет квитанция (core/hp-ledger.js)
 *   info           прочее
 * Разметка этапа: <section class="order-x-stage" data-stage="…" data-by="имя">…</section>.
 * Вид и сворачивание — ui/OrderUiSkin.js и styles/order-ui-x.css.
 */
import { registerGMHandler, sendToGM } from "../core/socket.js";
import { sanitizeHiddenRollContent } from "./OrderHiddenRolls.js";

const SYS = "Order";
const FLAG = "exchange";
const BUS = "itemBus";
const REQUEST = "EXCHANGE_APPEND";
const SETTING = "exchangeCard";

/** Что этап убирает из карточки, когда приходит. Кнопки прошлого шага больше не нужны. */
const ORIGINAL_DEFENSE = ".defense-buttons, .order-defense-spell-row, .order-defense-skill-row";
const STRIP = {
  "defense": { original: true, stages: ["preempt-choice"] },
  "preempt": { original: true, stages: ["preempt-choice"] },
  "preempt-choice": { original: true, stages: [] }
};
/** Этапы, которые в карточку не дописываются вовсе. */
const DROPPED = new Set(["log"]);

function enabled() {
  try { return game.settings.get(SYS, SETTING) !== false; } catch { return true; }
}

/**
 * Метка для сообщения, продолжающего размен. Раскрывается в flags.Order создаваемого сообщения:
 *   ChatMessage.create({ …, flags: { Order: { ...exchangeFlags(rootId, "defense") } } })
 * Без rootId возвращает пустой объект — сообщение останется обычным.
 */
export function exchangeFlags(rootId, stage = "info") {
  return rootId ? { [FLAG]: { root: String(rootId), stage: String(stage) } } : {};
}

/* ------------------------------------------------------------------ запись в карточку (ГМ) */

const queues = new Map();
function enqueue(key, fn) {
  const prev = queues.get(key) ?? Promise.resolve();
  const next = prev.catch(() => null).then(fn);
  queues.set(key, next);
  next.finally(() => { if (queues.get(key) === next) queues.delete(key); }).catch(() => null);
  return next;
}

const parse = (html) => new DOMParser().parseFromString(`<body>${String(html ?? "")}</body>`, "text/html");

/**
 * Дописать этап в карточку атаки. Только на клиенте, который может менять карточку (ГМ или автор).
 * @returns {Promise<boolean>} false — карточки нет или запись не удалась
 */
export async function appendExchangeStage({ root, stage = "info", alias = "", html = "" } = {}) {
  if (!root) return false;
  if (DROPPED.has(stage)) return true;
  return enqueue(root, async () => {
    const message = game.messages?.get?.(root);
    if (!message) return false;
    try {
      const doc = parse(message.content);
      const rule = STRIP[stage];
      if (rule?.original) {
        doc.querySelectorAll(ORIGINAL_DEFENSE).forEach((n) => { if (!n.closest(".order-x-stage")) n.remove(); });
      }
      for (const s of rule?.stages ?? []) doc.querySelectorAll(`.order-x-stage[data-stage="${s}"]`).forEach((n) => n.remove());

      const sec = doc.createElement("section");
      sec.className = "order-x-stage";
      sec.dataset.stage = stage;
      if (alias) sec.dataset.by = alias;
      sec.innerHTML = String(html ?? "");
      // внутрь корня карточки, чтобы этапы жили в её рамке
      const host = doc.body.querySelector(":scope > .chat-attack-message, :scope > .chat-item-message") ?? doc.body;
      host.append(sec);
      await message.update({ content: doc.body.innerHTML });
      return true;
    } catch (err) {
      console.error("Order | exchange | append failed", err);
      return false;
    }
  });
}

/* ------------------------------------------------------------------ перехват создания сообщения */

/** Отрисованные броски сообщения: кубики с раскладом, как в обычном сообщении-броске. */
async function renderRolls(rolls) {
  const parts = [];
  for (const r of rolls) {
    try {
      parts.push(await r.render());
      // модуль трёхмерных кубиков слушает createChatMessage, а его не будет — показываем сами
      globalThis.game?.dice3d?.showForRoll?.(r, game.user, true);
    } catch (err) {
      console.warn("Order | exchange | roll render failed", err);
    }
  }
  return parts.join("");
}

async function deliver(doc, tag) {
  const rolls = Array.isArray(doc.rolls) ? doc.rolls : [];
  let html = String(doc.content ?? "");
  if (rolls.length) {
    const flavor = String(doc.flavor ?? "");
    html = `${flavor ? `<div class="order-x-flavor">${flavor}</div>` : ""}${await renderRolls(rolls)}`;
  }
  // у актёра скрыты бонусы бросков: preCreate уже поставил пометку, чистим так же, как чистится сообщение
  if (doc.flags?.[SYS]?.hiddenRollBonuses) {
    try { html = sanitizeHiddenRollContent(html); } catch { /* оставляем как есть */ }
  }
  const job = { root: tag.root, stage: tag.stage, alias: String(doc.alias ?? doc.speaker?.alias ?? ""), html };

  let ok = false;
  if (game.user.isGM || game.messages.get(tag.root)?.isOwner) {
    ok = await appendExchangeStage(job);
  } else {
    try { ok = await sendToGM(BUS, { type: REQUEST, ...job }); } catch { ok = false; }
  }
  if (ok) return;

  // не получилось (нет ГМа, карточку удалили) — создаём обычное сообщение, уже без метки
  try {
    const data = doc.toObject();
    if (data.flags?.[SYS]) delete data.flags[SYS][FLAG];
    await ChatMessage.create(data);
  } catch (err) {
    console.error("Order | exchange | fallback create failed", err);
  }
}

function onPreCreateChatMessage(doc, _data, _options, userId) {
  try {
    const tag = doc?.flags?.[SYS]?.[FLAG];
    if (!tag?.root || userId !== game.user?.id || !enabled()) return true;
    if ((doc.whisper?.length ?? 0) > 0 || doc.blind) return true;   // личное остаётся отдельным
    if (!game.messages?.get?.(tag.root)) return true;                // карточки нет — обычное сообщение
    deliver(doc, tag);
    return false;
  } catch (err) {
    console.error("Order | exchange | preCreate failed", err);
    return true;
  }
}

/* ------------------------------------------------------------------ регистрация */
let registered = false;

/** Вызывается из init системы: настройка мира и перехват создания сообщений. */
export function registerOrderExchange() {
  if (registered) return;
  registered = true;
  game.settings.register(SYS, SETTING, {
    name: "Размен в одной карточке чата",
    hint: "Бросок защиты, итог и кнопки урона дописываются в карточку атаки, а не идут отдельными сообщениями. Закрытый размен сворачивается в строку. Если выключить, всё снова идёт отдельными сообщениями.",
    scope: "world", config: true, type: Boolean, default: true
  });
  Hooks.on("preCreateChatMessage", onPreCreateChatMessage);
}

/** Вызывается из ready системы: ГМ принимает этапы от игроков. */
export function registerOrderExchangeBus() {
  registerGMHandler(BUS, async (payload) => {
    if (payload?.type !== REQUEST) return;
    await appendExchangeStage(payload);
  });
}
