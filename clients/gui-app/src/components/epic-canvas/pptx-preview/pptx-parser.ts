/**
 * OOXML `.pptx` parser that resolves presentation themes, slide masters,
 * slide layouts, placeholder geometry/style inheritance, text run cascades,
 * shapes, pictures, connectors, tables, groups, and hyperlinks into the typed
 * `PptxPresentation` model.
 */
import {
  DEFAULT_COLOR_MAP,
  parseColorMap,
  parseFillElement,
  parseFillFromParent,
  parseStrokeElement,
  parseStrokeResolution,
  resolveColorFromParent,
  resolveThemeColors,
  type ColorContext,
  type ColorMap,
  type PptxThemeColors,
} from "./pptx-color";
import {
  EMU_PER_PIXEL,
  HUNDREDTH_PT_TO_PX,
  type PptxBoxTransform,
  type PptxBullet,
  type PptxElement,
  type PptxFill,
  type PptxGeometry,
  type PptxImageCrop,
  type PptxLink,
  type PptxParagraph,
  type PptxPresentation,
  type PptxRun,
  type PptxSlide,
  type PptxStroke,
  type PptxTableCell,
  type PptxTableRow,
  type PptxTextAlign,
  type PptxTextBody,
  type PptxVerticalAnchor,
} from "./pptx-model";
import { parseCustomGeometry } from "./pptx-shapes";
import {
  attr,
  boolAttr,
  childElements,
  childrenByName,
  firstChild,
  intAttr,
  parseOoxmlXml,
  parseRelationships,
  relAttr,
  relsPathForPart,
  resolveInternalRel,
  sanitizeExternalLinkUrl,
  type RelationshipMap,
} from "./pptx-xml";
import { MAX_PPTX_SLIDES, type PptxArchive } from "./pptx-zip";

const DEFAULT_SLIDE_WIDTH_PX = 960; // 10 in @ 96 dpi (standard 4:3 fallback)
const DEFAULT_SLIDE_HEIGHT_PX = 540; // 16:9 fallback
const DEFAULT_FONT_SIZE_PX = 18 * (96 / 72);
const MAX_GROUP_DEPTH = 16;
const YIELD_INTERVAL_MS = 8;
export const MAX_PPTX_TOTAL_ELEMENTS = 10_000;
const MAX_PPTX_TOTAL_TEXT_NODES = 50_000;

interface ElementBudget {
  count: number;
  textNodes: number;
}

function chargeElementBudget(budget: ElementBudget, units: number): void {
  budget.count += units;
  if (budget.count > MAX_PPTX_TOTAL_ELEMENTS) {
    throw new Error("Presentation exceeds the maximum element count");
  }
}

function chargeTextNodeBudget(budget: ElementBudget, units: number): void {
  budget.textNodes += units;
  if (budget.textNodes > MAX_PPTX_TOTAL_TEXT_NODES) {
    throw new Error("Presentation exceeds the maximum element count");
  }
}

const DEFAULT_INSET_LR_PX = 91_440 / EMU_PER_PIXEL; // 0.1 in
const DEFAULT_INSET_TB_PX = 45_720 / EMU_PER_PIXEL; // 0.05 in

const REL_TYPE_SLIDE_LAYOUT = "/slideLayout";
const REL_TYPE_SLIDE_MASTER = "/slideMaster";
const REL_TYPE_THEME = "/theme";

interface ThemeFonts {
  readonly majorLatin: string;
  readonly minorLatin: string;
  readonly majorEa: string;
  readonly minorEa: string;
  readonly majorCs: string;
  readonly minorCs: string;
}

interface ParsedTheme {
  readonly partPath: string;
  readonly rels: RelationshipMap;
  readonly colors: PptxThemeColors;
  readonly fonts: ThemeFonts;
  readonly fillStyles: readonly Element[];
  readonly lineStyles: readonly Element[];
  readonly bgFillStyles: readonly Element[];
}

interface PlaceholderIndex {
  readonly byTypeAndIdx: ReadonlyMap<string, PlaceholderTemplate>;
  readonly byIdx: ReadonlyMap<number, PlaceholderTemplate>;
  readonly byType: ReadonlyMap<string, PlaceholderTemplate>;
}

interface PlaceholderTemplate {
  readonly type: string | null;
  readonly idx: number | null;
  readonly xfrm: PptxBoxTransform | null;
  readonly geometry: PptxGeometry | null;
  readonly spPr: Element | null;
  readonly styleEl: Element | null;
  readonly bodyPr: Element | null;
  readonly lstStyle: Element | null;
}

interface MasterTextStyles {
  readonly titleStyle: Element | null;
  readonly bodyStyle: Element | null;
  readonly otherStyle: Element | null;
}

interface ParsedMaster {
  readonly partPath: string;
  readonly rels: RelationshipMap;
  readonly theme: ParsedTheme;
  readonly colorMap: ColorMap;
  readonly bgEl: Element | null;
  readonly txStyles: MasterTextStyles;
  readonly placeholders: PlaceholderIndex;
  readonly spTree: Element | null;
}

interface ParsedLayout {
  readonly partPath: string;
  readonly rels: RelationshipMap;
  readonly master: ParsedMaster;
  readonly colorMap: ColorMap;
  readonly bgEl: Element | null;
  readonly showMasterSp: boolean;
  readonly placeholders: PlaceholderIndex;
  readonly spTree: Element | null;
}

interface PartialRunStyle {
  readonly fontFamily: string | null;
  readonly fontSizePx: number | null;
  readonly bold: boolean | null;
  readonly italic: boolean | null;
  readonly underline: boolean | null;
  readonly strikethrough: boolean | null;
  readonly color: string | null;
  readonly baselinePercent: number | null;
}

interface PartialParagraphStyle {
  readonly align: PptxTextAlign | null;
  readonly marginLeftPx: number | null;
  readonly indentPx: number | null;
  readonly spaceBeforePx: number | null;
  readonly spaceAfterPx: number | null;
  readonly lineHeight: number | null;
  readonly bullet: PptxBullet | null;
  readonly defRPr: Element | null;
}

interface SlideParseContext {
  readonly slideIndex: number;
  readonly authoredSlideNumber: number;
  readonly totalSlides: number;
  readonly slidePathToNumber: ReadonlyMap<string, number>;
  readonly elementBudget: ElementBudget;
  readonly partPath: string;
  readonly rels: RelationshipMap;
  readonly theme: ParsedTheme;
  readonly colorMap: ColorMap;
  readonly layout: ParsedLayout | null;
  readonly master: ParsedMaster | null;
  readonly defaultTextStyle: Element | null;
}

const DEFAULT_THEME: ParsedTheme = {
  partPath: "ppt/theme/theme1.xml",
  rels: new Map(),
  colors: resolveThemeColors(null),
  fonts: {
    majorLatin: "Calibri, Arial, sans-serif",
    minorLatin: "Calibri, Arial, sans-serif",
    majorEa: "sans-serif",
    minorEa: "sans-serif",
    majorCs: "sans-serif",
    minorCs: "sans-serif",
  },
  fillStyles: [],
  lineStyles: [],
  bgFillStyles: [],
};

function yieldToMain(): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
}

function emuToPx(emu: number): number {
  return emu / EMU_PER_PIXEL;
}

function resolveThemeFont(typeface: string, fonts: ThemeFonts): string {
  switch (typeface) {
    case "+mj-lt":
      return fonts.majorLatin;
    case "+mn-lt":
      return fonts.minorLatin;
    case "+mj-ea":
      return fonts.majorEa;
    case "+mn-ea":
      return fonts.minorEa;
    case "+mj-cs":
      return fonts.majorCs;
    case "+mn-cs":
      return fonts.minorCs;
    default:
      return typeface;
  }
}

