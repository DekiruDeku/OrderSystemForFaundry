/**
 * Order | Пульт ГМа: одна кнопка в левой колонке инструментов сцены для всего, что запускает мастер.
 *
 * Что здесь
 * ---------
 *  - Кнопка «Пульт ГМа» в колонке слоёв (рядом с токенами, стенами, светом). Видит её только ГМ.
 *    Кнопка не переключает слой сцены: токены остаются выбранными, пульт работает по ним.
 *  - Панель с плитками. Плитка открывает свой раздел в той же панели:
 *      Операция           — брифинг, условности, разбор   (mechanics/OrderOperation.js)
 *      Падение            — высота, запрос «Сгруппироваться» (mechanics/OrderHazards.js)
 *      Под водой          — счётчик воздуха                (mechanics/OrderHazards.js)
 *      Перетягивание душ  — ловец против души              (mechanics/OrderSoulTug.js)
 *      Массовый бросок    — существующее окно (apps/OrderMassRoll.js, Ctrl+R)
 *      Менеджер тегов     — существующее окно (apps/OrderTagManagerApp.js)
 *  - Цели — выбранные на сцене токены; панель следит за выбором сама.
 *
 * Как добавить новый инструмент мастера: плитка в TILES, раздел в VIEWS (html + обработчики),
 * сама механика — отдельным модулем в mechanics/.
 * Стили: styles/order-gm-console.css. API: game.Order.gmConsole.toggle() / open(view) / close().
 */
import { openOrderMassRollDialog } from "./OrderMassRoll.js";
import { OrderTagManagerApp } from "./OrderTagManagerApp.js";
import * as HZ from "../mechanics/OrderHazards.js";
import * as ST from "../mechanics/OrderSoulTug.js";
import * as OP from "../mechanics/OrderOperation.js";
import { getActorCharacteristicTotal } from "../mechanics/OrderDamageFormula.js";
import { OrderSfx } from "../ui/OrderSfx.js";

const ID = "order-gm-console";
const BTN = "order-gm-console-btn";

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const sfx = (n) => { try { OrderSfx.play(n); } catch { /* звук не ломает пульт */ } };
const signed = (n) => (n < 0 ? `−${Math.abs(n)}` : `+${n}`);
const turnsWord = (n) => { const a = Math.abs(n) % 100, b = a % 10; return a > 10 && a < 20 ? "ходов" : b === 1 ? "ход" : b >= 2 && b <= 4 ? "хода" : "ходов"; };

const ICON = {
  flag: '<path d="M5 21V4"/><path d="M5 4h11l-2 4 2 4H5"/>',
  fall: '<path d="M12 3v11"/><path d="M7 10l5 5 5-5"/><path d="M4 20h16"/>',
  water: '<path d="M12 3c3.5 4.2 5.5 7.2 5.5 10a5.5 5.5 0 0 1-11 0C6.500 10.200 8.500 7.200 12 3z"/>',
  soul: '<path d="M12 3l6 6-6 12-6-12z"/><path d="M6 9h12"/>',
  d20: '<path d="M12 2l9 5v10l-9 5-9-5V7z"/><path d="M12 2v6l-9-1M12 8l9-1M12 8l-5 9h10zM7 17l-4 0M17 17l4 0M12 22l-5-5M12 22l5-5"/>',
  tag: '<path d="M3 12V4h8l10 10-8 8z"/><path d="M7.500 8.500h.01"/>',
  back: '<path d="M15 5l-7 7 7 7"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>'
};
const ic = (name) => `<svg class="oth-ic" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${ICON[name] ?? ""}</svg>`;

const TILES = [
  { id: "op", icon: "flag", name: "Операция", hint: "Брифинг, условности, разбор" },
  { id: "fall", icon: "fall", name: "Падение", hint: "Высота, проверка и урон выбранным" },
  { id: "water", icon: "water", name: "Под водой", hint: "Счётчик воздуха на токенах" },
  { id: "soul", icon: "soul", name: "Перетягивание душ", hint: "Ловец против души, до трёх побед" },
  { id: "mass", icon: "d20", name: "Массовый бросок", hint: "Бросок всем выбранным, Ctrl+R", run: () => openOrderMassRollDialog() },
  { id: "tags", icon: "tag", name: "Менеджер тегов", hint: "Теги способностей и предметов", run: () => new OrderTagManagerApp().render(true) }
];
const TITLE = { home: "Пульт ГМа", op: "Операция", fall: "Падение", water: "Под водой", soul: "Перетягивание душ" };

