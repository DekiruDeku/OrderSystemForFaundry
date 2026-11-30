/* Витрины мастера создания: «Курс бойца» (О.П.) и «Арсенал» (базовый комплект + О.Э.).
   Механика остаётся системной: состояние specializedCourseSelections / baseEquipmentSelections /
   specializedEquipmentSelections и применение на «Далее». Витрина только пишет это состояние кликами по плиткам
   вместо пары «+ − и выпадающий список». Данные берутся из perkAllocation / baseEquipmentAllocation /
   specializedEquipmentAllocation, которые мастер уже собрал в getData. */

import { ic, esc, notify } from "./kit.js";
import { sfx } from "./sfx.js";
import { splitName, wizardDocs, itemStats, compareCols, weaponKind, profState, plainText, plural } from "./progress.js";

const norm = (s) => String(s ?? "").toLowerCase().replace(/ё/g, "е").trim();
const reduced = () => !!globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches || document.body.classList.contains("order-no-animations");
const dup = (v) => foundry.utils.duplicate(v ?? {});

export const SHOP_KEYS = { op: "specializedCourseSelections", eq: "specializedEquipmentSelections", kit: "baseEquipmentSelections" };

/** В классе есть и базовая, и спец. экипировка: оба шага идут одним «Арсеналом» */
export const arsenalMerged = (app) => !!app.state?.classUsesBaseEquipment && !!app.state?.classUsesSpecializedEquipment;

function shop(o) {
  if (!o.shop) o.shop = { op: "", eq: "", open: "", insp: new Map() };
  return o.shop;
}

/* ================================================================== общие куски разметки */

function walletHTML({ unit, label, budget, spent, src = "", gold = 0 }) {
  budget = Number(budget) || 0;
  spent = Number(spent) || 0;
  const left = budget - spent;
  const n = Math.min(40, Math.max(budget, spent));
  const pips = Array.from({ length: n }, (_, i) => {
    const cls = [i < spent ? (i >= budget ? "is-over" : "is-on") : "", gold && i >= budget - gold && i < budget ? "is-gold" : ""].filter(Boolean).join(" ");
    return `<i${cls ? ` class="${cls}"` : ""}></i>`;
  }).join("");
  return `<div class="osa-sec osa-wallet${left < 0 ? " is-over" : left === 0 && budget ? " is-full" : ""}" data-unit="${unit}" data-spent="${spent}" data-budget="${budget}">
    <span class="osa-wallet-name">${esc(label)}</span>
    <span class="osa-wallet-num"><b>${spent}</b><small>/ ${budget}</small></span>
    <span class="osa-wallet-pips" aria-hidden="true">${pips || '<span class="notes">Бюджет класса 0</span>'}</span>
    <span class="osa-wallet-left"><span>Осталось</span><b aria-live="polite">${left}</b></span>
    ${src ? `<div class="osa-wallet-src">${src}</div>` : ""}
  </div>`;
}

const tag = (cls, icon, text) => `<span class="osa-tag${cls ? ` ${cls}` : ""}">${icon ? ic(icon) : ""}${text}</span>`;

function profTag(p) {
  if (p === "spec") return tag("is-mint", "i-check", "спец. владение");
  if (p === "base") return tag("is-mint", "i-check", "владение есть");
  if (p === false) return tag("is-red", "i-alert", "нет владения");
  return "";
}

function railBtn({ scope, id, name, sub, cost, unit, free = false, on = false, cls = "" }) {
  const price = free ? '<span class="osa-price is-free">бесплатно</span>'
    : cost !== undefined ? `<span class="osa-price${unit === "О.Э." ? " is-oe" : ""}"><b>${esc(cost)}</b><small>${unit}</small></span>` : "";
  return `<button type="button" class="osa-railbtn ${cls}" role="tab" aria-selected="${on}" data-osa-shop="rail" data-scope="${scope}" data-id="${esc(id)}">
    <span class="osa-railbtn-name">${esc(name)}</span>${price}
    <span class="osa-railbtn-sub">${sub}</span>
  </button>`;
}

function wareHTML(ch, { scope, offer, cost, unit, pressed = false, owned = "", poor = 0, prof = null, limitHit = false }) {
  const sn = splitName(ch.name);
  const tags = [];
  if (owned) tags.push(tag("", "i-check", esc(owned)));
  tags.push(profTag(prof));
  if (!pressed && !owned && limitHit) tags.push(tag("is-gold", "i-lock", "лимит варианта"));
  else if (!pressed && !owned && poor > 0) tags.push(tag("is-red", "", `не хватает ${poor} ${unit}`));
  const meta = tags.filter(Boolean).join("");
  return `<button type="button" class="osa-ware${owned ? " is-owned" : ""}${poor > 0 && !pressed ? " is-poor" : ""}" aria-pressed="${pressed}"
      data-osa-shop="ware" data-osa-insp="${esc(ch.uuid)}" data-scope="${scope}" data-offer="${esc(offer)}" data-uuid="${esc(ch.uuid)}" data-cost="${esc(cost)}"${owned ? ' aria-disabled="true"' : ""}>
    ${sn.kind ? `<span class="osa-ware-kind">${esc(sn.kind)}</span>` : ""}
    <span class="osa-ware-name">${esc(sn.name)}</span>
    <span class="osa-ware-mark" aria-hidden="true">${ic("i-check")}</span>
    ${meta ? `<span class="osa-ware-meta">${meta}</span>` : ""}
  </button>`;
}

