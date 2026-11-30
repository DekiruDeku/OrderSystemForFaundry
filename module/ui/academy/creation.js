/* Мастер создания персонажа «Выпуск из Академии» поверх OrderCharacterCreationWizard.
   Механика целиком системная: шаги, stepFlow, _updateObject, _onNext/_onBack, применение расы и класса, О.П. и экипировка,
   броски, диалоги выбора. «Академия» меняет только подачу: шаблон, разметку шагов, досье и эффекты.
   Все name-атрибуты, data-action и data-drop совпадают с templates/apps/character-creation-wizard.hbs. */

import { OrderCharacterCreationWizard } from "../../apps/OrderCharacterCreationWizard.js";
import { osiApplyScheme } from "../../sheets/OrderItemSheetX.js";
import { ensureOsaSprite } from "./sprite.js";
import { OsaFx, reflow } from "./fx.js";
import { sfx, humStart, humStop, toggleSound, syncSoundButtons, OrderSfx } from "./sfx.js";
import {
  ic, esc, calm, signed, notify, pad2, plain,
  POTENTIAL, potentialIndex, AFFINITY, uniqueChars, actorValues, addInto, diffValues,
  pathHTML, segsHTML, hintHTML, placePathCursor, statsTableHTML, readStats, diffStats,
  boardHTML, tileClick, setField, mini, dropHTML, upgradeListHTML, upgradeClick, bindRoving, stepFx, bindDropSounds, bindOpen
} from "./kit.js";
import { courseHTML, arsenalHTML, shopDossierHTML, bindShop, arsenalMerged } from "./course.js";
import { ladderBlockHTML, bindLadder, preloadLadders } from "./ladder.js";
import { missingFor, gateHTML, flashGate, liveState, bindGate as bindGateLive } from "./gate.js";

export const TEMPLATE = "systems/Order/templates/academy/shell.hbs";

const S = { INTRO: 0, MAG_POTENTIAL: 1, MAG_AFFINITY: 2, RACE: 3, CLASS: 4, PERK_POINTS: 5, BASE_EQUIPMENT: 6, SPECIALIZED_EQUIPMENT: 7, ACADEMY: 8, RANK_UP: 9, SUMMARY: 10 };
const TITLES = {
  [S.INTRO]: "Старт", [S.MAG_POTENTIAL]: "Магический потенциал", [S.MAG_AFFINITY]: "Предрасположенность", [S.RACE]: "Раса", [S.CLASS]: "Класс",
  [S.PERK_POINTS]: "Распределение О.П.", [S.BASE_EQUIPMENT]: "Базовая экипировка", [S.SPECIALIZED_EQUIPMENT]: "Специализированная экипировка",
  [S.ACADEMY]: "Академия", [S.RANK_UP]: "Повышение ранга", [S.SUMMARY]: "Итог"
};
const GIANT = {
  [S.INTRO]: "Академия", [S.MAG_POTENTIAL]: "Потенциал", [S.MAG_AFFINITY]: "Стихия", [S.RACE]: "Раса", [S.CLASS]: "Класс", [S.PERK_POINTS]: "Курс",
  [S.BASE_EQUIPMENT]: "Арсенал", [S.SPECIALIZED_EQUIPMENT]: "Арсенал", [S.ACADEMY]: "Выпуск", [S.RANK_UP]: "Ранг I", [S.SUMMARY]: "Боец"
};
const HINTS = {
  [S.INTRO]: [["Начать", "первый шаг"]],
  [S.MAG_POTENTIAL]: [["ЛКМ", "кинуть d20"], ["Пробел", "досмотреть бросок сразу"]],
  [S.MAG_AFFINITY]: [["ЛКМ", "кинуть d12"], ["Пробел", "досмотреть бросок сразу"]],
  [S.RACE]: [["ЛКМ", "выбрать расу"], ["← →", "по карточкам"], ["Перетащить", "расу из компендиума в ячейку"]],
  [S.CLASS]: [["ЛКМ", "выбрать класс"], ["← →", "по карточкам"], ["Перетащить", "класс в ячейку"]],
  [S.PERK_POINTS]: [["ЛКМ", "взять или вернуть"], ["ПКМ", "вернуть"], ["2×ЛКМ", "лист элемента"]],
  [S.BASE_EQUIPMENT]: [["Сменить", "сравнить предметы слота"], ["Сдать", "предмет комплекта за О.Э."], ["2×ЛКМ", "лист предмета"]],
  [S.SPECIALIZED_EQUIPMENT]: [["ЛКМ", "взять или вернуть"], ["ПКМ", "вернуть"], ["2×ЛКМ", "лист предмета"]],
  [S.ACADEMY]: [["ЛКМ", "очко в характеристику"], ["ЛКМ по кругу", "заклинание для маг. прокачки"], ["Перетащить", "своё заклинание в ячейку"]],
  [S.RANK_UP]: [["ЛКМ", "очко в характеристику"], ["ЛКМ по кругу", "заклинание или навык"], ["Перетащить", "свой Item в ячейку"]],
  [S.SUMMARY]: [["Готово", "закрыть помощник"]]
};
/** Названия шагов: при общем «Арсенале» базовый шаг зовётся просто «Экипировка» */
const titlesOf = (app) => (arsenalMerged(app) ? { ...TITLES, [S.BASE_EQUIPMENT]: "Экипировка" } : TITLES);

const COLS = [
  { key: "race", label: "Р", title: "Раса" },
  { key: "cls", label: "К", title: "Класс" },
  { key: "academy", label: "А", title: "Академия" },
  { key: "rank", label: "1", title: "Ранг 1" }
];
// в какую колонку досье идёт разница характеристик за шаг; остальное считается базой
const COL_OF = { [S.MAG_POTENTIAL]: "pot", [S.RACE]: "race", [S.CLASS]: "cls", [S.ACADEMY]: "academy", [S.RANK_UP]: "rank" };
const SLOTS_ACADEMY = ["academy1", "academy2", "academy3"];
const SLOTS_RANK = ["rank1", "rank2"];
// поля, после смены которых мастер перерисовывается (в системе _updateObject только пишет состояние)
const RERENDER_FIELDS = new Set(["raceUuid", "classUuid", ...SLOTS_ACADEMY, ...SLOTS_RANK, "academySpellUpgradeId", "rankSpellUpgradeId", "rankSkillUpgradeId", "manualD20", "manualD12"]);

/* ================================================================== состояние окна */

function osa(app) {
  if (!app._osa) {
    app._osa = {
      fx: new OsaFx(app),
      contrib: { pot: {}, race: {}, cls: {}, academy: {}, rank: {}, other: {} },
      step: null, prevFlow: null, renders: 0, post: [], rolling: null, land: null,
      appliedRace: "", appliedClass: "", introDone: false, catalog: null
    };
  }
  return app._osa;
}

const RENDERING = () => foundry.appv1?.api?.Application?.RENDER_STATES?.RENDERING ?? globalThis.Application?.RENDER_STATES?.RENDERING ?? 1;

/** Перерисовка после записи состояния: системный render(false) во время рендера отбрасывается, поэтому ждём. */
/** Клики витрины и лестницы перерисовывают окно: прокрутка сцены и списков не должна прыгать наверх */
function keepScroll(app, o) {
  const root = app.element?.[0] ?? app.element;
  const body = root?.querySelector?.(".os-ccw-body");
  if (!body) { o.keepScroll = null; return; }
  const inner = {};
  root.querySelectorAll("[data-scroll]").forEach((el) => { inner[el.dataset.scroll] = [el.scrollTop, el.scrollLeft]; });
  const cart = root.querySelector(".osa-cart ol");
  if (cart) inner.__cart = cart.scrollTop;
  o.keepScroll = { step: app.step, top: body.scrollTop, inner };
}

function restoreScroll(form, o, step) {
  const k = o.keepScroll;
  o.keepScroll = null;
  if (!k || k.step !== step) return;
  const body = form.querySelector(".os-ccw-body");
  if (body) body.scrollTop = k.top;
  form.querySelectorAll("[data-scroll]").forEach((el) => { const v = k.inner[el.dataset.scroll]; if (v) { el.scrollTop = v[0]; el.scrollLeft = v[1]; } });
  const cart = form.querySelector(".osa-cart ol");
  if (cart && k.inner.__cart != null) cart.scrollTop = k.inner.__cart;
}

function rerender(app) {
  const o = osa(app);
  if (o.rr) return;
  o.rr = true;
  const tick = (n = 0) => {
    if (!app.rendered && app._state !== RENDERING()) { o.rr = false; return; }
    if (app._state === RENDERING() && n < 60) { setTimeout(() => tick(n + 1), 30); return; }
    o.rr = false;
    keepScroll(app, o);
    try { app._capturePendingScroll?.(); } catch (e) { /* ignore */ }
    app.render(false);
  };
  setTimeout(tick, 0);
}

/* ================================================================== каталог рас и классов для карточек */

const CATALOG = new Map();
const RACE_FIELDS = ["img", "system.additionalAdvantages", "system.lifeExpectancy", "system.Skills", "system.selectOneSkill"];
const CLASS_FIELDS = ["img", "system.description", "system.additionalAdvantages", "system.HpBonus", "system.perkPointBudget", "system.equipmentPointBudget",
  "system.specializedFighterCourses", "system.specializedFighterCourse", "system.baseFighterEquipment", "system.specializedFighterEquipment",
  "system.Skills", "system.skillPickCount"];

const light = (doc) => ({ uuid: doc.uuid, name: doc.name, img: doc.img, type: doc.type, system: doc.system ?? {} });
function packOf(uuid) {
  const p = String(uuid || "").split(".");
  return p[0] === "Compendium" && p.length >= 4 ? `${p[1]}.${p[2]}` : "";
}

async function ensureCatalog(app) {
  const o = osa(app);
  if (!o.catalog) {
    o.catalog = (async () => {
      const want = new Map();
      for (const [list, fields] of [[app._races, RACE_FIELDS], [app._classes, CLASS_FIELDS]]) {
        for (const e of list || []) {
          if (CATALOG.has(e.uuid)) continue;
          const col = packOf(e.uuid);
          if (col) {
            if (!want.has(col)) want.set(col, new Set());
            fields.forEach((f) => want.get(col).add(f));
          } else {
            try { const doc = fromUuidSync(e.uuid); if (doc) CATALOG.set(e.uuid, light(doc)); } catch (err) { /* ignore */ }
          }
        }
      }
      for (const [col, fields] of want) {
        const pack = game.packs.get(col);
        if (!pack) continue;
        try {
          const idx = await pack.getIndex({ fields: [...fields] });
          for (const en of idx) CATALOG.set(en.uuid ?? `Compendium.${col}.Item.${en._id}`, en);
        } catch (err) { console.warn("[Академия] каталог", col, err); }
      }
    })();
  }
  await o.catalog;
  // раса или класс могли прийти перетаскиванием не из списка
  for (const u of [app.state?.raceUuid, app.state?.classUuid]) {
    if (!u || CATALOG.has(u)) continue;
    try { const doc = await fromUuid(u); if (doc) CATALOG.set(u, light(doc)); } catch (err) { /* ignore */ }
  }
}

const entry = (uuid) => (uuid ? CATALOG.get(uuid) ?? null : null);
const img = (e) => (e?.img && !/mystery-man|icons\/svg\/item-bag/.test(e.img) ? e.img : "");

function advTexts(app, sys) {
  const list = Array.isArray(sys?.additionalAdvantages) ? sys.additionalAdvantages : [];
  const fmt = (a) => { try { return app._formatRaceBonusOption(a); } catch (e) { return ""; } };
  return list.map((a) => (Array.isArray(a?.options) && a.options.length ? a.options.map(fmt).filter(Boolean).join(" или ") : fmt(a))).filter(Boolean);
}

/** Фиксированные бонусы (без выбора): их можно показать в досье до «Далее» */
function fixedAdv(sys) {
  const out = {};
  for (const a of Array.isArray(sys?.additionalAdvantages) ? sys.additionalAdvantages : []) {
    if (!a || a.flexible || a.characters || (Array.isArray(a.options) && a.options.length)) continue;
    const v = Number(a.Value) || 0;
    if (a.Characteristic && v) out[a.Characteristic] = (out[a.Characteristic] || 0) + v;
  }
  return out;
}

