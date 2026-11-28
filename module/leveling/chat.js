/* =========================================================================
   Order | Прокачка: карточки чата.
   Одна карточка на тренировку (вместо трёх бросков), карточка нового уровня,
   заявки ГМу (Эволюция, «Другое улучшение») и отметка отката.
   У заявок и у карточки уровня есть кнопки ГМа: их видит только ГМ, игрок видит статус.
   Флаг сообщения: flags.Order.levelingCard = { type, actorUuid, itemId, level, status, … }.
   ========================================================================= */

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const sign = (n) => (n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : "+0");

export const CARD_FLAG = "levelingCard";

const STATUS_TEXT = {
  evo: {
    approved: "Одобрено: вариант появился в списке способностей.",
    declined: "Отклонено: игрок выберет обычное улучшение.",
    void: "Отменено откатом ГМа."
  },
  custom: {
    approved: "Одобрено: ГМ внесёт изменение в лист способности.",
    declined: "Отклонено: игрок выберет обычное улучшение.",
    void: "Отменено откатом ГМа."
  }
};

/* Значки характеристик — чёрные SVG: в тёмной карточке рисуем их маской цветом текста.
   Путь от корня сервера (getRoute): у ГМа и игроков может быть разный адрес хоста. */
function headPic(img) {
  const src = String(img ?? "");
  if (/\/characteristics\/[^/]+\.svg$/i.test(src)) {
    const url = foundry.utils?.getRoute ? foundry.utils.getRoute(src) : `/${src.replace(/^\//, "")}`;
    return `<span class="lvx-cm-ic" style="--m:url('${esc(url)}')" aria-hidden="true"></span>`;
  }
  return `<img src="${esc(src)}" alt="">`;
}

function head(d) {
  return `<header class="lvx-cm-head">${headPic(d.img)}<div><strong>${esc(d.name)}</strong><span>${esc(d.sub ?? "")}</span></div></header>`;
}

export function trainingCardHtml(d) {
  const dice = d.rolls.map((r) => `<span class="lvx-cm-die ${r.cls}" title="${r.nat} ${sign(d.bonus)} = ${r.total}">${r.nat}</span>`).join("");
  const isChar = d.kind === "char";
  const tail = isChar
    ? (d.up ? `· значение <b>${sign(d.value)}</b>` : `· ${d.filled} из ${d.need}`)
    : (d.up ? `· уровень <b>${d.level}</b>` : d.max ? "· максимальный уровень" : `· ${d.filled} из ${d.need}`);
  const outcome = d.aborted
    ? "Тренировка сорвана, очки не начислены."
    : `<b>${d.net > 0 ? "+" : d.net < 0 ? "−" : ""}${Math.abs(d.net)} О.О.</b> ${tail}`;
  const bar = d.up || d.aborted || d.max || !d.need ? "" : `<div class="lvx-cm-bar"><i style="--p:${Math.min(1, d.filled / d.need).toFixed(3)}"></i></div>`;
  const teach = d.teach
    ? (d.teach.none
      ? `<p class="lvx-cm-note">Без учителя: ГМ решил, что учить некому.</p>`
      : `<p class="lvx-cm-note">Учитель${d.teach.name ? ` ${esc(d.teach.name)}` : ""}: ${sign(d.teach.bonus)} к кубикам${d.teach.extra ? `, +${d.teach.extra} О.О.` : ""}</p>`)
    : "";
  const sub = isChar
    ? `Тренировка характеристики · бонус ${sign(d.bonus)}${d.mod ? ` (условия ${sign(d.mod)})` : ""} · сложность ${d.dc}`
    : `Тренировка · ${d.char} ${sign(d.bonus)}${d.mod ? ` (условия ${sign(d.mod)})` : ""} · сложность ${d.dc}`;
  return `<div class="lvx-cm lvx-cm--training${isChar ? " lvx-cm--char" : ""}">
    ${head({ ...d, sub })}
    <div class="lvx-cm-dice">${dice}</div>
    <p>${outcome}${d.overLimit ? ` <span class="lvx-cm-tag is-gold">сверх лимита дня</span>` : ""}</p>
    ${teach}
    ${bar}
  </div>`;
}

function pickLine(p) {
  if (p.key === "custom") return `<p>Другое: заявка ГМу</p>`;
  return `<p>${esc(p.label)}${p.times > 1 ? " (дважды)" : ""}: ${esc(p.from)} → <b>${esc(p.to)}</b></p>`;
}

