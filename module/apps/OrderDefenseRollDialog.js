
import {
  activateCoverControl,
  applyCoverRollMode,
  buildCoverControlHtml,
  evaluateDefenseCover,
  readCoverChoice
} from "../combat/OrderCover.js";

/* === Совместимость с Foundry VTT v13/v14 (миграция системы с v11) === */
const Dialog = foundry.appv1?.api?.Dialog ?? globalThis.Dialog;

function normalizeRollMode(mode) {
  const raw = String(mode ?? "normal").trim().toLowerCase();
  if (raw === "adv") return "adv";
  if (raw === "dis") return "dis";
  return "normal";
}

function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

export function getDefenseD20Formula(mode = "normal") {
  const rollMode = normalizeRollMode(mode);
  if (rollMode === "adv") return "2d20kh1";
  if (rollMode === "dis") return "2d20kl1";
  return "1d20";
}

/**
 * Диалог защитного броска.
 * @param {object} [options.cover]  Укрытие: { defender, attacker, attack: "ranged"|"melee"|"area" }.
 *   Без него строки «Укрытие» нет (спасброски).
 * @returns {Promise<null|{rollMode, manualModifier, characteristic, cover, coverBonus}>}
 *   rollMode уже учитывает надёжное укрытие; coverBonus (ненадёжное) прибавляется к броску отдельно.
 */
export async function promptDefenseRollSetup({
  title = "Настройка защитного броска",
  defaultRollMode = "normal",
  defaultManualModifier = 0,
  characteristics = [],
  defaultCharacteristic = "",
  cover = null
} = {}) {
  let coverEval = null;
  if (cover?.defender) {
    try {
      coverEval = evaluateDefenseCover(cover);
    } catch (err) {
      console.warn("Order | cover: не удалось проверить укрытие", err);
    }
  }
  const coverControlHtml = buildCoverControlHtml(coverEval);

  const initialManual = Number(defaultManualModifier ?? 0) || 0;
  const characteristicOptions = Array.isArray(characteristics)
    ? Array.from(new Set(characteristics.map((v) => String(v || "").trim()).filter(Boolean)))
    : [];
  const resolvedCharacteristic = characteristicOptions.includes(String(defaultCharacteristic || "").trim())
    ? String(defaultCharacteristic || "").trim()
    : (characteristicOptions[0] ?? "");
  const hasCharacteristicChoice = characteristicOptions.length > 1;

  const characteristicControlHtml = hasCharacteristicChoice
    ? `
      <div class="form-group">
        <label>Характеристика:</label>
        <select id="order-defense-characteristic">
          ${characteristicOptions
        .map((key) => {
          const selected = key === resolvedCharacteristic ? " selected" : "";
          const localized = escapeHtml(game.i18n.localize(key));
          return `<option value="${escapeHtml(key)}"${selected}>${localized}</option>`;
        })
        .join("")}
        </select>
      </div>
    `
    : (characteristicOptions.length === 1
      ? `
      <div class="form-group">
        <label>Характеристика:</label>
        <div>${escapeHtml(game.i18n.localize(characteristicOptions[0]))}</div>
      </div>
    `
      : "");

  return await new Promise((resolve) => {
    let resolved = false;
    const done = (value) => {
      if (resolved) return;
      resolved = true;
      resolve(value);
    };

    const submit = (html, rollMode) => {
      const manualModifier = Number(html.find("#order-defense-manual-mod").val() ?? 0) || 0;
      const selectedCharacteristic = hasCharacteristicChoice
        ? String(html.find("#order-defense-characteristic").val() || resolvedCharacteristic || "").trim()
        : resolvedCharacteristic;
      const chosenCover = readCoverChoice(html, coverEval);
      done({
        rollMode: applyCoverRollMode(normalizeRollMode(rollMode), chosenCover),
        manualModifier,
        characteristic: selectedCharacteristic,
        cover: chosenCover,
        coverBonus: chosenCover?.type === "unreliable" ? chosenCover.value : 0
      });
    };

    new Dialog({
      title,
      content: `
        <form class="order-defense-roll-setup">
          <div class="form-group">
            <label>Ручной модификатор:</label>
            <input type="number" id="order-defense-manual-mod" value="${initialManual}" />
          </div>
          ${characteristicControlHtml}
          ${coverControlHtml}
        </form>
      `,
      buttons: {
        normal: {
          label: "Обычный",
          callback: (html) => submit(html, "normal")
        },
        adv: {
          label: "Преимущество",
          callback: (html) => submit(html, "adv")
        },
        dis: {
          label: "Помеха",
          callback: (html) => submit(html, "dis")
        }
      },
      default: normalizeRollMode(defaultRollMode),
      render: (html) => activateCoverControl(html, coverEval),
      close: () => done(null)
    }).render(true);
  });
}
