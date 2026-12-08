/* =========================================================================
   Order | Режим социалки: окно мастера «Карточки».
   Две вкладки:
   - «Карты»: список карт, добавление (картинка или папка со слоями), данные карты, привязка к актёру,
     зоны со сведениями, показ игрокам;
   - «Справочник»: все записи сведений в одном месте.
   Текст зоны по умолчанию пишется в справочник под ключом зоны (фракция, ранг, должность, слово),
   поэтому одна запись работает на всех картах с тем же ключом.
   Окно видит только мастер. Это обычная вёрстка поверх стола, без окон Foundry.
   ========================================================================= */

import * as C from "./store.js";
import * as SYS from "../system.js";
import { zoneRects } from "./viewer.js";

let root = null;
const M = { tab: "cards", cardId: null, zoneId: null, draft: null, factKey: null, fdraft: null, fnew: { type: "note", value: "" }, search: "", confirm: null, draw: null, back: null, status: "" };

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const $ = (sel) => root?.querySelector(sel);
const note = (text, bad = false) => (bad ? ui.notifications.warn(text) : ui.notifications.info(text));
const TIERS = { flat: "Обычная", pop: "Объёмная: персонаж", foe: "Объёмная: противник" };
const KINDS = { npc: "Карта героя", villain: "Карта противника", none: "Без шаблона" };
const canvasOf = (c) => (c.kind === "none" && !c.base ? c.size ?? [2062, 2803] : [2062, 2803]);

export const isOpen = () => !!root;

/* ---------- открытие и закрытие ---------- */
export async function open(opts = {}) {
  if (!game.user.isGM) return;
  if (opts.cardId) { M.tab = "cards"; M.cardId = opts.cardId; M.zoneId = null; M.draft = null; }
  if (root) { render(); return; }
  M.back = document.activeElement;
  root = document.createElement("div");
  root.className = "ocm";
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-modal", "true");
  root.setAttribute("aria-label", "Карточки");
  root.tabIndex = -1;
  document.body.appendChild(root);
  root.addEventListener("click", onClick);
  root.addEventListener("change", onChange);
  root.addEventListener("input", onInput);
  root.addEventListener("keydown", onKey);
  root.addEventListener("pointerdown", onDown);
  document.addEventListener("keydown", onDocKey, true);
  C.bind({ onChange: () => { if (root) render(); } });
  render();
  root.focus({ preventScroll: true });
  /* первый запуск: примеры записей и встроенные карты */
  try {
    const seeded = await C.seedFacts();
    if (!C.cardList().length) { const r = await C.scan(); if (r.added) note(`Карт найдено: ${r.added}.`); }
    if (seeded) render();
  } catch (e) { console.warn("order-social | карточки: первый запуск", e); }
}
export function close() {
  if (!root) return;
  document.removeEventListener("keydown", onDocKey, true);
  root.remove(); root = null;
  M.draft = null; M.fdraft = null; M.confirm = null; M.draw = null;
  M.back?.focus?.({ preventScroll: true });
}

