/* Лестница кругов для очка маг. прокачки и очка классового навыка (мастер создания и повышение ранга).
   Показывает школу или ветку класса из компендиума по кругам: что изучено и на каком уровне, что можно
   изучить, что закрыто порогом круга и сколько выбор добавит к порогу. Клик пишет в состояние мастера те же
   ключи, что и перетаскивание (новый Item) или список повышения (свой Item). Правила: module/leveling/rules.js. */

import { ic, esc } from "./kit.js";
import { sfx } from "./sfx.js";
import * as R from "../../leveling/rules.js";
import { ensurePackIndex, packIndexSync, packIndexSettled, ladderModel, spellGroups, classGroups, otherSchools, schoolIcon, schoolShort, splitName, plural } from "./progress.js";

const findPack = (name) => {
  for (const id of [`Order.${name}`, `world.${name}`]) if (game.packs?.get(id)) return id;
  return [...(game.packs ?? [])].find((p) => p.metadata?.name === name)?.collection || "";
};
export const magicPack = (app) => app?._getMagicPackCollection?.() || findPack("magiya");
export const skillPack = () => findPack("klassovye-navyki");

const reduced = () => !!globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches || document.body.classList.contains("order-no-animations");

/** Подгрузить индексы обоих компендиумов. Для синхронного getData (повышение ранга) вызвать заранее. */
export function preloadLadders(app) {
  return Promise.all([ensurePackIndex(magicPack(app)), ensurePackIndex(skillPack())]);
}
/** Обе загрузки завершены (даже без результата): можно рисовать лестницу или прежний список */
export const laddersReady = (app) => packIndexSettled(magicPack(app)) && packIndexSettled(skillPack());

function lad(o, id) {
  if (!o.lad) o.lad = {};
  if (!o.lad[id]) o.lad[id] = { school: "", fresh: false };
  return o.lad[id];
}

/* ================================================================== разметка */

function pipsHTML(n) {
  if (!n.max) return n.level ? `<span class="osa-lvl is-perk"><b>${n.level} ур.</b></span>` : "";
  return `<span class="osa-lvl" aria-label="Уровень ${n.level} из ${n.max}">${Array.from({ length: n.max }, (_, i) => {
    const lv = i + 1;
    const cls = [lv <= n.level ? "is-on" : n.pressed && lv === n.level + 1 ? "is-next" : "", R.isEvolutionLevel(lv) ? "is-evo" : ""].filter(Boolean).join(" ");
    return `<i${cls ? ` class="${cls}"` : ""}></i>`;
  }).join("")}<b>${n.level}/${n.max}</b></span>`;
}

function tipOf(n, row, prev) {
  const name = splitName(n.name).name;
  if (n.state === "known") {
    if (n.perk) return `${name}: перк, ${n.level} ур. Повышение за очко ранга.`;
    const next = n.level + 1;
    const evo = R.isEvolutionLevel(next) ? " Эволюция: два улучшения или улучшение и новая версия." : "";
    const oo = next >= n.max ? " Это потолок круга: О.О обнулятся." : n.ooTotal ? ` О.О ${n.oo}/${n.ooTotal} сохранятся.` : "";
    return `${name}: уровень ${n.level} → ${next}.${evo}${oo}`;
  }
  if (n.state === "max") return `${name}: максимальный уровень круга. Дальше только новые способности круга.`;
  if (n.state === "locked") {
    const g = prev?.gate;
    return `${row.c} круг закрыт${g ? `: нужно ${g.need} очков ${row.c - 1} круга, сейчас ${g.have}` : ""}.`;
  }
  const vers = n.versions?.length > 1 ? ` Версии (придут вместе): ${n.versions.join(", ")}.` : "";
  return `${name}: изучить, встанет на 1 уровень${row.c >= 1 && R.CIRCLE_GATE[row.c] ? ` и даст очки к порогу ${row.c + 1} круга` : ""}.${vers}`;
}