function picksOf(state, names) {
  const out = {};
  for (const n of names) if (state[n]) out[state[n]] = (out[state[n]] || 0) + 1;
  return out;
}

/* ================================================================== до рендера: вклады шагов в досье */

function preRender(app) {
  const o = osa(app);
  const root = app.element?.[0];
  const pre = { before: root ? readStats(root) : null, dir: 0 };
  if (o.step !== null && o.step !== app.step) pre.dir = Math.sign(app.step - o.step);
  const vals = actorValues(app.actor);
  const snap = o.nextSnap;
  if (snap && !snap.done && app.step !== snap.step) applySnap(app, snap, vals);
  const back = o.backSnap;
  if (back && !back.done && app.step === back.target) applySnap(app, back, vals);
  o.renders++;
  return pre;
}

function applySnap(app, snap, vals) {
  const o = osa(app);
  const col = COL_OF[snap.col] ?? "other";
  const d = diffValues(vals, snap.values);
  addInto(o.contrib[col], d);
  snap.done = true;
  snap.applied = d;
  snap.colKey = col;
  if (snap.kind === "next" && snap.col === S.RACE) o.appliedRace = app.state.raceUuid;
  if (snap.kind === "next" && snap.col === S.CLASS) o.appliedClass = app.state.classUuid;
  if (snap.kind === "back" && snap.col === S.INTRO) { o.appliedRace = ""; o.appliedClass = ""; }
}

/** После _onNext/_onBack: если что-то применилось уже после рендера, досье догоняет */
function reconcile(app, snap) {
  if (!snap || !app.rendered) return;
  const o = osa(app);
  const moved = snap.kind === "next" ? app.step !== snap.step : app.step === snap.target;
  if (!moved) return;
  const vals = actorValues(app.actor);
  if (!snap.done) { applySnap(app, snap, vals); rerender(app); return; }
  const d = diffValues(vals, snap.values);
  const same = JSON.stringify(d) === JSON.stringify(snap.applied);
  if (same) return;
  addInto(o.contrib[snap.colKey], Object.fromEntries(Object.entries(snap.applied).map(([k, v]) => [k, -v])));
  addInto(o.contrib[snap.colKey], d);
  snap.applied = d;
  rerender(app);
}

/* ================================================================== разметка */

function buildHTML(app, data, pre) {
  const o = osa(app);
  const flow = app.stepFlow;
  const step = app.step;
  const idx = flow.indexOf(step);
  const dir = pre.dir;
  const prevFlow = o.prevFlow;
  const ctx = makeCtx(app, data);
  const titles = titlesOf(app);
  // класс osw на форме выключает старые правила .os-ccw из Order.css (они сами исключают .osw *)
  return `
    <form class="os-ccw osa-form osw" autocomplete="off">
      <header class="os-ccw-header${dir ? " is-enter" : ""}">
        <div class="osa-stepno" aria-hidden="true"><b>${pad2(Math.max(1, idx + 1))}</b><span>/${pad2(flow.length)}</span></div>
        <div class="osa-headtext">
          <h2 class="os-ccw-title">${esc(titles[step] ?? data.stepTitle)}</h2>
          <div class="os-ccw-progress">Шаг ${esc(data.stepHuman)} из ${esc(data.stepTotal)} — ${esc(titles[step] ?? data.stepTitle)}</div>
        </div>
        ${segsHTML(flow, step)}
      </header>
      ${pathHTML(flow, step, titles, prevFlow)}
      <div class="osa-stagewrap">
        <section class="os-ccw-body">
          <div class="osa-stage${dir > 0 ? " is-enter-r" : dir < 0 ? " is-enter-l" : ""}" data-stage="${step}">${bodyHTML(ctx)}</div>
        </section>
        <div class="osi-wipe" aria-hidden="true"><i></i><i></i></div>
      </div>
      ${dossierHTML(ctx)}
      ${footerHTML(ctx)}
      ${hintHTML(HINTS[step], "ОПБСАН · АКАДЕМИЯ")}
    </form>`;
}

function makeCtx(app, data) {
  const st = app.state;
  const chars = uniqueChars(data.characteristics);
  const noMagic = st.magPotentialTier === "Без магии";
  return { app, data, st, chars, noMagic, step: app.step, o: osa(app) };
}

function bodyHTML(c) {
  switch (c.step) {
    case S.INTRO: return introHTML(c);
    case S.MAG_POTENTIAL: return potentialHTML(c);
    case S.MAG_AFFINITY: return c.data.isMagAffinity ? affinityHTML(c) : "";
    case S.RACE: return raceHTML(c);
    case S.CLASS: return classHTML(c);
    case S.PERK_POINTS: return c.data.isPerkPoints ? courseHTML(c) : "";
    case S.BASE_EQUIPMENT: return c.data.isBaseEquipment ? arsenalHTML(c, { withKit: true, withSpec: arsenalMerged(c.app) }) : "";
    case S.SPECIALIZED_EQUIPMENT: return c.data.isSpecializedEquipment ? arsenalHTML(c, { withKit: false, withSpec: true }) : "";
    case S.ACADEMY: return academyHTML(c);
    case S.RANK_UP: return rankHTML(c);
    case S.SUMMARY: return summaryHTML(c);
    default: return "";
  }
}

function introHTML(c) {
  const route = c.app.stepFlow.filter((s) => s !== S.INTRO && s !== S.SUMMARY);
  const hasClassSteps = route.some((s) => s === S.PERK_POINTS || s === S.BASE_EQUIPMENT || s === S.SPECIALIZED_EQUIPMENT);
  return `
    <div class="osa-sec osa-hero">
      <h3 class="osa-display">Выпуск<br>из Академии</h3>
      <p class="osa-lead">Этот помощник проведёт по базовым шагам создания персонажа: магический потенциал, предрасположенность, раса, класс, при необходимости распределение О.П., базовую и специализированную экипировку бойца, затем очки за Академию и повышение до 1 ранга.</p>
    </div>
    <ol class="osa-sec osa-route">
      ${route.map((s, i) => `<li style="--i:${i}"><b>${pad2(i + 1)}</b><span>${esc(titlesOf(c.app)[s])}</span></li>`).join("")}
      ${hasClassSteps ? "" : '<li class="is-ghost" title="Шаги появятся, если их настроил класс"><b>+</b><span>О.П. и экипировка, если их даёт класс</span></li>'}
    </ol>
    <p class="osa-sec notes osa-note">Важно: магическая прокачка Академии и магическая/классовая прокачка первого ранга теперь выдаются прямо в этом помощнике, без отдельного ручного дописывания текстом.</p>`;
}

/* ---------- d20: потенциал ---------- */
function shownD20(c) {
  return c.app._readManualRoll(c.data.manualD20, 20) ?? (Number(c.st.magPotentialRoll) || null);
}
function shownD12(c) {
  return c.app._readManualRoll(c.data.manualD12, 12) ?? (Number(c.st.magAffinityRoll) || null);
}

function potentialHTML(c) {
  const roll = shownD20(c);
  const ti = roll ? potentialIndex(roll) : -1;
  const p = POTENTIAL[ti];
  const text = p ? `${p.tier}${p.bonus ? ` (+${p.bonus} к Магии)` : ""}` : c.data.magPotentialText || "—";
  return `
    <p class="osa-sec osa-lead"><strong>Магический потенциал</strong>: киньте 1d20 или введите значение вручную.</p>
    <div class="osa-sec osa-roll${roll ? ` is-landed t${ti}` : ""}" data-die="20">
      <button type="button" class="osa-die" data-action="roll-d20" aria-label="Кинуть d20">
        <svg class="osa-die-shape" viewBox="0 0 200 200" aria-hidden="true"><use href="#osa-die-d20"/></svg>
        <b class="osa-die-num">${roll || "?"}</b>
        <span class="osa-die-tag">d20</span>
      </button>
      <div class="osa-roll-side">
        <div class="os-ccw-inline">
          <button type="button" class="os-ccw-mini osa-roll-btn" data-action="roll-d20">${ic("i-dice")}Кинуть d20</button>
          <label class="osa-manual"><span>или вручную</span><input type="number" name="manualD20" min="1" max="20" placeholder="1–20" value="${esc(c.data.manualD20 ?? "")}" inputmode="numeric"></label>
        </div>
        <div class="os-ccw-chip osa-verdict${roll ? " is-on" : ""}">${esc(text)}</div>
        <ol class="osa-tiers" aria-label="Таблица потенциала">
          ${POTENTIAL.map((q, i) => `<li class="osa-tier t${i}${roll && i === ti ? " is-hit" : ""}">
            <span class="osa-tier-range">${q.from}–${q.to}</span><b>${esc(q.tier)}</b><small>${q.bonus ? `+${q.bonus} к Магии` : "шаг стихии пропускается"}</small></li>`).join("")}
        </ol>
      </div>
    </div>
    <p class="osa-sec notes">1–6 = Без магии; 7–14 = +1 к Магии; 15–18 = +2; 19–20 = +3.</p>`;
}

/* ---------- d12: стихия ---------- */
function affinityHTML(c) {
  const roll = shownD12(c);
  const cx = 150, cy = 150, r1 = 70, r2 = 142;
  const pt = (r, a) => `${(cx + r * Math.cos(a)).toFixed(1)} ${(cy + r * Math.sin(a)).toFixed(1)}`;
  const wedges = AFFINITY.map((a, i) => {
    const a0 = (-90 - 15 + i * 30) * Math.PI / 180, a1 = (-90 + 15 + i * 30) * Math.PI / 180, am = (-90 + i * 30) * Math.PI / 180;
    const gap = 0.012;
    const d = `M${pt(r1, a0 + gap)} L${pt(r2, a0 + gap)} A${r2} ${r2} 0 0 1 ${pt(r2, a1 - gap)} L${pt(r1, a1 - gap)} A${r1} ${r1} 0 0 0 ${pt(r1, a0 + gap)}Z`;
    const [ix, iy] = pt(108, am).split(" ").map(Number);
    return `<g class="osa-wedge${roll === a.n ? " is-hit" : ""}" data-n="${a.n}" style="--wc:${a.color}">
      <path d="${d}"/><use href="#osa-el-${a.el}" x="${ix - 11}" y="${iy - 15}" width="22" height="22"/>
      <text x="${ix}" y="${iy + 19}">${a.n}</text></g>`;
  }).join("");
  const aff = AFFINITY.find((a) => a.n === roll);
  const rot = roll ? (roll - 1) * 30 : 0;
  return `
    <p class="osa-sec osa-lead"><strong>Магическая предрасположенность</strong>: киньте 1d12 (только если магия вообще есть).</p>
    <div class="osa-sec osa-dialbox${roll ? " is-landed" : ""}" data-die="12">
      <div class="osa-dial">
        <svg viewBox="0 0 300 300" aria-hidden="true">
          <circle class="osa-dial-rim" cx="150" cy="150" r="148"/>${wedges}
          <circle class="osa-dial-core" cx="150" cy="150" r="62"/>
        </svg>
        <i class="osa-dial-needle" style="--rot:${rot}deg" aria-hidden="true"></i>
        <button type="button" class="osa-dial-center" data-action="roll-d12" aria-label="Кинуть d12">
          <b class="osa-die-num">${roll || "?"}</b><span>${aff ? esc(aff.short) : "d12"}</span>
        </button>
      </div>
      <div class="osa-roll-side">
        <div class="os-ccw-inline">
          <button type="button" class="os-ccw-mini osa-roll-btn" data-action="roll-d12">${ic("i-dice")}Кинуть d12</button>
          <label class="osa-manual"><span>или вручную</span><input type="number" name="manualD12" min="1" max="12" placeholder="1–12" value="${esc(c.data.manualD12 ?? "")}" inputmode="numeric"></label>
        </div>
        <div class="os-ccw-chip osa-verdict${aff ? " is-on is-el" : ""}">${esc(aff ? aff.name : c.data.magAffinityText || "—")}</div>
        <ol class="osa-legend" aria-label="Таблица стихий">
          ${AFFINITY.map((a) => `<li class="${roll === a.n ? "is-hit" : ""}" style="--wc:${a.color}"><b>${a.n}</b>${ic(`el-${a.el}`)}<span>${esc(a.short)}</span></li>`).join("")}
        </ol>
      </div>
    </div>`;
}

