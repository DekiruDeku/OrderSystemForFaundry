/* Общие куски двух мастеров (создание персонажа и повышение ранга): дорожка шагов, досье с колонками вкладов,
   доска очков характеристик, ячейка перетаскивания, список «повысить уровень существующего».
   Разметка только подменяет подачу: name-атрибуты полей, data-action кнопок и data-drop ячеек те же, что в шаблонах системы,
   поэтому обработчики мастеров (activateListeners, _updateObject, _onNext) работают без изменений. */

import { ic } from "./sprite.js";
import { esc, calm, countTo, signed, notify } from "./fx.js";
import { sfx } from "./sfx.js";

export { ic, esc, calm, signed, notify };

/* ---------- справочники ---------- */
export const CHAR_KEYS = ["Strength", "Dexterity", "Stamina", "Accuracy", "Will", "Knowledge", "Charisma", "Seduction", "Leadership", "Faith", "Medicine", "Magic", "Stealth"];
const CHAR_RU = {
  Strength: "Сила", Dexterity: "Ловкость", Stamina: "Выносливость", Accuracy: "Меткость", Will: "Стойкость духа", Knowledge: "Знание",
  Charisma: "Харизма", Seduction: "Обольщение", Leadership: "Лидерство", Faith: "Вера", Medicine: "Медицина", Magic: "Магия", Stealth: "Скрытность"
};
export const CHAR_SHORT = {
  Strength: "СИЛ", Dexterity: "ЛОВ", Stamina: "ВЫН", Accuracy: "МЕТ", Will: "ДУХ", Knowledge: "ЗНА", Charisma: "ХАР",
  Seduction: "ОБЛ", Leadership: "ЛИД", Faith: "ВЕР", Medicine: "МЕД", Magic: "МАГ", Stealth: "СКР"
};

export function charLabel(key) {
  try {
    const l = game.i18n?.localize?.(key);
    if (l && l !== key) return l;
  } catch (e) { /* ignore */ }
  return CHAR_RU[key] ?? key;
}

/* Магический потенциал: таблица из _magPotentialFromRoll */
export const POTENTIAL = [
  { from: 1, to: 6, tier: "Без магии", bonus: 0 },
  { from: 7, to: 14, tier: "Нормальный", bonus: 1 },
  { from: 15, to: 18, tier: "Достойный", bonus: 2 },
  { from: 19, to: 20, tier: "Одаренный", bonus: 3 }
];
export const potentialIndex = (r) => POTENTIAL.findIndex((p) => r >= p.from && r <= p.to);

/* Предрасположенность: таблица из _magAffinityFromRoll + цвет стихии (смысловой, от схемы игрока не зависит) */
export const AFFINITY = [
  { n: 1, name: "Магия Огня", short: "Огонь", el: "fire", color: "#ff6a3d" },
  { n: 2, name: "Магия Воды", short: "Вода", el: "water", color: "#3fa9ff" },
  { n: 3, name: "Магия Земли", short: "Земля", el: "earth", color: "#c89a5a" },
  { n: 4, name: "Магия Воздуха", short: "Воздух", el: "air", color: "#a8e6ff" },
  { n: 5, name: "Магия Молнии", short: "Молния", el: "bolt", color: "#ffe14a" },
  { n: 6, name: "Магия Музыки", short: "Музыка", el: "music", color: "#ff7ad9" },
  { n: 7, name: "Магия Телекинеза", short: "Телекинез", el: "tk", color: "#b48cff" },
  { n: 8, name: "Магия Света", short: "Свет", el: "light", color: "#fff1b8" },
  { n: 9, name: "Магия Тьмы", short: "Тьма", el: "dark", color: "#8a6bff" },
  { n: 10, name: "Магия Колдовства", short: "Колдовство", el: "hex", color: "#5ef2b0" },
  { n: 11, name: "Магия Хаоса", short: "Хаос", el: "chaos", color: "#ff2d6a" },
  { n: 12, name: "Любая (на выбор)", short: "Любая", el: "any", color: "#f4eff1" }
];

export const pad2 = (n) => String(n).padStart(2, "0");

/** Уникальные характеристики актёра в порядке системы (в списке мастера создания «Обольщение» встречается дважды). */
export function uniqueChars(list) {
  const seen = new Set();
  const out = [];
  for (const c of list || []) {
    if (!c?.key || seen.has(c.key)) continue;
    seen.add(c.key);
    out.push({ key: c.key, label: c.label && c.label !== c.key ? c.label : charLabel(c.key), value: Number(c.value) || 0 });
  }
  return out;
}

