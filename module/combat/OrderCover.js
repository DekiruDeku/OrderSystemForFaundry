/**
 * Укрытия (рулбук, «Поле боя»).
 *
 * Укрытие — это регион сцены с флагом flags.Order.cover = { type, value, autoName }.
 * Зона рисуется по самому предмету: внутри неё не стоят, укрытие получает токен
 * на соседней клетке.
 *  - Надёжное: преимущество на защиту от дальних атак и направленной магии.
 *  - Ненадёжное: +value к защите (по рулбуку 1–5, герметик инженера поднимает до 6).
 * В ближнем бою укрытие действует, только если оно между бойцами и враг не вплотную;
 * надёжное в ближнем бою преимущества не даёт.
 *
 * ГМ настраивает зону одиночным ПКМ по ней на слое регионов (двойной ПКМ, как и раньше,
 * открывает настройки региона Foundry). В диалоге защиты галочка «Укрытие» ставится сама,
 * если правила дают укрытие, и её всегда можно снять или поставить вручную.
 */

import { inflateRect, rectIntersectsPolygon, rectsOverlap, segmentIntersectsPolygon } from "./OrderCoverGeometry.js";

const Dialog = foundry.appv1?.api?.Dialog ?? globalThis.Dialog;

const FLAG_SCOPE = "Order";
const FLAG_KEY = "cover";

export const COVER_VALUE_MIN = 1;
export const COVER_VALUE_MAX = 6;
const COVER_VALUE_DEFAULT = 3;

/** «Рядом» = зона заходит в соседнюю клетку хотя бы на 10%. */
const NEAR_REACH = 0.9;

const COVER_COLORS = {
  reliable: "#5b8fb9",
  unreliable: "#c9933f"
};

/* ----------------------------- Данные зоны ----------------------------- */

function clampValue(raw) {
  const n = Math.round(Number(raw));
  if (!Number.isFinite(n)) return COVER_VALUE_DEFAULT;
  return Math.min(COVER_VALUE_MAX, Math.max(COVER_VALUE_MIN, n));
}

/** Настройки укрытия региона или null. */
export function readRegionCover(regionDoc) {
  const raw = regionDoc?.getFlag?.(FLAG_SCOPE, FLAG_KEY);
  if (!raw || typeof raw !== "object") return null;
  const type = raw.type === "reliable" || raw.type === "unreliable" ? raw.type : null;
  if (!type) return null;
  return {
    type,
    value: type === "unreliable" ? clampValue(raw.value) : 0,
    autoName: typeof raw.autoName === "string" ? raw.autoName : null
  };
}

export function coverLabel(cover) {
  if (!cover) return "";
  return cover.type === "reliable" ? "Надёжное (преимущество)" : `Ненадёжное +${cover.value}`;
}

/** Короткая пометка для чата и итогов защиты. */
export function coverNote(cover) {
  if (!cover) return "";
  return cover.type === "reliable" ? "укрытие: надёжное (преимущество)" : `укрытие: ненадёжное +${cover.value}`;
}

/** Добавляет пометку об укрытии к тексту, если оно учтено в броске. */
export function withCoverNote(text, setup) {
  const note = coverNote(setup?.cover);
  if (!note) return text;
  return text ? `${text}; ${note}` : note;
}

/** Надёжное укрытие: обычный → преимущество, помеха → обычный (гасят друг друга). */
export function applyCoverRollMode(mode, cover) {
  if (cover?.type !== "reliable") return mode;
  return mode === "dis" ? "normal" : "adv";
}

function autoNameFor(cover) {
  return cover.type === "reliable" ? "Укрытие: надёжное" : `Укрытие: ненадёжное +${cover.value}`;
}

function isDefaultRegionName(name) {
  const s = String(name ?? "").trim();
  if (!s) return true;
  const labelKey = foundry.documents?.RegionDocument?.metadata?.label ?? "DOCUMENT.Region";
  const base = game.i18n?.localize?.(labelKey) ?? "Region";
  if (s === base) return true;
  return s.startsWith(`${base} (`) && /\(\d+\)$/.test(s);
}

