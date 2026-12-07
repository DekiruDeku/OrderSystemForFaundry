/* =========================================================================
   Order | Режим социалки: общее состояние и действия.
   Состояние лежит в настройке мира `order-social.state`: день, фаза, чей ход, шаг хода,
   кто что потратил на этапе. Пишет его только клиент мастера: игрок шлёт заявку по сокету
   `module.order-social`, активный ГМ проверяет права и применяет. Каждое изменение настройки
   приходит всем клиентам, и слой интерфейса сам доигрывает переход.
   Точки социалки хранятся во флаге сцены `order-social.points`.
   ========================================================================= */

import { NS, PHASES, PHASE_IDS, MODS, BG_LIBRARY, DISTRICT_BG, DISTRICTS, CITY, CITY_POINTS, CITY_NPCS, ASSETS } from "./data.js";
import * as R from "./rules.js";
import * as SYS from "./system.js";

export const SOCKET = `module.${NS}`;
const SETTING = "state";
const blank = () => ({ active: false, day: 1, date: null, dateOn: false, phase: "morning", party: [], turn: null, used: {}, ready: [], sleep: null, seq: 0 });

/* ---------- календарь: счёт дней или дата ----------
   date — строка ГГГГ-ММ-ДД или null, dateOn — показывать её вместо «День N».
   Дата хранится и при выключенном показе и сама сдвигается на сутки при новом дне,
   поэтому переключение «День / Дата» её не теряет. Счётчик дней идёт всегда. */