/** Текущие значения характеристик актёра {key: value} */
export function actorValues(actor) {
  const sys = actor?.system ?? {};
  const out = {};
  for (const k of CHAR_KEYS) if (sys[k] && typeof sys[k] === "object") out[k] = Number(sys[k].value ?? 0) || 0;
  return out;
}

export function addInto(target, delta) {
  for (const [k, v] of Object.entries(delta || {})) {
    const n = Number(v) || 0;
    if (!n) continue;
    target[k] = (Number(target[k]) || 0) + n;
    if (!target[k]) delete target[k];
  }
  return target;
}

export function diffValues(after, before) {
  const out = {};
  for (const k of new Set([...Object.keys(after || {}), ...Object.keys(before || {})])) {
    const d = (Number(after?.[k]) || 0) - (Number(before?.[k]) || 0);
    if (d) out[k] = d;
  }
  return out;
}

/* Узкая дорожка шагов: длинные слова получают мягкий перенос (hyphens: auto в Electron ненадёжен) */
const SOFT = { "Предрасположенность": "Предрас­положенность", "Специализированная": "Специали­зированная" };
const softHyphens = (s) => s.replace(/[А-ЯЁа-яё]{16,}/g, (w) => SOFT[w] || w);

/* ---------- дорожка шагов (слева) ---------- */
export function pathHTML(flow, step, titles, prevFlow) {
  const gone = prevFlow ? prevFlow.filter((s) => !flow.includes(s)) : [];
  const all = [...new Set([...flow, ...gone])].sort((a, b) => a - b);
  const cur = flow.indexOf(step);
  const items = all.map((s) => {
    const i = flow.indexOf(s);
    const state = i < 0 ? "is-out" : i < cur ? "is-done" : i === cur ? "is-current" : "is-next";
    const isNew = prevFlow && !prevFlow.includes(s) && i >= 0;
    return `<li class="osa-node ${state}${isNew ? " is-new" : ""}"${state === "is-current" ? ' aria-current="step"' : ""}>
      <i class="osa-node-mark" aria-hidden="true">${state === "is-done" ? ic("i-check") : ""}</i>
      <span>${softHyphens(esc(titles[s] ?? ""))}</span>
    </li>`;
  }).join("");
  return `<nav class="osa-path" aria-label="Шаги"><ol>${items}</ol><i class="osa-path-cursor" aria-hidden="true"></i></nav>`;
}

export function segsHTML(flow, step) {
  const cur = flow.indexOf(step);
  return `<ol class="osa-segs" aria-hidden="true">${flow.map((s, i) => `<li class="${i < cur ? "is-done" : i === cur ? "is-current" : ""}"></li>`).join("")}</ol>`;
}

export function hintHTML(hints, code) {
  return `<footer class="osi-hint" aria-live="off">
    <div class="osi-hint-text">${(hints || []).map(([k, t]) => `<span><kbd>${esc(k)}</kbd>${esc(t)}</span>`).join("")}</div>
    <span class="osi-hint-code">${esc(code)}</span>
  </footer>`;
}

/** Курсор дорожки встаёт на текущий шаг; в низком окне дорожка прокручивается к нему. */
export function placePathCursor(fx, root, animate) {
  const path = root?.querySelector(".osa-path");
  const cur = path?.querySelector(".osa-path-cursor");
  const node = path?.querySelector(".osa-node.is-current");
  if (!cur || !node) return;
  if (!animate || calm()) cur.style.transition = "none";
  cur.style.setProperty("--cy", `${node.offsetTop}px`);
  cur.style.setProperty("--ch", `${node.offsetHeight}px`);
  if (path.scrollHeight > path.clientHeight + 2) {
    path.scrollTop = Math.max(0, node.offsetTop - (path.clientHeight - node.offsetHeight) / 2);
    const edges = () => {
      path.classList.toggle("has-less", path.scrollTop > 2);
      path.classList.toggle("has-more", path.scrollTop + path.clientHeight < path.scrollHeight - 2);
    };
    path.onscroll = edges;
    edges();
  } else {
    path.classList.remove("has-less", "has-more");
  }
  if (!animate || calm()) { void cur.offsetWidth; cur.style.transition = ""; }
  // узлы дорожки появляются и схлопываются анимацией: после неё курсор встаёт точно на текущий шаг
  if (!fx._recursor && path.querySelector(".osa-node.is-new, .osa-node.is-out") && !calm()) {
    fx._recursor = true;
    fx.later(() => {
      fx._recursor = false;
      if (!path.isConnected) return;
      path.querySelectorAll(".osa-node.is-out").forEach((n) => n.remove());
      path.querySelectorAll(".osa-node.is-new").forEach((n) => n.classList.remove("is-new"));
      placePathCursor(fx, root, true);
    }, 560);
  } else if (calm()) {
    path.querySelectorAll(".osa-node.is-out").forEach((n) => n.remove());
  }
}

