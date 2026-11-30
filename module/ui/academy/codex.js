/* Листы класса и расы в стиле «Арсенала»: шапка-досье, вкладки с курсором цвета игрока, режим правки.
   Просмотр — «Кодекс»: описание читается как статья, конструкторы видны карточками выборов.
   Правка — те же конструкторы с полями. Классы элементов, name и data-атрибуты из class-sheet.hbs и Race-sheet.hbs сохранены,
   поэтому activateListeners OrderClassSheet / OrderRaceSheet / OrderItemSheet работают без изменений.
   Если разметка не построилась, лист открывается системным шаблоном. */

import OrderClassSheet from "../../sheets/OrderClassSheet.js";
import OrderRaceSheet from "../../sheets/OrderRaceSheet.js";
import { osiApplyScheme } from "../../sheets/OrderItemSheetX.js";
import { ensureOsaSprite, ic } from "./sprite.js";
import { OsaFx, esc, calm, signed, reflow } from "./fx.js";
import { sfx, toggleSound, syncSoundButtons, OrderSfx } from "./sfx.js";
import { charLabel, pad2 } from "./kit.js";
import { ensurePackIndex, packIndexSync, splitName, plural } from "./progress.js";

export const SHELL = "systems/Order/templates/academy/shell.hbs";

const SIGILS = ["sig-blade", "sig-shield", "sig-scope", "sig-eye", "sig-pulse", "sig-rune"];
const sigilFor = (name) => {
  let h = 0;
  for (const ch of String(name || "")) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return SIGILS[h % SIGILS.length];
};

const TYPE_OF = { course: "course", baseeq: "baseEquipment", speceq: "specializedEquipment" };

const KIND = {
  course: { rows: "specializedCourseRows", attr: "data-course-id", unit: "О.П.", title: "Специализированный курс бойца", empty: "Пока нет ни одного выбора специализированного курса.", noun: "элемент",
    help: "Если чекбокс «Всё содержимое папки» выключен — в помощнике игрок выберет 1 конкретный элемент из этой папки. Если включен — получит всю выбранную папку целиком. Чекбокс «Разрешить выбор папки в помощнике» включает свободный выбор папки/подпапки уже при создании персонажа." },
  baseeq: { rows: "baseEquipmentRows", attr: "data-equipment-id", unit: "", title: "Базовая экипировка бойца", empty: "Пока нет ни одного выбора базовой экипировки.", noun: "предмет",
    help: "Если чекбокс «Всё содержимое папки» выключен — в помощнике игрок выберет 1 конкретный предмет из этой папки. Если включен — получит всю выбранную папку целиком. Чекбокс обмена позволит отказаться от этого выбора и получить указанное количество О.Э. на следующем шаге специализированной экипировки." },
  speceq: { rows: "specializedEquipmentRows", attr: "data-equipment-id", unit: "О.Э.", title: "Специализированная экипировка бойца", empty: "Пока нет ни одного выбора специализированной экипировки.", noun: "предмет",
    help: "Если чекбокс «Всё содержимое папки» выключен — в помощнике игрок выберет 1 конкретный предмет из этой папки. Если включен — получит всю выбранную папку целиком. Этот выбор тратит указанное количество О.Э. и может покупаться несколько раз, пока хватает очков." }
};

const RACE_FIELDS = [
  ["size", "Размер"], ["looks", "Внешний вид"], ["distinctiveTraits", "Отличительные черты"], ["predispositions", "Предрасположенности"],
  ["culture", "Культура"], ["stereotypes", "Стереотипы"], ["placeInModernSociety", "Место в современном обществе"]
];

/* ================================================================== общие куски */

function advText(a) {
  try {
    const out = Handlebars.helpers?.formatAdditionalAdvantage?.(a);
    const s = out?.toString?.() ?? "";
    if (s) return s;
  } catch (e) { /* ниже — простой вид */ }
  return `${charLabel(a?.Characteristic)} ${a?.Value ?? ""}`.trim();
}

/** Простой бонус {Characteristic, Value} — название и знак числом; остальное — текст системного форматтера */
function advHTML(a) {
  const simple = a && a.Characteristic !== undefined && !a.flexible && !Array.isArray(a.characters) && !Array.isArray(a.options) && !Array.isArray(a.alternative);
  if (simple) {
    const v = Number(a.Value) || 0;
    return `${esc(charLabel(a.Characteristic))} <b class="${v < 0 ? "is-neg" : ""}">${signed(v)}</b>`;
  }
  return esc(advText(a));
}

const sec = (title, inner, { i = 0, count, act = "", cls = "" } = {}) => `<section class="osi-sec ${cls}" style="--i:${i}">
  <h2 class="osi-h3"><span>${title}</span>${count != null ? `<b>${count}</b>` : ""}${act ? `<span class="osi-h3-act">${act}</span>` : ""}</h2>
  ${inner}</section>`;

function listHTML({ items, rowCls, linkCls, idAttr, delCls, array, empty, icon, canEdit }) {
  return (items || []).length ? items.map((x) => `
    <div class="${rowCls} os-row osk-row" ${idAttr}="${esc(x._id)}">
      <i class="osk-row-ic" aria-hidden="true">${ic(icon)}</i>
      <span class="${linkCls}" ${idAttr}="${esc(x._id)}" role="link" tabindex="0">${esc(x.name)}</span>
      ${canEdit ? `<button type="button" class="${delCls} os-small-btn is-danger osi-edit-reveal" data-array="${array}" data-id="${esc(x._id)}">${ic("i-x")}Удалить</button>` : ""}
    </div>`).join("") : `<div class="os-empty">${empty}</div>`;
}

const dropAreaHTML = (cls, text, canEdit) => (canEdit ? `<div class="drop-area ${cls} osk-drop osi-edit-reveal">${ic("i-tray")}<p class="os-help">${text}</p></div>` : "");

function advSecHTML(s, canEdit, i) {
  const list = Array.isArray(s.additionalAdvantages) ? s.additionalAdvantages : [];
  const pills = list.map((a, idx) => `<div class="advantage-char os-pill" data-index="${idx}"><span class="os-pill-text">${advHTML(a)}</span>${canEdit
    ? `<a type="button" class="advantage-remove-characteristic os-pill-action" role="button" tabindex="0" aria-label="Удалить параметр">${ic("i-x")}</a>` : ""}</div>`).join("");
  return sec("Параметры", `<div class="additional-advantages os-pill-list">${pills || '<div class="os-empty">Нет параметров</div>'}</div>`,
    { i, count: list.length, act: canEdit ? `<button type="button" class="modify-advantage-button os-small-btn is-add osi-edit-reveal">${ic("i-plus")}Параметр</button>` : "", cls: "advantage-field" });
}

