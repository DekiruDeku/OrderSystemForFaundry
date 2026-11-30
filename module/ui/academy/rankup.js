/* Мастер повышения ранга поверх OrderRankUpWizard. Механика системная: 4 шага, _applyStatsAndRank / _applyMagicPoint / _applySkillPoint,
   _onSkip, _onDropItem, _updateObject со взаимоисключением. «Академия» меняет подачу и добавляет эффекты.
   Поля stat1, stat2, spellUpgradeId, skillUpgradeId, кнопки cancel / skip / next / clear-spell / clear-skill и ячейки data-drop spell и skill
   совпадают с templates/apps/rank-up-wizard.hbs. Назад в системе нет: ранг применяется на первом «Далее». */

import { OrderRankUpWizard } from "../../apps/OrderRankUpWizard.js";
import { osiApplyScheme } from "../../sheets/OrderItemSheetX.js";
import { ensureOsaSprite } from "./sprite.js";
import { OsaFx } from "./fx.js";
import { sfx, humStart, humStop, toggleSound, syncSoundButtons, OrderSfx } from "./sfx.js";
import {
  ic, esc, calm, pad2, uniqueChars, actorValues, diffValues,
  pathHTML, segsHTML, hintHTML, placePathCursor, statsTableHTML, readStats, diffStats,
  boardHTML, tileClick, mini, dropHTML, upgradeListHTML, upgradeClick, stepFx, bindDropSounds, bindOpen
} from "./kit.js";
import { ladderBlockHTML, bindLadder, preloadLadders, laddersReady } from "./ladder.js";
import { rankUpMissing, gateHTML, flashGate, liveState, bindGate } from "./gate.js";

const TEMPLATE = "systems/Order/templates/academy/shell.hbs";
const FLOW = [0, 1, 2, 3];
const TITLES = { 0: "Характеристики", 1: "Маг. прокачка", 2: "Классовый навык", 3: "Итог" };
const HINTS = {
  0: [["ЛКМ", "очко в характеристику"], ["ЛКМ ещё раз", "забрать очко"]],
  1: [["ЛКМ по кругу", "изучить или повысить"], ["ЛКМ ещё раз", "снять выбор"], ["Перетащить", "своё заклинание в ячейку"]],
  2: [["ЛКМ по кругу", "изучить или повысить"], ["ЛКМ ещё раз", "снять выбор"], ["Перетащить", "свой навык в ячейку"]],
  3: [["Готово", "закрыть окно"]]
};
const SLOTS = ["stat1", "stat2"];
const RERENDER_FIELDS = new Set(["stat1", "stat2", "spellUpgradeId", "skillUpgradeId"]);
/* лестница кругов пишет те же ключи, что перетаскивание и список повышения */
const LADDER_KEYS = {
  1: { id: "spell", kind: "spell", newUuid: "spellNewUuid", newName: "spellNewName", upgrade: "spellUpgradeId" },
  2: { id: "skill", kind: "skill", newUuid: "skillNewUuid", newName: "skillNewName", upgrade: "skillUpgradeId" }
};

function osr(app) {
  if (!app._osa) app._osa = { fx: new OsaFx(app), step: null, prevFlow: null, post: [], applied: {}, introDone: false, calls: 0 };
  return app._osa;
}

const RENDERING = () => foundry.appv1?.api?.Application?.RENDER_STATES?.RENDERING ?? globalThis.Application?.RENDER_STATES?.RENDERING ?? 1;

function rerender(app) {
  const o = osr(app);
  if (o.rr) return;
  o.rr = true;
  const tick = (n = 0) => {
    if (!app.rendered && app._state !== RENDERING()) { o.rr = false; return; }
    if (app._state === RENDERING() && n < 60) { setTimeout(() => tick(n + 1), 30); return; }
    o.rr = false;
    const body = (app.element?.[0] ?? app.element)?.querySelector?.(".os-ccw-body");
    o.keepScroll = body ? { step: app.step, top: body.scrollTop } : null;
    app.render(false);
  };
  setTimeout(tick, 0);
}

/** Что не сделано на шаге (замок «Далее»); при сбое проверки кнопка не блокируется, системная проверка останется */
function gateMissing(app, st = app.state || {}) {
  try { return rankUpMissing(app, st); } catch (err) { console.warn("[Академия] мастер ранга: проверка «Далее»", err); return []; }
}

