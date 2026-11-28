/* =========================================================================
   ОПБСАН · Уменьшение прочности
   Кнопка в карточке атаки → окно со всем, что экипировано у цели (броня, оружие
   ближнего и дальнего боя) → «Потерять прочность». Предметы чужого актора меняет
   GM: запрос идёт по шине itemBus (module/core/socket.js).

   Кнопку рисует renderDurabilityButton(...) — её используют дальний бой (ЭМП
   «Разбивающий» и «Портящий» выстрел) и навыки/заклинания с воздействием
   «Уменьшение прочности». Окно — обычный Dialog V1: скин «Арсенал II»
   (module/ui/OrderUiSkin.js) оформляет его сам.
   ========================================================================= */

import { registerGMHandler, sendToGM } from "../core/socket.js";
import {
  DURABLE_TYPES, DURABLE_TYPE_LABELS, isDurableItem, getDurability, listEquippedDurables,
  computeDurabilityLoss, durabilityUpdatePatch, armorPotentialOf
} from "../core/durability.js";
import OrderSfx from "../ui/OrderSfx.js";

const BUS = "itemBus";
const REQUEST = "APPLY_DURABILITY_LOSS";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const sfx = (name) => { try { OrderSfx.play(name); } catch (e) { /* звук не ломает окно */ } };
const toInt = (v, d = 0) => { const n = Math.trunc(Number(v)); return Number.isFinite(n) ? n : d; };

/* -------------------------------------------------------------------------- */
/*  Кнопка в чате                                                             */
/* -------------------------------------------------------------------------- */

/**
 * Кнопка «Уменьшить прочность» для карточки атаки.
 * @param {object} o
 * @param {string} o.targetTokenId      токен цели (жертвы атаки)
 * @param {string} [o.targetActorId]    актор цели (запасной путь, если токена нет на сцене)
 * @param {string} [o.attackerActorId]  кто атакует: его владелец тоже может открыть окно
 * @param {number} [o.amount=1]         сколько прочности снять по умолчанию
 * @param {string[]} [o.preselect]      какие типы отметить сразу (по умолчанию — броня)
 * @param {string} [o.source]           подпись источника для отчёта («Разбивающий выстрел»)
 * @param {string} [o.label]            текст кнопки
 * @param {boolean} [o.icon=false]      компактная кнопка-значок (строки целей в карточках по области)
 */
export function renderDurabilityButton({
  targetTokenId, targetActorId = "", attackerActorId = "", amount = 1,
  preselect = ["Armor"], source = "", label = "", icon = false, disabled = false
} = {}) {
  const n = Math.max(0, toInt(amount, 1));
  const text = label || `Уменьшить прочность (−${n})`;
  const attrs = [
    `data-token-id="${esc(targetTokenId)}"`,
    `data-actor-id="${esc(targetActorId)}"`,
    `data-attacker-actor-id="${esc(attackerActorId)}"`,
    `data-amount="${n}"`,
    `data-preselect="${esc((preselect ?? []).join(",") || "-")}"`,
    `data-source="${esc(source)}"`
  ].join(" ");
  if (icon) {
    return `<button type="button" class="order-durability-open order-aoe-btn" ${attrs} title="${esc(text)}" aria-label="${esc(text)}"${disabled ? " disabled" : ""}><i class="fas fa-hammer" aria-hidden="true"></i></button>`;
  }
  return `<button type="button" class="order-durability-open" ${attrs}${disabled ? " disabled" : ""}><i class="fas fa-hammer" aria-hidden="true"></i> ${esc(text)}</button>`;
}

function resolveTargetToken(tokenId, sceneId = null) {
  if (!tokenId) return null;
  const onCanvas = canvas?.tokens?.get?.(tokenId);
  if (onCanvas) return onCanvas;
  const scene = sceneId ? game.scenes?.get?.(sceneId) : null;
  return scene?.tokens?.get?.(tokenId) ?? null;
}

