/**
 * DrawingML shape geometry (`prstGeom` and `custGeom`) to SVG path generator.
 *
 * Covers the ~25 preset shapes that show up most frequently in agent-generated
 * and corporate slide decks, plus arbitrary `a:custGeom` paths (`moveTo`,
 * `lnTo`, `cubicBezTo`, `quadBezTo`, `arcTo`, `close`). Unrecognised presets
 * fall back cleanly to the shape's filled bounding rectangle.
 */
import type { PptxCustomPath, PptxGeometry } from "./pptx-model";
import { attr, childElements, firstChild, intAttr } from "./pptx-xml";

export interface SvgPathSpec {
  readonly viewBoxWidth: number;
  readonly viewBoxHeight: number;
  readonly d: string;
  readonly fill: boolean;
  readonly stroke: boolean;
}

type Adjustments = Readonly<Record<string, number>>;
type PresetPathBuilder = (adj: Adjustments, w: number, h: number) => string;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function adjRatio(
  adjustments: Adjustments,
  name: string,
  fallback: number,
  max: number,
): number {
  if (!Object.prototype.hasOwnProperty.call(adjustments, name)) {
    return fallback;
  }
  return clamp(adjustments[name] / 100_000, 0, max);
}

function rectPath(w: number, h: number): string {
  return `M 0 0 H ${w} V ${h} H 0 Z`;
}

function roundRectPath(w: number, h: number, r: number): string {
  const rad = clamp(r, 0, Math.min(w, h) / 2);
  if (rad <= 0) return rectPath(w, h);
  return [
    `M ${rad} 0`,
    `H ${w - rad}`,
    `A ${rad} ${rad} 0 0 1 ${w} ${rad}`,
    `V ${h - rad}`,
    `A ${rad} ${rad} 0 0 1 ${w - rad} ${h}`,
    `H ${rad}`,
    `A ${rad} ${rad} 0 0 1 0 ${h - rad}`,
    `V ${rad}`,
    `A ${rad} ${rad} 0 0 1 ${rad} 0`,
    "Z",
  ].join(" ");
}

function ellipsePath(w: number, h: number): string {
  const rx = w / 2;
  const ry = h / 2;
  return `M ${rx} 0 A ${rx} ${ry} 0 1 1 ${rx} ${h} A ${rx} ${ry} 0 1 1 ${rx} 0 Z`;
}

function polygonPath(points: ReadonlyArray<readonly [number, number]>): string {
  if (points.length === 0) return "";
  const [first, ...rest] = points;
  return (
    `M ${first[0]} ${first[1]} ` +
    rest.map(([x, y]) => `L ${x} ${y}`).join(" ") +
    " Z"
  );
}

function regularPolygon(
  w: number,
  h: number,
  sides: number,
  startAngleDeg: number,
): string {
  const cx = w / 2;
  const cy = h / 2;
  const pts: Array<readonly [number, number]> = [];
  for (let i = 0; i < sides; i++) {
    const rad = ((startAngleDeg + (360 * i) / sides) * Math.PI) / 180;
    pts.push([cx + cx * Math.cos(rad), cy + cy * Math.sin(rad)]);
  }
  return polygonPath(pts);
}

function starPath(
  w: number,
  h: number,
  points: number,
  innerRatio: number,
): string {
  const cx = w / 2;
  const cy = h / 2;
  const pts: Array<readonly [number, number]> = [];
  const total = points * 2;
  for (let i = 0; i < total; i++) {
    const rad = ((-90 + (360 * i) / total) * Math.PI) / 180;
    const scale = i % 2 === 0 ? 1 : innerRatio;
    pts.push([
      cx + cx * scale * Math.cos(rad),
      cy + cy * scale * Math.sin(rad),
    ]);
  }
  return polygonPath(pts);
}

const buildRoundRect: PresetPathBuilder = (adj, w, h) =>
  roundRectPath(w, h, Math.min(w, h) * adjRatio(adj, "adj", 0.16667, 0.5));