function tabsHTML(tabs, cur) {
  return `<nav class="osi-tabs-wrap">
    <div class="osi-tabs" role="tablist" aria-label="Разделы">
      ${tabs.map(([id, label, n], i) => `<a class="osi-tab item${id === cur ? " active" : ""}" data-tab="${id}" role="tab" aria-selected="${id === cur}" tabindex="${id === cur ? 0 : -1}" style="--i:${i}">${label}${n !== "" ? `<b>${n}</b>` : ""}</a>`).join("")}
      <i class="osi-tab-cursor" aria-hidden="true"></i>
    </div>
  </nav>`;
}

function artHTML(data, { emblem }) {
  const it = data.item;
  return `<div class="osi-art${emblem ? " is-emblem" : " is-paper"}">
    <div class="osi-art-frame"><img class="os-item-img" src="${esc(it.img)}" alt="" data-edit="img" title="${esc(it.name)}" /></div>
    <i class="osi-art-corner"></i><i class="osi-art-tick"></i>
    ${data.osCanEdit ? `<button type="button" class="osi-art-edit" aria-label="Сменить изображение" title="Сменить изображение">${ic("i-image")}</button>` : ""}
  </div>`;
}

function nameHTML(data) {
  const name = String(data.item?.name ?? "");
  const len = name.length;
  const size = len <= 14 ? 44 : len <= 22 ? 36 : len <= 32 ? 30 : 24;
  return `<h1 class="os-item-title"><input name="name" type="text" value="${esc(name)}" placeholder="${esc(game.i18n?.localize?.("Name") ?? "Название")}" aria-label="Название" style="--name-size:${size}px" /></h1>`;
}

const stat = (name, label, value, { type = "number", key = name, extra = "" } = {}) => `
  <tr class="osi-stat${type === "text" ? " is-text" : ""}" data-stat="${key}"><th><label class="osi-label">${label}</label></th>
    <td><div class="osi-stat-val">${name
      ? `<input name="${name}" type="${type}" value="${esc(value ?? "")}" ${extra} aria-label="${label}" />`
      : `<output>${esc(value)}</output>`}</div></td></tr>`;

function shell({ kind, data, tabs, tab, head, panes, hint, code }) {
  const canEdit = !!data.osCanEdit;
  return `
    <form class="${esc(data.cssClass ?? "")} ${kind} os-item-form osi-form osk-form${canEdit ? "" : " os-edit-locked"}" autocomplete="off">
      ${head}
      ${tabsHTML(tabs, tab)}
      <section class="os-item-body osi-body">
        ${tabs.map(([id]) => `<div class="osi-pane${id === tab ? " active" : ""}" data-pane="${id}" role="tabpanel">${panes[id] ?? ""}</div>`).join("")}
        <div class="osi-wipe" aria-hidden="true"><i></i><i></i></div>
      </section>
      <footer class="osi-hint" aria-live="off">
        <div class="osi-hint-text">${hint}</div>
        <span class="osi-hint-code">${code}</span>
      </footer>
    </form>`;
}

function hintFor(sheet, canEdit, dropText) {
  if (!sheet.isEditable) return `<span>${ic("i-eye")}Только просмотр</span>`;
  return canEdit
    ? `<span>${ic("i-edit")}Правка: изменения сохраняются сразу</span><span><kbd>Перетащить</kbd>${dropText}</span>`
    : `<span>${ic("i-eye")}Кодекс: правка открывается кнопкой Edit в шапке</span>`;
}

/* ================================================================== класс */

function classTabs(data) {
  const s = data.data ?? {};
  return [
    ["codex", "Кодекс", (s.Skills?.length || 0) + (s.basePerks?.length || 0)],
    ["course", "Курс О.П.", data.specializedCourseRows?.length || 0],
    ["gear", "Экипировка", (data.baseEquipmentRows?.length || 0) + (data.specializedEquipmentRows?.length || 0)],
    ["bonus", "Бонусы", s.additionalAdvantages?.length || 0]
  ];
}

function classHTML(sheet, data) {
  const s = data.data ?? {};
  const canEdit = !!data.osCanEdit;
  const tabs = classTabs(data);
  if (!tabs.some(([id]) => id === sheet._oskTab)) sheet._oskTab = tabs[0][0];
  const rowsTotal = (data.specializedCourseRows?.length || 0) + (data.baseEquipmentRows?.length || 0) + (data.specializedEquipmentRows?.length || 0);
  const num = 'data-dtype="Number" min="0" step="1"';
  const head = `
    <header class="sheet-header os-item-header osi-head osk-head">
      ${artHTML(data, { emblem: true })}
      <div class="osi-headmeta">
        ${nameHTML(data)}
        <div class="osi-subline">
          <span class="osi-typeplate"><svg class="sig" viewBox="0 0 200 200" aria-hidden="true"><use href="#osa-${sheet._oskSigil}"/></svg>Класс</span>
          <span class="osi-typeplate-sub">Навыков ${s.Skills?.length || 0} · Базовых перков ${s.basePerks?.length || 0}</span>
        </div>
        <table class="osi-stats"><tbody>
          ${stat("data.perkPointBudget", "Всего О.П.", s.perkPointBudget, { extra: num })}
          ${stat("data.equipmentPointBudget", "Всего О.Э.", s.equipmentPointBudget, { extra: num })}
          ${stat("", "Выборов", rowsTotal, { key: "rows" })}
        </tbody></table>
      </div>
      <div class="osi-headside">${wizardStepsHTML(data)}</div>
    </header>`;
  const panes = {
    codex: classCodexHTML(data, canEdit),
    course: budgetNoteHTML(data, "course") + (data.osIsGM ? checksHTML(data, "course", canEdit) : "") + ctorHTML(data, "course", canEdit),
    gear: budgetNoteHTML(data, "gear") + (data.osIsGM ? checksHTML(data, "gear", canEdit) : "") + ctorHTML(data, "baseeq", canEdit) + ctorHTML(data, "speceq", canEdit),
    bonus: bonusHTML(data, canEdit)
  };
  return shell({ kind: "class", data, tabs, tab: sheet._oskTab, head, panes, hint: hintFor(sheet, canEdit, "навык или перк в ячейку"), code: "ОПБСАН · КЛАСС" });
}

