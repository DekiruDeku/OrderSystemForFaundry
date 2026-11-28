/**
 * Order | Дополнительные воздействия навыков и заклинаний.
 *
 * У навыка/заклинания один основной режим воздействия (system.DamageMode: урон, лечение, стресс…)
 * и список system.ExtraImpacts — воздействия, которые срабатывают при том же попадании:
 * например урон по здоровью + «Уменьшение прочности» брони цели.
 * Основной режим «Уменьшение прочности» тоже идёт сюда (см. getExtraImpacts в core/impact.js).
 *
 * Все восемь потоков (одна цель, спасбросок, область, массовый спасбросок — для навыков и
 * заклинаний) вставляют в карточку применения renderExtraImpactsHtml(...). Кнопки здесь общие:
 *  - «Уменьшение прочности» → окно выбора предметов цели (items/OrderDurability.js);
 *  - урон / лечение / стресс / снятие стресса → применяет GM через шину itemBus.
 * Повторное нажатие блокируется флагом на сообщении с кнопкой (flags.Order.extraImpacts).
 */

import { registerGMHandler, sendToGM } from "../core/socket.js";
import {
  normalizeImpactMode, impactWordCap, isStressImpactMode, gmApplyStressImpact, IMPACT_ICONS, describeImpact
} from "../core/impact.js";
import { bestWornArmorValue } from "../core/durability.js";
import { getActorArmorDefenseBonus } from "../combat/OrderArmorDefenseBuff.js";
import { renderDurabilityButton } from "../items/OrderDurability.js";
import { OrderSfx } from "../ui/OrderSfx.js";

const BUS = "itemBus";
const REQUEST_TYPE = "APPLY_EXTRA_IMPACT";
const FLAG_SCOPE = "Order";
const FLAG_KEY = "extraImpacts";

const esc = (v) => String(v ?? "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const toInt = (v, d = 0) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? n : d;
};

/** Итоговая величина HP-воздействия: крит удваивает урон/лечение/стресс, прочность — нет */
export function extraImpactAmount(e, { nat20 = false } = {}) {
  const base = Math.max(0, toInt(e?.amount, 0));
  if (normalizeImpactMode(e?.mode) === "durability") return base;
  return nat20 ? base * 2 : base;
}

/** Строка «Доп. воздействия: …» для карточки броска (до защиты) */
export function renderExtraImpactsSummary(extras) {
  const list = Array.isArray(extras) ? extras : [];
  if (!list.length) return "";
  const text = list.map((e) => esc(describeImpact(e))).join(", ");
  return `<p class="order-impact-summary"><strong>${list.length > 1 ? "Доп. воздействия" : "Доп. воздействие"}:</strong> ${text}</p>`;
}

function applyButton({ e, idx, targetTokenId, targetActorId, attackerActorId, amount, armor = "", source, icon }) {
  const mode = normalizeImpactMode(e.mode);
  const word = impactWordCap(mode);
  const label = mode === "damage"
    ? (armor === "pierce" ? `${word} ${amount} сквозь броню` : `${word} ${amount} с учётом брони`)
    : `${word} ${amount}`;
  const attrs = [
    `data-token-id="${esc(targetTokenId)}"`,
    `data-actor-id="${esc(targetActorId)}"`,
    `data-attacker-actor-id="${esc(attackerActorId)}"`,
    `data-impact-mode="${esc(mode)}"`,
    `data-amount="${amount}"`,
    `data-armor="${esc(armor)}"`,
    `data-key="${esc(`${targetTokenId}-${idx}`)}"`,
    `data-source="${esc(source)}"`
  ].join(" ");
  const ic = `<i class="fas ${IMPACT_ICONS[mode] ?? "fa-burst"}" aria-hidden="true"></i>`;
  if (icon) {
    return `<button type="button" class="order-impact-extra-apply order-aoe-btn" ${attrs} title="${esc(label)}" aria-label="${esc(label)}">${ic}</button>`;
  }
  return `<button type="button" class="order-impact-extra-apply" ${attrs}>${ic} ${esc(label)}</button>`;
}

/**
 * Кнопки дополнительных воздействий для одной цели.
 * @param {Array<{mode:string, amount:number}>} extras   из ctx.extraImpacts
 * @param {object} o
 * @param {string} o.targetTokenId
 * @param {string} [o.targetActorId]
 * @param {string} [o.attackerActorId]  владелец атакующего тоже может нажимать
 * @param {boolean} [o.nat20]           крит: HP-воздействия ×2
 * @param {string} [o.source]           название навыка/заклинания для отчёта
 * @param {boolean} [o.compact]         значки в строке цели карточки по области
 */
