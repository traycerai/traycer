/**
 * OOXML DrawingML color, fill, and line resolution.
 *
 * Resolves `schemeClr` through the slide/layout/master `clrMap` into the
 * presentation theme's `clrScheme`, handles `srgbClr`, `prstClr`, `sysClr`,
 * `scrgbClr`, and `hslClr`, and applies DrawingML color modifiers (`alpha`,
 * `tint`, `shade`, `lumMod`, `lumOff`, `satMod`, `satOff`, `comp`, `inv`,
 * `gray`).
 */
import {
  EMU_PER_PIXEL,
  type PptxDashStyle,
  type PptxFill,
  type PptxGradientStop,
  type PptxStroke,
} from "./pptx-model";
import {
  attr,
  childElements,
  childrenByName,
  firstChild,
  intAttr,
  relAttr,
  resolveInternalRel,
  type RelationshipMap,
} from "./pptx-xml";

export interface PptxThemeColors {
  readonly colors: Readonly<Record<string, string>>;
}

export type ColorMap = Readonly<Record<string, string>>;

export interface ColorContext {
  readonly theme: PptxThemeColors;
  readonly colorMap: ColorMap;
  /** Override color supplied by `a:style` (`fillRef` / `lnRef` / `fontRef`) when resolving `phClr`. */
  readonly phColor: string | null;
}

interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

const DEFAULT_THEME_COLORS: Readonly<Record<string, string>> = {
  dk1: "000000",
  lt1: "FFFFFF",
  dk2: "1F497D",
  lt2: "EEECE1",
  accent1: "4F81BD",
  accent2: "C0504D",
  accent3: "9BBB59",
  accent4: "8064A2",
  accent5: "4BACC6",
  accent6: "F79646",
  hlink: "0000FF",
  folHlink: "800080",
};

export const DEFAULT_COLOR_MAP: ColorMap = {
  bg1: "lt1",
  tx1: "dk1",
  bg2: "lt2",
  tx2: "dk2",
  accent1: "accent1",
  accent2: "accent2",
  accent3: "accent3",
  accent4: "accent4",
  accent5: "accent5",
  accent6: "accent6",
  hlink: "hlink",
  folHlink: "folHlink",
};