/* ---------- досье: строки характеристик с колонками вкладов ---------- */
// chars: [{key,label}]; cols: [{key,label,title}]; contrib: {colKey:{Strength:1}}; base: {Strength:0}; pending: {colKey:{...}}
export function statsTableHTML({ chars, cols, contrib, base, pending = {}, bonus = {} }) {
  const head = cols.map((c) => `<th scope="col" title="${esc(c.title)}">${esc(c.label)}</th>`).join("");
  const rows = chars.map(({ key, label }) => {
    let total = Number(base[key]) || 0;
    const cells = cols.map((c) => {
      const v = Number(contrib[c.key]?.[key]) || 0;
      const p = Number(pending[c.key]?.[key]) || 0;
      total += v;
      if (p) return `<td class="is-pending ${p > 0 ? "is-pos" : "is-neg"}" title="Применится после «Далее»">${signed(p)}</td>`;
      return `<td class="${v > 0 ? "is-pos" : v < 0 ? "is-neg" : "is-zero"}">${v ? signed(v) : "·"}</td>`;
    }).join("");
    const b = bonus[key] ? `<em title="${esc(bonus[key].title)}">${esc(bonus[key].text)}</em>` : "";
    return `<tr data-key="${esc(key)}"><th scope="row"><span>${esc(label)}</span>${b}</th>${cells}<td class="osa-total"><b>${total}</b></td></tr>`;
  }).join("");
  return `<table class="osa-stats"><thead><tr><th scope="col">Характеристика</th>${head}<th scope="col" title="Итог">Σ</th></tr></thead><tbody>${rows}</tbody></table>`;
}

export function readStats(root) {
  const out = {};
  root?.querySelectorAll(".osa-stats tbody tr").forEach((tr) => { out[tr.dataset.key] = Number(tr.querySelector(".osa-total b")?.textContent) || 0; });
  return Object.keys(out).length ? out : null;
}

/* Эффекты из разницы состояний: итог растёт счётчиком, строка вспыхивает, рядом всплывает дельта */
export function diffStats(fx, root, before) {
  if (!before) return 0;
  const after = readStats(root);
  if (!after) return 0;
  let changed = 0;
  for (const [key, v] of Object.entries(after)) {
    const was = before[key];
    if (was === undefined || was === v) continue;
    changed++;
    const tr = root.querySelector(`.osa-stats tr[data-key="${CSS.escape(key)}"]`);
    const b = tr?.querySelector(".osa-total b");
    if (!b) continue;
    countTo(b, was, v, 480);
    fx.replay(tr, v > was ? "is-up" : "is-down");
    if (!calm()) {
      const fl = document.createElement("span");
      fl.className = `osa-float ${v > was ? "is-pos" : "is-neg"}`;
      fl.textContent = signed(v - was);
      tr.querySelector(".osa-total")?.append(fl);
      fx.later(() => fl.remove(), 900);
    }
  }
  return changed;
}