function parseThemeXml(
  xmlText: string | null,
  partPath: string,
  rels: RelationshipMap,
): ParsedTheme {
  if (xmlText === null) return DEFAULT_THEME;
  const doc = parseOoxmlXml(xmlText);
  const themeElements = firstChild(doc.documentElement, "themeElements");
  if (themeElements === null) return DEFAULT_THEME;

  const clrScheme = firstChild(themeElements, "clrScheme");
  const colors = resolveThemeColors(clrScheme);

  const fontScheme = firstChild(themeElements, "fontScheme");
  const readFont = (
    groupName: string,
    childName: string,
    fallback: string,
  ): string => {
    if (fontScheme === null) return fallback;
    const group = firstChild(fontScheme, groupName);
    const entry = group !== null ? firstChild(group, childName) : null;
    const tf = entry !== null ? attr(entry, "typeface") : null;
    return tf !== null && tf.trim().length > 0 ? tf.trim() : fallback;
  };
  const fonts: ThemeFonts = {
    majorLatin: readFont("majorFont", "latin", DEFAULT_THEME.fonts.majorLatin),
    minorLatin: readFont("minorFont", "latin", DEFAULT_THEME.fonts.minorLatin),
    majorEa: readFont("majorFont", "ea", DEFAULT_THEME.fonts.majorEa),
    minorEa: readFont("minorFont", "ea", DEFAULT_THEME.fonts.minorEa),
    majorCs: readFont("majorFont", "cs", DEFAULT_THEME.fonts.majorCs),
    minorCs: readFont("minorFont", "cs", DEFAULT_THEME.fonts.minorCs),
  };

  const fmtScheme = firstChild(themeElements, "fmtScheme");
  const fillStyleLst =
    fmtScheme !== null ? firstChild(fmtScheme, "fillStyleLst") : null;
  const lnStyleLst =
    fmtScheme !== null ? firstChild(fmtScheme, "lnStyleLst") : null;
  const bgFillStyleLst =
    fmtScheme !== null ? firstChild(fmtScheme, "bgFillStyleLst") : null;

  return {
    partPath,
    rels,
    colors,
    fonts,
    fillStyles: fillStyleLst !== null ? childElements(fillStyleLst) : [],
    lineStyles: lnStyleLst !== null ? childElements(lnStyleLst) : [],
    bgFillStyles: bgFillStyleLst !== null ? childElements(bgFillStyleLst) : [],
  };
}

function parseXfrm(xfrmEl: Element | null): PptxBoxTransform | null {
  if (xfrmEl === null) return null;
  const off = firstChild(xfrmEl, "off");
  const ext = firstChild(xfrmEl, "ext");
  if (off === null || ext === null) return null;
  const x = intAttr(off, "x");
  const y = intAttr(off, "y");
  const cx = intAttr(ext, "cx");
  const cy = intAttr(ext, "cy");
  if (x === null || y === null || cx === null || cy === null) return null;
  const rotRaw = intAttr(xfrmEl, "rot") ?? 0;
  return {
    x: emuToPx(x),
    y: emuToPx(y),
    width: emuToPx(cx),
    height: emuToPx(cy),
    rotationDeg: rotRaw / 60_000,
    flipH: boolAttr(xfrmEl, "flipH") === true,
    flipV: boolAttr(xfrmEl, "flipV") === true,
  };
}

function parsePresetAdjustments(avLst: Element | null): Record<string, number> {
  const adjustments: Record<string, number> = {};
  if (avLst === null) return adjustments;
  for (const gd of childrenByName(avLst, "gd")) {
    const gdName = attr(gd, "name");
    const fmla = attr(gd, "fmla");
    if (gdName === null || fmla === null) continue;
    const match = /^val\s+(-?\d+)$/.exec(fmla.trim());
    if (match !== null) {
      adjustments[gdName] = Number.parseInt(match[1], 10);
    }
  }
  return adjustments;
}

function parseGeometry(
  spPr: Element | null,
  fallbackW: number,
  fallbackH: number,
): PptxGeometry | null {
  if (spPr === null) return null;
  const prst = firstChild(spPr, "prstGeom");
  if (prst !== null) {
    return {
      kind: "preset",
      name: attr(prst, "prst") ?? "rect",
      adjustments: parsePresetAdjustments(firstChild(prst, "avLst")),
    };
  }
  const cust = firstChild(spPr, "custGeom");
  if (cust !== null) {
    const paths = parseCustomGeometry(cust, fallbackW, fallbackH);
    if (paths.length > 0) return { kind: "custom", paths };
  }
  return null;
}

interface PlaceholderKey {
  readonly type: string | null;
  readonly idx: number | null;
}

function parsePlaceholderIdx(element: Element): number | null {
  const parsed = intAttr(element, "idx");
  return parsed !== null && parsed >= 0 ? parsed : null;
}

function placeholderInfoOf(shapeEl: Element): PlaceholderKey | null {
  const nvSpPr =
    firstChild(shapeEl, "nvSpPr") ??
    firstChild(shapeEl, "nvPicPr") ??
    firstChild(shapeEl, "nvGraphicFramePr");
  if (nvSpPr === null) return null;
  const nvPr = firstChild(nvSpPr, "nvPr");
  if (nvPr === null) return null;
  const ph = firstChild(nvPr, "ph");
  if (ph === null) return null;
  return {
    type: attr(ph, "type"),
    idx: parsePlaceholderIdx(ph),
  };
}

function buildPlaceholderTemplate(
  sp: Element,
  ph: PlaceholderKey,
): PlaceholderTemplate {
  const spPr = firstChild(sp, "spPr");
  const xfrm = parseXfrm(spPr !== null ? firstChild(spPr, "xfrm") : null);
  const geometry = parseGeometry(spPr, xfrm?.width ?? 100, xfrm?.height ?? 100);
  const txBody = firstChild(sp, "txBody");
  return {
    type: ph.type,
    idx: ph.idx,
    xfrm,
    geometry,
    spPr,
    styleEl: firstChild(sp, "style"),
    bodyPr: txBody !== null ? firstChild(txBody, "bodyPr") : null,
    lstStyle: txBody !== null ? firstChild(txBody, "lstStyle") : null,
  };
}

function extractPlaceholders(spTree: Element | null): PlaceholderIndex {
  const byTypeAndIdx = new Map<string, PlaceholderTemplate>();
  const byIdx = new Map<number, PlaceholderTemplate>();
  const byType = new Map<string, PlaceholderTemplate>();
  if (spTree === null) return { byTypeAndIdx, byIdx, byType };

  for (const sp of childrenByName(spTree, "sp")) {
    const ph = placeholderInfoOf(sp);
    if (ph === null) continue;
    const template = buildPlaceholderTemplate(sp, ph);
    const effectiveType = ph.type ?? "body";
    const typeIdxKey = `${effectiveType}:${ph.idx ?? 0}`;
    if (!byTypeAndIdx.has(typeIdxKey)) {
      byTypeAndIdx.set(typeIdxKey, template);
    }
    if (ph.idx !== null && !byIdx.has(ph.idx)) {
      byIdx.set(ph.idx, template);
    }
    if (!byType.has(effectiveType)) {
      byType.set(effectiveType, template);
    }
  }
  return { byTypeAndIdx, byIdx, byType };
}

function lookupLayoutPlaceholder(
  index: PlaceholderIndex,
  ph: PlaceholderKey,
): PlaceholderTemplate | null {
  const effectiveIdx = ph.idx ?? 0;
  if (ph.type !== null) {
    const exactTypeAndIdx = index.byTypeAndIdx.get(
      `${ph.type}:${effectiveIdx}`,
    );
    if (exactTypeAndIdx !== undefined) return exactTypeAndIdx;
    if (ph.idx !== null) {
      const byExplicitIdx = index.byIdx.get(ph.idx);
      if (byExplicitIdx !== undefined) return byExplicitIdx;
    }
    return index.byType.get(ph.type) ?? null;
  }
  return index.byIdx.get(effectiveIdx) ?? index.byType.get("body") ?? null;
}

function lookupMasterPlaceholder(
  index: PlaceholderIndex,
  ph: PlaceholderKey,
): PlaceholderTemplate | null {
  if (ph.idx !== null) {
    const exact = index.byIdx.get(ph.idx);
    if (exact !== undefined) return exact;
  }
  if (ph.type !== null) {
    const byT = index.byType.get(ph.type);
    if (byT !== undefined) return byT;
    if (ph.type === "ctrTitle") {
      return index.byType.get("title") ?? null;
    }
    if (ph.type === "subTitle" || ph.type === "obj") {
      return index.byType.get("body") ?? null;
    }
    return null;
  }
  return index.byType.get("body") ?? null;
}

interface PartStyleContext {
  readonly theme: ParsedTheme;
  readonly colorMap: ColorMap;
  readonly rels: RelationshipMap;
  readonly partPath: string;
}

function lookupThemeFillNode(theme: ParsedTheme, idx: number): Element | null {
  const styleList = idx >= 1001 ? theme.bgFillStyles : theme.fillStyles;
  const listIndex = idx >= 1001 ? idx - 1001 : idx - 1;
  return listIndex >= 0 && listIndex < styleList.length
    ? styleList[listIndex]
    : null;
}

function evaluateThemeStyleFillNode(
  styleNode: Element,
  refColor: string | null,
  partCtx: PartStyleContext,
): PptxFill | null {
  const ctx: ColorContext = {
    theme: partCtx.theme.colors,
    colorMap: partCtx.colorMap,
    phColor: refColor,
  };
  const parsed = parseFillElement(
    styleNode,
    ctx,
    partCtx.theme.rels,
    partCtx.theme.partPath,
  );
  if (parsed === null) return null;
  if (styleNode.localName === "gradFill" && parsed.kind === "none") {
    return null;
  }
  return parsed;
}

