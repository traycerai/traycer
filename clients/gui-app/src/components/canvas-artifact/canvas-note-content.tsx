import { useId, useLayoutEffect, useRef, type CSSProperties } from "react";
import { parse, wcagContrast } from "culori";
import type { CanvasNote } from "@traycer/protocol/persistence/epic/canvas-layout";
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import { focusCanvasAround } from "@/lib/canvas-page";
import { cn } from "@/lib/utils";
import { CanvasImage } from "./canvas-image";
import { arrowReach, lineEnds, ovalCurve, penOutline } from "./canvas-geometry";
import {
  NO_WORDS,
  noteDimensions,
  TITLE_FONT_SIZE,
  titleLine,
} from "./canvas-model";
/**
 * The band laid over a mark's ink to take the pointer for it, `width` canvas
 * pixels across: a 2-pixel line is too thin to press, and nothing else of the
 * mark's box takes the pointer (see `isInkNote`). The width is measured on the
 * canvas and not in the mark's own drawing, which a resize stretches. The
 * round ends reach an arrow's tip and give a line of no length a spot.
 */
function inkGrab(width: number) {
  return {
    fill: "none",
    stroke: "transparent",
    strokeWidth: width,
    strokeLinecap: "round",
    vectorEffect: "non-scaling-stroke",
    pointerEvents: "stroke",
  } as const;
}
/**
 * What takes the pointer for a closed shape. A band no narrower than the shape
 * leaves no inside, and a browser strokes a line that wide with a hole where
 * the shape is. That one is filled instead, out to where the band would end.
 */