/* ---------- раса и класс: ячейка + галерея ---------- */
function optionsHTML(list, selected, emptyLabel, selectedName) {
  const has = !selected || (list || []).some((e) => e.uuid === selected);
  return `<option value="">${esc(emptyLabel)}</option>
    ${(list || []).map((e) => `<option value="${esc(e.uuid)}"${e.uuid === selected ? " selected" : ""}>${esc(e.name)}</option>`).join("")}
    ${has ? "" : `<option value="${esc(selected)}" selected>${esc(selectedName || selected)}</option>`}`;
}

function cardArt(e, fallback) {
  const src = img(e);
  return src ? `<img src="${esc(src)}" alt="" loading="lazy">` : `<span class="osa-card-ph">${ic(fallback)}</span>`;
}

/** Перезарядка в данных бывает заглушкой (0, 666): показываем только правдоподобную */
function cooldownText(v) {
  const s = String(v ?? "").trim();
  if (!s) return "";
  const n = Number(s);
  if (Number.isFinite(n) && (n <= 0 || n > 20)) return "";
  return `Перезарядка ${s}`;
}

const RSKILL_CAP = 6;

/** Навыки выбранной расы: что каждый даёт, а не только названия. До двух навыков раскрыты сразу. */
function raceSkillsHTML(c, sel, uuid) {
  const list = Array.isArray(sel?.system?.Skills) ? sel.system.Skills.filter((s) => s?.name) : [];
  if (!list.length) return "";
  const pick = !!sel.system.selectOneSkill && list.length > 1;
  const opened = c.o.rskillOpen?.uuid === uuid ? c.o.rskillOpen.set : null;
  const items = list.map((s, i) => {
    const y = s.system || {};
    const desc = plain(y.Description || y.description, 0, { breaks: true });
    const cond = plain(y.EffectConditions, 0, { breaks: true });
    const chips = [String(y.ActionCost ?? "").trim(), cooldownText(y.Cooldown), Number(y.Damage) > 0 ? `Урон ${Number(y.Damage)}` : ""].filter(Boolean);
    const open = opened ? opened.has(i) : list.length <= 2;
    const art = img(s);
    return `<details class="osa-rskill" data-rskill="${i}"${open ? " open" : ""}>
      <summary>
        <span class="osa-rskill-ic">${art ? `<img src="${esc(art)}" alt="" loading="lazy">` : ic("i-race")}</span>
        <span class="osa-rskill-name">${esc(s.name)}</span>
        ${chips.length ? `<span class="osa-rskill-chips">${chips.map((t) => `<span>${esc(t)}</span>`).join("")}</span>` : ""}
        <span class="osa-rskill-caret" aria-hidden="true">${ic("i-chevron")}</span>
      </summary>
      <div class="osa-rskill-body">
        ${desc ? `<p>${esc(desc)}</p>` : '<p class="is-empty">Описание не заполнено.</p>'}
        ${cond ? `<p class="osa-rskill-cond"><b>Условие:</b> ${esc(cond)}</p>` : ""}
      </div>
    </details>`;
  }).join("");
  const note = pick ? "Один на выбор — выберете после «Далее»" : list.length > 1 ? "Персонаж получит все" : "Персонаж получит его";
  // длинный список (Инсектоид, Зверолюд) не выталкивает галерею: сначала RSKILL_CAP навыков и кнопка «показать все»
  const long = list.length > RSKILL_CAP;
  const capped = long && c.o.rskillAll !== uuid;
  return `<section class="osa-rskills${list.length > 4 ? " is-many" : ""}${capped ? " is-capped" : ""}" aria-label="Навыки расы">
    <header class="osa-rskills-head"><span>Навыки расы <b>${list.length}</b></span><em>${note}</em></header>
    <div class="osa-rskill-list" id="osa-rskills-${esc(c.app.appId)}">${items}</div>
    ${long ? `<button type="button" class="osa-more osa-rskill-all" data-rskill-all aria-controls="osa-rskills-${esc(c.app.appId)}" aria-expanded="${!capped}"><span>${capped ? `Показать все навыки · ${list.length}` : "Свернуть список"}</span>${ic("i-chevron")}</button>` : ""}
  </section>`;
}

function raceHTML(c) {
  const { app, data } = c;
  const uuid = data.raceUuid;
  const sel = entry(uuid);
  const name = data.selectedRaceName || sel?.name || "";
  const advs = sel ? advTexts(app, sel.system) : [];
  const hero = uuid ? `
    <div class="osa-pick-hero">
      <div class="osa-photo${img(sel) ? " has-art" : ""}">${img(sel) ? `<img src="${esc(img(sel))}" alt="">` : '<svg class="osa-photo-empty" viewBox="0 0 100 100" aria-hidden="true"><use href="#osa-sil-cadet"/></svg>'}</div>
      <div class="osa-pick-info">
        <div class="osa-pick-row"><strong class="osa-pick-name">Выбрана раса: ${esc(name)}</strong><span class="osa-pick-tag">${ic("i-check")}Раса</span></div>
        ${advs.length ? `<div class="os-pill-list">${advs.map((t) => `<span class="os-pill"><span class="os-pill-text">${esc(t)}</span></span>`).join("")}</div>` : ""}
        ${sel?.system?.lifeExpectancy ? `<dl class="osa-facts"><div><dt>Жизнь</dt><dd>${esc(sel.system.lifeExpectancy)}</dd></div></dl>` : ""}
      </div>
      ${raceSkillsHTML(c, sel, uuid)}
    </div>` : "";
  return `
    <p class="osa-sec osa-lead">Добавьте <strong>расу</strong>. Раса будет добавлена в персонажа и применит бонусы/штрафы.</p>
    <div class="osa-sec os-ccw-dropwrap">
      <div class="os-ccw-dropzone osa-drop osa-drop--hero ${uuid ? "is-filled" : "is-empty"}" data-drop="race">
        ${uuid ? hero : `<div class="osa-drop-main">${ic("i-tray")}<div><strong>Перетащите Item расы сюда</strong><span class="notes">Можно перетащить из Items или из Compendium. Или выберите карточку ниже.</span></div></div>`}
        ${uuid ? `<div class="os-ccw-actions">${mini("clear-race", "Очистить", "i-x")}</div>` : ""}
      </div>
      ${(data.races || []).length ? `<div class="osa-gallery" role="radiogroup" aria-label="Расы">
        ${data.races.map((r, i) => {
          const e = entry(r.uuid);
          const on = r.uuid === uuid;
          const sub = e ? advTexts(app, e.system).join(" · ") : "";
          return `<button type="button" class="osa-card osa-card--race${on ? " is-on" : ""}" role="radio" aria-checked="${on}"
              data-osa-pick="raceUuid" data-uuid="${esc(r.uuid)}" draggable="true" style="--i:${Math.min(i, 14)}" tabindex="${(uuid ? on : i === 0) ? 0 : -1}">
            <span class="osa-card-art">${cardArt(e, "i-race")}</span>
            <span class="osa-card-name">${esc(r.name)}</span>
            ${sub ? `<span class="osa-card-sub">${esc(sub)}</span>` : ""}
            <i class="osa-card-check" aria-hidden="true">${ic("i-check")}</i>
          </button>`;
        }).join("")}
      </div>` : ""}
      <details class="os-ccw-details osa-fallback">
        <summary>Или выбрать из списка</summary>
        <div class="form-group"><label>Раса</label>
          <select name="raceUuid">${optionsHTML(data.races, uuid, "— Выберите расу —", name)}</select>
        </div>
      </details>
    </div>`;
}

function classOpens(app, sys) {
  const out = [];
  try { if (app._classHasPerkAllocation(sys)) out.push("О.П."); } catch (e) { /* ignore */ }
  try { if (app._classHasBaseEquipmentAllocation(sys)) out.push("Базовая экипировка"); } catch (e) { /* ignore */ }
  try { if (app._classHasSpecializedEquipmentAllocation(sys)) out.push("Спец. экипировка"); } catch (e) { /* ignore */ }
  return out;
}

function classHTML(c) {
  const { app, data } = c;
  const uuid = data.classUuid;
  const sel = entry(uuid);
  const name = data.selectedClassName || sel?.name || "";
  const advs = sel ? advTexts(app, sel.system) : [];
  const hp = Number(sel?.system?.HpBonus) || 0;
  const opens = sel ? classOpens(app, sel.system) : [];
  const skills = sel ? classSkillsLine(app, sel) : "";
  const desc = plain(sel?.system?.description, 0, { breaks: true });
  const descOpen = !!desc && c.o.descOpen === uuid;
  const hero = uuid ? `
    <div class="osa-pick-hero is-class">
      <div class="osa-photo${img(sel) ? " has-art" : ""} is-emblem">${img(sel) ? `<img src="${esc(img(sel))}" alt="">` : `<span class="osa-card-ph">${ic("i-academy")}</span>`}</div>
      <div class="osa-pick-info">
        <div class="osa-pick-row"><strong class="osa-pick-name">Выбран класс: ${esc(name)}</strong><span class="osa-pick-tag">${ic("i-check")}Класс</span></div>
        ${desc ? `<div class="osa-desc${descOpen ? " is-open" : ""}">
          <p class="osa-pick-desc" id="osa-class-desc">${esc(desc)}</p>
          <button type="button" class="osa-more" data-osa-more aria-controls="osa-class-desc" aria-expanded="${descOpen}" hidden>
            <span>${descOpen ? "Свернуть" : "Развернуть"}</span>${ic("i-chevron")}</button>
        </div>` : ""}
        ${advs.length || hp ? `<div class="os-pill-list">${advs.map((t) => `<span class="os-pill"><span class="os-pill-text">${esc(t)}</span></span>`).join("")}
          ${hp ? `<span class="os-pill"><span class="os-pill-text">Здоровье <b>${signed(hp)}</b></span></span>` : ""}</div>` : ""}
        ${skills}
        ${sel ? `<div class="osa-opens">${opens.length ? `${ic("i-plus")}Добавит шаги: <b>${esc(opens.join(" · "))}</b>` : `${ic("i-check")}Без выбора курса и экипировки`}</div>` : ""}
      </div>
    </div>` : "";
  return `
    <p class="osa-sec osa-lead">Добавьте <strong>класс</strong>. Класс будет добавлен в персонажа и применит бонусы/штрафы. Если у класса есть выбор навыка — появится отдельное окно. После этого последовательно откроются шаги О.П. и экипировки, если они настроены у класса.</p>
    <div class="osa-sec os-ccw-dropwrap">
      <div class="os-ccw-dropzone osa-drop osa-drop--hero ${uuid ? "is-filled" : "is-empty"}" data-drop="class">
        ${uuid ? hero : `<div class="osa-drop-main">${ic("i-tray")}<div><strong>Перетащите Item класса сюда</strong><span class="notes">Можно перетащить из Items или из Compendium. Или выберите карточку ниже.</span></div></div>`}
        ${uuid ? `<div class="os-ccw-actions">${mini("clear-class", "Очистить", "i-x")}</div>` : ""}
      </div>
      ${(data.classes || []).length ? `<div class="osa-gallery osa-gallery--class" role="radiogroup" aria-label="Классы">
        ${data.classes.map((k, i) => {
          const e = entry(k.uuid);
          const on = k.uuid === uuid;
          const pp = Number(e?.system?.perkPointBudget) || 0, ep = Number(e?.system?.equipmentPointBudget) || 0;
          return `<button type="button" class="osa-card osa-card--class${on ? " is-on" : ""}" role="radio" aria-checked="${on}"
              data-osa-pick="classUuid" data-uuid="${esc(k.uuid)}" draggable="true" style="--i:${Math.min(i, 14)}" tabindex="${(uuid ? on : i === 0) ? 0 : -1}">
            <span class="osa-card-art">${cardArt(e, "i-academy")}</span>
            <span class="osa-card-name">${esc(k.name)}</span>
            ${e ? `<span class="osa-card-sub"><b>${pp}</b> О.П. · <b>${ep}</b> О.Э.</span>` : ""}
            <i class="osa-card-check" aria-hidden="true">${ic("i-check")}</i>
          </button>`;
        }).join("")}
      </div>` : ""}
      <details class="os-ccw-details osa-fallback">
        <summary>Или выбрать из списка</summary>
        <div class="form-group"><label>Класс</label>
          <select name="classUuid">${optionsHTML(data.classes, uuid, "— Выберите класс —", name)}</select>
        </div>
      </details>
    </div>`;
}

