/**
 * The one zoom cluster every zoomable surface renders - image tile, image
 * diff, Mermaid and SVG viewer, PDF and Word preview - so a zoom reads the
 * same way everywhere:
 *
 *   [ - ] [ 137% ] [ + ]  |  [ fit ] [ 1:1 ]
 *
 * The percentage is the zoom level and a field to type one into
 * ({@link ZoomLevelField}). It follows every zoom the surface makes, pinch
 * and wheel included. The two anchors after the divider are the actions:
 * fit (to the stage, or to a page's width on a paged document) and actual
 * size, which is one content pixel per CSS pixel. Before this cluster
 * existed the image viewer labelled its actual-size action "100%", which
 * read as a zoom level that never moved - the confusion this file replaces.
 *
 * Keyboard shortcuts live on the buttons themselves, so they work whenever
 * the cluster has focus: `+`/`-` step, `0` actual size, `F` fit.
 */
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { Maximize2, Minus, Plus, Scan } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { cn } from "@/lib/utils";
import { fitLabel } from "./fit-label";

/** What a surface knows about its own zoom; the cluster renders it verbatim. */
export interface ZoomControlsModel {
  /** `false` while there is nothing to zoom yet - every control disables. */
  readonly ready: boolean;
  /** The live zoom, already rounded; `null` until the surface has measured one. */
  readonly scalePercent: number | null;
  readonly canZoomIn: boolean;
  readonly canZoomOut: boolean;
  readonly onZoomIn: () => void;
  readonly onZoomOut: () => void;
  /**
   * Zoom to a typed level, in percent. The surface holds it to its own
   * smallest and largest size, as it does a pinch.
   */
  readonly onZoomTo: (percent: number) => void;
  /**
   * `"screen"` fits the whole content into the stage (an image, a diagram);
   * `"width"` fits one page's width, which is the useful fit on a paged
   * document that scrolls vertically.
   */
  readonly fitKind: "screen" | "width";
  readonly fitActive: boolean;
  readonly onFit: () => void;
  readonly actualSizeActive: boolean;
  readonly onActualSize: () => void;
}

export interface ZoomControlsProps extends ZoomControlsModel {
  /** Extra classes on the step group (zoom out, readout, zoom in) - a container query that folds it away, typically. */
  readonly stepGroupClassName: string | undefined;
  /** Extra classes on the divider and the anchor group (fit, actual size). */
  readonly anchorGroupClassName: string | undefined;
}

/** The actual-size mark, shared by the button and the document toolbar's overflow menu so the action looks the same in both. */
export function ActualSizeGlyph(): ReactNode {
  return (
    <span aria-hidden="true" className="text-ui-xs font-semibold tabular-nums">
      1:1
    </span>
  );
}

export function ZoomControls(props: ZoomControlsProps): ReactNode {
  const zoomOutDisabled = !props.ready || !props.canZoomOut;
  const zoomInDisabled = !props.ready || !props.canZoomIn;

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>): void {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "+" || event.key === "=") {
      event.preventDefault();
      if (!zoomInDisabled) props.onZoomIn();
      return;
    }
    if (event.key === "-" || event.key === "_") {
      event.preventDefault();
      if (!zoomOutDisabled) props.onZoomOut();
      return;
    }
    if (event.key === "0") {
      event.preventDefault();
      if (props.ready) props.onActualSize();
      return;
    }
    if (event.key === "f" || event.key === "F") {
      event.preventDefault();
      if (props.ready) props.onFit();
    }
  }

  const FitIcon = props.fitKind === "screen" ? Maximize2 : Scan;

  return (
    <>
      <div
        data-pane-navigation=""
        className={cn("flex items-center gap-1", props.stepGroupClassName)}
      >
        <TooltipWrapper
          label="Zoom out (-)"
          side="top"
          sideOffset={undefined}
          align={undefined}
        >
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            disabled={zoomOutDisabled}
            onClick={props.onZoomOut}
            onKeyDown={handleKeyDown}
            aria-label="Zoom out"
            aria-keyshortcuts="-"
          >
            <Minus className="size-4" />
          </Button>
        </TooltipWrapper>
        <ZoomLevelField
          ready={props.ready}
          scalePercent={props.scalePercent}
          onZoomTo={props.onZoomTo}
        />
        <TooltipWrapper
          label="Zoom in (+)"
          side="top"
          sideOffset={undefined}
          align={undefined}
        >
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            disabled={zoomInDisabled}
            onClick={props.onZoomIn}
            onKeyDown={handleKeyDown}
            aria-label="Zoom in"
            aria-keyshortcuts="+"
          >
            <Plus className="size-4" />
          </Button>
        </TooltipWrapper>
      </div>
      <div
        className={cn("mx-0.5 h-4 w-px bg-border", props.anchorGroupClassName)}
        aria-hidden="true"
      />
      <div
        data-pane-navigation=""
        className={cn("flex items-center gap-1", props.anchorGroupClassName)}
      >
        <TooltipWrapper
          label={`${fitLabel(props.fitKind)} (F)`}
          side="top"
          sideOffset={undefined}
          align={undefined}
        >
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-pressed={props.fitActive}
            disabled={!props.ready}
            onClick={props.onFit}
            onKeyDown={handleKeyDown}
            aria-label={fitLabel(props.fitKind)}
            aria-keyshortcuts="F"
          >
            <FitIcon className="size-4" />
          </Button>
        </TooltipWrapper>
        <TooltipWrapper
          label="Actual size (0)"
          side="top"
          sideOffset={undefined}
          align={undefined}
        >
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-pressed={props.actualSizeActive}
            disabled={!props.ready}
            onClick={props.onActualSize}
            onKeyDown={handleKeyDown}
            aria-label="Actual size"
            aria-keyshortcuts="0"
          >
            <ActualSizeGlyph />
          </Button>
        </TooltipWrapper>
      </div>
    </>
  );
}