/** Выбор папки чипами: уровень за уровнем, как селекты системы */
function folderChips(vm, scope) {
  if (!vm.allowFolderSelection) {
    if (vm.missingConfiguredFolder) return "";
    return vm.folderSummary ? `<div class="osa-shelf-path">${ic("i-folder")}${esc(vm.packLabel || "")}${vm.packLabel ? " · " : ""}${esc(vm.folderSummary)}</div>` : "";
  }
  const levels = vm.folderLevels || [];
  return `<div class="osa-shelf-path">${ic("i-folder")}${esc(vm.packLabel || "")}${vm.folderSummary ? ` · ${esc(vm.folderSummary)}` : " · папку выбирает игрок"}</div>
    ${levels.map((l, li) => {
      const opts = l.options || [];
      if (!opts.length) return "";
      const sel = String(l.selectedValue ?? "");
      const chips = opts.map((op) => `<button type="button" class="osa-chip${String(op.value) === sel ? " is-on" : ""}" aria-pressed="${String(op.value) === sel}"
          data-osa-shop="folder" data-scope="${scope}" data-offer="${esc(vm.id)}" data-level="${esc(l.level ?? li)}" data-parent="${esc(l.parentPath ?? "")}" data-value="${esc(op.value)}">${esc(op.label)}</button>`).join("");
      const all = l.parentHasDocs ? `<button type="button" class="osa-chip${sel ? "" : " is-on"}" aria-pressed="${!sel}" data-osa-shop="folder" data-scope="${scope}" data-offer="${esc(vm.id)}" data-level="${esc(l.level ?? li)}" data-parent="${esc(l.parentPath ?? "")}" data-value="">Вся папка</button>` : "";
      return `<div class="osa-subs" role="group" aria-label="Папка, уровень ${li + 1}">${all}${chips}</div>`;
    }).join("")}`;
}

function ruleText(vm, unit) {
  if (vm.grantAll) return "Весь набор целиком, берётся один раз.";
  if (vm.required) return "Обязательный выбор: возьмите <b>1</b>. Очки не тратятся. Клик по другому элементу заменит выбор.";
  const lim = Number(vm.limit) || 0;
  if (lim === 1) return `Можно взять <b>1</b> элемент. Клик по другому заменит выбор.`;
  const end = unit.endsWith(".") ? "" : ".";
  if (lim > 1) return `Можно взять до <b>${lim}</b> элементов, пока хватает ${unit}${end}`;
  return `Можно взять несколько элементов, пока хватает ${unit}${end}`;
}

/* ================================================================== инспектор и корзина в досье */

function inspIdle(text) {
  return `<section class="osa-insp is-idle" aria-live="polite">${ic("i-eye")}<span>${text}</span></section>`;
}

function inspInner(info) {
  return `<div class="osa-insp-kind">${esc(info.kind || "")}</div>
    <h3>${esc(info.title)}</h3>
    ${info.state ? `<div class="osa-insp-state">${info.state}</div>` : ""}
    ${info.stats?.length ? `<dl class="osa-istats">${info.stats.map((s) => `<div><dt>${esc(s.label)}</dt><dd>${esc(s.value)}</dd></div>`).join("")}</dl>` : ""}
    ${info.extra || ""}
    <p>${esc(info.desc || "Описание в компендиуме пустое.")}</p>`;
}

function rememberInsp(o, ch, kind, doc) {
  if (!ch?.uuid) return;
  const sn = splitName(ch.name);
  shop(o).insp.set(ch.uuid, {
    title: sn.name, kind: [sn.kind, kind].filter(Boolean).join(" · "),
    desc: plainText(ch.description || doc?.system?.description || ""), stats: doc ? itemStats(doc) : []
  });
}

function cartHTML({ title, count, rows, empty }) {
  return `<section class="osa-cart"><h3><span>${esc(title)}</span><b>${count}</b></h3>
    <ol>${rows.join("")}</ol>
    ${rows.length ? "" : `<div class="osa-cart-empty">${empty}</div>`}
  </section>`;
}

function cartRow({ name, from, cost, cls = "", scope = "", offer = "", uuid = "", removable = true }) {
  return `<li class="${cls}" data-cart="${esc(`${offer}|${uuid}`)}">
    <span class="osa-cart-name">${esc(name)}</span><span class="osa-cart-from">${esc(from)}</span>
    <span class="osa-cart-cost">${cost === "free" ? "бесплатно" : esc(cost)}</span>
    ${removable ? `<button type="button" class="osa-cart-x" data-osa-shop="unpick" data-scope="${scope}" data-offer="${esc(offer)}" data-uuid="${esc(uuid)}" aria-label="Вернуть">${ic("i-x")}</button>` : "<span></span>"}
  </li>`;
}

/* ================================================================== курс бойца (О.П.) */

function ownedNames(actor) {
  return new Set([...(actor?.items ?? [])].map((i) => norm(i.name)));
}