export function levelCardHtml(d) {
  const title = d.replacing ? "Замена отклонённой заявки" : "Новый уровень";
  const reverted = d.status === "void";
  return `<div class="lvx-cm lvx-cm--level${reverted ? " is-void" : ""}">
    ${head({ ...d, sub: d.source ? `Источник: ${d.source}` : "" })}
    <p>${title}: <b>${d.level}</b>${d.evo ? ` <span class="lvx-cm-tag is-gold">Эволюция</span>` : ""}</p>
    ${d.picks.map(pickLine).join("")}
    ${d.synced?.length ? `<p class="lvx-cm-note">То же улучшение у версий: ${d.synced.map(esc).join(", ")}</p>` : ""}
    ${d.skipped?.length ? `<p class="lvx-cm-note">Не подошло версиям: ${d.skipped.map(esc).join("; ")}</p>` : ""}
    ${reverted ? `<p class="lvx-cm-wait">ГМ откатил этот выбор.</p>`
      : `<div class="lvx-cm-actions" data-lvx-gm><button type="button" class="lvx-cm-btn" data-lvx-act="revert" title="Вернуть значения и дать игроку выбрать заново">Откатить</button></div>`}
  </div>`;
}

export function requestCardHtml(d) {
  const isEvo = d.type === "evo";
  const title = isEvo ? `Заявка на Эволюцию «${esc(d.evoName)}»` : "Заявка на улучшение";
  const text = isEvo ? d.evoText : d.text;
  let tail;
  if (d.status === "pending") {
    tail = `<div class="lvx-cm-actions" data-lvx-gm>
        <button type="button" class="lvx-cm-btn is-accent" data-lvx-act="approve">Одобрить</button>
        <button type="button" class="lvx-cm-btn" data-lvx-act="decline">Отклонить</button>
      </div>
      <p class="lvx-cm-wait" data-lvx-player>Ждёт решения ГМа.</p>`;
  } else {
    tail = `<p class="lvx-cm-wait is-${esc(d.status)}">${esc(STATUS_TEXT[d.type]?.[d.status] ?? "")}</p>`;
  }
  return `<div class="lvx-cm lvx-cm--${isEvo ? "evo" : "custom"}">
    ${head({ ...d, sub: d.actorName ?? "" })}
    <p class="lvx-cm-title">${title}<span class="lvx-cm-tag is-gold">ур. ${d.level}</span></p>
    <p>${esc(text)}</p>
    ${tail}
  </div>`;
}

export function revertCardHtml(d) {
  return `<div class="lvx-cm lvx-cm--revert">
    ${head({ ...d, sub: d.actorName ?? "" })}
    <p>ГМ откатил выбор уровня <b>${d.level}</b>. Игрок выберет заново.</p>
  </div>`;
}

/* ---------- учитель ---------- */
const TIER_TEXT = {
  0: "Ни одного успеха: учитель не помог, тренировка обычная.",
  1: "1 успех: небольшой бонус к кубикам тренировки.",
  2: "2 успеха: бонус к кубикам и 1 доп. О.О.",
  3: "3 успеха: хороший бонус, 1 доп. О.О. и 1 О.О. в смежное дело."
};

/* Карточка ГМа (видит только ГМ). Бонус учителя живёт только здесь. */
export function teachCardHtml(d) {
  const sub = `${esc(d.what)} «${esc(d.name)}» · сложность ${d.dc}`;
  const title = `<p class="lvx-cm-title">Учитель для ${esc(d.actorName)}</p>`;
  if (d.status === "pending") {
    const t = d.teacher;
    return `<div class="lvx-cm lvx-cm--teach" data-lvx-gm>
      ${head({ ...d, img: d.img, name: d.name, sub })}
      ${title}
      ${d.needsTeacher ? `<p class="lvx-cm-note is-warn">Выше 10 без учителя характеристика не тренируется.</p>` : ""}
      <div class="lvx-cm-drop ${t ? "has-teacher" : ""}" data-lvx-drop tabindex="0" aria-label="Перетащи сюда персонажа-учителя">
        ${t ? `<img src="${esc(t.img)}" alt=""><span><b>${esc(t.name)}</b><small>Знания ${sign(t.know)}</small></span>
          <button type="button" class="lvx-cm-x" data-lvx-act="teach-clear" aria-label="Убрать учителя"><svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" focusable="false"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11" fill="none" stroke="currentColor" stroke-width="2"/></svg></button>`
        : `<span class="lvx-cm-drop-hint">Перетащи сюда учителя из списка актёров</span>`}
      </div>
      <label class="lvx-cm-field"><span>Бонус учителя к броску<small>обычно Знания; игроки его не увидят</small></span>
        <input type="number" step="1" data-lvx-f="bonus" value="${Number(d.bonus) || 0}"></label>
      <div class="lvx-cm-actions">
        <button type="button" class="lvx-cm-btn is-accent" data-lvx-act="teach-roll">Бросить 3d20 за учителя</button>
        <button type="button" class="lvx-cm-btn" data-lvx-act="teach-none">Учителя нет</button>
      </div>
    </div>`;
  }
  if (d.status === "rolled") {
    const r = d.result ?? {};
    const dice = (r.rolls ?? []).map((x) => `<span class="lvx-cm-die ${x.crit ? "is-crit" : x.one ? "is-fail" : x.ok ? "is-ok" : ""}" title="${x.nat} ${sign(d.bonus)} = ${x.total}">${x.nat}<small>${x.total}</small></span>`).join("");
    const adj = r.adjacent
      ? (d.adjacentDone
        ? `<p class="lvx-cm-note">Смежное О.О.: ${esc(d.adjacentDone)}.</p>`
        : `<div class="lvx-cm-adj"><label class="lvx-cm-field"><span>Смежное О.О. (3 успеха)</span><select data-lvx-f="adjacent"></select></label>
            <button type="button" class="lvx-cm-btn is-accent" data-lvx-act="teach-adjacent">Начислить</button></div>`)
      : "";
    return `<div class="lvx-cm lvx-cm--teach" data-lvx-gm>
      ${head({ ...d, sub })}
      ${title}
      <p>${esc(d.teacher?.name ?? "Учитель")}: бонус ${sign(d.bonus)} против сложности ${d.dc}</p>
      <div class="lvx-cm-dice">${dice}</div>
      <p><b>${r.successes ?? 0}</b> из 3 · ученику ${sign(r.diceBonus ?? 0)} к кубикам${r.extraPoints ? `, +${r.extraPoints} О.О.` : ""}</p>
      ${d.teacherGain ? `<p class="lvx-cm-note">Крит учителя: +${d.teacherGain.points} О.О. в Знания ${esc(d.teacher?.name ?? "")}${d.teacherGain.up ? ` (теперь ${sign(d.teacherGain.value)})` : ""}.</p>` : ""}
      ${adj}
      <p class="lvx-cm-note">Пока учитель учит, он сам тренируется с помехой.</p>
    </div>`;
  }
  const end = d.status === "none" ? "Учителя нет: тренировка по обычным правилам." : "Запрос снят: игрок отменил его или уже потренировался.";
  return `<div class="lvx-cm lvx-cm--teach is-void" data-lvx-gm>
    ${head({ ...d, sub })}
    ${title}
    <p class="lvx-cm-wait">${end}</p>
  </div>`;
}

