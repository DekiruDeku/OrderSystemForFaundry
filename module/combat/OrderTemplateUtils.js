
/* === Совместимость с Foundry VTT v13/v14 (миграция системы с v11) === */
const MeasuredTemplate = foundry.canvas?.placeables?.MeasuredTemplate ?? globalThis.MeasuredTemplate;
const MeasuredTemplateDocument = foundry.documents?.MeasuredTemplateDocument ?? globalThis.MeasuredTemplateDocument;

/**
 * OrderTemplateUtils.js
 * Интерактивная постановка шаблона и выбор токенов внутри шаблона.
 *
 * Foundry v14: MeasuredTemplate больше не отдельный документ. createEmbeddedDocuments("MeasuredTemplate")
 * создаёт Region (flags.core.MeasuredTemplate, тот же _id) и возвращает «шаблон», пересобранный из него.
 * При пересборке ширина луча приходит в ПИКСЕЛЯХ (у остального — в клетках), объект на холсте
 * не отрисован (shape нет), а updateEmbeddedDocuments("MeasuredTemplate") ядро молча пропускает.
 * Поэтому:
 *  - токены в области ищем по Region (polygonTree) — getTokensInPlacedTemplate();
 *  - исходную геометрию в клетках кладём в flags.Order.templateGeometry при постановке;
 *  - флаги после создания пишем через setTemplateOrderFlags() (в Region), удаляем — deleteTemplates().
 */

function dbg(...args) {
  try {
    if (!game.settings.get("Order", "aoeDebug")) return;
  } catch {
    return;
  }
  console.log("[Order][TemplateUtils]", ...args);
}

const L_SWING_TAG_KEY = "г-образный взмах";
const L_SWING_AOE_SHAPE = "l-swing";