export function courseHTML(c) {
  const { app, data, o } = c;
  const sh = shop(o);
  const d = data.perkAllocation || {};
  const courses = d.courses || [];
  if (!courses.length) {
    c.footNote = "";
    return `<div class="osa-sec os-empty">Для этого класса не настроены варианты специализированного курса.</div>`;
  }
  const required = courses.filter((v) => v.required);
  const others = courses.filter((v) => !v.required);
  if (!courses.some((v) => v.id === sh.op)) sh.op = (required.find((v) => !v.selectedCount) || courses[0]).id;
  const vm = courses.find((v) => v.id === sh.op);
  const remaining = Number(d.remaining) || 0;
  const names = ownedNames(app.actor);
  const pickedBy = new Map();
  for (const v of courses) if (!v.grantAll) for (const u of (v.picks || []).filter(Boolean)) if (!pickedBy.has(u)) pickedBy.set(u, v);

  const subOf = (v) => {
    const n = Number(v.selectedCount) || 0;
    if (v.missingConfiguredFolder) return "папка не настроена";
    if (v.grantAll) return n ? `<b>${ic("i-check")}</b> набор взят` : `набор из ${v.count || 0}`;
    if (v.required) return n ? `<b>${ic("i-check")}</b> ${esc(splitName(v.purchases?.[0]?.selectedChoiceName || "").name)}` : "выберите 1 · обязательно";
    if (n) return `<b>×${n}</b> взято`;
    if (v.needsFolderSelection) return "сначала папка";
    return `${v.count || 0} ${plural(v.count, "элемент", "элемента", "элементов")}`;
  };
  const rail = [
    required.length ? '<div class="osa-rail-group">Базовый курс</div>' : "",
    ...required.map((v) => railBtn({ scope: "op", id: v.id, name: v.label, free: true, on: v.id === vm.id, sub: subOf(v), cls: v.selectedCount ? "is-done" : "is-warn" })),
    `<div class="osa-rail-group">Специализированный курс · ${Number(d.budget) || 0} О.П.</div>`,
    ...others.map((v) => railBtn({ scope: "op", id: v.id, name: v.label, cost: v.cost, unit: "О.П.", free: !Number(v.cost), on: v.id === vm.id, sub: subOf(v),
      cls: v.missingConfiguredFolder ? "is-empty" : v.selectedCount ? "is-done" : "" }))
  ].join("");

  const shelf = shelfHTML(c, vm, { scope: "op", unit: "О.П.", remaining, names, pickedBy, kindLabel: "Курс бойца" });

  const missing = required.filter((v) => !v.selectedCount);
  c.footNote = missing.length ? { warn: true, text: `Сначала обязательный выбор: «${missing[0].label}»` }
    : { warn: false, text: remaining > 0 ? `Осталось ${remaining} О.П.` : "Все О.П. распределены" };
  return `
    ${walletHTML({ unit: "op", label: "О.П.", budget: d.budget, spent: d.spent })}
    <div class="osa-sec osa-shop">
      <nav class="osa-rail" role="tablist" aria-label="Варианты курса" data-scroll="rail-op">${rail}</nav>
      <div class="osa-shelf" data-shelf="${esc(vm.id)}">${shelf}</div>
    </div>`;
}

function shelfHTML(c, vm, { scope, unit, remaining, names = null, pickedBy = new Map(), kindLabel, profNames = null }) {
  const { o } = c;
  const docs = wizardDocs(c.app);
  const cost = Number(vm.cost) || 0;
  const free = !cost;
  const n = Number(vm.selectedCount) || 0;
  const head = `<div class="osa-shelf-head">
      <h3>${esc(vm.label)}</h3>
      <div class="osa-shelf-price${free ? " is-free" : ""}${unit === "О.Э." ? " is-oe" : ""}">${free ? `<b>Бесплатно</b><span>${vm.required ? "базовый курс" : "без очков"}</span>` : `<b>${cost}</b><span>${unit} за ${vm.grantAll ? "набор" : "элемент"}</span>`}</div>
      <p class="osa-shelf-rule">${ruleText(vm, unit)}${n && !vm.grantAll ? ` Взято: <b>${n}</b>.` : ""}</p>
      ${folderChips(vm, scope)}
    </div>`;
  if (vm.missingConfiguredFolder) {
    return head + `<div class="osa-empty"><strong>Папка не настроена</strong>Для этого варианта в классе не указана папка компендиума. Это ошибка настройки класса: ГМ увидит её в проверке класса.</div>`;
  }
  if (vm.needsFolderSelection) return head + `<div class="osa-empty"><strong>Выберите папку</strong>Сначала выберите папку выше, потом появятся элементы.</div>`;
  const choices = vm.choices || [];
  for (const ch of choices) rememberInsp(o, ch, kindLabel, docs.get(ch.uuid));
  if (!choices.length) return head + `<div class="osa-empty"><strong>Здесь пока пусто</strong>В выбранной папке нет ни одного элемента.</div>`;

  if (vm.grantAll) {
    const taken = n > 0;
    const poor = cost - remaining;
    return head + `<div class="osa-bundle${taken ? " is-taken" : ""}">
        <ul class="osa-bundle-list">${choices.map((ch) => `<li data-osa-insp="${esc(ch.uuid)}" tabindex="0">${esc(splitName(ch.name).name)}</li>`).join("")}</ul>
        <div class="osa-bundle-foot">
          <button type="button" class="osa-btn${taken ? "" : " is-primary"}" data-osa-shop="bundle" data-scope="${scope}" data-offer="${esc(vm.id)}">${taken ? `${ic("i-x")}Вернуть набор` : `${ic("i-plus")}Взять набор${cost ? ` · ${cost} ${unit}` : ""}`}</button>
          ${!taken && poor > 0 ? tag("is-red", "", `не хватает ${poor} ${unit}`) : ""}
        </div></div>`;
  }

  const picks = (vm.picks || []).filter(Boolean);
  const limit = Number(vm.limit) || 0;
  const limitHit = !!limit && limit > 1 && picks.length >= limit;
  return head + `<div class="osa-wares" data-scroll="shelf-${scope}">${choices.map((ch) => {
    const mine = picks.includes(ch.uuid);
    let owned = "";
    if (!mine && names && names.has(norm(ch.name))) owned = "уже есть";
    const other = pickedBy.get(ch.uuid);
    if (!mine && !owned && other && other.id !== vm.id) owned = `взято: ${other.label}`;
    const doc = docs.get(ch.uuid);
    const prof = profNames && doc ? profState(profNames, weaponKind(doc)) : null;
    const poor = limit === 1 ? cost - remaining - (picks.length ? cost : 0) : cost - remaining;
    return wareHTML(ch, { scope, offer: vm.id, cost, unit, pressed: mine, owned, poor: mine ? 0 : poor, prof, limitHit });
  }).join("")}</div>`;
}