/** Состояние панели. Живёт до перезагрузки страницы. */
const S = {
  open: false, view: "home", status: "", tone: "",
  fall: { h: 10, dcMod: 0, dmgMod: 0 },
  soul: { name: "", will: 3, craft: 0, stone: "small" },
  op: { tab: "brief", rows: {}, draft: {}, fresh: "" }
};

/* ------------------------------------------------------------------ цели */

function selected() {
  const seen = new Set();
  return (canvas?.tokens?.controlled ?? []).filter((t) => t?.actor && !seen.has(t.id) && seen.add(t.id));
}
const chips = (tokens, empty) => (tokens.length
  ? tokens.map((t) => `<span class="ogc-chip">${esc(t.name)}</span>`).join("")
  : `<span class="ogc-empty">${esc(empty)}</span>`);

/* ------------------------------------------------------------------ разделы */

const VIEWS = {
  home: {
    html() {
      return `<div class="ogc-grid">${TILES.map((t) => `<button type="button" class="ogc-tile" data-tile="${t.id}">${ic(t.icon)}<b>${esc(t.name)}</b><small>${esc(t.hint)}</small></button>`).join("")}</div>`;
    }
  },

  fall: {
    html() {
      const c = HZ.fallMath(S.fall.h, S.fall);
      return `<div class="ogc-row"><span class="ogc-label">Кто падает</span><span class="ogc-chips">${chips(selected(), "выдели токены на сцене")}</span></div>
        <label class="ogc-label" for="ogc-fall-h">Высота, м</label>
        <div class="ogc-row ogc-row--tight"><input type="range" id="ogc-fall-h" data-f="h" min="4" max="30" step="1" value="${clamp(c.h, 4, 30)}"><input type="number" class="ogc-num" data-f="h" min="0" max="500" step="1" value="${c.h}" aria-label="Высота в метрах"></div>
        <dl class="ogc-stats">
          <div><dt>Сложность</dt><dd data-out="dc">${c.dc}</dd></div>
          <div><dt>Урон</dt><dd data-out="dmg">${c.dmg}</dd></div>
          <div><dt>Травма</dt><dd data-out="tr">${c.trauma ? `+${c.trauma}` : "нет"}</dd></div>
        </dl>
        <div class="ogc-row"><span class="ogc-label">Поправка ГМа</span>
          <label class="ogc-inline">сложность <input type="number" class="ogc-num" data-f="dcMod" step="1" value="${S.fall.dcMod}"></label>
          <label class="ogc-inline">урон <input type="number" class="ogc-num" data-f="dmgMod" step="5" value="${S.fall.dmgMod}"></label>
        </div>
        <div class="ogc-row"><button type="button" class="ogc-btn ogc-btn--red" data-act="fall-send">Отправить падение</button></div>
        <p class="ogc-cap">Игрок получит запрос «Сгруппироваться» и бросит Ловкость сам. За NPC запрос придёт тебе. Урон спишется по итогу броска, травма ложится при провале. Квитанция с отменой будет в чате.</p>`;
    },
    input(el) {
      const f = el.dataset.f;
      if (!f) return;
      S.fall[f] = f === "h" ? clamp(Math.round(num(el.value)), 0, 500) : Math.round(num(el.value));
      const c = HZ.fallMath(S.fall.h, S.fall);
      const set = (k, v) => { const o = body()?.querySelector(`[data-out="${k}"]`); if (o) o.textContent = v; };
      set("dc", c.dc); set("dmg", c.dmg); set("tr", c.trauma ? `+${c.trauma}` : "нет");
      if (f === "h") for (const other of body()?.querySelectorAll('[data-f="h"]') ?? []) if (other !== el) other.value = other.type === "range" ? clamp(c.h, 4, 30) : c.h;
    },
    async act(a) {
      if (a !== "fall-send") return;
      const tokens = selected();
      const n = await HZ.sendFall(tokens, S.fall.h, S.fall);
      if (n) say(`Запрос ушёл: ${tokens.map((t) => t.name).join(", ")}. Жду бросок.`);
      else say(tokens.length ? "С такой высоты урона нет." : "Выдели на сцене тех, кто падает.", "warn");
    }
  },

  water: {
    html() {
      const picked = selected();
      const wet = (canvas?.tokens?.placeables ?? []).filter((t) => t.actor && HZ.waterState(t.actor) && !picked.some((p) => p.id === t.id));
      const row = (t) => {
        const s = HZ.waterState(t.actor);
        if (!s) {
          const max = HZ.airTurns(t.actor);
          return `<li class="ogc-who"><b>${esc(t.name)}</b><span class="ogc-dim">на суше · воздуха на ${max} ${turnsWord(max)}</span><span class="ogc-acts"><button type="button" class="ogc-btn ogc-btn--red" data-act="dive" data-token="${esc(t.id)}">Погрузить</button></span></li>`;
        }
        const pips = Array.from({ length: s.max }, (_, i) => `<i class="ogc-pip${i < s.left ? " is-on" : ""}"></i>`).join("");
        const text = s.left > 0 ? `воздуха на ${s.left} ${turnsWord(s.left)}` : s.over ? `задыхается, ход ${s.over} · дальше ${HZ.suffocationDamage(s.over + 1)} урона` : "воздух кончился · дальше 30 урона";
        return `<li class="ogc-who is-wet"><b>${esc(t.name)}</b><span class="ogc-pips" aria-hidden="true">${pips}</span><span class="ogc-dim${s.left ? "" : " is-bad"}">${text}</span><span class="ogc-acts"><button type="button" class="ogc-btn" data-act="water-turn" data-token="${esc(t.id)}">Ход прошёл</button><button type="button" class="ogc-btn" data-act="surface" data-token="${esc(t.id)}">Всплыл</button></span></li>`;
      };
      const list = [...picked, ...wet];
      return `${list.length ? `<ul class="ogc-list">${list.map(row).join("")}</ul>` : `<p class="ogc-empty">Выдели токены на сцене. Те, кто уже под водой, появятся здесь сами.</p>`}
        <p class="ogc-cap">Воздух: Стойкость духа / 2 + Выносливость / 2 + 3 хода. В бою счётчик убывает сам в конце хода бойца, вне боя — кнопкой «Ход прошёл». Урон под водой обнуляет его сразу. Без воздуха: 30 урона сквозь броню и по очку Страха, «Опутан» и Ослепления, дальше +10 урона и очко Страха каждый ход.</p>`;
    },
    async act(a, el) {
      const actor = canvas?.tokens?.get(el.dataset.token)?.actor;
      if (!actor) return;
      if (a === "dive") await HZ.dive(actor);
      if (a === "surface") await HZ.surface(actor);
      if (a === "water-turn") await HZ.waterTurn(actor);
      render();
    }
  },

  soul: {
    html() {
      const t = ST.currentTug();
      const live = !!t && !t.done;
      const catcher = live ? null : selected()[0] ?? null;
      const half = catcher ? Math.floor(num(getActorCharacteristicTotal(catcher.actor, "Magic")) / 2) : (t?.half ?? 0);
      const st = live ? t : S.soul;
      const pips = (n) => Array.from({ length: ST.TUG_WINS }, (_, i) => `<i class="ogc-pip${i < n ? " is-on" : ""}"></i>`).join("");
      const stones = ST.SOUL_STONES.map((x) => `<option value="${x.id}"${x.id === (live ? t.stone.id : S.soul.stone) ? " selected" : ""}>${esc(x.name)}, до ${x.cap}</option>`).join("");
      const lock = live ? " disabled" : "";
      return `<div class="ogc-row"><span class="ogc-label">Ловец</span><span class="ogc-chips">${live ? `<span class="ogc-chip">${esc(t.name)}</span>` : chips(catcher ? [catcher] : [], "выдели токен ловца")}</span></div>
        <div class="ogc-row"><label class="ogc-label" for="ogc-soul-name">Душа</label><input type="text" id="ogc-soul-name" class="ogc-text" data-s="name" maxlength="60" placeholder="например: низший демон" value="${esc(live ? t.soul : S.soul.name)}"${lock}></div>
        <div class="ogc-row">
          <label class="ogc-inline">Стойкость духа души <input type="number" class="ogc-num" data-s="will" min="-5" max="30" step="1" value="${num(st.will)}"${lock}></label>
          <label class="ogc-inline">ремесло ловца <input type="number" class="ogc-num" data-s="craft" min="0" max="20" step="1" value="${num(st.craft)}"${lock}></label>
        </div>
        <div class="ogc-row"><label class="ogc-label" for="ogc-soul-stone">Камень</label><select id="ogc-soul-stone" class="ogc-text" data-s="stone"${lock}>${stones}</select></div>
        <p class="ogc-formula" data-half="${half}">${soulFormula(st.will, half, st.craft)}</p>
        <div class="ogc-tug"><span class="ogc-side is-soul"><em>Душа</em><span class="ogc-pips">${pips(t?.a ?? 0)}</span></span><span class="ogc-side"><em>Ловец</em><span class="ogc-pips">${pips(t?.b ?? 0)}</span></span></div>
        <div class="ogc-row">${live
          ? `<button type="button" class="ogc-btn ogc-btn--red" data-act="soul-pull">Тянуть за ловца</button><button type="button" class="ogc-btn" data-act="soul-cancel">Прервать</button>`
          : `<button type="button" class="ogc-btn ogc-btn--red" data-act="soul-start">Начать перетягивание</button>`}</div>
        <p class="ogc-cap">${t?.line ? esc(t.line) : "Игрок ничего не видит, пока ты не начнёшь. Потом он получит запрос и будет тянуть сам; оба кубика каждого раунда падают в чат."}</p>`;
    },
    input(el) {
      const k = el.dataset.s;
      if (!k) return;
      S.soul[k] = k === "name" || k === "stone" ? String(el.value) : Math.round(num(el.value));
      const f = body()?.querySelector(".ogc-formula");
      if (f) f.textContent = soulFormula(S.soul.will, num(f.dataset.half), S.soul.craft);
    },
    async act(a) {
      const t = ST.currentTug();
      if (a === "soul-start") {
        const catcher = selected()[0];
        if (!catcher) { say("Выдели токен ловца.", "warn"); return; }
        await ST.startTug({ token: catcher, soul: S.soul.name, will: S.soul.will, craft: S.soul.craft, stone: S.soul.stone });
        say(`Запрос ушёл: ${catcher.name}.`);
      }
      if (a === "soul-pull" && t) await ST.pullTug(t.id);
      if (a === "soul-cancel" && t) await ST.cancelTug(t.id);
      render();
    }
  },

  op: {
    html() {
      const op = OP.getOperation();
      const tab = S.op.tab;
      const tabs = `<div class="ogc-tabs" role="tablist"><button type="button" role="tab" aria-selected="${tab === "brief"}" data-tab="brief">Брифинг</button><button type="button" role="tab" aria-selected="${tab === "debrief"}" data-tab="debrief">Разбор</button></div>`;
      return tabs + (tab === "brief" ? briefHTML(op) : debriefHTML(op));
    },
    async input(el, type) {
      // поля брифинга сохраняются по уходу из поля; строки разбора живут в панели до выдачи
      if (el.dataset.op) {
        S.op.draft[el.dataset.op] = String(el.value);
        if (type !== "change") return;
        await OP.saveOperation({ [el.dataset.op]: String(el.value) });
        delete S.op.draft[el.dataset.op];
        refreshPreview();
        return;
      }
      const row = el.closest?.("[data-actor]");
      if (row && el.dataset.d) (S.op.rows[row.dataset.actor] ??= {})[el.dataset.d] = el.value;
    },
    async act(a, el) {
      if (a === "op-diff") await OP.saveOperation({ diff: el.dataset.v });
      if (a === "op-weather") { const w = await OP.drawWeather(); if (w) { S.op.fresh = "weather"; say(`Погода: ${w.name}.`); } }
      if (a === "op-event") { const e = await OP.drawEvent(); if (e) { S.op.fresh = "event"; say(`Ситуация: ${e.name}. Игроки её не видят.`); } }
      if (a === "op-reveal") { if (await OP.revealEvent()) say("Ситуация открыта игрокам."); }
      if (a === "op-fx-picked" || a === "op-fx-all") {
        const actors = a === "op-fx-all"
          ? (canvas?.tokens?.placeables ?? []).map((t) => t.actor).filter((x) => x && x.type !== "Drone")
          : selected().map((t) => t.actor);
        if (!actors.length) { say(a === "op-fx-all" ? "На сцене нет токенов." : "Выдели тех, на кого ложится условность.", "warn"); return; }
        const n = await OP.applyWeather(num(el.dataset.i), actors);
        say(n ? `Эффект погоды наложен: ${n}.` : "У выбранных этот эффект уже есть.", n ? "" : "warn");
      }
      if (a === "op-fx-clear") { const n = await OP.clearWeather(); say(n ? `Погода снята: ${n}.` : "Эффектов погоды нет."); }
      if (a === "op-send") { if (await OP.sendBriefing()) say("Брифинг ушёл отряду."); }
      if (a === "op-pay") {
        const rows = OP.squad().map((actor) => ({ actorId: actor.id, ...(S.op.rows[actor.id] ?? {}) }));
        const n = await OP.payout(rows);
        if (n) { for (const r of Object.values(S.op.rows)) { r.gac = ""; r.oo = ""; r.merit = ""; } say(`Выдано бойцам: ${n}. Отчёт в чате.`); }
        else say("Впиши выплату или О.О. хотя бы одному бойцу.", "warn");
      }
      if (a === "op-med") { const n = await OP.medbay(OP.squad()); say(n ? `В медотдел: ${n}. ХП восстановлено, эффекты остались.` : "Раненых нет."); }
      if (a === "op-close") { await OP.closeOperation(); S.op.rows = {}; S.op.draft = {}; S.op.tab = "brief"; say("Операция закрыта: погода снята, брифинг очищен."); }
      render();
    }
  }
};