export const MONTHS = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];
export const DATE_DEFAULT = "2040-04-01";
const pad = (n, w = 2) => String(n).padStart(w, "0");
export function dateParts(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso ?? ""));
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  if (y < 100 || mo < 1 || mo > 12 || d < 1) return null;
  return { y, m: mo, d: Math.min(d, new Date(Date.UTC(y, mo, 0)).getUTCDate()) };
}
export function makeDate(y, m, d) {
  const yy = R.clamp(Math.trunc(Number(y)) || 2040, 100, 9999), mm = R.clamp(Math.trunc(Number(m)) || 1, 1, 12);
  const dd = R.clamp(Math.trunc(Number(d)) || 1, 1, new Date(Date.UTC(yy, mm, 0)).getUTCDate());
  return `${pad(yy, 4)}-${pad(mm)}-${pad(dd)}`;
}
export function shiftDate(iso, days) {
  const p = dateParts(iso);
  if (!p) return null;
  const t = new Date(Date.UTC(p.y, p.m - 1, p.d + days));
  return makeDate(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}
export const dateText = (iso) => { const p = dateParts(iso); return p ? `${p.d} ${MONTHS[p.m - 1]} ${p.y}` : ""; };
/* подпись дня для текста: «14 апреля 2040» или «день 3» */
export const shownDate = (s) => (s?.dateOn ? dateParts(s.date) : null);
export const dayText = (s) => (s?.dateOn && dateText(s.date)) || `день ${s?.day ?? 1}`;

/* слой интерфейса подписывается сюда */
const ui_ = { onState: () => {}, toast: () => {} };
export const bind = (handlers) => Object.assign(ui_, handlers);

export function registerSettings() {
  game.settings.register(NS, SETTING, {
    scope: "world", config: false, type: Object, default: blank(),
    onChange: () => ui_.onState(state())
  });
}
export function state() {
  let raw = null;
  try { raw = game.settings.get(NS, SETTING); } catch { raw = null; }
  const s = { ...blank(), ...foundry.utils.deepClone(raw ?? {}) };
  /* состояние до появления dateOn: дата означала «показывать дату» */
  if (raw && raw.dateOn === undefined && raw.date) s.dateOn = true;
  return s;
}

/* ---------- точки сцены ---------- */
export const pointsOf = (scene) => { const p = scene?.getFlag?.(NS, "points"); return Array.isArray(p) ? p : []; };
export const savePoints = (scene, points) => scene.setFlag(NS, "points", points);
export function findPoint(sceneId, pointId) {
  const scene = game.scenes.get(sceneId);
  return pointsOf(scene).find((p) => p.id === pointId) ?? null;
}
export const districtOf = (p) => DISTRICTS[p?.district] ?? DISTRICTS.none;
export const phaseOf = (id) => PHASES.find((p) => p.id === id) ?? PHASES[0];
export const isOpen = (p, phase) => (p?.phases ?? PHASE_IDS).includes(phase);
/* Место подходит для тренировки, если в списке точки есть характеристика цели или своё название,
   совпадающее с названием навыка, заклинания или характеристики (без учёта регистра, «ё» = «е»). */
const normName = (v) => String(v ?? "").trim().toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ");
export function fitsPlace(p, T) {
  if (!p || !T) return false;
  if ((p.train ?? []).includes(T.stat)) return true;
  const name = normName(T.name);
  return (p.trainNames ?? []).some((x) => { const n = normName(x); return !!n && !!name && (name === n || name.includes(n) || n.includes(name)); });
}
/* что удобно тренировать в точке: подписи для игроков */
export const placeTrainLabels = (p) => [...(p?.train ?? []).map((k) => R.CHAR[k] ?? k), ...(p?.trainNames ?? [])];
export const defaultBg = (p) => p?.bgs?.[0] ?? BG_LIBRARY[DISTRICT_BG[p?.district] ?? "square"].src;

/* Колода встречи по выбранному источнику: колода места, папка-пул, любой НПС или конкретный */
export function deckIds(s) {
  const t = s.turn, src = t?.enc?.source ?? { type: "deck" };
  if (src.type === "pool") return SYS.pools().find((f) => f.id === src.id)?.ids ?? [];
  if (src.type === "any") return SYS.npcActors().map((a) => a.id);
  if (src.type === "npc") return SYS.actor(src.id) ? [src.id] : [];
  return (findPoint(t.sceneId, t.pointId)?.deck ?? []).filter((id) => SYS.actor(id));
}

/* ---------- чат ---------- */
const esc = (v) => foundry.utils.escapeHTML(String(v ?? ""));
async function say({ title, body = "", color = "#e3172f", dice = null }) {
  const diceHtml = dice?.length ? `<div class="osc-dice">${dice.map((d) => `<span class="osc-die ${d.kind ?? ""}">${esc(d.text)}</span>`).join("")}</div>` : "";
  try {
    await ChatMessage.create({
      content: `<div class="order-social-card" style="--mc:${color}"><h4>${esc(title)}</h4>${body ? `<p>${body}</p>` : ""}${diceHtml}</div>`,
      speaker: { alias: "Социалка" }, flags: { [NS]: { card: true } }
    });
  } catch (e) { console.warn(`${NS} | chat`, e); }
}
const first = (a) => String(a?.name ?? "").split(" ")[0];

/* =========================================================================
   Очередь изменений (только у мастера)
   ========================================================================= */
let chain = Promise.resolve();
function mutate(fn) {
  chain = chain.then(async () => {
    const s = state();
    const out = await fn(s);
    if (out === false) return;
    s.seq = (s.seq || 0) + 1;
    await game.settings.set(NS, SETTING, s);
  }).catch((e) => console.error(`${NS} | действие не выполнено`, e));
  return chain;
}
function tell(user, text, bad = true) {
  if (user?.id === game.user.id) ui_.toast(text, bad);
  else game.socket.emit(SOCKET, { kind: "toast", to: user?.id, text, bad });
  return false;
}
const turnActor = (s) => SYS.actor(s.turn?.actorId);
const used = (s, id) => (s.used[id] ??= {});
const ctl = (s, user) => SYS.canControl(user, turnActor(s));

function enterLocation(s) {
  const t = s.turn, p = findPoint(t.sceneId, t.pointId);
  t.step = "loc"; t.vn = false; t.panel = null;
  t.bg = defaultBg(p);
}
/* поправка к кубикам: условия, учитель и два числа мастера — ситуативный плюс и ситуативный минус */
function trainExtra(tr) {
  const mods = MODS.filter((m) => tr?.mods?.[m.id]).reduce((sum, m) => sum + m.v, 0);
  return mods + (tr?.teacherRes?.diceBonus ?? 0) + (Number(tr?.plus) || 0) - (Number(tr?.minus) || 0);
}
/* цель тренировки с учётом характеристики, которую выбрали для бонуса обучения */
const trainTarget = (a, tr) => R.target(a, tr?.key, tr?.stat);
export const targetOf = trainTarget;
export const extraOf = trainExtra;

/* =========================================================================
   Действия. gm: true — только мастер; иначе игрок, который ведёт персонажа хода, или мастер за него.
   Возврат false — состояние не меняется.
   ========================================================================= */
const A = {
  toggle: { gm: true, run(s, d) { s.active = !!d.active; } },
  party: { gm: true, run(s, d) { s.party = (d.ids ?? []).filter((id) => SYS.actor(id)); } },
  /* мастер правит счётчик дней и дату */
  calendar: { gm: true, run(s, d) {
    if ("day" in d) s.day = R.clamp(Math.trunc(Number(d.day)) || 1, 1, 9999);
    if ("date" in d) { const p = dateParts(d.date); s.date = p ? makeDate(p.y, p.m, p.d) : null; }
    if ("dateOn" in d) s.dateOn = !!d.dateOn && !!dateParts(s.date);
  } },

  ready: { run(s, d, user) {
    const a = SYS.actor(d.actorId);
    if (!a || !SYS.canControl(user, a) || s.used[a.id]?.done) return false;
    s.ready = d.on ? [...new Set([...s.ready, a.id])] : s.ready.filter((x) => x !== a.id);
  } },

  floor: { gm: true, async run(s, d, user) {
    const a = SYS.actor(d.actorId);
    if (!a) return false;
    if (s.turn) return tell(user, `Сейчас ходит ${turnActor(s)?.name ?? "другой игрок"}. Сначала закончи ход.`);
    if (s.used[a.id]?.done) return tell(user, `${a.name} уже сходил на этом этапе.`);
    s.turn = { actorId: a.id, step: "map", sceneId: null, pointId: null, track: "meet", panel: null, vn: false };
    s.ready = s.ready.filter((x) => x !== a.id);
    s.sleep = null;
    await say({ title: `Слово: ${a.name}`, body: `${phaseOf(s.phase).name}, ${dayText(s)}. Игрок ${esc(SYS.ownerName(a))} выбирает место.`, color: SYS.colorOf(a) });
  } },
  takeFloor: { gm: true, run(s) {
    const a = turnActor(s);
    if (!s.turn) return false;
    if (a) delete s.used[a.id];
    s.turn = null;
  } },

  go: { async run(s, d, user) {
    const t = s.turn, a = turnActor(s);
    if (!t || t.step !== "map" || !ctl(s, user)) return false;
    const p = findPoint(d.sceneId, d.pointId);
    if (!p) return false;
    if (!isOpen(p, s.phase) && !(d.force && user.isGM)) return tell(user, `${p.name}: закрыто. Сейчас ${phaseOf(s.phase).name.toLowerCase()}.`);
    t.sceneId = d.sceneId; t.pointId = p.id;
    t.track = ["meet", "recovery", "event"].includes(d.track) ? d.track : "meet";
    Object.assign(used(s, a.id), { loc: p.id, scene: d.sceneId, track: t.track });
    const trackName = { meet: "Встреча и тренировка", recovery: "Сеанс восстановления", event: "Особое событие" }[t.track];
    await say({ title: `${a.name}: ${p.name}`, body: `${esc(districtOf(p).name)}. ${trackName}.`, color: districtOf(p).color });
    if (t.track !== "meet") return enterLocation(s);
    t.step = "enc";
    t.enc = { stage: "roll", source: { type: "deck" }, faces: 6, roll: null, npcId: null, doing: "" };
  } },

  source: { gm: true, run(s, d) {
    const e = s.turn?.enc;
    if (!e || e.stage !== "roll") return false;
    e.source = { type: d.type, id: d.id || null };
  } },
  faces: { run(s, d, user) {
    const e = s.turn?.enc, f = Number(d.faces);
    if (!e || e.stage !== "roll" || !ctl(s, user) || ![4, 6, 8, 10, 12, 20].includes(f)) return false;
    e.faces = f;
  } },
  encRoll: { async run(s, d, user) {
    const t = s.turn, e = t?.enc, a = turnActor(s);
    if (!e || e.stage !== "roll" || !ctl(s, user)) return false;
    const deck = deckIds(s);
    if (!deck.length) return tell(user, "Колода пуста. Мастер выбирает, откуда тянуть карту.");
    const n = R.clamp(Math.trunc(Number(d.roll) || 1), 1, e.faces);
    e.roll = n;
    e.npcId = R.drawCard(deck, n);
    e.doing = SYS.doingOf(SYS.actor(e.npcId), t.pointId);
    e.stage = "peek";
    await say({ title: "Случайная встреча", body: `${esc(a.name)} бросает d${e.faces}: <b>${n}</b>. Колода тасуется столько же раз. Карту первым видит мастер.`, dice: [{ text: `d${e.faces} = ${n}` }] });
  } },
  encReshuffle: { gm: true, run(s, d, user) {
    const e = s.turn?.enc;
    if (!e || e.stage !== "peek") return false;
    const deck = deckIds(s).filter((id) => id !== e.npcId);
    if (!deck.length) return tell(user, "В колоде больше нет карт. Замени карту вручную.");
    e.npcId = R.drawCard(deck, 1 + Math.floor(Math.random() * 4));
    e.doing = SYS.doingOf(SYS.actor(e.npcId), s.turn.pointId);
  } },
  encReplace: { gm: true, run(s, d) {
    const e = s.turn?.enc;
    if (!e || e.stage !== "peek" || !SYS.actor(d.npcId)) return false;
    e.npcId = d.npcId;
    e.doing = SYS.doingOf(SYS.actor(e.npcId), s.turn.pointId);
  } },
  encDoing: { gm: true, run(s, d) {
    const e = s.turn?.enc;
    if (!e || e.stage !== "peek") return false;
    e.doing = String(d.text ?? "").slice(0, 600);
  } },
  encReveal: { gm: true, async run(s) {
    const e = s.turn?.enc;
    if (!e || e.stage !== "peek") return false;
    e.stage = "choice";
    const n = SYS.npcInfo(SYS.actor(e.npcId));
    await say({ title: `Встреча: ${n.name}`, body: [n.role, n.race].filter(Boolean).map(esc).join(", ") + (e.doing ? `${n.role || n.race ? ". " : ""}${esc(e.doing)}` : ""), color: n.tint });
  } },
  encChoice: { async run(s, d, user) {
    const t = s.turn, e = t?.enc, a = turnActor(s);
    if (!e || e.stage !== "choice" || !ctl(s, user)) return false;
    t.npcId = d.yes ? e.npcId : null;
    Object.assign(used(s, a.id), { enc: true, npc: e.npcId });
    await say({ title: d.yes ? `${a.name} подходит` : `${a.name} проходит мимо`, body: esc(SYS.actor(e.npcId)?.name ?? ""), color: SYS.colorOf(a) });
    enterLocation(s);
  } },
  encSkip: { gm: true, run(s) {
    const t = s.turn;
    if (!t || t.step !== "enc") return false;
    t.npcId = null;
    enterLocation(s);
  } },

  bg: { gm: true, run(s, d) {
    const t = s.turn;
    if (!t || t.step !== "loc" || !d.src) return false;
    t.bg = d.src;
    if (t.vn) { try { game.modules.get("visual-novel-maker")?.api?.liveController?.setBackground(d.src); } catch { /* модуль сам покажет ошибку */ } }
  } },
  vn: { gm: true, async run(s, d, user) {
    const t = s.turn;
    if (!t || t.step !== "loc") return false;
    if (!d.on) { await SYS.vnEnd(); t.vn = false; return; }
    if (!SYS.vnAvailable()) return tell(user, "Модуль Visual Novel Maker не включён в этом мире. Диалог можно вести в чате.");
    const p = findPoint(t.sceneId, t.pointId);
    const ok = await SYS.vnStart({ bg: t.bg, title: p?.name ?? "", actors: [turnActor(s), SYS.actor(t.npcId)] });
    if (!ok) return tell(user, "Visual Novel Maker не запустил сцену.");
    t.vn = true; t.panel = null;
  } },
  vnSync: { gm: true, run(s) {
    if (!s.turn?.vn || SYS.vnActive()) return false;
    s.turn.vn = false;
  } },

  panel: { run(s, d, user) {
    const t = s.turn, a = turnActor(s);
    if (!t || t.step !== "loc") return false;
    if (!ctl(s, user)) return false;
    const kind = ["train", "recovery", "event"].includes(d.kind) ? d.kind : null;
    if (kind === "train") t.train ??= { key: null, stat: null, mods: {}, plus: 0, minus: 0, teacher: null, teacherRes: null, rolled: null };
    if (kind === "recovery") t.recovery ??= { stat: R.charValue(a, "Will") >= R.charValue(a, "Stamina") ? "Will" : "Stamina", amount: 20, res: null };
    if (kind === "event") t.event ??= { text: "", delta: -10, saved: false };
    t.panel = kind;
  } },

  trainKey: { run(s, d, user) {
    const t = s.turn, tr = t?.train, a = turnActor(s);
    if (!tr || tr.rolled || !ctl(s, user)) return false;
    const T = R.target(a, d.key);
    if (!T || T.max) return false;
    const p = findPoint(t.sceneId, t.pointId);
    /* новая цель: условия, учитель и ситуативные числа мастера считаются заново */
    if (tr.key !== d.key) { tr.plus = 0; tr.minus = 0; }
    tr.key = d.key; tr.stat = null; tr.teacher = null; tr.teacherRes = null;
    tr.mods = { noplace: !fitsPlace(p, T), stress: SYS.stressOf(a) >= 100 };
  } },
  /* характеристика для бонуса обучения навыка или заклинания (как в окне «Прокачка») */
  trainStat: { run(s, d, user) {
    const t = s.turn, tr = t?.train, a = turnActor(s);
    if (!tr?.key || tr.rolled || !ctl(s, user) || !R.CHAR_KEYS.includes(d.stat)) return false;
    const T = trainTarget(a, { ...tr, stat: d.stat });
    if (!T || T.kind === "char") return false;
    tr.stat = d.stat;
    tr.mods.noplace = !fitsPlace(findPoint(t.sceneId, t.pointId), T);
  } },
  trainMod: { gm: true, run(s, d) { const tr = s.turn?.train; if (!tr || tr.rolled) return false; tr.mods[d.id] = !tr.mods[d.id]; } },
  /* ситуативный плюс и ситуативный минус: два числа мастера */
  trainSit: { gm: true, run(s, d) {
    const tr = s.turn?.train;
    if (!tr || tr.rolled || !["plus", "minus"].includes(d.which)) return false;
    tr[d.which] = R.clamp(Math.abs(Math.trunc(Number(d.value) || 0)), 0, 30);
  } },
  trainTeacher: { gm: true, run(s, d) {
    const tr = s.turn?.train;
    if (!tr || tr.rolled) return false;
    tr.teacher = tr.teacher === d.npcId ? null : d.npcId;
    tr.teacherRes = null;
  } },
  teacherRoll: { gm: true, async run(s, d) {
    const tr = s.turn?.train, a = turnActor(s), n = SYS.actor(tr?.teacher);
    if (!tr?.key || !n || tr.teacherRes || tr.rolled) return false;
    const T = trainTarget(a, tr), k = R.charValue(n, "Knowledge");
    tr.teacherRes = R.teacherResult((d.nats ?? []).slice(0, 3).map(Number), k, T.dc);
    await say({ title: `Учитель: ${n.name}`, body: `Знания ${R.sign(k)} против сложности ${T.dc}. Успехов: <b>${tr.teacherRes.wins}</b>. К кубикам ученика ${R.sign(tr.teacherRes.diceBonus)}.`,
      color: SYS.npcInfo(n).tint, dice: tr.teacherRes.res.map((r) => ({ text: `${r.d}${R.sign(k)} = ${r.total}`, kind: r.crit ? "crit" : r.ok ? "ok" : "" })) });
  } },
  /* Три успеха учителя: ученик получает 1 О.О. в другую характеристику, навык или заклинание по выбору мастера.
     Начисляется сразу и один раз за ход; есть отмена. От итога самой тренировки не зависит. */
  teacherRelated: { gm: true, async run(s, d, user) {
    const tr = s.turn?.train, a = turnActor(s);
    if (!tr?.teacherRes?.related || tr.relatedDone || !a) return false;
    if (d.key === tr.key) return tell(user, "Смежное — это другая характеристика, навык или заклинание.");
    const T = R.target(a, d.key);
    if (!T) return false;
    if (T.max) return tell(user, `${T.name}: предел, очко положить некуда.`);
    let undo, gained = [];
    try {
      if (T.kind === "char") {
        undo = { kind: "char", id: T.id, value: T.value, filled: T.filled };
        const upd = R.applyCharPoints(T.value, T.filled, 1);
        await SYS.commitCharTraining(a, T.id, upd);
        gained = upd.gained;
      } else {
        undo = { kind: "item", id: T.id, ...SYS.itemSnapshot(a, T.item), keepDay: true };
        gained = (await SYS.grantItemPoints(a, T.item, 1)).gained ?? [];
      }
    } catch (e) {
      console.error(`${NS} | очко учителя`, e);
      return tell(user, "Не удалось начислить очко. Проверь лист персонажа.");
    }
    tr.relatedDone = { key: d.key, name: T.name, undo };
    const up = gained.length ? ` <b>${esc(T.name)} ${T.kind === "char" ? R.sign(gained.at(-1)) : `${gained.at(-1)} ур.`}</b>` : "";
    await say({ title: `Учитель: смежное`, body: `${esc(a.name)} получает <b>+1 О.О.</b> в «${esc(T.name)}».${up}`, color: SYS.colorOf(a) });
  } },
  teacherRelatedUndo: { gm: true, async run(s, d, user) {
    const tr = s.turn?.train, a = turnActor(s), rd = tr?.relatedDone;
    if (!rd || !a) return false;
    try {
      if (rd.undo.kind === "char") await SYS.commitCharTraining(a, rd.undo.id, { value: rd.undo.value, filled: rd.undo.filled });
      else await SYS.undoItemTraining(a, rd.undo);
    } catch (e) {
      console.error(`${NS} | отмена очка учителя`, e);
      return tell(user, "Не удалось вернуть значения. Проверь лист персонажа.");
    }
    tr.relatedDone = null;
    await say({ title: "Учитель: смежное отменено", body: `${esc(a.name)}: очко из «${esc(rd.name)}» возвращено.`, color: SYS.colorOf(a) });
  } },
  trainRoll: { async run(s, d, user) {
    const t = s.turn, tr = t?.train, a = turnActor(s);
    if (!tr?.key || tr.rolled || !ctl(s, user)) return false;
    if (tr.teacher && !tr.teacherRes) return tell(user, "Сначала бросок учителя: его делает мастер.");
    const T = trainTarget(a, tr);
    if (!T) return false;
    const n = R.diceCount(a), nats = (d.nats ?? []).slice(0, n).map(Number);
    if (nats.length !== n || nats.some((x) => !(x >= 1 && x <= 20))) return false;
    const extra = trainExtra(tr), bonus = T.bonus + extra;
    const res = R.trainingResult(nats, bonus, T.dc);
    const pts = res.pts + (tr.teacherRes?.extraPoints ?? 0);
    const before = { value: T.value, filled: T.filled, need: T.need };
    let gained = [], card = false;
    /* снимок «до»: по нему мастер может отменить итог тренировки */
    const undo = T.kind === "char" ? { kind: "char", id: T.id, value: T.value, filled: T.filled } : { kind: "item", id: T.id, ...SYS.itemSnapshot(a, T.item) };
    if (T.kind === "char") {
      const upd = R.applyCharPoints(T.value, T.filled, pts);
      await SYS.commitCharTraining(a, T.id, upd);
      gained = upd.gained;
    } else {
      const out = await SYS.commitItemTraining(a, T.item, { stat: T.stat, bonus, mod: extra, dc: T.dc, dice: res.res }, pts);
      gained = out.gained; card = out.card;
    }
    const now = trainTarget(a, tr);
    tr.rolled = { dice: res.res, pts, gained, bonus, kind: T.kind, name: T.name, before, after: { value: now.value, filled: now.filled, need: now.need || T.need }, undo };
    used(s, a.id).train = true;
    if (!card) {
      const up = gained.length ? `. <b>${esc(T.name)} ${T.kind === "char" ? R.sign(gained.at(-1)) : `${gained.at(-1)} ур.`}</b>` : `, шкала ${now.filled} из ${now.need}`;
      await say({ title: `Тренировка: ${T.name}`, body: `${esc(a.name)}, сложность ${T.dc}, бонус ${R.sign(bonus)}. Очки обучения: <b>${R.sign(pts)}</b>${up}.`,
        color: SYS.colorOf(a), dice: res.res.map((r) => ({ text: `${r.d} ${R.sign(bonus)} = ${r.total}`, kind: r.kind === "miss" ? "" : r.kind })) });
    }
  } },

  /* Мастер отменяет итог тренировки: значения возвращаются к снимку «до», тренировка этапа снова доступна.
     Условия, учитель и выбранная цель остаются, игрок бросает заново. */
  trainUndo: { gm: true, async run(s, d, user) {
    const t = s.turn, tr = t?.train, a = turnActor(s), r = tr?.rolled;
    if (!r || !a) return false;
    const u = r.undo;
    if (!u) return tell(user, "Эту тренировку отменить нельзя: она записана до обновления режима.");
    try {
      if (u.kind === "char") await SYS.commitCharTraining(a, u.id, { value: u.value, filled: u.filled });
      else await SYS.undoItemTraining(a, u);
    } catch (e) {
      console.error(`${NS} | отмена тренировки`, e);
      return tell(user, "Не удалось вернуть значения. Проверь лист персонажа.");
    }
    tr.rolled = null;
    delete used(s, a.id).train;
    t.panel = "train";
    await say({ title: `Тренировка отменена: ${r.name}`, body: `${esc(a.name)}: значения возвращены, тренировку этапа можно пройти заново.`, color: SYS.colorOf(a) });
  } },

  recStat: { run(s, d, user) {
    const rc = s.turn?.recovery;
    if (!rc || rc.res || !ctl(s, user) || !["Stamina", "Will"].includes(d.stat)) return false;
    rc.stat = d.stat;
  } },
  recAmount: { gm: true, run(s, d) { const rc = s.turn?.recovery; if (!rc || rc.res) return false; rc.amount = [10, 20, 30].includes(Number(d.amount)) ? Number(d.amount) : 20; } },
  recRoll: { async run(s, d, user) {
    const rc = s.turn?.recovery, a = turnActor(s);
    if (!rc || rc.res || !ctl(s, user)) return false;
    const nat = R.clamp(Math.trunc(Number(d.d) || 1), 1, 20), bonus = R.charValue(a, rc.stat), total = nat + bonus;
    const ok = nat === 20 || (nat !== 1 && total >= R.RECOVERY_DC);
    const stress = SYS.stressOf(a), delta = ok ? Math.min(rc.amount, Math.max(0, stress)) : 0;
    if (delta) await SYS.setStress(a, stress - delta);
    rc.res = { d: nat, bonus, total, ok, delta };
    used(s, a.id).alt = true;
    await say({ title: "Сеанс восстановления", body: `${esc(a.name)}, ${R.CHAR[rc.stat]} против ${R.RECOVERY_DC}. ${ok ? `Успех: стресс −${delta}.` : "Провал."}`,
      color: SYS.colorOf(a), dice: [{ text: `${nat} ${R.sign(bonus)} = ${total}`, kind: ok ? "ok" : "" }] });
  } },

  evText: { gm: true, run(s, d) { const ev = s.turn?.event; if (!ev || ev.saved) return false; ev.text = String(d.text ?? "").slice(0, 800); } },
  evDelta: { gm: true, run(s, d) { const ev = s.turn?.event; if (!ev || ev.saved) return false; ev.delta = R.clamp(Math.trunc(Number(d.delta) || 0), -30, 30); } },
  evSave: { gm: true, async run(s) {
    const ev = s.turn?.event, a = turnActor(s);
    if (!ev || ev.saved || !a) return false;
    if (ev.delta) await SYS.setStress(a, SYS.stressOf(a) + ev.delta);
    ev.saved = true;
    used(s, a.id).alt = true;
    await say({ title: `Особое событие: ${a.name}`, body: `${esc(ev.text || "Мастер провёл событие.")} Стресс ${R.sign(ev.delta)}.`, color: SYS.colorOf(a) });
  } },

  endTurn: { async run(s, d, user) {
    const t = s.turn, a = turnActor(s);
    if (!t) return false;
    if (!user.isGM && !ctl(s, user)) return false;
    if (t.vn) await SYS.vnEnd();
    if (a) { used(s, a.id).done = true; await say({ title: `Ход закончен: ${a.name}`, color: SYS.colorOf(a) }); }
    s.turn = null;
  } },

  nextPhase: { gm: true, async run(s, d, user) {
    if (s.turn) return tell(user, "Сначала закончи ход: слово ещё у игрока.");
    if (s.sleep) return false;
    if (s.phase === "night") { s.sleep = { amount: 20, res: {} }; return; }
    s.phase = PHASE_IDS[PHASE_IDS.indexOf(s.phase) + 1] ?? "morning";
    s.used = {}; s.ready = [];
    await say({ title: `${phaseOf(s.phase).name}, ${dayText(s)}`, color: phaseOf(s.phase).color });
  } },
  sleepAmount: { gm: true, run(s, d) { if (!s.sleep) return false; s.sleep.amount = [10, 20, 30].includes(Number(d.amount)) ? Number(d.amount) : 20; } },
  sleepRoll: { async run(s, d, user) {
    const a = SYS.actor(d.actorId);
    if (!s.sleep || !a || s.sleep.res[a.id] || !SYS.canControl(user, a)) return false;
    const nat = R.clamp(Math.trunc(Number(d.d) || 1), 1, 20);
    const r = R.sleepResult(nat, R.charValue(a, "Will"));
    /* стресс бывает ниже нуля (запас от хороших событий): сон его не обнуляет, а честно прибавляет или вычитает */
    const before = SYS.stressOf(a), after = before + r.sign * s.sleep.amount;
    if (after !== before) await SYS.setStress(a, after);
    s.sleep.res[a.id] = { ...r, delta: after - before };
    await say({ title: `Сон: ${a.name}`, body: `${r.label}. Стресс ${R.sign(after - before)}, теперь ${after}.`,
      color: r.kind === "nightmare" ? "#ff2d46" : r.kind === "good" ? "#5ef2b0" : "#8d8592", dice: [{ text: `${nat} + ${r.bonus} = ${r.total}`, kind: r.kind === "good" ? "ok" : r.kind === "nightmare" ? "fumble" : "" }] });
  } },
  newDay: { gm: true, async run(s) {
    if (!s.sleep) return false;
    s.day += 1; s.phase = "morning"; s.used = {}; s.ready = []; s.sleep = null;
    if (s.date) s.date = shiftDate(s.date, 1);
    await SYS.newDay(SYS.party(s));
    await say({ title: `Утро, ${dayText(s)}`, color: phaseOf("morning").color });
  } },

  scene: { run(s, d, user) {
    const scene = game.scenes.get(d.sceneId);
    if (!scene || !(user.isGM || ctl(s, user))) return false;
    scene.activate();
    return false;
  } }
};

/* Выполнить действие. Мастер исполняет сразу, игрок отправляет заявку активному ГМу. */
export function request(action, data = {}) {
  if (game.user.isGM) return run(action, data, game.user);
  if (!game.users.activeGM) { ui_.toast("В игре нет мастера: режим социалки ведёт ГМ.", true); return Promise.resolve(); }
  game.socket.emit(SOCKET, { kind: "request", action, data, userId: game.user.id });
  return Promise.resolve();
}
function run(action, data, user) {
  const a = A[action];
  if (!a || (a.gm && !user.isGM)) return Promise.resolve();
  return mutate((s) => a.run(s, data ?? {}, user));
}
export function listen() {
  game.socket.on(SOCKET, (msg) => {
    if (msg?.kind === "request") {
      if (!game.user.isActiveGM) return;
      const user = game.users.get(msg.userId);
      if (user) run(String(msg.action), msg.data, user);
    } else if (msg?.kind === "toast" && msg.to === game.user.id) ui_.toast(String(msg.text ?? ""), !!msg.bad);
  });
}

/* =========================================================================
   Заготовка: сцена «Город охотников» с точками и колодой из восьми НПС
   ========================================================================= */
export async function createCity() {
  if (!game.user.isGM) return null;
  const folder = game.folders.find((f) => f.type === "Actor" && f.name === CITY.folder) ?? await Folder.create({ name: CITY.folder, type: "Actor" });
  const ids = {};
  for (const n of CITY_NPCS) {
    let a = game.actors.find((x) => x.flags?.[NS]?.key === n.key);
    a ??= await Actor.create({
      name: n.name, type: SYS.NPC_TYPE, img: `${ASSETS}/chars/npc-${n.key}.webp`, folder: folder.id,
      system: { Knowledge: { value: n.knowledge } },
      flags: { [NS]: { key: n.key, role: n.role, race: n.race, tint: n.tint, doing: n.doing, about: n.about } }
    });
    ids[n.key] = a.id;
  }
  const points = CITY_POINTS.map((p) => ({ ...p, bgs: p.bgs.map((k) => BG_LIBRARY[k].src), deck: p.deck.map((k) => ids[k]).filter(Boolean), link: null }));
  /* В Foundry 14 фон сцены живёт на её уровне (Level). Если мир не принял такую запись, пробуем прежнюю. */
  const base = { name: CITY.name, width: CITY.size, height: CITY.size, padding: 0.1, grid: { type: 0 }, tokenVision: false, navigation: true, flags: { [NS]: { points } } };
  let scene = null;
  try { scene = await Scene.create({ ...base, levels: [{ name: CITY.name, background: { src: CITY.art, color: "#050507" } }] }); }
  catch (e) { console.warn(`${NS} | сцена с уровнем не создалась, пробую прежний формат фона`, e); }
  scene ??= await Scene.create({ ...base, background: { src: CITY.art }, backgroundColor: "#050507" });
  try {
    const level = scene?.levels?.contents?.[0] ?? scene?.firstLevel;
    if (level && !level.background?.src) await level.update({ "background.src": CITY.art, "background.color": "#050507" });
  } catch (e) { console.warn(`${NS} | фон сцены не выставлен, задай его вручную: ${CITY.art}`, e); }
  await scene?.view();
  return scene;
}
