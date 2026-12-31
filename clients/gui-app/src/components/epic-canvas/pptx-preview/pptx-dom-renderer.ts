/**
 * Safe Shadow-DOM builder for `PptxPresentation`.
 *
 * Security invariants:
 * - Constructs every node with `createElement` / `createElementNS` and
 *   `textContent` only; never assigns `innerHTML` or injects document HTML.
 * - Embedded images (including SVGs) inflate lazily per slide through the
 *   bounded archive, pass `sniffSafeEmbeddedImage` (magic bytes + 50 MP cap),
 *   and render exclusively via `<img src="blob:...">` or CSS `background-image`
 *   with every blob URL revoked in `dispose()`.
 * - External relationships are never fetched; clickable links carry only
 *   validated `http:`/`https:`/`mailto:` URLs or `data-slide-target` indices.
 */
import { SHADOW_DOCUMENT_PAGE_GUTTER_PX } from "@/components/epic-canvas/document-preview/shadow-document-viewer";
import { sniffSafeEmbeddedImage } from "./pptx-image-safety";
import type {
  PptxBoxTransform,
  PptxBullet,
  PptxConnectorElement,
  PptxDashStyle,
  PptxElement,
  PptxFill,
  PptxGroupElement,
  PptxLink,
  PptxParagraph,
  PptxPictureElement,
  PptxPresentation,
  PptxRun,
  PptxShapeElement,
  PptxSlide,
  PptxStroke,
  PptxTableCell,
  PptxTableElement,
  PptxTextBody,
} from "./pptx-model";
import { buildConnectorPath, geometryToSvgPaths } from "./pptx-shapes";
import type { PptxArchive } from "./pptx-zip";

const SVG_NS = "http://www.w3.org/2000/svg";
const EAGER_SLIDE_MEDIA_COUNT = 3;

export interface RenderedPptxDom {
  readonly wrapper: HTMLElement;
  readonly pages: readonly HTMLElement[];
  readonly naturalPageWidth: number;
  readonly dispose: () => void;
}

type MediaResolution =
  | { readonly kind: "url"; readonly url: string }
  | { readonly kind: "unsupported"; readonly label: string };

function buildStylesheet(widthPx: number, heightPx: number): string {
  return `
.pptx-wrapper {
  background: transparent;
  padding: 0;
  width: max-content;
  box-sizing: border-box;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  -webkit-font-smoothing: antialiased;
}
.pptx-wrapper *, .pptx-wrapper *::before, .pptx-wrapper *::after {
  box-sizing: border-box;
}
.pptx-slide {
  position: relative;
  overflow: hidden;
  background-color: #ffffff;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.16), 0 0 0 1px rgba(0, 0, 0, 0.08);
  margin-bottom: ${SHADOW_DOCUMENT_PAGE_GUTTER_PX}px;
  content-visibility: auto;
  contain-intrinsic-size: ${widthPx}px ${heightPx}px;
}
.pptx-el {
  position: absolute;
  transform-origin: center center;
  isolation: isolate;
}
.pptx-el[data-comment-opener], .pptx-el[data-comment-opener] * {
  cursor: crosshair;
  user-select: none;
}
.pptx-el[data-comment-opener]:hover:not(:has(.pptx-el:hover)),
.pptx-el[data-comment-opener]:focus-visible,
.pptx-el[data-selected], .pptx-el[data-thread] {
  outline: 2px solid var(--info);
  outline-offset: -1px;
  box-shadow: 0 0 0 1px white;
}
.pptx-el[data-selected] {
  background-color: color-mix(in srgb, var(--info) 15%, transparent);
}
.pptx-el .pptx-pin {
  position: absolute;
  top: 0;
  right: 0;
  border: 2px solid white;
  border-radius: 50% 50% 50% 0;
  background: var(--info);
  color: var(--info-foreground);
  min-width: 24px;
  min-height: 24px;
  font: bold 13px system-ui;
  cursor: pointer;
  z-index: 2;
}
.pptx-pin::before { content: attr(data-count); }
.pptx-pin[data-saving]::after {
  content: attr(data-saving);
  position: absolute;
  top: 0;
  right: 100%;
  margin-right: 4px;
  padding: 2px 6px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--popover);
  color: var(--popover-foreground);
  font: 12px system-ui;
  white-space: nowrap;
  pointer-events: none;
}
.pptx-el .pptx-pin[data-failed] {
  background: var(--destructive);
  color: var(--destructive-foreground);
}
.pptx-shape-svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  overflow: visible;
  pointer-events: none;
}
.pptx-text {
  position: relative;
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: visible;
}
.pptx-text p {
  margin: 0;
  padding: 0;
  line-height: 1.2;
  white-space: pre-wrap;
  word-break: break-word;
}
.pptx-text.pptx-nowrap p {
  white-space: pre;
}
.pptx-text a, .pptx-link-overlay {
  cursor: pointer;
}
.pptx-link-overlay {
  z-index: 1;
}
.pptx-text a {
  position: relative;
  z-index: 2;
}
.pptx-text a:hover {
  text-decoration: underline;
}
.pptx-pic-frame {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
}
.pptx-pic-img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: fill;
}
.pptx-table {
  width: 100%;
  height: 100%;
  border-collapse: collapse;
  table-layout: fixed;
}
.pptx-table td {
  padding: 4px 6px;
  vertical-align: middle;
  overflow: hidden;
}
.pptx-placeholder {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 8px;
  border: 1px dashed rgba(100, 116, 139, 0.55);
  background: rgba(148, 163, 184, 0.12);
  color: #475569;
  font-size: 13px;
  text-align: center;
  user-select: text;
}
`;
}