const spaced = (n) => (n < 0 ? `− ${Math.abs(n)}` : `+ ${n}`);
const soulFormula = (will, half, craft) => `Душа: d20 ${spaced(num(will))}. Ловец: d20 ${spaced(num(half))} (половина Магии) ${spaced(num(craft))} (ремесло).`;

function briefHTML(op) {
  const w = OP.weatherOf(op), ev = OP.eventOf(op);
  const val = (k) => esc(S.op.draft[k] ?? op[k]);
  // только что вытянутая карта проявляется один раз; при следующих перерисовках она уже на месте
  const fresh = S.op.fresh;
  S.op.fresh = "";
  const diff = Object.entries(OP.DIFFICULTY).map(([k, v]) => `<button type="button" aria-pressed="${op.diff === k}" data-act="op-diff" data-v="${k}">${esc(v)}</button>`).join("");
  const fx = (w?.effects ?? []).map((e, i) => `<div class="ogc-fx"><span>${esc({ Magic: "Магия", Accuracy: "Меткость", Dexterity: "Ловкость" }[e.key] ?? e.key)} ${signed(e.value)} ${esc(e.who)}</span>`
    + `<span class="ogc-acts">${e.scope === "all" ? `<button type="button" class="ogc-btn" data-act="op-fx-all" data-i="${i}">Всем на сцене</button>` : ""}<button type="button" class="ogc-btn" data-act="op-fx-picked" data-i="${i}">Выбранным</button></span></div>`).join("");
  const worn = OP.weatherCount();
  return `<div class="ogc-op">
    <div class="ogc-col">
      <div class="ogc-row"><label class="ogc-label" for="ogc-op-name">Операция</label><input type="text" id="ogc-op-name" class="ogc-text" data-op="name" maxlength="60" placeholder="название" value="${val("name")}"></div>
      <div class="ogc-row"><label class="ogc-label" for="ogc-op-task">Задача</label><input type="text" id="ogc-op-task" class="ogc-text" data-op="task" maxlength="160" placeholder="что сделать" value="${val("task")}"></div>
      <div class="ogc-row"><label class="ogc-label" for="ogc-op-enemy">Противник</label><input type="text" id="ogc-op-enemy" class="ogc-text" data-op="enemy" maxlength="160" placeholder="кто и сколько" value="${val("enemy")}"></div>
      <div class="ogc-row"><span class="ogc-label">Угроза</span><span class="ogc-pick" role="group" aria-label="Угроза операции">${diff}</span></div>
      <div class="ogc-decks">
        <div class="ogc-deck">
          <div class="ogc-deck-h"><span>Погода</span><span class="ogc-die">d6</span></div>
          <div class="ogc-card${w ? " is-drawn" : ""}${fresh === "weather" ? " is-new" : ""}" aria-live="polite"><p class="ogc-card-t">${w ? esc(w.name) : "Карта не вытянута"}</p><p class="ogc-card-d">${w ? esc(w.text) : "Шесть погодных условностей из рулбука."}</p></div>
          ${fx}
          <div class="ogc-row"><button type="button" class="ogc-btn" data-act="op-weather">${ic("d20")}${w ? "Перетянуть" : "Вытянуть"}</button>${worn ? `<button type="button" class="ogc-btn" data-act="op-fx-clear">Снять погоду · ${worn}</button>` : ""}</div>
        </div>
        <div class="ogc-deck">
          <div class="ogc-deck-h"><span>Ситуация</span><span class="ogc-die">d12</span></div>
          <div class="ogc-card${ev ? " is-drawn" : ""}${fresh === "event" ? " is-new" : ""}" aria-live="polite"><p class="ogc-card-t">${ev ? esc(ev.name) : "Карта не вытянута"}</p><p class="ogc-card-d">${ev ? `${esc(ev.text)}${op.eventNote ? ` ${esc(op.eventNote)}.` : ""}` : "Двенадцать ситуаций: прорывы, гражданские, подкрепление."}</p>${ev ? `<p class="ogc-card-s">${op.eventOpen ? "Открыта игрокам" : "Видишь только ты"}</p>` : ""}</div>
          <div class="ogc-row"><button type="button" class="ogc-btn" data-act="op-event">${ic("d20")}${ev ? "Перетянуть" : "Вытянуть"}</button>${ev && !op.eventOpen ? `<button type="button" class="ogc-btn" data-act="op-reveal">Открыть игрокам</button>` : ""}</div>
        </div>
      </div>
    </div>
    <div class="ogc-col ogc-disp">
      <div class="ogc-disp-h">Сообщение на «Дисплей» отряда</div>
      <div class="ogc-disp-b" data-preview>${OP.briefingHTML(op)}</div>
      <div class="ogc-row"><button type="button" class="ogc-btn ogc-btn--red" data-act="op-send">${op.sent ? "Отправить ещё раз" : "Отправить отряду"}</button></div>
    </div>
  </div>`;
}

