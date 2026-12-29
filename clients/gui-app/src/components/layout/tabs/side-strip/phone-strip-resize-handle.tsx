import { useRef, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
import {
  GROUND_RESIZE_HANDLE_LINE_CLASS,
  pointerDragHandleAxisClassName,
  usePointerDragCommit,
} from "@/components/epic-canvas/canvas/use-pointer-drag-commit";
import {
  useSetMobileSidebarDocked,
  type MobileSidebarRoom,
} from "@/components/layout/tabs/mobile-strip-form-context";
import type { EdgeSide } from "@/lib/layout/layout-arrangement";
import {
  mobileLevel2BesideOneTile,
  mobileSidebarMaxWidth,
} from "@/lib/layout/mobile-layout-form";
import { cn } from "@/lib/utils";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import {
  SIDE_STRIP_DEFAULT_WIDTH_PX,
  SIDE_STRIP_MIN_WIDTH_PX,
  SIDE_STRIP_SNAP_TO_RAIL_BELOW_PX,
} from "./side-strip-tokens";

/** One arrow-key press moves the edge by this much. */
const KEYBOARD_RESIZE_STEP_PX = 24;

/**
 * Where a finger lands along the whole edge: 8px over the sidebar, which stops
 * short of the rows' own trailing controls, and 20px over the content.
 */
const EDGE_PRESS_AREA_CLASS: Record<EdgeSide, string> = {
  left: "right-0 after:-left-2 after:w-7 after:translate-x-0",
  right: "left-0 after:left-auto after:-right-2 after:w-7 after:translate-x-0",
};

/**
 * Where a finger lands at the edge's middle, wider than along the rest: 20px
 * over the sidebar and 28px over the content.
 */
const MIDDLE_PRESS_AREA_CLASS: Record<EdgeSide, string> = {
  left: "-left-5",
  right: "-right-5",
};

interface PhoneStripDragState {
  readonly strip: HTMLElement;
  readonly startWidth: number;
  /** The person's width at the press, which the room may draw narrower. */
  readonly storedWidth: number;
  /** What stands beside the strip at the last frame's width, as the layout draws it. */
  beside: string;
  /** Whether the last frame was past the point where a release puts the sidebar away. */
  putsAway: boolean;
}

/**
 * Whether a drag to this width puts the sidebar away on release: the point
 * where the desktop strip's drag snaps to its rail, well under the minimum, so
 * a drag that only reaches the minimum keeps the sidebar.
 */
function putsAwayAt(rawWidth: number): boolean {
  return rawWidth < SIDE_STRIP_SNAP_TO_RAIL_BELOW_PX;
}

/**
 * The docked phone sidebar's width handle, on the shared
 * `usePointerDragCommit` machine. `style.width` is written per frame and the
 * store once on release, as the desktop strip's handle does. The store is
 * also written, synchronously, on the frame that carries the width past the
 * point where the column beside the strip changes form, so the column makes
 * way in the frame that needs its room and the pane keeps its minimum
 * throughout. The sidebar has no rail here: its width stops at the minimum,
 * and a drag carried well past that dims it and, released there, puts it away
 * as its button does, keeping the person's width. Double-click resets the
 * width.
 */
export function PhoneStripResizeHandle(props: {
  readonly edge: EdgeSide;
  readonly stripRef: RefObject<HTMLElement | null>;
  readonly room: MobileSidebarRoom;
}): ReactNode {
  const { edge, stripRef, room } = props;
  const dragRef = useRef<PhoneStripDragState | null>(null);
  const setDocked = useSetMobileSidebarDocked();
  const sign = edge === "right" ? -1 : 1;
  const maxWidth = mobileSidebarMaxWidth(room.contentWidth, room.tiles);
  const widthWithin = (width: number): number =>
    Math.min(maxWidth, Math.max(SIDE_STRIP_MIN_WIDTH_PX, width));
  const besideAt = (width: number): string =>
    room.tiles === 2
      ? "tiles"
      : JSON.stringify(mobileLevel2BesideOneTile(room.contentWidth, width));

  const sliderProps = usePointerDragCommit({
    axis: "horizontal",
    onDragStart: () => {
      const strip = stripRef.current;
      if (strip === null) return false;
      const startWidth = strip.getBoundingClientRect().width;
      dragRef.current = {
        strip,
        startWidth,
        storedWidth: useSideTabStripStore.getState().mobileWidthPx,
        beside: besideAt(startWidth),
        putsAway: false,
      };
      return true;
    },
    onDragFrame: (deltaPx) => {
      const drag = dragRef.current;
      if (drag === null) return;
      const rawWidth = drag.startWidth + deltaPx * sign;
      const nextWidth = widthWithin(rawWidth);
      const putsAway = putsAwayAt(rawWidth);
      if (putsAway !== drag.putsAway) {
        drag.putsAway = putsAway;
        drag.strip.style.opacity = putsAway ? "0.5" : "";
      }
      const beside = besideAt(nextWidth);
      if (beside !== drag.beside) {
        drag.beside = beside;
        flushSync(() => {
          useSideTabStripStore.getState().setMobileWidthPx(nextWidth);
        });
      }
      drag.strip.style.width = `${nextWidth}px`;
    },
    onDragCommit: (deltaPx) => {
      const drag = dragRef.current;
      dragRef.current = null;
      if (drag === null) return;
      drag.strip.style.opacity = "";
      // The release can be past the last frame's position.
      const rawWidth = drag.startWidth + deltaPx * sign;
      if (putsAwayAt(rawWidth)) {
        // The width is the person's as it was: the strip comes back at it.
        drag.strip.style.width = `${drag.startWidth}px`;
        useSideTabStripStore.getState().setMobileWidthPx(drag.storedWidth);
        setDocked(false);
        return;
      }
      const finalWidth = widthWithin(rawWidth);
      drag.strip.style.width = `${finalWidth}px`;
      // Back where it began, the person's width is as it was, whatever a
      // frame on the way stored: the drawn width can be the narrower one the
      // room allows.
      useSideTabStripStore
        .getState()
        .setMobileWidthPx(
          finalWidth === drag.startWidth
            ? drag.storedWidth
            : Math.round(finalWidth),
        );
    },
    onDragCancel: () => {
      const drag = dragRef.current;
      dragRef.current = null;
      if (drag === null) return;
      drag.strip.style.opacity = "";
      useSideTabStripStore.getState().setMobileWidthPx(drag.storedWidth);
      drag.strip.style.width = `${drag.startWidth}px`;
    },
    onReset: () => {
      useSideTabStripStore
        .getState()
        .setMobileWidthPx(SIDE_STRIP_DEFAULT_WIDTH_PX);
    },
    onKeyNudge: (direction) => {
      const grow = direction === sign ? 1 : -1;
      useSideTabStripStore
        .getState()
        .setMobileWidthPx(
          widthWithin(room.widthPx + grow * KEYBOARD_RESIZE_STEP_PX),
        );
    },
  });

  return (
    <div
      {...sliderProps}
      aria-valuenow={room.widthPx}
      aria-valuemin={SIDE_STRIP_MIN_WIDTH_PX}
      aria-valuemax={maxWidth}
      aria-label="Resize sidebar"
      data-testid="phone-strip-resize-handle"
      className={cn(
        "absolute inset-y-0 z-20 focus-visible:bg-ring focus-visible:outline-hidden",
        pointerDragHandleAxisClassName("horizontal"),
        EDGE_PRESS_AREA_CLASS[edge],
        GROUND_RESIZE_HANDLE_LINE_CLASS,
      )}
    >
      <span
        aria-hidden
        className={cn(
          "absolute top-1/2 h-32 w-12 -translate-y-1/2",
          MIDDLE_PRESS_AREA_CLASS[edge],
        )}
      />
    </div>
  );
}