const PRESET_COLORS: Readonly<Record<string, string>> = {
  aliceBlue: "F0F8FF",
  antiqueWhite: "FAEBD7",
  aqua: "00FFFF",
  aquamarine: "7FFFD4",
  azure: "F0FFFF",
  beige: "F5F5DC",
  bisque: "FFE4C4",
  black: "000000",
  blanchedAlmond: "FFEBCD",
  blue: "0000FF",
  blueViolet: "8A2BE2",
  brown: "A52A2A",
  burlyWood: "DEB887",
  cadetBlue: "5F9EA0",
  chartreuse: "7FFF00",
  chocolate: "D2691E",
  coral: "FF7F50",
  cornflowerBlue: "6495ED",
  cornsilk: "FFF8DC",
  crimson: "DC143C",
  cyan: "00FFFF",
  dkBlue: "00008B",
  dkCyan: "008B8B",
  dkGoldenrod: "B8860B",
  dkGray: "A9A9A9",
  dkGreen: "006400",
  dkKhaki: "BDB76B",
  dkMagenta: "8B008B",
  dkOliveGreen: "556B2F",
  dkOrange: "FF8C00",
  dkOrchid: "9932CC",
  dkRed: "8B0000",
  dkSalmon: "E9967A",
  dkSeaGreen: "8FBC8F",
  dkSlateBlue: "483D8B",
  dkSlateGray: "2F4F4F",
  dkTurquoise: "00CED1",
  dkViolet: "9400D3",
  deepPink: "FF1493",
  deepSkyBlue: "00BFFF",
  dimGray: "696969",
  dodgerBlue: "1E90FF",
  firebrick: "B22222",
  floralWhite: "FFFAF0",
  forestGreen: "228B22",
  fuchsia: "FF00FF",
  gainsboro: "DCDCDC",
  ghostWhite: "F8F8FF",
  gold: "FFD700",
  goldenrod: "DAA520",
  gray: "808080",
  green: "008000",
  greenYellow: "ADFF2F",
  honeydew: "F0FFF0",
  hotPink: "FF69B4",
  indianRed: "CD5C5C",
  indigo: "4B0082",
  ivory: "FFFFF0",
  khaki: "F0E68C",
  lavender: "E6E6FA",
  lavenderBlush: "FFF0F5",
  lawnGreen: "7CFC00",
  lemonChiffon: "FFFACD",
  ltBlue: "ADD8E6",
  ltCoral: "F08080",
  ltCyan: "E0FFFF",
  ltGoldenrodYellow: "FAFAD2",
  ltGray: "D3D3D3",
  ltGreen: "90EE90",
  ltPink: "FFB6C1",
  ltSalmon: "FFA07A",
  ltSeaGreen: "20B2AA",
  ltSkyBlue: "87CEFA",
  ltSlateGray: "778899",
  ltSteelBlue: "B0C4DE",
  ltYellow: "FFFFE0",
  lime: "00FF00",
  limeGreen: "32CD32",
  linen: "FAF0E6",
  magenta: "FF00FF",
  maroon: "800000",
  medAquamarine: "66CDAA",
  medBlue: "0000CD",
  medOrchid: "BA55D3",
  medPurple: "9370DB",
  medSeaGreen: "3CB371",
  medSlateBlue: "7B68EE",
  medSpringGreen: "00FA9A",
  medTurquoise: "48D1CC",
  medVioletRed: "C71585",
  midnightBlue: "191970",
  mintCream: "F5FFFA",
  mistyRose: "FFE4E1",
  moccasin: "FFE4B5",
  navajoWhite: "FFDEAD",
  navy: "000080",
  oldLace: "FDF5E6",
  olive: "808000",
  oliveDrab: "6B8E23",
  orange: "FFA500",
  orangeRed: "FF4500",
  orchid: "DA70D6",
  paleGoldenrod: "EEE8AA",
  paleGreen: "98FB98",
  paleTurquoise: "AFEEEE",
  paleVioletRed: "DB7093",
  papayaWhip: "FFEFD5",
  peachPuff: "FFDAB9",
  peru: "CD853F",
  pink: "FFC0CB",
  plum: "DDA0DD",
  powderBlue: "B0E0E6",
  purple: "800080",
  red: "FF0000",
  rosyBrown: "BC8F8F",
  royalBlue: "4169E1",
  saddleBrown: "8B4513",
  salmon: "FA8072",
  sandyBrown: "F4A460",
  seaGreen: "2E8B57",
  seaShell: "FFF5EE",
  sienna: "A0522D",
  silver: "C0C0C0",
  skyBlue: "87CEEB",
  slateBlue: "6A5ACD",
  slateGray: "708090",
  snow: "FFFAFA",
  springGreen: "00FF7F",
  steelBlue: "4682B4",
  tan: "D2B48C",
  teal: "008080",
  thistle: "D8BFD8",
  tomato: "FF6347",
  turquoise: "40E0D0",
  violet: "EE82EE",
  wheat: "F5DEB3",
  white: "FFFFFF",
  whiteSmoke: "F5F5F5",
  yellow: "FFFF00",
  yellowGreen: "9ACD32",
};

function lookupOwnString(
  record: Readonly<Record<string, string>>,
  key: string,
): string | undefined {
  return Object.prototype.hasOwnProperty.call(record, key)
    ? record[key]
    : undefined;
}

function clamp01(value: number): number {
  return Math.min(Math.max(value, 0), 1);
}

function clampByte(value: number): number {
  return Math.min(Math.max(Math.round(value), 0), 255);
}