function resolveStyleFill(
  styleEl: Element | null,
  partCtx: PartStyleContext,
): PptxFill | null {
  if (styleEl === null) return null;
  const fillRef = firstChild(styleEl, "fillRef");
  if (fillRef === null) return null;
  const idx = intAttr(fillRef, "idx") ?? 0;
  if (idx <= 0) return null;
  const refColor = resolveColorFromParent(fillRef, {
    theme: partCtx.theme.colors,
    colorMap: partCtx.colorMap,
    phColor: null,
  });
  const styleNode = lookupThemeFillNode(partCtx.theme, idx);
  if (styleNode !== null) {
    const evaluated = evaluateThemeStyleFillNode(styleNode, refColor, partCtx);
    if (evaluated !== null) return evaluated;
  }
  return refColor !== null ? { kind: "solid", color: refColor } : null;
}

function resolveStyleStroke(
  styleEl: Element | null,
  theme: ParsedTheme,
  colorMap: ColorMap,
): PptxStroke | null {
  if (styleEl === null) return null;
  const lnRef = firstChild(styleEl, "lnRef");
  if (lnRef === null) return null;
  const idx = intAttr(lnRef, "idx") ?? 0;
  if (idx <= 0) return null;
  const refColor = resolveColorFromParent(lnRef, {
    theme: theme.colors,
    colorMap,
    phColor: null,
  });
  const lnStyle =
    idx - 1 >= 0 && idx - 1 < theme.lineStyles.length
      ? theme.lineStyles[idx - 1]
      : null;
  if (lnStyle === null) {
    return refColor !== null
      ? { widthPx: 1, color: refColor, dash: "solid" }
      : null;
  }
  const resolved = parseStrokeResolution(lnStyle, {
    theme: theme.colors,
    colorMap,
    phColor: refColor,
  });
  return resolved.kind === "stroke" ? resolved.stroke : null;
}

function resolveStyleFontColor(
  styleEl: Element | null,
  theme: ParsedTheme,
  colorMap: ColorMap,
): string | null {
  if (styleEl === null) return null;
  const fontRef = firstChild(styleEl, "fontRef");
  if (fontRef === null) return null;
  return resolveColorFromParent(fontRef, {
    theme: theme.colors,
    colorMap,
    phColor: null,
  });
}

function parseBackgroundElement(
  bgEl: Element | null,
  partCtx: PartStyleContext,
): PptxFill | null {
  if (bgEl === null) return null;
  const bgPr = firstChild(bgEl, "bgPr");
  if (bgPr !== null) {
    return parseFillFromParent(
      bgPr,
      {
        theme: partCtx.theme.colors,
        colorMap: partCtx.colorMap,
        phColor: null,
      },
      partCtx.rels,
      partCtx.partPath,
    );
  }
  const bgRef = firstChild(bgEl, "bgRef");
  if (bgRef === null) return null;
  const idx = intAttr(bgRef, "idx") ?? 0;
  const refColor = resolveColorFromParent(bgRef, {
    theme: partCtx.theme.colors,
    colorMap: partCtx.colorMap,
    phColor: null,
  });
  const styleNode = lookupThemeFillNode(partCtx.theme, idx);
  if (styleNode !== null) {
    const evaluated = evaluateThemeStyleFillNode(styleNode, refColor, partCtx);
    if (evaluated !== null) return evaluated;
  }
  return refColor !== null ? { kind: "solid", color: refColor } : null;
}

function parseShowJumpAction(
  action: string,
  ctx: SlideParseContext,
): PptxLink | null {
  if (!action.startsWith("ppaction://hlinkshowjump")) return null;
  const lower = action.toLowerCase();
  if (lower.includes("jump=nextslide")) {
    return {
      kind: "slide",
      slideNumber: Math.min(ctx.slideIndex + 1, ctx.totalSlides),
    };
  }
  if (lower.includes("jump=previousslide")) {
    return { kind: "slide", slideNumber: Math.max(ctx.slideIndex - 1, 1) };
  }
  if (lower.includes("jump=firstslide"))
    return { kind: "slide", slideNumber: 1 };
  if (lower.includes("jump=lastslide")) {
    return { kind: "slide", slideNumber: Math.max(ctx.totalSlides, 1) };
  }
  return null;
}

function resolveSlideTargetByRel(
  relId: string | null,
  ctx: SlideParseContext,
): PptxLink | null {
  const targetPath = resolveInternalRel(ctx.rels, relId, ctx.partPath);
  if (targetPath === null) return null;
  const slideNum = ctx.slidePathToNumber.get(targetPath);
  return slideNum !== undefined
    ? { kind: "slide", slideNumber: slideNum }
    : null;
}

function parseLink(
  hlinkEl: Element | null,
  ctx: SlideParseContext,
): PptxLink | null {
  if (hlinkEl === null) return null;
  const action = attr(hlinkEl, "action");
  if (action !== null) {
    const showJump = parseShowJumpAction(action, ctx);
    if (showJump !== null) return showJump;
    if (action.startsWith("ppaction://hlinksldjump")) {
      const target = resolveSlideTargetByRel(relAttr(hlinkEl, "id"), ctx);
      if (target !== null) return target;
    }
  }
  const relId = relAttr(hlinkEl, "id");
  if (relId === null) return null;
  const rel = ctx.rels.get(relId);
  if (rel === undefined) return null;
  if (rel.external) {
    const safeUrl = sanitizeExternalLinkUrl(rel.target);
    return safeUrl !== null ? { kind: "external", href: safeUrl } : null;
  }
  return resolveSlideTargetByRel(relId, ctx);
}

function parseRunStyleFromElement(
  rPr: Element | null,
  ctx: ColorContext,
  fonts: ThemeFonts,
): PartialRunStyle {
  if (rPr === null) {
    return {
      fontFamily: null,
      fontSizePx: null,
      bold: null,
      italic: null,
      underline: null,
      strikethrough: null,
      color: null,
      baselinePercent: null,
    };
  }
  const sz = intAttr(rPr, "sz");
  const latin = firstChild(rPr, "latin");
  const ea = firstChild(rPr, "ea");
  const cs = firstChild(rPr, "cs");
  const rawTypeface =
    (latin !== null ? attr(latin, "typeface") : null) ??
    (ea !== null ? attr(ea, "typeface") : null) ??
    (cs !== null ? attr(cs, "typeface") : null);
  const fontFamily =
    rawTypeface !== null && rawTypeface.trim().length > 0
      ? resolveThemeFont(rawTypeface.trim(), fonts)
      : null;

  const solidFill = firstChild(rPr, "solidFill");
  const color =
    solidFill !== null ? resolveColorFromParent(solidFill, ctx) : null;
  const uAttr = attr(rPr, "u");
  const strikeAttr = attr(rPr, "strike");
  const baselineRaw = intAttr(rPr, "baseline");

  return {
    fontFamily,
    fontSizePx: sz !== null && sz > 0 ? sz * HUNDREDTH_PT_TO_PX : null,
    bold: boolAttr(rPr, "b"),
    italic: boolAttr(rPr, "i"),
    underline: uAttr === null ? null : uAttr !== "none",
    strikethrough: strikeAttr === null ? null : strikeAttr !== "noStrike",
    color,
    baselinePercent: baselineRaw !== null ? baselineRaw / 1_000 : null,
  };
}

function parseAlign(algn: string | null): PptxTextAlign | null {
  switch (algn) {
    case "l":
      return "left";
    case "ctr":
      return "center";
    case "r":
      return "right";
    case "just":
    case "justLow":
    case "dist":
      return "justify";
    default:
      return null;
  }
}

function parseSpacingPx(
  spacingEl: Element | null,
  refFontSizePx: number,
): number | null {
  if (spacingEl === null) return null;
  const spcPts = firstChild(spacingEl, "spcPts");
  if (spcPts !== null) {
    const val = intAttr(spcPts, "val");
    if (val !== null) return val * HUNDREDTH_PT_TO_PX;
  }
  const spcPct = firstChild(spacingEl, "spcPct");
  if (spcPct !== null) {
    const val = intAttr(spcPct, "val");
    if (val !== null) return (val / 100_000) * refFontSizePx;
  }
  return null;
}

function parseLineHeight(lnSpcEl: Element | null): number | null {
  if (lnSpcEl === null) return null;
  const spcPct = firstChild(lnSpcEl, "spcPct");
  if (spcPct !== null) {
    const val = intAttr(spcPct, "val");
    if (val !== null && val > 0) return val / 100_000;
  }
  return null;
}