/* ---------- вёрстка ---------- */
function render() {
  if (!root) return;
  const list = C.cardList();
  if (M.cardId && !C.card(M.cardId)) { M.cardId = null; M.zoneId = null; M.draft = null; }
  if (!M.cardId && list.length) M.cardId = list[0].id;
  /* перерисовка не должна сбивать набор текста: запоминаем поле и место курсора */
  const act = document.activeElement, fk = root.contains(act) ? act.dataset?.fk : null;
  const sel = fk && "selectionStart" in act ? [act.selectionStart, act.selectionEnd] : null;
  const scroll = [$(".ocm-list")?.scrollTop ?? 0, $(".ocm-form")?.scrollTop ?? 0];
  const nFacts = Object.keys(C.facts()).length;
  root.innerHTML = `<div class="ocm-win">
    <header class="ocm-head">
      <h2>Карточки</h2>
      <div class="ocm-tabs" role="tablist">
        <button type="button" role="tab" aria-selected="${M.tab === "cards"}" data-act="tab" data-v="cards">Карты · ${list.length}</button>
        <button type="button" role="tab" aria-selected="${M.tab === "facts"}" data-act="tab" data-v="facts">Справочник сведений · ${nFacts}</button>
      </div>
      <button type="button" class="ocm-x" data-act="close" aria-label="Закрыть окно">Закрыть</button>
    </header>
    <div class="ocm-body" data-tab="${M.tab}">${M.tab === "cards" ? cardsTab(list) : factsTab()}</div>
  </div>`;
  const l = $(".ocm-list"), f = $(".ocm-form");
  if (l) l.scrollTop = scroll[0];
  if (f) f.scrollTop = scroll[1];
  if (fk) {
    const again = root.querySelector(`[data-fk="${CSS.escape(fk)}"]`);
    if (again) { again.focus({ preventScroll: true }); if (sel) { try { again.setSelectionRange(sel[0], sel[1]); } catch { /* поле без выделения */ } } }
  }
  /* кнопку, на которой стоял фокус, перерисовка могла убрать: фокус остаётся в окне */
  if (!root.contains(document.activeElement) && !C.isOpen()) root.focus({ preventScroll: true });
}

function cardsTab(list) {
  const c = M.cardId ? C.card(M.cardId) : null;
  const items = list.map((x) => {
    const sub = [TIERS[x.tier] ?? "", x.data?.faction ? C.factionName(x.data.faction) : ""].filter(Boolean).join(" · ");
    return `<li><button type="button" class="ocm-item" aria-current="${x.id === M.cardId}" data-act="card" data-v="${esc(x.id)}">
      <img src="${esc(C.thumbOf(x))}" alt="" loading="lazy"><span><b>${esc(x.title)}</b><small>${esc(sub)}</small></span></button></li>`;
  }).join("");
  return `<aside class="ocm-side">
      <div class="ocm-add">
        <button type="button" class="ocm-btn" data-act="addImage">Добавить картинку</button>
        <button type="button" class="ocm-btn" data-act="addPack">Добавить папку со слоями</button>
        <button type="button" class="ocm-btn ocm-btn--ghost" data-act="scan">Найти новые карты</button>
        <p class="ocm-status" role="status">${esc(M.status)}</p>
      </div>
      <ul class="ocm-list">${items || `<li class="ocm-empty">Карт пока нет. Добавьте картинку готовой карты или папку со слоями.</li>`}</ul>
    </aside>
    ${c ? cardPane(c) : `<section class="ocm-main ocm-main--empty"><p>Выберите карту слева или добавьте новую.</p></section>`}`;
}

function zoneState(z, map) { return z.off ? "off" : C.factFor(z, map) ? "has" : "none"; }
const STATE_TEXT = { has: "есть сведения", none: "пусто", off: "не показывается" };