function parseHexColor(hex: string): Rgba | null {
  const clean = hex.trim().replace(/^#/, "");
  if (clean.length === 6 && /^[0-9a-fA-F]{6}$/.test(clean)) {
    return {
      r: Number.parseInt(clean.slice(0, 2), 16),
      g: Number.parseInt(clean.slice(2, 4), 16),
      b: Number.parseInt(clean.slice(4, 6), 16),
      a: 1,
    };
  }
  if (clean.length === 8 && /^[0-9a-fA-F]{8}$/.test(clean)) {
    return {
      r: Number.parseInt(clean.slice(0, 2), 16),
      g: Number.parseInt(clean.slice(2, 4), 16),
      b: Number.parseInt(clean.slice(4, 6), 16),
      a: Number.parseInt(clean.slice(6, 8), 16) / 255,
    };
  }
  return null;
}

function parseCssRgba(css: string): Rgba | null {
  if (css.startsWith("#")) return parseHexColor(css);
  const match =
    /^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)(?:\s*,\s*([0-9.]+))?\s*\)$/i.exec(
      css.trim(),
    );
  if (match === null) return null;
  const alphaGroup = match.at(4);
  return {
    r: Number.parseFloat(match[1]),
    g: Number.parseFloat(match[2]),
    b: Number.parseFloat(match[3]),
    a: alphaGroup === undefined ? 1 : Number.parseFloat(alphaGroup),
  };
}

function formatRgba(color: Rgba): string {
  const r = clampByte(color.r);
  const g = clampByte(color.g);
  const b = clampByte(color.b);
  const a = clamp01(color.a);
  if (a >= 0.999) {
    return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
  }
  return `rgba(${r}, ${g}, ${b}, ${Number(a.toFixed(3))})`;
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) {
    h = (gn - bn) / d + (gn < bn ? 6 : 0);
  } else if (max === gn) {
    h = (bn - rn) / d + 2;
  } else {
    h = (rn - gn) / d + 4;
  }
  return [h / 6, s, l];
}

function hueToRgb(p: number, q: number, t: number): number {
  let tt = t;
  if (tt < 0) tt += 1;
  if (tt > 1) tt -= 1;
  if (tt < 1 / 6) return p + (q - p) * 6 * tt;
  if (tt < 1 / 2) return q;
  if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
  return p;
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) {
    const v = clampByte(l * 255);
    return [v, v, v];
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    clampByte(hueToRgb(p, q, h + 1 / 3) * 255),
    clampByte(hueToRgb(p, q, h) * 255),
    clampByte(hueToRgb(p, q, h - 1 / 3) * 255),
  ];
}

function setRgb(target: Rgba, r: number, g: number, b: number): void {
  target.r = r;
  target.g = g;
  target.b = b;
}

function transformHsl(
  target: Rgba,
  fn: (h: number, s: number, l: number) => readonly [number, number, number],
): void {
  const [h, s, l] = rgbToHsl(target.r, target.g, target.b);
  const [nh, ns, nl] = fn(h, s, l);
  const [r, g, b] = hslToRgb(nh, ns, nl);
  setRgb(target, r, g, b);
}

type ColorModifierHandler = (target: Rgba, val: number | null) => void;

const COLOR_MODIFIERS: ReadonlyMap<string, ColorModifierHandler> = new Map<
  string,
  ColorModifierHandler