/** Навыки класса: сколько выбирается и из чего (варианты одного навыка идут одной строкой, как в окне выбора) */
function classSkillsLine(app, sel) {
  let groups = [];
  let count = 1;
  try {
    groups = app._groupClassSkills?.(sel) || [];
    count = app._getClassSkillPickCount?.(sel, groups) || 1;
  } catch (err) { return ""; }
  if (!groups.length) return "";
  const names = groups.map((g) => g.label).join(" · ");
  const head = groups.length <= count ? `все: ${groups.length}` : `${count} из ${groups.length} на выбор`;
  return `<div class="osa-opens">${ic("i-tech")}Навыки класса (${head}): <b>${esc(names)}</b></div>`;
}

/* ---------- О.П. и экипировка: модели из _get*AllocationData ---------- */
function helpBtn(action, uuid, name, desc, emptyText) {
  const tip = name ? `${name}\n\n${desc || "Описание отсутствует."}` : emptyText;
  return `<button type="button" class="os-ccw-help" data-action="${action}" data-choice-uuid="${esc(uuid)}" data-choice-name="${esc(name)}" data-description="${esc(desc)}"
    data-help-tooltip="${esc(tip)}" aria-label="${esc(tip)}">${ic("i-help")}</button>`;
}

function choiceOptions(choices, selected, emptyLabel) {
  return `<option value="" data-description="" data-choice-name="">${esc(emptyLabel)}</option>
    ${(choices || []).map((ch) => `<option value="${esc(ch.uuid)}" data-description="${esc(ch.description)}" data-choice-description="${esc(ch.description)}" data-choice-name="${esc(ch.name)}"${ch.uuid === selected ? " selected" : ""}>${esc(ch.name)}</option>`).join("")}`;
}

function folderHTML(vm, action, attr, disabled = false) {
  if (vm.allowFolderSelection) {
    return `<div class="osa-folders">${(vm.folderLevels || []).map((l) => `
      <select data-action="${action}" ${attr}="${esc(vm.id)}" data-level="${esc(l.level)}" data-parent="${esc(l.parentPath ?? "")}" aria-label="Папка, уровень ${Number(l.level) + 1}"${disabled ? " disabled" : ""}>
        <option value="">${esc(l.placeholder)}</option>${(l.options || []).map((op) => `<option value="${esc(op.value)}"${String(op.value) === String(l.selectedValue ?? "") ? " selected" : ""}>${esc(op.label)}</option>`).join("")}
      </select>`).join("")}</div>
      <p class="notes">${vm.folderSummary ? `Текущая папка: <strong>${esc(vm.folderSummary)}</strong>` : "Папку можно выбрать прямо здесь, в помощнике создания."}</p>`;
  }
  if (vm.missingConfiguredFolder) return `<p class="notes is-error">${ic("i-alert")}Для этого варианта папка не зафиксирована в классе. Либо выберите её в классе, либо включите чекбокс выбора папки в помощнике.</p>`;
  if (vm.folderSummary) return `<p class="notes">${ic("i-folder")}Папка фиксирована классом: <strong>${esc(vm.folderSummary)}</strong></p>`;
  return "";
}

function grantAllHTML(vm, text) {
  return `<p class="notes">${text}</p>
    ${(vm.grantedChoices || []).length ? `<div class="os-ccw-grantall-list">${vm.grantedChoices.map((ch) => `<span class="os-ccw-grantall-pill">${esc(ch.name)}</span>`).join("")}</div>` : ""}`;
}

function budgetHTML({ code, spent, budget, label }) {
  spent = Number(spent) || 0;
  budget = Number(budget) || 0;
  const left = budget - spent;
  const n = Math.min(40, Math.max(budget, spent));
  const pips = Array.from({ length: n }, (_, i) => `<i class="${i < spent ? (i >= budget ? "is-over" : "is-on") : ""}"></i>`).join("");
  return `<div class="osa-sec osa-budget${left < 0 ? " is-over" : left === 0 && budget ? " is-full" : ""}" data-budget="${code}">
    <div class="osa-budget-top"><span class="osa-budget-name">${label}</span><b class="osa-budget-num">${spent}</b><small>/ ${budget}</small>
      <span class="osa-budget-left">Осталось <b>${left}</b></span></div>
    <div class="osa-pips" aria-hidden="true">${pips || '<span class="notes">Бюджет класса 0</span>'}</div>
    <div class="os-ccw-chip">${label}: ${spent} / ${budget} · Осталось: ${left}</div>
  </div>`;
}

function offerHTML(vm, { kind, removeAction, addAction, pickAction, folderAction, helpAction, attr, unit }) {
  const what = kind === "perk" ? "элемент" : "предмет";
  const count = Number(vm.selectedCount) || 0;
  let purchases;
  if (vm.grantAll) {
    purchases = grantAllHTML(vm, count
      ? `Будет выдано всё содержимое выбранной папки: <strong>${esc(vm.count)}</strong>.`
      : "Этот вариант выдаст всё содержимое выбранной папки целиком и берётся один раз.");
  } else if (count) {
    purchases = `<div class="osa-purchases">${(vm.purchases || []).map((p) => `
      <div class="form-group osa-purchase">
        <label>Покупка ${esc(p.labelNumber)} — что взять</label>
        <div class="os-ccw-choice-row">
          ${helpBtn(helpAction, p.selectedUuid, p.selectedChoiceName, p.selectedChoiceDescription, `Сначала выберите ${what}.`)}
          <select data-action="${pickAction}" ${attr}="${esc(vm.id)}" data-pick-index="${esc(p.pickIndex)}">${choiceOptions(vm.choices, p.selectedUuid, `— Выберите ${what} —`)}</select>
        </div>
      </div>`).join("")}
      <p class="notes">Наведи на ? чтобы увидеть описание. Двойной клик по ? откроет лист выбранного элемента.</p></div>`;
  } else {
    purchases = `<p class="notes">Каждая покупка этого варианта даёт 1 ${what} из выбранной папки. Можно брать несколько раз.</p>`;
  }
  return `<article class="osa-offer${count ? " is-taken" : ""}" ${attr}="${esc(vm.id)}">
    <header class="osa-offer-head">
      <div class="osa-offer-title"><strong>${esc(vm.label)}</strong>${vm.folderName ? `<span class="notes">${esc(vm.folderName)}</span>` : ""}</div>
      <div class="osa-stepper">
        <span class="osa-cost"><b>${esc(vm.cost)}</b> ${unit}</span>
        <button type="button" class="osa-step-btn" data-action="${removeAction}" ${attr}="${esc(vm.id)}" aria-label="Убрать покупку"${count ? "" : " disabled"}>${ic("i-minus")}</button>
        <span class="os-ccw-chip osa-count" aria-live="polite">${count}</span>
        <button type="button" class="osa-step-btn" data-action="${addAction}" ${attr}="${esc(vm.id)}" aria-label="Добавить покупку"${vm.grantAll && count ? " disabled" : ""}>${ic("i-plus")}</button>
      </div>
    </header>
    ${folderHTML(vm, folderAction, attr)}
    ${purchases}
  </article>`;
}

function perkHTML(c) {
  const d = c.data.perkAllocation || {};
  const courses = d.courses || [];
  return `
    <p class="osa-sec osa-lead"><strong>Распределение О.П.</strong>: выберите дополнительные варианты специализированного курса в рамках бюджета класса. В списке показывается всё содержимое выбранной папки, а не только перки.</p>
    ${budgetHTML({ code: "op", spent: d.spent, budget: d.budget, label: "О.П." })}
    <div class="osa-sec osa-offers">${courses.length ? courses.map((vm) => offerHTML(vm, {
      kind: "perk", removeAction: "course-entry-remove", addAction: "course-entry-add", pickAction: "course-entry-pick", folderAction: "course-folder-pick", helpAction: "course-choice-help", attr: "data-course-id", unit: "О.П."
    })).join("") : '<div class="os-empty">Для этого класса не настроены варианты специализированного курса.</div>'}</div>
    <p class="osa-sec notes osa-note">Базовые перки класса выдаются автоматически отдельно. Здесь вы сами решаете, на что тратить О.П. Повторяемые варианты можно брать несколько раз, пока хватает очков. Этот шаг можно пропустить.</p>`;
}

function baseEqHTML(c) {
  const d = c.data.baseEquipmentAllocation || {};
  const entries = d.entries || [];
  return `
    <p class="osa-sec osa-lead"><strong>Базовая экипировка бойца</strong>: для каждого настроенного выбора возьмите 1 предмет из папки, всю папку целиком или, если класс это разрешает, обменяйте этот выбор на О.Э.</p>
    ${d.exchangeTotal ? `<div class="osa-sec osa-exchange-total">${ic("i-swap")}<span>Сейчас за обмены уже набрано <strong>${esc(d.exchangeTotal)} О.Э.</strong> Они будут доступны на следующем шаге специализированной экипировки.</span></div>` : ""}
    <div class="osa-sec osa-offers">${entries.length ? entries.map((e) => `
      <article class="osa-offer osa-kit${e.exchanged ? " is-exchanged" : ""}${e.selectedUuid || e.grantAll ? " is-taken" : ""}" data-entry-id="${esc(e.id)}">
        <header class="osa-offer-head">
          <div class="osa-offer-title"><strong>${esc(e.label)}</strong>${e.folderName ? `<span class="notes">${esc(e.folderName)}</span>` : ""}</div>
          ${e.exchangeable ? `<label class="osa-swap"><input type="checkbox" data-action="base-equipment-exchange-toggle" data-entry-id="${esc(e.id)}"${e.exchanged ? " checked" : ""}>
            <span>Обменять на <b>${esc(e.exchangePoints)}</b> О.Э.</span></label>` : ""}
        </header>
        ${folderHTML(e, "base-equipment-folder-pick", "data-entry-id", !!e.exchanged)}
        ${e.exchanged ? `<p class="notes osa-coin">${ic("i-coin")}Этот вариант будет обменян на <strong>${esc(e.exchangePoints)} О.Э.</strong> Предметы по нему не выдаются.</p>`
          : e.grantAll ? grantAllHTML(e, e.count ? `Будет выдано всё содержимое выбранной папки: <strong>${esc(e.count)}</strong>.` : "Этот вариант выдаст всё содержимое выбранной папки целиком.")
          : `<div class="form-group osa-purchase"><label>Что взять</label>
              <div class="os-ccw-choice-row">
                ${helpBtn("base-equipment-choice-help", e.selectedUuid, e.selectedChoiceName, e.selectedChoiceDescription, "Сначала выберите предмет.")}
                <select data-action="base-equipment-pick" data-entry-id="${esc(e.id)}"${e.exchanged ? " disabled" : ""}>${choiceOptions(e.choices, e.selectedUuid, "— Выберите предмет —")}</select>
              </div>
              <p class="notes">Наведи на ? чтобы увидеть описание. Двойной клик по ? откроет лист выбранного элемента.</p></div>`}
      </article>`).join("") : '<div class="os-empty">Для этого класса не настроены варианты базовой экипировки.</div>'}</div>`;
}

