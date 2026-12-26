import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { followInsertedIds } from "@/lib/comments/board-file-order";
import type { CanvasElementPlace } from "@/lib/sandbox/canvas-bridge";
import { frameLocator } from "./canvas-element-locator";
import type {
  CanvasFrameRegistry,
  CanvasSelectionFrame,
} from "./canvas-frame-registry";
import { measureOnLayout, sameCanvasBox } from "./canvas-selection-refresh";
import type { CanvasSelection } from "./canvas-selection-store";

/** `page-changed` where it cannot be told from another since the page did. */
type PlaceInPage = CanvasElementPlace | "page-changed";

/** What the pages of one view say of the element its open comment is on. */
export interface CommentedInPage {
  /** Where its page has it as that is now, `undefined` before it has said. */
  readonly placeOf: (selection: CanvasSelection) => PlaceInPage | undefined;
  readonly subscribe: (listener: () => void) => () => void;
}

/** For a view that takes no comments on its pages. */
export const NO_COMMENTED_PAGES: CommentedInPage = {
  placeOf: () => undefined,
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

function samePlace(a: PlaceInPage, b: PlaceInPage): boolean {
  return typeof a === "string" || typeof b === "string"
    ? a === b
    : sameCanvasBox(a, b);
}

/**
 * Asks this view's own copy of the page where the element its comment is on
 * is. The outline cannot tell: every view of the artifact shares it, and each
 * can have scrolled its copy elsewhere.
 */
export function useCommentedInPage({
  registry,
  selection,
  isSaving,
  onPageChanged,
}: {
  readonly registry: CanvasFrameRegistry;
  readonly selection: CanvasSelection | null;
  readonly isSaving: boolean;
  /** Told when the page takes the element from its comment, or gives it back. */
  readonly onPageChanged: (isChanged: boolean) => void;
}): CommentedInPage {
  const changed = useEffectEvent(onPageChanged);
  const said = useRef<{
    readonly selection: CanvasSelection;
    readonly place: PlaceInPage;
  } | null>(null);
  const [listeners] = useState(() => new Set<() => void>());
  useEffect(() => {
    if (selection === null) return;
    const { boardPath } = selection;
    const say = (place: PlaceInPage): void => {
      const before =
        said.current?.selection === selection ? said.current.place : undefined;
      if (before !== undefined && samePlace(before, place)) return;
      said.current = { selection, place };
      if (before === "page-changed") changed(false);
      for (const listener of listeners) listener();
    };
    let asked: CanvasSelectionFrame | null = null;
    let stopAsking = (): void => undefined;
    const askPage = (): void => {
      const page = registry.get(boardPath);
      if (asked?.bridge === page.bridge && asked.sha256 === page.sha256) return;
      asked = page;
      stopAsking();
      stopAsking = () => undefined;
      const { bridge } = page;
      // A page loading again, or a board far from view, has said nothing new.
      if (bridge === null || page.sha256 === null) return;
      const commented = commentedOnPage(selection, page);
      const locator =
        commented === null ? null : frameLocator(commented.element);
      if (locator === null) {
        // Saving writes the element's id into the page, which is told only once
        // that has succeeded.
        if (isSaving) return;
        say("page-changed");
        changed(true);
        return;
      }
      stopAsking = measureOnLayout(bridge, async (isWanted) => {
        // A page still loading does not have all of its elements yet.
        if (bridge.status !== "ready") return;
        const place = await bridge.elementPlace(locator);
        if (!isWanted() || place === null) return;
        // A view out of sight draws nothing, which says nothing of what is on it.
        if (
          place === "not-drawn" &&
          registry.get(boardPath).frame?.clientWidth === 0
        )
          return;
        say(place);
      });
    };
    const stopListening = registry.subscribe(askPage);
    askPage();
    return () => {
      stopListening();
      stopAsking();
    };
  }, [registry, selection, isSaving, listeners]);
  return useMemo(
    () => ({
      placeOf: (commented) =>
        said.current?.selection === commented ? said.current.place : undefined,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    }),
    [listeners],
  );
}
