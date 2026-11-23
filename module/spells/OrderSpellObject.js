/**
 * Order | Заклинание «создать объект / зону».
 * Постоянный шаблон на сцене с длительностью в раундах. Удаление — через GM (spellBus,
 * DELETE_SPELL_ZONE); истечение по хукам боя.
 */
import { registerGMHandler, sendToGM } from "../core/socket.js";
import { isNaturalTwenty, isNaturalOne, critFailTagHtml } from "../core/dice.js";
import { placeTemplateInteractively, deleteTemplates, findTemplates, defaultRayWidth } from "../combat/OrderTemplateUtils.js";

const FLAG_SCOPE = "Order";
const FLAG_ZONE = "spellZone";

/* ------------------------------- Public API ------------------------------- */

export function registerOrderSpellZoneHandlers() {
    $(document)
        .off("click.order-spell-zone-delete")
        .on("click.order-spell-zone-delete", ".order-spell-zone-delete", onDeleteZoneClick);
    console.log("OrderSpellZones | Handlers registered");
}

export function registerOrderSpellZoneBus() {
    // Запросы игроков приходят через module/core/socket.js: веб-сокет, запасной путь — скрытое
    // сообщение в чат. Исполняет один активный GM. Чужие payload.type handleGMRequest игнорирует.
    registerGMHandler("spellBus", (payload) => handleGMRequest(payload));
}

export function registerOrderSpellZoneExpiryHooks() {
    Hooks.on("updateCombat", async (combat, changed) => {
        try {
            if (!game.user.isGM) return;
            if (!combat?.started) return;
            if (changed.round === undefined && changed.turn === undefined && changed.active === undefined) return;
            await cleanupExpiredZones(combat);
        } catch (e) {
            console.error("OrderSpellZones | updateCombat cleanup error", e);
        }
    });

    Hooks.on("deleteCombat", async (combat) => {
        try {
            if (!game.user.isGM) return;
            await cleanupCombatZones(combat);
        } catch (e) {
            console.error("OrderSpellZones | deleteCombat cleanup error", e);
        }
    });

    console.log("OrderSpellZones | Expiry hooks registered");
}

/**
 * DeliveryType: "create-object"
 * Creates a visual MeasuredTemplate on the scene, linked to the spell, with optional duration in rounds.
 */
export async function startSpellCreateObjectWorkflow({ casterActor, casterToken, spellItem, castRoll, pipelineMode = false }) {
    const s = getSystem(spellItem);
    const delivery = String(s.DeliveryType || "utility");
    if (!pipelineMode && delivery !== "create-object") return;

    if (!canvas?.ready) {
        ui.notifications.warn("Сцена не готова.");
        return;
    }

    const size = Number(s.AreaSize ?? 0) || 0;
    if (!size) {
        ui.notifications.warn("Для create-object нужно задать AreaSize.");
        return;
    }

    const durationRounds = parseDurationRounds(s.Duration);

    // привязка к бою (если есть и он на этой сцене)
    const combat = game.combat?.started ? game.combat : null;
    const inSameScene = combat && (combat.scene?.id === canvas.scene.id || combat.scene === canvas.scene);
    const startRound = inSameScene ? Number(combat.round ?? 0) || 0 : null;
    const expiresRound = (inSameScene && durationRounds > 0) ? (startRound + durationRounds) : null;
    const combatId = inSameScene ? combat.id : null;

    // Флаги зоны кладём в шаблон до создания (чтобы чистка работала даже без чат-сообщения).
    // Дописать их потом через updateEmbeddedDocuments("MeasuredTemplate") в v14 нельзя: ядро
    // такие обновления пропускает.
    const templateData = buildTemplateDataFromSpell({ casterToken, spellItem });
    foundry.utils.setProperty(templateData, `flags.${FLAG_SCOPE}.zone`, {
        casterActorId: casterActor?.id ?? null,
        casterTokenId: casterToken?.id ?? null,
        spellId: spellItem?.id ?? null,
        spellName: spellItem?.name ?? "Spell",
        durationRounds,
        combatId,
        startRound,
        expiresRound,
        deleteOnExpiry: true
    });
    const placed = await placeTemplateInteractively(templateData);
    if (!placed) return;

    const docId = placed.id;

    const nat20 = isNaturalTwenty(castRoll);
    const nat1 = isNaturalOne(castRoll);
    const durationText = durationRounds > 0 ? `${durationRounds} раунд(ов)` : "—";
    const expiryText = (expiresRound !== null) ? ` (исчезнет на раунде ${expiresRound})` : "";

    const content = `
    <div class="order-spell-zone-card">
      <div style="display:flex; gap:8px; align-items:center;">
        <img src="${spellItem?.img ?? ""}" width="50" height="50" style="object-fit:cover;">
        <h3 style="margin:0;">${escapeHtml(spellItem?.name ?? "Zone")} (Область)</h3>
      </div>

      <p><strong>Кастер:</strong> ${escapeHtml(casterToken?.name ?? casterActor?.name ?? "—")}</p>
      <p><strong>Длительность:</strong> ${escapeHtml(durationText)}${escapeHtml(expiryText)}</p>
      <p><strong>Результат каста:</strong> ${Number(castRoll?.total ?? 0) || 0}${nat20 ? ` <span style="color:#c00;font-weight:700;">[КРИТ]</span>` : ""}${nat1 ? critFailTagHtml() : ""}</p>

      <hr/>
        <button class="order-spell-zone-delete">Удалить область</button>
    </div>
  `;

    const ctx = {
        casterActorId: casterActor?.id ?? null,
        casterTokenId: casterToken?.id ?? null,
        spellId: spellItem?.id ?? null,
        templateId: docId,
        durationRounds,
        combatId,
        startRound,
        expiresRound
    };

    await ChatMessage.create({
        speaker: ChatMessage.getSpeaker({ actor: casterActor, token: casterToken }),
        content,
        style: CONST.CHAT_MESSAGE_STYLES.OTHER,
        flags: { [FLAG_SCOPE]: { [FLAG_ZONE]: ctx } }
    });
}