/* ---------- доска очков характеристик ---------- */
// chars: [{key,label,value}]; slots: [{name,value}]; limiter: предел; idp: префикс id полей
export function boardHTML({ chars, slots, limiter, title, idp }) {
  const picked = {};
  slots.forEach((s, i) => { if (s.value && !picked[s.value]) picked[s.value] = i + 1; });
  const free = slots.filter((s) => !s.value).length;
  const tiles = chars.map(({ key, label, value }) => {
    const v = Number(value) || 0;
    const n = picked[key];
    // как в _applyAttributePicks: «current >= limit» — поднять нельзя
    const locked = !n && v >= limiter;
    const full = !n && !free;
    return `<button type="button" class="osa-tile${n ? " is-picked" : ""}${locked ? " is-locked" : ""}" data-osa-tile="${esc(key)}"
        ${locked ? 'aria-disabled="true"' : ""} aria-pressed="${!!n}" ${full && !locked ? 'data-full="1"' : ""}
        title="${esc(label)}: ${v}${locked ? ` · лимитер +${limiter}` : ""}">
      <span class="osa-tile-short">${esc(CHAR_SHORT[key] ?? key.slice(0, 3).toUpperCase())}</span>
      <span class="osa-tile-label">${esc(label)}</span>
      <span class="osa-tile-val"><b>${v + (n ? 1 : 0)}</b>${n ? `<small>${v}+1</small>` : ""}</span>
      ${n ? `<i class="osa-tile-badge">${n}</i>` : locked ? `<i class="osa-tile-lock">${ic("i-lock")}</i>` : ""}
    </button>`;
  }).join("");
  const selects = slots.map((s, i) => `
    <div class="form-group osa-slot${s.value ? " is-set" : ""}">
      <label for="${idp}-${s.name}">Очко ${i + 1}</label>
      <select id="${idp}-${s.name}" name="${s.name}">
        <option value="">— Выберите характеристику —</option>
        ${chars.map(({ key, label, value }) => `<option value="${esc(key)}"${s.value === key ? " selected" : ""}>${esc(label)} (сейчас ${Number(value) || 0})</option>`).join("")}
      </select>
    </div>`).join("");
  return `
    <div class="osa-board-head">
      <h3 class="osa-h3"><span>${esc(title)}</span><b class="osa-pts">${slots.length - free}<small>/${slots.length}</small></b></h3>
      <span class="osa-limiter" title="Нельзя поднять характеристику выше лимитера">${ic("i-lock")}Лимитер <b>+${limiter}</b></span>
    </div>
    <div class="osa-board" role="group" aria-label="${esc(title)}">${tiles}</div>
    <div class="osa-slots">${selects}</div>`;
}

/** Меняет значение системного поля и отдаёт событие change: дальше работает _onChangeInput → _updateObject мастера. */
export function setField(form, name, value) {
  const field = form?.querySelector(`[name="${CSS.escape(name)}"]`);
  if (!field) return false;
  field.value = value;
  field.dispatchEvent(new Event("change", { bubbles: true }));
  return true;
}

/** Клик по плитке: очко в первую свободную ячейку; повторный клик забирает очко. */
export function tileClick({ fx, form, key, slotNames, onPop }) {
  const tile = form.querySelector(`[data-osa-tile="${CSS.escape(key)}"]`);
  const valueOf = (n) => form.querySelector(`[name="${n}"]`)?.value || "";
  const at = slotNames.find((n) => valueOf(n) === key);
  if (at) { sfx("pointRemove"); setField(form, at, ""); return; }
  if (tile?.getAttribute("aria-disabled") === "true") {
    sfx("errorLow");
    fx.replay(tile, "is-deny");
    notify(`${tile.querySelector(".osa-tile-label")?.textContent ?? key}: выше лимитера поднять нельзя.`, "warning");
    return;
  }
  const free = slotNames.find((n) => !valueOf(n));
  if (!free) { sfx("errorLow"); fx.replay(form.querySelector(".osa-slots"), "is-deny"); return; }
  sfx("pointAdd", slotNames.indexOf(free) / Math.max(1, slotNames.length - 1));
  onPop?.(key);
  setField(form, free, key);
}

/* ---------- ячейка перетаскивания (os-ccw-dropzone) ---------- */
export const mini = (action, label, icon = "") => `<button type="button" class="os-ccw-mini" data-action="${action}">${icon ? ic(icon) : ""}${esc(label)}</button>`;

/** Кнопка «посмотреть лист»: uuid документа (новый Item из перетаскивания) или id предмета актёра. */
export const openBtn = ({ uuid = "", id = "", name = "", label = "" } = {}) => {
  const attr = uuid ? `data-osa-open="${esc(uuid)}"` : `data-osa-open-id="${esc(id)}"`;
  const tip = name ? `Открыть лист: ${name}` : "Открыть лист";
  return label
    ? `<button type="button" class="os-ccw-mini osa-open" ${attr} title="${esc(tip)}">${ic("i-eye")}${esc(label)}</button>`
    : `<button type="button" class="osa-up-open" ${attr} title="${esc(tip)}" aria-label="${esc(tip)}">${ic("i-eye")}</button>`;
};

/** Открывает лист по кнопке openBtn. Временные копии и предметы актёра открываются без перерисовки мастера. */
export function bindOpen(form, actor) {
  form.querySelectorAll("[data-osa-open], [data-osa-open-id]").forEach((b) => b.addEventListener("click", async (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    let doc = null;
    try {
      doc = b.dataset.osaOpen ? await fromUuid(b.dataset.osaOpen) : actor?.items?.get?.(b.dataset.osaOpenId) ?? null;
    } catch (e) { console.warn("[Академия] лист", e); }
    if (!doc?.sheet) { sfx("errorLow"); notify("Не удалось открыть лист.", "warning"); return; }
    sfx("popupLow");
    doc.sheet.render(true);
  }));
}

