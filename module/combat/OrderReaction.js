/**
 * Order | Реакция вне своего хода в окнах атаки: «Приговор» и «Наказание».
 *
 * Обычная атака берёт атакующего из выделенного токена, цель — из выбранной цели игрока и
 * списывает Основное или Бонусное. Реакции это не подходит: её запускает запрос
 * (combat/OrderOverwatch.js), когда ход чужой, а у ГМа выделен совсем другой токен.
 * Поэтому запрос передаёт в окно атаки описание реакции, а окно:
 *  - называется «Наказание: Молот» и сверху говорит, по кому и почему без оплаты;
 *  - не показывает выбор действия хода: реакция — действие Защиты;
 *  - берёт атакующего и цель из реакции, а не из выделения;
 *  - добавляет к броску помеху, если цель действует осторожно (только Приговор);
 *  - подписывает карточку атаки в чате.
 *
 * Описание реакции: { kind: "punish"|"sentence", label, attackerTokenId, targetId, targetName, dis }.
 * Его принимают окно ближней атаки (ui/OrderHotbar.js) и дальней (combat/OrderRange.js)
 * через game.Order.macros.useItem(uuid, { reaction }).
 */

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export const REACTION_LABEL = Object.freeze({ punish: "Наказание", sentence: "Приговор" });

/** Привести описание реакции к известному виду; мусор и пустое значение дают null. */
export function normalizeReaction(r) {
  if (!r || typeof r !== "object" || !REACTION_LABEL[r.kind]) return null;
  return {
    kind: r.kind,
    label: REACTION_LABEL[r.kind],
    attackerTokenId: r.attackerTokenId ? String(r.attackerTokenId) : null,
    targetId: r.targetId ? String(r.targetId) : null,
    targetName: String(r.targetName ?? ""),
    dis: !!r.dis
  };
}

/** «Оплата» реакции: поля выбора действия нет, списывать нечего. Тот же вид, что у preparePayment. */
export const REACTION_PAY = Object.freeze({
  active: false, html: "", plans: [],
  read: () => null,
  commit: async () => null,
  ticket: () => ({ plan: null, commit: async () => null })
});

/** Заголовок окна атаки. */
export const reactionTitle = (r, itemName) => `${r.label}: ${itemName}`;

/** Строка в начале окна атаки: что это за атака и почему она без оплаты. */
export function reactionBannerHTML(r) {
  if (!r) return "";
  return `<p class="notes order-reaction-banner"><strong>${esc(r.label)}</strong>${r.targetName ? ` по цели <strong>${esc(r.targetName)}</strong>` : ""}. `
    + `Это действие Защиты: Основное и Бонусное не тратятся.${r.dis ? " Цель действует осторожно: к броску добавится помеха. Своё преимущество её гасит." : ""}</p>`;
}

/** Атакующий и цель реакции на сцене. */
export function reactionTokens(r) {
  return {
    attacker: r?.attackerTokenId ? (canvas?.tokens?.get(r.attackerTokenId) ?? null) : null,
    defender: r?.targetId ? (canvas?.tokens?.get(r.targetId) ?? null) : null
  };
}

/**
 * Режим броска реакции. Осторожная цель добавляет помеху к тому, что выбрал игрок:
 * обычный бросок становится броском с помехой, преимущество и помеха гасят друг друга.
 * @param {object|null} r
 * @param {"normal"|"adv"|"dis"} mode  выбор игрока в окне атаки
 */
export function reactionRollMode(r, mode = "normal") {
  if (!r?.dis) return mode;
  return mode === "adv" ? "normal" : "dis";
}

/** Строка для карточки атаки в чате. */
export function reactionCardLine(r) {
  if (!r) return "";
  const tail = r.kind === "punish"
    ? " Попадание может прервать действие цели: решает ГМ."
    : (r.dis ? " Цель действует осторожно: бросок с помехой." : "");
  return `<p><strong>Реакция:</strong> ${esc(r.label)}, действие Защиты вне своего хода.${tail}</p>`;
}