/* какие шаги класс добавит в помощник создания: та же проверка, что _classHas*Allocation мастера */
function wizardStepsHTML(data) {
  const s = data.data ?? {};
  const pp = Number(s.perkPointBudget) || 0, ep = Number(s.equipmentPointBudget) || 0;
  const course = data.specializedCourseRows?.length || 0, base = data.baseEquipmentRows?.length || 0, spec = data.specializedEquipmentRows?.length || 0;
  const steps = [
    ["Распределение О.П.", pp > 0 || course > 0, `${pp} О.П.`],
    ["Базовая экипировка", base > 0, `${base} выб.`],
    ["Спец. экипировка", spec > 0, `${ep} О.Э.`]
  ];
  return `<div class="osk-steps" aria-label="Шаги в помощнике создания">
    <span class="osk-steps-title">${ic("i-academy")}В помощнике</span>
    <ol>${steps.map(([t, on, m]) => `<li class="${on ? "is-on" : "is-off"}"><i aria-hidden="true">${on ? ic("i-check") : ""}</i><span>${t}</span><b>${on ? m : "нет"}</b></li>`).join("")}</ol>
  </div>`;
}

function classCodexHTML(data, canEdit) {
  const s = data.data ?? {};
  return `<div class="osi-grid2">
    <div>${sec("Описание", `<textarea name="data.description" class="os-textarea osi-desc osk-fit osk-article" placeholder="${canEdit ? "Описание класса" : "—"}">${esc(s.description ?? "")}</textarea>`, { i: 0 })}</div>
    <div>
      ${sec("Навыки", `${dropAreaHTML("skills-drop", "Перетащи навык сюда", canEdit)}
        <div class="skills-list os-list osi-list">${listHTML({ items: s.Skills, rowCls: "skill-row", linkCls: "skill-link", idAttr: "data-skill-id", delCls: "delete-skill-button", array: "Skills", empty: "Нет навыков", icon: "i-tech", canEdit })}</div>
        <div class="os-field osi-pick-count"><label>Сколько навыков выбирает игрок</label><input name="data.skillPickCount" type="number" min="1" step="1" value="${esc(Math.max(1, Number(s.skillPickCount) || 1))}" data-type="Number" /></div>
        <p class="os-help osi-help">Версии одного навыка, например «Огонь на подавление» и «Огонь на подавление (Приговор)», выбираются вместе как один навык. Перетащи сюда все версии.</p>`,
        { i: 1, count: s.Skills?.length || 0 })}
      ${sec("Перки", `${dropAreaHTML("perks-drop", "Перетащи перк сюда", canEdit)}
        <div class="perks-list os-list osi-list">${listHTML({ items: s.basePerks, rowCls: "perk-row", linkCls: "perk-link", idAttr: "data-perk-id", delCls: "delete-perk-button", array: "basePerks", empty: "Нет перков", icon: "i-chevron", canEdit })}</div>
        <p class="os-help osi-help">Это базовые перки класса. Они автоматически передаются персонажу как раньше.</p>`, { i: 2, count: s.basePerks?.length || 0 })}
    </div>
  </div>`;
}

function budgetNoteHTML(data, which) {
  const s = data.data ?? {};
  const course = which === "course";
  const swap = (data.baseEquipmentRows || []).some((r) => r.canExchangeForEquipmentPoints);
  const num = course
    ? `<b>${Number(s.perkPointBudget) || 0}</b><span>О.П. у класса</span>`
    : `<b>${Number(s.equipmentPointBudget) || 0}</b><span>О.Э. у класса</span>${swap ? "<em>+ обмены базовой экипировки</em>" : ""}`;
  return `<div class="osi-sec osk-budget" style="--i:0">
    <div class="osk-budget-num">${num}</div>
    <p class="os-help osi-help">${course
      ? "После выбора класса в помощнике создания персонажа откроется шаг распределения О.П., если здесь больше 0 или ниже добавлены варианты специализированного курса. Бюджет меняется в шапке листа."
      : "Аналогично О.Э. используются на шаге специализированной экипировки и могут увеличиваться за счёт обмена базовой экипировки. Бюджет меняется в шапке листа."}</p>
  </div>`;
}

function ctorHTML(data, kind, canEdit) {
  const k = KIND[kind];
  const rows = data[k.rows] || [];
  const add = canEdit ? `<button type="button" class="os-small-btn is-add os-${kind}-add osi-edit-reveal">${ic("i-plus")}Добавить выбор</button>` : "";
  const body = rows.length
    ? `<div class="osk-rows">${rows.map((r, i) => (canEdit ? rowEditHTML(data, kind, r, i) : rowCodexHTML(data, kind, r, i))).join("")}</div>`
    : `<div class="os-empty">${k.empty}</div>`;
  return sec(k.title, body + (canEdit && rows.length ? `<p class="os-help osi-help">${k.help}</p>` : ""), { i: 1, count: rows.length, act: add, cls: `osk-ctor osk-ctor--${kind}` });
}

const packLabel = (data, value) => (data.perkPackOptions || []).find((p) => p.value === value)?.label || value || "";

/** Что лежит прямо в папке варианта (мастер берёт только её, без подпапок). null — индекс ещё не загружен. */
function folderContents(r) {
  const ix = packIndexSync(r.packCollection);
  if (!ix) return null;
  const path = (r.folderPath || []).map(String).filter(Boolean);
  const fid = String(r.folderId || path[path.length - 1] || "");
  if (!fid) return { n: 0, names: [], sub: 0, none: true };
  const direct = fid === "__root__" ? ix.entries.filter((e) => !e.folder) : ix.entries.filter((e) => e.folder === fid);
  const sub = fid === "__root__" ? 0 : [...ix.folders.values()].filter((f) => f.parent === fid).length;
  return { n: direct.length, names: direct.map((e) => e.name), sub, none: false };
}

function rowLimitText(kind, r) {
  if (kind === "baseeq") return "";
  if (r.required) return "обязательный, 1 бесплатно";
  if (r.grantAllFromFolder) return "набор, 1 раз";
  const lim = Number(r.limit) || 0;
  if (lim) return lim === 1 ? "1 раз" : `до ${lim} раз`;
  return (Number(r.cost) || 0) <= 0 ? "бесплатно, 1 раз" : "без лимита";
}