function specEqHTML(c) {
  const d = c.data.specializedEquipmentAllocation || {};
  const entries = d.entries || [];
  return `
    <p class="osa-sec osa-lead"><strong>Специализированная экипировка бойца</strong>: выберите дополнительные варианты в рамках доступных О.Э. Можно покупать повторяемые варианты несколько раз, пока хватает очков.</p>
    ${budgetHTML({ code: "oe", spent: d.spent, budget: d.budget, label: "О.Э." })}
    <p class="osa-sec notes">Доступно О.Э. с учётом обменов базовой экипировки: <strong>${esc(d.budget ?? 0)}</strong>.</p>
    <div class="osa-sec osa-offers">${entries.length ? entries.map((vm) => offerHTML(vm, {
      kind: "eq", removeAction: "specialized-equipment-entry-remove", addAction: "specialized-equipment-entry-add", pickAction: "specialized-equipment-entry-pick",
      folderAction: "specialized-equipment-folder-pick", helpAction: "specialized-equipment-choice-help", attr: "data-entry-id", unit: "О.Э."
    })).join("") : '<div class="os-empty">Для этого класса не настроены варианты специализированной экипировки.</div>'}</div>`;
}

/* ---------- Академия и ранг ---------- */
function magicBlockHTML(c, { prefix, drop, title, available }) {
  const d = c.data;
  if (!available) return `<div class="osa-sec osa-block"><h3 class="osa-h3"><span>${title}</span></h3><p class="notes osa-nomagic">${ic("i-lock")}Маг. прокачка недоступна: у персонажа сейчас состояние <strong>«Без магии»</strong>.</p></div>`;
  const name = d[`${prefix}SpellNewName`], skipped = d[`${prefix}MagicSkipped`];
  const actions = name
    ? mini(`clear-${prefix}-spell`, "Очистить", "i-x") + mini(`skip-${prefix}-magic`, "Пропустить маг. прокачку", "i-skip")
    : skipped ? mini(`clear-${prefix}-spell`, "Сбросить", "i-reload") : mini(`skip-${prefix}-magic`, "Пропустить маг. прокачку", "i-skip");
  const drop1 = dropHTML({ drop, name, skipped, label: "Маг. прокачка", skippedText: "Маг. прокачка будет пропущена", newLabel: "Новое заклинание", emptyTitle: "Или перетащите сюда своё заклинание", actions, icon: "i-rune", openUuid: c.st[`${prefix}SpellNewUuid`] });
  const ladder = ladderBlockHTML(c.app, { keys: LADDER_KEYS[`${prefix}Spell`], affinity: c.st.magAffinity, skipped });
  if (ladder) {
    return `<div class="osa-sec osa-block is-ladder">
      <h3 class="osa-h3"><span>${title}</span></h3>
      ${ladder}
      <div class="os-ccw-dropwrap osa-split is-compact">${drop1}</div></div>`;
  }
  return `<div class="osa-sec osa-block">
    <h3 class="osa-h3"><span>${title}</span></h3>
    <div class="os-ccw-dropwrap osa-split">
      ${drop1}
      <div class="osa-or"><span>или повысить уровень существующего</span>
        ${upgradeListHTML({ name: `${prefix}SpellUpgradeId`, items: d.spells, value: d[`${prefix}SpellUpgradeId`], kind: "Заклинание" })}</div>
    </div></div>`;
}

/** Блок классового навыка ранга; закрывающий </div> и примечание добавляет rankHTML */
function skillBlockHTML(c, skillActions) {
  const d = c.data;
  const drop1 = dropHTML({ drop: "rank-skill", name: d.rankSkillNewName, skipped: d.rankSkillSkipped, label: "Классовый навык", skippedText: "Классовый навык будет пропущен", newLabel: "Новый навык/перк", emptyTitle: "Или перетащите сюда свой навык или перк", actions: skillActions, icon: "i-tech", openUuid: c.st.rankSkillNewUuid });
  const ladder = ladderBlockHTML(c.app, { keys: LADDER_KEYS.rankSkill, skipped: d.rankSkillSkipped });
  if (ladder) {
    return `<div class="osa-sec osa-block is-ladder">
      <h3 class="osa-h3"><span>Классовый навык</span></h3>
      ${ladder}
      <div class="os-ccw-dropwrap osa-split is-compact">${drop1}</div>`;
  }
  return `<div class="osa-sec osa-block">
      <h3 class="osa-h3"><span>Классовый навык</span></h3>
      <div class="os-ccw-dropwrap osa-split">
        ${drop1}
        <div class="osa-or"><span>или повысить уровень существующего</span>
          ${upgradeListHTML({ name: "rankSkillUpgradeId", items: d.skills, value: d.rankSkillUpgradeId, kind: "Способность / перк", group: "circle-perk" })}</div>
      </div>`;
}

function academyHTML(c) {
  const d = c.data;
  const lim = Number(d.academyRankLimiter) || 0;
  return `
    <p class="osa-sec osa-lead"><strong>Завершение Академии</strong>: 3 очка характеристик и <strong>1 очко маг. прокачки</strong>.</p>
    <div class="osa-sec osa-block">${boardHTML({ title: "Очки Академии", limiter: lim, chars: c.chars, idp: "osa-ccw",
      slots: SLOTS_ACADEMY.map((n) => ({ name: n, value: d[n] || "" })) })}
      <p class="notes">Нельзя вкладывать больше 1 очка в одну характеристику за этот шаг. Лимитер текущего ранга: <strong>+${lim}</strong> (нельзя поднять характеристику выше лимитера во время распределения).</p>
    </div>
    ${magicBlockHTML(c, { prefix: "academy", drop: "academy-spell", title: "Маг. прокачка Академии", available: d.academyMagicAvailable })}
    <p class="osa-sec notes osa-note">Для маг. прокачки можно взять <strong>новое</strong> заклинание или <strong>повысить уровень</strong> существующего. О.О у заклинаний сохраняются, кроме случая достижения максимального уровня — тогда прогресс становится 0.</p>`;
}

function rankHTML(c) {
  const d = c.data;
  const lim = Number(d.rankUpNewRankLimiter) || 0;
  const skillActions = d.rankSkillNewName
    ? mini("clear-rank-skill", "Очистить", "i-x") + mini("skip-rank-skill", "Пропустить классовый навык", "i-skip")
    : d.rankSkillSkipped ? mini("clear-rank-skill", "Сбросить", "i-reload") : mini("skip-rank-skill", "Пропустить классовый навык", "i-skip");
  return `
    <div class="osa-sec osa-rankline"><span class="osa-rank-from">0</span>${ic("i-arrow-r")}<span class="osa-rank-to">1</span>
      <p><strong>Повышение с 0 до 1 ранга</strong>: 2 очка характеристик, <strong>1 очко маг. прокачки</strong> и <strong>1 очко классового навыка</strong>.</p></div>
    <div class="osa-sec osa-block">${boardHTML({ title: "Очки ранга", limiter: lim, chars: c.chars, idp: "osa-ccw", slots: SLOTS_RANK.map((n) => ({ name: n, value: d[n] || "" })) })}
      <p class="notes">Нельзя вкладывать больше 1 очка в одну характеристику за этот шаг. Лимитер нового ранга: <strong>+${lim}</strong>.</p></div>
    ${magicBlockHTML(c, { prefix: "rank", drop: "rank-spell", title: "Маг. прокачка ранга", available: d.rankMagicAvailable })}
    ${skillBlockHTML(c, skillActions)}
      <p class="notes">Расовые навыки сюда не попадают и не могут быть повышены за очко классового навыка.</p>
    </div>
    <p class="osa-sec notes osa-note">Нельзя вкладывать больше 1 очка в одну характеристику за этот шаг. Для магии и классового навыка логика такая же, как в обычном окне повышения ранга: можно взять новый Item или повысить уровень существующего. О.О сохраняются, кроме достижения максимального уровня.</p>`;
}

/* ---------- итог ---------- */
function summaryHTML(c) {
  const s = c.data.summary || {};
  const rank = Number(c.app.actor?.system?.Rank ?? 0) || 0;
  const rows = [["Раса", s.race], ["Класс", s.class], ["Выборы за О.П.", s.perks], ["Базовая экипировка", s.baseEquipment], ["Специализированная экипировка", s.specializedEquipment],
    ["Академия", s.academy], ["Ранг", s.rank], ["Маг. потенциал", s.magPotential], ["Предрасположенность", s.magAffinity]];
  return `
    <div class="osa-sec osa-grad">
      <div class="osa-grad-stamp" aria-hidden="true"><span>Выпуск</span><b>Боец · ранг ${rank}</b></div>
      <h3 class="osa-display osa-grad-name">${esc(c.app.actor?.name ?? "")}</h3>
      <p class="osa-grad-line">${[s.race, s.class, `ранг ${rank}`].filter((v) => v && v !== "—").map((v) => `<span>${esc(v)}</span>`).join("")}</p>
    </div>
    <ul class="osa-sec os-ccw-summary">${rows.map(([k, v], i) => `<li style="--i:${i}"><span>${esc(k)}</span><strong>${esc(v ?? "—")}</strong></li>`).join("")}</ul>
    <p class="osa-sec notes osa-note">Вы можете закрыть помощник. Все изменения уже применены.</p>`;
}

/* ---------- досье ---------- */
function dossierHTML(c) {
  const { app, data, st, o } = c;
  const actor = app.actor;
  const raceItem = actor?.items?.find?.((i) => i.type === "Race");
  const classItem = actor?.items?.find?.((i) => i.type === "Class");
  const raceE = entry(st.raceUuid);
  const classE = entry(st.classUuid);
  const raceName = data.selectedRaceName || raceE?.name || raceItem?.name || "";
  const className = data.selectedClassName || classE?.name || classItem?.name || "";
  const raceImg = img(raceE) || img(raceItem);
  const classImg = img(classE) || img(classItem);
  const racePending = !!st.raceUuid && st.raceUuid !== o.appliedRace;
  const classPending = !!st.classUuid && st.classUuid !== o.appliedClass;
  const aff = AFFINITY.find((a) => a.name === st.magAffinity);
  const rank = Number(actor?.system?.Rank ?? 0) || 0;

  const vals = actorValues(actor);
  const tracked = ["race", "cls", "academy", "rank"];
  const base = {};
  for (const ch of c.chars) {
    let v = Number(vals[ch.key]) || 0;
    for (const k of tracked) v -= Number(o.contrib[k][ch.key]) || 0;
    base[ch.key] = v;
  }
  const pending = {};
  if (c.step === S.RACE && racePending && raceE) pending.race = fixedAdv(raceE.system);
  if (c.step === S.CLASS && classPending && classE) pending.cls = fixedAdv(classE.system);
  if (c.step === S.ACADEMY) pending.academy = picksOf(data, SLOTS_ACADEMY);
  if (c.step === S.RANK_UP) pending.rank = picksOf(data, SLOTS_RANK);
  const potMagic = Number(o.contrib.pot.Magic) || 0;
  const bonus = potMagic ? { Magic: { text: signed(potMagic), title: "Магический потенциал" } } : {};
  const tag = (dt, dd, extra = "") => `<div${extra}><dt>${dt}</dt><dd>${dd}</dd></div>`;

  const pp = data.perkAllocation || {}, eq = data.specializedEquipmentAllocation || {};
  const showBudgets = !!classItem && ((Number(pp.budget) || 0) > 0 || (Number(eq.budget) || 0) > 0);
  return `<aside class="osa-dossier" aria-label="Личное дело">
    <div class="osa-dos-id">
      <div class="osa-photo${raceImg ? " has-art" : ""}${c.step === S.SUMMARY ? " is-final" : ""}">
        ${raceImg ? `<img src="${esc(raceImg)}" alt="">` : '<svg class="osa-photo-empty" viewBox="0 0 100 100" aria-hidden="true"><use href="#osa-sil-cadet"/></svg>'}
        ${className ? `<span class="osa-photo-badge" title="${esc(className)}">${classImg ? `<img src="${esc(classImg)}" alt="">` : ic("i-academy")}</span>` : ""}
        <span class="osa-photo-stamp" aria-hidden="true">Выпуск</span>
      </div>
      <div class="osa-dos-name">
        <b>${esc(actor?.name ?? "")}</b>
        <span>${rank ? "Боец" : "Курсант"} · ранг <em class="osa-rankval">${rank}</em></span>
      </div>
    </div>
    ${shopKind(c) ? shopDossierHTML(c, shopKind(c)) : `<dl class="osa-dos-tags">
      ${tag("Потенциал", st.magPotentialTier ? `${esc(st.magPotentialTier)}${st.magPotentialBonus ? ` <b>+${esc(st.magPotentialBonus)}</b>` : ""}` : "—")}
      ${tag("Стихия", c.noMagic ? "нет" : aff ? `<i class="osa-el" style="--wc:${aff.color}">${ic(`el-${aff.el}`)}</i>${esc(aff.short)}` : st.magAffinity ? esc(st.magAffinity) : "—")}
      ${tag("Раса", raceName ? esc(raceName) : "—", racePending ? ' class="is-pending"' : "")}
      ${tag("Класс", className ? esc(className) : "—", classPending ? ' class="is-pending"' : "")}
    </dl>
    <div class="osa-dos-scroll">
      ${statsTableHTML({ chars: c.chars, cols: COLS, contrib: o.contrib, base, pending, bonus })}
    </div>
    ${showBudgets ? `<div class="osa-dos-budgets">
      <span class="${pp.budget && pp.spent >= pp.budget ? "is-full" : ""}" title="Очки перков: потрачено из бюджета">О.П. <b>${Number(pp.spent) || 0}</b><small>/${Number(pp.budget) || 0}</small></span>
      <span class="${eq.budget && eq.spent >= eq.budget ? "is-full" : ""}" title="Очки экипировки: потрачено из бюджета">О.Э. <b>${Number(eq.spent) || 0}</b><small>/${Number(eq.budget) || 0}</small></span></div>` : ""}`}
  </aside>`;
}

