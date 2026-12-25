import {
  arrowReach,
  lineEnds,
  ovalCurve,
  penOutline,
} from "@/components/canvas-artifact/canvas-geometry";
import {
  noteDimensions,
  TITLE_FONT_SIZE,
  titleLine,
} from "@/components/canvas-artifact/canvas-model";
import {
  fittedTitleSize,
  TITLE_PADDING,
} from "@/components/canvas-artifact/canvas-title-fit";
import type { CanvasNote } from "@traycer/protocol/persistence/epic/canvas-layout";
import { drawing, make } from "./view";

const INK = "var(--color-text-primary)";
const ARROW_HEAD_LENGTH = 8;

function luminance(channels: readonly number[]): number {
  const [red, green, blue] = channels.map((channel) => {
    const share = channel / 255;
    return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

const swatch = document.createElement("canvas").getContext("2d", {
  willReadFrequently: true,
});
/** Black or white words, whichever reads better on the note's own colour. */
function wordsOn(color: string | undefined): string {
  if (color === undefined || swatch === null || !CSS.supports("color", color))
    return INK;
  swatch.fillStyle = color;
  swatch.fillRect(0, 0, 1, 1);
  const back = luminance([...swatch.getImageData(0, 0, 1, 1).data].slice(0, 3));
  const dark = luminance([32, 32, 32]);
  return (back + 0.05) / (dark + 0.05) >= 1.05 / (back + 0.05)
    ? "#202020"
    : "#ffffff";
}

function shape(note: CanvasNote): SVGElement {
  const { width, height } = noteDimensions(note);
  const color = note.color ?? INK;
  const pen =
    note.type === "pen" ? penOutline(note.points, note.size ?? 4) : null;
  const svg = drawing("svg", {
    viewBox: `0 0 ${pen?.width ?? width} ${pen?.height ?? height}`,
    preserveAspectRatio: "none",
  });
  if (pen !== null) {
    svg.append(drawing("path", { d: pen.path, fill: color }));
    return svg;
  }
  const size = note.size ?? 2;
  const stroke = { fill: "none", stroke: color, "stroke-width": size };
  if (note.type === "rect")
    svg.append(
      drawing("rect", {
        x: 1,
        y: 1,
        width: Math.max(1, width - 2),
        height: Math.max(1, height - 2),
        rx: 4,
        ...stroke,
      }),
    );
  else if (note.type === "oval")
    svg.append(drawing("ellipse", { ...ovalCurve(note), ...stroke }));
  else {
    const ends = lineEnds(note);
    svg.append(drawing("line", { ...ends, ...stroke }));
    if (note.type === "arrow") svg.append(arrowHead(ends, size, color));
  }
  return svg;
}

function arrowHead(
  ends: Readonly<Record<"x1" | "y1" | "x2" | "y2", number>>,
  size: number,
  color: string,
): SVGElement {
  const reach = arrowReach(ends, size * ARROW_HEAD_LENGTH);
  const turn = Math.atan2(reach.y2 - reach.y1, reach.x2 - reach.x1);
  return drawing("path", {
    d: "M-8,-3 L-8,3 L1,0 z",
    fill: color,
    transform: `translate(${ends.x2} ${ends.y2}) rotate(${(turn * 180) / Math.PI}) scale(${size})`,
  });
}

function words(note: CanvasNote): HTMLElement {
  const title = note.type === "title";
  const element = make("div", title ? "title" : "sticky");
  const size = note.size ?? (title ? TITLE_FONT_SIZE : 14);
  element.style.fontSize = `${size}px`;
  element.style.color = title ? (note.color ?? INK) : wordsOn(note.color);
  if (!title && note.color !== undefined) element.style.background = note.color;
  const text = make("span", "");
  text.textContent = title ? titleLine(note.text) : (note.text ?? "");
  element.append(text);
  if (title) {
    const room = noteDimensions(note).width - 2 * TITLE_PADDING;
    requestAnimationFrame(() => {
      if (text.offsetWidth > 0)
        element.style.fontSize = `${fittedTitleSize(size, text.offsetWidth, room)}px`;
    });
  }
  return element;
}

function picture(note: CanvasNote, address: string | null): HTMLElement {
  const missing = make("div", "no-image");
  missing.textContent = "Image unavailable";
  if (address === null) return missing;
  const image = make("img", "");
  image.alt = note.text || "Canvas image";
  image.decoding = "async";
  image.draggable = false;
  image.addEventListener("error", () => image.replaceWith(missing));
  image.src = address;
  return image;
}

export function drawNote(
  note: CanvasNote,
  imageAddress: (path: string) => string | null,
): Element {
  if (note.type === "image")
    return picture(
      note,
      note.src === undefined ? null : imageAddress(note.src),
    );
  if (
    note.type === undefined ||
    note.type === "sticky" ||
    note.type === "title"
  )
    return words(note);
  return shape(note);
}

export function noteFrame(note: CanvasNote) {
  const { width, height } = noteDimensions(note);
  const x = note.x ?? 0;
  const y = note.y ?? 0;
  const line = note.type === "line" || note.type === "arrow";
  return {
    x: line ? Math.min(x, note.x2 ?? x) : x,
    y: line ? Math.min(y, note.y2 ?? y) : y,
    w: width,
    h: height,
  };
}