>([
  [
    "alpha",
    (t, v) => {
      if (v !== null) t.a = clamp01(v / 100_000);
    },
  ],
  [
    "alphaMod",
    (t, v) => {
      if (v !== null) t.a = clamp01(t.a * (v / 100_000));
    },
  ],
  [
    "alphaOff",
    (t, v) => {
      if (v !== null) t.a = clamp01(t.a + v / 100_000);
    },
  ],
  [
    "tint",
    (t, v) => {
      if (v === null) return;
      const f = clamp01(v / 100_000);
      setRgb(
        t,
        t.r * f + 255 * (1 - f),
        t.g * f + 255 * (1 - f),
        t.b * f + 255 * (1 - f),
      );
    },
  ],
  [
    "shade",
    (t, v) => {
      if (v === null) return;
      const f = clamp01(v / 100_000);
      setRgb(t, t.r * f, t.g * f, t.b * f);
    },
  ],
  [
    "lumMod",
    (t, v) => {
      if (v !== null)
        transformHsl(t, (h, s, l) => [h, s, clamp01(l * (v / 100_000))]);
    },
  ],
  [
    "lumOff",
    (t, v) => {
      if (v !== null)
        transformHsl(t, (h, s, l) => [h, s, clamp01(l + v / 100_000)]);
    },
  ],
  [
    "satMod",
    (t, v) => {
      if (v !== null)
        transformHsl(t, (h, s, l) => [h, clamp01(s * (v / 100_000)), l]);
    },
  ],
  [
    "satOff",
    (t, v) => {
      if (v !== null)
        transformHsl(t, (h, s, l) => [h, clamp01(s + v / 100_000), l]);
    },
  ],
  [
    "inv",
    (t) => {
      setRgb(t, 255 - t.r, 255 - t.g, 255 - t.b);
    },
  ],
  [
    "comp",
    (t) => {
      transformHsl(t, (h, s, l) => [(h + 0.5) % 1, s, l]);
    },
  ],
  [
    "gray",
    (t) => {
      const lum = clampByte(0.2126 * t.r + 0.7152 * t.g + 0.0722 * t.b);
      setRgb(t, lum, lum, lum);
    },
  ],
]);

function applyColorTransforms(base: Rgba, colorEl: Element): Rgba {
  const result: Rgba = { ...base };
  for (const mod of childElements(colorEl)) {
    const handler = COLOR_MODIFIERS.get(mod.localName);
    if (handler !== undefined) {
      handler(result, intAttr(mod, "val"));
    }
  }
  return result;
}

export function resolveColorFromParent(
  parent: Element,
  ctx: ColorContext,
): string | null {
  for (const child of childElements(parent)) {
    const resolved = resolveColorElement(child, ctx);
    if (resolved !== null) return resolved;
  }
  return null;
}

function resolveSchemeColor(element: Element, ctx: ColorContext): Rgba | null {
  const val = attr(element, "val");
  if (val === null) return null;
  if (val === "phClr") {
    return ctx.phColor !== null ? parseCssRgba(ctx.phColor) : null;
  }
  const mapped = lookupOwnString(ctx.colorMap, val) ?? val;
  const hex =
    lookupOwnString(ctx.theme.colors, mapped) ??
    lookupOwnString(ctx.theme.colors, val) ??
    lookupOwnString(DEFAULT_THEME_COLORS, mapped) ??
    lookupOwnString(DEFAULT_THEME_COLORS, val);
  return hex !== undefined ? parseHexColor(hex) : null;
}

function resolveSysColor(element: Element): Rgba {
  const last = attr(element, "lastClr");
  if (last !== null) {
    const parsed = parseHexColor(last);
    if (parsed !== null) return parsed;
  }
  return attr(element, "val") === "window"
    ? { r: 255, g: 255, b: 255, a: 1 }
    : { r: 0, g: 0, b: 0, a: 1 };
}

function linearToSrgb(linear: number): number {
  const clamped = clamp01(linear);
  return clamped <= 0.0031308
    ? 12.92 * clamped
    : 1.055 * clamped ** (1 / 2.4) - 0.055;
}

function resolveScrgbColor(element: Element): Rgba | null {
  const r = intAttr(element, "r");
  const g = intAttr(element, "g");
  const b = intAttr(element, "b");
  if (r === null || g === null || b === null) return null;
  return {
    r: clampByte(linearToSrgb(r / 100_000) * 255),
    g: clampByte(linearToSrgb(g / 100_000) * 255),
    b: clampByte(linearToSrgb(b / 100_000) * 255),
    a: 1,
  };
}

