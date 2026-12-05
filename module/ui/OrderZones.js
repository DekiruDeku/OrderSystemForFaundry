/**
 * Order | Зоны на сцене: область в клетках вокруг токена.
 *
 * Зачем
 * -----
 * Реакции и поиск работают «по зоне», и пока её не видно, за столом непонятно, что происходит.
 * Этот модуль только рисует: кто-то другой решает, когда зона есть и что в ней случается.
 *  - постоянная зона: «На изготовке» (combat/OrderOverwatch.js) — setZone / clearZone;
 *  - короткая вспышка: зона Пассивной внимательности при «Искать»
 *    (mechanics/OrderStealthDetect.js) — pulseZone.
 *
 * Как рисуется
 * ------------
 *  - Квадратная сетка: закрашиваются ровно те клетки, до которых cellsBetween() от центра токена
 *    не больше радиуса, и обводится их общий контур. Та же функция меряет расстояние в проверках,
 *    поэтому картинка и срабатывание совпадают при любом правиле диагоналей.
 *  - Гексы, сцена без сетки и очень большие радиусы: круг.
 *  - Графика живёт в слое подсветки сетки (canvas.interface.grid), Foundry сам сносит её при
 *    смене сцены. Зона идёт за токеном и не рисуется тому, кто сам токен не видит.
 *
 * Здесь же общая геометрия: tokenCenter() и cellsBetween().
 */

const PREFIX = "order-zone.";
const MAX_EXACT_CELLS = 40;     // дальше точный контур слишком дорог: рисуем круг
const FILL_ALPHA = 0.1;
const LINE_ALPHA = 0.85;

/** @type {Map<string, {key:string, tokenId:string, cells:number, color:number, label:string, ms:number, born:number, text:any}>} */
const zones = new Map();
let registered = false;
let redrawTimer = 0;
let ticking = false;

const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const reduced = () => {
  try { return document.body.classList.contains("order-no-animations") || window.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch { return false; }
};

/* ------------------------------------------------------------------ геометрия */

/** Центр токена в координатах сцены. pos — другое положение того же токена (откуда или куда он идёт). */
export function tokenCenter(doc, pos = doc) {
  const size = num(canvas?.grid?.size, 100);
  return { x: num(pos?.x, num(doc?.x)) + (num(doc?.width, 1) * size) / 2, y: num(pos?.y, num(doc?.y)) + (num(doc?.height, 1) * size) / 2 };
}

/** Расстояние в клетках между двумя точками сцены, по правилам сетки этой сцены. */
export function cellsBetween(a, b) {
  try {
    const m = canvas.grid.measurePath([a, b]);
    if (Number.isFinite(m?.spaces) && m.spaces >= 0 && !canvas.grid.isGridless) return m.spaces;
    const per = num(canvas.scene?.grid?.distance ?? canvas.grid.distance, 1) || 1;
    if (Number.isFinite(m?.distance)) return m.distance / per;
  } catch { /* старое API сетки или стенд */ }
  const size = num(canvas?.grid?.size, 100) || 100;
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) / size;
}

/**
 * Цвет зоны: цвет игрока-владельца; у враждебного NPC — красный, у остальных — цвет ГМа.
 * @param {TokenDocument} doc
 * @returns {number} 0xRRGGBB
 */
export function zoneColor(doc) {
  const toInt = (c) => { const n = Number(c); return Number.isFinite(n) ? n : null; };
  try {
    const actor = doc?.actor;
    const owner = actor ? game.users.find((u) => !u.isGM && actor.testUserPermission(u, "OWNER")) : null;
    const own = toInt(owner?.color);
    if (own !== null) return own;
    if (num(doc?.disposition) < 0) return 0xe3172f;
    const gm = toInt(game.users.activeGM?.color ?? game.users.find((u) => u.isGM)?.color);
    if (gm !== null) return gm;
  } catch { /* цвет не критичен */ }
  return 0x3d8de0;
}

/* ------------------------------------------------------------------ рисование */

function gridLayer() { return canvas?.ready ? (canvas.interface?.grid ?? null) : null; }

function graphicsFor(z, create = true) {
  const layer = gridLayer();
  if (!layer) return null;
  const name = PREFIX + z.key;
  const cur = layer.getHighlightLayer?.(name);
  if (cur && !cur.destroyed && !cur._destroyed) return cur;
  return create ? layer.addHighlightLayer(name) : null;
}