function parseBullet(
  pPr: Element,
  ctx: ColorContext,
  fonts: ThemeFonts,
): PptxBullet | null {
  if (firstChild(pPr, "buNone") !== null) {
    return { kind: "none" };
  }
  const buClr = firstChild(pPr, "buClr");
  const color = buClr !== null ? resolveColorFromParent(buClr, ctx) : null;
  const buFont = firstChild(pPr, "buFont");
  const rawFont = buFont !== null ? attr(buFont, "typeface") : null;
  const fontFamily =
    rawFont !== null && rawFont.trim().length > 0
      ? resolveThemeFont(rawFont.trim(), fonts)
      : null;
  const buSzPts = firstChild(pPr, "buSzPts");
  const buSzPtsVal = buSzPts !== null ? intAttr(buSzPts, "val") : null;
  const sizePx =
    buSzPtsVal !== null && buSzPtsVal > 0
      ? buSzPtsVal * HUNDREDTH_PT_TO_PX
      : null;

  const buChar = firstChild(pPr, "buChar");
  if (buChar !== null) {
    const ch = attr(buChar, "char") ?? "•";
    return { kind: "char", char: ch, color, fontFamily, sizePx };
  }
  const buAutoNum = firstChild(pPr, "buAutoNum");
  if (buAutoNum !== null) {
    const rawStartAt = intAttr(buAutoNum, "startAt");
    const startAt =
      rawStartAt !== null && rawStartAt >= 1 && rawStartAt <= 100_000
        ? rawStartAt
        : 1;
    return {
      kind: "autoNum",
      scheme: attr(buAutoNum, "type") ?? "arabicPeriod",
      startAt,
      color,
      sizePx,
    };
  }
  return null;
}

function parseParagraphStyle(
  pPr: Element | null,
  ctx: ColorContext,
  fonts: ThemeFonts,
  refFontSizePx: number,
): PartialParagraphStyle {
  if (pPr === null) {
    return {
      align: null,
      marginLeftPx: null,
      indentPx: null,
      spaceBeforePx: null,
      spaceAfterPx: null,
      lineHeight: null,
      bullet: null,
      defRPr: null,
    };
  }
  const marL = intAttr(pPr, "marL");
  const indent = intAttr(pPr, "indent");
  return {
    align: parseAlign(attr(pPr, "algn")),
    marginLeftPx: marL !== null ? emuToPx(marL) : null,
    indentPx: indent !== null ? emuToPx(indent) : null,
    spaceBeforePx: parseSpacingPx(firstChild(pPr, "spcBef"), refFontSizePx),
    spaceAfterPx: parseSpacingPx(firstChild(pPr, "spcAft"), refFontSizePx),
    lineHeight: parseLineHeight(firstChild(pPr, "lnSpc")),
    bullet: parseBullet(pPr, ctx, fonts),
    defRPr: firstChild(pPr, "defRPr"),
  };
}

function levelPrFromListStyle(
  lstStyle: Element | null,
  level: number,
): Element | null {
  if (lstStyle === null) return null;
  const clamped = Math.min(Math.max(level, 0), 8);
  return (
    firstChild(lstStyle, `lvl${clamped + 1}pPr`) ??
    (clamped === 0 ? firstChild(lstStyle, "defPPr") : null)
  );
}

function masterTxStyleForPlaceholder(
  txStyles: MasterTextStyles | null,
  phType: string | null,
): Element | null {
  if (txStyles === null) return null;
  if (phType === "title" || phType === "ctrTitle") {
    return txStyles.titleStyle;
  }
  if (phType === "body" || phType === "subTitle" || phType === "obj") {
    return txStyles.bodyStyle;
  }
  return txStyles.otherStyle;
}

function parseVerticalAnchor(anchor: string | null): PptxVerticalAnchor | null {
  switch (anchor) {
    case "t":
      return "top";
    case "ctr":
      return "middle";
    case "b":
      return "bottom";
    default:
      return null;
  }
}

interface TextBodyInput {
  readonly txBody: Element | null;
  readonly ctx: SlideParseContext;
  readonly layoutPh: PlaceholderTemplate | null;
  readonly masterPh: PlaceholderTemplate | null;
  readonly phType: string | null;
  readonly shapeFontColor: string | null;
}

function firstNonNullIntAttr(
  elements: readonly (Element | null)[],
  attrName: string,
): number | null {
  for (const el of elements) {
    if (el === null) continue;
    const val = intAttr(el, attrName);
    if (val !== null) return val;
  }
  return null;
}

function firstNonNullAttr(
  elements: readonly (Element | null)[],
  attrName: string,
): string | null {
  for (const el of elements) {
    if (el === null) continue;
    const val = attr(el, attrName);
    if (val !== null) return val;
  }
  return null;
}

function resolveBodyProps(
  bodyPr: Element | null,
  layoutPh: PlaceholderTemplate | null,
  masterPh: PlaceholderTemplate | null,
): {
  readonly verticalAnchor: PptxVerticalAnchor;
  readonly paddingLeftPx: number;
  readonly paddingRightPx: number;
  readonly paddingTopPx: number;
  readonly paddingBottomPx: number;
  readonly wrap: boolean;
} {
  const chain = [bodyPr, layoutPh?.bodyPr ?? null, masterPh?.bodyPr ?? null];
  const inset = (name: string, fallback: number): number => {
    const val = firstNonNullIntAttr(chain, name);
    return val !== null ? emuToPx(val) : fallback;
  };
  let verticalAnchor: PptxVerticalAnchor = "top";
  for (const el of chain) {
    const parsed = parseVerticalAnchor(el !== null ? attr(el, "anchor") : null);
    if (parsed !== null) {
      verticalAnchor = parsed;
      break;
    }
  }
  return {
    verticalAnchor,
    paddingLeftPx: inset("lIns", DEFAULT_INSET_LR_PX),
    paddingRightPx: inset("rIns", DEFAULT_INSET_LR_PX),
    paddingTopPx: inset("tIns", DEFAULT_INSET_TB_PX),
    paddingBottomPx: inset("bIns", DEFAULT_INSET_TB_PX),
    wrap: firstNonNullAttr(chain, "wrap") !== "none",
  };
}

function pickFromChain<T, K extends keyof T>(
  chain: readonly T[],
  key: K,
): NonNullable<T[K]> | null {
  for (const entry of chain) {
    const val = entry[key];
    if (val !== null && val !== undefined) return val;
  }
  return null;
}

interface ParagraphParseEnv {
  readonly ctx: SlideParseContext;
  readonly colorCtx: ColorContext;
  readonly shapeLstStyle: Element | null;
  readonly layoutLstStyle: Element | null;
  readonly masterLstStyle: Element | null;
  readonly masterTxStyle: Element | null;
  readonly defaultTxColor: string;
  readonly hyperlinkColor: string;
  readonly shapeFontColor: string | null;
}

function buildResolvedRun(
  text: string,
  rPr: Element | null,
  defRPrChain: readonly PartialRunStyle[],
  env: ParagraphParseEnv,
): PptxRun {
  const own = parseRunStyleFromElement(rPr, env.colorCtx, env.ctx.theme.fonts);
  const chain = [own, ...defRPrChain];
  const link = parseLink(
    rPr !== null ? firstChild(rPr, "hlinkClick") : null,
    env.ctx,
  );
  const fallbackColor =
    link !== null
      ? env.hyperlinkColor
      : (env.shapeFontColor ?? env.defaultTxColor);
  return {
    text,
    fontFamily:
      pickFromChain(chain, "fontFamily") ?? env.ctx.theme.fonts.minorLatin,
    fontSizePx: pickFromChain(chain, "fontSizePx") ?? DEFAULT_FONT_SIZE_PX,
    bold: pickFromChain(chain, "bold") ?? false,
    italic: pickFromChain(chain, "italic") ?? false,
    underline: pickFromChain(chain, "underline") ?? link !== null,
    strikethrough: pickFromChain(chain, "strikethrough") ?? false,
    color: pickFromChain(chain, "color") ?? fallbackColor,
    baselinePercent: pickFromChain(chain, "baselinePercent") ?? 0,
    link,
  };
}

function collectParagraphRuns(
  pEl: Element,
  defRPrChain: readonly PartialRunStyle[],
  env: ParagraphParseEnv,
): PptxRun[] {
  const runs: PptxRun[] = [];
  for (const child of childElements(pEl)) {
    if (child.localName === "r") {
      const text = firstChild(child, "t")?.textContent ?? "";
      if (text.length > 0) {
        chargeTextNodeBudget(env.ctx.elementBudget, 1);
        runs.push(
          buildResolvedRun(text, firstChild(child, "rPr"), defRPrChain, env),
        );
      }
    } else if (child.localName === "br") {
      chargeTextNodeBudget(env.ctx.elementBudget, 1);
      runs.push(
        buildResolvedRun("\n", firstChild(child, "rPr"), defRPrChain, env),
      );
    } else if (child.localName === "fld") {
      const rawText = firstChild(child, "t")?.textContent ?? "";
      const text =
        attr(child, "type") === "slidenum"
          ? String(env.ctx.authoredSlideNumber)
          : rawText;
      if (text.length > 0) {
        chargeTextNodeBudget(env.ctx.elementBudget, 1);
        runs.push(
          buildResolvedRun(text, firstChild(child, "rPr"), defRPrChain, env),
        );
      }
    }
  }
  if (runs.length === 0) {
    runs.push(
      buildResolvedRun("", firstChild(pEl, "endParaRPr"), defRPrChain, env),
    );
  }
  return runs;
}