function rungHTML(n, row, prev, keysId) {
  const sn = splitName(n.name);
  const act = [];
  if (n.state === "known") {
    if (n.pressed) act.push(`<span class="osa-tag is-acc">${n.perk ? "+1 ур." : `→ ${n.level + 1} ур.`}</span>`);
    if (n.pressed && n.nextEvo) act.push(`<span class="osa-tag is-gold">${ic("i-rune")}Эволюция</span>`);
  } else if (n.state === "learn") {
    act.push(n.pressed ? `<span class="osa-tag is-acc">${ic("i-plus")}изучить</span>` : `<span class="osa-tag">${ic("i-plus")}можно изучить</span>`);
  } else if (n.state === "locked") {
    act.push(row.will ? `<span class="osa-tag is-acc">${ic("i-check")}откроется</span>` : `<span class="osa-tag">${ic("i-lock")}круг закрыт</span>`);
  } else if (n.state === "max") act.push('<span class="osa-tag is-mint">MAX</span>');
  const kind = [n.school ? schoolShort(n.school) : "", n.branch, sn.kind].filter(Boolean).join(" · ");
  const disabled = n.state === "locked" || n.state === "max";
  return `<button type="button" class="osa-rung is-${n.state}" role="listitem" aria-pressed="${n.pressed}" data-osa-rung="${esc(keysId)}"
      data-uuid="${esc(n.uuid)}" data-item="${esc(n.itemId)}" data-name="${esc(n.name)}" data-tooltip="${esc(tipOf(n, row, prev))}"${disabled ? ' aria-disabled="true"' : ""}>
    ${kind ? `<span class="osa-rung-kind">${n.school ? ic(schoolIcon(n.school)) : ""}${esc(kind)}</span>` : ""}
    <span class="osa-rung-name">${esc(sn.name)}</span>
    ${n.itemId ? pipsHTML(n) : ""}
    ${n.itemId && n.ooTotal ? `<span class="osa-oo" title="О.О ${n.oo}/${n.ooTotal}"><i style="--p:${Math.min(1, n.oo / n.ooTotal).toFixed(3)}"></i></span>` : ""}
    <span class="osa-rung-act">${act.join("")}</span>
    ${n.pressed ? '<i class="osa-rung-gem" aria-hidden="true"></i>' : ""}
  </button>`;
}

function gateHTML(row) {
  const g = row.gate;
  if (!g) return "";
  const segs = Array.from({ length: g.need }, (_, i) => `<i class="${i < g.have ? "is-on" : i < g.after ? "is-ghost" : ""}"></i>`).join("");
  const open = g.isOpen;
  const cost = R.CIRCLE_OPEN_COST[row.c + 1];
  const costTip = cost ? ` По таблице «Расчёт навыков» открытие ${row.c + 1} круга: ${cost.points} ${plural(cost.points, "очко", "очка", "очков")} ранга или ${cost.oo} О.О.` : "";
  return `<div class="osa-gate${open ? " is-open" : g.will ? " is-will" : ""}" data-tooltip="${esc(`Каждый уровень способности ${row.c} круга даёт очки по своему рубежу (1–6).${costTip}`)}">
    <span class="osa-gate-lock">${open || g.will ? ic("i-check") : ic("i-lock")}</span>
    <span class="osa-gate-bar"><small>${open ? `${row.c + 1} круг открыт` : g.will ? `<b>Этот выбор откроет ${row.c + 1} круг</b>` : `До ${row.c + 1} круга: <b>${g.after}</b> из <b>${g.need}</b> очков ${row.c} круга${g.adds ? ` (с этим выбором +${g.adds})` : ""}`}</small>
      <span class="osa-gate-segs">${segs}</span></span>
    <span class="osa-gate-num">${Math.min(g.after, g.need)}/${g.need}</span>
  </div>`;
}

function summary(m, st, keys, schoolPick) {
  if (schoolPick) return `новая школа: ${schoolShort(schoolPick.school)} + ${splitName(schoolPick.name).name}`;
  const all = [...m.rows.flatMap((r) => r.nodes), ...m.extras];
  const n = all.find((x) => x.pressed);
  if (n) return n.itemId ? `${splitName(n.name).name}: ${n.perk ? "+1 ур." : `${n.level} → ${n.level + 1}`}` : `изучить: ${splitName(n.name).name}`;
  if (st[keys.newName]) return `своё: ${st[keys.newName]}`;
  return "";
}

/**
 * keys: { id, kind, newUuid, newName, upgrade, skipped? }. Пустая строка, если компендиум не найден:
 * тогда мастер показывает прежний список повышения.
 */