/* ================================================================== арсенал */

function kitSlotHTML(c, e, { profNames, spec }) {
  const { o } = c;
  const sh = shop(o);
  const docs = wizardDocs(c.app);
  const choices = e.choices || [];
  for (const ch of choices) rememberInsp(o, ch, e.label, docs.get(ch.uuid));
  const chosenUuid = e.selectedUuid;
  const chosen = choices.find((ch) => ch.uuid === chosenUuid) || null;
  const doc = chosen ? docs.get(chosen.uuid) : null;
  const swapped = !!e.exchanged;
  const open = sh.open === e.id && !swapped && !e.grantAll;
  const p = doc ? profState(profNames, weaponKind(doc)) : null;
  const sn = chosen ? splitName(chosen.name) : null;
  const quick = doc ? itemStats(doc).filter((s) => s.key !== "mods").slice(0, 4) : [];
  const ready = swapped || e.grantAll || !!chosen;

  let body = "";
  if (e.missingConfiguredFolder) body = `<div class="osa-empty"><strong>Папка не настроена</strong>Для этого слота в классе не указана папка.</div>`;
  else if (e.grantAll && !swapped) body = `<ul class="osa-bundle-list is-kit">${choices.map((ch) => `<li data-osa-insp="${esc(ch.uuid)}" tabindex="0">${esc(splitName(ch.name).name)}</li>`).join("")}</ul>`;
  else if (open) body = (e.needsFolderSelection ? "" : compareHTML(c, e, choices, docs, profNames)) || `<div class="osa-empty"><strong>Папка пуста</strong>Выберите другую папку выше.</div>`;

  const canChoose = !swapped && !e.grantAll && (choices.length > 1 || e.allowFolderSelection);
  const spendBlocked = swapped && (Number(spec?.spent) || 0) > (Number(spec?.budget) || 0) - (Number(e.exchangePoints) || 0);
  return `<article class="osa-kslot${open ? " is-open" : ""}${swapped ? " is-swapped" : ""}${ready ? " is-ready" : ""}" data-kslot="${esc(e.id)}">
    <div class="osa-kslot-head"><h4>${esc(e.label)}</h4>${!swapped ? profTag(p) : ""}</div>
    ${e.allowFolderSelection && !swapped ? folderChips(e, "kit") : ""}
    ${e.grantAll ? "" : `<button type="button" class="osa-kslot-item" data-osa-shop="slot" data-offer="${esc(e.id)}"${chosen ? ` data-osa-insp="${esc(chosen.uuid)}"` : ""}${canChoose ? "" : " disabled"}>
      ${chosen ? `<span class="osa-ware-kind">${esc(sn.kind || e.folderName || "")}</span><b>${esc(sn.name)}</b>`
        : swapped ? `<span class="osa-ware-kind">${esc(e.folderName || "")}</span><b>Сдано за О.Э.</b>`
        : `<span class="osa-ware-kind">${esc(e.folderName || "")}</span><b>${choices.length ? "Выбрать…" : "—"}</b>`}
    </button>`}
    ${chosen && !open && !swapped && quick.length ? `<div class="osa-kslot-stats">${quick.map((s) => `<span>${esc(s.short)}<b>${esc(s.value)}</b></span>`).join("")}</div>` : ""}
    ${body}
    <div class="osa-kslot-foot">
      ${canChoose ? `<button type="button" class="osa-chip${open ? " is-on" : ""}" data-osa-shop="slot" data-offer="${esc(e.id)}">${open ? `${ic("i-check")}Готово` : `${ic("i-swap")}${chosen ? "Сменить" : "Выбрать"}`}</button>` : ""}
      ${e.exchangeable ? `<button type="button" class="osa-swapcoin" aria-pressed="${swapped}" data-osa-shop="swap" data-offer="${esc(e.id)}"${spendBlocked ? ' data-blocked="1"' : ""}>${ic("i-coin")}${swapped ? `Сдано: +${esc(e.exchangePoints)} О.Э.` : `Сдать за ${esc(e.exchangePoints)} О.Э.`}</button>` : ""}
    </div>
  </article>`;
}

