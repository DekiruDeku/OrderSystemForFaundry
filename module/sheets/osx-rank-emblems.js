/* Знак ранга на листе бойца X: эмблема отряда под числом ранга.
   Основа — минимализм Дельты: одна плоская фигура из прямых, внутренняя линия на отступе, просветы — малые треугольники.
   Формы повторяют знаки из рулбука («Устройство ОПБСАН»): Λ с треугольником внутри, B, строчная γ с петлёй,
   треугольник Дельты, E на перекрестии, строчная ζ, η, ϑ; бонус — противогаз с кроличьими ушами.
   Внутренняя линия строится из того же контура: обводка, обрезанная по фигуре, и вторая обводка цветом заливки поверх.
   holes — просветы: вырезаются из фигуры (evenodd) и заливаются тёмным, иначе сквозь них просвечивает свечение знака.
   line — ширины двух обводок (отступ линии), если знаку нужен свой.
   Координаты в viewBox 0 0 100 92, как у прежнего треугольника. num — центр числа в процентах ширины/высоты знака:
   число стоит на свободном месте у края и выходит за него, чтобы не закрывать форму буквы.
   Выбор хранится во флаге актёра flags.Order.rankEmblem; по умолчанию «Дельта» (прежний треугольник). */

export const RANK_EMBLEM_FLAG = "rankEmblem";
export const DEFAULT_RANK_EMBLEM = "delta";

export const RANK_EMBLEMS = [
  {
    // Λ без перекладины, в просвете малый треугольник
    id: "alpha", label: "Альфа", num: [82, 82],
    d: "M50 1L99 91H73L50 47L27 91H1Z M50 58L61 79H39Z"
  },
  {
    // B из двух клиньев, просветы — треугольники
    id: "beta", label: "Бета", num: [82, 84],
    d: "M6 1H58L86 23L64 45L90 68L64 91H6Z",
    holes: "M28 13V35L62 24Z M28 55V79L66 67Z"
  },
  {
    // строчная γ: два плеча и петля с треугольным просветом
    id: "gamma", label: "Гамма", num: [88, 82],
    d: "M2 2H26L50 42L74 2H98L62 58L72 72L50 92L28 72L38 58Z",
    holes: "M42 66H58L50 80Z"
  },
  {
    id: "delta", label: "Дельта", num: [76, 76], line: [17, 14],
    d: "M3 4H97L50 89Z"
  },
  {
    // E на перекрестии: ножка с остриями вверх и вниз
    id: "epsilon", label: "Эпсилон", num: [82, 84],
    d: "M25 0L36 12H94L88 28H36V38H80L74 54H36V64H94L88 80H36L25 92L14 80V12Z"
  },
  {
    // строчная ζ: верхний штрих с крючком, диагональ, нижний штрих с хвостом вниз
    id: "zeta", label: "Дзета", num: [26, 44],
    d: "M18 4H80L94 0L86 18L36 58H62L76 64V78L66 91L62 78H22L10 68V56L58 18H18Z"
  },
  {
    // строчная η: засечка, арка и длинная правая ножка
    id: "eta", label: "Эта", num: [50, 74],
    d: "M6 12L28 3V14L40 4H78L94 20V92L72 82V30L64 24H44L28 36V64H6Z"
  },
  {
    // ϑ: петля с треугольным просветом, штрих вправо, ножка с пяткой влево
    id: "theta", label: "Тета", num: [86, 80],
    d: "M30 2H64L80 16V34H97L91 48H80V80L68 91H38L44 79H58V50H30L14 36V18Z",
    holes: "M32 15H62L47 37Z"
  },
  {
    // противогаз с кроличьими ушами: круглые стёкла, коробка фильтра снизу
    id: "rabbit", label: "Кролик", num: [84, 86],
    d: "M10 56L20 38L14 3L25 0L38 36H62L75 0L86 3L80 38L90 56L84 72L66 80L62 92H38L34 80L16 72Z",
    holes: "M23 55a8 8 0 1 0 16 0a8 8 0 1 0 -16 0Z M61 55a8 8 0 1 0 16 0a8 8 0 1 0 -16 0Z",
    detail: '<path class="osx-rank-ink-line" d="M43 86H57"/>'
  }
];

const byId = new Map(RANK_EMBLEMS.map((e) => [e.id, e]));

export function getRankEmblem(id) {
  return byId.get(String(id ?? "")) ?? byId.get(DEFAULT_RANK_EMBLEM);
}

/**
 * SVG знака. uid нужен для id обрезки: на столе могут быть открыты несколько листов с разными знаками.
 * cls — класс корневого svg.
 */
export function rankEmblemSvg(id, uid = "x", cls = "osx-rank-shape") {
  const e = getRankEmblem(id);
  const clip = `osxrk-${String(uid).replace(/[^\w-]/g, "")}-${e.id}`;
  const line = e.line ? ` style="--rk-line: ${e.line[0]}; --rk-cover: ${e.line[1]};"` : "";
  const d = e.holes ? `${e.d} ${e.holes}` : e.d;
  return `<svg class="${cls}" viewBox="0 0 100 92" aria-hidden="true" focusable="false" data-emblem="${e.id}"${line}>`
    + `<defs><clipPath id="${clip}"><path d="${d}" clip-rule="evenodd"/></clipPath></defs>`
    + `<path class="osx-rank-fill" d="${d}" fill-rule="evenodd"/>`
    + (e.holes ? `<path class="osx-rank-hole" d="${e.holes}"/>` : "")
    + `<g clip-path="url(#${clip})"><path class="osx-rank-line" d="${d}"/><path class="osx-rank-cover" d="${d}"/></g>`
    + (e.detail ?? "")
    + `</svg>`;
}