/**
 * The zoom level, and where a level is typed. While the reader types, the
 * field shows their draft; otherwise it follows every zoom the surface makes.
 * Enter, or leaving the field, hands the number to the surface, which holds
 * it to its own range. Escape, or anything that is not a number, puts the
 * level back. "175" and "175%" both read as 175%. The level the surface is
 * already at is handed over too: on a fitted document it is what turns the
 * fit into a level that holds through a resize.
 */
export function ZoomLevelField(props: {
  readonly ready: boolean;
  /** The live zoom, already rounded; `null` until the surface has measured one. */
  readonly scalePercent: number | null;
  readonly onZoomTo: (percent: number) => void;
}): ReactNode {
  const [draft, setDraft] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const input = inputRef.current;
    const ownerWindow = input?.ownerDocument.defaultView;
    if (input === null || ownerWindow === null || ownerWindow === undefined)
      return;
    // Dialog dismissal listens on document capture, before React's input
    // handler. Own only this field's active edit (or IME composition), at
    // the earlier window phase; an unedited field leaves Escape to its dialog.
    const cancelEdit = (event: globalThis.KeyboardEvent): void => {
      if (event.target !== input || event.key !== "Escape") return;
      if (event.isComposing) {
        event.stopPropagation();
        return;
      }
      if (draft === null) return;
      event.preventDefault();
      event.stopPropagation();
      setDraft(null);
    };
    ownerWindow.addEventListener("keydown", cancelEdit, true);
    return () => ownerWindow.removeEventListener("keydown", cancelEdit, true);
  }, [draft]);

  const commit = (): void => {
    if (draft === null) return;
    setDraft(null);
    // `Number`, not `parseFloat`: "175abc" is not a level, it is a typo.
    const percent = Math.round(Number(draft.trim().replace(/%$/, "")));
    if (!Number.isFinite(percent) || percent <= 0) return;
    props.onZoomTo(percent);
  };

  const level = props.scalePercent === null ? "–" : `${props.scalePercent}%`;
  return (
    <>
      <Input
        data-pane-navigation=""
        ref={inputRef}
        value={props.ready ? (draft ?? level) : "–"}
        disabled={!props.ready}
        onChange={(event) => setDraft(event.target.value)}
        // Selected on the way in, so typing a level replaces the old one.
        onFocus={(event) => event.currentTarget.select()}
        onBlur={commit}
        onKeyDown={(event) => {
          // An input method's Enter or Escape confirms or cancels its own
          // composition, not the level.
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter") commit();
        }}
        inputMode="numeric"
        aria-label="Zoom level"
        className="h-6 w-12 text-center tabular-nums"
        size="xs"
      />
      {/* The field's value is not announced as it changes; this is, so a
          keyboard or screen-reader zoom is confirmed. */}
      <span role="status" className="sr-only">
        {props.ready ? level : ""}
      </span>
    </>
  );
}