export function dropHTML({ drop, name, label, emptyTitle, actions, newLabel, skipped, skippedText, icon = "i-tray", openUuid = "" }) {
  const state = name ? "is-filled" : skipped ? "is-skipped" : "is-empty";
  if (name && openUuid) actions = openBtn({ uuid: openUuid, name, label: "Открыть" }) + (actions || "");
  let inner;
  if (name) inner = `<div class="osa-drop-main">${ic(icon)}<div><span>${esc(newLabel)}</span><strong>${esc(name)}</strong></div></div>`;
  else if (skipped) inner = `<div class="osa-drop-main">${ic("i-skip")}<div><span>${esc(label)}</span><strong>${esc(skippedText)}</strong></div></div>`;
  else inner = `<div class="osa-drop-main">${ic(icon)}<div><strong>${esc(emptyTitle)}</strong><span class="notes">Можно перетащить из Items или из Compendium.</span></div></div>`;
  return `<div class="os-ccw-dropzone osa-drop ${state}" data-drop="${drop}">${inner}
    ${actions ? `<div class="os-ccw-actions">${actions}</div>` : ""}</div>`;
}

/* ---------- «повысить уровень существующего»: строки-кнопки поверх системного select ---------- */
// items: [{id,name,circle,level,max,isMax,isPerk,nextLevel,nextEvo,pending}]
// group: "" — плоский список; "circle" — по кругам; "circle-perk" — по кругам, внутри круга сначала навыки, потом перки
const byName = (a, b) => String(a.name ?? "").localeCompare(String(b.name ?? ""), "ru");

export function groupUpgrades(items, group = "") {
  const list = [...(items || [])];
  if (!group) return [{ title: "", subs: [{ title: "", rows: list }] }];
  const circles = new Map();
  for (const s of list) {
    const c = Number(s.circle) || 0;
    if (!circles.has(c)) circles.set(c, []);
    circles.get(c).push(s);
  }
  return [...circles.keys()].sort((a, b) => a - b).map((c) => {
    const rows = circles.get(c).sort(byName);
    const subs = group === "circle-perk"
      ? [{ title: "Навыки", rows: rows.filter((s) => !s.isPerk) }, { title: "Перки", rows: rows.filter((s) => s.isPerk) }].filter((g) => g.rows.length)
      : [{ title: "", rows }];
    return { title: `Круг ${c}`, circle: c, count: rows.length, subs };
  });
}

export function upgradeListHTML({ name, items, value, kind, withNext = false, group = "" }) {
  const perkSplit = group === "circle-perk";
  const row = (s) => {
    const isMax = !!s.isMax;
    const next = s.nextLevel ?? Math.min(s.max, s.level + 1);
    const evo = withNext && !isMax && !!s.nextEvo;
    const on = value === s.id;
    return `<div class="osa-up-row">
      <button type="button" class="osa-up${on ? " is-on" : ""}${isMax ? " is-max" : ""}" data-osa-up="${name}" data-id="${esc(s.id)}" aria-pressed="${on}">
        <span class="osa-up-name">${esc(s.name)}${s.isPerk && !perkSplit ? " <em>Перк</em>" : ""}</span>
        ${group ? "" : `<span class="osa-up-meta">Круг ${Number(s.circle) || 0}</span>`}
        <span class="osa-up-lvl"><b>${Number(s.level) || 0}</b>/${Number(s.max) || 0}${!isMax && withNext ? ` ${ic("i-arrow-r")}<b class="is-next">${next}</b>` : ""}</span>
        ${isMax ? '<i class="osa-badge is-max">MAX</i>' : evo ? '<i class="osa-badge is-evo">Эволюция</i>' : ""}
        ${s.pending ? `<i class="osa-badge is-wait" title="Отложенный выбор улучшения">ждёт: ${Number(s.pending)}</i>` : ""}
      </button>
      ${openBtn({ id: s.id, name: s.name })}
    </div>`;
  };
  const groups = groupUpgrades(items, group);
  const rows = !(items || []).length ? "" : group
    ? groups.map((g) => `<section class="osa-upgroup" aria-label="${esc(g.title)}">
        <h4 class="osa-upgroup-title"><span>${esc(g.title)}</span><small>${g.count}</small></h4>
        ${g.subs.map((sub) => `${sub.title ? `<div class="osa-upsub-title${sub.title === "Перки" ? " is-perk" : ""}">${esc(sub.title)}</div>` : ""}${sub.rows.map(row).join("")}`).join("")}
      </section>`).join("")
    : groups[0].subs[0].rows.map(row).join("");
  const option = (s) => {
    const tail = s.isMax ? " · MAX" : withNext ? ` → ${s.nextLevel ?? s.level + 1}${s.nextEvo ? " · Эволюция" : ""}` : "";
    return `<option value="${esc(s.id)}"${value === s.id ? " selected" : ""}>${esc(s.name)}${s.isPerk ? " (Перк)" : ""} (Круг ${Number(s.circle) || 0} · Уровень ${Number(s.level) || 0}/${Number(s.max) || 0}${tail}${s.pending ? ` · ждёт выбора: ${Number(s.pending)}` : ""})</option>`;
  };
  const opts = group
    ? groups.map((g) => g.subs.map((sub) => `<optgroup label="${esc(sub.title ? `${g.title} · ${sub.title}` : g.title)}">${sub.rows.map(option).join("")}</optgroup>`).join("")).join("")
    : (items || []).map(option).join("");
  const what = kind === "Заклинание" ? "заклинание" : "навык/перк";
  return `
    <div class="osa-uplist${group ? " is-grouped" : ""}" role="group" aria-label="Повысить уровень существующего">${rows || '<div class="os-empty">Пока нечего повышать</div>'}</div>
    <details class="os-ccw-details osa-fallback">
      <summary>Списком</summary>
      <div class="form-group">
        <label>${esc(kind)}</label>
        <select name="${name}"><option value="">— Выберите ${what} —</option>${opts}</select>
      </div>
    </details>`;
}