const buildRound2SameRect: PresetPathBuilder = (adj, w, h) => {
  const minSide = Math.min(w, h);
  const r1 = minSide * adjRatio(adj, "adj1", 0.16667, 0.5);
  const r2 = minSide * adjRatio(adj, "adj2", 0, 0.5);
  return [
    `M ${r1} 0 H ${w - r1}`,
    `A ${r1} ${r1} 0 0 1 ${w} ${r1}`,
    `V ${h - r2}`,
    r2 > 0 ? `A ${r2} ${r2} 0 0 1 ${w - r2} ${h}` : `L ${w} ${h}`,
    `H ${r2}`,
    r2 > 0 ? `A ${r2} ${r2} 0 0 1 0 ${h - r2}` : `L 0 ${h}`,
    `V ${r1}`,
    `A ${r1} ${r1} 0 0 1 ${r1} 0 Z`,
  ].join(" ");
};

const buildSnip1Rect: PresetPathBuilder = (adj, w, h) => {
  const d = Math.min(w, h) * adjRatio(adj, "adj", 0.16667, 0.5);
  return polygonPath([
    [0, 0],
    [w - d, 0],
    [w, d],
    [w, h],
    [0, h],
  ]);
};

const buildSnip2SameRect: PresetPathBuilder = (adj, w, h) => {
  const minSide = Math.min(w, h);
  const d1 = minSide * adjRatio(adj, "adj1", 0.16667, 0.5);
  const d2 = minSide * adjRatio(adj, "adj2", 0, 0.5);
  return polygonPath([
    [d1, 0],
    [w - d1, 0],
    [w, d1],
    [w, h - d2],
    [w - d2, h],
    [d2, h],
    [0, h - d2],
    [0, d1],
  ]);
};

const buildDiamond: PresetPathBuilder = (_adj, w, h) =>
  polygonPath([
    [w / 2, 0],
    [w, h / 2],
    [w / 2, h],
    [0, h / 2],
  ]);

const buildParallelogram: PresetPathBuilder = (adj, w, h) => {
  const offset = Math.min(
    Math.min(w, h) * adjRatio(adj, "adj", 0.25, 1),
    w * 0.45,
  );
  return polygonPath([
    [offset, 0],
    [w, 0],
    [w - offset, h],
    [0, h],
  ]);
};

const buildTrapezoid: PresetPathBuilder = (adj, w, h) => {
  const offset = Math.min(
    Math.min(w, h) * adjRatio(adj, "adj", 0.25, 0.5),
    w * 0.45,
  );
  return polygonPath([
    [offset, 0],
    [w - offset, 0],
    [w, h],
    [0, h],
  ]);
};

const buildHexagon: PresetPathBuilder = (adj, w, h) => {
  const offset = Math.min(
    Math.min(w, h) * adjRatio(adj, "adj", 0.25, 0.5),
    w * 0.45,
  );
  return polygonPath([
    [offset, 0],
    [w - offset, 0],
    [w, h / 2],
    [w - offset, h],
    [offset, h],
    [0, h / 2],
  ]);
};

const buildOctagon: PresetPathBuilder = (adj, w, h) => {
  const d = Math.min(w, h) * adjRatio(adj, "adj", 0.29289, 0.5);
  return polygonPath([
    [d, 0],
    [w - d, 0],
    [w, d],
    [w, h - d],
    [w - d, h],
    [d, h],
    [0, h - d],
    [0, d],
  ]);
};

const buildHomePlate: PresetPathBuilder = (adj, w, h) => {
  const dx = Math.min(Math.min(w, h) * adjRatio(adj, "adj", 0.5, 1), w);
  return polygonPath([
    [0, 0],
    [w - dx, 0],
    [w, h / 2],
    [w - dx, h],
    [0, h],
  ]);
};