/** Имя зоны, которое стоит показывать игроку (не авто-имя и не «Регион (3)»). */
function displayName(regionDoc, cover) {
  const name = String(regionDoc?.name ?? "").trim();
  if (!name || name === cover.autoName || isDefaultRegionName(name)) return "";
  return name;
}

/* ----------------------------- Поиск укрытия ----------------------------- */

function tokenDoc(token) {
  return token?.document ?? token ?? null;
}

function tokenRect(doc) {
  const gx = Number(canvas?.grid?.sizeX ?? canvas?.grid?.size ?? 100) || 100;
  const gy = Number(canvas?.grid?.sizeY ?? canvas?.grid?.size ?? 100) || 100;
  return {
    x: Number(doc.x) || 0,
    y: Number(doc.y) || 0,
    w: (Number(doc.width) || 1) * gx,
    h: (Number(doc.height) || 1) * gy
  };
}

function rectCenter(r) {
  return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
}

function gridSize() {
  return Number(canvas?.grid?.size ?? 100) || 100;
}

function regionOnTokenLevel(regionDoc, doc) {
  const level = doc?._source?.level ?? doc?.level ?? null;
  if (!level || typeof regionDoc.includedInLevel !== "function") return true;
  try {
    return regionDoc.includedInLevel(typeof level === "string" ? level : level.id);
  } catch (_err) {
    return true;
  }
}

function regionCoversElevation(regionDoc, elevation) {
  const bottom = regionDoc.elevation?.bottom ?? -Infinity;
  const top = regionDoc.elevation?.top ?? Infinity;
  const e = Number(elevation ?? 0) || 0;
  return e >= bottom && e <= top;
}

function regionPolygons(regionDoc) {
  try {
    return Array.from(regionDoc.polygons ?? [])
      .map((poly) => poly?.points ?? poly)
      .filter((pts) => Array.isArray(pts) && pts.length >= 4);
  } catch (err) {
    console.warn("Order | cover: не удалось прочитать форму региона", regionDoc?.id, err);
    return [];
  }
}

function attachedTokenId(regionDoc) {
  const t = regionDoc?.attachment?.token;
  if (!t) return null;
  return typeof t === "string" ? t : (t.id ?? null);
}

/** Зоны-укрытия, рядом с которыми стоит токен. */
export function findCoverNear(defenderToken) {
  const doc = tokenDoc(defenderToken);
  const scene = doc?.parent ?? canvas?.scene;
  if (!doc || !scene?.regions) return [];

  const reach = inflateRect(tokenRect(doc), gridSize() * NEAR_REACH);
  const found = [];
  for (const regionDoc of scene.regions) {
    const cover = readRegionCover(regionDoc);
    if (!cover) continue;
    if (regionDoc.getFlag?.("core", "MeasuredTemplate")) continue;
    // Танк или дрон с зоной-укрытием на себе не прячется сам за себя.
    if (attachedTokenId(regionDoc) === doc.id) continue;
    if (!regionOnTokenLevel(regionDoc, doc)) continue;
    if (!regionCoversElevation(regionDoc, doc.elevation)) continue;
    const polys = regionPolygons(regionDoc);
    if (!polys.some((pts) => rectIntersectsPolygon(reach, pts))) continue;
    found.push({ regionDoc, cover, polys });
  }
  return found;
}

/**
 * Укрытие для конкретной защиты.
 * @param {object} args
 * @param {Token|TokenDocument} args.defender
 * @param {Token|TokenDocument|null} [args.attacker]
 * @param {"ranged"|"melee"|"area"} [args.attack]
 * @returns {null|{attack: string, options: Array<object>, checked: boolean}}
 */
