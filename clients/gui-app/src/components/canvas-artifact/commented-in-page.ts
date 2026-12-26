import { useEffect, useMemo, useRef, useState } from "react";
import { followInsertedIds } from "@/lib/comments/board-file-order";
import type { CanvasBox } from "@/lib/sandbox/canvas-bridge";
import { frameLocator } from "./canvas-element-locator";
import type {
  CanvasFrameRegistry,
  CanvasSelectionFrame,
} from "./canvas-frame-registry";
import { measureOnLayout, sameCanvasBox } from "./canvas-selection-refresh";
import type { CanvasSelection } from "./canvas-selection-store";

/** What the pages of one view say of the element its open comment is on. */
export interface CommentedInPage {
  /**
   * Its box in its page as that is now. `null` once the page does not have it,
   * does not draw it, or cannot tell it from another; `undefined` before the
   * page has said.
   */
  readonly boxOf: (selection: CanvasSelection) => CanvasBox | null | undefined;
  readonly subscribe: (listener: () => void) => () => void;
}

/** For a view that takes no comments on its pages. */
export const NO_COMMENTED_PAGES: CommentedInPage = {
  boxOf: () => undefined,
  subscribe: () => () => undefined,
};

/**
 * The commented element on the page as this view now shows it, or `null` where
 * another element can stand in its place since: only an element's own id
 * outlasts a change made by someone else.
 */
export function commentedOnPage(
  selection: CanvasSelection,
  { sha256 }: Pick<CanvasSelectionFrame, "sha256">,
): CanvasSelection | null {
  if (selection.element.tid !== null) return selection;
  return sha256 === null ? null : followInsertedIds(selection, sha256);
}

/**
 * Asks this view's own copy of the page where the element its comment is on
 * is. The outline cannot tell: every view of the artifact shares it, and each
 * can have scrolled its copy elsewhere.
 */
export function useCommentedInPage(
  registry: CanvasFrameRegistry,
  selection: CanvasSelection | null,
): CommentedInPage {
  const said = useRef<{
    readonly selection: CanvasSelection;
    readonly box: CanvasBox | null;
  } | null>(null);
  const [listeners] = useState(() => new Set<() => void>());
  useEffect(() => {
    if (selection === null) return;
    const { boardPath } = selection;
    const say = (box: CanvasBox | null): void => {
      const before = said.current;
      if (
        before?.selection === selection &&
        (before.box === null || box === null
          ? before.box === box
          : sameCanvasBox(before.box, box))
      )
        return;
      said.current = { selection, box };
      for (const listener of listeners) listener();
    };
    let asked: CanvasSelectionFrame | null = null;
    let stopAsking = (): void => undefined;
    const askPage = (): void => {
      const page = registry.get(boardPath);
      if (
        asked?.bridge === page.bridge &&
        asked.sha256 === page.sha256 &&
        asked.crashed === page.crashed
      )
        return;
      asked = page;
      stopAsking();
      stopAsking = () => undefined;
      const { bridge } = page;
      if (page.crashed) {
        say(null);
        return;
      }
      // A page loading again, or a board far from view, has said nothing new.
      if (bridge === null || page.sha256 === null) return;
      const commented = commentedOnPage(selection, page);
      const locator =
        commented === null ? null : frameLocator(commented.element);
      if (locator === null) {
        say(null);
        return;
      }
      stopAsking = measureOnLayout(bridge, async (isWanted) => {
        // A page still loading does not have all of its elements yet.
        if (bridge.status !== "ready") return;
        const box = await bridge.drawnElementBox(locator);
        if (!isWanted()) return;
        // In a view out of sight nothing is drawn, which says nothing of it.
        if (box === null && registry.get(boardPath).frame?.clientWidth === 0)
          return;
        say(box);
      });
    };
    const stopListening = registry.subscribe(askPage);
    askPage();
    return () => {
      stopListening();
      stopAsking();
    };
  }, [registry, selection, listeners]);
  return useMemo(
    () => ({
      boxOf: (commented) =>
        said.current?.selection === commented ? said.current.box : undefined,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    }),
    [listeners],
  );
}