function cssTransformFor(box: PptxBoxTransform): string {
  const parts: string[] = [];
  if (Math.abs(box.rotationDeg) > 0.01) {
    parts.push(`rotate(${box.rotationDeg}deg)`);
  }
  if (box.flipH || box.flipV) {
    parts.push(`scale(${box.flipH ? -1 : 1}, ${box.flipV ? -1 : 1})`);
  }
  return parts.join(" ");
}

function applyBoxStyle(el: HTMLElement, box: PptxBoxTransform): void {
  el.style.left = `${box.x}px`;
  el.style.top = `${box.y}px`;
  el.style.width = `${Math.max(box.width, 0)}px`;
  el.style.height = `${Math.max(box.height, 0)}px`;
  const transform = cssTransformFor(box);
  if (transform.length > 0) {
    el.style.transform = transform;
  }
}

function dashArrayFor(dash: PptxDashStyle, widthPx: number): string | null {
  const w = Math.max(widthPx, 1);
  switch (dash) {
    case "solid":
      return null;
    case "dot":
    case "sysDot":
      return `${w} ${w * 2}`;
    case "dash":
    case "sysDash":
      return `${w * 4} ${w * 3}`;
    case "lgDash":
      return `${w * 8} ${w * 3}`;
    case "dashDot":
      return `${w * 4} ${w * 2} ${w} ${w * 2}`;
  }
}

function cssBorderStyleFor(dash: PptxDashStyle): string {
  if (dash === "dot" || dash === "sysDot") return "dotted";
  if (dash === "solid") return "solid";
  return "dashed";
}

function cssBorderFor(stroke: PptxStroke | null): string {
  if (stroke === null) return "";
  return `${stroke.widthPx}px ${cssBorderStyleFor(stroke.dash)} ${stroke.color}`;
}

function cssFillString(fill: PptxFill): string | null {
  switch (fill.kind) {
    case "none":
    case "image":
      return null;
    case "solid":
      return fill.color;
    case "linearGradient": {
      const stops = fill.stops
        .map((s) => `${s.color} ${s.positionPercent.toFixed(1)}%`)
        .join(", ");
      return `linear-gradient(${fill.angleDeg.toFixed(1)}deg, ${stops})`;
    }
    case "radialGradient": {
      const stops = fill.stops
        .map((s) => `${s.color} ${s.positionPercent.toFixed(1)}%`)
        .join(", ");
      return `radial-gradient(circle, ${stops})`;
    }
  }
}

const MAX_AUTO_NUMBER = 1_000_000;

function toRoman(num: number): string {
  if (!Number.isFinite(num)) return "i";
  const pairs: ReadonlyArray<readonly [number, string]> = [
    [1000, "m"],
    [900, "cm"],
    [500, "d"],
    [400, "cd"],
    [100, "c"],
    [90, "xc"],
    [50, "l"],
    [40, "xl"],
    [10, "x"],
    [9, "ix"],
    [5, "v"],
    [4, "iv"],
    [1, "i"],
  ];
  let n = Math.max(1, Math.min(Math.trunc(num), 3999));
  let out = "";
  for (const [val, sym] of pairs) {
    while (n >= val) {
      out += sym;
      n -= val;
    }
  }
  return out;
}