/* ignoreUnreliable — ненадёжное укрытие не даёт бонуса (ЭМП «Прицельный выстрел»), ignoreReason — подпись почему */
export function evaluateDefenseCover({ defender, attacker = null, attack = "ranged", ignoreUnreliable = false, ignoreReason = "" } = {}) {
  const near = findCoverNear(defender);
  if (!near.length) return null;

  const dDoc = tokenDoc(defender);
  const aDoc = tokenDoc(attacker);
  const dRect = tokenRect(dDoc);
  const aRect = aDoc && aDoc !== dDoc ? tokenRect(aDoc) : null;
  const isMelee = attack === "melee";
  const adjacent = aRect ? rectsOverlap(inflateRect(dRect, gridSize() * NEAR_REACH), aRect) : false;

  const options = near.map(({ regionDoc, cover, polys }) => {
    let applies = true;
    let reason = "";
    if (isMelee) {
      if (cover.type === "reliable") {
        applies = false;
        reason = "В ближнем бою надёжное укрытие преимущества не даёт.";
      } else if (!aRect) {
        applies = false;
        reason = "Атакующий не найден на сцене: проверь сам, есть ли укрытие между вами.";
      } else if (adjacent) {
        applies = false;
        reason = "Враг стоит вплотную и уже обошёл укрытие.";
      } else {
        const a = rectCenter(aRect);
        const d = rectCenter(dRect);
        if (!polys.some((pts) => segmentIntersectsPolygon(a.x, a.y, d.x, d.y, pts))) {
          applies = false;
          reason = "Укрытие не между вами.";
        }
      }
    }
    if (applies && ignoreUnreliable && cover.type === "unreliable") {
      applies = false;
      reason = ignoreReason || "Прицельный выстрел: ненадёжное укрытие бонуса не даёт.";
    }
    return {
      regionId: regionDoc.id,
      name: displayName(regionDoc, cover),
      type: cover.type,
      value: cover.value,
      applies,
      reason
    };
  });

  options.sort((x, y) => {
    if (x.applies !== y.applies) return x.applies ? -1 : 1;
    if (x.type !== y.type) return x.type === "reliable" ? -1 : 1;
    return y.value - x.value;
  });

  return { attack, options, checked: options[0].applies };
}

/* ----------------------------- Строка в диалоге защиты ----------------------------- */

function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function optionTitle(opt) {
  return opt.name ? `${coverLabel(opt)} · ${opt.name}` : coverLabel(opt);
}

function optionHint(opt) {
  if (!opt) return "";
  if (!opt.applies) return `${opt.reason} Галочку можно поставить вручную.`;
  if (opt.type === "reliable") return "Бросок с преимуществом. Вместе с «Помехой» бросок будет обычным.";
  return `+${opt.value} к броску защиты.`;
}

/** HTML строки «Укрытие» для диалога защиты (пустая строка, если укрытия рядом нет). */
export function buildCoverControlHtml(evaluation) {
  const options = evaluation?.options ?? [];
  if (!options.length) return "";
  const first = options[0];
  // Одно укрытие — его название прямо в строке галочки; несколько — список на всю ширину.
  const title = options.length > 1
    ? "Укрытие рядом"
    : `Укрытие: <strong class="order-defense-cover-title">${escapeHtml(optionTitle(first))}</strong>`;
  const pick = options.length > 1
    ? `
      <div class="form-group">
        <label style="display:flex; gap:8px; align-items:center;">Какое укрытие
          <select id="order-defense-cover-pick" style="flex:1;">
            ${options.map((o, i) => `<option value="${i}">${escapeHtml(optionTitle(o))}</option>`).join("")}
          </select>
        </label>
      </div>`
    : "";
  return `
      <div class="form-group order-defense-cover">
        <label style="display:flex; gap:8px; align-items:center;">
          <input type="checkbox" id="order-defense-cover"${evaluation.checked ? " checked" : ""} />
          <span>${title}</span>
        </label>
      </div>
      ${pick}
      <p class="notes order-defense-cover-hint">${escapeHtml(optionHint(first))}</p>`;
}

/** Обновляет подпись и подсказку при выборе другого укрытия из списка. */
export function activateCoverControl(html, evaluation) {
  const options = evaluation?.options ?? [];
  if (options.length < 2) return;
  const root = html?.[0] ?? html;
  const select = root?.querySelector?.("#order-defense-cover-pick");
  if (!select) return;
  select.addEventListener("change", () => {
    const opt = options[Number(select.value) || 0] ?? options[0];
    const box = root.querySelector("#order-defense-cover");
    const title = root.querySelector(".order-defense-cover-title");
    const hint = root.querySelector(".order-defense-cover-hint");
    if (box) box.checked = !!opt.applies;
    if (title) title.textContent = optionTitle(opt);
    if (hint) hint.textContent = optionHint(opt);
  });
}