/** Витрина на шаге: «op» курс, «kit» только комплект, «spec» только О.Э., «both» общий арсенал */
function shopKind(c) {
  const d = c.data;
  if (c.step === S.PERK_POINTS && d.isPerkPoints) return "op";
  if (c.step === S.BASE_EQUIPMENT && d.isBaseEquipment) return arsenalMerged(c.app) ? "both" : "kit";
  if (c.step === S.SPECIALIZED_EQUIPMENT && d.isSpecializedEquipment) return "spec";
  return "";
}

/* ---------- «Далее» под замком (module/ui/academy/gate.js) ---------- */

/** Состояние мастера с учётом ещё не записанных полей формы — так же, как его читает _onNext */
function gateMissing(app, { data = osa(app).lastData || {}, st = app.state || {} } = {}) {
  try {
    return missingFor(app, { step: app.step, data, st, keys: LADDER_KEYS, merged: arsenalMerged(app) });
  } catch (err) {
    console.warn("[Академия] проверка «Далее»", err);
    return [];
  }
}

/** После рендера и при вводе в поля: замок на месте, снятие замка — короткий отклик */
function bindGate(app, form) {
  const o = osa(app);
  bindGateLive(form, {
    memo: o, step: app.step, last: app.step >= S.SUMMARY,
    check: () => gateMissing(app, { st: liveState(app) }),
    onReady: (silent) => { o.fx.replay(form.querySelector(".osa-nextgate"), "is-ready"); if (!silent) sfx("pointAdd", 1); }
  });
}

function footerHTML(c) {
  const d = c.data;
  const last = c.step >= S.SUMMARY;
  const hasRequired = (d.perkAllocation?.courses || []).some((v) => v.required);
  const note = c.footNote && c.footNote.text ? `<span class="osa-foot-note${c.footNote.warn ? " is-warn" : ""}">${c.footNote.warn ? ic("i-alert") : ""}${esc(c.footNote.text)}</span>` : "";
  return `<footer class="os-ccw-footer">
    <button type="button" class="osa-btn is-ghost" data-action="cancel">${ic("i-close")}Закрыть</button>
    <div class="os-ccw-spacer"></div>
    ${note}
    ${d.isPerkPoints && !hasRequired ? `<button type="button" class="osa-btn" data-action="skip-perk-points">${ic("i-skip")}Пропустить</button>` : ""}
    ${d.canBack ? `<button type="button" class="osa-btn" data-action="back">${ic("i-arrow-l")}Назад</button>` : ""}
    ${gateHTML({ appId: c.app.appId, label: d.nextLabel, last, missing: gateMissing(c.app, { data: d, st: c.st }) })}
  </footer>`;
}

/* ================================================================== после рендера: слушатели и эффекты */

function afterRender(app, html) {
  const o = osa(app);
  const fx = o.fx;
  const el = app.element?.[0];
  const form = (html?.[0] instanceof HTMLFormElement ? html[0] : html?.[0]?.querySelector?.("form")) || el?.querySelector("form.osa-form");
  if (!el || !form) return;
  ensureOsaSprite();
  fx.ensureLayers({ sigil: "sig-academy", extra: '<i class="osa-bd-scan"></i><i class="osa-bd-dust"></i>' });
  try { osiApplyScheme(el); } catch (e) { /* схема игрока необязательна */ }

  const step = app.step;
  const dir = o.pre?.dir ?? 0;
  const flow = app.stepFlow;
  el.dataset.step = String(step);
  el.classList.toggle("is-summary", step === S.SUMMARY);
  const aff = AFFINITY.find((a) => a.name === app.state.magAffinity) || (step === S.MAG_AFFINITY ? AFFINITY.find((a) => a.n === shownD12({ app, data: { manualD12: app.state.manualD12 }, st: app.state })) : null);
  if (aff && app.state.magPotentialTier !== "Без магии") { el.style.setProperty("--el", aff.color); el.classList.add("has-el"); }
  else { el.style.removeProperty("--el"); el.classList.remove("has-el"); }

  bindForm(app, form);
  form.querySelectorAll(".osa-stage > .osa-sec").forEach((s, i) => s.style.setProperty("--i", i));
  if (dir) { const body = form.querySelector(".os-ccw-body"); if (body) body.scrollTop = 0; o.keepScroll = null; }
  else restoreScroll(form, o, step);

  fx.setGiant(GIANT[step] ?? "");
  // курсор дорожки едет только при смене шага или длины дорожки, а не на каждый клик внутри шага
  const flowMoved = !!o.prevFlow && o.prevFlow.length !== flow.length;
  requestAnimationFrame(() => placePathCursor(fx, form, !!dir || flowMoved));
  if (dir) stepFx(fx, form, dir);
  if (o.prevFlow && o.prevFlow.length !== flow.length) sfx("pathInsert");
  o.prevFlow = flow;
  o.step = step;

  const changed = diffStats(fx, form, o.pre?.before);
  if (changed && !dir) fx.shake(0.12);
  if (o.popTile) { fx.replay(form.querySelector(`[data-osa-tile="${CSS.escape(o.popTile)}"]`), "is-pop"); o.popTile = null; }

  // отложенные эффекты от обработчиков (покупки, выбор карточки, броски)
  const queue = o.post.splice(0);
  for (const fn of queue) { try { fn(form); } catch (e) { console.warn("[Академия] эффект", e); } }
  if (o.land) { const land = o.land; o.land = null; landFx(app, form, land); }
  if (dir > 0 && step === S.SUMMARY) graduate(app, form);

  if (!o.introDone) {
    o.introDone = true;
    syncSoundButtons(el);
    sfx("itemOpen");
    fx.intro();
    humStart(app.id || "order-character-creation-wizard");
  }
}

function bindForm(app, form) {
  const o = osa(app);
  const fx = o.fx;
  // карточки рас и классов: выбор через системный select (submitOnChange → _updateObject)
  form.querySelectorAll("[data-osa-pick]").forEach((card) => {
    card.addEventListener("click", (ev) => {
      ev.preventDefault();
      if (o.rolling) return;
      const name = card.dataset.osaPick;
      const sel = form.querySelector(`select[name="${name}"]`);
      if (sel?.value === card.dataset.uuid) { sfx("moveLow"); return; }
      setField(form, name, card.dataset.uuid);
    });
    card.addEventListener("dragstart", (ev) => {
      ev.dataTransfer?.setData("text/plain", JSON.stringify({ type: "Item", uuid: card.dataset.uuid }));
      sfx("pickLow");
    });
  });
  bindRoving(form, ".osa-card");

  form.querySelectorAll("[data-osa-tile]").forEach((tile) => {
    tile.addEventListener("click", (ev) => {
      ev.preventDefault();
      tileClick({ fx, form, key: tile.dataset.osaTile, slotNames: app.step === S.ACADEMY ? SLOTS_ACADEMY : SLOTS_RANK, onPop: (k) => { o.popTile = k; } });
    });
  });
  form.querySelectorAll("[data-osa-up]").forEach((b) => b.addEventListener("click", (ev) => { ev.preventDefault(); upgradeClick(form, b); }));

  // звуки поверх системных обработчиков (те уже привязаны в activateListeners)
  form.querySelectorAll('[data-action^="clear-"]').forEach((b) => b.addEventListener("click", () => { sfx("ripLow"); o.post.push(() => fx.flash()); }));
  form.querySelectorAll('[data-action^="skip-"]:not([data-action="skip-perk-points"])').forEach((b) => b.addEventListener("click", () => {
    sfx("stampLow");
    o.post.push((f) => fx.replay(f.querySelector(".os-ccw-dropzone.is-skipped"), "is-drop"));
  }));
  form.querySelector('[data-action="skip-perk-points"]')?.addEventListener("click", () => sfx("stampLow"));
  form.querySelector('[data-action="cancel"]')?.addEventListener("click", () => sfx("ripLow"));
  form.querySelectorAll("details.osa-fallback, details.os-ccw-details").forEach((d) => d.addEventListener("toggle", () => sfx(d.open ? "popupLow" : "moveLow")));
  form.querySelectorAll('select[data-action$="-pick"]:not([data-action*="folder"])').forEach((s) => s.addEventListener("change", () => {
    sfx(s.value ? "dropLow" : "ripLow");
    fx.replay(s.closest(".osa-purchase"), "is-set");
  }));
  form.querySelectorAll('select[data-action*="folder-pick"]').forEach((s) => s.addEventListener("change", () => sfx("toggleLow", 1)));
  bindDropSounds(form);
  bindOpen(form, app.actor);
  bindDescToggle(app, form);
  bindRaceSkills(app, form);
  bindGate(app, form);
  if (o.lastData && [S.PERK_POINTS, S.BASE_EQUIPMENT, S.SPECIALIZED_EQUIPMENT].includes(app.step)) {
    bindShop(app, form, { o, fx, data: o.lastData, rerender, deny });
  }
  if (app.step === S.ACADEMY) bindLadder(app, form, { o, fx, rerender, deny, keys: LADDER_KEYS.academySpell });
  if (app.step === S.RANK_UP) {
    bindLadder(app, form, { o, fx, rerender, deny, keys: LADDER_KEYS.rankSpell });
    bindLadder(app, form, { o, fx, rerender, deny, keys: LADDER_KEYS.rankSkill });
  }
}

/* ключи состояния для лестниц: новый Item из компендиума или повышение своего */
const LADDER_KEYS = {
  academySpell: { id: "academy-spell", kind: "spell", newUuid: "academySpellNewUuid", newName: "academySpellNewName", upgrade: "academySpellUpgradeId", skipped: "academyMagicSkipped" },
  rankSpell: { id: "rank-spell", kind: "spell", newUuid: "rankSpellNewUuid", newName: "rankSpellNewName", upgrade: "rankSpellUpgradeId", skipped: "rankMagicSkipped" },
  rankSkill: { id: "rank-skill", kind: "skill", newUuid: "rankSkillNewUuid", newName: "rankSkillNewName", upgrade: "rankSkillUpgradeId", skipped: "rankSkillSkipped" }
};

/* Описание класса: три строки, кнопка «Развернуть» появляется, только если текст в них не влез.
   Раскрытие запоминается до смены класса и переживает перерисовки мастера. */
/** Раскрытые навыки расы переживают перерисовку; звук только на клик, не на появление открытых <details> */
function bindRaceSkills(app, form) {
  const o = osa(app);
  const uuid = app.state?.raceUuid || "";
  const boxes = [...form.querySelectorAll(".osa-rskill")];
  if (!boxes.length) return;
  const all = form.querySelector("[data-rskill-all]");
  all?.addEventListener("click", (ev) => {
    ev.preventDefault();
    const sec = all.closest(".osa-rskills");
    const open = sec.classList.contains("is-capped");
    sec.classList.toggle("is-capped", !open);
    all.setAttribute("aria-expanded", String(open));
    all.querySelector("span").textContent = open ? "Свернуть список" : `Показать все навыки · ${boxes.length}`;
    o.rskillAll = open ? uuid : null;
    sfx(open ? "popupLow" : "moveLow");
  });
  boxes.forEach((d) => d.querySelector("summary")?.addEventListener("click", () => {
    const willOpen = !d.open;
    sfx(willOpen ? "popupLow" : "moveLow");
    requestAnimationFrame(() => {
      o.rskillOpen = { uuid, set: new Set(boxes.filter((b) => b.open).map((b) => Number(b.dataset.rskill))) };
    });
  }));
}