function cardPane(c) {
  const zones = C.zonesOf(c), map = C.facts();
  if (M.zoneId && !zones.some((z) => z.id === M.zoneId)) { M.zoneId = null; M.draft = null; }
  const [cw, ch] = canvasOf(c);
  const boxes = zones.flatMap((z) => (z.box ? [z.box] : zoneRects(z.zone, c.terms ?? [])).map((b) =>
    `<button type="button" class="ocm-zone" data-state="${zoneState(z, map)}" aria-pressed="${z.id === M.zoneId}" data-act="zone" data-v="${esc(z.id)}" aria-label="${esc(z.label)}: ${STATE_TEXT[zoneState(z, map)]}"
      style="left:${b[0] / cw * 100}%;top:${b[1] / ch * 100}%;width:${(b[2] - b[0]) / cw * 100}%;height:${(b[3] - b[1]) / ch * 100}%"></button>`)).join("");
  const linked = SYS.npcActors().filter((a) => (a.getFlag?.("order-social", "card") ?? a.flags?.["order-social"]?.card) === c.id);
  const byName = SYS.npcActors().filter((a) => !linked.includes(a) && C.cardOfActor(a)?.id === c.id);
  const facOpts = (cur) => `<option value="">Нет</option>${Object.keys(C.FACTIONS).map((k) => `<option value="${k}"${cur === k ? " selected" : ""}>${esc(C.factionName(k))}</option>`).join("")}${cur && !C.FACTIONS[cur] ? `<option value="${esc(cur)}" selected>${esc(cur)}</option>` : ""}`;
  const data = c.kind === "npc" ? `
      <label class="ocm-f"><span>Должность</span><input type="text" data-f="data.role" data-fk="d-role" value="${esc(c.data?.role)}"></label>
      <label class="ocm-f"><span>Фракция</span><select data-f="data.faction" data-fk="d-fac">${facOpts(c.data?.faction)}</select></label>
      <label class="ocm-f ocm-f--s"><span>Ранг</span><input type="text" data-f="data.rank" data-fk="d-rank" value="${esc(c.data?.rank)}"></label>`
    : c.kind === "villain" ? `<label class="ocm-f"><span>Организация</span><select data-f="data.org" data-fk="d-org">${facOpts(c.data?.org)}</select></label>` : "";
  return `<section class="ocm-main">
    <div class="ocm-prev">
      <div class="ocm-canvas" id="ocm-canvas" style="aspect-ratio:${cw} / ${ch}"><img src="${esc(C.thumbOf(c))}" alt="" draggable="false">${boxes}<i class="ocm-draw" hidden></i></div>
      <p class="ocm-tip">Зона на карте — это место, где у игрока появится подсказка. Свою зону можно нарисовать: зажмите кнопку мыши на карте и потяните.</p>
    </div>
    <div class="ocm-form">
      <div class="ocm-row">
        <label class="ocm-f ocm-f--w"><span>Название</span><input type="text" data-f="title" data-fk="c-title" value="${esc(c.title)}"></label>
        <label class="ocm-f"><span>Вид показа</span><select data-f="tier" data-fk="c-tier">${Object.entries(TIERS).filter(([k]) => k === "flat" || c.mode === "pop").map(([k, v]) => `<option value="${k}"${c.tier === k ? " selected" : ""}>${v}</option>`).join("")}</select></label>
        <label class="ocm-f ocm-f--s"><span>Цвет</span><input type="color" data-f="accent" data-fk="c-accent" value="${esc(String(c.accent || "#41f7ff").slice(0, 7))}"></label>
      </div>
      <div class="ocm-row">
        <label class="ocm-f"><span>Шаблон зон</span><select data-f="kind" data-fk="c-kind"${c.base ? " disabled" : ""}>${Object.entries(KINDS).map(([k, v]) => `<option value="${k}"${c.kind === k ? " selected" : ""}>${v}</option>`).join("")}</select></label>
        ${data}
      </div>
      <div class="ocm-row ocm-row--actors">
        <span class="ocm-k">Актёр</span>
        ${linked.map((a) => `<span class="ocm-chip">${esc(a.name)}<button type="button" data-act="unlink" data-v="${a.id}" aria-label="Отвязать: ${esc(a.name)}">×</button></span>`).join("")}
        ${byName.map((a) => `<span class="ocm-chip ocm-chip--auto" title="Привязана сама: имя актёра совпадает с названием карты">${esc(a.name)} · по имени</span>`).join("")}
        <select data-f="link" data-fk="c-link" aria-label="Привязать к актёру"><option value="">Привязать к актёру…</option>${SYS.npcActors().filter((a) => !linked.includes(a)).map((a) => `<option value="${a.id}">${esc(a.name)}</option>`).join("")}</select>
      </div>

      <h3 class="ocm-h">Сведения</h3>
      <div class="ocm-zones" role="tablist" aria-label="Зоны карты">${zones.length ? zones.map((z) => `<button type="button" class="ocm-zchip" role="tab" aria-selected="${z.id === M.zoneId}" data-state="${zoneState(z, map)}" data-act="zone" data-v="${esc(z.id)}"><i></i>${esc(z.label)}</button>`).join("")
        : `<p class="ocm-note">У этой карты нет зон из шаблона. Нарисуйте свою зону на картинке слева.</p>`}</div>
      ${M.zoneId ? zoneEditor(c, zones.find((z) => z.id === M.zoneId), map) : zones.length ? `<p class="ocm-note">Выберите зону: здесь или на картинке. Зелёная точка — сведения есть, серая — пусто.</p>` : ""}

      <div class="ocm-foot">
        <button type="button" class="ocm-btn" data-act="preview">Посмотреть</button>
        <button type="button" class="ocm-btn ocm-btn--go" data-act="show">Показать игрокам</button>
        <button type="button" class="ocm-btn ocm-btn--ghost ocm-btn--end" data-act="delCard">${M.confirm === "card" ? "Точно удалить?" : "Удалить карту"}</button>
      </div>
    </div>
  </section>`;
}