function debriefHTML() {
  const list = OP.squad();
  if (!list.length) return `<p class="ogc-empty">В мире нет бойцов с игроком-владельцем.</p>`;
  const rows = list.map((actor) => {
    const r = S.op.rows[actor.id] ?? {};
    const { chars, items } = OP.trainTargets(actor);
    const opt = (o) => `<option value="${esc(o.id)}"${r.target === o.id ? " selected" : ""}>${esc(o.name)}</option>`;
    const targets = `<option value="">куда</option><optgroup label="Характеристики">${chars.map(opt).join("")}</optgroup>${items.length ? `<optgroup label="Изучает">${items.map(opt).join("")}</optgroup>` : ""}`;
    const debuffs = OP.debuffsOf(actor);
    const hp = actor.system?.Health ?? {};
    return `<tr data-actor="${esc(actor.id)}">
      <th scope="row">${esc(actor.name)}</th>
      <td><input type="number" class="ogc-num" data-d="gac" min="0" step="1" value="${esc(r.gac ?? "")}" aria-label="Выплата в ГАЦ: ${esc(actor.name)}"></td>
      <td><span class="ogc-oo"><input type="number" class="ogc-num" data-d="oo" min="0" max="20" step="1" value="${esc(r.oo ?? "")}" aria-label="О.О.: ${esc(actor.name)}"><select class="ogc-text" data-d="target" aria-label="Куда вложить О.О.: ${esc(actor.name)}">${targets}</select></span><input type="text" class="ogc-text" data-d="merit" maxlength="80" placeholder="за что" value="${esc(r.merit ?? "")}" aria-label="Заслуга: ${esc(actor.name)}"></td>
      <td class="ogc-n">${num(hp.value)}<small>/${num(hp.max)}</small></td>
      <td class="ogc-n">${num(actor.system?.Stress?.value)}</td>
      <td>${debuffs.length ? debuffs.map((x) => `<span class="ogc-chip">${esc(x.name)} ${"I".repeat(clamp(x.state, 1, 3))}</span>`).join("") : `<span class="ogc-dim">нет</span>`}</td>
    </tr>`;
  }).join("");
  return `<div class="ogc-scroll"><table class="ogc-table"><thead><tr><th scope="col">Боец</th><th scope="col">Выплата, ГАЦ</th><th scope="col">О.О. за заслуги</th><th scope="col">ХП</th><th scope="col">Стресс</th><th scope="col">Эффекты</th></tr></thead><tbody>${rows}</tbody></table></div>
    <div class="ogc-row"><button type="button" class="ogc-btn ogc-btn--red" data-act="op-pay">Выдать выплату и О.О.</button><button type="button" class="ogc-btn" data-act="op-med">Раненых в медотдел</button><button type="button" class="ogc-btn" data-act="op-close">Закрыть операцию</button></div>
    <p class="ogc-cap">О.О. вкладываются сразу в характеристику или в то, что боец изучает: свободного запаса О.О. в правилах нет. Медотдел возвращает полное ХП, эффекты и стресс остаются.</p>`;
}