function compareHTML(c, e, choices, docs, profNames) {
  if (!choices.length) return "";
  const list = choices.map((ch) => ({ ch, doc: docs.get(ch.uuid) }));
  const cols = compareCols(list.map((x) => x.doc).filter(Boolean));
  return `<div class="osa-compare${cols.length ? "" : " is-nocols"}" style="--cols:${Math.max(1, cols.length)}" role="listbox" aria-label="${esc(e.label)}">
    <div class="osa-compare-row is-head"><span>Предмет</span>${cols.map((col) => `<span title="${esc(col.label)}">${esc(col.short)}</span>`).join("")}<span></span></div>
    ${list.map(({ ch, doc }) => {
      const sn = splitName(ch.name);
      const stats = doc ? itemStats(doc) : [];
      const p = doc ? profState(profNames, weaponKind(doc)) : null;
      const on = ch.uuid === e.selectedUuid;
      return `<button type="button" class="osa-compare-row" role="option" aria-selected="${on}" aria-pressed="${on}" data-osa-shop="kitpick" data-offer="${esc(e.id)}" data-uuid="${esc(ch.uuid)}" data-osa-insp="${esc(ch.uuid)}">
        <span class="nm"><b>${esc(sn.name)}</b><small>${esc(sn.kind)}${p === false ? `${sn.kind ? " · " : ""}нет владения` : p ? `${sn.kind ? " · " : ""}владение есть` : ""}</small></span>
        ${cols.map((col) => { const s = stats.find((x) => x.key === col.key); return `<span class="v${s && Number.isFinite(s.n) && s.n === col.best ? " is-best" : ""}">${esc(s?.value ?? "—")}</span>`; }).join("")}
        <span class="ok">${ic("i-check")}</span>
      </button>`;
    }).join("")}
  </div>`;
}

/** Предметы с единственным вариантом выбираются сами: игроку нечего решать */
function autoPickKit(app, entries) {
  let changed = false;
  const next = dup(app.state.baseEquipmentSelections);
  for (const e of entries) {
    if (e.grantAll || e.exchanged || e.selectedUuid || e.needsFolderSelection || (e.choices || []).length !== 1) continue;
    const cur = next[e.id] || { exchanged: false, pick: "", folderPath: [] };
    cur.pick = e.choices[0].uuid;
    next[e.id] = cur;
    e.selectedUuid = cur.pick;
    e.selectedChoiceName = e.choices[0].name;
    changed = true;
  }
  if (changed) app.state.baseEquipmentSelections = next;
}

export function arsenalHTML(c, { withKit, withSpec }) {
  const { app, data, o } = c;
  const sh = shop(o);
  const base = data.baseEquipmentAllocation || {};
  const kit = withKit ? (base.entries || []) : [];
  const spec = data.specializedEquipmentAllocation || {};
  const offers = withSpec ? (spec.entries || []) : [];
  if (!kit.length && !offers.length) {
    c.footNote = "";
    return `<div class="osa-sec os-empty">Для этого класса не настроена экипировка.</div>`;
  }
  autoPickKit(app, kit);
  const profNames = [...(app.actor?.items ?? [])].filter((i) => i.type === "Skill").map((i) => i.name);
  const ids = [...(kit.length ? ["kit"] : []), ...offers.map((v) => v.id)];
  if (!ids.includes(sh.eq)) sh.eq = ids[0];
  const remaining = Number(spec.remaining) || 0;
  const swapTotal = Number(base.exchangeTotal) || 0;
  const kitDone = kit.filter((e) => e.exchanged || e.grantAll || e.selectedUuid).length;

  const rail = [
    kit.length ? '<div class="osa-rail-group">Базовая экипировка</div>' : "",
    kit.length ? railBtn({ scope: "eq", id: "kit", name: "Базовый комплект", free: true, on: sh.eq === "kit", cls: kitDone === kit.length ? "is-done" : "is-warn",
      sub: kitDone === kit.length ? `<b>${ic("i-check")}</b> все слоты` : `${kitDone} из ${kit.length} ${plural(kit.length, "слота", "слотов", "слотов")}` }) : "",
    offers.length ? '<div class="osa-rail-group">Спец. экипировка · О.Э.</div>' : "",
    ...offers.map((v) => railBtn({ scope: "eq", id: v.id, name: v.label, cost: v.cost, unit: "О.Э.", free: !Number(v.cost), on: sh.eq === v.id,
      cls: v.missingConfiguredFolder || (!v.count && !v.needsFolderSelection) ? "is-empty" : v.selectedCount ? "is-done" : "",
      sub: v.missingConfiguredFolder ? "папка не настроена" : v.selectedCount ? `<b>×${v.selectedCount}</b> взято` : v.needsFolderSelection ? "сначала папка" : !v.count ? "папка пуста" : `${v.count} ${plural(v.count, "предмет", "предмета", "предметов")}` }))
  ].join("");

  let panel;
  if (sh.eq === "kit") {
    const swaps = kit.filter((e) => e.exchangeable);
    panel = `<div class="osa-shelf-head">
        <h3>Базовый комплект</h3>
        <div class="osa-shelf-price is-free"><b>Бесплатно</b><span>${kit.length} ${plural(kit.length, "слот", "слота", "слотов")}</span></div>
        <p class="osa-shelf-rule">Выберите предмет в каждом слоте.${swaps.length && offers.length ? ` Предмет со значком монеты можно сдать: очки сразу появятся в кошельке спец. экипировки.` : ""}</p>
      </div>
      <div class="osa-kslots" data-scroll="kit">${kit.map((e) => kitSlotHTML(c, e, { profNames, spec })).join("")}</div>`;
  } else {
    const vm = offers.find((v) => v.id === sh.eq);
    panel = shelfHTML(c, vm, { scope: "eq", unit: "О.Э.", remaining, kindLabel: vm.label, profNames });
  }

  const missingKit = kit.length - kitDone;
  c.footNote = missingKit > 0 ? { warn: true, text: `Комплект: заполнено ${kitDone} из ${kit.length}` }
    : remaining < 0 ? { warn: true, text: `Перерасход ${-remaining} О.Э.` }
    : offers.length ? { warn: false, text: remaining > 0 ? `Осталось ${remaining} О.Э.` : "Все О.Э. потрачены" } : { warn: false, text: "Комплект собран" };

  const classBudget = (Number(spec.budget) || 0) - swapTotal;
  const src = offers.length && kit.some((e) => e.exchangeable)
    ? `<span>Класс <b>${classBudget}</b></span><span class="is-gold">Обмен <b>+${swapTotal}</b></span>` : "";
  return `
    ${offers.length ? walletHTML({ unit: "oe", label: "О.Э.", budget: spec.budget, spent: spec.spent, src, gold: swapTotal }) : ""}
    <div class="osa-sec osa-shop${ids.length < 2 ? " is-single" : ""}">
      ${ids.length > 1 ? `<nav class="osa-rail" role="tablist" aria-label="Категории арсенала" data-scroll="rail-eq">${rail}</nav>` : ""}
      <div class="osa-shelf" data-shelf="${esc(sh.eq)}">${panel}</div>
    </div>`;
}