/* черновик полей зоны: откуда текст и сам текст */
function draftFor(z, map, source) {
  const key = C.zoneKey(z);
  const src = source ?? (z.own ? "own" : key ? `key:${key}` : "own");
  const from = src === "own" ? z.own : src.startsWith("key:") ? map[src.slice(4)] : null;
  return { id: z.id, source: src, kicker: from?.kicker ?? z.kicker ?? "", title: from?.title ?? (src === "new" ? "" : z.defTitle ?? ""), body: from?.body ?? "", src: from?.src ?? "" };
}
function zoneEditor(c, z, map) {
  if (!z) return "";
  if (!M.draft || M.draft.id !== z.id) M.draft = draftFor(z, map);
  const d = M.draft, keys = Object.keys(map).sort((a, b) => C.keyLabel(a).localeCompare(C.keyLabel(b), "ru"));
  const opt = (v, label) => `<option value="${esc(v)}"${d.source === v ? " selected" : ""}>${esc(label)}</option>`;
  const curKey = d.source.startsWith("key:") ? d.source.slice(4) : null;
  const others = curKey ? C.factUsage(curKey).filter((t) => t !== c.title) : [];
  const where = d.source === "own" ? "Текст останется только на этой карте."
    : d.source === "new" ? "После сохранения текст попадёт в справочник как заметка, и его можно будет поставить на другие карты."
    : others.length ? `Эта запись стоит ещё на ${others.length} ${others.length === 1 ? "карте" : "картах"}: ${others.slice(0, 4).map(esc).join(", ")}${others.length > 4 ? "…" : ""}. Правка изменит текст и там.`
    : "Запись общая: когда появится другая карта с тем же ключом, текст встанет на неё сам.";
  return `<div class="ocm-zed" data-off="${!!z.off}">
    <label class="ocm-f ocm-f--w"><span>Откуда текст</span><select data-f="z.source" data-fk="z-source">
      <optgroup label="Справочник: общая запись">
        ${z.defKey ? opt(`key:${z.defKey}`, `${C.keyLabel(z.defKey)} (по умолчанию)`) : ""}
        ${keys.filter((k) => k !== z.defKey).map((k) => opt(`key:${k}`, C.keyLabel(k))).join("")}
        ${opt("new", "Новая заметка в справочнике")}
      </optgroup>
      ${opt("own", "Только для этой карты")}
    </select></label>
    <div class="ocm-row">
      <label class="ocm-f"><span>Что это</span><input type="text" data-f="z.kicker" data-fk="z-kicker" value="${esc(d.kicker)}" placeholder="Например: Фракция"></label>
      <label class="ocm-f ocm-f--w"><span>Заголовок</span><input type="text" data-f="z.title" data-fk="z-title" value="${esc(d.title)}"></label>
    </div>
    <label class="ocm-f ocm-f--w"><span>Текст для игроков</span><textarea rows="4" data-f="z.body" data-fk="z-body">${esc(d.body)}</textarea></label>
    <label class="ocm-f ocm-f--w"><span>Источник, если нужен</span><input type="text" data-f="z.src" data-fk="z-src" value="${esc(d.src)}" placeholder="Например: Рулбук, стр. 110"></label>
    <p class="ocm-note">${where}</p>
    <div class="ocm-foot ocm-foot--in">
      <button type="button" class="ocm-btn ocm-btn--go" data-act="zSave">Сохранить сведения</button>
      <button type="button" class="ocm-btn ocm-btn--ghost" data-act="zOff">${z.off ? "Показывать зону" : "Не показывать зону"}</button>
      ${z.custom ? `<button type="button" class="ocm-btn ocm-btn--ghost ocm-btn--end" data-act="zDel">Удалить зону</button>` : ""}
    </div>
  </div>`;
}