export function ladderBlockHTML(app, { keys, affinity = "", skipped = false }) {
  const kind = keys.kind;
  const ix = packIndexSync(kind === "spell" ? magicPack(app) : skillPack());
  if (!ix) return "";
  const o = app._osa;
  const ui = o ? lad(o, keys.id) : { school: "" };
  const st = app.state || {};
  const pick = { newUuid: st[keys.newUuid] || "", upgradeId: st[keys.upgrade] || "" };
  const groups = kind === "spell" ? spellGroups(app.actor, ix, affinity) : classGroups(app.actor, ix);
  const m = ladderModel({ actor: app.actor, kind, ix, groups, pick });

  // новая школа: заклинание 0 круга из школы, которой у персонажа нет
  const schools = kind === "spell" ? otherSchools(ix, groups) : [];
  let schoolPick = null;
  if (pick.newUuid) for (const s of schools) { const e = s.spells.find((x) => x.uuid === pick.newUuid); if (e) { schoolPick = { school: s.name, name: e.name }; if (!ui.school) ui.school = s.name; } }
  const curSchool = schools.find((s) => s.name === ui.school) || null;

  const rows = m.rows.map((row, i) => {
    const prev = m.rows[i - 1];
    return `<div class="osa-circle${row.open ? "" : " is-locked"}${row.will ? " is-will" : ""}" data-circle="${row.c}">
        <div class="osa-circle-label"><b>${row.c}</b><span>круг<br>до ${row.max} ур.</span></div>
        <div class="osa-rungs" role="list">${row.nodes.map((n) => rungHTML(n, row, prev, keys.id)).join("")}</div>
      </div>${gateHTML(row)}`;
  }).join("");
  const extraLabel = kind === "spell" ? "Вне школы" : "Перки и другое";
  const extras = m.extras.length ? `<div class="osa-circle is-extra">
      <div class="osa-circle-label"><b>${ic(kind === "spell" ? "i-rune" : "i-tech")}</b><span>${esc(extraLabel)}</span></div>
      <div class="osa-rungs" role="list">${m.extras.map((n) => rungHTML(n, { c: n.circle, will: false }, null, keys.id)).join("")}</div>
    </div>` : "";
  const empty = !m.rows.length && !m.extras.length;
  const title = kind === "spell" ? (groups.length ? groups.map((g) => `${ic(schoolIcon(g))}${esc(g)}`).join(" ") : `${ic("i-rune")}Школа не выбрана`)
    : `${ic("i-tech")}${esc(groups[0] || "Ветка класса")}`;
  const sum = summary(m, st, keys, schoolPick);
  const schoolPanel = kind === "spell" && schools.length ? `<details class="osa-schools"${ui.school ? " open" : ""}>
      <summary>${ic("i-chevron")}Открыть новую школу магии<em>сразу даёт 1 заклинание 0 круга</em></summary>
      <div class="osa-subs">${schools.map((s) => `<button type="button" class="osa-chip${ui.school === s.name ? " is-on" : ""}" aria-pressed="${ui.school === s.name}" data-osa-school="${esc(keys.id)}" data-school="${esc(s.name)}">${ic(schoolIcon(s.name))}${esc(schoolShort(s.name))}</button>`).join("")}</div>
      ${curSchool ? `<div class="osa-rungs" role="list">${curSchool.spells.map((e) => {
        const pressed = pick.newUuid === e.uuid;
        return `<button type="button" class="osa-rung is-learn" role="listitem" aria-pressed="${pressed}" data-osa-rung="${esc(keys.id)}" data-uuid="${esc(e.uuid)}" data-item="" data-name="${esc(e.name)}" data-tooltip="${esc(`${e.name}: откроет школу «${curSchool.name}»`)}">
          <span class="osa-rung-name">${esc(splitName(e.name).name)}</span>
          <span class="osa-rung-act">${pressed ? `<span class="osa-tag is-acc">${ic("i-plus")}школа + заклинание</span>` : '<span class="osa-tag">0 круг</span>'}</span>
          ${pressed ? '<i class="osa-rung-gem" aria-hidden="true"></i>' : ""}</button>`;
      }).join("")}</div>` : ""}
    </details>` : "";

  return `<div class="osa-ladwrap${skipped ? " is-skipped" : ""}" data-ladder="${esc(keys.id)}">
    <div class="osa-lad-head">
      <h4>${title}</h4>
      <span class="osa-tag">${ic("i-check")}изучено ${m.knownCount}</span>
      <span class="osa-lad-pick${sum ? " is-on" : ""}" aria-live="polite">${sum ? `${ic("i-arrow-r")}${esc(sum)}` : "очко не назначено"}</span>
      ${sum ? `<button type="button" class="osa-chip" data-osa-ladclear="${esc(keys.id)}">${ic("i-x")}Снять</button>` : ""}
    </div>
    ${empty ? `<div class="osa-empty"><strong>${kind === "spell" ? "Школа не найдена" : "Ветка класса не найдена"}</strong>${kind === "spell" ? "Откройте новую школу ниже или перетащите заклинание в ячейку." : `В компендиуме «${esc(ix.label)}» нет папки с именем класса. Перетащите навык в ячейку.`}</div>` : `<div class="osa-ladder">${rows}${extras}</div>`}
    ${schoolPanel}
  </div>`;
}