function dropLabel(z) {
  if (!z.text) return;
  try { z.text.parent?.removeChild(z.text); z.text.destroy(); } catch { /* уже снесён вместе со сценой */ }
  z.text = null;
}

function drawLabel(z, g, x, y) {
  dropLabel(z);
  if (!z.label) return;
  try {
    const Text = foundry.canvas?.containers?.PreciseText ?? PIXI.Text;
    const style = (CONFIG.canvasTextStyle?.clone?.() ?? new PIXI.TextStyle({ fill: 0xffffff }));
    style.fontSize = Math.max(14, Math.round(num(canvas.grid.size, 100) * 0.2));
    style.fill = 0xffffff;
    const text = new Text(z.label, style);
    text.anchor.set(0.5, 1);
    text.position.set(x, y - 6);
    text.alpha = 0.92;
    z.text = g.addChild(text);
  } catch { /* подпись не обязательна */ }
}

/** Точный контур по клеткам квадратной сетки. Возвращает false, если так нарисовать нельзя. */
function drawCells(z, g, token) {
  const grid = canvas.grid;
  if (!grid.isSquare || z.cells > MAX_EXACT_CELLS) return false;
  const size = num(grid.size, 100);
  const c = token.center;
  const o = grid.getOffset(c);
  const N = Math.ceil(z.cells) + 1;
  const rect = canvas.dimensions?.sceneRect ?? null;
  const inside = new Set();
  const key = (i, j) => `${i}|${j}`;
  let top = Infinity;
  for (let i = o.i - N; i <= o.i + N; i++) {
    for (let j = o.j - N; j <= o.j + N; j++) {
      const p = grid.getCenterPoint({ i, j });
      if (rect && !rect.contains(p.x, p.y)) continue;
      if (cellsBetween(c, p) <= z.cells) inside.add(key(i, j));
    }
  }
  if (!inside.size) return true;

  // заливка: одна полоса на непрерывный ряд клеток
  g.lineStyle(0);
  for (let i = o.i - N; i <= o.i + N; i++) {
    let start = null;
    for (let j = o.j - N; j <= o.j + N + 1; j++) {
      const on = inside.has(key(i, j));
      if (on && start === null) start = j;
      if (!on && start !== null) {
        const a = grid.getTopLeftPoint({ i, j: start });
        g.beginFill(z.color, FILL_ALPHA).drawRect(a.x, a.y, (j - start) * size, size).endFill();
        top = Math.min(top, a.y);
        start = null;
      }
    }
  }
  // контур: только внешние рёбра
  g.lineStyle(Math.max(2, Math.round(size * 0.03)), z.color, LINE_ALPHA);
  for (const k of inside) {
    const [i, j] = k.split("|").map(Number);
    const a = grid.getTopLeftPoint({ i, j });
    if (!inside.has(key(i - 1, j))) g.moveTo(a.x, a.y).lineTo(a.x + size, a.y);
    if (!inside.has(key(i + 1, j))) g.moveTo(a.x, a.y + size).lineTo(a.x + size, a.y + size);
    if (!inside.has(key(i, j - 1))) g.moveTo(a.x, a.y).lineTo(a.x, a.y + size);
    if (!inside.has(key(i, j + 1))) g.moveTo(a.x + size, a.y).lineTo(a.x + size, a.y + size);
  }
  drawLabel(z, g, c.x, Number.isFinite(top) ? top : c.y);
  return true;
}

function drawCircle(z, g, token) {
  const size = num(canvas.grid.size, 100);
  const c = token.center;
  const r = (z.cells + 0.5) * size;
  g.lineStyle(Math.max(2, Math.round(size * 0.03)), z.color, LINE_ALPHA);
  g.beginFill(z.color, FILL_ALPHA).drawCircle(c.x, c.y, r).endFill();
  drawLabel(z, g, c.x, c.y - r);
}

function draw(z) {
  const g = graphicsFor(z);
  if (!g) return;
  g.clear();
  dropLabel(z);
  const token = canvas.tokens?.get(z.tokenId);
  // зону не показываем тому, кто сам токен не видит: иначе она выдаёт спрятанного
  if (!token || !(z.cells > 0) || !token.isVisible) return;
  try {
    if (!drawCells(z, g, token)) drawCircle(z, g, token);
  } catch (err) {
    console.warn("Order | zones | draw failed", err);
  }
}