const limiter = (app, rank) => {
  try { return app._rankLimiter(rank); } catch (e) { return 5 + Math.max(0, (Number(rank) || 0) - 1); }
};

/* ================================================================== разметка */

function buildHTML(app, data, pre) {
  const o = osr(app);
  const step = app.step;
  const dir = pre.dir;
  const st = app.state;
  const oldRank = Number(st.oldRank ?? data.oldRank) || 0;
  const newRank = Number(st.newRank ?? data.newRank) || oldRank + 1;
  const c = { app, data, st, step, oldRank, newRank, chars: uniqueChars(data.characteristics), o };
  return `
    <form class="os-ccw osa-form osw" autocomplete="off">
      <header class="os-ccw-header${dir ? " is-enter" : ""}">
        <div class="osa-stepno" aria-hidden="true"><b>${pad2(step + 1)}</b><span>/${pad2(FLOW.length)}</span></div>
        <div class="osa-headtext">
          <h2 class="os-ccw-title">Повышение ранга</h2>
          <div class="os-ccw-progress">Шаг ${esc(data.stepHuman)} из ${esc(data.stepTotal)} — ${esc(data.stepTitle)}</div>
        </div>
        ${segsHTML(FLOW, step)}
      </header>
      ${pathHTML(FLOW, step, TITLES, o.prevFlow)}
      <div class="osa-stagewrap">
        <section class="os-ccw-body">
          <div class="osa-stage${dir > 0 ? " is-enter-r" : dir < 0 ? " is-enter-l" : ""}" data-stage="${step}">${bodyHTML(c)}</div>
        </section>
        <div class="osi-wipe" aria-hidden="true"><i></i><i></i></div>
      </div>
      ${dossierHTML(c)}
      <footer class="os-ccw-footer">
        <button type="button" class="osa-btn is-ghost" data-action="cancel">${ic("i-close")}Закрыть</button>
        <div class="os-ccw-spacer"></div>
        ${data.canSkip ? `<button type="button" class="osa-btn" data-action="skip">${ic("i-skip")}Пропустить</button>` : ""}
        ${gateHTML({ appId: app.appId, label: data.nextLabel, last: step >= 3, missing: gateMissing(app) })}
      </footer>
      ${hintHTML(HINTS[step], `ОПБСАН · РАНГ ${newRank}`)}
    </form>`;
}

