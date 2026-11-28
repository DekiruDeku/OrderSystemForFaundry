/**
 * Геометрия укрытий без зависимостей от Foundry (проверяется в node).
 * Полигоны приходят плоским массивом [x0, y0, x1, y1, ...], как PIXI.Polygon#points;
 * замыкающая точка может повторять первую или отсутствовать.
 */

const EPS = 1e-9;

function vertexCount(points) {
  const n = Math.floor((points?.length ?? 0) / 2);
  if (n > 1 && points[0] === points[2 * n - 2] && points[1] === points[2 * n - 1]) return n - 1;
  return n;
}

/** Точка внутри полигона (луч вправо, чётность пересечений). Граница не гарантирована. */
export function pointInPolygon(px, py, points) {
  const n = vertexCount(points);
  if (n < 3) return false;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = points[2 * i], yi = points[2 * i + 1];
    const xj = points[2 * j], yj = points[2 * j + 1];
    if ((yi > py) !== (yj > py)) {
      const xCross = xj + ((py - yj) * (xi - xj)) / (yi - yj);
      if (px < xCross) inside = !inside;
    }
  }
  return inside;
}

function orient(ax, ay, bx, by, cx, cy) {
  const v = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  if (Math.abs(v) < EPS) return 0;
  return v > 0 ? 1 : -1;
}

function onSegment(ax, ay, bx, by, px, py) {
  return Math.min(ax, bx) - EPS <= px && px <= Math.max(ax, bx) + EPS
    && Math.min(ay, by) - EPS <= py && py <= Math.max(ay, by) + EPS;
}

/** Пересекаются ли отрезки AB и CD (касание считается). */
export function segmentsIntersect(ax, ay, bx, by, cx, cy, dx, dy) {
  const o1 = orient(ax, ay, bx, by, cx, cy);
  const o2 = orient(ax, ay, bx, by, dx, dy);
  const o3 = orient(cx, cy, dx, dy, ax, ay);
  const o4 = orient(cx, cy, dx, dy, bx, by);
  if (o1 !== o2 && o3 !== o4) return true;
  if (o1 === 0 && onSegment(ax, ay, bx, by, cx, cy)) return true;
  if (o2 === 0 && onSegment(ax, ay, bx, by, dx, dy)) return true;
  if (o3 === 0 && onSegment(cx, cy, dx, dy, ax, ay)) return true;
  if (o4 === 0 && onSegment(cx, cy, dx, dy, bx, by)) return true;
  return false;
}

function forEachEdge(points, fn) {
  const n = vertexCount(points);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    if (fn(points[2 * i], points[2 * i + 1], points[2 * j], points[2 * j + 1])) return true;
  }
  return false;
}

/** Прямоугольник {x, y, w, h}, расширенный на d во все стороны. */
export function inflateRect(rect, d) {
  return { x: rect.x - d, y: rect.y - d, w: rect.w + 2 * d, h: rect.h + 2 * d };
}

function pointInRect(px, py, r) {
  return px >= r.x - EPS && px <= r.x + r.w + EPS && py >= r.y - EPS && py <= r.y + r.h + EPS;
}

/** Есть ли у прямоугольников общая площадь (касание краями не считается). */
export function rectsOverlap(a, b) {
  return a.x < b.x + b.w - EPS && b.x < a.x + a.w - EPS && a.y < b.y + b.h - EPS && b.y < a.y + a.h - EPS;
}

/** Пересекает ли полигон прямоугольник (включая полное вложение в любую сторону). */
export function rectIntersectsPolygon(rect, points) {
  const n = vertexCount(points);
  if (n < 2) return false;
  for (let i = 0; i < n; i++) {
    if (pointInRect(points[2 * i], points[2 * i + 1], rect)) return true;
  }
  const corners = [
    [rect.x, rect.y], [rect.x + rect.w, rect.y],
    [rect.x + rect.w, rect.y + rect.h], [rect.x, rect.y + rect.h]
  ];
  if (n >= 3 && corners.some(([cx, cy]) => pointInPolygon(cx, cy, points))) return true;
  return forEachEdge(points, (x1, y1, x2, y2) => {
    for (let k = 0; k < 4; k++) {
      const [ax, ay] = corners[k];
      const [bx, by] = corners[(k + 1) % 4];
      if (segmentsIntersect(x1, y1, x2, y2, ax, ay, bx, by)) return true;
    }
    return false;
  });
}

/** Проходит ли отрезок AB через полигон (пересекает край или лежит внутри). */
export function segmentIntersectsPolygon(ax, ay, bx, by, points) {
  if (vertexCount(points) >= 3 && (pointInPolygon(ax, ay, points) || pointInPolygon(bx, by, points))) return true;
  return forEachEdge(points, (x1, y1, x2, y2) => segmentsIntersect(ax, ay, bx, by, x1, y1, x2, y2));
}