function factsTab() {
  const map = C.facts(), q = M.search.trim().toLowerCase();
  const keys = Object.keys(map).sort((a, b) => C.keyLabel(a).localeCompare(C.keyLabel(b), "ru"))
    .filter((k) => !q || `${C.keyLabel(k)} ${map[k].title} ${map[k].body}`.toLowerCase().includes(q));
  if (M.factKey && !map[M.factKey]) { M.factKey = null; M.fdraft = null; }
  const cur = M.factKey;
  if (cur && (!M.fdraft || M.fdraft.key !== cur)) M.fdraft = { key: cur, ...map[cur] };
  const used = cur ? C.factUsage(cur) : [];
  const valueField = ["faction", "org"].includes(M.fnew.type)
    ? `<select data-f="fnew.value" data-fk="fn-value" aria-label="Фракция или организация"><option value="">Выбрать…</option>${Object.keys(C.FACTIONS).map((k) => `<option value="${k}"${M.fnew.value === k ? " selected" : ""}>${esc(C.factionName(k))}</option>`).join("")}</select>`
    : `<input type="text" data-f="fnew.value" data-fk="fn-value" value="${esc(M.fnew.value)}" placeholder="${M.fnew.type === "rank" ? "Например: 12" : "Название"}" aria-label="К чему относится запись">`;
  return `<aside class="ocm-side">
      <div class="ocm-add"><input type="search" class="ocm-search" data-f="search" data-fk="f-search" value="${esc(M.search)}" placeholder="Поиск по справочнику" aria-label="Поиск по справочнику"></div>
      <ul class="ocm-list">${keys.map((k) => `<li><button type="button" class="ocm-item ocm-item--fact" aria-current="${k === cur}" data-act="fact" data-v="${esc(k)}"><span><b>${esc(map[k].title || C.keyLabel(k))}</b><small>${esc(C.keyLabel(k))}</small></span><em>${C.factUsage(k).length}</em></button></li>`).join("")
        || `<li class="ocm-empty">${q ? "Ничего не найдено." : "Справочник пуст."}</li>`}</ul>
    </aside>
    <section class="ocm-main ocm-main--facts">
      <div class="ocm-form">
        <h3 class="ocm-h">Новая запись</h3>
        <div class="ocm-row">
          <label class="ocm-f"><span>О чём запись</span><select data-f="fnew.type" data-fk="fn-type">${Object.entries(C.KEY_TYPES).map(([k, v]) => `<option value="${k}"${M.fnew.type === k ? " selected" : ""}>${v}</option>`).join("")}</select></label>
          <label class="ocm-f ocm-f--w"><span>К чему относится</span>${valueField}</label>
          <button type="button" class="ocm-btn" data-act="fAdd">Создать</button>
        </div>
        <p class="ocm-note">Запись «Фракция: Альфа» сама встаёт на знак фракции у всех карт Альфы, «Ранг: 12» — на медальон всех карт с рангом 12, «Слово» — на выделенное слово в описании противника.</p>
        ${cur ? `<h3 class="ocm-h">${esc(C.keyLabel(cur))}</h3>
          <div class="ocm-row">
            <label class="ocm-f"><span>Что это</span><input type="text" data-f="f.kicker" data-fk="f-kicker" value="${esc(M.fdraft.kicker)}"></label>
            <label class="ocm-f ocm-f--w"><span>Заголовок</span><input type="text" data-f="f.title" data-fk="f-title" value="${esc(M.fdraft.title)}"></label>
          </div>
          <label class="ocm-f ocm-f--w"><span>Текст для игроков</span><textarea rows="6" data-f="f.body" data-fk="f-body">${esc(M.fdraft.body)}</textarea></label>
          <label class="ocm-f ocm-f--w"><span>Источник, если нужен</span><input type="text" data-f="f.src" data-fk="f-src" value="${esc(M.fdraft.src)}"></label>
          <p class="ocm-note">${used.length ? `Стоит на картах: ${used.map(esc).join(", ")}.` : "Пока не стоит ни на одной карте."}</p>
          <div class="ocm-foot ocm-foot--in">
            <button type="button" class="ocm-btn ocm-btn--go" data-act="fSave">Сохранить запись</button>
            <button type="button" class="ocm-btn ocm-btn--ghost ocm-btn--end" data-act="fDel">${M.confirm === "fact" ? "Точно удалить?" : "Удалить запись"}</button>
          </div>` : `<p class="ocm-note">Выберите запись слева, чтобы поправить текст.</p>`}
      </div>
    </section>`;
}