function bodyHTML(c) {
  const { data, st, step, oldRank, newRank } = c;
  if (step === 0) {
    const limNew = Number(data.limiterNew) || limiter(c.app, newRank);
    const limNow = Number(data.limiterNow) || limiter(c.app, oldRank);
    return `
      <div class="osa-sec osa-rankline is-big"><span class="osa-rank-from">${oldRank}</span>${ic("i-arrow-r")}<span class="osa-rank-to">${newRank}</span>
        <p><strong>Повышение ранга</strong>: ${oldRank} → <strong>${newRank}</strong></p></div>
      <p class="osa-sec osa-lead">При повышении ранга боец получает <strong>+2 очка характеристик</strong> (нельзя вкладывать больше 1 очка в одну характеристику), <strong>1 очко маг. прокачки</strong> и <strong>1 очко классового навыка</strong>.</p>
      <div class="osa-sec osa-block">${boardHTML({ title: "Очки ранга", limiter: limNew, chars: c.chars, idp: "osa-rank", slots: SLOTS.map((n) => ({ name: n, value: data[n] || "" })) })}</div>
      <p class="osa-sec notes osa-note">Важно: <strong>О.О</strong> (прогресс) у характеристик не меняется. Лимитер текущего ранга: <strong>+${limNow}</strong>, нового ранга: <strong>+${limNew}</strong>.</p>`;
  }
  if (step === 1) {
    return `
      <p class="osa-sec osa-lead"><strong>Маг. прокачка</strong>: выберите одно — изучить <strong>новое</strong> заклинание или <strong>повысить уровень</strong> существующего.</p>
      ${pointBlockHTML(c, 1, dropHTML({ drop: "spell", name: data.spellNewName, label: "Маг. прокачка", newLabel: "Новое заклинание", emptyTitle: "Или перетащите сюда своё заклинание", actions: data.spellNewName ? mini("clear-spell", "Очистить", "i-x") : "", icon: "i-rune", openUuid: st.spellNewUuid }),
        () => upgradeListHTML({ name: "spellUpgradeId", items: data.spells, value: data.spellUpgradeId, kind: "Заклинание", withNext: true }))}
      <p class="osa-sec notes">О.О у заклинаний сохраняются при повышении уровня. Исключение: при достижении <strong>максимального уровня</strong> прогресс становится 0.</p>
      ${data.levelingWindow ? '<p class="osa-sec notes osa-note">После повышения откроется окно <strong>«Прокачка»</strong>: новый уровень и выбор улучшения. На уровнях 3, 5, 7, 9, 11 — <strong>Эволюция</strong>: два улучшения или улучшение и новая версия заклинания.</p>' : ""}`;
  }
  if (step === 2) {
    return `
      <p class="osa-sec osa-lead"><strong>Классовый навык</strong>: выберите одно — получить <strong>новую</strong> способность/перк или <strong>повысить уровень</strong> существующего (кроме расовых).</p>
      ${pointBlockHTML(c, 2, dropHTML({ drop: "skill", name: data.skillNewName, label: "Классовый навык", newLabel: "Новый навык/перк", emptyTitle: "Или перетащите сюда свой навык или перк", actions: data.skillNewName ? mini("clear-skill", "Очистить", "i-x") : "", icon: "i-tech", openUuid: st.skillNewUuid }),
        () => upgradeListHTML({ name: "skillUpgradeId", items: data.skills, value: data.skillUpgradeId, kind: "Способность / перк", withNext: true, group: "circle-perk" }))}
      <p class="osa-sec notes">О.О у навыков/перков сохраняются при повышении уровня. Исключение: при достижении <strong>максимального уровня</strong> прогресс становится 0.</p>
      ${data.levelingWindow ? '<p class="osa-sec notes osa-note">После повышения навыка откроется окно <strong>«Прокачка»</strong> с выбором улучшения (у перков — прежняя сводка). На уровнях 3, 5, 7, 9, 11 — <strong>Эволюция</strong>.</p>' : ""}`;
  }
  const s = data.summary || {};
  const rank = Number(c.app.actor?.system?.Rank ?? newRank) || 0;
  const rows = [["Характеристики", s.stats], ["Маг. прокачка", s.magic], ["Классовый навык", s.skill]];
  return `
    <div class="osa-sec osa-grad">
      <div class="osa-grad-stamp" aria-hidden="true"><span>Приказ</span><b>Ранг ${rank}</b></div>
      <h3 class="osa-display osa-grad-name">${esc(c.app.actor?.name ?? "")}</h3>
      <p class="osa-lead"><strong>Итог повышения ранга</strong></p>
    </div>
    <ul class="osa-sec os-ccw-summary">${rows.map(([k, v], i) => `<li style="--i:${i}"><span>${esc(k)}</span><strong>${esc(v ?? "—")}</strong></li>`).join("")}</ul>
    ${data.levelingWindow
      ? '<p class="osa-sec notes osa-note">Закройте окно. Улучшения за новые уровни выбираются в окне <strong>«Прокачка»</strong>: оно открывается само. Если выбор отложен, он ждёт там же — кнопка «Прокачка» рядом с «Фильтры» на вкладке способностей.</p>'
      : '<p class="osa-sec notes osa-note">Закройте окно. Сводки по повышению уровня навыков/заклинаний показываются отдельным окном автоматически.</p>'}`;
}

/** Лестница кругов + компактная ячейка для своего Item; без компендиума — прежний список повышения */
function pointBlockHTML(c, step, drop, fallbackList) {
  const ladder = ladderBlockHTML(c.app, { keys: LADDER_KEYS[step] });
  if (ladder) return `<div class="osa-sec osa-block is-ladder">${ladder}<div class="os-ccw-dropwrap osa-split is-compact">${drop}</div></div>`;
  if (!laddersReady(c.app)) return `<div class="osa-sec osa-block"><p class="notes">${ic("i-reload")}Загружаю круги из компендиума…</p></div>`;
  return `<div class="osa-sec osa-block os-ccw-dropwrap osa-split">${drop}
      <div class="osa-or"><span>или повысить уровень существующего</span>${fallbackList()}</div></div>`;
}