function normalizeTagKeySafe(raw) {
  const fn = game?.OrderTags?.normalize;
  if (typeof fn === "function") return fn(raw);

  return String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

function hasTag(tags, tagKey) {
  const arr = Array.isArray(tags) ? tags : [];
  const want = normalizeTagKeySafe(tagKey);
  if (!want) return false;
  return arr.some((tag) => normalizeTagKeySafe(tag) === want);
}

function getDirectionQuarter(directionDeg) {
  const d = normalizeDeg(directionDeg);
  return Math.round(d / 90) % 4;
}

function getCellSizePx() {
  return Number(canvas?.dimensions?.size) || 100;
}

function getCellDistanceUnits() {
  return Number(canvas?.dimensions?.distance) || 1;
}

function shouldGridAlignRectTemplate(docOrData) {
  const t = String(docOrData?.t || "").trim().toLowerCase();
  if (t !== "ray") return false;
  return !!docOrData?.flags?.Order?.templatePlacement?.gridAlignedRect;
}

function getGridAlignedRectOrigin(anchor, directionDeg) {
  const ax = Number(anchor?.x) || 0;
  const ay = Number(anchor?.y) || 0;
  const halfCell = getCellSizePx() / 2;
  if (!halfCell) return { x: ax, y: ay };

  const dirRad = (normalizeDeg(directionDeg) * Math.PI) / 180;
  const ux = Math.cos(dirRad);
  const uy = Math.sin(dirRad);

  return {
    x: ax - ux * halfCell,
    y: ay - uy * halfCell
  };
}

function applyTemplateAnchor(previewDoc, anchor) {
  if (!previewDoc) return;

  const ax = Number(anchor?.x) || 0;
  const ay = Number(anchor?.y) || 0;
  if (shouldGridAlignRectTemplate(previewDoc)) {
    const aligned = getGridAlignedRectOrigin(anchor, Number(previewDoc.direction) || 0);
    previewDoc.updateSource({ x: aligned.x, y: aligned.y });
    return;
  }

  previewDoc.updateSource({ x: ax, y: ay });
}

function isLSwingTemplateData(templateData) {
  const customShape = String(templateData?.flags?.Order?.weaponAoETemplate?.customShape || "").trim().toLowerCase();
  return customShape === L_SWING_AOE_SHAPE;
}

function getLSwingCellOffsetsByQuarter(quarter) {
  // Base shape (quarter 0):
  // 1st cell -> 2nd diagonally up-right -> 3rd diagonally down-right.
  // Rotated by 90-degree steps for wheel-based orientation.
  const offsetsByQuarter = [
    [[0, 0], [1, -1], [2, 0]],
    [[0, 0], [-1, -1], [0, -2]],
    [[0, 0], [-1, 1], [-2, 0]],
    [[0, 0], [1, 1], [0, 2]]
  ];
  return offsetsByQuarter[quarter] || offsetsByQuarter[0];
}

function getLSwingCellRects({ x = 0, y = 0, direction = 0 } = {}) {
  const quarter = getDirectionQuarter(direction);
  const cell = getCellSizePx();
  const half = cell / 2;
  const pivotLeft = Number(x || 0) - half;
  const pivotTop = Number(y || 0) - half;
  const offsets = getLSwingCellOffsetsByQuarter(quarter);

  return offsets.map(([ox, oy]) => {
    const left = pivotLeft + ox * cell;
    const top = pivotTop + oy * cell;
    return {
      left,
      top,
      right: left + cell,
      bottom: top + cell
    };
  });
}

function parseHexColor(value, fallback = 0xffffff) {
  const raw = String(value ?? "").trim();
  if (!raw) return fallback;
  const clean = raw.startsWith("#") ? raw.slice(1) : raw;
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return fallback;
  const num = Number.parseInt(clean, 16);
  return Number.isFinite(num) ? num : fallback;
}

export function mapTemplateShape(shape) {
  const s = String(shape || "circle").trim().toLowerCase();
  if (s === "cone") return "cone";
  if (s === "ray") return "ray";
  if (s === "rect") return "ray";
  return "circle";
}

export async function placeTemplateInteractively(templateData) {
  if (isLSwingTemplateData(templateData)) {
    return placeLSwingTemplateInteractively(templateData);
  }

  if (!canvas?.ready) {
    ui.notifications?.warn?.("Сцена не готова.");
    return null;
  }

  const priorLayer = canvas.activeLayer;

  const previewDoc = new MeasuredTemplateDocument(templateData, { parent: canvas.scene });
  const previewObj = new MeasuredTemplate(previewDoc);
  await previewObj.draw();

  const layer = canvas.templates;
  layer.activate();
  layer.preview.addChild(previewObj);
  previewObj.alpha = 0.6;

  let resolve;
  const promise = new Promise((res) => (resolve = res));
  const wheelListenerOptions = { passive: false, capture: true };
  let anchor = {
    x: Number(previewDoc.x) || 0,
    y: Number(previewDoc.y) || 0
  };
  applyTemplateAnchor(previewDoc, anchor);
  previewObj.refresh();

  const cleanup = () => {
    canvas.stage.off("mousemove", onMove);
    canvas.stage.off("mousedown", onMouseDown);
    window.removeEventListener("keydown", onKeyDown);
    (canvas.app.canvas ?? canvas.app.view).removeEventListener("wheel", onWheel, wheelListenerOptions);

    try { layer.preview.removeChild(previewObj); } catch {}
    try { previewObj.destroy({ children: true }); } catch {}
    try { priorLayer?.activate?.(); } catch {}
  };

  const onMove = (event) => {
    const pos = (event.getLocalPosition?.(canvas.stage) ?? event.data?.getLocalPosition?.(canvas.stage));
    const { x: cx, y: cy } = canvas.grid.getCenterPoint({ x: pos.x, y: pos.y });
    anchor = { x: cx, y: cy };
    applyTemplateAnchor(previewDoc, anchor);
    previewObj.refresh();
  };

  const onWheel = (event) => {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();

    const delta = event.deltaY < 0 ? 15 : -15;
    const dir = Number(previewDoc.direction ?? 0) || 0;
    previewDoc.updateSource({ direction: (dir + delta + 360) % 360 });
    applyTemplateAnchor(previewDoc, anchor);
    previewObj.refresh();
  };

  const confirm = async (event) => {
    event?.stopPropagation?.();
    cleanup();
    resolve(await createTemplateFromPreview(previewDoc));
  };

  const cancel = (event) => {
    event?.stopPropagation?.();
    cleanup();
    resolve(null);
  };

  const onMouseDown = (event) => {
    if ((event.button ?? event.data?.button) === 0) return confirm(event);
    return cancel(event);
  };

  const onKeyDown = (ev) => {
    if (ev.key === "Escape") cancel();
  };

  canvas.stage.on("mousemove", onMove);
  canvas.stage.on("mousedown", onMouseDown);
  window.addEventListener("keydown", onKeyDown);
  (canvas.app.canvas ?? canvas.app.view).addEventListener("wheel", onWheel, wheelListenerOptions);

  return promise;
}

async function placeLSwingTemplateInteractively(templateData) {
  if (!canvas?.ready) {
    ui.notifications?.warn?.("Сцена не готова.");
    return null;
  }

  const priorLayer = canvas.activeLayer;
  const layer = canvas.templates;
  const previewDoc = new MeasuredTemplateDocument(templateData, { parent: canvas.scene });
  const previewGraphics = new PIXI.Graphics();
  const wheelListenerOptions = { passive: false, capture: true };

  layer.activate();
  layer.preview.addChild(previewGraphics);

  const drawPreview = () => {
    const colorHex = parseHexColor(previewDoc.fillColor, parseHexColor(game.user?.color, 0xffffff));
    const cell = getCellSizePx();
    const rects = getLSwingCellRects({
      x: Number(previewDoc.x) || 0,
      y: Number(previewDoc.y) || 0,
      direction: Number(previewDoc.direction) || 0
    });

    previewGraphics.clear();
    previewGraphics.lineStyle(2, colorHex, 0.95);
    previewGraphics.beginFill(colorHex, 0.35);
    for (const r of rects) {
      previewGraphics.drawRect(r.left, r.top, cell, cell);
    }
    previewGraphics.endFill();
  };

  let resolve;
  const promise = new Promise((res) => (resolve = res));

  const cleanup = () => {
    canvas.stage.off("mousemove", onMove);
    canvas.stage.off("mousedown", onMouseDown);
    window.removeEventListener("keydown", onKeyDown);
    (canvas.app.canvas ?? canvas.app.view).removeEventListener("wheel", onWheel, wheelListenerOptions);

    try { layer.preview.removeChild(previewGraphics); } catch {}
    try { previewGraphics.destroy({ children: true }); } catch {}
    try { priorLayer?.activate?.(); } catch {}
  };

  const onMove = (event) => {
    const pos = (event.getLocalPosition?.(canvas.stage) ?? event.data?.getLocalPosition?.(canvas.stage));
    const { x: cx, y: cy } = canvas.grid.getCenterPoint({ x: pos.x, y: pos.y });
    previewDoc.updateSource({ x: cx, y: cy });
    drawPreview();
  };

  const onWheel = (event) => {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();

    const delta = event.deltaY < 0 ? 90 : -90;
    const dir = Number(previewDoc.direction ?? 0) || 0;
    previewDoc.updateSource({ direction: (dir + delta + 360) % 360 });
    drawPreview();
  };

  const confirm = async (event) => {
    event?.stopPropagation?.();
    cleanup();
    resolve(await createTemplateFromPreview(previewDoc));
  };

  const cancel = (event) => {
    event?.stopPropagation?.();
    cleanup();
    resolve(null);
  };

  const onMouseDown = (event) => {
    if ((event.button ?? event.data?.button) === 0) return confirm(event);
    return cancel(event);
  };

  const onKeyDown = (ev) => {
    if (ev.key === "Escape") cancel();
  };

  drawPreview();
  canvas.stage.on("mousemove", onMove);
  canvas.stage.on("mousedown", onMouseDown);
  window.addEventListener("keydown", onKeyDown);
  (canvas.app.canvas ?? canvas.app.view).addEventListener("wheel", onWheel, wheelListenerOptions);

  return promise;
}

/**
 * Создать шаблон из превью. Перед созданием кладёт исходную геометрию (в клетках) во флаги:
 * в v14 после пересборки из Region часть полей приходит в пикселях или теряется (direction круга).
 */
async function createTemplateFromPreview(previewDoc) {
  const data = previewDoc.toObject();
  foundry.utils.setProperty(data, "flags.Order.templateGeometry", {
    t: String(data.t || "circle"),
    x: Number(data.x) || 0,
    y: Number(data.y) || 0,
    distance: Number(data.distance) || 0,
    width: Number(data.width) || 0,
    angle: Number(data.angle) || 0,
    direction: normalizeDeg(Number(data.direction) || 0)
  });
  foundry.utils.setProperty(data, "flags.Order.templateCreatedAt", Date.now());
  const created = await canvas.scene.createEmbeddedDocuments("MeasuredTemplate", [data]);
  return created?.[0] ?? null;
}

/** Ширина луча по умолчанию — одна клетка (в единицах сцены). Луч нулевой ширины в v14 пустой. */
export function defaultRayWidth() {
  return Number(canvas?.scene?.grid?.distance ?? canvas?.dimensions?.distance) || 1;
}

/** v14: Region, в который превратился шаблон (тот же id). До v14 — null. */
export function getTemplateRegion(templateId, scene = canvas?.scene) {
  const id = String(templateId ?? "");
  if (!id || !scene?.regions?.get) return null;
  return scene.regions.get(id) ?? null;
}

/** Документ шаблона (или Region в v14) по id — без устаревшего Scene#templates там, где можно. */
function getTemplateDocument(templateId, scene = canvas?.scene) {
  const id = String(templateId ?? "");
  if (!id || !scene) return null;
  const region = getTemplateRegion(id, scene);
  if (region) return region;
  try {
    return scene.getEmbeddedCollection?.("MeasuredTemplate")?.get?.(id) ?? null;
  } catch {
    return null;
  }
}

/** Есть ли ещё на сцене шаблон с таким id. */
export function templateExists(templateId, scene = canvas?.scene) {
  return !!getTemplateDocument(templateId, scene);
}

/**
 * Дописать flags.Order.* шаблону после создания. В v14 пишем в Region: обновление
 * «MeasuredTemplate» для таких регионов ядро пропускает без ошибки.
 * @param {string} templateId
 * @param {Record<string, any>} patch  ключи внутри flags.Order
 */
export async function setTemplateOrderFlags(templateId, patch = {}, scene = canvas?.scene) {
  const id = String(templateId ?? "");
  if (!id || !scene || !patch || typeof patch !== "object") return false;

  const update = { _id: id };
  for (const [key, value] of Object.entries(patch)) update[`flags.Order.${key}`] = value;

  try {
    if (getTemplateRegion(id, scene)) await scene.updateEmbeddedDocuments("Region", [update]);
    else await scene.updateEmbeddedDocuments("MeasuredTemplate", [update]);
    return true;
  } catch (err) {
    console.warn("Order | Failed to set template flags", { templateId: id, patch, err });
    return false;
  }
}

/** Удалить шаблоны (в v14 — их Region). Неизвестные id пропускаются. */
export async function deleteTemplates(templateIds = [], scene = canvas?.scene) {
  const ids = (Array.isArray(templateIds) ? templateIds : [templateIds]).map((id) => String(id ?? "")).filter(Boolean);
  if (!ids.length || !scene) return;

  const regionIds = ids.filter((id) => !!getTemplateRegion(id, scene));
  const legacyIds = ids.filter((id) => !regionIds.includes(id) && templateExists(id, scene));
  if (regionIds.length) await scene.deleteEmbeddedDocuments("Region", regionIds);
  if (legacyIds.length) await scene.deleteEmbeddedDocuments("MeasuredTemplate", legacyIds);
}

/**
 * Все шаблоны текущей сцены с подходящими флагами (например, созданные этим заклинанием),
 * новые первыми. В v14 читаем регионы с flags.core.MeasuredTemplate.
 * @param {(orderFlags: object, doc: Document) => boolean} predicate
 */
export function findTemplates(predicate, scene = canvas?.scene) {
  if (!scene || typeof predicate !== "function") return [];
  let docs = [];
  if (scene.regions) {
    docs = scene.regions.filter((r) => !!r.getFlag?.("core", "MeasuredTemplate"));
  } else {
    try { docs = Array.from(scene.getEmbeddedCollection?.("MeasuredTemplate") ?? []); } catch { docs = []; }
  }
  return docs
    .filter((doc) => {
      try { return !!predicate(doc.flags?.Order ?? {}, doc); } catch { return false; }
    })
    .sort((a, b) => (Number(b.flags?.Order?.templateCreatedAt) || 0) - (Number(a.flags?.Order?.templateCreatedAt) || 0));
}

/** Оставлено для совместимости: в v14 объект шаблона не нужен (и не отрисован), ищем по документу. */
export async function waitForTemplateObject(docId) {
  for (let i = 0; i < 20; i++) {
    const obj = canvas.templates?.placeables?.find((t) => t?.document?.id === docId);
    if (obj) return obj;
    await new Promise((r) => setTimeout(r, 50));
  }
  return null;
}

/** Токены, задетые объектом шаблона (старый API). */
export function getTokensInTemplate(templateObj, options = {}) {
  return getTokensInPlacedTemplate(templateObj?.document ?? templateObj, options);
}

/**
 * Токены, задетые поставленным шаблоном. Принимает документ, который вернул
 * placeTemplateInteractively (или его id). Токен считается задетым, если хотя бы одна из
 * 9 точек внутри его клетки (с отступом 2 px) лежит в области.
 * Игрокам не отдаём токены, скрытые мастером (document.hidden).
 * @param {Document|string} templateDocOrId
 * @param {{excludeTokenIds?: string[]}} [options]
 * @returns {Token[]}
 */
export function getTokensInPlacedTemplate(templateDocOrId, { excludeTokenIds = [] } = {}) {
  const doc = (typeof templateDocOrId === "string")
    ? getTemplateDocument(templateDocOrId)
    : templateDocOrId;
  if (!doc) return [];

  const templateId = String(doc.id ?? doc._id ?? "");
  const excluded = new Set((excludeTokenIds || []).map(String));
  const geom = getTemplateGeometry(doc);

  // Стандартные формы проверяем по Region (точная форма ядра, учитывает «шаблоны по сетке»).
  // Свою форму (Г-взмах) — по своей геометрии.
  let tree = null;
  if (!geom.customShape) {
    try { tree = getTemplateRegion(templateId)?.polygonTree ?? null; } catch { tree = null; }
  }

  const isGM = !!game.user?.isGM;
  const tokens = canvas.tokens?.placeables ?? [];
  const out = [];

  for (const tok of tokens) {
    if (!tok?.document || excluded.has(String(tok.id))) continue;
    if (!isGM && tok.document.hidden) continue;

    const points = sampleTokenPoints(tok);
    const hit = points.some((p) => {
      if (tree) {
        try { return !!tree.testPoint(p); } catch { /* ниже — своя геометрия */ }
      }
      return pointInTemplate(geom, p.x, p.y);
    });
    if (hit) out.push(tok);
  }

  dbg("getTokensInPlacedTemplate", { templateId, byRegion: !!tree, type: geom.t, found: out.map((t) => t.name) });
  return out;
}

function getTemplateGeometry(doc) {
  // Исходная геометрия в клетках, сохранённая при постановке (см. createTemplateFromPreview)
  const stored = doc.flags?.Order?.templateGeometry ?? null;
  const src = stored && typeof stored === "object" ? stored : doc;

  const t = String(src.t || doc.t || "circle");
  const customShape = String(doc.flags?.Order?.weaponAoETemplate?.customShape || "").trim().toLowerCase();
  if (customShape === L_SWING_AOE_SHAPE) {
    return getLSwingTemplateGeometry(src);
  }

  const gridSize = Number(canvas.grid?.size ?? canvas.dimensions?.size) || 1;
  const gridDistance = Number(canvas.grid?.distance ?? canvas.dimensions?.distance) || 1;
  const unitsToPx = gridSize / gridDistance;

  const origin = { x: Number(src.x) || 0, y: Number(src.y) || 0 };

  const distanceUnits = Number(src.distance) || 0;
  // v14 без сохранённой геометрии: ширина луча, пересобранная из Region, — в пикселях
  const builtFromRegion = !stored && !!doc.flags?.core?.MeasuredTemplate;
  const widthUnits = builtFromRegion ? (Number(src.width) || 0) / unitsToPx : (Number(src.width) || 0);
  const angleDeg = Number(src.angle) || 0;
  const directionDeg = normalizeDeg(Number(src.direction) || 0);

  const distancePx = distanceUnits * unitsToPx;
  const widthPx = widthUnits * unitsToPx;

  const dirRad = (directionDeg * Math.PI) / 180;
  const ux = Math.cos(dirRad);
  const uy = Math.sin(dirRad);

  const px = -uy;
  const py = ux;

  return { t, customShape: "", origin, distancePx, widthPx, angleDeg, directionDeg, ux, uy, px, py };
}

function pointInTemplate(g, x, y) {
  if (g.customShape === L_SWING_AOE_SHAPE) {
    return pointInCellRects(g.cellRects, x, y);
  }

  const dx = x - g.origin.x;
  const dy = y - g.origin.y;

  if (g.t === "circle") {
    const r2 = g.distancePx * g.distancePx;
    return dx * dx + dy * dy <= r2;
  }

  if (g.t === "cone") {
    const dist2 = dx * dx + dy * dy;
    if (dist2 > g.distancePx * g.distancePx) return false;

    const ang = normalizeDeg((Math.atan2(dy, dx) * 180) / Math.PI);
    const delta = deltaAngleDeg(ang, g.directionDeg);
    return delta <= (Number(g.angleDeg) || 90) / 2;
  }

  // ray/rect -> local coords
  const localX = dx * g.ux + dy * g.uy;
  const localY = dx * g.px + dy * g.py;

  const len = g.distancePx;
  const halfW = (g.widthPx || canvas.dimensions.size) / 2;

  return localX >= 0 && localX <= len && Math.abs(localY) <= halfW;
}

function getLSwingTemplateGeometry(doc) {
  const directionDeg = normalizeDeg(Number(doc.direction) || 0);
  const origin = { x: Number(doc.x) || 0, y: Number(doc.y) || 0 };
  const cellRects = getLSwingCellRects({
    x: origin.x,
    y: origin.y,
    direction: directionDeg
  });

  return {
    t: "rect",
    customShape: L_SWING_AOE_SHAPE,
    origin,
    directionDeg,
    cellRects
  };
}

function pointInCellRects(rects, x, y) {
  const list = Array.isArray(rects) ? rects : [];
  for (const r of list) {
    if (!r) continue;
    if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return true;
  }
  return false;
}

function normalizeDeg(a) {
  let x = Number(a) || 0;
  x = x % 360;
  if (x < 0) x += 360;
  return x;
}

function deltaAngleDeg(a, b) {
  const d = Math.abs(normalizeDeg(a) - normalizeDeg(b));
  return d > 180 ? 360 - d : d;
}

function sampleTokenPoints(tok) {
  const x = Number(tok.x) || 0;
  const y = Number(tok.y) || 0;
  const w = Number(tok.w) || 0;
  const h = Number(tok.h) || 0;

  if (!w || !h) {
    const c = tok.center ?? { x, y };
    return [{ x: c.x, y: c.y }];
  }

  const pad = 2;
  const x1 = x + pad;
  const x2 = x + w / 2;
  const x3 = x + w - pad;

  const y1 = y + pad;
  const y2 = y + h / 2;
  const y3 = y + h - pad;

  return [
    { x: x1, y: y1 }, { x: x2, y: y1 }, { x: x3, y: y1 },
    { x: x1, y: y2 }, { x: x2, y: y2 }, { x: x3, y: y2 },
    { x: x1, y: y3 }, { x: x2, y: y3 }, { x: x3, y: y3 }
  ];
}

export function buildWeaponAoETemplateData({ weaponItem, attackerToken } = {}) {
  if (!weaponItem || !attackerToken) return null;

  const s = weaponItem.system ?? weaponItem.data?.system ?? {};
  const rawShape = String(s.AoEShape || "").trim().toLowerCase();
  const normalizedShape = rawShape === "rect" ? "ray" : rawShape;
  const gridAlignedRect = normalizedShape === "ray" && rawShape !== "wall";
  const lswingEnabled = normalizedShape === L_SWING_AOE_SHAPE && hasTag(s.tags, L_SWING_TAG_KEY);
  const size = lswingEnabled
    ? Math.max(getCellDistanceUnits() * 0.5, 0.5)
    : (Number(s.AoESize ?? 0) || 0);
  if (!size) return null;

  const shape = lswingEnabled ? "circle" : mapTemplateShape(normalizedShape);
  const center = attackerToken.center ?? { x: 0, y: 0 };
  const rawWidth = lswingEnabled
    ? Math.max(getCellDistanceUnits(), 0.5)
    : (Number(s.AoEWidth ?? 0) || 0);
  // Foundry validates MeasuredTemplate.width as a strictly positive number.
  const width = Math.max(rawWidth, 0.5);
  const angle = Number(s.AoEAngle ?? 90) || 90;

  return {
    t: shape,
    user: game.user?.id,
    x: center.x,
    y: center.y,
    direction: 0,
    distance: size,
    width,
    angle,
    fillColor: String(s.AoEColor || game.user?.color || "#ffffff"),
    flags: {
      Order: {
        weaponAoETemplate: {
          attackerActorId: attackerToken.actor?.id ?? null,
          attackerTokenId: attackerToken.id ?? null,
          weaponId: weaponItem.id ?? null,
          customShape: lswingEnabled ? L_SWING_AOE_SHAPE : ""
        },
        templatePlacement: {
          gridAlignedRect
        }
      }
    }
  };
}