/* ================================================================== досье витрины */

export function shopDossierHTML(c, step) {
  const { data } = c;
  const sh = shop(c.o);
  if (step === "op") {
    const d = data.perkAllocation || {};
    const rows = [];
    for (const v of d.courses || []) {
      if (!v.selectedCount) continue;
      if (v.grantAll) { rows.push(cartRow({ name: `Набор: ${v.label}`, from: v.folderSummary || v.label, cost: v.cost || "free", cls: v.cost ? "" : "is-free", scope: "op", offer: v.id })); continue; }
      for (const p of v.purchases || []) {
        if (!p.selectedUuid) continue;
        rows.push(cartRow({ name: splitName(p.selectedChoiceName).name, from: v.label, cost: v.cost || "free", cls: v.cost ? "" : "is-free", scope: "op", offer: v.id, uuid: p.selectedUuid }));
      }
    }
    return `${inspIdle("Наведите на элемент, здесь появится описание. Двойной клик откроет его лист.")}
      ${cartHTML({ title: "Курс бойца", count: `${Number(d.spent) || 0} / ${Number(d.budget) || 0}`, rows, empty: "Пока ничего не взято. Базовые перки класса уже выданы." })}`;
  }
  const base = data.baseEquipmentAllocation || {};
  const spec = data.specializedEquipmentAllocation || {};
  const rows = [];
  if (step === "kit" || step === "both") {
    for (const e of base.entries || []) {
      if (e.exchanged) rows.push(cartRow({ name: `${e.label}: сдано`, from: "Обмен комплекта", cost: `+${e.exchangePoints}`, cls: "is-swap", removable: false }));
      else if (e.grantAll) rows.push(cartRow({ name: `Набор: ${e.label}`, from: "Комплект", cost: "free", cls: "is-free", removable: false }));
      else if (e.selectedUuid) rows.push(cartRow({ name: splitName(e.selectedChoiceName).name, from: `${e.label} · комплект`, cost: "free", cls: "is-free", removable: false }));
    }
  }
  if (step === "spec" || step === "both") {
    for (const v of spec.entries || []) {
      if (!v.selectedCount) continue;
      if (v.grantAll) { rows.push(cartRow({ name: `Набор: ${v.label}`, from: v.label, cost: v.cost || "free", cls: "is-oe", scope: "eq", offer: v.id })); continue; }
      for (const p of v.purchases || []) if (p.selectedUuid) rows.push(cartRow({ name: splitName(p.selectedChoiceName).name, from: v.label, cost: v.cost || "free", cls: "is-oe", scope: "eq", offer: v.id, uuid: p.selectedUuid }));
    }
  }
  const count = step === "kit" ? `${rows.length}` : `${Number(spec.spent) || 0} / ${Number(spec.budget) || 0} О.Э.`;
  void sh;
  return `${inspIdle("Наведите на предмет: здесь будут его характеристики и описание. Двойной клик откроет лист.")}
    ${cartHTML({ title: "Арсенал", count, rows, empty: "Слоты комплекта пока пусты." })}`;
}

/* ================================================================== клики */

function allocFor(data, scope) {
  if (scope === "op") return { alloc: data.perkAllocation || {}, list: data.perkAllocation?.courses || [], unit: "О.П." };
  if (scope === "eq") return { alloc: data.specializedEquipmentAllocation || {}, list: data.specializedEquipmentAllocation?.entries || [], unit: "О.Э." };
  return { alloc: data.baseEquipmentAllocation || {}, list: data.baseEquipmentAllocation?.entries || [], unit: "" };
}

function writeOffer(app, scope, id, fn) {
  const key = SHOP_KEYS[scope];
  const next = dup(app.state[key]);
  const cur = next[id] || (scope === "kit" ? { exchanged: false, pick: "", folderPath: [] } : { count: 0, picks: [] });
  fn(cur);
  if (scope !== "kit") {
    cur.picks = (cur.picks || []).map(String);
    if (!cur.count && !(Array.isArray(cur.folderPath) && cur.folderPath.length)) delete next[id];
    else next[id] = cur;
  } else next[id] = cur;
  app.state[key] = next;
}