/** Ошибки и предупреждения настройки класса. level: err | warn | info; fix: быстрая правка */
function classChecks(data, which) {
  const s = data.data ?? {};
  const out = [];
  const kinds = which === "course" ? ["course"] : ["baseeq", "speceq"];
  const basePerkNames = new Set((s.basePerks || []).map((p) => String(p?.name || "").trim().toLowerCase()).filter(Boolean));
  for (const kind of kinds) {
    const k = KIND[kind];
    const budget = kind === "course" ? Number(s.perkPointBudget) || 0 : Number(s.equipmentPointBudget) || 0;
    (data[k.rows] || []).forEach((r, i) => {
      const name = r.title || `${k.title.split(" ")[0]} · выбор ${pad2(r.__index ?? i + 1)}`;
      const at = { kind, id: r.id, name };
      if (!r.packCollection) { out.push({ ...at, level: "err", text: "не выбран компендиум" }); return; }
      const hasFolder = !!(r.folderId || (r.folderPath || []).length);
      if (!hasFolder && !r.allowFolderChoiceInWizard) out.push({ ...at, level: "err", text: "не выбрана папка: игрок увидит пустой вариант", fix: { label: "Папку выбирает игрок", patch: { allowFolderChoiceInWizard: true } } });
      const fc = hasFolder ? folderContents(r) : null;
      if (fc && !fc.none && !fc.n) out.push({ ...at, level: "err", text: fc.sub ? `в папке нет элементов, они лежат в ${fc.sub} ${plural(fc.sub, "подпапке", "подпапках", "подпапках")}` : "папка пуста", fix: fc.sub ? { label: "Подпапку выбирает игрок", patch: { allowFolderChoiceInWizard: true } } : null });
      if (kind !== "baseeq" && !r.required) {
        const cost = Number(r.cost) || 0;
        if (budget && cost > budget) out.push({ ...at, level: "err", text: `цена ${cost} больше бюджета класса (${budget})`, fix: { label: `Цена ${budget}`, patch: { cost: budget } } });
        else if (!budget && cost > 0) out.push({ ...at, level: "warn", text: `цена ${cost}, а бюджет класса 0: купить не получится` });
        if (cost <= 0 && !Number(r.limit) && !r.grantAllFromFolder) out.push({ ...at, level: "info", text: "бесплатный вариант без лимита: мастер даст взять его 1 раз", fix: { label: "Сделать обязательным", patch: { required: true } } });
      }
      if (kind === "course" && fc && basePerkNames.size) {
        const dup = fc.names.filter((n) => basePerkNames.has(String(n).trim().toLowerCase()));
        if (dup.length) out.push({ ...at, level: "info", text: `в папке есть базовые перки класса (${dup.slice(0, 3).map((n) => splitName(n).name).join(", ")}${dup.length > 3 ? "…" : ""}): у игрока они отмечены «уже есть»` });
      }
    });
  }
  if (which === "gear") {
    const swaps = (data.baseEquipmentRows || []).filter((r) => r.canExchangeForEquipmentPoints);
    if (swaps.length && !(data.specializedEquipmentRows || []).length) out.push({ kind: "baseeq", id: swaps[0].id, name: "Обмен", level: "warn", text: "базовую экипировку можно сдать за О.Э., но спец. экипировки нет: очки некуда потратить" });
  }
  if (which === "course") {
    const req = (data.specializedCourseRows || []).filter((r) => r.required).length;
    if (req > 1) out.push({ kind: "course", id: "", name: "Базовый курс", level: "info", text: `обязательных выборов ${req}: игрок сделает каждый` });
  }
  return out;
}

function checksHTML(data, which, canEdit) {
  const list = classChecks(data, which);
  const errs = list.filter((c) => c.level === "err").length;
  const warns = list.filter((c) => c.level === "warn").length;
  const head = errs ? `${ic("i-alert")}Ошибок настройки: <b>${errs}</b>${warns ? `, предупреждений: <b>${warns}</b>` : ""}`
    : warns ? `${ic("i-alert")}Предупреждений: <b>${warns}</b>` : `${ic("i-check")}Настройка в порядке: помощник покажет все варианты`;
  return `<div class="osi-sec osk-audit${errs ? " is-err" : warns ? " is-warn" : " is-ok"}" style="--i:0" aria-live="polite">
    <div class="osk-audit-head">${head}</div>
    ${list.length ? `<ul>${list.map((c) => `<li class="is-${c.level}"><b>${esc(c.name)}</b><span>${esc(c.text)}</span>
      ${canEdit && c.fix ? `<button type="button" class="os-small-btn osk-fix" data-osk-fix="${esc(JSON.stringify(c.fix.patch))}" data-osk-kind="${c.kind}" data-osk-row="${esc(c.id)}">${ic("i-check")}${esc(c.label || c.fix.label)}</button>` : ""}
      ${c.id ? `<button type="button" class="osk-jump" data-osk-jump="${esc(c.id)}" aria-label="Показать выбор">${ic("i-arrow-r")}</button>` : ""}</li>`).join("")}</ul>` : ""}
  </div>`;
}

function seesHTML(kind, r) {
  const fc = folderContents(r);
  if (!r.packCollection) return "";
  if (r.allowFolderChoiceInWizard && !(r.folderId || (r.folderPath || []).length)) return `<span class="osk-sees">${ic("i-eye")}Игрок выберет папку сам</span>`;
  if (!fc) return "";
  if (fc.none) return "";
  const noun = kind === "course" ? ["элемент", "элемента", "элементов"] : ["предмет", "предмета", "предметов"];
  return `<span class="osk-sees${fc.n ? "" : " is-empty"}">${ic("i-eye")}Игрок увидит: <b>${fc.n}</b> ${plural(fc.n, ...noun)}${r.grantAllFromFolder && fc.n ? " одним набором" : ""}</span>`;
}

