/* Режим воздействия навыка/заклинания (поле system.DamageMode).
   damage        — урон по здоровью (защита цели, броня)
   heal          — лечение здоровья (без защиты)
   stress        — добавляет стресс цели (защита цели как при уроне, броня не режет)
   stress-relief — снимает стресс (без защиты, как лечение)
   Все потоки навыков и заклинаний (одна цель, спасбросок, массовый спасбросок, область, TokenHUD)
   берут режим и подписи отсюда, а стресс применяют через gmApplyStressImpact. */

export const IMPACT_MODES = ["damage", "heal", "stress", "stress-relief"];

export const IMPACT_MODE_OPTIONS = [
  { value: "damage", label: "Урон" },
  { value: "heal", label: "Лечение" },
  { value: "stress", label: "Стресс" },
  { value: "stress-relief", label: "Снятие стресса" }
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

/** Воздействие идёт в шкалу стресса, а не в здоровье */
export const isStressImpactMode = (mode) => {
  const m = normalizeImpactMode(mode);
  return m === "stress" || m === "stress-relief";
};

const WORDS = {
  damage: "урон",
  heal: "лечение",
  stress: "стресс",
  "stress-relief": "снятие стресса"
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
    default: return "Урон с учётом брони";
  }
}

/** Нужна ли вторая кнопка «сквозь броню» (только у урона) */
export const impactHasPierce = (mode) => normalizeImpactMode(mode) === "damage";

/** База воздействия из system предмета; полезное воздействие — со знаком минус, как было у лечения */
export function getBaseImpact(sys) {
  const amount = Math.max(0, Number(sys?.Damage ?? 0) || 0);
  const mode = normalizeImpactMode(sys?.DamageMode);
  return { amount, mode, signed: isHealLikeMode(mode) ? -amount : amount };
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
