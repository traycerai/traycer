import { useEffect, useEffectEvent, useRef, type RefObject } from "react";
import { useArtifactExpanded } from "@/components/artifacts/artifact-expanded-context";
import { watchReader } from "@/lib/comments/comment-editor-registry";
import {
  getActiveTileOwner,
  useIsActiveTileOwner,
  useIsTileCovered,
} from "@/stores/active-tile-owner";
import type { AnchoredDraftOwner } from "@/stores/comments/anchored-draft-store";

/**
 * Gives a comment's box the keyboard again, if it had it before, when the
 * reader comes back to its tile from another tab, pane or task, has moved the
 * canvas by dragging it, or has expanded or closed the view.
 */
export function useKeyboardOnReturn({
  boxRef,
  draft,
  docked,
  focus,
  rememberSelection,
}: {
  readonly boxRef: RefObject<HTMLElement | null>;
  readonly draft: AnchoredDraftOwner | null;
  readonly docked: boolean;
  /** Focuses the box at once. */
  readonly focus: () => void;
  readonly rememberSelection: () => void;
}): void {
  // A phone, where the box is docked, would raise its keyboard unasked.
  const tileInstanceId = docked ? null : (draft?.tileId ?? null);
  const inUse = useIsActiveTileOwner(tileInstanceId);
  const covered = useIsTileCovered();
  const wasCovered = useRef(covered);
  const expanded = useArtifactExpanded();
  const holdsKeyboard = useRef(false);
  // As of just before the last press or key, which is what leads away: a press
  // has taken the keyboard along by the time the tile is left, and one in a
  // page has by the time it is told here.
  const hadKeyboard = useRef(false);
  /** `isPutThere` says that the keyboard is where the reader wants it. */
  const takeBack = useEffectEvent((isPutThere: () => boolean): void => {
    const tile = getActiveTileOwner();
    if (
      tile?.tileInstanceId !== tileInstanceId ||
      !hadKeyboard.current ||
      isPutThere()
    )
      return;
    const hasActed = watchReader(tile);
    // What brings the reader back still moves the keyboard, so it is taken a
    // frame later. In a pane left by then, it would choose that for the reader.
    requestAnimationFrame(() => {
      if (
        getActiveTileOwner()?.tileInstanceId === tileInstanceId &&
        !hasActed() &&
        !isPutThere()
      )
        focus();
    });
  });
  const saveSelection = useEffectEvent(rememberSelection);
  const takeBackOnReturn = useEffectEvent((): void => {
    const isFromOverlay = wasCovered.current;
    // A return by a press into the tile leaves the keyboard where that put it,
    // and so does what closes an overlay, as the button that opened it. What is
    // still in the overlay itself goes with it.
    takeBack(() => {
      const at = document.activeElement;
      const tile = document.querySelector(
        `[data-tile-instance-id="${tileInstanceId}"]`,
      );
      const isLeftByOverlay =
        isFromOverlay &&
        at !== document.body &&
        at?.closest('[role="dialog"]') === null;
      return tile?.contains(at) === true || isLeftByOverlay;
    });
  });
  useEffect(() => {
    if (!inUse) {
      // Chromium can clear the selection before it blurs a hidden editor. A
      // quick return then leaves it focused with the caret at the start.
      // Blur it now so the editor restores its own selection on return.
      const at = document.activeElement;
      if (
        tileInstanceId !== null &&
        at instanceof HTMLElement &&
        boxRef.current?.contains(at) &&
        at.getClientRects().length === 0
      ) {
        // An arrow key can move the native range before selectionchange
        // reaches the editor. Keep that move before blur drops the range.
        saveSelection();
        at.blur();
      }
      return;
    }
    takeBackOnReturn();
    const look = (): void => {
      holdsKeyboard.current =
        boxRef.current?.contains(document.activeElement) === true;
    };
    const press = (): void => {
      hadKeyboard.current = holdsKeyboard.current;
    };
    const release = (event: PointerEvent): void => {
      // A press on something that takes no focus is only seen once it is over.
      look();
      // The middle and the right button only move the canvas, which takes the
      // keyboard at any press.
      if (event.button !== 0)
        takeBack(
          () => !document.activeElement?.closest("[data-canvas-surface]"),
        );
    };
    look();
    window.addEventListener("focusin", look, true);
    window.addEventListener("pointerdown", press, true);
    window.addEventListener("keydown", press, true);
    window.addEventListener("pointerup", release, true);
    return () => {
      window.removeEventListener("focusin", look, true);
      window.removeEventListener("pointerdown", press, true);
      window.removeEventListener("keydown", press, true);
      window.removeEventListener("pointerup", release, true);
    };
  }, [inUse, boxRef, tileInstanceId]);
  // After the return above has read how it was before.
  useEffect(() => {
    wasCovered.current = covered;
  }, [covered]);
  // Either way the view puts the keyboard on a button of its own, and only
  // once this has asked.
  useEffect(() => {
    takeBack(() => false);
  }, [expanded]);
}