function toAlpha(num: number): string {
  if (!Number.isFinite(num)) return "a";
  let n = Math.max(1, Math.min(Math.trunc(num), MAX_AUTO_NUMBER));
  let out = "";
  while (n > 0) {
    n -= 1;
    out = String.fromCharCode(97 + (n % 26)) + out;
    n = Math.floor(n / 26);
  }
  return out;
}

function formatAutoNumber(scheme: string, value: number): string {
  switch (scheme) {
    case "arabicParenR":
      return `${value})`;
    case "arabicParenBoth":
      return `(${value})`;
    case "arabicPlain":
      return String(value);
    case "alphaLcPeriod":
      return `${toAlpha(value)}.`;
    case "alphaUcPeriod":
      return `${toAlpha(value).toUpperCase()}.`;
    case "alphaLcParenR":
      return `${toAlpha(value)})`;
    case "alphaUcParenR":
      return `${toAlpha(value).toUpperCase()})`;
    case "romanLcPeriod":
      return `${toRoman(value)}.`;
    case "romanUcPeriod":
      return `${toRoman(value).toUpperCase()}.`;
    default:
      return `${value}.`;
  }
}

function appendShapePath(input: {
  readonly svg: SVGSVGElement;
  readonly spec: {
    readonly d: string;
    readonly viewBoxWidth: number;
    readonly viewBoxHeight: number;
    readonly fill: boolean;
    readonly stroke: boolean;
  };
  readonly fillAttr: string;
  readonly stroke: PptxStroke | null;
  readonly wrapSubViewport: boolean;
}): void {
  const { svg, spec, fillAttr, stroke, wrapSubViewport } = input;
  const pathEl = document.createElementNS(SVG_NS, "path");
  pathEl.setAttribute("d", spec.d);
  pathEl.setAttribute("fill", spec.fill ? fillAttr : "none");
  if (spec.stroke && stroke !== null) {
    pathEl.setAttribute("stroke", stroke.color);
    pathEl.setAttribute("stroke-width", String(stroke.widthPx));
    pathEl.setAttribute("vector-effect", "non-scaling-stroke");
    const dash = dashArrayFor(stroke.dash, stroke.widthPx);
    if (dash !== null) {
      pathEl.setAttribute("stroke-dasharray", dash);
    }
  } else {
    pathEl.setAttribute("stroke", "none");
  }
  if (wrapSubViewport) {
    const subSvg = document.createElementNS(SVG_NS, "svg");
    subSvg.setAttribute("x", "0");
    subSvg.setAttribute("y", "0");
    subSvg.setAttribute("width", "100%");
    subSvg.setAttribute("height", "100%");
    subSvg.setAttribute(
      "viewBox",
      `0 0 ${spec.viewBoxWidth} ${spec.viewBoxHeight}`,
    );
    subSvg.setAttribute("preserveAspectRatio", "none");
    subSvg.append(pathEl);
    svg.append(subSvg);
  } else {
    svg.append(pathEl);
  }
}

function buildLinkElement(link: PptxLink): HTMLAnchorElement {
  const anchor = document.createElement("a");
  if (link.kind === "external") {
    anchor.setAttribute("href", link.href);
  } else {
    anchor.setAttribute("href", `#slide-${link.slideNumber}`);
    anchor.setAttribute("data-slide-target", String(link.slideNumber));
  }
  return anchor;
}

function buildPlaceholderDiv(label: string): HTMLDivElement {
  const div = document.createElement("div");
  div.className = "pptx-placeholder";
  div.textContent = label;
  return div;
}

function renderRunDom(run: PptxRun): HTMLElement {
  if (run.text === "\n") return document.createElement("br");
  if (run.text.length === 0) {
    const spacer = document.createElement("span");
    spacer.style.fontSize = `${run.fontSizePx}px`;
    spacer.textContent = "\u200B";
    return spacer;
  }
  const node: HTMLElement =
    run.link !== null
      ? buildLinkElement(run.link)
      : document.createElement("span");
  node.textContent = run.text;
  node.style.fontFamily = run.fontFamily;
  node.style.fontSize = `${run.fontSizePx}px`;
  node.style.color = run.color;
  if (run.bold) node.style.fontWeight = "700";
  if (run.italic) node.style.fontStyle = "italic";
  const decorations: string[] = [];
  if (run.underline) decorations.push("underline");
  if (run.strikethrough) decorations.push("line-through");
  if (decorations.length > 0) {
    node.style.textDecoration = decorations.join(" ");
  }
  if (run.baselinePercent !== 0) {
    node.style.verticalAlign = run.baselinePercent > 0 ? "super" : "sub";
    node.style.fontSize = `${run.fontSizePx * 0.65}px`;
  }
  return node;
}