function resolveParagraphSpacing(
  pPrChain: readonly (Element | null)[],
  tag: "spcBef" | "spcAft",
  fontSizePx: number,
): number {
  for (const el of pPrChain) {
    if (el === null) continue;
    const px = parseSpacingPx(firstChild(el, tag), fontSizePx);
    if (px !== null) return px;
  }
  return 0;
}

function parseParagraphElement(
  pEl: Element,
  env: ParagraphParseEnv,
): PptxParagraph {
  const pPr = firstChild(pEl, "pPr");
  const level = pPr !== null ? (intAttr(pPr, "lvl") ?? 0) : 0;
  const pPrChain: Array<Element | null> = [
    pPr,
    levelPrFromListStyle(env.shapeLstStyle, level),
    levelPrFromListStyle(env.layoutLstStyle, level),
    levelPrFromListStyle(env.masterLstStyle, level),
    levelPrFromListStyle(env.masterTxStyle, level),
    levelPrFromListStyle(env.ctx.defaultTextStyle, level),
  ];
  const parsedPPrs = pPrChain.map((el) =>
    parseParagraphStyle(
      el,
      env.colorCtx,
      env.ctx.theme.fonts,
      DEFAULT_FONT_SIZE_PX,
    ),
  );
  const defRPrChain = parsedPPrs.map((item) =>
    parseRunStyleFromElement(item.defRPr, env.colorCtx, env.ctx.theme.fonts),
  );
  const paraFontSizePx =
    pickFromChain(defRPrChain, "fontSizePx") ?? DEFAULT_FONT_SIZE_PX;

  return {
    align: pickFromChain(parsedPPrs, "align") ?? "left",
    level,
    marginLeftPx: pickFromChain(parsedPPrs, "marginLeftPx") ?? 0,
    indentPx: pickFromChain(parsedPPrs, "indentPx") ?? 0,
    spaceBeforePx: resolveParagraphSpacing(pPrChain, "spcBef", paraFontSizePx),
    spaceAfterPx: resolveParagraphSpacing(pPrChain, "spcAft", paraFontSizePx),
    lineHeight: pickFromChain(parsedPPrs, "lineHeight"),
    bullet: pickFromChain(parsedPPrs, "bullet") ?? { kind: "none" },
    runs: collectParagraphRuns(pEl, defRPrChain, env),
  };
}

function parseTextBody(input: TextBodyInput): PptxTextBody | null {
  const { txBody, ctx, layoutPh, masterPh, phType, shapeFontColor } = input;
  if (txBody === null) return null;
  const pElements = childrenByName(txBody, "p");
  if (pElements.length === 0) return null;

  const colorCtx: ColorContext = {
    theme: ctx.theme.colors,
    colorMap: ctx.colorMap,
    phColor: null,
  };
  const env: ParagraphParseEnv = {
    ctx,
    colorCtx,
    shapeLstStyle: firstChild(txBody, "lstStyle"),
    layoutLstStyle: layoutPh?.lstStyle ?? null,
    masterLstStyle: masterPh?.lstStyle ?? null,
    masterTxStyle: masterTxStyleForPlaceholder(
      ctx.master?.txStyles ?? null,
      phType,
    ),
    defaultTxColor:
      resolveColorFromParent(createSchemeColorStub("tx1"), colorCtx) ??
      "#000000",
    hyperlinkColor:
      resolveColorFromParent(createSchemeColorStub("hlink"), colorCtx) ??
      "#0563c1",
    shapeFontColor,
  };

  return {
    ...resolveBodyProps(firstChild(txBody, "bodyPr"), layoutPh, masterPh),
    paragraphs: pElements.map((pEl) => {
      chargeTextNodeBudget(ctx.elementBudget, 1);
      return parseParagraphElement(pEl, env);
    }),
  };
}

let cachedSchemeStubDoc: Document | null = null;
function createSchemeColorStub(schemeName: string): Element {
  if (cachedSchemeStubDoc === null) {
    cachedSchemeStubDoc = new DOMParser().parseFromString(
      "<root/>",
      "application/xml",
    );
  }
  const wrapper = cachedSchemeStubDoc.createElement("solidFill");
  const clr = cachedSchemeStubDoc.createElement("schemeClr");
  clr.setAttribute("val", schemeName);
  wrapper.append(clr);
  return wrapper;
}

interface ResolvedPlaceholders {
  readonly ph: PlaceholderKey | null;
  readonly layoutPh: PlaceholderTemplate | null;
  readonly masterPh: PlaceholderTemplate | null;
}

function resolvePlaceholdersFor(
  el: Element,
  ctx: SlideParseContext,
): ResolvedPlaceholders {
  const ph = placeholderInfoOf(el);
  if (ph === null) return { ph: null, layoutPh: null, masterPh: null };
  const layoutPh =
    ctx.layout !== null
      ? lookupLayoutPlaceholder(ctx.layout.placeholders, ph)
      : null;
  const masterPh =
    ctx.master !== null
      ? lookupMasterPlaceholder(ctx.master.placeholders, ph)
      : null;
  return { ph, layoutPh, masterPh };
}

function resolveInheritedXfrm(
  spPr: Element | null,
  phs: ResolvedPlaceholders,
): PptxBoxTransform | null {
  const ownXfrm = spPr !== null ? parseXfrm(firstChild(spPr, "xfrm")) : null;
  return ownXfrm ?? phs.layoutPh?.xfrm ?? phs.masterPh?.xfrm ?? null;
}

function resolveShapeFill(
  spPr: Element | null,
  phs: ResolvedPlaceholders,
  styleEl: Element | null,
  ctx: SlideParseContext,
): PptxFill {
  const colorCtx: ColorContext = {
    theme: ctx.theme.colors,
    colorMap: ctx.colorMap,
    phColor: null,
  };
  if (spPr !== null) {
    const own = parseFillFromParent(spPr, colorCtx, ctx.rels, ctx.partPath);
    if (own !== null) return own;
  }
  if (
    phs.layoutPh !== null &&
    phs.layoutPh.spPr !== null &&
    ctx.layout !== null
  ) {
    const layoutFill = parseFillFromParent(
      phs.layoutPh.spPr,
      colorCtx,
      ctx.layout.rels,
      ctx.layout.partPath,
    );
    if (layoutFill !== null) return layoutFill;
  }
  if (
    phs.masterPh !== null &&
    phs.masterPh.spPr !== null &&
    ctx.master !== null
  ) {
    const masterFill = parseFillFromParent(
      phs.masterPh.spPr,
      colorCtx,
      ctx.master.rels,
      ctx.master.partPath,
    );
    if (masterFill !== null) return masterFill;
  }
  return resolveStyleFill(styleEl, ctx) ?? { kind: "none" };
}

function resolveShapeStroke(
  spPr: Element | null,
  phs: ResolvedPlaceholders,
  styleEl: Element | null,
  ctx: SlideParseContext,
): PptxStroke | null {
  const colorCtx: ColorContext = {
    theme: ctx.theme.colors,
    colorMap: ctx.colorMap,
    phColor: null,
  };
  const spPrs = [spPr, phs.layoutPh?.spPr ?? null, phs.masterPh?.spPr ?? null];
  for (const el of spPrs) {
    if (el === null) continue;
    const resolved = parseStrokeResolution(firstChild(el, "ln"), colorCtx);
    if (resolved.kind === "none") return null;
    if (resolved.kind === "stroke") return resolved.stroke;
  }
  return resolveStyleStroke(styleEl, ctx.theme, ctx.colorMap);
}

function resolveShapeGeometry(
  spPr: Element | null,
  phs: ResolvedPlaceholders,
  xfrm: PptxBoxTransform,
): PptxGeometry {
  return (
    parseGeometry(spPr, xfrm.width, xfrm.height) ??
    phs.layoutPh?.geometry ??
    phs.masterPh?.geometry ?? { kind: "preset", name: "rect", adjustments: {} }
  );
}

function resolveShapeMetadata(
  sp: Element,
  phs: ResolvedPlaceholders,
  ctx: SlideParseContext,
): {
  readonly styleEl: Element | null;
  readonly phType: string | null;
  readonly link: PptxLink | null;
} {
  const nvSpPr = firstChild(sp, "nvSpPr");
  const cNvPr = nvSpPr !== null ? firstChild(nvSpPr, "cNvPr") : null;
  return {
    styleEl:
      firstChild(sp, "style") ??
      phs.layoutPh?.styleEl ??
      phs.masterPh?.styleEl ??
      null,
    phType: phs.ph?.type ?? phs.layoutPh?.type ?? phs.masterPh?.type ?? null,
    link: parseLink(
      cNvPr !== null ? firstChild(cNvPr, "hlinkClick") : null,
      ctx,
    ),
  };
}