function refreshPreview() {
  const el = body()?.querySelector("[data-preview]");
  if (el) el.innerHTML = OP.briefingHTML();
}

/* ------------------------------------------------------------------ панель */

const panel = () => document.getElementById(ID);
const body = () => panel()?.querySelector(".ogc-b") ?? null;

function say(text, tone = "") {
  S.status = text; S.tone = tone;
  const el = panel()?.querySelector(".ogc-status");
  if (el) { el.textContent = text; el.dataset.tone = tone; el.hidden = !text; }
}

function place(el) {
  // панель встаёт справа от колонок инструментов сцены
  const controls = document.getElementById("scene-controls");
  const r = controls?.getBoundingClientRect?.();
  const left = r && r.width ? Math.round(r.right + 12) : 110;
  const top = r && r.height ? Math.max(8, Math.round(r.top)) : 80;
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
  el.style.maxHeight = `calc(100vh - ${top + 16}px)`;
}

function render() {
  const el = panel();
  if (!el || !S.open) return;
  const view = VIEWS[S.view] ? S.view : "home";
  el.dataset.view = view;
  const names = selected().map((t) => t.name);
  el.querySelector(".ogc-title").textContent = TITLE[view];
  el.querySelector(".ogc-back").hidden = view === "home";
  el.querySelector(".ogc-targets").textContent = names.length ? `цели: ${names.join(", ")}` : "цели: выбранные токены";
  // поле, в которое сейчас печатают, не перерисовываем из-под рук
  const active = document.activeElement;
  const typing = active && el.contains(active) && (active.tagName === "INPUT" || active.tagName === "SELECT") ? { id: active.id, sel: [active.selectionStart, active.selectionEnd] } : null;
  body().innerHTML = VIEWS[view].html();
  if (typing?.id) {
    const again = el.querySelector(`#${CSS.escape(typing.id)}`);
    if (again) { again.focus({ preventScroll: true }); try { again.setSelectionRange(typing.sel[0], typing.sel[1]); } catch { /* поле без выделения */ } }
  }
  say(S.status, S.tone);
}