function dossierHTML(c) {
  const { app, st, step, oldRank, newRank, o, data } = c;
  const actor = app.actor;
  const rank = Number(actor?.system?.Rank ?? oldRank) || 0;
  const vals = actorValues(actor);
  const base = {};
  for (const ch of c.chars) base[ch.key] = (Number(vals[ch.key]) || 0) - (Number(o.applied[ch.key]) || 0);
  const pending = {};
  if (step === 0) {
    const p = {};
    for (const n of SLOTS) if (data[n]) p[data[n]] = 1;
    pending.rank = p;
  }
  const lOld = limiter(app, oldRank), lNew = limiter(app, newRank);
  const state = (res, open) => (res ? esc(res === "Пропущено" ? "пропущено" : "потрачено") : open ? "<b>1</b>" : "—");
  return `<aside class="osa-dossier" aria-label="Личное дело">
    <div class="osa-dos-id">
      <div class="osa-photo osa-photo--rank${step === 3 ? " is-final" : ""}"><b class="osa-rankbig">${rank}</b><span>ранг</span>
        <span class="osa-photo-stamp" aria-hidden="true">Приказ</span></div>
      <div class="osa-dos-name"><b>${esc(actor?.name ?? "")}</b><span>Боец · ранг <em class="osa-rankval">${rank}</em></span></div>
    </div>
    <dl class="osa-dos-tags">
      ${rank < newRank && lOld !== lNew
        ? `<div class="is-pending" title="Лимитер текущего ранга → нового"><dt>Лимитер</dt><dd>+${lOld} <span class="osa-arrow" aria-label="станет">→</span> <b>+${lNew}</b></dd></div>`
        : `<div><dt>Лимитер</dt><dd>+${limiter(app, rank)}</dd></div>`}
      <div><dt>Маг. очко</dt><dd>${state(st.magicResult, step >= 1)}</dd></div>
      <div><dt>Навык</dt><dd>${state(st.skillResult, step >= 2)}</dd></div>
    </dl>
    <div class="osa-dos-scroll">${statsTableHTML({ chars: c.chars, cols: [{ key: "rank", label: `Р${newRank}`, title: `Ранг ${newRank}` }], contrib: { rank: o.applied }, base, pending })}</div>
  </aside>`;
}

/* ================================================================== после рендера */