/* просмотр: карточка выбора с путём и флагами */
function rowCodexHTML(data, kind, r, i) {
  const k = KIND[kind];
  const pack = packLabel(data, r.packCollection);
  const names = String(r.__folderSummary || "").split(" / ").map((n) => n.trim()).filter(Boolean);
  const lim = rowLimitText(kind, r);
  const flags = [
    r.required ? `<span class="osk-flag is-req">${ic("i-lock")}Обязательный</span>` : "",
    r.grantAllFromFolder ? `<span class="osk-flag is-all">${ic("i-folder")}Вся папка</span>` : `<span class="osk-flag">${ic("i-check")}1 ${k.noun} на выбор</span>`,
    lim && !r.required ? `<span class="osk-flag">${esc(lim)}</span>` : "",
    r.allowFolderChoiceInWizard ? `<span class="osk-flag is-free">${ic("i-folder")}Папку выбирает игрок</span>` : "",
    kind === "baseeq" && r.canExchangeForEquipmentPoints ? `<span class="osk-flag is-swap">${ic("i-swap")}Обмен на ${Number(r.exchangeEquipmentPoints) || 0} О.Э.</span>` : ""
  ].join("");
  const path = names.length
    ? names.map((n) => `<b>${esc(n)}</b>`).join(ic("i-chevron", "ic osk-sep"))
    : `<em>${r.allowFolderChoiceInWizard ? "Папка выбирается в помощнике" : r.packCollection ? "Папка не выбрана" : "Компендиум не выбран"}</em>`;
  return `<article class="osk-card" ${k.attr}="${esc(r.id)}" style="--i:${i}">
    <span class="osk-card-no" aria-hidden="true">${pad2(r.__index ?? i + 1)}</span>
    <div class="osk-card-main">
      ${r.title ? `<strong class="osk-card-title">${esc(r.title)}</strong>` : ""}
      <div class="osk-card-path">${pack ? `<span>${esc(pack)}</span>` : ""}${path}</div>
      <div class="osk-flags">${flags}${seesHTML(kind, r)}</div>
    </div>
    ${k.unit ? `<div class="osk-cost">${r.required ? "<b>0</b><span>обяз.</span>" : `<b>${Number(r.cost) || 0}</b><span>${k.unit}</span>`}</div>` : ""}
  </article>`;
}

/* правка: поля конструктора, как в class-sheet.hbs */
function rowEditHTML(data, kind, r, i) {
  const k = KIND[kind];
  const idA = `${k.attr}="${esc(r.id)}"`;
  const levels = (r.__folderLevels || []).map((l, li) => `
    <select class="os-${kind}-folder-select" ${idA} data-level="${esc(l.level)}" aria-label="Папка, уровень ${Number(l.level) + 1}">
      <option value="">${li ? "— Оставить текущую папку —" : "— Выберите папку —"}</option>
      ${(l.options || []).map((o) => `<option value="${esc(o.value)}"${String(o.value) === String(l.selectedValue ?? "") ? " selected" : ""}>${esc(o.label)}</option>`).join("")}
    </select>`).join("");
  const folder = r.__hasFolderChoices
    ? `<div class="osk-folders">${levels}</div>${r.__folderSummary ? `<p class="os-help osi-help">Текущий путь: <strong>${esc(r.__folderSummary)}</strong></p>` : ""}`
    : r.packCollection ? '<div class="os-empty">В этом компендиуме не найдено ни одной папки.</div>' : '<div class="os-empty">Сначала выберите компендиум.</div>';
  const check = (cls, on, label) => `<label class="osk-check"><input type="checkbox" class="${cls}" ${idA}${on ? " checked" : ""} /><span>${label}</span></label>`;
  const no = pad2(r.__index ?? i + 1);
  return `<article class="osk-card is-edit" ${idA} style="--i:${i}">
    <header class="osk-card-head">
      <strong><span class="osk-card-no">${no}</span>Выбор ${esc(r.__index ?? i + 1)}</strong>
      <button type="button" class="os-small-btn is-danger os-${kind}-remove" ${idA}>${ic("i-x")}Удалить</button>
    </header>
    <div class="os-form-grid osk-grid">
      <div class="os-field osk-wide"><label>Название в помощнике</label>
        <input type="text" class="os-${kind}-title-input" ${idA} value="${esc(r.title ?? "")}" placeholder="${esc(packLabel(data, r.packCollection) || k.title)}" maxlength="80" /></div>
      <div class="os-field"><label>Компендиум</label>
        <select class="os-${kind}-pack-select" ${idA}><option value="">— Выберите компендиум —</option>
          ${(data.perkPackOptions || []).map((p) => `<option value="${esc(p.value)}"${p.value === r.packCollection ? " selected" : ""}>${esc(p.label)}</option>`).join("")}</select></div>
      ${kind !== "baseeq" ? `<div class="os-field osk-cost-field"><label>Цена выбора (${k.unit})</label><input type="number" class="os-${kind}-cost-input" ${idA} value="${esc(r.cost ?? 0)}" min="0" step="1"${r.required ? " disabled" : ""} /></div>
      <div class="os-field osk-cost-field"><label>Лимит покупок</label><input type="number" class="os-${kind}-limit-input" ${idA} value="${esc(r.limit ?? 0)}" min="0" step="1"${r.required || r.grantAllFromFolder ? " disabled" : ""} title="0 — без лимита; бесплатный вариант без лимита берётся 1 раз" /></div>` : ""}
      <div class="os-field osk-wide"><label>Папка / подпапка</label>${folder}</div>
      <div class="os-field osk-wide osk-checks">
        ${kind === "course" ? check("os-course-required", r.required, "Обязательный выбор (базовый курс: 1 элемент бесплатно)") : ""}
        ${check(`os-${kind}-grantall`, r.grantAllFromFolder, "Всё содержимое папки")}
        ${check(`os-${kind}-allow-folder-choice`, r.allowFolderChoiceInWizard, "Разрешить выбор папки в помощнике")}
        ${kind === "baseeq" ? check("os-baseeq-exchange-toggle", r.canExchangeForEquipmentPoints, "Можно обменять на N О.Э.") : ""}
      </div>
      ${kind === "baseeq" ? `<div class="os-field osk-cost-field"><label>N О.Э.</label><input type="number" class="os-baseeq-exchange-points" ${idA} value="${esc(r.exchangeEquipmentPoints ?? 0)}" min="0" step="1"${r.canExchangeForEquipmentPoints ? "" : " disabled"} /></div>` : ""}
      <div class="os-field osk-wide">${seesHTML(kind, r)}</div>
    </div>
  </article>`;
}

function bonusHTML(data, canEdit) {
  const s = data.data ?? {};
  const f = (name, label) => `<div class="os-field"><label>${label}</label><input name="data.${name}" type="text" value="${esc(s[name] ?? "")}" data-type="Number" /></div>`;
  return `<div class="osi-grid2">
    <div>${sec("Бонусы", `<div class="os-form-grid osi-fields">
      ${f("HpBonus", "Бонус к здоровью")}${f("HpBonusPerStamina", "Бонус к здоровью за 1 выносливости")}${f("InventoryBonus", "Бонус к инвентарю")}
      ${f("QuickAccessBonus", "Бонус к быстрым слотам")}${f("startBonusManaFatigue", "Бонус к пределу маг. усталости")}</div>`, { i: 0 })}</div>
    <div>${advSecHTML(s, canEdit, 1)}</div>
  </div>`;
}