let renderTimer = 0;
const scheduleRender = () => { if (S.open && !renderTimer) renderTimer = setTimeout(() => { renderTimer = 0; render(); }, 80); };

function build() {
  const el = document.createElement("section");
  el.id = ID;
  el.className = "oth-surface ogc";
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-label", "Пульт ГМа");
  el.innerHTML = `<header class="ogc-h">
      <button type="button" class="ogc-back" aria-label="Назад к плиткам" hidden>${ic("back")}</button>
      <span class="ogc-title">Пульт ГМа</span>
      <span class="ogc-targets"></span>
      <button type="button" class="ogc-x" aria-label="Закрыть пульт">${ic("close")}</button>
    </header>
    <div class="ogc-b"></div>
    <p class="ogc-status" role="status" hidden></p>`;

  el.addEventListener("click", async (ev) => {
    const t = ev.target;
    if (t.closest(".ogc-x")) { close(); return; }
    if (t.closest(".ogc-back")) { go("home"); return; }
    const tile = t.closest("[data-tile]");
    if (tile) {
      const def = TILES.find((x) => x.id === tile.dataset.tile);
      if (def?.run) { sfx("useLow"); try { def.run(); } catch (err) { console.error("Order | gm console | tile failed", err); } }
      else go(tile.dataset.tile);
      return;
    }
    const tab = t.closest("[data-tab]");
    if (tab) { S.op.tab = tab.dataset.tab; sfx("tabLow"); say(""); render(); return; }
    const act = t.closest("[data-act]");
    if (act && !act.disabled) {
      sfx("useLow");
      act.disabled = true;
      try { await VIEWS[S.view]?.act?.(act.dataset.act, act); } catch (err) { console.error("Order | gm console | action failed", err); say("Не получилось, подробности в консоли.", "warn"); }
      if (act.isConnected) act.disabled = false;
    }
  });
  const onInput = (ev) => { try { VIEWS[S.view]?.input?.(ev.target, ev.type); } catch (err) { console.warn("Order | gm console | input", err); } };
  el.addEventListener("input", onInput);
  el.addEventListener("change", onInput);
  el.addEventListener("keydown", (ev) => {
    if (ev.key !== "Escape") return;
    ev.stopPropagation();
    if (S.view !== "home") go("home"); else close();
  });
  document.body.appendChild(el);
  return el;
}