const actorOfToken = (t) => t?.actor ?? t?.document?.actor ?? null;
const nameOfToken = (t, actor) => t?.name ?? t?.document?.name ?? actor?.name ?? "Цель";

async function onDurabilityButtonClick(event) {
  event.preventDefault();
  const btn = event.currentTarget;
  const tokenId = String(btn.dataset.tokenId || "");
  const token = resolveTargetToken(tokenId);
  const actor = actorOfToken(token) ?? game.actors?.get?.(String(btn.dataset.actorId || ""));
  if (!actor) return ui.notifications.warn("Цель не найдена на текущей сцене.");

  const attacker = game.actors?.get?.(String(btn.dataset.attackerActorId || ""));
  if (!(game.user.isGM || attacker?.isOwner || actor.isOwner)) {
    return ui.notifications.warn("Снимать прочность может GM или владелец атакующего.");
  }

  // "-" = явно ничего не отмечать (например, «Портящий выстрел»: модуль выбирают руками)
  const rawPre = String(btn.dataset.preselect ?? "");
  const preselect = rawPre === "-" ? [] : rawPre.split(",").map((s) => s.trim()).filter(Boolean);
  openDurabilityLossDialog({
    actor,
    token,
    amount: toInt(btn.dataset.amount, 1),
    preselect: rawPre === "-" ? [] : (preselect.length ? preselect : ["Armor"]),
    source: String(btn.dataset.source || "")
  });
}

/* -------------------------------------------------------------------------- */
/*  Окно                                                                       */
/* -------------------------------------------------------------------------- */

function rowState(item, amount) {
  const d = getDurability(item.system);
  const r = computeDurabilityLoss(item.system, amount);
  return { d, r };
}

function renderRow(item, { amount, checked }, i) {
  const { d, r } = rowState(item, amount);
  const untracked = !d.tracked;
  const broken = d.broken;
  const locked = untracked || broken;
  const typeLabel = DURABLE_TYPE_LABELS[item.type] ?? item.type;
  const extra = item.type === "Armor" ? ` · броня ${Number(item.system?.Deffensepotential ?? 0) || 0}` : "";
  const status = untracked ? "прочность не задана" : broken ? "сломано" : "";
  const was = d.max > 0 ? d.value / d.max : 0;
  const keep = d.max > 0 ? (!locked && checked ? r.after : d.value) / d.max : 0;
  const nameId = `order-dur-name-${item.id}`;
  return `
    <div class="order-dur-row${locked ? " is-locked" : ""}${!locked && checked && r.broke ? " is-breaking" : ""}" data-item-id="${esc(item.id)}" data-type="${esc(item.type)}" style="--i:${i}">
      <label class="order-dur-label">
        <input type="checkbox" class="order-dur-pick" aria-labelledby="${nameId}" ${!locked && checked ? "checked" : ""} ${locked ? "disabled" : ""}>
        <img class="order-dur-img" src="${esc(item.img)}" alt="">
        <span class="order-dur-main">
          <span class="order-dur-name" id="${nameId}">${esc(item.name)}</span>
          <span class="order-dur-type">${esc(typeLabel)}${esc(extra)}${status ? ` · <em>${esc(status)}</em>` : ""}<span class="order-dur-warn"> · сломается</span></span>
          <span class="order-dur-bar" aria-hidden="true"><i class="order-dur-lose" style="--w:${was}"></i><i class="order-dur-keep" style="--k:${keep}"></i></span>
        </span>
      </label>
      <span class="order-dur-num" aria-live="polite">
        <span class="order-dur-before">${d.value}</span><span class="order-dur-arrow" aria-hidden="true">→</span><b class="order-dur-after">${!locked && checked ? r.after : d.value}</b><span class="order-dur-max">/${d.max}</span>
      </span>
      <span class="order-dur-amount-wrap">
        <span class="order-dur-minus" aria-hidden="true">−</span>
        <input type="number" class="order-dur-amount" min="0" step="1" value="${Math.max(0, toInt(amount))}" ${locked ? "disabled" : ""} aria-label="Сколько прочности потеряет ${esc(item.name)}">
      </span>
    </div>`;
}