function resolveHslColor(element: Element): Rgba | null {
  const hue = intAttr(element, "hue");
  const sat = intAttr(element, "sat");
  const lum = intAttr(element, "lum");
  if (hue === null || sat === null || lum === null) return null;
  const [r, g, b] = hslToRgb(
    ((hue / 60_000) % 360) / 360,
    clamp01(sat / 100_000),
    clamp01(lum / 100_000),
  );
  return { r, g, b, a: 1 };
}

type BaseColorResolver = (element: Element, ctx: ColorContext) => Rgba | null;

const BASE_COLOR_RESOLVERS: ReadonlyMap<string, BaseColorResolver> = new Map<
  string,
  BaseColorResolver
>([
  [
    "srgbClr",
    (el) => {
      const val = attr(el, "val");
      return val !== null ? parseHexColor(val) : null;
    },
  ],
  ["schemeClr", resolveSchemeColor],
  [
    "prstClr",
    (el) => {
      const val = attr(el, "val");
      const hex =
        val !== null ? lookupOwnString(PRESET_COLORS, val) : undefined;
      return hex !== undefined ? parseHexColor(hex) : null;
    },
  ],
  ["sysClr", (el) => resolveSysColor(el)],
  ["scrgbClr", (el) => resolveScrgbColor(el)],
  ["hslClr", (el) => resolveHslColor(el)],
]);

export function resolveColorElement(
  element: Element,
  ctx: ColorContext,
): string | null {
  const resolver = BASE_COLOR_RESOLVERS.get(element.localName);
  if (resolver === undefined) return null;
  const base = resolver(element, ctx);
  if (base === null) return null;
  return formatRgba(applyColorTransforms(base, element));
}

export function resolveThemeColors(
  clrSchemeEl: Element | null,
): PptxThemeColors {
  const colors: Record<string, string> = { ...DEFAULT_THEME_COLORS };
  if (clrSchemeEl === null) return { colors };
  for (const slot of childElements(clrSchemeEl)) {
    const srgb = firstChild(slot, "srgbClr");
    const sys = firstChild(slot, "sysClr");
    const hex =
      (srgb !== null ? attr(srgb, "val") : null) ??
      (sys !== null ? attr(sys, "lastClr") : null);
    if (hex !== null && /^[0-9a-fA-F]{6}$/.test(hex.trim())) {
      colors[slot.localName] = hex.trim().toUpperCase();
    }
  }
  return { colors };
}

export function parseColorMap(
  clrMapEl: Element | null,
  fallback: ColorMap,
): ColorMap {
  if (clrMapEl === null) return fallback;
  const result: Record<string, string> = { ...fallback };
  for (const key of Object.keys(DEFAULT_COLOR_MAP)) {
    const val = attr(clrMapEl, key);
    if (val !== null) result[key] = val;
  }
  return result;
}

export function parseFillElement(
  fillEl: Element,
  ctx: ColorContext,
  rels: RelationshipMap,
  partPath: string,
): PptxFill | null {
  switch (fillEl.localName) {
    case "noFill":
      return { kind: "none" };
    case "solidFill": {
      const color = resolveColorFromParent(fillEl, ctx);
      return color !== null ? { kind: "solid", color } : { kind: "none" };
    }
    case "gradFill":
      return parseGradientFill(fillEl, ctx);
    case "blipFill": {
      const blip = firstChild(fillEl, "blip");
      const embedId = blip !== null ? relAttr(blip, "embed") : null;
      const mediaPath = resolveInternalRel(rels, embedId, partPath);
      return mediaPath !== null
        ? { kind: "image", mediaPath }
        : { kind: "none" };
    }
    case "pattFill": {
      const fg = firstChild(fillEl, "fgClr");
      const color = fg !== null ? resolveColorFromParent(fg, ctx) : null;
      return color !== null ? { kind: "solid", color } : { kind: "none" };
    }
    default:
      return null;
  }
}

