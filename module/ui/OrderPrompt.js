/**
 * Order | Карточка запроса: короткий вопрос игроку (или ГМу за NPC) поверх сцены.
 *
 * Одна и та же карточка служит реакциям («Приговор», «Наказание» — combat/OrderOverwatch.js)
 * и запросам из Пульта ГМа («Сгруппироваться», «Тянуть душу» — mechanics/OrderHazards.js,
 * mechanics/OrderSoulTug.js). Карточки встают столбиком под лентой хода (#order-reactions),
 * стили — styles/order-reactions.css.
 */
import { OrderSfx } from "./OrderSfx.js";

const HOST_ID = "order-reactions";
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const sfx = (n) => { try { OrderSfx.play(n); } catch { /* звук не ломает запрос */ } };

function host() {
  let el = document.getElementById(HOST_ID);
  if (!el) {
    el = document.createElement("div");
    el.id = HOST_ID;
    el.className = "oth-surface order-reactions";
    el.setAttribute("role", "region");
    el.setAttribute("aria-label", "Запросы");
    document.body.appendChild(el);
  }
  return el;
}

/**
 * Показать карточку запроса.
 * @param {object} p
 * @param {string} [p.id]        ключ карточки: новая с тем же ключом заменяет старую
 * @param {string} p.title       заголовок («Условие сработало?», «Падение»)
 * @param {string} [p.who]       кто отвечает (имя бойца), справа от заголовка
 * @param {string} p.html        текст запроса, готовый HTML
 * @param {string} [p.note]      мелкая строка под текстом, готовый HTML
 * @param {"acc"|"red"} [p.tone] цвет полосы и главной кнопки
 * @param {number} [p.ms]        через сколько карточка уйдёт сама; 0 — ждёт ответа
 * @param {string} [p.sound]     звук появления из OrderSfx
 * @param {Array<{label: string, primary?: boolean, keep?: boolean, action?: (card: HTMLElement) => any}>} p.buttons
 *        keep — карточка не закрывается по нажатию (её закроет сам обработчик)
 * @param {() => void} [p.onTimeout]
 * @returns {{el: HTMLElement, close: () => void, setHtml: (html: string) => void, setNote: (html: string) => void}}
 */
export function promptCard(p) {
  const root = host();
  if (p.id) root.querySelector(`.orx-card[data-key="${CSS.escape(p.id)}"]`)?.remove();
  const ms = Math.max(0, Number(p.ms) || 0);
  const card = document.createElement("section");
  card.className = `orx-card is-${p.tone === "red" ? "punish" : "sentence"}`;
  if (p.id) card.dataset.key = p.id;
  card.setAttribute("role", "alertdialog");
  card.setAttribute("aria-label", p.title);
  card.innerHTML = `<div class="orx-h"><span>${esc(p.title)}</span>${p.who ? `<em>${esc(p.who)}</em>` : ""}</div>`
    + `<p class="orx-t">${p.html ?? ""}</p>`
    + `<p class="orx-n"${p.note ? "" : " hidden"}>${p.note ?? ""}</p>`
    + `<div class="orx-b">${(p.buttons ?? []).map((b, i) => `<button type="button" class="${b.primary ? "orx-go" : "orx-no"}" data-i="${i}">${esc(b.label)}</button>`).join("")}</div>`
    + (ms ? `<i class="orx-timer" aria-hidden="true" style="animation-duration:${ms}ms"></i>` : "");

  let timer = 0;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    card.classList.add("is-out");
    setTimeout(() => card.remove(), 200);
  };
  if (ms) timer = setTimeout(() => { close(); try { p.onTimeout?.(); } catch (err) { console.warn("Order | prompt | timeout", err); } }, ms);

  card.addEventListener("click", async (ev) => {
    const btn = ev.target.closest?.("button[data-i]");
    if (!btn || btn.disabled) return;
    const b = (p.buttons ?? [])[Number(btn.dataset.i)];
    if (!b) return;
    if (!b.keep) close();
    else if (!b.primary) sfx("dialogOut");
    try { await b.action?.(card); } catch (err) { console.error("Order | prompt | action failed", err); }
  });

  root.appendChild(card);
  sfx(p.sound ?? "attackAlarm");
  card.querySelector(".orx-go")?.focus({ preventScroll: true });
  return {
    el: card,
    close,
    setHtml: (html) => { const t = card.querySelector(".orx-t"); if (t) t.innerHTML = html; },
    setNote: (html) => { const n = card.querySelector(".orx-n"); if (n) { n.innerHTML = html; n.hidden = !html; } }
  };
}

/** Закрыть карточку по ключу (например, запрос отменён с другой стороны). */
export function closePrompt(id) {
  const card = document.getElementById(HOST_ID)?.querySelector(`.orx-card[data-key="${CSS.escape(id)}"]`);
  if (!card) return;
  card.classList.add("is-out");
  setTimeout(() => card.remove(), 200);
}