function renderDialogContent({ actor, items, amount, preselect, source }) {
  const rows = items.map((it, i) => renderRow(it, { amount, checked: preselect.includes(it.type) }, i)).join("");
  const lead = source
    ? `<p class="order-dur-lead"><strong>${esc(source)}</strong>. Отметьте, что повреждается, и сколько прочности теряет каждый предмет.</p>`
    : `<p class="order-dur-lead">Отметьте, что повреждается, и сколько прочности теряет каждый предмет.</p>`;
  return `
    <div class="order-dur" data-actor-id="${esc(actor.id)}">
      ${lead}
      <div class="order-dur-list">
        ${rows || `<div class="order-mt-empty">У цели нет экипированной брони и оружия</div>`}
      </div>
      <p class="order-dur-hint">Когда прочность брони падает до 0, её показатель Брони тоже становится 0.</p>
    </div>`;
}

/** Пересчитать строку после правки галочки или числа */
function refreshRow(row, item) {
  const pick = row.querySelector(".order-dur-pick");
  const input = row.querySelector(".order-dur-amount");
  if (!pick || !input || pick.disabled) return;
  const amount = Math.max(0, toInt(input.value));
  const { d, r } = rowState(item, pick.checked ? amount : 0);
  row.querySelector(".order-dur-after").textContent = String(r.after);
  row.querySelector(".order-dur-keep")?.style.setProperty("--k", String(d.max > 0 ? r.after / d.max : 0));
  row.classList.toggle("is-breaking", pick.checked && r.broke);
  row.classList.toggle("is-picked", pick.checked && r.lost > 0);
}

function collectEntries(root, items) {
  const out = [];
  root.querySelectorAll(".order-dur-row").forEach((row) => {
    const pick = row.querySelector(".order-dur-pick");
    const input = row.querySelector(".order-dur-amount");
    if (!pick?.checked || pick.disabled) return;
    const amount = Math.max(0, toInt(input?.value));
    const item = items.find((i) => i.id === row.dataset.itemId);
    if (!item || amount <= 0) return;
    out.push({ itemId: item.id, amount });
  });
  return out;
}

/**
 * Открыть окно «Потерять прочность».
 * @param {object} o
 * @param {Actor} o.actor          жертва атаки
 * @param {Token} [o.token]        её токен (для всплывающего текста)
 * @param {number} [o.amount=1]    сколько снимать по умолчанию
 * @param {string[]} [o.preselect] какие типы отметить сразу
 * @param {string} [o.source]      источник для подписи и отчёта
 */
export function openDurabilityLossDialog({ actor, token = null, amount = 1, preselect = ["Armor"], source = "" } = {}) {
  if (!actor) return null;
  const items = listEquippedDurables(actor);
  const targetName = nameOfToken(token, actor);
  const content = renderDialogContent({ actor, items, amount, preselect, source });

  const dlg = new Dialog({
    title: `Потерять прочность — ${targetName}`,
    content,
    buttons: {
      lose: {
        label: "Потерять прочность",
        callback: async (html) => {
          const root = html?.[0] ?? html;
          const entries = collectEntries(root, items);
          if (!entries.length) {
            ui.notifications.info("Ничего не выбрано: прочность не изменилась.");
            return;
          }
          const willBreak = entries.some((e) => computeDurabilityLoss(items.find((i) => i.id === e.itemId)?.system, e.amount).broke);
          sfx(willBreak ? "breakLow" : "dmgLow");
          await requestDurabilityLoss({
            tokenId: token?.id ?? token?.document?.id ?? "",
            sceneId: token?.document?.parent?.id ?? token?.scene?.id ?? canvas?.scene?.id ?? "",
            actorId: actor.id,
            entries,
            source
          });
        }
      },
      cancel: { label: "Отмена" }
    },
    default: "lose",
    render: (html) => {
      const root = html?.[0] ?? html;
      const box = root?.querySelector?.(".order-dur") ?? root;
      const app = box?.closest?.(".app");
      const loseBtn = app?.querySelector?.('.dialog-button[data-button="lose"]');
      const sync = () => {
        box.querySelectorAll(".order-dur-row").forEach((row) => {
          const item = items.find((i) => i.id === row.dataset.itemId);
          if (item) refreshRow(row, item);
        });
        if (loseBtn) loseBtn.disabled = collectEntries(box, items).length === 0;
      };
      box.addEventListener("change", sync);
      box.addEventListener("input", (ev) => {
        if (ev.target?.classList?.contains("order-dur-amount")) sync();
      });
      sync();
    }
  }, { classes: ["dialog", "order-dur-dialog"], width: 560 });
  dlg.render(true);
  return dlg;
}