/** Клик по строке повышения: выбирает или снимает выбор через системный select. */
export function upgradeClick(form, btn) {
  const name = btn.dataset.osaUp;
  const sel = form.querySelector(`select[name="${CSS.escape(name)}"]`);
  if (!sel) return;
  const next = sel.value === btn.dataset.id ? "" : btn.dataset.id;
  sfx(next ? "cardPick" : "pointRemove");
  setField(form, name, next);
}

/* клавиатура для галереи карточек: стрелки двигают фокус */
export function bindRoving(root, selector) {
  root.addEventListener("keydown", (ev) => {
    const card = ev.target.closest?.(selector);
    if (!card) return;
    const list = [...card.parentElement.querySelectorAll(selector)];
    let i = list.indexOf(card);
    const cols = Math.max(1, Math.round(card.parentElement.offsetWidth / Math.max(1, card.offsetWidth)));
    if (ev.key === "ArrowRight") i++;
    else if (ev.key === "ArrowLeft") i--;
    else if (ev.key === "ArrowDown") i += cols;
    else if (ev.key === "ArrowUp") i -= cols;
    else return;
    ev.preventDefault();
    ev.stopPropagation();
    i = Math.max(0, Math.min(list.length - 1, i));
    list[i].focus();
    sfx("moveLow");
  });
}

/* смена шага: полосы-шторка, кольца, звук */
export function stepFx(fx, root, dir) {
  if (!dir) return;
  const wipe = root.querySelector(".osi-wipe");
  if (wipe && !calm()) {
    wipe.classList.remove("is-run", "is-back");
    void wipe.offsetWidth;
    wipe.classList.toggle("is-back", dir < 0);
    wipe.classList.add("is-run");
  }
  fx.kickOrbit(dir);
  sfx(dir > 0 ? "stepNext" : "stepBack");
}

/* ячейки перетаскивания: системный _bindDropzone ставит is-hover; добавляем звук захвата */
export function bindDropSounds(root) {
  root.querySelectorAll(".os-ccw-dropzone").forEach((z) => {
    z.addEventListener("dragenter", () => { if (!z.classList.contains("is-hover")) sfx("pickLow"); });
  });
}

/** Описание без HTML: для карточек и подсказок. breaks: true сохраняет абзацы и переносы строк (для white-space: pre-line). */
export function plain(html, max = 0, { breaks = false } = {}) {
  let s = String(html ?? "");
  if (breaks) s = s.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li|h[1-6]|blockquote|tr)>/gi, "\n").replace(/<li[^>]*>/gi, "• ");
  s = s.replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
  s = breaks
    ? s.replace(/[^\S\n]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim()
    : s.replace(/\s+/g, " ").trim();
  return max && s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}