function destroy(z) {
  dropLabel(z);
  try { gridLayer()?.destroyHighlightLayer?.(PREFIX + z.key); } catch { /* слой уже снесён */ }
}

function redrawAll() {
  redrawTimer = 0;
  for (const z of zones.values()) draw(z);
}
function scheduleRedraw() {
  if (!zones.size || redrawTimer) return;
  redrawTimer = setTimeout(redrawAll, 120);
}

/* ------------------------------------------------------------------ вспышка */

function tick() {
  const now = performance.now();
  let alive = false;
  for (const z of Array.from(zones.values())) {
    if (!z.ms) continue;
    const t = (now - z.born) / z.ms;
    if (t >= 1) { zones.delete(z.key); destroy(z); continue; }
    alive = true;
    const g = graphicsFor(z, false);
    // быстро проявилась, подержалась, ушла
    if (g) g.alpha = t < 0.12 ? t / 0.12 : t > 0.7 ? Math.max(0, (1 - t) / 0.3) : 1;
  }
  if (!alive) { ticking = false; try { canvas.app?.ticker?.remove(tick); } catch { /* тикер уже остановлен */ } }
}

/* ------------------------------------------------------------------ API */

/**
 * Поставить или обновить постоянную зону.
 * @param {string} key  свой ключ вызывающего модуля, например "ow.<id токена>"
 * @param {{tokenId: string, cells: number, color?: number, label?: string}} def
 */
export function setZone(key, def) {
  const prev = zones.get(key);
  const z = { key, tokenId: String(def.tokenId), cells: num(def.cells), color: num(def.color, 0x3d8de0), label: String(def.label ?? ""), ms: 0, born: 0, text: prev?.text ?? null };
  const same = prev && !prev.ms && prev.tokenId === z.tokenId && prev.cells === z.cells && prev.color === z.color && prev.label === z.label;
  zones.set(key, z);
  if (!same) draw(z);
}

/** Убрать зону по ключу. */
export function clearZone(key) {
  const z = zones.get(key);
  if (!z) return;
  zones.delete(key);
  destroy(z);
}

/** Ключи зон с этим префиксом: модуль-владелец сверяет по ним, что пора убрать. */
export function zoneKeys(prefix = "") {
  return Array.from(zones.keys()).filter((k) => k.startsWith(prefix));
}

/**
 * Короткая вспышка зоны: показалась и ушла сама.
 * @param {{tokenId: string, cells: number, color?: number, label?: string}} def
 * @param {number} [ms]
 */
export function pulseZone(def, ms = 3600) {
  if (!gridLayer()) return;
  const key = `pulse.${def.tokenId}.${Date.now()}`;
  const z = { key, tokenId: String(def.tokenId), cells: num(def.cells), color: num(def.color, 0x3d8de0), label: String(def.label ?? ""), ms: Math.max(600, num(ms, 3600)), born: performance.now(), text: null };
  zones.set(key, z);
  draw(z);
  if (reduced()) {
    // без анимации: зона просто стоит и снимается по таймеру
    z.ms = 0;
    setTimeout(() => clearZone(key), Math.max(600, num(ms, 3600)));
    return;
  }
  if (!ticking) { ticking = true; canvas.app.ticker.add(tick); }
}

/** Вызывается один раз из init системы: зоны идут за токенами и переживают перерисовки. */
export function registerOrderZones() {
  if (registered) return;
  registered = true;
  const touches = (changed) => ["x", "y", "width", "height", "hidden", "elevation", "disposition"].some((k) => Object.prototype.hasOwnProperty.call(changed ?? {}, k))
    || foundry.utils.hasProperty(changed ?? {}, "flags.Order.stealthHidden");
  Hooks.on("updateToken", (doc, changed) => {
    if (!zones.size || !touches(changed)) return;
    for (const z of zones.values()) if (z.tokenId === doc.id) { scheduleRedraw(); break; }
  });
  Hooks.on("deleteToken", (doc) => {
    for (const z of Array.from(zones.values())) if (z.tokenId === doc.id) clearZone(z.key);
  });
  // видимость токена изменилась (туман, зрение): зона появляется и пропадает вместе с ним
  Hooks.on("sightRefresh", scheduleRedraw);
  Hooks.on("canvasTearDown", () => {
    for (const z of zones.values()) dropLabel(z);
    zones.clear();
    if (redrawTimer) { clearTimeout(redrawTimer); redrawTimer = 0; }
  });
}