function bindDescToggle(app, form) {
  const o = osa(app);
  const box = form.querySelector(".osa-desc");
  const btn = box?.querySelector("[data-osa-more]");
  const p = box?.querySelector(".osa-pick-desc");
  if (!btn || !p) return;
  const uuid = app.state?.classUuid || "";
  const measure = () => {
    if (!p.isConnected) return;
    if (box.classList.contains("is-open")) { btn.hidden = false; return; }
    btn.hidden = p.scrollHeight <= p.clientHeight + 1;
  };
  measure();
  // шрифты и ширина окна могут прийти позже первого кадра
  requestAnimationFrame(measure);
  document.fonts?.ready?.then(measure).catch(() => {});
  btn.addEventListener("click", (ev) => {
    ev.preventDefault();
    const closing = box.classList.contains("is-closing");
    const open = closing || !box.classList.contains("is-open");
    const from = p.getBoundingClientRect().height;
    box.classList.remove("is-closing");
    p.getAnimations?.().forEach((a) => a.cancel());
    box.classList.toggle("is-open", open);
    const to = p.getBoundingClientRect().height;
    btn.setAttribute("aria-expanded", String(open));
    btn.querySelector("span").textContent = open ? "Свернуть" : "Развернуть";
    o.descOpen = open ? uuid : null;
    sfx(open ? "popupLow" : "moveLow");
    if (calm() || !p.animate || Math.abs(to - from) < 2) return;
    // при сворачивании текст остаётся полным, пока высота не доедет до трёх строк, иначе многоточие появится раньше времени
    if (!open) box.classList.add("is-open", "is-closing");
    p.style.overflow = "hidden";
    const anim = p.animate([{ height: `${from}px` }, { height: `${to}px` }], { duration: open ? 320 : 240, easing: "cubic-bezier(0.22, 1, 0.36, 1)" });
    anim.onfinish = anim.oncancel = () => {
      p.style.overflow = "";
      if (box.classList.contains("is-closing")) box.classList.remove("is-open", "is-closing");
    };
  });
}

/* ---------- броски ---------- */
function landFx(app, form, { die, manual }) {
  const fx = osa(app).fx;
  if (die === 20) {
    const roll = shownD20({ app, data: { manualD20: app.state.manualD20 }, st: app.state });
    const ti = roll ? potentialIndex(roll) : -1;
    if (ti < 0) return;
    const box = form.querySelector(".osa-roll");
    fx.replay(box, "is-fresh");
    fx.hitstop(manual ? 40 : 90, () => {
      sfx("diceSlam", ti);
      fx.shake([0.35, 0.3, 0.5, 0.85][ti]);
      fx.flash(["", "is-accent", "is-accent", "is-mint"][ti]);
      if (ti === 3) fx.sparks(box?.querySelector(".osa-die"), { n: 18 });
      if (ti === 0) fx.alert({ title: "Без магии", sub: "Шаг стихии пропускается", hold: 1300 });
      if (ti === 3) fx.alert({ title: "Одарённый", sub: "<b>+3</b> к Магии", kind: "is-mint", hold: 1200 });
    });
  } else {
    const roll = shownD12({ app, data: { manualD12: app.state.manualD12 }, st: app.state });
    const a = AFFINITY.find((x) => x.n === roll);
    if (!a) return;
    const box = form.querySelector(".osa-dialbox");
    fx.replay(box, "is-fresh");
    fx.hitstop(manual ? 40 : 80, () => {
      sfx("elementReveal");
      fx.shake(0.4);
      fx.flash("is-el");
      fx.sparks(box?.querySelector(".osa-dial-center"), { n: 16, color: a.color });
    });
  }
}

/* Кинематографичный бросок поверх текущей разметки: барабан чисел (d20) или стрелка по кругу (d12).
   Механика (Roll, сообщение в чат, запись состояния) идёт системным _rollD20/_rollD12 параллельно. Клик или пробел — сразу к результату. */
function cinematic(app, die) {
  const o = osa(app);
  const el = app.element?.[0];
  let done = false, raf = 0, resolve;
  const timers = [];
  const finished = new Promise((r) => { resolve = r; });
  // во время броска клик по окну (кроме шапки) и пробел/Enter/Esc досматривают бросок сразу, а не нажимают кнопки под ним
  const inHeader = (ev) => !!ev.target?.closest?.(".window-header");
  const onPointer = (ev) => { if (inHeader(ev)) return; ev.preventDefault(); ev.stopPropagation(); end(); };
  const onClick = (ev) => { if (inHeader(ev)) return; ev.preventDefault(); ev.stopPropagation(); };
  const onKey = (ev) => {
    if (![" ", "Enter", "Escape"].includes(ev.key)) return;
    if (!el.contains(ev.target) && ev.target?.closest?.("input, textarea, select, [contenteditable]")) return;
    ev.preventDefault(); ev.stopPropagation(); end();
  };
  const unbind = () => {
    el?.removeEventListener("pointerdown", onPointer, true);
    el?.removeEventListener("click", onClick, true);
    el?.removeEventListener("keydown", onKey, true);
    document.removeEventListener("keydown", onKey, true);
    // клик, начатый во время броска, не должен «дожать» кнопку после него
    setTimeout(() => el?.removeEventListener("click", onClick, true), 0);
  };
  const end = () => {
    if (done) return;
    done = true;
    timers.forEach(clearTimeout);
    cancelAnimationFrame(raf);
    el?.removeEventListener("pointerdown", onPointer, true);
    el?.removeEventListener("keydown", onKey, true);
    document.removeEventListener("keydown", onKey, true);
    setTimeout(unbind, 0);
    resolve();
  };
  o.rolling = { die, skip: end };
  if (el) {
    el.addEventListener("pointerdown", onPointer, true);
    el.addEventListener("click", onClick, true);
    if (!calm()) document.addEventListener("keydown", onKey, true);
  }
  if (!el || calm()) { end(); return finished; }
  el.classList.add("osa-cine");
  sfx("charge");
  if (die === 20) {
    const box = el.querySelector(".osa-roll");
    box?.classList.remove("is-landed", "t0", "t1", "t2", "t3");
    box?.classList.add("is-rolling");
    el.querySelector(".osa-verdict")?.classList.remove("is-on");
    const num = el.querySelector(".osa-roll .osa-die-num");
    const gaps = [40, 40, 45, 50, 55, 62, 70, 82, 96, 115, 140, 170];
    let t = 120, last = 0;
    gaps.forEach((g, i) => {
      t += g;
      timers.push(setTimeout(() => {
        let n; do { n = 1 + Math.floor(Math.random() * 20); } while (n === last);
        last = n;
        if (num) { num.textContent = n; o.fx.replay(num, "is-tick"); }
        sfx("drumTick", i / gaps.length);
      }, t));
    });
    timers.push(setTimeout(end, t + 200));
  } else {
    const box = el.querySelector(".osa-dialbox");
    box?.classList.remove("is-landed");
    box?.classList.add("is-rolling");
    const needle = el.querySelector(".osa-dial-needle");
    const wedges = [...el.querySelectorAll(".osa-wedge")];
    wedges.forEach((w) => w.classList.remove("is-hit"));
    const num = el.querySelector(".osa-dial-center .osa-die-num");
    // итог стрелки неизвестен до броска: крутим два оборота и докручиваем к результату, когда он придёт
    const startRot = parseFloat(needle?.style.getPropertyValue("--rot")) || 0;
    const T = 1500, t0 = performance.now() + 120;
    let lastSeg = -1;
    const ease = (k) => 1 - Math.pow(1 - k, 4);
    const frame = (now) => {
      if (done) return;
      const target = o.rolling?.result ? 720 + (o.rolling.result - 1) * 30 : 720 + 165;
      const k = Math.max(0, Math.min(1, (now - t0) / T));
      const rot = startRot % 360 + (target - startRot % 360) * ease(k);
      needle?.style.setProperty("--rot", `${rot}deg`);
      const seg = ((Math.round(rot / 30) % 12) + 12) % 12;
      if (seg !== lastSeg) {
        wedges[lastSeg]?.classList.remove("is-pass");
        wedges[seg]?.classList.add("is-pass");
        if (num) num.textContent = seg + 1;
        lastSeg = seg;
        sfx("dialTick", k);
      }
      if (k < 1) raf = requestAnimationFrame(frame);
      else timers.push(setTimeout(end, 160));
    };
    raf = requestAnimationFrame(frame);
  }
  return finished;
}

async function rollWithCinematic(app, orig, ev, die) {
  const o = osa(app);
  if (o.rolling) { ev?.preventDefault?.(); return; }
  const finished = cinematic(app, die);
  let err = null;
  try {
    // системный бросок: Roll, сообщение в чат, запись состояния, render(false) — рендер отложен до конца барабана
    await orig.call(app, ev);
  } catch (e) { err = e; }
  await finished;
  app.element?.[0]?.classList.remove("osa-cine");
  o.rolling = null;
  if (err) { rerender(app); throw err; }
  o.land = { die, manual: false };
  o.deferred = false;
  rerender(app);
}

/* ---------- выпуск ---------- */
function graduate(app, form) {
  const fx = osa(app).fx;
  const photo = form.querySelector(".osa-photo");
  const stamp = form.querySelector(".osa-grad-stamp");
  const rank = Number(app.actor?.system?.Rank ?? 0) || 0;
  fx.hitstop(140, () => {
    sfx("graduate");
    fx.shake(0.7);
    fx.flash("is-accent");
    fx.replay(photo, "is-stamped");
    fx.replay(stamp, "is-run");
    fx.later(() => fx.sparks(stamp, { n: 20 }), 180);
    fx.alert({ title: "Выпуск", sub: `${esc(app.actor?.name ?? "")} · <b>Боец</b> · ранг <b>${rank}</b>`, kind: "is-accent", hold: 1500 });
  });
}

function deny(app, { text = "", trauma = 0.3, target = '[data-action="next"]', sound = "alarmLow" } = {}) {
  const o = osa(app);
  const el = app.element?.[0];
  if (!el) return;
  if (text) notify(text, "warning");
  sfx(sound);
  o.fx.shake(trauma);
  o.fx.replay(el.querySelector(target), "is-deny");
}

/** «Далее» общего «Арсенала»: сначала проверка О.Э., потом комплект и покупки; при ошибке покупок комплект откатывается */
async function arsenalNext(app, event) {
  event?.preventDefault?.();
  const spec = await app._getSpecializedEquipmentAllocationData();
  if (spec.spent > spec.budget) {
    ui.notifications.warn("Вы выбрали больше вариантов, чем позволяет запас О.Э.");
    return;
  }
  const base = await app._applyBaseEquipmentSelections();
  if (base === false) return;
  const baseIds = Array.isArray(base) ? base.map((i) => i.id).filter(Boolean) : [];
  const bought = await app._applySpecializedEquipmentSelections();
  if (bought === false) {
    if (baseIds.length) await app.actor.deleteEmbeddedDocuments("Item", baseIds);
    return;
  }
  const boughtIds = Array.isArray(bought) ? bought.map((i) => i.id).filter(Boolean) : [];
  app.state.allocatedBaseEquipmentNames = Array.isArray(base) ? base.map((i) => i.name).filter(Boolean) : [];
  app.state.allocatedSpecializedEquipmentNames = Array.isArray(bought) ? bought.map((i) => i.name).filter(Boolean) : [];
  const all = [...baseIds, ...boughtIds];
  app._registerUndo(S.BASE_EQUIPMENT, async () => {
    const alive = all.filter((id) => app.actor.items.get(id));
    if (alive.length) await app.actor.deleteEmbeddedDocuments("Item", alive);
  });
  app.step = app._getNextFlowStep(S.BASE_EQUIPMENT);
  return app.render(false);
}