const buildChevron: PresetPathBuilder = (adj, w, h) => {
  const dx = Math.min(Math.min(w, h) * adjRatio(adj, "adj", 0.5, 1), w * 0.8);
  return polygonPath([
    [0, 0],
    [w - dx, 0],
    [w, h / 2],
    [w - dx, h],
    [0, h],
    [dx, h / 2],
  ]);
};

const buildRightArrow: PresetPathBuilder = (adj, w, h) => {
  const shaftHalf = (h * adjRatio(adj, "adj1", 0.5, 1)) / 2;
  const headLen = Math.min(Math.min(w, h) * adjRatio(adj, "adj2", 0.5, 1), w);
  const y1 = h / 2 - shaftHalf;
  const y2 = h / 2 + shaftHalf;
  return polygonPath([
    [0, y1],
    [w - headLen, y1],
    [w - headLen, 0],
    [w, h / 2],
    [w - headLen, h],
    [w - headLen, y2],
    [0, y2],
  ]);
};

const buildLeftArrow: PresetPathBuilder = (adj, w, h) => {
  const shaftHalf = (h * adjRatio(adj, "adj1", 0.5, 1)) / 2;
  const headLen = Math.min(Math.min(w, h) * adjRatio(adj, "adj2", 0.5, 1), w);
  const y1 = h / 2 - shaftHalf;
  const y2 = h / 2 + shaftHalf;
  return polygonPath([
    [0, h / 2],
    [headLen, 0],
    [headLen, y1],
    [w, y1],
    [w, y2],
    [headLen, y2],
    [headLen, h],
  ]);
};

const buildUpArrow: PresetPathBuilder = (adj, w, h) => {
  const shaftHalf = (w * adjRatio(adj, "adj1", 0.5, 1)) / 2;
  const headLen = Math.min(Math.min(w, h) * adjRatio(adj, "adj2", 0.5, 1), h);
  const x1 = w / 2 - shaftHalf;
  const x2 = w / 2 + shaftHalf;
  return polygonPath([
    [w / 2, 0],
    [w, headLen],
    [x2, headLen],
    [x2, h],
    [x1, h],
    [x1, headLen],
    [0, headLen],
  ]);
};

const buildDownArrow: PresetPathBuilder = (adj, w, h) => {
  const shaftHalf = (w * adjRatio(adj, "adj1", 0.5, 1)) / 2;
  const headLen = Math.min(Math.min(w, h) * adjRatio(adj, "adj2", 0.5, 1), h);
  const x1 = w / 2 - shaftHalf;
  const x2 = w / 2 + shaftHalf;
  return polygonPath([
    [x1, 0],
    [x2, 0],
    [x2, h - headLen],
    [w, h - headLen],
    [w / 2, h],
    [0, h - headLen],
    [x1, h - headLen],
  ]);
};

const buildLeftRightArrow: PresetPathBuilder = (adj, w, h) => {
  const shaftHalf = (h * adjRatio(adj, "adj1", 0.5, 1)) / 2;
  const headLen = Math.min(
    Math.min(w, h) * adjRatio(adj, "adj2", 0.5, 1),
    w / 2,
  );
  const y1 = h / 2 - shaftHalf;
  const y2 = h / 2 + shaftHalf;
  return polygonPath([
    [0, h / 2],
    [headLen, 0],
    [headLen, y1],
    [w - headLen, y1],
    [w - headLen, 0],
    [w, h / 2],
    [w - headLen, h],
    [w - headLen, y2],
    [headLen, y2],
    [headLen, h],
  ]);
};

const buildUpDownArrow: PresetPathBuilder = (adj, w, h) => {
  const shaftHalf = (w * adjRatio(adj, "adj1", 0.5, 1)) / 2;
  const headLen = Math.min(
    Math.min(w, h) * adjRatio(adj, "adj2", 0.5, 1),
    h / 2,
  );
  const x1 = w / 2 - shaftHalf;
  const x2 = w / 2 + shaftHalf;
  return polygonPath([
    [w / 2, 0],
    [w, headLen],
    [x2, headLen],
    [x2, h - headLen],
    [w, h - headLen],
    [w / 2, h],
    [0, h - headLen],
    [x1, h - headLen],
    [x1, headLen],
    [0, headLen],
  ]);
};