/** Выбранное укрытие или null, если галочка снята. */
export function readCoverChoice(html, evaluation) {
  const options = evaluation?.options ?? [];
  if (!options.length) return null;
  const root = html?.[0] ?? html;
  const box = root?.querySelector?.("#order-defense-cover");
  if (!box?.checked) return null;
  const select = root.querySelector("#order-defense-cover-pick");
  const opt = options[Number(select?.value ?? 0) || 0] ?? options[0];
  return {
    regionId: opt.regionId,
    name: opt.name,
    type: opt.type,
    value: opt.type === "unreliable" ? opt.value : 0
  };
}

/* ----------------------------- Настройка зоны (ГМ, ПКМ) ----------------------------- */

async function saveRegionCover(regionDoc, { type, value, visible }) {
  const current = readRegionCover(regionDoc);
  const ALWAYS = CONST.REGION_VISIBILITY.ALWAYS;
  const GAMEMASTER = CONST.REGION_VISIBILITY.GAMEMASTER;
  const update = {};

  if (!type) {
    if (!current) return;
    update[`flags.${FLAG_SCOPE}.${FLAG_KEY}`] = _del;
    if (current.autoName && regionDoc.name === current.autoName) {
      update.name = foundry.documents.RegionDocument.implementation.defaultName({ parent: regionDoc.parent });
    }
  } else {
    const cover = { type, value: type === "unreliable" ? clampValue(value) : 0 };
    const renamable = isDefaultRegionName(regionDoc.name) || (current?.autoName && regionDoc.name === current.autoName);
    const autoName = renamable ? autoNameFor(cover) : null;
    update[`flags.${FLAG_SCOPE}.${FLAG_KEY}`] = { ...cover, autoName };
    if (autoName) update.name = autoName;
    update.color = COVER_COLORS[type];
    // Без галочки зону видит только ГМ, зато на любом слое, а не только на слое регионов.
    update.visibility = visible ? ALWAYS : GAMEMASTER;
  }

  await regionDoc.update(update);
}

let openDialog = null;

/** Окно настройки укрытия для региона. */
export async function openRegionCoverConfig(regionDoc) {
  if (!game.user?.isGM || !regionDoc) return;
  if (openDialog?.rendered) openDialog.close();

  const current = readRegionCover(regionDoc);
  const type = current?.type ?? "";
  const value = current?.value || COVER_VALUE_DEFAULT;
  const visible = regionDoc.visibility === CONST.REGION_VISIBILITY.ALWAYS;
  const option = (v, label) => `<option value="${v}"${v === type ? " selected" : ""}>${label}</option>`;

  const content = `
    <form class="order-cover-config">
      <div class="form-group">
        <label>Укрытие:</label>
        <select name="coverType">
          ${option("", "Нет")}
          ${option("unreliable", "Ненадёжное (+N)")}
          ${option("reliable", "Надёжное (преимущество)")}
        </select>
      </div>
      <div class="form-group order-cover-value">
        <label>Бонус к защите:</label>
        <input type="number" name="coverValue" min="${COVER_VALUE_MIN}" max="${COVER_VALUE_MAX}" step="1" value="${value}" />
      </div>
      <div class="form-group">
        <label style="display:flex; gap:8px; align-items:center;">
          <input type="checkbox" name="coverVisible"${visible ? " checked" : ""} />
          Игроки видят зону (иначе её видит только ГМ)
        </label>
      </div>
      <p class="notes">Рисуй зону по самому предмету: укрытие получает тот, кто стоит на соседней клетке.
        Ненадёжное по рулбуку даёт от +1 до +5, с герметиком инженера до 6.</p>
    </form>`;

  const syncValueRow = (root) => {
    const select = root.querySelector('[name="coverType"]');
    const row = root.querySelector(".order-cover-value");
    if (!select || !row) return;
    const on = select.value === "unreliable";
    row.style.display = on ? "" : "none";
    row.querySelector("input").disabled = !on;
  };

  const ownName = current ? displayName(regionDoc, current) : (isDefaultRegionName(regionDoc.name) ? "" : regionDoc.name);
  openDialog = new Dialog({
    title: ownName ? `Укрытие · ${ownName}` : "Настройка укрытия",
    content,
    buttons: {
      save: {
        icon: '<i class="fa-solid fa-check"></i>',
        label: "Сохранить",
        callback: async (html) => {
          const root = html?.[0] ?? html;
          const form = root.querySelector("form.order-cover-config");
          try {
            await saveRegionCover(regionDoc, {
              type: String(form.elements.coverType.value || ""),
              value: form.elements.coverValue.value,
              visible: !!form.elements.coverVisible.checked
            });
          } catch (err) {
            console.error("Order | cover: не удалось сохранить укрытие", err);
            ui.notifications.error("Не удалось сохранить укрытие, подробности в консоли (F12).");
          }
        }
      },
      cancel: {
        icon: '<i class="fa-solid fa-xmark"></i>',
        label: "Отмена"
      }
    },
    default: "save",
    render: (html) => {
      const root = html?.[0] ?? html;
      syncValueRow(root);
      root.querySelector('[name="coverType"]')?.addEventListener("change", () => syncValueRow(root));
    }
  }, { width: 420 });
  openDialog.render(true);
}