export function renderExtraImpactsHtml(extras, {
  targetTokenId = "", targetActorId = "", attackerActorId = "", nat20 = false, source = "", compact = false
} = {}) {
  const list = Array.isArray(extras) ? extras : [];
  if (!list.length || !targetTokenId) return "";
  const parts = list.map((e, idx) => {
    const mode = normalizeImpactMode(e.mode);
    const amount = extraImpactAmount(e, { nat20 });
    if (!amount) return "";
    if (mode === "durability") {
      return renderDurabilityButton({
        targetTokenId, targetActorId, attackerActorId, amount,
        preselect: ["Armor"], source,
        label: compact ? `${source ? `${source}: ` : ""}уменьшение прочности −${amount}` : `Уменьшение прочности −${amount}`,
        icon: compact
      });
    }
    const common = { e, idx, targetTokenId, targetActorId, attackerActorId, amount, source, icon: compact };
    if (mode === "damage") {
      return compact
        ? applyButton({ ...common, armor: "armor" })
        : applyButton({ ...common, armor: "armor" }) + applyButton({ ...common, armor: "pierce" });
    }
    return applyButton(common);
  }).filter(Boolean);
  if (!parts.length) return "";
  // В строке цели значки стилизуются только внутри .order-aoe-actions — отдельная строка значков
  if (compact) return `<div class="order-aoe-actions order-impact-extras is-compact" role="group" aria-label="Дополнительные воздействия">${parts.join("")}</div>`;
  return `
    <div class="order-impact-extras">
      <p class="order-impact-extras-head"><strong>Дополнительно</strong>${nat20 ? ` <span class="order-impact-extras-crit">крит ×2 к урону, лечению и стрессу</span>` : ""}</p>
      <div class="order-impact-extras-actions">${parts.join("")}</div>
    </div>`;
}

/* -------------------------------------------------------------------------- */
/*  Клик и запрос к GM                                                         */
/* -------------------------------------------------------------------------- */

function resolveToken(tokenId, sceneId = null) {
  if (!tokenId) return null;
  const onCanvas = canvas?.tokens?.get?.(tokenId);
  if (onCanvas) return onCanvas;
  const scene = sceneId ? game.scenes?.get?.(sceneId) : null;
  return scene?.tokens?.get?.(tokenId) ?? null;
}

const messageIdOf = (el) => String(el?.closest?.("[data-message-id]")?.dataset?.messageId ?? "");

async function onExtraImpactClick(event) {
  event.preventDefault();
  const btn = event.currentTarget;
  if (btn.disabled) return;
  const tokenId = String(btn.dataset.tokenId || "");
  const token = resolveToken(tokenId);
  const actor = token?.actor ?? game.actors?.get?.(String(btn.dataset.actorId || ""));
  if (!actor) return ui.notifications.warn("Цель не найдена на текущей сцене.");

  const attacker = game.actors?.get?.(String(btn.dataset.attackerActorId || ""));
  if (!(game.user.isGM || attacker?.isOwner)) {
    return ui.notifications.warn("Применить воздействие может GM или владелец атакующего.");
  }

  const payload = {
    type: REQUEST_TYPE,
    tokenId,
    sceneId: canvas?.scene?.id ?? "",
    actorId: actor.id,
    mode: normalizeImpactMode(btn.dataset.impactMode),
    amount: Math.max(0, toInt(btn.dataset.amount, 0)),
    armor: String(btn.dataset.armor || ""),
    key: String(btn.dataset.key || ""),
    messageId: messageIdOf(btn),
    source: String(btn.dataset.source || "")
  };
  if (!payload.amount) return;

  // Сразу гасим кнопки этого воздействия, чтобы не нажать дважды, пока GM применяет
  btn.closest(".order-impact-extras, .order-aoe-actions, .chat-message")
    ?.querySelectorAll?.(`.order-impact-extra-apply[data-key="${CSS.escape(payload.key)}"]`)
    ?.forEach?.((b) => { b.disabled = true; });

  try {
    OrderSfx.play(payload.mode === "heal" || payload.mode === "stress-relief" ? "heal" : payload.mode === "stress" ? "stress" : "dmgLow");
  } catch (e) { /* звук не обязателен */ }

  if (game.user.isGM) return gmApplyExtraImpact(payload);
  return sendToGM(BUS, payload);
}

/* -------------------------------------------------------------------------- */
/*  GM: применение                                                             */
/* -------------------------------------------------------------------------- */