const buildPlus: PresetPathBuilder = (adj, w, h) => {
  const arm = Math.min(w, h) * adjRatio(adj, "adj", 0.25, 0.5);
  return polygonPath([
    [arm, 0],
    [w - arm, 0],
    [w - arm, arm],
    [w, arm],
    [w, h - arm],
    [w - arm, h - arm],
    [w - arm, h],
    [arm, h],
    [arm, h - arm],
    [0, h - arm],
    [0, arm],
    [arm, arm],
  ]);
};

const PRESET_BUILDERS: ReadonlyMap<string, PresetPathBuilder> = new Map<
  string,
  PresetPathBuilder
>([
  ["rect", (_adj, w, h) => rectPath(w, h)],
  ["flowChartProcess", (_adj, w, h) => rectPath(w, h)],
  ["roundRect", buildRoundRect],
  ["flowChartAlternateProcess", buildRoundRect],
  ["round2SameRect", buildRound2SameRect],
  ["snip1Rect", buildSnip1Rect],
  ["snip2SameRect", buildSnip2SameRect],
  ["ellipse", (_adj, w, h) => ellipsePath(w, h)],
  ["flowChartConnector", (_adj, w, h) => ellipsePath(w, h)],
  ["flowChartTerminator", (_adj, w, h) => roundRectPath(w, h, h / 2)],
  [
    "triangle",
    (adj, w, h) =>
      polygonPath([
        [w * adjRatio(adj, "adj", 0.5, 1), 0],
        [w, h],
        [0, h],
      ]),
  ],
  [
    "rtTriangle",
    (_adj, w, h) =>
      polygonPath([
        [0, 0],
        [w, h],
        [0, h],
      ]),
  ],
  ["diamond", buildDiamond],
  ["flowChartDecision", buildDiamond],
  ["parallelogram", buildParallelogram],
  ["trapezoid", buildTrapezoid],
  ["pentagon", (_adj, w, h) => regularPolygon(w, h, 5, -90)],
  ["hexagon", buildHexagon],
  ["octagon", buildOctagon],
  ["homePlate", buildHomePlate],
  ["chevron", buildChevron],
  ["rightArrow", buildRightArrow],
  ["leftArrow", buildLeftArrow],
  ["upArrow", buildUpArrow],
  ["downArrow", buildDownArrow],
  ["leftRightArrow", buildLeftRightArrow],
  ["upDownArrow", buildUpDownArrow],
  ["plus", buildPlus],
  ["mathPlus", buildPlus],
  ["star4", (adj, w, h) => starPath(w, h, 4, adjRatio(adj, "adj", 0.25, 0.5))],
  ["star5", (_adj, w, h) => starPath(w, h, 5, 0.382)],
  ["star6", (_adj, w, h) => starPath(w, h, 6, 0.5)],
  ["line", (_adj, w, h) => `M 0 0 L ${w} ${h}`],
  ["straightConnector1", (_adj, w, h) => `M 0 0 L ${w} ${h}`],
  ["bentConnector3", (_adj, w, h) => `M 0 0 H ${w * 0.5} V ${h} H ${w}`],
  [
    "wedgeRoundRectCallout",
    (_adj, w, h) => roundRectPath(w, h * 0.85, Math.min(w, h) * 0.14),
  ],
]);

const CONNECTOR_BUILDERS: ReadonlyMap<string, PresetPathBuilder> = new Map<
  string,
  PresetPathBuilder
>([
  ["line", (_adj, w, h) => `M 0 0 L ${w} ${h}`],
  ["straightConnector1", (_adj, w, h) => `M 0 0 L ${w} ${h}`],
  ["bentConnector3", (_adj, w, h) => `M 0 0 H ${w * 0.5} V ${h} H ${w}`],
]);

