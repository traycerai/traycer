import { useEffectEvent, useLayoutEffect, useRef, type RefObject } from "react";
import { autoUpdate } from "@floating-ui/dom";
import { useSafeAreaCollisionPadding } from "@/components/ui/safe-area-collision-padding";
import type { CanvasBox } from "@/lib/sandbox/canvas-bridge";
import type { AnchoredCommentDraft } from "@/stores/comments/anchored-draft-store";
import {
  GAP_PX,
  isSeen,
  placeBeside,
  sideWithRoom,
  turnToward,
  type BoxSide,
} from "./box-place";
import type {
  CommentedAway,
  CommentedSurface,
  CommentedWhere,
} from "./commented-surface";
import type { NewCommentBoxPlace } from "./new-comment-box-place";

/** Whole device pixels, so the text in the box stays sharp. */
function sharp(px: number): number {
  const scale = window.devicePixelRatio;
  return Math.round(px * scale) / scale;
}

/** Whether text longer than its field in the box has the wheel for itself. */
function scrollsInBox(target: EventTarget | null, box: HTMLElement): boolean {
  let node = target instanceof Element ? target : null;
  while (node !== null && box.contains(node)) {
    if (
      node.scrollHeight > node.clientHeight &&
      getComputedStyle(node).overflowY === "auto"
    )
      return true;
    node = node.parentElement;
  }
  return false;
}

type Press = AnchoredCommentDraft["rect"] | string;

/**
 * What tells one press from the next. A page reports the text a comment is on
 * again each time it lays out anew, and that is no press.
 */
function pressOf({ draftId, anchor, rect }: AnchoredCommentDraft): Press {
  return anchor.kind === "text"
    ? `${draftId} ${anchor.startOffset}-${anchor.endOffset}`
    : rect;
}

function onScreen(inPane: CanvasBox, pane: DOMRect): CanvasBox {
  return { ...inPane, x: pane.x + inPane.x, y: pane.y + inPane.y };
}

/** Where on screen a comment's subject is, or what became of it. */
function subjectOf(
  where: CommentedWhere,
  pane: DOMRect,
  shown: CanvasBox,
): CanvasBox | CommentedAway {
  if (typeof where === "string") return where;
  const subject = onScreen(where.whole, pane);
  // An arrow to one cut off in its page would point at what is seen there now.
  return where.isCutOff === true && isSeen(subject, shown)
    ? "not-shown"
    : subject;
}

/**
 * Tells the box's look what became of its subject while that cannot be seen,
 * and which way it is from the box `at`, both on screen.
 */
function markSubject(
  box: HTMLElement,
  at: CanvasBox,
  subject: CanvasBox | CommentedAway,
  shown: CanvasBox,
): void {
  if (typeof subject === "string") box.dataset.subject = subject;
  else if (isSeen(subject, shown)) delete box.dataset.subject;
  else {
    box.dataset.subject = "out-of-view";
    box.style.setProperty("--toward-subject", `${turnToward(at, subject)}deg`);
  }
}

/**
 * Keeps a comment's box beside what the comment is on, in the frame that moves
 * it, and at the edge of its pane while that place is out of view. A box at
 * rest can lie beside something else that looks the same, so the box carries
 * what became of its own subject, for its look. Of one that is gone it keeps
 * the last place.
 */
export function useBoxBesideSpot({
  boxRef,
  draft,
  surface,
  place: { docked, container },
}: {
  readonly boxRef: RefObject<HTMLElement | null>;
  readonly draft: AnchoredCommentDraft | null;
  readonly surface: CommentedSurface;
  readonly place: Pick<NewCommentBoxPlace, "docked" | "container">;
}): void {
  const insets = useSafeAreaCollisionPadding();
  const locate = useEffectEvent((): CommentedWhere =>
    draft === null ? "not-shown" : surface.locate(draft),
  );
  const kept = useRef<{
    readonly press: Press;
    /**
     * Chosen once for a press: a box that changed sides as the canvas moves
     * would jump over what it is on.
     */
    side: BoxSide | null;
    /**
     * Where it was last seen, for a view that does not show it: a page of the
     * canvas turned under the box leaves the box where it is.
     */
    spot: CanvasBox | null;
  } | null>(null);
  const press = draft === null ? null : pressOf(draft);
  useLayoutEffect(() => {
    const box = boxRef.current;
    const pane = surface.pane();
    if (docked || box === null || pane === null || press === null) return;
    // Measured only when a size changes. Read on a move, they would make the
    // browser lay the page out in the middle of each frame of a pan.
    let around: DOMRect | null = null;
    let room: CanvasBox | null = null;
    let size = { width: 0, height: 0 };
    const place = (): void => {
      if (around === null || room === null) return;
      if (kept.current?.press !== press)
        kept.current = { press, side: null, spot: null };
      const held = kept.current;
      const where = locate();
      const found = typeof where === "string" ? null : where;
      held.spot = found?.pressed ?? held.spot;
      const spot = held.spot ?? {
        x: around.width / 2,
        y: around.height / 2,
        width: 0,
        height: 0,
      };
      const at = onScreen(spot, around);
      const side = held.side ?? sideWithRoom(at, size, room);
      // Before its text field is in, the box has not its height yet.
      if (
        found !== null &&
        found.asPressed !== true &&
        box.querySelector("[data-slot=comment-composer]") !== null
      )
        held.side = side;
      const { x, y } = placeBeside(at, side, size, room);
      box.style.transform = `translate3d(${sharp(x)}px, ${sharp(y)}px, 0)`;
      const shown = surface.controlsHide === true ? room : around;
      markSubject(
        box,
        { x, y, ...size },
        subjectOf(where, around, shown),
        shown,
      );
    };
    const measure = (): void => {
      const bounds = pane.getBoundingClientRect();
      // A pane out of sight has no size, and the box waits where it is.
      if (bounds.width === 0 || bounds.height === 0) return;
      around = bounds;
      const x = Math.max(bounds.left, insets.left);
      const controls = surface.controls?.()?.getBoundingClientRect();
      const y = Math.max(bounds.top, insets.top, controls?.bottom ?? 0);
      room = {
        x,
        y,
        width: Math.min(bounds.right, window.innerWidth - insets.right) - x,
        height: Math.min(bounds.bottom, window.innerHeight - insets.bottom) - y,
      };
      // A pane narrower or lower than the box: it may not lie over the next.
      box.style.maxWidth = `${room.width - 2 * GAP_PX}px`;
      box.style.maxHeight = `${room.height - 2 * GAP_PX}px`;
      size = { width: box.offsetWidth, height: box.offsetHeight };
      place();
    };
    const stopMeasuring = autoUpdate(pane, box, measure);
    const stopFollowing = surface.onMove(place);
    // The box can come to lie under the pointer that moves the view, and must
    // not end the move there.
    const wheel = (event: WheelEvent): void => {
      if (surface.takeWheel === undefined) return;
      if (!event.ctrlKey && scrollsInBox(event.target, box)) return;
      event.preventDefault();
      surface.takeWheel(event);
    };
    box.addEventListener("wheel", wheel, { passive: false });
    return () => {
      box.removeEventListener("wheel", wheel);
      stopMeasuring();
      stopFollowing();
    };
    // Drawn in another container, the box is another element.
  }, [boxRef, press, surface, docked, container, insets]);
}