/* ================================================================== клики */

/**
 * env: { o, fx, rerender(app), deny(app, opts), keys }.
 */
export function bindLadder(app, form, env) {
  const { o, fx, keys } = env;
  const ui = lad(o, keys.id);
  const root = form.querySelector(`[data-ladder="${CSS.escape(keys.id)}"]`);
  if (!root) return;
  const write = (patch) => {
    Object.assign(app.state, patch);
    if (keys.skipped && (patch[keys.newUuid] || patch[keys.upgrade])) app.state[keys.skipped] = false;
  };

  if (ui.fresh) {
    ui.fresh = false;
    root.querySelector(".osa-rung[aria-pressed=\"true\"]")?.classList.add("is-enter");
    root.querySelectorAll(".osa-gate.is-will, .osa-circle.is-will").forEach((e) => e.classList.add("is-enter"));
    if (!reduced()) root.querySelector(".osa-circle.is-will")?.scrollIntoView({ block: "nearest" });
  }

  root.querySelectorAll(`[data-osa-rung="${CSS.escape(keys.id)}"]`).forEach((el) => {
    el.addEventListener("click", (ev) => {
      ev.preventDefault();
      if (el.getAttribute("aria-disabled") === "true") {
        fx.replay(el, "is-deny");
        sfx("alarmLow");
        return;
      }
      if (el.getAttribute("aria-pressed") === "true") {
        write({ [keys.newUuid]: "", [keys.newName]: "", [keys.upgrade]: "" });
        sfx("pointRemove");
        env.rerender(app);
        return;
      }
      const item = el.dataset.item || "";
      if (item) write({ [keys.upgrade]: item, [keys.newUuid]: "", [keys.newName]: "" });
      else write({ [keys.newUuid]: el.dataset.uuid || "", [keys.newName]: el.dataset.name || "", [keys.upgrade]: "" });
      ui.fresh = ev.detail !== 0;
      sfx("pointAdd");
      env.rerender(app);
    });
    el.addEventListener("dblclick", async (ev) => {
      ev.preventDefault();
      const doc = el.dataset.item ? app.actor?.items?.get(el.dataset.item) : el.dataset.uuid ? await fromUuid(el.dataset.uuid) : null;
      doc?.sheet?.render(true);
    });
  });
  root.querySelector(`[data-osa-ladclear="${CSS.escape(keys.id)}"]`)?.addEventListener("click", (ev) => {
    ev.preventDefault();
    write({ [keys.newUuid]: "", [keys.newName]: "", [keys.upgrade]: "" });
    sfx("ripLow");
    env.rerender(app);
  });
  root.querySelectorAll(`[data-osa-school="${CSS.escape(keys.id)}"]`).forEach((el) => el.addEventListener("click", (ev) => {
    ev.preventDefault();
    ui.school = ui.school === el.dataset.school ? "" : el.dataset.school;
    sfx("toggleLow", 1);
    env.rerender(app);
  }));
  const det = root.querySelector("details.osa-schools");
  det?.addEventListener("toggle", () => { if (!det.open) ui.school = ""; sfx(det.open ? "popupLow" : "moveLow"); });
}