function afterRender(app, html) {
  const o = osr(app);
  const fx = o.fx;
  const el = app.element?.[0];
  const form = (html?.[0] instanceof HTMLFormElement ? html[0] : html?.[0]?.querySelector?.("form")) || el?.querySelector("form.osa-form");
  if (!el || !form) return;
  ensureOsaSprite();
  fx.ensureLayers({ sigil: "sig-academy", extra: '<i class="osa-bd-scan"></i><i class="osa-bd-dust"></i>' });
  try { osiApplyScheme(el); } catch (e) { /* схема игрока необязательна */ }

  const step = app.step;
  const dir = o.pre?.dir ?? 0;
  const from = o.step;
  const st = app.state;
  const newRank = Number(st.newRank) || 0;
  el.dataset.step = String(step);
  el.classList.toggle("is-summary", step === 3);

  form.querySelectorAll(".osa-stage > .osa-sec").forEach((s, i) => s.style.setProperty("--i", i));
  if (dir) { const body = form.querySelector(".os-ccw-body"); if (body) body.scrollTop = 0; o.keepScroll = null; }
  else if (o.keepScroll && o.keepScroll.step === app.step) { const body = form.querySelector(".os-ccw-body"); if (body) body.scrollTop = o.keepScroll.top; o.keepScroll = null; }

  // слушатели поверх системных
  form.querySelectorAll("[data-osa-tile]").forEach((tile) => tile.addEventListener("click", (ev) => {
    ev.preventDefault();
    tileClick({ fx, form, key: tile.dataset.osaTile, slotNames: SLOTS, onPop: (k) => { o.popTile = k; } });
  }));
  form.querySelectorAll("[data-osa-up]").forEach((b) => b.addEventListener("click", (ev) => { ev.preventDefault(); upgradeClick(form, b); }));
  form.querySelectorAll('[data-action^="clear-"]').forEach((b) => b.addEventListener("click", () => sfx("ripLow")));
  form.querySelector('[data-action="skip"]')?.addEventListener("click", () => { o.skipped = true; sfx("stampLow"); });
  form.querySelector('[data-action="cancel"]')?.addEventListener("click", () => sfx("ripLow"));
  form.querySelectorAll("details.os-ccw-details").forEach((d) => d.addEventListener("toggle", () => sfx(d.open ? "popupLow" : "moveLow")));
  form.querySelectorAll('select[name="stat1"], select[name="stat2"]').forEach((s) => s.addEventListener("change", () => sfx(s.value ? "pointAdd" : "pointRemove", s.name === "stat2" ? 1 : 0)));
  bindDropSounds(form);
  bindOpen(form, app.actor);
  if (LADDER_KEYS[step]) bindLadder(app, form, { o, fx, rerender, deny: () => deny(app), keys: LADDER_KEYS[step] });
  bindGate(form, {
    memo: o, step, last: step >= 3,
    check: () => gateMissing(app, liveState(app)),
    onReady: (silent) => { fx.replay(form.querySelector(".osa-nextgate"), "is-ready"); if (!silent) sfx("pointAdd", 1); }
  });

  fx.setGiant(step === 3 ? `Ранг ${Number(app.actor?.system?.Rank) || newRank}` : `Ранг ${newRank}`);
  requestAnimationFrame(() => placePathCursor(fx, form, !!dir));
  if (dir) stepFx(fx, form, dir);
  o.prevFlow = FLOW;
  o.step = step;

  const changed = diffStats(fx, form, o.pre?.before);
  if (changed && !dir) fx.shake(0.12);
  if (o.popTile) { fx.replay(form.querySelector(`[data-osa-tile="${CSS.escape(o.popTile)}"]`), "is-pop"); o.popTile = null; }

  for (const fn of o.post.splice(0)) { try { fn(form); } catch (e) { console.warn("[Академия] эффект", e); } }

  if (dir > 0 && from === 0 && step === 1) rankUpFx(app, form);
  else if (dir > 0 && (step === 2 || step === 3) && !o.skipped) sfx("levelUpLow");
  if (dir > 0 && step === 3) finale(app, form);
  o.skipped = false;

  if (!o.introDone) {
    o.introDone = true;
    syncSoundButtons(el);
    sfx("itemOpen");
    fx.intro();
    humStart(app.id || "order-rank-up-wizard");
  }
}

/* ранг применился на первом «Далее»: большой удар, номер ранга в досье перещёлкивается */
function rankUpFx(app, form) {
  const fx = osr(app).fx;
  const badge = form.querySelector(".osa-photo--rank");
  const rank = Number(app.state.newRank) || Number(app.actor?.system?.Rank) || 0;
  fx.hitstop(120, () => {
    sfx("rankBig");
    fx.shake(0.75);
    fx.flash("is-accent");
    fx.replay(badge, "is-stamped");
    fx.sparks(badge, { n: 18 });
    fx.alert({ title: `Ранг ${rank}`, sub: `Лимитер <b>+${limiter(app, rank)}</b>`, kind: "is-accent", hold: 1300 });
  });
}

function finale(app, form) {
  const fx = osr(app).fx;
  const stamp = form.querySelector(".osa-grad-stamp");
  fx.later(() => {
    sfx("stampLow");
    fx.replay(stamp, "is-run");
    fx.shake(0.35);
  }, calm() ? 0 : 160);
}

function deny(app, target = '[data-action="next"]', trauma = 0.3) {
  const o = osr(app);
  const el = app.element?.[0];
  if (!el) return;
  sfx("alarmLow");
  o.fx.shake(trauma);
  o.fx.replay(el.querySelector(target), "is-deny");
}

/* ================================================================== патч класса */