/* -------------------------------------------------------------------------- */
/*  Применение                                                                 */
/* -------------------------------------------------------------------------- */

/** Снять прочность: GM — сразу, игрок — через GM (или сам, если цель его) */
export async function requestDurabilityLoss(payload) {
  const actor = game.actors?.get?.(payload.actorId);
  const token = resolveTargetToken(payload.tokenId, payload.sceneId);
  const target = actorOfToken(token) ?? actor;
  if (game.user.isGM || target?.isOwner) return gmApplyDurabilityLoss(payload);
  const sent = await sendToGM(BUS, { type: REQUEST, ...payload });
  if (!sent) ui.notifications.warn("Нет активного GM: прочность снять некому.");
  return null;
}

function showDurabilityText(token, results) {
  const obj = token?.object ?? token;
  const center = obj?.center;
  if (!center || typeof canvas?.interface?.createScrollingText !== "function") return;
  results.forEach((r, i) => {
    setTimeout(() => {
      canvas.interface.createScrollingText(center, `${r.name} −${r.lost}${r.broke ? " · сломано" : ""}`, {
        fontSize: 24,
        fill: r.broke ? "#ff2d46" : "#cfd6df",
        stroke: "#000000",
        strokeThickness: 4,
        jitter: 0.3,
        anchor: CONST.TEXT_ANCHOR_POINTS?.TOP ?? 1
      });
    }, i * 220);
  });
}

/** Исполняется у GM (или у владельца цели). entries: [{ itemId, amount }] */
export async function gmApplyDurabilityLoss({ tokenId = "", sceneId = "", actorId = "", entries = [], source = "" } = {}) {
  const token = resolveTargetToken(tokenId, sceneId);
  const actor = actorOfToken(token) ?? game.actors?.get?.(actorId);
  if (!actor) return null;

  const results = [];
  for (const e of Array.isArray(entries) ? entries : []) {
    const item = actor.items?.get?.(e?.itemId);
    if (!item || !isDurableItem(item)) continue;
    const r = computeDurabilityLoss(item.system, e.amount);
    if (r.lost <= 0) continue;
    const upd = { "system.Durability": r.after };
    if (!(toInt(item.system?.DurabilityMax) > 0)) upd["system.DurabilityMax"] = r.max;
    await item.update(upd);
    results.push({ name: item.name, type: item.type, armor: Number(item.system?.Deffensepotential ?? 0) || 0, ...r });
  }
  if (!results.length) return results;

  showDurabilityText(token, results);

  const name = nameOfToken(token, actor);
  const brokenArmor = results.filter((r) => r.broke && r.type === "Armor");
  const list = results.map((r) => `
    <li class="${r.broke ? "is-broken" : ""}">
      <span class="order-dur-report-name">${esc(r.name)}</span>
      <span class="order-dur-report-val">${r.before} → <b>${r.after}</b>/${r.max}</span>
      ${r.broke ? `<span class="order-dur-report-tag">сломано</span>` : ""}
    </li>`).join("");
  const note = brokenArmor.length
    ? `<p class="order-dur-report-note">${brokenArmor.map((r) => esc(r.name)).join(", ")}: показатель Брони теперь 0 (было ${brokenArmor.map((r) => r.armor).join(", ")}).</p>`
    : "";
  const isNpc = String(actor?.type ?? "").trim().toLowerCase() === "npc";
  await ChatMessage.create({
    speaker: ChatMessage.getSpeaker({ actor, token: token?.document ?? token }),
    content: `
      <div class="order-dur-report">
        <p><strong>${esc(name)}</strong> теряет прочность${source ? ` (${esc(source)})` : ""}</p>
        <ul class="order-dur-report-list">${list}</ul>
        ${note}
      </div>`,
    whisper: isNpc ? (game.users?.filter((u) => u.isGM).map((u) => u.id) ?? []) : [],
    style: CONST.CHAT_MESSAGE_STYLES.OTHER
  });
  return results;
}