function parseShapeElement(
  sp: Element,
  ctx: SlideParseContext,
  skipEmptyPlaceholders: boolean,
): PptxElement | null {
  const phs = resolvePlaceholdersFor(sp, ctx);
  if (skipEmptyPlaceholders && phs.ph !== null) return null;

  const spPr = firstChild(sp, "spPr");
  const xfrm = resolveInheritedXfrm(spPr, phs);
  if (xfrm === null) return null;

  const { styleEl, phType, link } = resolveShapeMetadata(sp, phs, ctx);
  return {
    kind: "shape",
    ...xfrm,
    geometry: resolveShapeGeometry(spPr, phs, xfrm),
    fill: resolveShapeFill(spPr, phs, styleEl, ctx),
    stroke: resolveShapeStroke(spPr, phs, styleEl, ctx),
    textBody: parseTextBody({
      txBody: firstChild(sp, "txBody"),
      ctx,
      layoutPh: phs.layoutPh,
      masterPh: phs.masterPh,
      phType,
      shapeFontColor: resolveStyleFontColor(styleEl, ctx.theme, ctx.colorMap),
    }),
    link,
  };
}

function parseCrop(blipFill: Element): PptxImageCrop | null {
  const srcRect = firstChild(blipFill, "srcRect");
  if (srcRect === null) return null;
  const l = (intAttr(srcRect, "l") ?? 0) / 100_000;
  const t = (intAttr(srcRect, "t") ?? 0) / 100_000;
  const r = (intAttr(srcRect, "r") ?? 0) / 100_000;
  const b = (intAttr(srcRect, "b") ?? 0) / 100_000;
  if (l === 0 && t === 0 && r === 0 && b === 0) return null;
  if (l + r >= 0.99 || t + b >= 0.99) return null;
  return {
    left: Math.max(l, 0),
    top: Math.max(t, 0),
    right: Math.max(r, 0),
    bottom: Math.max(b, 0),
  };
}

function hasEmbeddedMediaRef(nvPr: Element | null): boolean {
  if (nvPr === null) return false;
  return (
    firstChild(nvPr, "videoFile") !== null ||
    firstChild(nvPr, "audioFile") !== null ||
    firstChild(nvPr, "quickTimeFile") !== null
  );
}

function parsePictureElement(
  pic: Element,
  ctx: SlideParseContext,
): PptxElement | null {
  const phs = resolvePlaceholdersFor(pic, ctx);
  const spPr = firstChild(pic, "spPr");
  const xfrm = resolveInheritedXfrm(spPr, phs);
  if (xfrm === null) return null;

  const nvPicPr = firstChild(pic, "nvPicPr");
  const cNvPr = nvPicPr !== null ? firstChild(nvPicPr, "cNvPr") : null;
  if (
    hasEmbeddedMediaRef(nvPicPr !== null ? firstChild(nvPicPr, "nvPr") : null)
  ) {
    return { kind: "placeholder", ...xfrm, label: "Embedded media" };
  }

  const blipFill = firstChild(pic, "blipFill");
  const blip = blipFill !== null ? firstChild(blipFill, "blip") : null;
  // Only internal `r:embed` relationships are resolved; external `r:link` URLs are ignored.
  const mediaPath = resolveInternalRel(
    ctx.rels,
    blip !== null ? relAttr(blip, "embed") : null,
    ctx.partPath,
  );
  const alt =
    (cNvPr !== null ? (attr(cNvPr, "descr") ?? attr(cNvPr, "name")) : null) ??
    "Slide image";
  const colorCtx: ColorContext = {
    theme: ctx.theme.colors,
    colorMap: ctx.colorMap,
    phColor: null,
  };

  return {
    kind: "picture",
    ...xfrm,
    mediaPath,
    crop: blipFill !== null ? parseCrop(blipFill) : null,
    alt,
    stroke: parseStrokeElement(
      spPr !== null ? firstChild(spPr, "ln") : null,
      colorCtx,
    ),
    geometry: parseGeometry(spPr, xfrm.width, xfrm.height),
    link: parseLink(
      cNvPr !== null ? firstChild(cNvPr, "hlinkClick") : null,
      ctx,
    ),
  };
}

function parseConnectorElement(
  cxnSp: Element,
  ctx: SlideParseContext,
): PptxElement | null {
  const spPr = firstChild(cxnSp, "spPr");
  const xfrm = parseXfrm(spPr !== null ? firstChild(spPr, "xfrm") : null);
  if (xfrm === null) return null;
  const colorCtx: ColorContext = {
    theme: ctx.theme.colors,
    colorMap: ctx.colorMap,
    phColor: null,
  };
  const ln = spPr !== null ? firstChild(spPr, "ln") : null;
  const ownStroke = parseStrokeResolution(ln, colorCtx);
  let stroke: PptxStroke | null = null;
  if (ownStroke.kind === "stroke") {
    stroke = ownStroke.stroke;
  } else if (ownStroke.kind === "unspecified") {
    stroke = resolveStyleStroke(
      firstChild(cxnSp, "style"),
      ctx.theme,
      ctx.colorMap,
    );
  }
  const prst = spPr !== null ? firstChild(spPr, "prstGeom") : null;
  const preset = (prst !== null ? attr(prst, "prst") : null) ?? "line";
  const headEnd = ln !== null ? firstChild(ln, "headEnd") : null;
  const tailEnd = ln !== null ? firstChild(ln, "tailEnd") : null;
  const headType = headEnd !== null ? attr(headEnd, "type") : null;
  const tailType = tailEnd !== null ? attr(tailEnd, "type") : null;

  return {
    kind: "connector",
    ...xfrm,
    preset,
    stroke,
    headArrow: headType !== null && headType !== "none",
    tailArrow: tailType !== null && tailType !== "none",
  };
}

function parseTableElement(
  tbl: Element,
  xfrm: PptxBoxTransform,
  ctx: SlideParseContext,
): PptxElement {
  const tblGrid = firstChild(tbl, "tblGrid");
  const colWidthsPx: number[] = [];
  if (tblGrid !== null) {
    for (const gridCol of childrenByName(tblGrid, "gridCol")) {
      const w = intAttr(gridCol, "w") ?? 0;
      colWidthsPx.push(emuToPx(w));
    }
  }
  const colorCtx: ColorContext = {
    theme: ctx.theme.colors,
    colorMap: ctx.colorMap,
    phColor: null,
  };
  const rows: PptxTableRow[] = [];
  for (const tr of childrenByName(tbl, "tr")) {
    chargeElementBudget(ctx.elementBudget, 1);
    const heightPx = emuToPx(intAttr(tr, "h") ?? 370_840);
    const cells: PptxTableCell[] = [];
    for (const tc of childrenByName(tr, "tc")) {
      chargeElementBudget(ctx.elementBudget, 1);
      const tcPr = firstChild(tc, "tcPr");
      const fill: PptxFill = (tcPr !== null
        ? parseFillFromParent(tcPr, colorCtx, ctx.rels, ctx.partPath)
        : null) ?? { kind: "none" };
      const borders = {
        top: parseStrokeElement(
          tcPr !== null ? firstChild(tcPr, "lnT") : null,
          colorCtx,
        ),
        right: parseStrokeElement(
          tcPr !== null ? firstChild(tcPr, "lnR") : null,
          colorCtx,
        ),
        bottom: parseStrokeElement(
          tcPr !== null ? firstChild(tcPr, "lnB") : null,
          colorCtx,
        ),
        left: parseStrokeElement(
          tcPr !== null ? firstChild(tcPr, "lnL") : null,
          colorCtx,
        ),
      };
      const textBody = parseTextBody({
        txBody: firstChild(tc, "txBody"),
        ctx,
        layoutPh: null,
        masterPh: null,
        phType: null,
        shapeFontColor: null,
      });
      cells.push({
        colSpan: Math.max(intAttr(tc, "gridSpan") ?? 1, 1),
        rowSpan: Math.max(intAttr(tc, "rowSpan") ?? 1, 1),
        hMerge: boolAttr(tc, "hMerge") === true,
        vMerge: boolAttr(tc, "vMerge") === true,
        fill,
        borders,
        textBody,
      });
    }
    rows.push({ heightPx, cells });
  }
  return {
    kind: "table",
    ...xfrm,
    colWidthsPx,
    rows,
  };
}