/* ---------- действия ---------- */
const cur = () => (M.cardId ? C.card(M.cardId) : null);
async function patchCard(fn) { const c = cur(); if (!c) return; fn(c); await C.saveCard(c); }
function pick(type, callback) {
  const FP = foundry.applications?.apps?.FilePicker?.implementation ?? globalThis.FilePicker;
  if (!FP) return note("Не удалось открыть выбор файла.", true);
  new FP({ type, current: "", callback }).browse();
}
function confirmOnce(kind) {
  if (M.confirm === kind) { M.confirm = null; return true; }
  M.confirm = kind; render();
  setTimeout(() => { if (M.confirm === kind) { M.confirm = null; render(); } }, 3500);
  return false;
}

const ACTS = {
  close,
  tab(el) { M.tab = el.dataset.v; M.confirm = null; render(); },
  card(el) { M.cardId = el.dataset.v; M.zoneId = null; M.draft = null; M.confirm = null; render(); },
  zone(el) { M.zoneId = M.zoneId === el.dataset.v ? null : el.dataset.v; M.draft = null; render(); },
  addImage() { pick("image", async (path) => { try { const c = await C.addImage(path); M.cardId = c.id; M.zoneId = null; M.draft = null; M.status = `Добавлена карта «${c.title}».`; render(); } catch (e) { M.status = e.message; render(); } }); },
  addPack() { pick("folder", async (path) => { try { const c = await C.addPack(path); M.cardId = c.id; M.zoneId = null; M.draft = null; M.status = `Добавлена карта «${c.title}».`; render(); } catch (e) { M.status = e.message; render(); } }); },
  /* ответ пишется прямо под кнопками: что проверено, сколько добавлено, какой папки нет */
  async scan() {
    M.status = "Ищу карты…"; render();
    try {
      const r = await C.scan();
      const missing = r.checked.filter((x) => !x.found && !x.root.startsWith("modules/")).map((x) => x.root);
      M.status = [
        r.added ? `Добавлено карт: ${r.added}.` : "Новых карт нет.",
        `Проверено: ${r.checked.map((x) => (x.found ? `${x.root} (папок: ${x.dirs})` : `${x.root} (нет такой папки)`)).join(", ")}.`,
        missing.length ? `Создайте папку ${missing.join(", ")} в данных Foundry и положите в неё папки карт.` : "",
        r.problems.length ? r.problems.join(" ") : ""
      ].filter(Boolean).join(" ");
    } catch (e) { M.status = e.message; }
    render();
  },
  preview(el) { const c = cur(); if (c) C.open(c, { zones: true, from: $("#ocm-canvas")?.getBoundingClientRect(), hint: "Так карту увидят игроки. Зоны со сведениями обведены." }); },
  show() { const c = cur(); if (c) { C.showToAll(c.id); note(`Карта «${c.title}» показана игрокам.`); } },
  async delCard() { const c = cur(); if (c && confirmOnce("card")) { await C.removeCard(c.id); M.cardId = null; M.zoneId = null; M.draft = null; } },
  async unlink(el) { const a = SYS.actor(el.dataset.v); if (a) { await C.linkActor(a, null); render(); } },
  async zSave() {
    const c = cur(), d = M.draft;
    if (!c || !d) return;
    const fields = { kicker: d.kicker.trim(), title: d.title.trim(), body: d.body.trim(), src: d.src.trim() };
    const z = C.zonesOf(c).find((x) => x.id === d.id);
    if (!z) return;
    let source = d.source;
    if (source === "new") {
      if (!fields.title) return note("Заметке нужен заголовок: по нему она ищется в справочнике.", true);
      source = `key:${C.factKey("note", fields.title)}`;
    }
    const prev = c.zones?.[d.id] ?? {};
    if (source === "own") {
      await patchCard((x) => { (x.zones ??= {})[d.id] = { ...prev, own: fields, fact: undefined }; });
    } else {
      const key = source.slice(4);
      if (fields.title || fields.body) await C.saveFact(key, fields); else await C.removeFact(key);
      await patchCard((x) => { const n = { ...prev, own: undefined, fact: key === z.defKey ? undefined : key }; (x.zones ??= {})[d.id] = n; });
    }
    /* своя зона называется так же, как её заголовок */
    if (z.custom && fields.title) await patchCard((x) => { const cz = (x.custom ?? []).find((q) => q.id === d.id); if (cz) cz.label = fields.title; });
    M.draft = null;
    note("Сведения сохранены.");
    render();
  },
  async zOff() { const d = M.draft; if (d) await patchCard((x) => { const p = (x.zones ??= {})[d.id] ?? {}; x.zones[d.id] = { ...p, off: !p.off }; }); },
  async zDel() { const d = M.draft; if (!d) return; await patchCard((x) => { x.custom = (x.custom ?? []).filter((z) => z.id !== d.id); if (x.zones) delete x.zones[d.id]; }); M.zoneId = null; M.draft = null; },
  fact(el) { M.factKey = el.dataset.v; M.fdraft = null; M.confirm = null; render(); },
  async fAdd() {
    const v = String(M.fnew.value ?? "").trim();
    if (!v) return note("Укажите, к чему относится запись.", true);
    const key = C.factKey(M.fnew.type, v);
    if (!C.facts()[key]) {
      const title = ["faction", "org"].includes(M.fnew.type) ? C.factionName(v) : v;
      await C.saveFact(key, { kicker: C.KEY_TYPES[M.fnew.type] ?? "", title, body: "", src: "" });
    }
    M.factKey = key; M.fdraft = null; M.fnew.value = "";
    render();
  },
  async fSave() { const d = M.fdraft; if (!d) return; await C.saveFact(d.key, d); M.fdraft = null; note("Запись сохранена."); render(); },
  async fDel() { if (M.factKey && confirmOnce("fact")) { await C.removeFact(M.factKey); M.factKey = null; M.fdraft = null; } }
};