export function parseFillFromParent(
  parent: Element,
  ctx: ColorContext,
  rels: RelationshipMap,
  partPath: string,
): PptxFill | null {
  const fillEl =
    firstChild(parent, "noFill") ??
    firstChild(parent, "solidFill") ??
    firstChild(parent, "gradFill") ??
    firstChild(parent, "blipFill") ??
    firstChild(parent, "pattFill");
  return fillEl !== null ? parseFillElement(fillEl, ctx, rels, partPath) : null;
}

function parseGradientFill(gradEl: Element, ctx: ColorContext): PptxFill {
  const gsLst = firstChild(gradEl, "gsLst");
  const stops: PptxGradientStop[] = [];
  if (gsLst !== null) {
    for (const gs of childrenByName(gsLst, "gs")) {
      const pos = intAttr(gs, "pos") ?? 0;
      const color = resolveColorFromParent(gs, ctx);
      if (color !== null) {
        stops.push({
          positionPercent: clamp01(pos / 100_000) * 100,
          color,
        });
      }
    }
  }
  stops.sort((a, b) => a.positionPercent - b.positionPercent);
  if (stops.length === 0) return { kind: "none" };
  if (stops.length === 1) return { kind: "solid", color: stops[0].color };

  const pathEl = firstChild(gradEl, "path");
  if (pathEl !== null) {
    return { kind: "radialGradient", stops };
  }
  const lin = firstChild(gradEl, "lin");
  // OOXML linear gradient angle is clockwise from left-to-right (0 = 90deg CSS).
  const ooxmlAngleDeg = lin !== null ? (intAttr(lin, "ang") ?? 0) / 60_000 : 0;
  const angleDeg = (ooxmlAngleDeg + 90) % 360;
  return { kind: "linearGradient", angleDeg, stops };
}

function parseDashStyle(lnEl: Element): PptxDashStyle {
  const prst = firstChild(lnEl, "prstDash");
  const val = prst !== null ? attr(prst, "val") : null;
  switch (val) {
    case "dash":
    case "dot":
    case "dashDot":
    case "lgDash":
    case "sysDot":
    case "sysDash":
      return val;
    default:
      return "solid";
  }
}

export type StrokeParseResult =
  | { readonly kind: "unspecified" }
  | { readonly kind: "none" }
  | { readonly kind: "stroke"; readonly stroke: PptxStroke };

export function parseStrokeResolution(
  lnEl: Element | null,
  ctx: ColorContext,
): StrokeParseResult {
  if (lnEl === null) return { kind: "unspecified" };
  if (firstChild(lnEl, "noFill") !== null) return { kind: "none" };
  const solid = firstChild(lnEl, "solidFill");
  let color: string | null = null;
  if (solid !== null) {
    color = resolveColorFromParent(solid, ctx);
  } else {
    const grad = firstChild(lnEl, "gradFill");
    if (grad !== null) {
      const gsLst = firstChild(grad, "gsLst");
      const firstStop = gsLst !== null ? firstChild(gsLst, "gs") : null;
      if (firstStop !== null) {
        color = resolveColorFromParent(firstStop, ctx);
      }
    }
  }
  if (color === null) return { kind: "unspecified" };
  const widthEmu = intAttr(lnEl, "w") ?? 12_700; // default 1pt
  const widthPx = Math.max(widthEmu / EMU_PER_PIXEL, 0.5);
  return {
    kind: "stroke",
    stroke: {
      widthPx,
      color,
      dash: parseDashStyle(lnEl),
    },
  };
}

export function parseStrokeElement(
  lnEl: Element | null,
  ctx: ColorContext,
): PptxStroke | null {
  const result = parseStrokeResolution(lnEl, ctx);
  return result.kind === "stroke" ? result.stroke : null;
}