function fly(fromRect, toEl, { coin = false, text = "" } = {}) {
  if (!fromRect || !toEl || reduced()) return;
  const to = toEl.getBoundingClientRect();
  const el = document.createElement("div");
  el.className = coin ? "osa-fly is-coin" : "osa-fly";
  if (text) el.textContent = text;
  // жетон живёт в body, а цвет игрока задан на окне: переносим его
  const cs = getComputedStyle(toEl);
  for (const k of ["--accent", "--accent-rgb"]) { const v = cs.getPropertyValue(k).trim(); if (v) el.style.setProperty(k, v); }
  document.body.appendChild(el);
  const x0 = fromRect.left + fromRect.width / 2, y0 = fromRect.top + fromRect.height / 2;
  const x1 = to.left + to.width / 2, y1 = to.top + to.height / 2;
  const mx = (x0 + x1) / 2, my = Math.min(y0, y1) - 80;
  const r = coin ? "" : " rotate(45deg)";
  const a = el.animate([
    { transform: `translate(${x0}px, ${y0}px)${r} scale(0.5)`, opacity: 0 },
    { transform: `translate(${mx}px, ${my}px)${r} scale(1.25)`, opacity: 1, offset: 0.42 },
    { transform: `translate(${x1}px, ${y1}px)${r} scale(0.7)`, opacity: 1 }
  ], { duration: coin ? 620 : 540, easing: "cubic-bezier(.3,.7,.2,1)" });
  const done = () => { if (!el.isConnected) return; el.remove(); toEl.animate?.([{ transform: "scale(1.04)" }, { transform: "none" }], { duration: 220, easing: "cubic-bezier(.34,1.56,.64,1)" }); };
  a.onfinish = done;
  a.oncancel = () => el.remove();
  // страховка: если кадры не идут (фоновая вкладка), жетон не должен висеть поверх окна
  setTimeout(() => el.remove(), 1200);
}

/** Рельс не выше видимой части окна, иначе нижние варианты уходят под подвал; следит за размером окна. */
function fitRail(form, o) {
  o.railRO?.disconnect?.();
  o.railRO = null;
  const body = form.querySelector(".os-ccw-body");
  const rails = [...form.querySelectorAll(".osa-rail")];
  if (!body || !rails.length) return;
  let last = 0;
  const apply = () => {
    const h = Math.max(200, body.clientHeight - 28);
    if (h === last) return;
    last = h;
    rails.forEach((r) => { r.style.maxHeight = `${h}px`; });
  };
  apply();
  // запись стиля — в следующем кадре, чтобы наблюдатель не зацикливался («ResizeObserver loop completed…»)
  if (typeof ResizeObserver === "function") { o.railRO = new ResizeObserver(() => requestAnimationFrame(apply)); o.railRO.observe(body); }
}

/**
 * Слушатели витрины. env: { o, fx, rerender(app), deny(app, opts) }.
 */