function onClick(ev) {
  const el = ev.target.closest("[data-act]");
  if (el && root.contains(el)) { ev.preventDefault(); ACTS[el.dataset.act]?.(el); return; }
  if (ev.target === root) close();                       // клик мимо окна
}
/* поля черновиков: текст копится в памяти, перерисовка его не теряет */
function onInput(ev) {
  const f = ev.target.dataset?.f;
  if (!f) return;
  const v = ev.target.value;
  if (f.startsWith("z.") && f !== "z.source" && M.draft) M.draft[f.slice(2)] = v;
  else if (f.startsWith("f.") && M.fdraft) M.fdraft[f.slice(2)] = v;
  else if (f === "fnew.value") M.fnew.value = v;
  else if (f === "search") { M.search = v; render(); }
}
async function onChange(ev) {
  const f = ev.target.dataset?.f, v = ev.target.value;
  if (!f) return;
  const c = cur();
  if (f === "z.source" && c) {
    const z = C.zonesOf(c).find((x) => x.id === M.zoneId);
    if (z) { M.draft = draftFor(z, C.facts(), v); render(); }
    return;
  }
  if (f === "fnew.type") { M.fnew = { type: v, value: "" }; render(); return; }
  if (f.startsWith("z.") || f.startsWith("f.") || f === "fnew.value" || f === "search") return;
  if (!c) return;
  if (f === "link") { const a = SYS.actor(v); if (a) { await C.linkActor(a, c.id); render(); } return; }
  await patchCard((x) => {
    if (f === "title") x.title = v.trim() || x.title;
    else if (f === "tier") x.tier = v;
    else if (f === "accent") x.accent = v;
    else if (f === "kind") x.kind = v;
    else if (f.startsWith("data.")) {
      const k = f.slice(5);
      (x.data ??= {})[k] = v.trim();
      /* цвет огоньков идёт за фракцией, пока мастер не выбрал свой */
      if ((k === "faction" || k === "org") && C.FACTIONS[v] && (!x.accent || x.accent === "#41f7ff" || Object.values(C.FACTIONS).some((p) => p[1].toLowerCase() === String(x.accent).toLowerCase()))) x.accent = C.FACTIONS[v][1];
    }
  });
  M.draft = null;                                          // ключ зоны мог смениться вместе с данными карты
}
/* Esc закрывает окно, где бы ни стоял фокус. Пока поверх открыта карта, Esc относится к ней. */
function onDocKey(ev) {
  if (ev.key !== "Escape" || !root || C.isOpen()) return;
  /* фокус в окне Foundry поверх (выбор файла): Esc относится к нему */
  const a = document.activeElement;
  if (a && a !== document.body && !root.contains(a)) return;
  ev.preventDefault(); ev.stopImmediatePropagation();
  close();
}
function onKey(ev) {
  ev.stopPropagation();                                    // пока окно открыто, клавиши не уходят в горячие клавиши стола
  if (ev.key === "Escape") { ev.preventDefault(); close(); return; }
  if (ev.key !== "Tab") return;
  const f = [...root.querySelectorAll("button, input, select, textarea")].filter((x) => !x.disabled && x.offsetParent !== null);
  if (!f.length) return;
  const i = f.indexOf(document.activeElement);
  if (ev.shiftKey && i <= 0) { ev.preventDefault(); f.at(-1).focus(); }
  else if (!ev.shiftKey && i === f.length - 1) { ev.preventDefault(); f[0].focus(); }
}