function parseGraphicFrameElement(
  frame: Element,
  ctx: SlideParseContext,
): PptxElement | null {
  const xfrm = parseXfrm(firstChild(frame, "xfrm"));
  if (xfrm === null) return null;
  const graphic = firstChild(frame, "graphic");
  const graphicData =
    graphic !== null ? firstChild(graphic, "graphicData") : null;
  if (graphicData === null) {
    return { kind: "placeholder", ...xfrm, label: "Embedded graphic" };
  }
  const tbl = firstChild(graphicData, "tbl");
  if (tbl !== null) {
    return parseTableElement(tbl, xfrm, ctx);
  }
  const uri = (attr(graphicData, "uri") ?? "").toLowerCase();
  if (uri.includes("/chart") || firstChild(graphicData, "chart") !== null) {
    return { kind: "placeholder", ...xfrm, label: "Chart" };
  }
  if (uri.includes("/diagram") || firstChild(graphicData, "relIds") !== null) {
    return { kind: "placeholder", ...xfrm, label: "SmartArt diagram" };
  }
  if (uri.includes("/ole") || firstChild(graphicData, "oleObj") !== null) {
    return { kind: "placeholder", ...xfrm, label: "Embedded object" };
  }
  return { kind: "placeholder", ...xfrm, label: "Embedded graphic" };
}

function parseGroupElement(
  grpSp: Element,
  ctx: SlideParseContext,
  skipEmptyPlaceholders: boolean,
  depth: number,
): PptxElement | null {
  if (depth >= MAX_GROUP_DEPTH) return null;
  const grpSpPr = firstChild(grpSp, "grpSpPr");
  const xfrmEl = grpSpPr !== null ? firstChild(grpSpPr, "xfrm") : null;
  const xfrm = parseXfrm(xfrmEl);
  if (xfrm === null || xfrmEl === null) return null;
  const chOff = firstChild(xfrmEl, "chOff");
  const chExt = firstChild(xfrmEl, "chExt");
  const childOffsetX = chOff !== null ? emuToPx(intAttr(chOff, "x") ?? 0) : 0;
  const childOffsetY = chOff !== null ? emuToPx(intAttr(chOff, "y") ?? 0) : 0;
  const childExtentX =
    chExt !== null ? emuToPx(intAttr(chExt, "cx") ?? 0) : xfrm.width;
  const childExtentY =
    chExt !== null ? emuToPx(intAttr(chExt, "cy") ?? 0) : xfrm.height;

  const children = parseTreeChildren(
    grpSp,
    ctx,
    skipEmptyPlaceholders,
    depth + 1,
  );
  return {
    kind: "group",
    ...xfrm,
    childOffsetX,
    childOffsetY,
    childExtentX: childExtentX > 0 ? childExtentX : xfrm.width,
    childExtentY: childExtentY > 0 ? childExtentY : xfrm.height,
    children,
  };
}

function parseTreeChildren(
  container: Element,
  ctx: SlideParseContext,
  skipEmptyPlaceholders: boolean,
  depth: number,
): readonly PptxElement[] {
  const elements: PptxElement[] = [];
  for (const child of childElements(container)) {
    let parsed: PptxElement | null = null;
    switch (child.localName) {
      case "sp":
        parsed = parseShapeElement(child, ctx, skipEmptyPlaceholders);
        break;
      case "pic":
        parsed = parsePictureElement(child, ctx);
        break;
      case "cxnSp":
        parsed = parseConnectorElement(child, ctx);
        break;
      case "graphicFrame":
        parsed = parseGraphicFrameElement(child, ctx);
        break;
      case "grpSp":
        parsed = parseGroupElement(child, ctx, skipEmptyPlaceholders, depth);
        break;
      default:
        break;
    }
    if (parsed !== null) {
      chargeElementBudget(ctx.elementBudget, 1);
      elements.push(parsed);
    }
  }
  return elements;
}

function findRelBySuffix(
  rels: RelationshipMap,
  typeSuffix: string,
  basePartPath: string,
): string | null {
  for (const rel of rels.values()) {
    if (!rel.external && rel.type.endsWith(typeSuffix)) {
      return resolveInternalRel(rels, rel.id, basePartPath);
    }
  }
  return null;
}

function extractSlidePaths(
  presRoot: Element,
  presRels: RelationshipMap,
): string[] {
  const sldIdLst = firstChild(presRoot, "sldIdLst");
  const slidePaths: string[] = [];
  if (sldIdLst === null) return slidePaths;
  for (const sldId of childrenByName(sldIdLst, "sldId")) {
    const slidePath = resolveInternalRel(
      presRels,
      relAttr(sldId, "id"),
      "ppt/presentation.xml",
    );
    if (slidePath === null) continue;
    slidePaths.push(slidePath);
    if (slidePaths.length > MAX_PPTX_SLIDES) {
      throw new Error("Presentation exceeds the maximum slide count");
    }
  }
  return slidePaths;
}

function readSlideDimensions(presRoot: Element): {
  readonly widthPx: number;
  readonly heightPx: number;
} {
  const sldSz = firstChild(presRoot, "sldSz");
  const cx = sldSz !== null ? intAttr(sldSz, "cx") : null;
  const cy = sldSz !== null ? intAttr(sldSz, "cy") : null;
  return {
    widthPx: Math.max(cx !== null ? emuToPx(cx) : DEFAULT_SLIDE_WIDTH_PX, 100),
    heightPx: Math.max(
      cy !== null ? emuToPx(cy) : DEFAULT_SLIDE_HEIGHT_PX,
      100,
    ),
  };
}

interface PartLoaders {
  readonly loadTheme: (path: string | null) => Promise<ParsedTheme>;
  readonly loadLayout: (
    path: string,
    fallbackTheme: ParsedTheme,
  ) => Promise<ParsedLayout | null>;
}

function createPartLoaders(
  archive: PptxArchive,
  isCancelled: () => boolean,
): PartLoaders {
  const themeCache = new Map<string, ParsedTheme>();
  const masterCache = new Map<string, ParsedMaster>();
  const layoutCache = new Map<string, ParsedLayout>();

  async function loadTheme(path: string | null): Promise<ParsedTheme> {
    if (path === null) return DEFAULT_THEME;
    const cached = themeCache.get(path);
    if (cached !== undefined) return cached;
    const xml = await archive.readText(path, isCancelled);
    if (isCancelled()) return DEFAULT_THEME;
    const rels = parseRelationships(
      await archive.readText(relsPathForPart(path), isCancelled),
    );
    if (isCancelled()) return DEFAULT_THEME;
    const parsed = parseThemeXml(xml, path, rels);
    themeCache.set(path, parsed);
    return parsed;
  }

  async function loadMaster(
    path: string,
    fallbackTheme: ParsedTheme,
  ): Promise<ParsedMaster | null> {
    const cached = masterCache.get(path);
    if (cached !== undefined) return cached;
    const xml = await archive.readText(path, isCancelled);
    if (isCancelled() || xml === null) return null;
    const root = parseOoxmlXml(xml).documentElement;
    const rels = parseRelationships(
      await archive.readText(relsPathForPart(path), isCancelled),
    );
    if (isCancelled()) return null;
    const themePath = findRelBySuffix(rels, REL_TYPE_THEME, path);
    const theme =
      themePath !== null ? await loadTheme(themePath) : fallbackTheme;
    if (isCancelled()) return null;

    const cSld = firstChild(root, "cSld");
    const spTree = cSld !== null ? firstChild(cSld, "spTree") : null;
    const txStylesEl = firstChild(root, "txStyles");
    const placeholders = extractPlaceholders(spTree);
    const parsed: ParsedMaster = {
      partPath: path,
      rels,
      theme,
      colorMap: parseColorMap(firstChild(root, "clrMap"), DEFAULT_COLOR_MAP),
      bgEl: cSld !== null ? firstChild(cSld, "bg") : null,
      txStyles: {
        titleStyle:
          txStylesEl !== null ? firstChild(txStylesEl, "titleStyle") : null,
        bodyStyle:
          txStylesEl !== null ? firstChild(txStylesEl, "bodyStyle") : null,
        otherStyle:
          txStylesEl !== null ? firstChild(txStylesEl, "otherStyle") : null,
      },
      placeholders,
      spTree,
    };
    masterCache.set(path, parsed);
    return parsed;
  }

  async function loadLayout(
    path: string,
    fallbackTheme: ParsedTheme,
  ): Promise<ParsedLayout | null> {
    const cached = layoutCache.get(path);
    if (cached !== undefined) return cached;
    const xml = await archive.readText(path, isCancelled);
    if (isCancelled() || xml === null) return null;
    const root = parseOoxmlXml(xml).documentElement;
    const rels = parseRelationships(
      await archive.readText(relsPathForPart(path), isCancelled),
    );
    if (isCancelled()) return null;
    const masterPath = findRelBySuffix(rels, REL_TYPE_SLIDE_MASTER, path);
    const master =
      masterPath !== null ? await loadMaster(masterPath, fallbackTheme) : null;
    if (isCancelled() || master === null) return null;

    const clrMapOvr = firstChild(root, "clrMapOvr");
    const overrideMapping =
      clrMapOvr !== null ? firstChild(clrMapOvr, "overrideClrMapping") : null;
    const cSld = firstChild(root, "cSld");
    const spTree = cSld !== null ? firstChild(cSld, "spTree") : null;
    const placeholders = extractPlaceholders(spTree);
    const parsed: ParsedLayout = {
      partPath: path,
      rels,
      master,
      colorMap: parseColorMap(overrideMapping, master.colorMap),
      bgEl: cSld !== null ? firstChild(cSld, "bg") : null,
      showMasterSp: boolAttr(root, "showMasterSp") !== false,
      placeholders,
      spTree,
    };
    layoutCache.set(path, parsed);
    return parsed;
  }

  return { loadTheme, loadLayout };
}