/* ------------------------------- UI handlers ------------------------------ */

async function onDeleteZoneClick(event) {
    event.preventDefault();

    const messageId = event.currentTarget?.closest?.(".message")?.dataset?.messageId;
    if (!messageId) return;

    const message = game.messages.get(messageId);
    const ctx = message?.getFlag(FLAG_SCOPE, FLAG_ZONE);
    if (!ctx) return;

    const casterActor = game.actors.get(ctx.casterActorId);
    if (!(game.user.isGM || casterActor?.isOwner)) {
        return ui.notifications.warn("Удалить область может GM или владелец кастера.");
    }

    await emitToGM({
        type: "DELETE_SPELL_ZONE",
        messageId
    });
}

/* -------------------------------- GM BUS ---------------------------------- */

/** Запрос на исполнение GM. Если я GM — исполняю сразу, иначе отправляю (см. module/core/socket.js). */
async function emitToGM(payload) {
    if (game.user.isGM) return handleGMRequest(payload);
    const sent = await sendToGM("spellBus", payload);
    if (!sent) ui.notifications.error("Не найден GM для отправки запроса.");
}

async function handleGMRequest(payload) {
    const type = payload?.type;
    if (!type) return;

    if (type === "DELETE_SPELL_ZONE") return gmDeleteZone(payload);

}

/* ------------------------------- GM actions -------------------------------- */

async function gmDeleteZone({ messageId }) {
    const message = game.messages.get(messageId);
    const ctx = message?.getFlag(FLAG_SCOPE, FLAG_ZONE);
    if (!ctx) return;

    if (ctx.deleted) return;

    const scene = canvas?.scene;
    if (!scene) return;

    const templateId = ctx.templateId;
    if (templateId) {
        try {
            await deleteTemplates([templateId], scene);
        } catch (e) {
            console.warn("OrderSpellZones | Failed to delete template", e);
        }
    }

    await message.update({ [`flags.${FLAG_SCOPE}.${FLAG_ZONE}.deleted`]: true });
}

/* ------------------------------- Expiry ----------------------------------- */

async function cleanupExpiredZones(combat) {
    const scene = combat.scene ?? game.scenes.get(combat.sceneId) ?? canvas.scene;
    if (!scene) return;

    const round = Number(combat.round ?? 0) || 0;
    const templates = findTemplates((flags) => !!flags.zone, scene);

    const expired = templates.filter(t => {
        const f = t.flags?.[FLAG_SCOPE]?.zone;
        if (!f) return false;
        if (!f.deleteOnExpiry) return false;
        if (!f.durationRounds || f.durationRounds <= 0) return false;
        if (f.combatId && f.combatId !== combat.id) return false;

        const exp = Number(f.expiresRound ?? null);
        if (exp === null || Number.isNaN(exp)) return false;
        return round >= exp;
    });

    if (!expired.length) return;
    await deleteTemplates(expired.map(t => t.id), scene);
}

async function cleanupCombatZones(combat) {
    const scene = combat.scene ?? game.scenes.get(combat.sceneId) ?? canvas.scene;
    if (!scene) return;

    const templates = findTemplates((flags) => !!flags.zone, scene);
    const toDelete = templates.filter(t => {
        const f = t.flags?.[FLAG_SCOPE]?.zone;
        if (!f) return false;
        if (!f.deleteOnExpiry) return false;
        return f.combatId === combat.id;
    });

    if (!toDelete.length) return;
    await deleteTemplates(toDelete.map(t => t.id), scene);
}

/* ------------------------------- Placement -------------------------------- */

function buildTemplateDataFromSpell({ casterToken, spellItem }) {
    const s = getSystem(spellItem);

    const t = mapShape(String(s.AreaShape || "circle"));
    const distance = Number(s.AreaSize ?? 0) || 0;

    const angle = Number(s.AreaAngle ?? 90) || 90;
    const width = (Number(s.AreaWidth ?? 0) || 0) > 0 ? Number(s.AreaWidth) : defaultRayWidth();

    const center = casterToken?.center ?? { x: 0, y: 0 };

    return {
        t,
        user: game.user.id,
        x: center.x,
        y: center.y,
        direction: 0,
        distance,
        angle,
        width,
        fillColor: (String(s.AreaColor || "").trim() || game.user.color),
        flags: { [FLAG_SCOPE]: { fromSpell: spellItem.id } }
    };
}

function mapShape(shape) {
    if (shape === "circle") return "circle";
    if (shape === "cone") return "cone";
    if (shape === "ray") return "ray";
    if (shape === "rect") return "rect";
    if (shape === "wall") return "ray"; // визуальная "стена" как луч
    return "circle";
}


/* ------------------------------- Helpers ---------------------------------- */

function getSystem(obj) {
    return obj?.system ?? obj?.data?.system ?? {};
}

function parseDurationRounds(durationValue) {
    const raw = String(durationValue ?? "").trim();
    if (!raw) return 0;
    const n = Number(raw);
    if (!Number.isFinite(n)) return 0;
    const r = Math.trunc(n);
    return Math.max(0, Math.min(r, 9999));
}

function escapeHtml(str) {
    return String(str ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/\"/g, "&quot;")
        .replace(/'/g, "&#039;");
}
