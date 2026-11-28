/* Режим воздействия навыка/заклинания (поле system.DamageMode).
   damage        — урон по здоровью (защита цели, броня)
   heal          — лечение здоровья (без защиты)
   stress        — добавляет стресс цели (защита цели как при уроне, броня не режет)
   stress-relief — снимает стресс (без защиты, как лечение)
   durability    — уменьшение прочности экипированных предметов цели (защита цели как при уроне;
                   в чате кнопка открывает окно выбора предметов, здоровье не трогается)
   Кроме основного режима у навыка/заклинания может быть список system.ExtraImpacts —
   дополнительные воздействия { mode, amount }, которые срабатывают при том же попадании
   (например урон + уменьшение прочности). См. getExtraImpacts и mechanics/OrderExtraImpacts.js.
   Все потоки навыков и заклинаний (одна цель, спасбросок, массовый спасбросок, область, TokenHUD)
   берут режим и подписи отсюда, а стресс применяют через gmApplyStressImpact. */

export const IMPACT_MODES = ["damage", "heal", "stress", "stress-relief", "durability"];

export const IMPACT_MODE_OPTIONS = [
  { value: "damage", label: "Урон" },
  { value: "heal", label: "Лечение" },
  { value: "stress", label: "Стресс" },
  { value: "stress-relief", label: "Снятие стресса" },
  { value: "durability", label: "Уменьшение прочности" }
];

export function normalizeImpactMode(raw) {
  const v = String(raw || "damage").trim().toLowerCase();
  return IMPACT_MODES.includes(v) ? v : "damage";
}

/** Полезное воздействие: защита цели не нужна (лечение, снятие стресса) */
export const isHealLikeMode = (mode) => {
  const m = normalizeImpactMode(mode);
  return m === "heal" || m === "stress-relief";
};

/** Воздействие снимает прочность предметов, а не здоровье */
export const isDurabilityImpactMode = (mode) => normalizeImpactMode(mode) === "durability";

/** Воздействие идёт в шкалу стресса, а не в здоровье */
export const isStressImpactMode = (mode) => {
  const m = normalizeImpactMode(mode);
  return m === "stress" || m === "stress-relief";
};

const WORDS = {
  damage: "урон",
  heal: "лечение",
  stress: "стресс",
  "stress-relief": "снятие стресса",
  durability: "уменьшение прочности"
};

/** «урон» / «лечение» / «стресс» / «снятие стресса» */
export const impactWord = (mode) => WORDS[normalizeImpactMode(mode)];
/** То же с заглавной буквы */
export const impactWordCap = (mode) => {
  const w = impactWord(mode);
  return w.charAt(0).toUpperCase() + w.slice(1);
};

/** Подпись кнопки применения в чате (для урона — «с учётом брони») */
export function impactApplyLabel(mode) {
  switch (normalizeImpactMode(mode)) {
    case "heal": return "Применить лечение";
    case "stress": return "Применить стресс";
    case "stress-relief": return "Снять стресс";
    case "durability": return "Потерять прочность";
    default: return "Урон с учётом брони";
  }
}

/** Нужна ли вторая кнопка «сквозь броню» (только у урона) */
export const impactHasPierce = (mode) => normalizeImpactMode(mode) === "damage";

/** База воздействия из system предмета; полезное воздействие — со знаком минус, как было у лечения.
    У «Уменьшения прочности» здоровье не меняется, поэтому signed = 0: величина уходит в getExtraImpacts. */
export function getBaseImpact(sys) {
  const amount = Math.max(0, Number(sys?.Damage ?? 0) || 0);
  const mode = normalizeImpactMode(sys?.DamageMode);
  if (mode === "durability") return { amount, mode, signed: 0 };
  return { amount, mode, signed: isHealLikeMode(mode) ? -amount : amount };
}

/* ------------------------- Дополнительные воздействия ------------------------- */

/** Значки и короткие подписи режимов (Font Awesome 6) */
export const IMPACT_ICONS = {
  damage: "fa-burst",
  heal: "fa-heart-pulse",
  stress: "fa-brain",
  "stress-relief": "fa-spa",
  durability: "fa-hammer"
};

/**
 * Список system.ExtraImpacts → [{ mode, amount }].
 * Foundry может хранить массив как объект {0:…,1:…} — принимаем оба вида.
 * keepEmpty: оставить строки с нулём (для редактора листа), иначе только amount > 0.
 */