function renderParagraphDom(
  para: PptxParagraph,
  autoNumCounters: Map<number, number>,
): HTMLParagraphElement {
  const p = document.createElement("p");
  p.style.textAlign = para.align;
  if (para.marginLeftPx > 0) p.style.paddingLeft = `${para.marginLeftPx}px`;
  if (para.indentPx !== 0) p.style.textIndent = `${para.indentPx}px`;
  if (para.spaceBeforePx > 0) p.style.marginTop = `${para.spaceBeforePx}px`;
  if (para.spaceAfterPx > 0) p.style.marginBottom = `${para.spaceAfterPx}px`;
  if (para.lineHeight !== null) p.style.lineHeight = String(para.lineHeight);

  const hasVisibleText = para.runs.some((r) => r.text.length > 0);
  if (hasVisibleText && para.bullet.kind !== "none") {
    p.append(
      renderBulletMarker({
        bullet: para.bullet,
        level: para.level,
        counters: autoNumCounters,
        fallbackSizePx: para.runs[0]?.fontSizePx ?? 16,
        fallbackColor: para.runs[0]?.color ?? "#000000",
      }),
    );
  } else if (para.bullet.kind !== "autoNum") {
    autoNumCounters.delete(para.level);
  }

  for (const run of para.runs) {
    p.append(renderRunDom(run));
  }
  return p;
}

function renderTextBodyDom(textBody: PptxTextBody): HTMLDivElement {
  const container = document.createElement("div");
  container.className = "pptx-text";
  container.style.paddingLeft = `${textBody.paddingLeftPx}px`;
  container.style.paddingRight = `${textBody.paddingRightPx}px`;
  container.style.paddingTop = `${textBody.paddingTopPx}px`;
  container.style.paddingBottom = `${textBody.paddingBottomPx}px`;
  if (textBody.verticalAnchor === "middle") {
    container.style.justifyContent = "center";
  } else if (textBody.verticalAnchor === "bottom") {
    container.style.justifyContent = "flex-end";
  } else {
    container.style.justifyContent = "flex-start";
  }
  if (!textBody.wrap) {
    container.classList.add("pptx-nowrap");
  }

  const autoNumCounters = new Map<number, number>();
  for (const para of textBody.paragraphs) {
    container.append(renderParagraphDom(para, autoNumCounters));
  }
  return container;
}

function renderBulletMarker(input: {
  readonly bullet: Exclude<PptxBullet, { readonly kind: "none" }>;
  readonly level: number;
  readonly counters: Map<number, number>;
  readonly fallbackSizePx: number;
  readonly fallbackColor: string;
}): HTMLSpanElement {
  const { bullet, level, counters, fallbackSizePx, fallbackColor } = input;
  const span = document.createElement("span");
  span.style.marginRight = "0.35em";
  span.style.color = bullet.color ?? fallbackColor;
  span.style.fontSize = `${bullet.sizePx ?? fallbackSizePx}px`;
  if (bullet.kind === "char") {
    counters.delete(level);
    if (bullet.fontFamily !== null) {
      span.style.fontFamily = bullet.fontFamily;
    }
    span.textContent = bullet.char;
  } else {
    const safeStartAt = Number.isFinite(bullet.startAt)
      ? Math.max(1, Math.min(Math.trunc(bullet.startAt), MAX_AUTO_NUMBER))
      : 1;
    const next = (counters.get(level) ?? safeStartAt - 1) + 1;
    counters.set(level, next);
    span.textContent = formatAutoNumber(bullet.scheme, next);
  }
  return span;
}