/* ================================================================== раса */

function raceHTML(sheet, data) {
  const s = data.data ?? {};
  const canEdit = !!data.osCanEdit;
  const adv = Array.isArray(s.additionalAdvantages) ? s.additionalAdvantages : [];
  const tabs = [["codex", "Кодекс", ""], ["traits", "Навыки и параметры", (s.Skills?.length || 0) + adv.length]];
  if (!tabs.some(([id]) => id === sheet._oskTab)) sheet._oskTab = tabs[0][0];
  const head = `
    <header class="sheet-header os-item-header osi-head osk-head">
      ${artHTML(data, { emblem: false })}
      <div class="osi-headmeta">
        ${nameHTML(data)}
        <div class="osi-subline">
          <span class="osi-typeplate"><svg class="sig" viewBox="0 0 200 200" aria-hidden="true"><use href="#osa-sig-race"/></svg>Раса</span>
          ${s.selectOneSkill ? '<span class="osi-typeplate-sub">Один навык на выбор</span>' : ""}
        </div>
        <table class="osi-stats"><tbody>
          ${stat("data.lifeExpectancy", "Средняя продолжительность жизни", s.lifeExpectancy, { type: "text" })}
          ${stat("", "Навыков", s.Skills?.length || 0, { key: "skills" })}
        </tbody></table>
      </div>
      <div class="osi-headside">
        <div class="osk-steps osk-advprev" aria-label="Параметры расы">
          <span class="osk-steps-title">${ic("i-race")}Параметры</span>
          <ol>${adv.length ? adv.map((a) => `<li class="is-on"><span>${advHTML(a)}</span></li>`).join("") : '<li class="is-off"><span>Нет параметров</span></li>'}</ol>
        </div>
      </div>
    </header>`;
  const panes = {
    codex: `<div class="osk-codex">${RACE_FIELDS.map(([k, label], i) => `
      <section class="osi-sec osk-entry${!s[k] && !canEdit ? " is-empty" : ""}" style="--i:${i}">
        <h2 class="osk-entry-h"><span>${label}</span></h2>
        <textarea name="data.${k}" class="os-textarea osk-fit" aria-label="${label}" placeholder="${canEdit ? "Пусто" : "—"}">${esc(s[k] ?? "")}</textarea>
      </section>`).join("")}</div>`,
    traits: `<div class="osi-grid2">
      <div>${advSecHTML(s, canEdit, 0)}</div>
      <div>${sec("Навыки расы", `
        <label class="osi-toggle osk-toggle"><input type="checkbox" name="data.selectOneSkill"${s.selectOneSkill ? " checked" : ""} />
          <span class="osi-toggle-face">${ic("i-check")}Выбирать один навык при переносе<span class="osi-toggle-state">${s.selectOneSkill ? "ДА" : "НЕТ"}</span></span></label>
        ${dropAreaHTML("skills-drop", "Перетащи навык сюда", canEdit)}
        <div class="skills-list os-list osi-list">${listHTML({ items: s.Skills, rowCls: "skill-row", linkCls: "skill-link", idAttr: "data-skill-id", delCls: "delete-skill-button", array: "Skills", empty: "Нет навыков", icon: "i-tech", canEdit })}</div>`,
        { i: 1, count: s.Skills?.length || 0 })}</div>
    </div>`
  };
  return shell({ kind: "race", data, tabs, tab: sheet._oskTab, head, panes, hint: hintFor(sheet, canEdit, "навык в ячейку"), code: "ОПБСАН · РАСА" });
}

/* ================================================================== поведение окна */

function snapshot(form) {
  if (!form) return null;
  const n = (sel) => form.querySelectorAll(sel).length;
  const v = (name) => form.querySelector(`[name="${name}"]`)?.value ?? "";
  return {
    skills: n(".skill-row"), perks: n(".perk-row"), adv: n(".advantage-char"),
    course: n('.osk-card[data-course-id]'), base: n(".osk-ctor--baseeq .osk-card"), spec: n(".osk-ctor--speceq .osk-card"),
    pp: v("data.perkPointBudget"), ep: v("data.equipmentPointBudget"), one: !!form.querySelector('[name="data.selectOneSkill"]')?.checked
  };
}

function fitAll(form) {
  form?.querySelectorAll("textarea.osk-fit").forEach((t) => {
    if (!t.offsetParent) return;
    t.style.height = "auto";
    t.style.height = `${t.scrollHeight + 2}px`;
  });
}