function go(view) {
  S.view = VIEWS[view] ? view : "home";
  say("");
  sfx("tabLow");
  render();
  // раздел сменился: фокус на первый элемент раздела, чтобы пультом можно было управлять с клавиатуры
  const first = body()?.querySelector("button, input, select");
  first?.focus({ preventScroll: true });
}

function syncButton() {
  const btn = document.querySelector(`.${BTN}`);
  if (btn) btn.setAttribute("aria-pressed", S.open ? "true" : "false");
}

/** Открыть пульт. view — сразу нужный раздел: "op" | "fall" | "water" | "soul". */
export function open(view = null) {
  if (!game.user?.isGM) return;
  const el = panel() ?? build();
  S.open = true;
  if (view) S.view = VIEWS[view] ? view : "home";
  el.hidden = false;
  el.classList.remove("is-out");
  place(el);
  render();
  syncButton();
  sfx("select");
}

export function close() {
  const el = panel();
  S.open = false;
  syncButton();
  if (!el || el.hidden) return;
  sfx("dialogOut");
  el.classList.add("is-out");
  setTimeout(() => { if (!S.open) el.hidden = true; }, 160);
  document.querySelector(`.${BTN}`)?.focus({ preventScroll: true });
}

export function toggle() { if (S.open) close(); else open(); }