export function renderPptxToShadowDom(options: {
  readonly presentation: PptxPresentation;
  readonly archive: PptxArchive;
  readonly body: HTMLElement;
  readonly shadow: ShadowRoot;
  readonly scrollContainer: HTMLElement;
}): RenderedPptxDom {
  const { presentation, archive, body, shadow, scrollContainer } = options;
  let disposed = false;
  let gradientCounter = 0;
  let markerCounter = 0;
  const createdBlobUrls = new Set<string>();
  const mediaCache = new Map<string, Promise<MediaResolution>>();
  const slideHydrators = new Map<HTMLElement, Array<() => void>>();

  const isDisposed = (): boolean => disposed;

  function loadMedia(mediaPath: string): Promise<MediaResolution> {
    const existing = mediaCache.get(mediaPath);
    if (existing !== undefined) return existing;
    const pending = (async (): Promise<MediaResolution> => {
      try {
        const bytes = await archive.readMediaBytes(mediaPath, isDisposed);
        if (isDisposed() || bytes === null) {
          return { kind: "unsupported", label: "Missing image" };
        }
        const sniffed = sniffSafeEmbeddedImage(bytes, mediaPath);
        if (sniffed.kind === "unsupported") {
          return { kind: "unsupported", label: sniffed.label };
        }
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        const blob = new Blob([copy], { type: sniffed.mediaType });
        const url = URL.createObjectURL(blob);
        if (isDisposed()) {
          URL.revokeObjectURL(url);
          return { kind: "unsupported", label: "Image" };
        }
        createdBlobUrls.add(url);
        return { kind: "url", url };
      } catch {
        return { kind: "unsupported", label: "Image could not be loaded" };
      }
    })();
    mediaCache.set(mediaPath, pending);
    return pending;
  }

  function registerSlideHydrator(slideEl: HTMLElement, task: () => void): void {
    const list = slideHydrators.get(slideEl);
    if (list !== undefined) {
      list.push(task);
    } else {
      slideHydrators.set(slideEl, [task]);
    }
  }

  function buildShapeSvg(
    shape: PptxShapeElement,
    slideEl: HTMLElement,
  ): SVGSVGElement | null {
    const hasVisibleFill = shape.fill.kind !== "none";
    const hasVisibleStroke = shape.stroke !== null;
    if (!hasVisibleFill && !hasVisibleStroke) return null;

    const specs = geometryToSvgPaths(shape.geometry, shape.width, shape.height);
    if (specs.length === 0) return null;

    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("class", "pptx-shape-svg");
    const primary = specs[0];
    const hasMixedViewBoxes = specs.some(
      (spec) =>
        spec.viewBoxWidth !== primary.viewBoxWidth ||
        spec.viewBoxHeight !== primary.viewBoxHeight,
    );
    svg.setAttribute(
      "viewBox",
      hasMixedViewBoxes
        ? `0 0 ${Math.max(shape.width, 1)} ${Math.max(shape.height, 1)}`
        : `0 0 ${primary.viewBoxWidth} ${primary.viewBoxHeight}`,
    );
    svg.setAttribute("preserveAspectRatio", "none");

    let fillAttr = "none";
    if (shape.fill.kind === "solid") {
      fillAttr = shape.fill.color;
    } else if (
      shape.fill.kind === "linearGradient" ||
      shape.fill.kind === "radialGradient"
    ) {
      const defs = document.createElementNS(SVG_NS, "defs");
      const gradId = `pptx-grad-${gradientCounter++}`;
      if (shape.fill.kind === "linearGradient") {
        const grad = document.createElementNS(SVG_NS, "linearGradient");
        grad.setAttribute("id", gradId);
        // Convert CSS angleDeg (0=up, 90=right) to SVG x1/y1/x2/y2.
        const rad = ((shape.fill.angleDeg - 90) * Math.PI) / 180;
        const dx = Math.cos(rad);
        const dy = Math.sin(rad);
        grad.setAttribute("x1", `${(0.5 - dx * 0.5) * 100}%`);
        grad.setAttribute("y1", `${(0.5 - dy * 0.5) * 100}%`);
        grad.setAttribute("x2", `${(0.5 + dx * 0.5) * 100}%`);
        grad.setAttribute("y2", `${(0.5 + dy * 0.5) * 100}%`);
        for (const stop of shape.fill.stops) {
          const s = document.createElementNS(SVG_NS, "stop");
          s.setAttribute("offset", `${stop.positionPercent}%`);
          s.setAttribute("stop-color", stop.color);
          grad.append(s);
        }
        defs.append(grad);
      } else {
        const grad = document.createElementNS(SVG_NS, "radialGradient");
        grad.setAttribute("id", gradId);
        for (const stop of shape.fill.stops) {
          const s = document.createElementNS(SVG_NS, "stop");
          s.setAttribute("offset", `${stop.positionPercent}%`);
          s.setAttribute("stop-color", stop.color);
          grad.append(s);
        }
        defs.append(grad);
      }
      svg.append(defs);
      fillAttr = `url(#${gradId})`;
    } else if (shape.fill.kind === "image") {
      const mediaPath = shape.fill.mediaPath;
      const defs = document.createElementNS(SVG_NS, "defs");
      const patternId = `pptx-pat-${gradientCounter++}`;
      const pattern = document.createElementNS(SVG_NS, "pattern");
      pattern.setAttribute("id", patternId);
      pattern.setAttribute("patternContentUnits", "objectBoundingBox");
      pattern.setAttribute("width", "1");
      pattern.setAttribute("height", "1");
      const svgImg = document.createElementNS(SVG_NS, "image");
      svgImg.setAttribute("width", "1");
      svgImg.setAttribute("height", "1");
      svgImg.setAttribute("preserveAspectRatio", "xMidYMid slice");
      pattern.append(svgImg);
      defs.append(pattern);
      svg.append(defs);
      fillAttr = `url(#${patternId})`;
      registerSlideHydrator(slideEl, () => {
        void loadMedia(mediaPath).then((res) => {
          if (isDisposed()) return;
          if (res.kind === "url") {
            svgImg.setAttribute("href", res.url);
          }
        });
      });
    }

    for (const spec of specs) {
      appendShapePath({
        svg,
        spec,
        fillAttr,
        stroke: shape.stroke,
        wrapSubViewport: hasMixedViewBoxes,
      });
    }
    return svg;
  }

  function renderShape(
    shape: PptxShapeElement,
    slideEl: HTMLElement,
  ): HTMLElement {
    const el = document.createElement("div");
    el.className = "pptx-el";
    applyBoxStyle(el, shape);

    const svg = buildShapeSvg(shape, slideEl);
    if (svg !== null) {
      el.append(svg);
    }
    if (shape.textBody !== null) {
      el.append(renderTextBodyDom(shape.textBody));
    }
    if (shape.link !== null) {
      const overlay = buildLinkElement(shape.link);
      overlay.className = "pptx-link-overlay";
      overlay.style.position = "absolute";
      overlay.style.inset = "0";
      overlay.setAttribute(
        "aria-label",
        shape.link.kind === "external"
          ? shape.link.href
          : `Go to slide ${shape.link.slideNumber}`,
      );
      el.append(overlay);
    }
    return el;
  }

  function renderPicture(
    pic: PptxPictureElement,
    slideEl: HTMLElement,
  ): HTMLElement {
    const el = document.createElement("div");
    el.className = "pptx-el";
    applyBoxStyle(el, pic);

    const frame = document.createElement("div");
    frame.className = "pptx-pic-frame";
    if (pic.stroke !== null) {
      frame.style.border = cssBorderFor(pic.stroke);
    }
    if (pic.geometry?.kind === "preset" && pic.geometry.name === "ellipse") {
      frame.style.borderRadius = "50%";
    } else if (
      pic.geometry?.kind === "preset" &&
      pic.geometry.name === "roundRect"
    ) {
      frame.style.borderRadius = `${Math.min(pic.width, pic.height) * 0.12}px`;
    }

    if (pic.mediaPath === null) {
      frame.append(buildPlaceholderDiv("External or missing image"));
    } else {
      const mediaPath = pic.mediaPath;
      const img = document.createElement("img");
      img.className = "pptx-pic-img";
      img.alt = pic.alt;
      img.draggable = false;
      if (pic.crop !== null) {
        const visibleW = Math.max(1 - pic.crop.left - pic.crop.right, 0.01);
        const visibleH = Math.max(1 - pic.crop.top - pic.crop.bottom, 0.01);
        img.style.position = "absolute";
        img.style.width = `${(100 / visibleW).toFixed(2)}%`;
        img.style.height = `${(100 / visibleH).toFixed(2)}%`;
        img.style.left = `${(-(pic.crop.left / visibleW) * 100).toFixed(2)}%`;
        img.style.top = `${(-(pic.crop.top / visibleH) * 100).toFixed(2)}%`;
      }
      frame.append(img);

      registerSlideHydrator(slideEl, () => {
        void loadMedia(mediaPath).then((res) => {
          if (isDisposed()) return;
          if (res.kind === "url") {
            img.src = res.url;
          } else {
            img.replaceWith(buildPlaceholderDiv(res.label));
          }
        });
      });
    }

    if (pic.link !== null) {
      const anchor = buildLinkElement(pic.link);
      anchor.style.display = "block";
      anchor.style.width = "100%";
      anchor.style.height = "100%";
      anchor.append(frame);
      el.append(anchor);
    } else {
      el.append(frame);
    }
    return el;
  }

  function renderConnector(cxn: PptxConnectorElement): HTMLElement {
    const el = document.createElement("div");
    el.className = "pptx-el";
    applyBoxStyle(el, cxn);
    if (cxn.stroke === null) return el;

    const w = Math.max(cxn.width, 1);
    const h = Math.max(cxn.height, 1);
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("class", "pptx-shape-svg");
    svg.setAttribute("viewBox", `0 0 ${w} ${h}`);

    const defs = document.createElementNS(SVG_NS, "defs");
    let headId: string | null = null;
    let tailId: string | null = null;
    const makeArrowMarker = (orient: string): string => {
      const id = `pptx-arrow-${markerCounter++}`;
      const marker = document.createElementNS(SVG_NS, "marker");
      marker.setAttribute("id", id);
      marker.setAttribute("viewBox", "0 0 10 10");
      marker.setAttribute("refX", "8");
      marker.setAttribute("refY", "5");
      marker.setAttribute("markerWidth", "6");
      marker.setAttribute("markerHeight", "6");
      marker.setAttribute("orient", orient);
      const poly = document.createElementNS(SVG_NS, "path");
      poly.setAttribute("d", "M 0 0 L 10 5 L 0 10 Z");
      poly.setAttribute("fill", cxn.stroke?.color ?? "#000000");
      marker.append(poly);
      defs.append(marker);
      return id;
    };
    if (cxn.headArrow) headId = makeArrowMarker("auto-start-reverse");
    if (cxn.tailArrow) tailId = makeArrowMarker("auto");
    if (headId !== null || tailId !== null) svg.append(defs);

    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", buildConnectorPath(cxn.preset, {}, w, h));
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", cxn.stroke.color);
    path.setAttribute("stroke-width", String(cxn.stroke.widthPx));
    const dash = dashArrayFor(cxn.stroke.dash, cxn.stroke.widthPx);
    if (dash !== null) path.setAttribute("stroke-dasharray", dash);
    if (headId !== null) path.setAttribute("marker-start", `url(#${headId})`);
    if (tailId !== null) path.setAttribute("marker-end", `url(#${tailId})`);
    svg.append(path);
    el.append(svg);
    return el;
  }

  function renderTableCell(
    cell: PptxTableCell,
    slideEl: HTMLElement,
  ): HTMLTableCellElement {
    const td = document.createElement("td");
    if (cell.colSpan > 1) td.colSpan = cell.colSpan;
    if (cell.rowSpan > 1) td.rowSpan = cell.rowSpan;
    const fillCss = cssFillString(cell.fill);
    if (fillCss !== null) {
      td.style.background = fillCss;
    } else if (cell.fill.kind === "image") {
      const mediaPath = cell.fill.mediaPath;
      registerSlideHydrator(slideEl, () => {
        void loadMedia(mediaPath).then((res) => {
          if (!isDisposed() && res.kind === "url") {
            td.style.backgroundImage = `url("${res.url}")`;
            td.style.backgroundSize = "cover";
          }
        });
      });
    }
    const defaultBorder = "1px solid rgba(148, 163, 184, 0.35)";
    td.style.borderTop = cssBorderFor(cell.borders.top) || defaultBorder;
    td.style.borderRight = cssBorderFor(cell.borders.right) || defaultBorder;
    td.style.borderBottom = cssBorderFor(cell.borders.bottom) || defaultBorder;
    td.style.borderLeft = cssBorderFor(cell.borders.left) || defaultBorder;
    if (cell.textBody !== null) {
      td.append(renderTextBodyDom(cell.textBody));
    }
    return td;
  }

  function renderTable(
    tableEl: PptxTableElement,
    slideEl: HTMLElement,
  ): HTMLElement {
    const el = document.createElement("div");
    el.className = "pptx-el";
    applyBoxStyle(el, tableEl);

    const table = document.createElement("table");
    table.className = "pptx-table";
    if (tableEl.colWidthsPx.length > 0) {
      const colgroup = document.createElement("colgroup");
      const totalColW = tableEl.colWidthsPx.reduce((acc, w) => acc + w, 0);
      for (const w of tableEl.colWidthsPx) {
        const col = document.createElement("col");
        if (totalColW > 0) {
          col.style.width = `${((w / totalColW) * 100).toFixed(2)}%`;
        }
        colgroup.append(col);
      }
      table.append(colgroup);
    }

    const tbody = document.createElement("tbody");
    for (const row of tableEl.rows) {
      const tr = document.createElement("tr");
      if (row.heightPx > 0) tr.style.height = `${row.heightPx}px`;
      for (const cell of row.cells) {
        if (cell.hMerge || cell.vMerge) continue;
        tr.append(renderTableCell(cell, slideEl));
      }
      tbody.append(tr);
    }
    table.append(tbody);
    el.append(table);
    return el;
  }

  function renderGroup(
    group: PptxGroupElement,
    slideEl: HTMLElement,
  ): HTMLElement {
    const el = document.createElement("div");
    el.className = "pptx-el";
    applyBoxStyle(el, group);

    const inner = document.createElement("div");
    inner.style.position = "relative";
    inner.style.width = `${group.childExtentX}px`;
    inner.style.height = `${group.childExtentY}px`;
    const scaleX =
      group.childExtentX > 0 ? group.width / group.childExtentX : 1;
    const scaleY =
      group.childExtentY > 0 ? group.height / group.childExtentY : 1;
    inner.style.transformOrigin = "top left";
    inner.style.transform = `scale(${scaleX}, ${scaleY}) translate(${-group.childOffsetX}px, ${-group.childOffsetY}px)`;

    for (const child of group.children) {
      inner.append(renderElement(child, slideEl));
    }
    el.append(inner);
    return el;
  }

  function renderElement(
    element: PptxElement,
    slideEl: HTMLElement,
  ): HTMLElement {
    const node = renderContent(element, slideEl);
    node.dataset.pptxKind = element.kind;
    if (element.kind === "picture")
      node.dataset.description = element.alt.slice(0, 120);
    return node;
  }

  function renderContent(
    element: PptxElement,
    slideEl: HTMLElement,
  ): HTMLElement {
    switch (element.kind) {
      case "shape":
        return renderShape(element, slideEl);
      case "picture":
        return renderPicture(element, slideEl);
      case "connector":
        return renderConnector(element);
      case "table":
        return renderTable(element, slideEl);
      case "group":
        return renderGroup(element, slideEl);
      case "placeholder": {
        const el = document.createElement("div");
        el.className = "pptx-el";
        applyBoxStyle(el, element);
        el.append(buildPlaceholderDiv(element.label));
        return el;
      }
    }
  }

  function applySlideBackground(slideEl: HTMLElement, slide: PptxSlide): void {
    const css = cssFillString(slide.background);
    if (css !== null) {
      slideEl.style.background = css;
      return;
    }
    if (slide.background.kind === "image") {
      const mediaPath = slide.background.mediaPath;
      registerSlideHydrator(slideEl, () => {
        void loadMedia(mediaPath).then((res) => {
          if (!isDisposed() && res.kind === "url") {
            slideEl.style.backgroundImage = `url("${res.url}")`;
            slideEl.style.backgroundSize = "cover";
            slideEl.style.backgroundPosition = "center";
          }
        });
      });
    }
  }

  const style = document.createElement("style");
  style.textContent = buildStylesheet(
    presentation.slideWidthPx,
    presentation.slideHeightPx,
  );
  shadow.append(style);

  const wrapper = document.createElement("div");
  wrapper.className = "pptx-wrapper";
  const pages: HTMLElement[] = [];

  for (const slide of presentation.slides) {
    const section = document.createElement("section");
    section.className = "pptx-slide";
    section.setAttribute("aria-label", `Slide ${slide.index}`);
    section.setAttribute("data-slide-index", String(slide.index));
    section.style.width = `${presentation.slideWidthPx}px`;
    section.style.height = `${presentation.slideHeightPx}px`;

    applySlideBackground(section, slide);
    for (const element of slide.elements) {
      section.append(renderElement(element, section));
    }

    wrapper.append(section);
    pages.push(section);
  }
  body.append(wrapper);

  const hydrateSlide = (slideEl: HTMLElement): void => {
    const tasks = slideHydrators.get(slideEl);
    if (tasks === undefined) return;
    slideHydrators.delete(slideEl);
    for (const task of tasks) {
      task();
    }
  };

  let observer: IntersectionObserver | null = null;
  if (typeof IntersectionObserver !== "undefined") {
    observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting && entry.target instanceof HTMLElement) {
            hydrateSlide(entry.target);
            observer?.unobserve(entry.target);
          }
        }
      },
      { root: scrollContainer, rootMargin: "1200px 0px" },
    );
  }

  pages.forEach((slideEl, idx) => {
    if (idx < EAGER_SLIDE_MEDIA_COUNT || observer === null) {
      hydrateSlide(slideEl);
    } else if (slideHydrators.has(slideEl)) {
      observer.observe(slideEl);
    }
  });

  return {
    wrapper,
    pages,
    naturalPageWidth: presentation.slideWidthPx,
    dispose: () => {
      disposed = true;
      observer?.disconnect();
      slideHydrators.clear();
      for (const url of createdBlobUrls) {
        URL.revokeObjectURL(url);
      }
      createdBlobUrls.clear();
    },
  };
}