function makeCodexSheet(Base, kind) {
  return class OsaCodexSheet extends Base {
    constructor(...args) {
      super(...args);
      this._oskTab = null;
      this._oskSnap = null;
      this._oskEditPrev = null;
      this._oskIntroDone = false;
      this._oskFx = new OsaFx(this);
      this._oskSigil = kind === "Class" ? sigilFor(this.item?.name) : "sig-race";
    }

    static get defaultOptions() {
      // Без класса "item": старые правила .Order.sheet.item не пересиливают новый вид (как у листов «Арсенала»)
      return foundry.utils.mergeObject(super.defaultOptions, {
        classes: ["Order", "sheet", "osi", "osk"],
        width: 1000,
        height: 720,
        resizable: true,
        scrollY: [".os-item-body"]
      });
    }

    get template() {
      return this._oskFallback ? super.template : SHELL;
    }

    async getData(options = {}) {
      const data = await super.getData(options);
      this._oskFallback = false;
      data.osIsGM = !!game.user?.isGM;
      if (kind === "Class") {
        const packs = new Set([...(data.specializedCourseRows || []), ...(data.baseEquipmentRows || []), ...(data.specializedEquipmentRows || [])].map((r) => r.packCollection).filter(Boolean));
        try { await Promise.all([...packs].map((c) => ensurePackIndex(c))); } catch (e) { /* проверка необязательна */ }
      }
      try {
        data.osaHTML = kind === "Class" ? classHTML(this, data) : raceHTML(this, data);
      } catch (err) {
        console.error("[Академия] разметка листа, открываю системный шаблон", err);
        this._oskFallback = true;
      }
      return data;
    }

    activateListeners(html) {
      if (!this._oskFallback) { try { this._oskPrepare(); } catch (err) { console.warn("[Академия] лист: окно", err); } }
      super.activateListeners(html);
      if (!this._oskFallback) { try { this._oskAfter(html); } catch (err) { console.warn("[Академия] лист: подача", err); } }
    }

    _oskForm() { return this.element?.[0]?.querySelector(":scope > .window-content > form") ?? null; }

    _oskPrepare() {
      const app = this.element?.[0];
      if (!app) return;
      ensureOsaSprite();
      const canEdit = this._osCanEditItemSheet();
      app.dataset.type = this.item.type;
      app.classList.toggle("is-edit", canEdit);
      app.classList.toggle("is-lockable", true);
      app.classList.toggle("is-locked", !canEdit);
      try { osiApplyScheme(app); } catch (e) { /* схема игрока необязательна */ }
      this._oskFx.ensureLayers({ sigil: this._oskSigil, extra: '<i class="osa-bd-scan"></i>' });
      this._oskFx.setGiant(kind === "Class" ? "Класс" : "Раса");
    }

    _oskAfter() {
      const app = this.element?.[0];
      const form = this._oskForm();
      if (!app || !form) return;
      const fx = this._oskFx;
      const canEdit = this._osCanEditItemSheet();
      syncSoundButtons(app);
      this._oskBind(form, canEdit);
      this._oskPlaceCursor(form, false);
      requestAnimationFrame(() => { fitAll(form); this._oskPlaceCursor(form, false); });

      const editChanged = this._oskEditPrev !== null && this._oskEditPrev !== canEdit;
      if (editChanged) sfx(canEdit ? "editOn" : "editOff");
      if (editChanged && canEdit && !calm()) form.querySelectorAll(".osi-edit-reveal").forEach((n, i) => n.style.setProperty("--i", i % 12));
      else form.querySelectorAll(".osi-edit-reveal").forEach((n) => n.classList.remove("osi-edit-reveal"));
      this._oskEditPrev = canEdit;

      // эффекты по разнице с прошлым рендером: добавили навык, выбор, параметр; сменили бюджет
      const snap = snapshot(form);
      const prev = this._oskSnap;
      this._oskSnap = snap;
      if (prev && !editChanged) {
        let grew = "", shrank = false;
        const last = (sel) => { const all = form.querySelectorAll(sel); return all[all.length - 1]; };
        const pairs = [["skills", ".skill-row"], ["perks", ".perk-row"], ["adv", ".advantage-char"], ["course", ".osk-card[data-course-id]"], ["base", ".osk-ctor--baseeq .osk-card"], ["spec", ".osk-ctor--speceq .osk-card"]];
        for (const [key, sel] of pairs) {
          if (snap[key] > prev[key]) { grew = key; fx.replay(last(sel), "is-new"); }
          else if (snap[key] < prev[key]) shrank = true;
        }
        if (grew) {
          sfx(grew === "skills" || grew === "perks" ? "dropLow" : "pillAdd");
          fx.replay(form.querySelector(".osi-tab.active b"), "is-slam");
          if (["course", "base", "spec"].includes(grew)) last(grew === "course" ? ".osk-card[data-course-id]" : grew === "base" ? ".osk-ctor--baseeq .osk-card" : ".osk-ctor--speceq .osk-card")?.scrollIntoView({ block: "nearest", behavior: calm() ? "auto" : "smooth" });
        } else if (shrank) {
          sfx("pillRemove");
          fx.replay(form.querySelector(".osi-tab.active b"), "is-slam");
        }
        for (const [key, name] of [["pp", "data.perkPointBudget"], ["ep", "data.equipmentPointBudget"]]) {
          if (snap[key] !== prev[key]) { fx.replay(form.querySelector(`.osi-stat[data-stat="${name}"]`), "is-slam"); sfx("levelUpLow"); }
        }
        if (snap.one !== prev.one) fx.replay(form.querySelector(".osk-toggle"), "is-flip");
      }

      if (!this._oskIntroDone) {
        this._oskIntroDone = true;
        sfx("itemOpen");
        fx.intro();
      }
    }

    _oskBind(form, canEdit) {
      const fx = this._oskFx;
      form.querySelectorAll("[data-osk-fix]").forEach((b) => b.addEventListener("click", async (ev) => {
        ev.preventDefault();
        let patch = {};
        try { patch = JSON.parse(b.dataset.oskFix || "{}"); } catch (e) { return; }
        const type = TYPE_OF[b.dataset.oskKind];
        if (!type || !b.dataset.oskRow || typeof this._patchSelection !== "function") return;
        sfx("pillAdd");
        await this._patchSelection(type, b.dataset.oskRow, patch, true);
      }));
      form.querySelectorAll("[data-osk-jump]").forEach((b) => b.addEventListener("click", (ev) => {
        ev.preventDefault();
        const card = form.querySelector(`.osk-card[data-course-id="${CSS.escape(b.dataset.oskJump)}"], .osk-card[data-equipment-id="${CSS.escape(b.dataset.oskJump)}"]`);
        if (!card) return;
        card.scrollIntoView({ block: "center", behavior: calm() ? "auto" : "smooth" });
        fx.replay(card, "is-new");
        sfx("moveLow");
      }));
      form.querySelectorAll(".osi-tab").forEach((tab) => tab.addEventListener("click", (ev) => { ev.preventDefault(); this._oskSwitch(tab.dataset.tab); }));
      form.querySelector(".osi-tabs")?.addEventListener("keydown", (ev) => {
        const ids = [...form.querySelectorAll(".osi-tab")].map((t) => t.dataset.tab);
        let i = ids.indexOf(this._oskTab);
        if (ev.key === "ArrowRight") i = (i + 1) % ids.length;
        else if (ev.key === "ArrowLeft") i = (i - 1 + ids.length) % ids.length;
        else if (ev.key === "Home") i = 0;
        else if (ev.key === "End") i = ids.length - 1;
        else return;
        ev.preventDefault();
        ev.stopPropagation();
        this._oskSwitch(ids[i], { focus: true });
      });

      // смена картинки: та же функция Foundry, что клик по самому арту
      form.querySelector(".osi-art-edit")?.addEventListener("click", (ev) => {
        ev.preventDefault();
        form.querySelector('img.os-item-img[data-edit="img"]')?.click();
      });

      // ссылки и крестики параметров с клавиатуры
      form.addEventListener("keydown", (ev) => {
        if ((ev.key === "Enter" || ev.key === " ") && ev.target.matches?.(".skill-link, .perk-link, .os-pill-action")) { ev.preventDefault(); ev.target.click(); }
      });
      form.querySelectorAll(".skill-link, .perk-link").forEach((a) => a.addEventListener("click", () => sfx("pickLow")));

      // ячейки перетаскивания: системный _onDragEnter ставит .dragging, снимает только drop
      form.querySelectorAll(".drop-area").forEach((z) => {
        z.addEventListener("dragenter", () => { if (!z.classList.contains("is-over")) { z.classList.add("is-over"); sfx("pickLow"); } });
        z.addEventListener("dragleave", (ev) => { if (!z.contains(ev.relatedTarget)) z.classList.remove("is-over", "dragging"); });
        z.addEventListener("drop", () => { z.classList.remove("is-over"); fx.replay(z, "is-drop"); });
      });

      // звуки поверх системных обработчиков
      form.querySelectorAll('input[type="checkbox"]').forEach((c) => c.addEventListener("change", () => sfx(c.classList.contains("os-baseeq-exchange-toggle") && c.checked ? "exchange" : "toggleLow", c.checked ? 1 : 0)));
      form.querySelectorAll("select").forEach((s) => s.addEventListener("change", () => sfx("toggleLow", 1)));
      form.querySelectorAll("textarea.osk-fit").forEach((t) => t.addEventListener("input", () => { t.style.height = "auto"; t.style.height = `${t.scrollHeight + 2}px`; }));

      // попытка правки в режиме просмотра: подсказка, как у листов «Арсенала»
      if (!canEdit && this.item?.isOwner && this.isEditable) {
        form.addEventListener("pointerdown", (ev) => {
          if (ev.button !== 0) return;
          if (!ev.target.closest('input[readonly], textarea[readonly], select:disabled, input[type="checkbox"]:disabled, .osi-stat')) return;
          if (ev.target.closest(".osi-tab, a, .skill-link, .perk-link")) return;
          sfx("errorLow");
          this._osWarnItemEditLocked?.();
          fx.replay(this.element?.[0]?.querySelector(".window-header .os-edit-toggle"), "is-ping");
        });
      }
    }

    _oskSwitch(id, { focus = false } = {}) {
      const app = this.element?.[0];
      const form = this._oskForm();
      if (!app || !form || !id || id === this._oskTab) return;
      const tabs = [...form.querySelectorAll(".osi-tab")];
      const ids = tabs.map((t) => t.dataset.tab);
      if (!ids.includes(id)) return;
      const dir = ids.indexOf(id) > ids.indexOf(this._oskTab) ? 1 : -1;
      this._oskTab = id;
      tabs.forEach((t) => {
        const on = t.dataset.tab === id;
        t.classList.toggle("active", on);
        t.setAttribute("aria-selected", String(on));
        t.tabIndex = on ? 0 : -1;
      });
      form.querySelectorAll(".osi-pane").forEach((p) => {
        const on = p.dataset.pane === id;
        p.classList.toggle("active", on);
        p.classList.remove("is-enter-r", "is-enter-l");
        if (on && !calm()) { reflow(p); p.classList.add(dir > 0 ? "is-enter-r" : "is-enter-l"); }
      });
      const body = form.querySelector(".os-item-body");
      if (body) body.scrollTop = 0;
      fitAll(form);
      const wipe = form.querySelector(".osi-wipe");
      if (wipe && !calm()) {
        wipe.classList.remove("is-run", "is-back");
        reflow(wipe);
        wipe.classList.toggle("is-back", dir < 0);
        wipe.classList.add("is-run");
      }
      this._oskFx.kickOrbit(dir);
      this._oskPlaceCursor(form, true);
      sfx("tabLow");
      if (focus) form.querySelector(`.osi-tab[data-tab="${id}"]`)?.focus();
    }

    _oskPlaceCursor(form, animate) {
      const tabs = form?.querySelector(".osi-tabs");
      const cur = tabs?.querySelector(".osi-tab-cursor");
      const act = tabs?.querySelector(".osi-tab.active");
      if (!cur || !act) return;
      if (!animate || calm()) cur.style.transition = "none";
      cur.style.setProperty("--cx", `${act.offsetLeft}px`);
      cur.style.setProperty("--cw", `${act.offsetWidth}px`);
      if (!animate || calm()) { reflow(cur); cur.style.transition = ""; }
    }

    _getHeaderButtons() {
      const buttons = super._getHeaderButtons();
      const sound = {
        label: "",
        class: "osi-sound-toggle",
        icon: OrderSfx.enabled ? "fas fa-volume-high" : "fas fa-volume-xmark",
        onclick: (ev) => { ev?.preventDefault?.(); toggleSound(); syncSoundButtons(); }
      };
      const cfg = buttons.findIndex((b) => String(b.class || "").includes("configure-sheet"));
      if (cfg >= 0) buttons.splice(cfg, 0, sound);
      else buttons.unshift(sound);
      return buttons;
    }

    setPosition(position = {}) {
      const pos = super.setPosition(position);
      try {
        const form = this._oskForm();
        this._oskPlaceCursor(form, false);
        if (position?.width) fitAll(form);
      } catch (e) { /* окно ещё не готово */ }
      return pos;
    }

    async close(options = {}) {
      if (this.rendered && !this._oskClosing) {
        this._oskClosing = true;
        sfx("itemClose");
        this._oskFx.leave();
      }
      this._oskFx.teardown();
      try { return await super.close(options); }
      finally {
        this._oskClosing = false;
        this._oskSnap = null;
        this._oskEditPrev = null;
        this._oskIntroDone = false;
      }
    }
  };
}

export const OsaClassSheet = makeCodexSheet(OrderClassSheet, "Class");
export const OsaRaceSheet = makeCodexSheet(OrderRaceSheet, "Race");
// у листов разные имена: из имени класса Foundry собирает id листа (scope.ClassName)
Object.defineProperty(OsaClassSheet, "name", { value: "OrderAcademyClassSheet" });
Object.defineProperty(OsaRaceSheet, "name", { value: "OrderAcademyRaceSheet" });

export function registerCodexSheets() {
  const Cfg = foundry.applications?.apps?.DocumentSheetConfig;
  const ItemCls = foundry.documents?.Item ?? globalThis.Item;
  const reg = (cls, type, label) => {
    const opts = { types: [type], makeDefault: true, label };
    if (Cfg?.registerSheet) Cfg.registerSheet(ItemCls, "Order", cls, opts);
    else (foundry.documents?.collections?.Items ?? globalThis.Items).registerSheet("Order", cls, opts);
  };
  reg(OsaClassSheet, "Class", "Кодекс класса");
  reg(OsaRaceSheet, "Race", "Кодекс расы");
}