function scrolling(token, text, fill) {
  const center = token?.center ?? token?.object?.center;
  if (!center || typeof canvas?.interface?.createScrollingText !== "function") return;
  canvas.interface.createScrollingText(center, text, { fontSize: 30, fill, stroke: "#000000", strokeThickness: 4, jitter: 0.5 });
}

/** Броня цели для урона «с учётом брони»: лучшая надетая (сломанная = 0) + перки + бафф защиты брони */
function armorValueOf(actor) {
  return bestWornArmorValue(actor)
    + (Number(actor?.system?._perkBonuses?.Armor ?? 0) || 0)
    + (Number(getActorArmorDefenseBonus(actor)) || 0);
}

export async function gmApplyExtraImpact({ tokenId = "", sceneId = "", actorId = "", mode, amount = 0, armor = "", key = "", messageId = "", source = "" } = {}) {
  const token = resolveToken(tokenId, sceneId);
  const actor = token?.actor ?? game.actors?.get?.(actorId);
  if (!actor) return;
  const m = normalizeImpactMode(mode);
  const n = Math.max(0, toInt(amount, 0));
  if (!n || m === "durability") return;

  // Защита от повторного применения: ключ «токен-номер воздействия» на сообщении с кнопкой
  const msg = messageId ? game.messages?.get?.(messageId) : null;
  const applied = msg?.getFlag?.(FLAG_SCOPE, FLAG_KEY) ?? {};
  if (key && applied[key]) return;
  if (msg && key) await msg.setFlag(FLAG_SCOPE, FLAG_KEY, { ...applied, [key]: true });

  const name = token?.name ?? actor.name;
  const isNpc = String(actor.type ?? "").trim().toLowerCase() === "npc";
  const from = source ? ` (${esc(source)})` : "";

  if (isStressImpactMode(m)) {
    await gmApplyStressImpact({ token, actor, amount: n, mode: m, postChat: !isNpc });
    return;
  }

  const hp = actor.system?.Health ?? {};
  const cur = Number(hp.value ?? 0) || 0;
  const max = Number(hp.max ?? 0) || 0;

  if (m === "heal") {
    const next = max > 0 ? Math.min(max, cur + n) : cur + n;
    await actor.update({ "system.Health.value": next });
    scrolling(token, `+${Math.max(0, next - cur)}`, "#7dff9a");
    if (!isNpc) {
      await ChatMessage.create({
        speaker: ChatMessage.getSpeaker({ actor }),
        content: `<p><strong>${esc(name)}</strong> получает доп. лечение${from}: <strong>${n}</strong>.</p>`,
        style: CONST.CHAT_MESSAGE_STYLES.OTHER
      });
    }
    return;
  }

  const armorValue = armor === "pierce" ? 0 : armorValueOf(actor);
  const dealt = Math.max(0, n - armorValue);
  await actor.update({ "system.Health.value": Math.max(0, cur - dealt) });
  scrolling(token, `-${dealt}`, "#ff6b6b");
  if (!isNpc) {
    await ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ actor }),
      content: `<p><strong>${esc(name)}</strong> получает доп. урон${from}: <strong>${dealt}</strong>${armor === "pierce" ? " (сквозь броню)" : ` (броня ${armorValue})`}.</p>`,
      style: CONST.CHAT_MESSAGE_STYLES.OTHER
    });
  }
}

/* -------------------------------------------------------------------------- */
/*  Регистрация                                                                */
/* -------------------------------------------------------------------------- */

/** Гасим уже применённые кнопки при каждой отрисовке сообщения */
function onRenderChatMessage(message, html) {
  const applied = message?.getFlag?.(FLAG_SCOPE, FLAG_KEY);
  if (!applied || typeof applied !== "object") return;
  const root = html instanceof HTMLElement ? html : html?.[0];
  if (!root) return;
  for (const btn of root.querySelectorAll(".order-impact-extra-apply[data-key]")) {
    if (applied[btn.dataset.key]) {
      btn.disabled = true;
      btn.classList.add("is-applied");
    }
  }
}

/** init: делегированный клик и отметка применённых кнопок */
export function registerOrderExtraImpacts() {
  $(document)
    .off("click.order-impact-extra")
    .on("click.order-impact-extra", ".order-impact-extra-apply", onExtraImpactClick);
  Hooks.on("renderChatMessageHTML", onRenderChatMessage);
}

/** ready: обработчик запроса игрока на стороне GM */
export function registerOrderExtraImpactsBus() {
  registerGMHandler(BUS, async (payload) => {
    if (payload?.type !== REQUEST_TYPE) return;
    if (!game.user.isGM) return;
    await gmApplyExtraImpact(payload);
  });
}