/* ----------------------------- ПКМ по региону ----------------------------- */

function canConfigureCover(region, user) {
  if (!user?.isGM) return false;
  if (!region?.document || region.isPreview) return false;
  if (region.document.getFlag?.("core", "MeasuredTemplate")) return false;
  // Пока ГМ рисует новую зону, ПКМ отменяет точки полигона — не перехватываем.
  if (region.layer?.preview?.children?.length) return false;
  return true;
}

let pendingTimer = null;

function cancelPendingOpen() {
  if (pendingTimer) clearTimeout(pendingTimer);
  pendingTimer = null;
}

export function registerOrderCover() {
  const RegionObject = foundry.canvas?.placeables?.Region;
  if (!RegionObject?.prototype) {
    console.warn("Order | cover: класс Region не найден, ПКМ по зонам не подключён");
    return;
  }
  const proto = RegionObject.prototype;
  if (proto._orderCoverPatched) return;
  proto._orderCoverPatched = true;

  // У регионов нет HUD, поэтому Foundry не пропускает к ним одиночный ПКМ. Разрешаем его ГМу.
  const baseCanHUD = proto._canHUD;
  proto._canHUD = function (user, event) {
    if (canConfigureCover(this, user)) return true;
    return baseCanHUD.call(this, user, event);
  };

  const baseClickRight = proto._onClickRight;
  proto._onClickRight = function (event) {
    if (!canConfigureCover(this, game.user)) return baseClickRight.call(this, event);
    event.stopPropagation();
    this._orderCoverClickAt = Date.now();
  };

  // Окно открываем после отпускания кнопки и с паузой двойного клика: так перетаскивание
  // правой кнопкой (сдвиг сцены) и двойной ПКМ (настройки региона) его не вызывают.
  const baseUnclickRight = proto._onUnclickRight;
  proto._onUnclickRight = function (event) {
    const clickedAt = this._orderCoverClickAt;
    this._orderCoverClickAt = null;
    if (!clickedAt || Date.now() - clickedAt > 800) return baseUnclickRight.call(this, event);
    event.stopPropagation();
    cancelPendingOpen();
    const regionDoc = this.document;
    const delay = foundry.canvas?.interaction?.MouseInteractionManager?.DOUBLE_CLICK_TIME_MS ?? 250;
    pendingTimer = setTimeout(() => {
      pendingTimer = null;
      if (regionDoc?.parent) openRegionCoverConfig(regionDoc);
    }, delay + 20);
  };

  const baseClickRight2 = proto._onClickRight2;
  proto._onClickRight2 = function (event) {
    cancelPendingOpen();
    this._orderCoverClickAt = null;
    return baseClickRight2.call(this, event);
  };
}