export function buildPresetPath(
  name: string,
  adjustments: Adjustments,
  w: number,
  h: number,
): string {
  const builder = PRESET_BUILDERS.get(name);
  return builder !== undefined ? builder(adjustments, w, h) : rectPath(w, h);
}

/**
 * Builds an open SVG path for a connector preset, falling back to a straight
 * line between the endpoints instead of a closed rectangle for unsupported
 * connector variants (such as `bentConnector4`).
 */
export function buildConnectorPath(
  name: string,
  adjustments: Adjustments,
  w: number,
  h: number,
): string {
  const builder = CONNECTOR_BUILDERS.get(name);
  return builder !== undefined
    ? builder(adjustments, w, h)
    : `M 0 0 L ${w} ${h}`;
}

interface PathCursor {
  x: number;
  y: number;
  subpathStartX: number;
  subpathStartY: number;
}

type CustomCmdHandler = (
  cmd: Element,
  cursor: PathCursor,
  commands: string[],
) => void;

function appendMoveOrLine(
  letter: "M" | "L",
  cmd: Element,
  cursor: PathCursor,
  commands: string[],
): void {
  const pt = firstChild(cmd, "pt");
  if (pt === null) return;
  cursor.x = intAttr(pt, "x") ?? cursor.x;
  cursor.y = intAttr(pt, "y") ?? cursor.y;
  if (letter === "M") {
    cursor.subpathStartX = cursor.x;
    cursor.subpathStartY = cursor.y;
  }
  commands.push(`${letter} ${cursor.x} ${cursor.y}`);
}

const CUSTOM_CMD_HANDLERS: ReadonlyMap<string, CustomCmdHandler> = new Map<
  string,
  CustomCmdHandler
>([
  ["moveTo", (cmd, cur, out) => appendMoveOrLine("M", cmd, cur, out)],
  ["lnTo", (cmd, cur, out) => appendMoveOrLine("L", cmd, cur, out)],
  [
    "cubicBezTo",
    (cmd, cur, out) => {
      const pts = childElements(cmd).filter((c) => c.localName === "pt");
      if (pts.length < 3) return;
      const x1 = intAttr(pts[0], "x") ?? cur.x;
      const y1 = intAttr(pts[0], "y") ?? cur.y;
      const x2 = intAttr(pts[1], "x") ?? cur.x;
      const y2 = intAttr(pts[1], "y") ?? cur.y;
      cur.x = intAttr(pts[2], "x") ?? cur.x;
      cur.y = intAttr(pts[2], "y") ?? cur.y;
      out.push(`C ${x1} ${y1} ${x2} ${y2} ${cur.x} ${cur.y}`);
    },
  ],
  [
    "quadBezTo",
    (cmd, cur, out) => {
      const pts = childElements(cmd).filter((c) => c.localName === "pt");
      if (pts.length < 2) return;
      const x1 = intAttr(pts[0], "x") ?? cur.x;
      const y1 = intAttr(pts[0], "y") ?? cur.y;
      cur.x = intAttr(pts[1], "x") ?? cur.x;
      cur.y = intAttr(pts[1], "y") ?? cur.y;
      out.push(`Q ${x1} ${y1} ${cur.x} ${cur.y}`);
    },
  ],
  [
    "arcTo",
    (cmd, cur, out) => {
      const rx = intAttr(cmd, "wR") ?? 0;
      const ry = intAttr(cmd, "hR") ?? 0;
      if (rx <= 0 || ry <= 0) return;
      const stAng = ((intAttr(cmd, "stAng") ?? 0) / 60_000) * (Math.PI / 180);
      const swAng = ((intAttr(cmd, "swAng") ?? 0) / 60_000) * (Math.PI / 180);
      if (swAng === 0) return;
      const cx = cur.x - rx * Math.cos(stAng);
      const cy = cur.y - ry * Math.sin(stAng);
      const sweep = swAng >= 0 ? 1 : 0;
      const endAng = stAng + swAng;
      if (Math.abs(swAng) >= 2 * Math.PI - 1e-6) {
        const halfAng = stAng + (swAng >= 0 ? Math.PI : -Math.PI);
        const midX = cx + rx * Math.cos(halfAng);
        const midY = cy + ry * Math.sin(halfAng);
        cur.x = cx + rx * Math.cos(endAng);
        cur.y = cy + ry * Math.sin(endAng);
        out.push(
          `A ${rx} ${ry} 0 0 ${sweep} ${midX.toFixed(2)} ${midY.toFixed(2)}`,
          `A ${rx} ${ry} 0 0 ${sweep} ${cur.x.toFixed(2)} ${cur.y.toFixed(2)}`,
        );
        return;
      }
      cur.x = cx + rx * Math.cos(endAng);
      cur.y = cy + ry * Math.sin(endAng);
      const largeArc = Math.abs(swAng) > Math.PI ? 1 : 0;
      out.push(
        `A ${rx} ${ry} 0 ${largeArc} ${sweep} ${cur.x.toFixed(2)} ${cur.y.toFixed(2)}`,
      );
    },
  ],
  [
    "close",
    (_cmd, cur, out) => {
      cur.x = cur.subpathStartX;
      cur.y = cur.subpathStartY;
      out.push("Z");
    },
  ],
]);