export function bindShop(app, form, env) {
  const { o, fx } = env;
  fitRail(form, o);
  const sh = shop(o);
  const data = env.data;
  const denyEl = (el, text = "", target = ".osa-wallet") => {
    if (el) fx.replay(el, "is-deny");
    env.deny(app, { text, target, trauma: 0.22 });
  };

  form.querySelectorAll("[data-osa-shop]").forEach((el) => {
    const act = el.dataset.osaShop;
    el.addEventListener("click", (ev) => {
      ev.preventDefault();
      const kbd = ev.detail === 0;
      const from = kbd ? null : el.getBoundingClientRect();
      const scope = el.dataset.scope || "kit";
      const id = el.dataset.offer || el.dataset.id || "";
      if (act === "rail") {
        if (scope === "op" ? sh.op === id : sh.eq === id) return;
        if (scope === "op") sh.op = id; else { sh.eq = id; sh.open = ""; }
        sfx("moveLow");
        o.post.push((f) => fx.replay(f.querySelector(".osa-shelf"), "is-in"));
        env.rerender(app);
        return;
      }
      const { alloc, list, unit } = allocFor(data, act === "slot" || act === "kitpick" || act === "swap" ? "kit" : scope);
      const vm = list.find((v) => v.id === id);
      if (!vm) return;
      const remaining = Number(alloc.remaining) || 0;
      const cost = Number(vm.cost) || 0;

      if (act === "folder") {
        const level = Math.max(0, Number(el.dataset.level) || 0);
        const value = String(el.dataset.value || "");
        writeOffer(app, scope, id, (cur) => {
          const basePath = Array.isArray(cur.folderPath) && cur.folderPath.length ? cur.folderPath : (vm.raw?.folderPath || []);
          // родительский путь уровня надёжнее сохранённого: учитывает автоспуск в единственную подпапку
          const path = el.dataset.parent !== undefined
            ? String(el.dataset.parent).split("/").filter(Boolean)
            : basePath.map(String).filter(Boolean).slice(0, level);
          if (value) path.push(value);
          cur.folderPath = path;
          if (scope === "kit") cur.pick = "";
          else { cur.picks = []; cur.count = 0; }
        });
        sfx("toggleLow", 1);
        env.rerender(app);
        return;
      }

      if (act === "ware" || act === "unpick") {
        const uuid = el.dataset.uuid || "";
        const picks = (vm.picks || []).filter(Boolean);
        const has = uuid ? picks.indexOf(uuid) : (vm.selectedCount ? 0 : -1);
        if (has >= 0 || act === "unpick") {
          writeOffer(app, scope, id, (cur) => {
            if (vm.grantAll || !uuid) { cur.count = 0; cur.picks = []; return; }
            const p = (cur.picks || []).map(String).filter(Boolean);
            const i = p.indexOf(uuid);
            if (i >= 0) p.splice(i, 1);
            cur.picks = p;
            cur.count = p.length;
          });
          sfx("pointRemove");
          env.rerender(app);
          return;
        }
        if (el.getAttribute("aria-disabled") === "true") { denyEl(el, "", ".osa-shelf-head"); return; }
        const limit = Number(vm.limit) || 0;
        if (limit === 1 && picks.length) {
          writeOffer(app, scope, id, (cur) => { cur.picks = [uuid]; cur.count = 1; });
          sfx("cardPick");
          o.post.push((f) => fly(from, f.querySelector(`.osa-cart li[data-cart="${CSS.escape(`${id}|${uuid}`)}"]`), { coin: scope === "eq" }));
          env.rerender(app);
          return;
        }
        if (limit && picks.length >= limit) { denyEl(el, `Этот вариант можно взять не больше ${limit} раз.`); return; }
        if (cost > remaining) { denyEl(el, `Не хватает ${cost - remaining} ${unit}`); return; }
        writeOffer(app, scope, id, (cur) => {
          const p = (cur.picks || []).map(String).filter(Boolean);
          p.push(uuid);
          cur.picks = p;
          cur.count = p.length;
        });
        const spent = Number(alloc.spent) || 0;
        const budget = Number(alloc.budget) || 0;
        sfx("spend", (spent + cost) / Math.max(1, budget));
        o.post.push((f) => {
          const row = f.querySelector(`.osa-cart li[data-cart="${CSS.escape(`${id}|${uuid}`)}"]`);
          row?.classList.add("is-new");
          fly(from, row, { coin: scope === "eq", text: scope === "eq" && cost ? String(cost) : "" });
          [...f.querySelectorAll(".osa-wallet-pips i")].slice(spent, spent + cost).forEach((p, i) => setTimeout(() => fx.replay(p, "is-pop"), i * 60));
          if (budget && spent + cost === budget) { fx.flash("is-accent"); sfx("levelUpLow"); }
        });
        env.rerender(app);
        return;
      }

      if (act === "bundle") {
        if (vm.selectedCount) {
          writeOffer(app, scope, id, (cur) => { cur.count = 0; cur.picks = []; });
          sfx("pointRemove");
        } else {
          if (cost > remaining) { denyEl(el, `Не хватает ${cost - remaining} ${unit}`); return; }
          writeOffer(app, scope, id, (cur) => { cur.count = 1; cur.picks = []; });
          sfx("spend", 1);
          o.post.push((f) => { fx.replay(f.querySelector(".osa-bundle"), "is-in"); fly(from, f.querySelector(`.osa-cart li[data-cart="${CSS.escape(`${id}|`)}"]`), { coin: scope === "eq" }); });
        }
        env.rerender(app);
        return;
      }

      if (act === "slot") {
        sh.open = sh.open === id ? "" : id;
        sfx(sh.open ? "popupLow" : "moveLow");
        env.rerender(app);
        return;
      }

      if (act === "kitpick") {
        const uuid = el.dataset.uuid || "";
        writeOffer(app, "kit", id, (cur) => { cur.pick = uuid; });
        sh.open = "";
        sfx("cardPick");
        o.post.push((f) => fx.replay(f.querySelector(`.osa-kslot[data-kslot="${CSS.escape(id)}"]`), "is-in"));
        env.rerender(app);
        return;
      }

      if (act === "swap") {
        const on = !vm.exchanged;
        if (!on && el.dataset.blocked) { denyEl(el, "Эти О.Э. уже потрачены: сначала верните покупку спец. экипировки."); return; }
        writeOffer(app, "kit", id, (cur) => { cur.exchanged = on; });
        if (on && sh.open === id) sh.open = "";
        sfx(on ? "exchange" : "ripLow");
        if (on) o.post.push((f) => {
          const pips = f.querySelectorAll(".osa-wallet-pips i");
          const target = pips[(Number(data.specializedEquipmentAllocation?.budget) || 0) + (Number(vm.exchangePoints) || 0) - 1] || f.querySelector(".osa-wallet");
          fly(from, target, { coin: true, text: `+${vm.exchangePoints}` });
          setTimeout(() => fx.replay(target, "is-pop"), reduced() ? 0 : 600);
          fx.replay(f.querySelector(`.osa-kslot[data-kslot="${CSS.escape(id)}"]`), "is-flip");
        });
        env.rerender(app);
      }
    });
    if (act === "ware") {
      el.addEventListener("contextmenu", (ev) => {
        if (el.getAttribute("aria-pressed") !== "true") return;
        ev.preventDefault();
        el.click();
      });
    }
  });

  // двойной клик: лист предмета
  form.querySelectorAll("[data-osa-insp]").forEach((el) => {
    el.addEventListener("dblclick", async (ev) => {
      ev.preventDefault();
      const uuid = el.dataset.osaInsp;
      try { (await fromUuid(uuid))?.sheet?.render(true); } catch (e) { notify("Не удалось открыть лист.", "warning"); }
    });
    const show = () => {
      const info = sh.insp.get(el.dataset.osaInsp);
      const box = form.querySelector(".osa-insp");
      if (!info || !box) return;
      box.classList.remove("is-idle");
      box.innerHTML = inspInner(info);
    };
    el.addEventListener("pointerenter", show);
    el.addEventListener("focus", show);
  });
}