export function patchRankUpWizard(Cls = OrderRankUpWizard) {
  const P = Cls.prototype;
  if (P._osaPatched) return;
  P._osaPatched = true;

  const desc = Object.getOwnPropertyDescriptor(Cls, "defaultOptions");
  Object.defineProperty(Cls, "defaultOptions", {
    configurable: true,
    get() {
      const base = desc.get.call(this);
      return foundry.utils.mergeObject(base, {
        classes: ["Order", "app", "osi", "osa", "osa-rank"],
        template: TEMPLATE,
        width: 1000, height: 660, minWidth: 860, minHeight: 580
      }, { inplace: false });
    }
  });

  // Если разметка не построилась, окно открывается системным шаблоном: механика мастера доступна всегда
  const systemTemplate = desc.get.call(Cls).template;
  Object.defineProperty(P, "template", {
    configurable: true,
    get() { return this._osaFallback ? systemTemplate : this.options.template; }
  });

  // getData у мастера ранга синхронный: досье читает прошлую разметку до её замены
  const getData = P.getData;
  P.getData = function (options = {}) {
    const o = osr(this);
    const root = this.element?.[0];
    const pre = { before: root ? readStats(root) : null, dir: o.step !== null && o.step !== this.step ? Math.sign(this.step - o.step) : 0 };
    if (o.snap && this.step !== o.snap.step) {
      o.applied = diffValues(actorValues(this.actor), o.snap.values);
      o.snap = null;
    }
    const data = getData.call(this, options);
    o.pre = pre;
    // круги из компендиума грузятся асинхронно: после загрузки окно перерисуется
    if (!laddersReady(this) && !o.ladLoading) {
      o.ladLoading = true;
      preloadLadders(this).then(() => { o.ladLoading = false; if (this.step === 1 || this.step === 2) rerender(this); });
    }
    this._osaFallback = false;
    try {
      data.osaHTML = buildHTML(this, data, pre);
    } catch (err) {
      console.error("[Академия] разметка мастера ранга", err);
      this._osaFallback = true;
    }
    return data;
  };

  const render = P.render;
  P.render = function (...args) {
    osr(this).calls++;
    return render.apply(this, args);
  };

  const activate = P.activateListeners;
  P.activateListeners = function (html) {
    activate.call(this, html);
    if (this._osaFallback) return;
    try { afterRender(this, html); } catch (err) { console.error("[Академия] мастер ранга: эффекты", err); }
  };

  const updateObject = P._updateObject;
  P._updateObject = async function (event, formData) {
    const name = event?.target?.name || "";
    const before = name ? this.state?.[name] : undefined;
    const r = await updateObject.call(this, event, formData);
    if (RERENDER_FIELDS.has(name) && String(before ?? "") !== String(this.state?.[name] ?? "")) rerender(this);
    return r;
  };

  const onNext = P._onNext;
  P._onNext = async function (event) {
    const o = osr(this);
    const from = this.step;
    if (from < 3 && gateMissing(this, liveState(this)).length) {
      event?.preventDefault?.();
      deny(this, '[data-action="next"]', 0.18);
      flashGate(this.element?.[0]);
      return;
    }
    if (from === 0) o.snap = { step: 0, values: actorValues(this.actor) };
    if (from >= 3) sfx("choose");
    try {
      return await onNext.call(this, event);
    } finally {
      if (this.rendered && this.step === from && from < 3 && !this._osaClosing) {
        o.snap = null;
        deny(this);
      }
    }
  };

  const onDrop = P._onDropItem;
  P._onDropItem = async function (event, expectedType) {
    const o = osr(this);
    const drop = event?.currentTarget?.dataset?.drop || "";
    const calls = o.calls;
    o.post.push((f) => o.fx.replay(f.querySelector(`[data-drop="${CSS.escape(drop)}"]`), "is-drop"));
    const r = await onDrop.call(this, event, expectedType);
    if (o.calls === calls) {
      o.post.pop();
      deny(this, `[data-drop="${drop}"]`, 0.28);
    } else sfx("dropLow");
    return r;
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
    const o = osr(this);
    if (this.rendered && !this._osaClosing) {
      this._osaClosing = true;
      sfx("itemClose");
      o.fx.leave();
    }
    humStop(this.id || "order-rank-up-wizard");
    o.fx.teardown();
    try { return await close.call(this, options); }
    finally {
      this._osaClosing = false;
      this._osa = null;
    }
  };
}