function parseCustomPathElement(
  pathEl: Element,
  fallbackW: number,
  fallbackH: number,
): PptxCustomPath | null {
  const pw = intAttr(pathEl, "w") ?? Math.max(Math.round(fallbackW), 1);
  const ph = intAttr(pathEl, "h") ?? Math.max(Math.round(fallbackH), 1);
  const fillAttr = attr(pathEl, "fill");
  const strokeAttr = attr(pathEl, "stroke");
  const commands: string[] = [];
  const cursor: PathCursor = { x: 0, y: 0, subpathStartX: 0, subpathStartY: 0 };

  for (const cmd of childElements(pathEl)) {
    const handler = CUSTOM_CMD_HANDLERS.get(cmd.localName);
    if (handler !== undefined) handler(cmd, cursor, commands);
  }
  if (commands.length === 0) return null;
  return {
    width: Math.max(pw, 1),
    height: Math.max(ph, 1),
    d: commands.join(" "),
    fill: fillAttr !== "none",
    stroke: strokeAttr !== "0" && strokeAttr !== "false",
  };
}

export function parseCustomGeometry(
  custGeomEl: Element,
  fallbackW: number,
  fallbackH: number,
): readonly PptxCustomPath[] {
  const pathLst = firstChild(custGeomEl, "pathLst");
  if (pathLst === null) return [];
  const paths: PptxCustomPath[] = [];
  for (const pathEl of childElements(pathLst)) {
    if (pathEl.localName !== "path") continue;
    const parsed = parseCustomPathElement(pathEl, fallbackW, fallbackH);
    if (parsed !== null) paths.push(parsed);
  }
  return paths;
}

export function geometryToSvgPaths(
  geometry: PptxGeometry,
  widthPx: number,
  heightPx: number,
): readonly SvgPathSpec[] {
  const safeW = Math.max(widthPx, 1);
  const safeH = Math.max(heightPx, 1);
  if (geometry.kind === "custom") {
    return geometry.paths.map((p) => ({
      viewBoxWidth: p.width,
      viewBoxHeight: p.height,
      d: p.d,
      fill: p.fill,
      stroke: p.stroke,
    }));
  }
  const isOpenLine =
    geometry.name === "line" ||
    geometry.name === "straightConnector1" ||
    geometry.name === "bentConnector3";
  return [
    {
      viewBoxWidth: safeW,
      viewBoxHeight: safeH,
      d: buildPresetPath(geometry.name, geometry.adjustments, safeW, safeH),
      fill: !isOpenLine,
      stroke: true,
    },
  ];
}