/* ---------- своя зона: рисуется мышью по картинке ---------- */
function onDown(ev) {
  const cv = ev.target.closest?.("#ocm-canvas");
  if (!cv || ev.button !== 0 || ev.target.closest(".ocm-zone")) return;
  const c = cur();
  if (!c) return;
  ev.preventDefault();
  const r = cv.getBoundingClientRect(), box = $(".ocm-draw");
  M.draw = { x0: ev.clientX, y0: ev.clientY };
  const move = (e) => {
    const x0 = Math.min(M.draw.x0, e.clientX), y0 = Math.min(M.draw.y0, e.clientY), w = Math.abs(e.clientX - M.draw.x0), h = Math.abs(e.clientY - M.draw.y0);
    Object.assign(box.style, { left: `${x0 - r.left}px`, top: `${y0 - r.top}px`, width: `${w}px`, height: `${h}px` });
    box.hidden = w < 4 && h < 4;
  };
  const up = async (e) => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    const d = M.draw; M.draw = null; box.hidden = true;
    const [cw, ch] = canvasOf(c);
    const px = (x) => Math.round(Math.min(1, Math.max(0, (x - r.left) / r.width)) * cw), py = (y) => Math.round(Math.min(1, Math.max(0, (y - r.top) / r.height)) * ch);
    const b = [px(Math.min(d.x0, e.clientX)), py(Math.min(d.y0, e.clientY)), px(Math.max(d.x0, e.clientX)), py(Math.max(d.y0, e.clientY))];
    if ((b[2] - b[0]) * r.width / cw < 14 || (b[3] - b[1]) * r.height / ch < 14) return;      // случайный клик зоной не считается
    const id = `z-${foundry.utils.randomID(6)}`;
    await patchCard((x) => { (x.custom ??= []).push({ id, box: b, label: `Своя зона ${(x.custom?.length ?? 0) + 1}` }); });
    M.zoneId = id; M.draft = null;
    render();
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
}