/* -------------------------------------------------------------------------- */
/*  Хуки: максимум прочности запоминается сам                                  */
/* -------------------------------------------------------------------------- */

/* Правка приходит вложенной ({ system: { Durability } }) или плоской ("system.Durability");
   старые листы шлют префикс data. — читаем все варианты и пишем поправку в том же виде. */
const CHANGE_ROOTS = ["system", "data"];

function readChange(changes, key) {
  for (const root of CHANGE_ROOTS) {
    const flat = changes?.[`${root}.${key}`];
    if (flat !== undefined) return { value: flat, path: `${root}.${key}`, flat: true };
    const nested = changes?.[root]?.[key];
    if (nested !== undefined) return { value: nested, path: `${root}.${key}`, flat: false };
  }
  return { value: undefined, path: `system.${key}`, flat: false };
}

function writeChange(changes, ref, key, value) {
  const path = ref.value !== undefined ? ref.path : `system.${key}`;
  if (ref.value !== undefined && ref.flat) changes[path] = value;
  else foundry.utils.setProperty(changes, path, value);
}

function onPreUpdateItem(item, changes) {
  if (!isDurableItem(item)) return;
  const dur = readChange(changes, "Durability");
  const max = readChange(changes, "DurabilityMax");
  if (dur.value === undefined && max.value === undefined) return;
  const patch = durabilityUpdatePatch(item._source?.system ?? item.system, { Durability: dur.value, DurabilityMax: max.value });
  if (!patch) return;
  if (patch.Durability !== undefined) writeChange(changes, dur, "Durability", patch.Durability);
  if (patch.DurabilityMax !== undefined) {
    // максимум пишем рядом с прочностью, если его самого в правке не было
    const ref = max.value !== undefined ? max : { ...dur, path: dur.path.replace(/Durability$/, "DurabilityMax") };
    writeChange(changes, ref, "DurabilityMax", patch.DurabilityMax);
  }
}

function onPreCreateItem(item, data) {
  if (!isDurableItem(item)) return;
  const sys = item._source?.system ?? item.system ?? {};
  const value = toInt(sys.Durability);
  if (value > 0 && !(toInt(sys.DurabilityMax) > 0)) item.updateSource({ "system.DurabilityMax": value });
}

/** init: кнопка в чате и хуки предметов */
export function registerOrderDurability() {
  // «5/5» на карточках снаряжения; без заданной прочности — тире
  Handlebars.registerHelper("orderDur", (sys) => {
    const d = getDurability(sys);
    if (!d.tracked) return "—";
    return new Handlebars.SafeString(`${d.value}<small>/${d.max}</small>`);
  });
  Handlebars.registerHelper("orderDurBroken", (sys) => getDurability(sys).broken);
  $(document)
    .off("click.order-durability-open")
    .on("click.order-durability-open", ".order-durability-open", onDurabilityButtonClick);
  Hooks.on("preUpdateItem", onPreUpdateItem);
  Hooks.on("preCreateItem", onPreCreateItem);
}

/** ready: GM исполняет запросы игроков */
export function registerOrderDurabilityBus() {
  registerGMHandler(BUS, async (payload) => {
    if (payload?.type !== REQUEST) return;
    await gmApplyDurabilityLoss(payload);
  });
}

export { DURABLE_TYPES, armorPotentialOf };