function resolveSlideBackground(input: {
  readonly cSld: Element | null;
  readonly slideRels: RelationshipMap;
  readonly slidePath: string;
  readonly layout: ParsedLayout | null;
  readonly master: ParsedMaster | null;
  readonly theme: ParsedTheme;
  readonly colorMap: ColorMap;
}): PptxFill {
  const { cSld, slideRels, slidePath, layout, master, theme, colorMap } = input;
  const slideBg = parseBackgroundElement(
    cSld !== null ? firstChild(cSld, "bg") : null,
    { theme, colorMap, rels: slideRels, partPath: slidePath },
  );
  if (slideBg !== null) return slideBg;
  if (layout !== null) {
    const layoutBg = parseBackgroundElement(layout.bgEl, {
      theme,
      colorMap,
      rels: layout.rels,
      partPath: layout.partPath,
    });
    if (layoutBg !== null) return layoutBg;
  }
  if (master !== null) {
    const masterBg = parseBackgroundElement(master.bgEl, {
      theme,
      colorMap,
      rels: master.rels,
      partPath: master.partPath,
    });
    if (masterBg !== null) return masterBg;
  }
  return { kind: "solid", color: "#ffffff" };
}

function collectSlideElements(input: {
  readonly slideIndex: number;
  readonly authoredSlideNumber: number;
  readonly totalSlides: number;
  readonly slidePathToNumber: ReadonlyMap<string, number>;
  readonly elementBudget: ElementBudget;
  readonly slideRoot: Element;
  readonly cSld: Element | null;
  readonly slidePath: string;
  readonly slideRels: RelationshipMap;
  readonly layout: ParsedLayout | null;
  readonly master: ParsedMaster | null;
  readonly theme: ParsedTheme;
  readonly colorMap: ColorMap;
  readonly defaultTextStyle: Element | null;
}): PptxElement[] {
  const {
    slideIndex,
    authoredSlideNumber,
    totalSlides,
    slidePathToNumber,
    elementBudget,
    slideRoot,
    cSld,
    slidePath,
    slideRels,
    layout,
    master,
    theme,
    colorMap,
    defaultTextStyle,
  } = input;
  const showMasterSp = boolAttr(slideRoot, "showMasterSp") !== false;
  const elements: PptxElement[] = [];
  const baseCtx = {
    slideIndex,
    authoredSlideNumber,
    totalSlides,
    slidePathToNumber,
    elementBudget,
    theme,
    colorMap,
    master,
    defaultTextStyle,
  };

  if (
    showMasterSp &&
    master !== null &&
    master.spTree !== null &&
    (layout?.showMasterSp ?? true)
  ) {
    elements.push(
      ...parseTreeChildren(
        master.spTree,
        {
          ...baseCtx,
          partPath: master.partPath,
          rels: master.rels,
          layout: null,
        },
        true,
        0,
      ),
    );
  }
  if (showMasterSp && layout !== null && layout.spTree !== null) {
    elements.push(
      ...parseTreeChildren(
        layout.spTree,
        { ...baseCtx, partPath: layout.partPath, rels: layout.rels, layout },
        true,
        0,
      ),
    );
  }
  const slideTree = cSld !== null ? firstChild(cSld, "spTree") : null;
  if (slideTree !== null) {
    elements.push(
      ...parseTreeChildren(
        slideTree,
        { ...baseCtx, partPath: slidePath, rels: slideRels, layout },
        false,
        0,
      ),
    );
  }
  return elements;
}

async function parseSingleSlide(input: {
  readonly archive: PptxArchive;
  readonly loaders: PartLoaders;
  readonly fallbackTheme: ParsedTheme;
  readonly defaultTextStyle: Element | null;
  readonly slidePath: string;
  readonly slideIndex: number;
  readonly authoredSlideNumber: number;
  readonly totalSlides: number;
  readonly slidePathToNumber: ReadonlyMap<string, number>;
  readonly elementBudget: ElementBudget;
  readonly isCancelled: () => boolean;
}): Promise<PptxSlide | null> {
  const { archive, loaders, fallbackTheme, slidePath, isCancelled } = input;
  const slideXml = await archive.readText(slidePath, isCancelled);
  if (isCancelled() || slideXml === null) return null;

  const slideRoot = parseOoxmlXml(slideXml).documentElement;
  const slideRels = parseRelationships(
    await archive.readText(relsPathForPart(slidePath), isCancelled),
  );
  if (isCancelled()) return null;

  const layoutPath = findRelBySuffix(
    slideRels,
    REL_TYPE_SLIDE_LAYOUT,
    slidePath,
  );
  const layout =
    layoutPath !== null
      ? await loaders.loadLayout(layoutPath, fallbackTheme)
      : null;
  if (isCancelled()) return null;

  const master = layout?.master ?? null;
  const theme = master?.theme ?? fallbackTheme;
  const clrMapOvr = firstChild(slideRoot, "clrMapOvr");
  const overrideMapping =
    clrMapOvr !== null ? firstChild(clrMapOvr, "overrideClrMapping") : null;
  const colorMap = parseColorMap(
    overrideMapping,
    layout?.colorMap ?? master?.colorMap ?? DEFAULT_COLOR_MAP,
  );
  const cSld = firstChild(slideRoot, "cSld");

  return {
    index: input.slideIndex,
    background: resolveSlideBackground({
      cSld,
      slideRels,
      slidePath,
      layout,
      master,
      theme,
      colorMap,
    }),
    elements: collectSlideElements({
      slideIndex: input.slideIndex,
      authoredSlideNumber: input.authoredSlideNumber,
      totalSlides: input.totalSlides,
      slidePathToNumber: input.slidePathToNumber,
      elementBudget: input.elementBudget,
      slideRoot,
      cSld,
      slidePath,
      slideRels,
      layout,
      master,
      theme,
      colorMap,
      defaultTextStyle: input.defaultTextStyle,
    }),
  };
}

export async function parsePptxPresentation(
  archive: PptxArchive,
  isCancelled: () => boolean,
): Promise<PptxPresentation | null> {
  const presentationXml = await archive.readText(
    "ppt/presentation.xml",
    isCancelled,
  );
  if (isCancelled()) return null;
  if (presentationXml === null) {
    throw new Error("Presentation is missing ppt/presentation.xml");
  }
  const presRoot = parseOoxmlXml(presentationXml).documentElement;
  const presRels = parseRelationships(
    await archive.readText(
      relsPathForPart("ppt/presentation.xml"),
      isCancelled,
    ),
  );
  if (isCancelled()) return null;

  const slidePaths = extractSlidePaths(presRoot, presRels);
  if (slidePaths.length === 0) {
    throw new Error("Presentation contains no slides");
  }
  const slidePathToNumber = new Map<string, number>();
  slidePaths.forEach((path, idx) => {
    slidePathToNumber.set(path, idx + 1);
  });

  const loaders = createPartLoaders(archive, isCancelled);
  const presThemePath = findRelBySuffix(
    presRels,
    REL_TYPE_THEME,
    "ppt/presentation.xml",
  );
  const fallbackTheme = await loaders.loadTheme(presThemePath);
  if (isCancelled()) return null;

  const firstSlideNumRaw = intAttr(presRoot, "firstSlideNum");
  const firstSlideNum =
    firstSlideNumRaw !== null && firstSlideNumRaw >= 0 ? firstSlideNumRaw : 1;
  const defaultTextStyle = firstChild(presRoot, "defaultTextStyle");
  const elementBudget: ElementBudget = { count: 0, textNodes: 0 };
  const slides: PptxSlide[] = [];
  let lastYield = performance.now();

  for (let i = 0; i < slidePaths.length; i++) {
    if (performance.now() - lastYield >= YIELD_INTERVAL_MS) {
      await yieldToMain();
      if (isCancelled()) return null;
      lastYield = performance.now();
    }
    const slide = await parseSingleSlide({
      archive,
      loaders,
      fallbackTheme,
      defaultTextStyle,
      slidePath: slidePaths[i],
      slideIndex: i + 1,
      authoredSlideNumber: firstSlideNum + i,
      totalSlides: slidePaths.length,
      slidePathToNumber,
      elementBudget,
      isCancelled,
    });
    if (isCancelled()) return null;
    if (slide !== null) slides.push(slide);
  }

  if (slides.length === 0) {
    throw new Error("Presentation contains no readable slides");
  }

  const { widthPx, heightPx } = readSlideDimensions(presRoot);
  return {
    slideWidthPx: widthPx,
    slideHeightPx: heightPx,
    slides,
  };
}