function shapeGrab(size: { width: number; height: number }, width: number) {
  return width < Math.min(size.width, size.height)
    ? { reach: 0, band: inkGrab(width) }
    : {
        reach: width / 2,
        band: { fill: "transparent", pointerEvents: "fill" } as const,
      };
}
// An arrow's head, in widths of its line: how wide it is, and how far behind
// the arrow's end it starts.
const ARROW_HEAD_WIDTH = 6;
const ARROW_HEAD_LENGTH = 8;
function CanvasLine({
  note,
  grabWidth,
}: {
  readonly note: CanvasNote;
  readonly grabWidth: number | null;
}) {
  const markerId = useId();
  const { width, height } = noteDimensions(note);
  const color = note.color ?? "var(--foreground)";
  const stroke = note.size ?? 2;
  const ends = lineEnds(note);
  const painted =
    note.type === "arrow"
      ? {
          ends: arrowReach(ends, stroke * ARROW_HEAD_LENGTH),
          width: stroke * ARROW_HEAD_WIDTH,
        }
      : { ends, width: stroke };
  return (
    <svg
      className="h-full w-full overflow-visible"
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      aria-label={note.type}
    >
      <defs>
        <marker
          id={markerId}
          markerWidth="10"
          markerHeight="10"
          refX={ARROW_HEAD_LENGTH}
          refY="3"
          orient="auto"
          markerUnits="strokeWidth"
        >
          <path d="M0,0 L0,6 L9,3 z" fill={color} />
        </marker>
      </defs>
      <line
        {...ends}
        stroke={color}
        strokeWidth={stroke}
        markerEnd={note.type === "arrow" ? `url(#${markerId})` : undefined}
      />
      {grabWidth === null ? null : (
        <line
          {...painted.ends}
          {...inkGrab(Math.max(grabWidth, painted.width))}
        />
      )}
    </svg>
  );
}
function CanvasShape({
  note,
  grabWidth,
}: {
  readonly note: CanvasNote;
  readonly grabWidth: number | null;
}) {
  const { width, height } = noteDimensions(note);
  const color = note.color ?? "var(--foreground)";
  if (note.type === "line" || note.type === "arrow")
    return <CanvasLine note={note} grabWidth={grabWidth} />;
  if (note.type === "pen") {
    const pen = penOutline(note.points, note.size ?? 4);
    return (
      <svg
        className="h-full w-full overflow-visible"
        viewBox={`0 0 ${pen.width} ${pen.height}`}
        preserveAspectRatio="none"
        aria-label="Pen stroke"
      >
        <path d={pen.path} fill={color} />
        {grabWidth === null ? null : (
          // The path outlines the stroke, so its inside is ink too.
          <path d={pen.path} {...inkGrab(grabWidth)} pointerEvents="all" />
        )}
      </svg>
    );
  }
  const stroke = note.size ?? 2;
  const box = {
    x: 1,
    y: 1,
    width: Math.max(1, width - 2),
    height: Math.max(1, height - 2),
    rx: 4,
  };
  const oval = ovalCurve(note);
  const shape =
    note.type === "rect" ? box : { width: 2 * oval.rx, height: 2 * oval.ry };
  const grab =
    grabWidth === null ? null : shapeGrab(shape, Math.max(grabWidth, stroke));
  return (
    <svg
      className="h-full w-full overflow-visible"
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      aria-label={note.type}
    >
      {note.type === "rect" ? (
        <>
          <rect {...box} fill="none" stroke={color} strokeWidth={stroke} />
          {grab === null ? null : (
            <rect
              x={box.x - grab.reach}
              y={box.y - grab.reach}
              width={box.width + 2 * grab.reach}
              height={box.height + 2 * grab.reach}
              rx={box.rx + grab.reach}
              {...grab.band}
            />
          )}
        </>
      ) : (
        <>
          <ellipse {...oval} fill="none" stroke={color} strokeWidth={stroke} />
          {grab === null ? null : (
            <ellipse
              {...oval}
              rx={oval.rx + grab.reach}
              ry={oval.ry + grab.reach}
              {...grab.band}
            />
          )}
        </>
      )}
    </svg>
  );
}
function CanvasTextNote({
  note,
  viewOnly,
  editing,
  onEdit,
  onCommit,
  onGrow,
}: {
  readonly note: CanvasNote;
  readonly viewOnly: boolean | undefined;
  readonly editing: boolean | undefined;
  readonly onEdit: (() => void) | undefined;
  readonly onCommit: (text: string | null) => void;
  readonly onGrow: ((height: number) => void) | undefined;
}) {
  const title = note.type === "title";
  const content = useRef<HTMLDivElement>(null);
  const measured = useRef<{
    element: HTMLElement;
    height: number;
  } | null>(null);
  const titleMeasure = useRef<HTMLSpanElement>(null);
  const fontSize = note.size ?? (title ? TITLE_FONT_SIZE : 14);
  useLayoutEffect(() => {
    const container = content.current;
    const measureText = titleMeasure.current;
    if (!title || container === null || measureText === null) return;
    const fit = (): void => {
      const editor = container.querySelector("textarea");
      measureText.textContent =
        titleLine(editor?.value ?? note.text) || NO_WORDS;
      const width = measureText.offsetWidth;
      if (width === 0) return;
      container.style.fontSize = `${fontSize * Math.min(1, container.clientWidth / width)}px`;
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(container);
    observer.observe(measureText);
    container.addEventListener("input", fit);
    return () => {
      observer.disconnect();
      container.removeEventListener("input", fit);
      container.style.removeProperty("font-size");
    };
  }, [title, fontSize, note.text, editing]);
  useLayoutEffect(() => {
    const element = content.current?.querySelector("[data-canvas-note-text]");
    if (
      title ||
      !(element instanceof HTMLElement) ||
      onGrow === undefined ||
      viewOnly
    )
      return;
    const measure = (): void => {
      const height = element.scrollHeight;
      if (
        measured.current?.element === element &&
        measured.current.height === height
      )
        return;
      measured.current = { element, height };
      onGrow(height);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [onGrow, editing, viewOnly, title]);
  return (
    <div
      ref={content}
      className={cn(
        "h-full w-full text-(--canvas-note-color) text-(length:--canvas-note-size) leading-normal",
        title && "relative font-heading font-semibold",
      )}
      style={
        {
          "--canvas-note-color": title
            ? (note.color ?? "var(--foreground)")
            : stickyTextColor(note.color),
          "--canvas-note-size": `${fontSize}px`,
        } as CSSProperties
      }
    >
      {title ? (
        <span
          ref={titleMeasure}
          aria-hidden
          className="pointer-events-none invisible absolute w-max whitespace-pre"
          style={{ fontSize }}
        />
      ) : null}
      {editing && !viewOnly ? (
        <CanvasTextNoteEditor
          note={note}
          onCommit={onCommit}
          onGrow={title ? undefined : onGrow}
        />
      ) : (
        <CanvasTextNoteDisplay
          note={note}
          viewOnly={viewOnly}
          onEdit={onEdit}
        />
      )}
    </div>
  );
}
function CanvasTextNoteDisplay({
  note,
  viewOnly,
  onEdit,
}: {
  readonly note: CanvasNote;
  readonly viewOnly: boolean | undefined;
  readonly onEdit: (() => void) | undefined;
}) {
  const label = note.type === "title" ? "Edit title" : "Edit sticky note";
  return (
    <div
      role={viewOnly ? undefined : "button"}
      tabIndex={viewOnly ? undefined : 0}
      aria-label={viewOnly ? undefined : label}
      className={cn(
        "min-h-full w-full",
        note.type === "title"
          ? "whitespace-pre"
          : "whitespace-pre-wrap break-words",
      )}
      onDoubleClick={() => {
        if (!viewOnly) onEdit?.();
      }}
      onKeyDown={(event) => {
        if (!viewOnly && event.code === "Enter") {
          event.preventDefault();
          event.stopPropagation();
          onEdit?.();
        }
      }}
    >
      {/* Measure intrinsic text, never the minimum height inherited from the note. */}
      <div
        data-canvas-note-text=""
        // A Text is its words: they keep the pointer where its box lets go of
        // it (`buildNoteFlowNode`).
        className={cn(note.type === "title" && "pointer-events-auto w-fit")}
      >
        {(note.type === "title" ? titleLine(note.text) : note.text) || (
          <span className="opacity-50">{NO_WORDS}</span>
        )}
      </div>
    </div>
  );
}
function stickyTextColor(color: string | undefined): string {
  const parsed = color === undefined ? undefined : parse(color);
  if (parsed === undefined) return "var(--card-foreground)";
  return wcagContrast(parsed, "#202020") >= wcagContrast(parsed, "#ffffff")
    ? "#202020"
    : "#ffffff";
}
function CanvasTextNoteEditor({
  note,
  onCommit,
  onGrow,
}: {
  readonly note: CanvasNote;
  readonly onCommit: (text: string | null) => void;
  readonly onGrow: ((height: number) => void) | undefined;
}) {
  const input = useRef<HTMLTextAreaElement>(null);
  const initialText = useRef("");
  useLayoutEffect(() => {
    const element = input.current;
    if (element === null) return;
    // Compare with what the person saw, including an absent note shown as "".
    initialText.current = element.value;
    element.focus({ preventScroll: true });
    element.setSelectionRange(element.value.length, element.value.length);
  }, []);
  return (
    <textarea
      ref={input}
      data-canvas-note-text=""
      aria-label={note.type === "title" ? "Title text" : "Sticky note text"}
      placeholder={NO_WORDS}
      defaultValue={
        note.type === "title" ? titleLine(note.text) : (note.text ?? "")
      }
      wrap={note.type === "title" ? "off" : "soft"}
      rows={1}
      // Canvas typography is document content, not the app's form-control scale.
      className={cn(
        "touch-auto canvas-nopan canvas-nowheel field-sizing-content block w-full resize-none overflow-hidden border-0 bg-transparent p-0 outline-none placeholder:text-current placeholder:opacity-50",
        note.type === "title"
          ? "whitespace-pre"
          : "whitespace-pre-wrap break-words",
      )}
      onInput={(event) => {
        if (note.type === "title") {
          event.currentTarget.value = event.currentTarget.value.replace(
            /\s*\n\s*/g,
            " ",
          );
        } else {
          onGrow?.(event.currentTarget.scrollHeight);
        }
      }}
      onBlur={(event) => {
        const text = event.currentTarget.value;
        onCommit(text === initialText.current ? null : text);
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (
          (event.code === "Escape" ||
            (note.type === "title" && event.code === "Enter")) &&
          !event.nativeEvent.isComposing
        ) {
          event.preventDefault();
          focusCanvasAround(event.currentTarget);
        }
      }}
      onKeyUp={(event) => event.stopPropagation()}
    />
  );
}
export function CanvasNoteContent({
  note,
  imageSource,
  inkGrabWidth,
  viewOnly,
  editing,
  onEdit,
  onCommit,
  onGrow,
}: {
  readonly note: CanvasNote;
  /**
   * How wide the band over an ink mark's line that takes the pointer is, in
   * canvas pixels. Null where a press on the mark does nothing, so that its
   * line lets the pointer through as the rest of it does.
   */
  readonly inkGrabWidth: number | null;
  readonly viewOnly?: boolean;
  readonly editing?: boolean;
  readonly onEdit?: () => void;
  readonly onGrow?: (height: number) => void;
  readonly imageSource: SandboxSource | null;
  readonly onCommit: (text: string | null) => void;
}) {
  if (note.type === "image")
    return (
      <CanvasImage source={imageSource} label={note.text || "Canvas image"} />
    );
  if (
    note.type === undefined ||
    note.type === "sticky" ||
    note.type === "title"
  )
    return (
      <CanvasTextNote
        viewOnly={viewOnly}
        editing={editing}
        onEdit={onEdit}
        note={note}
        onCommit={onCommit}
        onGrow={onGrow}
      />
    );
  return <CanvasShape note={note} grabWidth={inkGrabWidth} />;
}