/* ================================================================== патч класса */

export function patchCreationWizard(Cls = OrderCharacterCreationWizard) {
  const P = Cls.prototype;
  if (P._osaPatched) return;
  P._osaPatched = true;

  const desc = Object.getOwnPropertyDescriptor(Cls, "defaultOptions");
  Object.defineProperty(Cls, "defaultOptions", {
    configurable: true,
    get() {
      const base = desc.get.call(this);
      return foundry.utils.mergeObject(base, {
        classes: ["Order", "app", "osi", "osa"],
        template: TEMPLATE,
        width: 1100, height: 720, minWidth: 900, minHeight: 600
      }, { inplace: false });
    }
  });

  // «Арсенал»: при базовой и спец. экипировке оба шага идут одним экраном и применяются одним «Далее»
  const flowDesc = Object.getOwnPropertyDescriptor(P, "stepFlow");
  if (flowDesc?.get) {
    Object.defineProperty(P, "stepFlow", {
      configurable: true,
      get() {
        const flow = flowDesc.get.call(this);
        return arsenalMerged(this) ? flow.filter((s) => s !== S.SPECIALIZED_EQUIPMENT) : flow;
      }
    });
  }
  const clearLater = P._clearLaterStateForStep;
  P._clearLaterStateForStep = function (step) {
    // возврат на «Арсенал» не должен стирать покупки за О.Э.: они на том же экране
    const keep = step === S.BASE_EQUIPMENT && arsenalMerged(this) ? this.state.specializedEquipmentSelections : null;
    const r = clearLater.call(this, step);
    if (keep) this.state.specializedEquipmentSelections = keep;
    return r;
  };

  // Если разметка не построилась, окно открывается системным шаблоном: механика мастера доступна всегда
  const systemTemplate = desc.get.call(Cls).template;
  Object.defineProperty(P, "template", {
    configurable: true,
    get() { return this._osaFallback ? systemTemplate : this.options.template; }
  });

  const getData = P.getData;
  P.getData = async function (options = {}) {
    const pre = preRender(this);
    const data = await getData.call(this, options);
    this._osaFallback = false;
    try {
      await ensureCatalog(this);
      if (this.step === S.ACADEMY || this.step === S.RANK_UP) await preloadLadders(this);
      osa(this).pre = pre;
      osa(this).lastData = data;
      data.osaHTML = buildHTML(this, data, pre);
    } catch (err) {
      console.error("[Академия] разметка мастера", err);
      this._osaFallback = true;
    }
    return data;
  };

  const render = P.render;
  P.render = function (force = false, options = {}) {
    const o = osa(this);
    o.calls = (o.calls || 0) + 1;
    // во время барабана системный render(false) ждёт: иначе разметка сменится посреди броска.
    // К этому моменту _rollD20/_rollD12 уже записали результат — стрелка d12 докручивается к нему.
    if (o.rolling && !force) {
      o.deferred = true;
      o.rolling.result = Number(o.rolling.die === 20 ? this.state?.magPotentialRoll : this.state?.magAffinityRoll) || o.rolling.result || null;
      return Promise.resolve(this);
    }
    return render.call(this, force, options);
  };

  const activate = P.activateListeners;
  P.activateListeners = function (html) {
    activate.call(this, html);
    if (this._osaFallback) return;
    try { afterRender(this, html); } catch (err) { console.error("[Академия] мастер: эффекты", err); }
  };

  const updateObject = P._updateObject;
  P._updateObject = async function (event, formData) {
    const o = osa(this);
    const name = event?.target?.name || "";
    const before = name ? this.state?.[name] : undefined;
    const r = await updateObject.call(this, event, formData);
    if (!RERENDER_FIELDS.has(name)) return r;
    const after = this.state?.[name];
    if (String(before ?? "") === String(after ?? "")) return r;
    if (name === "raceUuid" || name === "classUuid") {
      sfx(after ? "cardPick" : "ripLow");
      // карточка, по которой кликнули, остаётся на месте, даже если блок выбранной расы или класса вырос
      const sel = `[data-osa-pick][data-uuid="${CSS.escape(after || "")}"]`;
      const old = after ? this.element?.[0]?.querySelector(sel) : null;
      const anchor = old && (old.matches(":hover") || document.activeElement === old) ? old.getBoundingClientRect().top : null;
      if (after) o.post.push((f) => {
        o.fx.replay(f.querySelector(".osa-pick-hero"), "is-in");
        o.fx.flash("is-accent");
        const card = f.querySelector(sel);
        const body = f.querySelector(".os-ccw-body");
        if (card && body && anchor != null) {
          const hold = () => { body.scrollTop += card.getBoundingClientRect().top - anchor; };
          hold();
          // системный _restorePendingScroll возвращает старую прокрутку в rAF — поправляем следом в том же кадре
          requestAnimationFrame(hold);
        }
        card?.focus({ preventScroll: true });
      });
    }
    if (/^(academy|rank)\d$/.test(name) && !after) sfx("pointRemove");
    if (name === "manualD20" && this._readManualRoll(after, 20)) o.land = { die: 20, manual: true };
    if (name === "manualD12" && this._readManualRoll(after, 12)) o.land = { die: 12, manual: true };
    rerender(this);
    return r;
  };

  const onNext = P._onNext;
  P._onNext = async function (event) {
    const o = osa(this);
    if (o.rolling) { event?.preventDefault?.(); return; }
    // замок: пока обязательное не сделано, шаг не применяется — подсказка над кнопкой говорит, чего не хватает
    if (gateMissing(this, { st: liveState(this) }).length) {
      event?.preventDefault?.();
      deny(this, { trauma: 0.18 });
      flashGate(this.element?.[0]);
      return;
    }
    const from = this.step;
    const snap = { kind: "next", step: from, col: from, values: actorValues(this.actor), done: false };
    o.nextSnap = snap;
    if (from === S.SUMMARY) sfx("choose");
    try {
      if (from === S.BASE_EQUIPMENT && arsenalMerged(this)) return await arsenalNext(this, event);
      return await onNext.call(this, event);
    } finally {
      if (this.rendered && this.step === from && from !== S.SUMMARY && !this._osaClosing) deny(this);
      reconcile(this, snap);
    }
  };

  const onBack = P._onBack;
  P._onBack = async function (event) {
    const o = osa(this);
    if (o.rolling) { event?.preventDefault?.(); return; }
    const flow = this.stepFlow;
    const idx = flow.indexOf(this.step);
    const target = idx > 0 ? flow[idx - 1] : S.INTRO;
    const snap = { kind: "back", target, col: target, values: actorValues(this.actor), done: false };
    o.backSnap = snap;
    try { return await onBack.call(this, event); }
    finally { reconcile(this, snap); }
  };

  const rollD20 = P._rollD20;
  P._rollD20 = function (event) { return rollWithCinematic(this, rollD20, event, 20); };
  const rollD12 = P._rollD12;
  P._rollD12 = function (event) { return rollWithCinematic(this, rollD12, event, 12); };

  // перетаскивание: успех виден по рендеру, ошибка — по его отсутствию
  for (const key of ["_onDropItem", "_onProgressionDrop"]) {
    const orig = P[key];
    P[key] = async function (event, ...rest) {
      const o = osa(this);
      const zone = event?.currentTarget;
      const drop = zone?.dataset?.drop || "";
      const calls = o.calls || 0;
      const isHero = drop === "race" || drop === "class";
      o.post.push((f) => {
        const z = f.querySelector(`[data-drop="${CSS.escape(drop)}"]`);
        o.fx.replay(z, "is-drop");
        if (isHero) { o.fx.replay(f.querySelector(".osa-pick-hero"), "is-in"); o.fx.flash("is-accent"); }
      });
      const before = JSON.stringify(this.state);
      const r = await orig.call(this, event, ...rest);
      if (JSON.stringify(this.state) !== before) sfx(isHero ? "cardPick" : "dropLow");
      else if ((o.calls || 0) === calls) {
        o.post.pop();
        deny(this, { target: `[data-drop="${drop}"]`, trauma: 0.28 });
      }
      return r;
    };
  }

  // О.П. и О.Э.: покупка, возврат, обмен
  const add = P._onGenericPurchaseAdd;
  P._onGenericPurchaseAdd = async function (event, opts = {}) {
    const o = osa(this);
    const id = this._getSelectionIdFromEvent(event);
    const before = JSON.stringify(this.state?.[opts.stateKey] || {});
    const attr = opts.stateKey === "specializedCourseSelections" ? "course-id" : "entry-id";
    let cost = 0;
    o.post.push((f) => {
      const offer = f.querySelector(`.osa-offer[data-${attr}="${CSS.escape(id)}"]`);
      o.fx.replay(offer?.querySelector(".osa-count"), "is-bump");
      o.fx.replay(offer, "is-buy");
      const pips = [...f.querySelectorAll(".osa-pips i.is-on")];
      pips.forEach((p, i) => { if (i >= pips.length - Math.max(1, cost)) o.fx.replay(p, "is-pop"); });
      const box = f.querySelector(".osa-budget");
      if (box?.classList.contains("is-full")) { o.fx.flash("is-accent"); sfx("levelUpLow"); }
    });
    const r = await add.call(this, event, opts);
    const after = this.state?.[opts.stateKey] || {};
    if (JSON.stringify(after) === before) {
      o.post.pop();
      deny(this, { target: ".osa-budget", trauma: 0.25 });
    } else {
      try {
        const alloc = await opts.allocationLoader?.();
        const row = (alloc?.[opts.collectionKey] || []).find((x) => x.id === id);
        cost = Number(row?.cost) || 1;
        sfx("spend", (Number(alloc?.spent) || 0) / Math.max(1, Number(alloc?.budget) || 1));
      } catch (e) { sfx("spend", 0.5); }
    }
    return r;
  };

  const remove = P._onGenericPurchaseRemove;
  P._onGenericPurchaseRemove = function (event, opts = {}) {
    const before = JSON.stringify(this.state?.[opts.stateKey] || {});
    const r = remove.call(this, event, opts);
    if (JSON.stringify(this.state?.[opts.stateKey] || {}) !== before) {
      sfx("pointRemove");
      const id = this._getSelectionIdFromEvent(event);
      const attr = opts.stateKey === "specializedCourseSelections" ? "course-id" : "entry-id";
      osa(this).post.push((f) => osa(this).fx.replay(f.querySelector(`.osa-offer[data-${attr}="${CSS.escape(id)}"] .osa-count`), "is-bump"));
    }
    return r;
  };

  const exchange = P._onBaseEquipmentExchangeToggle;
  P._onBaseEquipmentExchangeToggle = function (event) {
    const on = !!event?.currentTarget?.checked;
    const id = this._getSelectionIdFromEvent(event);
    sfx(on ? "exchange" : "ripLow");
    if (on) osa(this).post.push((f) => osa(this).fx.replay(f.querySelector(`.osa-kit[data-entry-id="${CSS.escape(id)}"]`), "is-flip"));
    return exchange.call(this, event);
  };

  const headerButtons = P._getHeaderButtons;
  P._getHeaderButtons = function () {
    const buttons = headerButtons.call(this);
    buttons.unshift({
      label: "",
      class: "osi-sound-toggle",
      icon: OrderSfx.enabled ? "fas fa-volume-high" : "fas fa-volume-xmark",
      onclick: (ev) => { ev?.preventDefault?.(); toggleSound(); syncSoundButtons(); }
    });
    return buttons;
  };

  const close = P.close;
  P.close = async function (options = {}) {
    const o = osa(this);
    if (this.rendered && !this._osaClosing) {
      this._osaClosing = true;
      o.rolling?.skip?.();
      o.rolling = null;
      sfx("itemClose");
      o.fx.leave();
    }
    humStop(this.id || "order-character-creation-wizard");
    o.railRO?.disconnect?.();
    o.fx.teardown();
    try { return await close.call(this, options); }
    finally {
      this._osaClosing = false;
      this._osa = null;
    }
  };
}

export { S as CCW_STEPS, reflow };