/* Карточка для всех: кубики учителя без его бонуса */
export function teachResultCardHtml(d) {
  const dice = (d.dice ?? []).map((x) => `<span class="lvx-cm-die ${x.cls}">${x.nat}</span>`).join("");
  const gets = [`${sign(d.diceBonus)} к кубикам`];
  if (d.extraPoints) gets.push(`+${d.extraPoints} О.О.`);
  if (d.adjacent) gets.push("1 О.О. в смежное дело (выберет ГМ)");
  return `<div class="lvx-cm lvx-cm--teach-result">
    ${head({ ...d, name: d.teacherName ? `Учитель: ${d.teacherName}` : "Учитель", sub: `${d.what} «${d.name}»` })}
    <div class="lvx-cm-dice">${dice}</div>
    <p><b>${d.successes}</b> из 3 · ${esc(TIER_TEXT[d.tier] ?? "")}</p>
    ${d.tier ? `<p>Ученику: <b>${gets.map(esc).join(", ")}</b></p>` : ""}
    ${d.crits ? `<p class="lvx-cm-note">Крит учителя: +1 О.О. ученику и учителю (в Знания).</p>` : ""}
  </div>`;
}

export function cardHtml(flag) {
  switch (flag?.type) {
    case "training": return trainingCardHtml(flag);
    case "level": return levelCardHtml(flag);
    case "evo":
    case "custom": return requestCardHtml(flag);
    case "revert": return revertCardHtml(flag);
    case "teach": return teachCardHtml(flag);
    case "teach-result": return teachResultCardHtml(flag);
    default: return "";
  }
}

/* Создать карточку. data попадает во флаг целиком: по нему же карточка перерисовывается после решения ГМа. */
export async function postCard(actor, data, { rolls = [], whisperGM = false } = {}) {
  const flag = { ...data, actorUuid: actor.uuid, actorName: actor.name };
  const msg = {
    speaker: ChatMessage.getSpeaker({ actor }),
    content: cardHtml(flag),
    flags: { Order: { [CARD_FLAG]: flag } }
  };
  if (rolls.length) {
    msg.rolls = rolls;
    msg.sound = CONFIG.sounds?.dice;
  }
  if (whisperGM) msg.whisper = ChatMessage.getWhisperRecipients("GM").map((u) => u.id);
  try {
    return await ChatMessage.create(msg);
  } catch (err) {
    console.error("Order | Leveling | не удалось создать карточку чата", err);
    return null;
  }
}

/* ГМ поменял статус: перерисовать карточку из флага */
export async function setCardStatus(message, status, extra = {}) {
  const flag = message?.flags?.Order?.[CARD_FLAG];
  if (!flag) return;
  const next = { ...flag, ...extra, status };
  try {
    await message.update({ content: cardHtml(next), [`flags.Order.${CARD_FLAG}`]: next });
  } catch (err) {
    console.error("Order | Leveling | не удалось обновить карточку", err);
  }
}