/* ------------------------------------------------------------------ кнопка в колонке инструментов */

function mountButton(root) {
  if (!game.user?.isGM) return;
  const host = root?.querySelector?.('[data-application-part="layers"]') ?? root?.querySelector?.("#scene-controls-layers") ?? root?.querySelector?.("menu");
  if (!host || host.querySelector(`.${BTN}`)) return;
  const li = document.createElement("li");
  li.innerHTML = `<button type="button" class="control ui-control layer icon fa-solid fa-sliders ${BTN}" data-tooltip aria-label="Пульт ГМа" aria-pressed="${S.open}" aria-controls="${ID}"></button>`;
  // без data-action: SceneControls не считает кнопку слоем и не переключает активный слой
  li.firstElementChild.addEventListener("click", (ev) => { ev.preventDefault(); ev.stopPropagation(); toggle(); });
  host.appendChild(li);
}

let registered = false;

/** Вызывается из init системы. */
export function registerOrderGmConsole() {
  if (registered) return;
  registered = true;

  Hooks.on("renderSceneControls", (app, html) => {
    try { mountButton(html instanceof HTMLElement ? html : (html?.[0] ?? app?.element)); } catch (err) { console.warn("Order | gm console | button", err); }
  });
  // панель следит за выбором токенов и за тем, что меняют её инструменты
  Hooks.on("controlToken", scheduleRender);
  Hooks.on("updateActor", (_actor, changed) => {
    if (S.open && (S.view === "water" || S.view === "op") && (foundry.utils.hasProperty(changed ?? {}, "flags.Order") || foundry.utils.hasProperty(changed ?? {}, "system.Health") || foundry.utils.hasProperty(changed ?? {}, "system.Stress"))) scheduleRender();
  });
  Hooks.on("canvasReady", scheduleRender);
  // счёт перетягивания пишет сама панель; строка «запрос ушёл» к этому моменту устарела
  ST.onTugChange(() => { if (S.open && S.view === "soul") { say(""); scheduleRender(); } });
  window.addEventListener("resize", () => { const el = panel(); if (el && S.open) place(el); });

  game.Order = game.Order || {};
  game.Order.gmConsole = { open, close, toggle };
}

/** Вызывается из ready системы: кнопка встаёт, даже если колонка инструментов уже нарисована. */
export function mountOrderGmConsoleButton() {
  try { mountButton(document.getElementById("scene-controls")); } catch (err) { console.warn("Order | gm console | button", err); }
}