export function normalizeExtraImpacts(raw, { keepEmpty = false } = {}) {
  let list = [];
  if (Array.isArray(raw)) list = raw;
  else if (raw && typeof raw === "object") {
    list = Object.keys(raw).filter((k) => /^\d+$/.test(k)).sort((a, b) => Number(a) - Number(b)).map((k) => raw[k]);
  }
  const out = [];
  for (const e of list) {
    if (!e || typeof e !== "object") continue;
    const mode = normalizeImpactMode(e.mode);
    const amount = Math.max(0, Math.round(Number(e.amount ?? 0) || 0));
    if (!keepEmpty && amount <= 0) continue;
    out.push({ mode, amount });
  }
  return out;
}

/**
 * Все воздействия, которые идут ОТДЕЛЬНО от основного урона/лечения:
 * основной режим «Уменьшение прочности» (величина = system.Damage) и строки system.ExtraImpacts.
 */
export function getExtraImpacts(sys) {
  const out = [];
  if (normalizeImpactMode(sys?.DamageMode) === "durability") {
    const amount = Math.max(0, Math.round(Number(sys?.Damage ?? 0) || 0));
    if (amount > 0) out.push({ mode: "durability", amount, primary: true });
  }
  out.push(...normalizeExtraImpacts(sys?.ExtraImpacts));
  return out;
}

/** Данные для редактора на листе навыка/заклинания (templates/partials/extra-impacts.hbs) */
export function buildExtraImpactsView(sys) {
  const rows = normalizeExtraImpacts(sys?.ExtraImpacts, { keepEmpty: true }).map((e, index) => ({
    index,
    mode: e.mode,
    amount: e.amount,
    icon: IMPACT_ICONS[e.mode] ?? "fa-burst",
    options: IMPACT_MODE_OPTIONS.map((o) => ({ ...o, selected: o.value === e.mode }))
  }));
  return { rows, primaryDurability: normalizeImpactMode(sys?.DamageMode) === "durability" };
}

/** «Уменьшение прочности 2», «Стресс 3» */
export function describeImpact(e) {
  return `${impactWordCap(e?.mode)} ${Math.max(0, Number(e?.amount) || 0)}`;
}

/** Записать стресс актору. Возвращает { before, after, delta } (delta со знаком) */
export async function applyStressToActor(actor, amount, mode) {
  const st = actor?.system?.Stress;
  if (!actor || !st) return { before: 0, after: 0, delta: 0 };
  const before = Number(st.value ?? 0) || 0;
  const max = Number(st.max ?? 0) || 0;
  const v = Math.max(0, Math.abs(Number(amount) || 0));
  let after = normalizeImpactMode(mode) === "stress-relief" ? before - v : before + v;
  after = Math.max(0, max > 0 ? Math.min(max, after) : after);
  if (after !== before) await actor.update({ "system.Stress.value": after });
  return { before, after, delta: after - before };
}

export function showStressText(token, delta) {
  const d = Number(delta) || 0;
  if (!d || !token?.center || typeof canvas?.interface?.createScrollingText !== "function") return;
  canvas.interface.createScrollingText(token.center, `${d > 0 ? "+" : "−"}${Math.abs(d)} стресс`, {
    fontSize: 30,
    fill: d > 0 ? "#b48cff" : "#7fd8ff",
    stroke: "#000000",
    strokeThickness: 4,
    jitter: 0.5
  });
}

/**
 * Применить стресс / снятие стресса к цели (вызывать на стороне GM).
 * amount — итоговое значение (уже с критом / половиной), броня не учитывается.
 */
export async function gmApplyStressImpact({ token, actor, amount, mode, nat20 = false, postChat = true } = {}) {
  actor = actor ?? token?.actor;
  if (!actor) return { delta: 0 };
  const res = await applyStressToActor(actor, amount, mode);
  showStressText(token, res.delta);
  const isNpc = String(actor?.type ?? "").trim().toLowerCase() === "npc";
  if (postChat && !isNpc) {
    const name = token?.name ?? actor.name;
    const relief = normalizeImpactMode(mode) === "stress-relief";
    const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    await ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ actor }),
      content: `<p><strong>${esc(name)}</strong> ${relief ? "снимает стресс" : "получает стресс"}: <strong>${Math.abs(res.delta)}</strong>${nat20 ? " <strong>(КРИТ ×2)</strong>" : ""} (стресс ${res.after}/${Number(actor.system?.Stress?.max ?? 0) || 0}).</p>`,
      style: CONST.CHAT_MESSAGE_STYLES.OTHER
    });
  }
  return res;
}
