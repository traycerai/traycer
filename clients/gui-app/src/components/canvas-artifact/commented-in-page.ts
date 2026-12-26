import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { shallow } from "zustand/shallow";
import { followInsertedIds } from "@/lib/comments/board-file-order";
import type { CanvasElementPlace } from "@/lib/sandbox/canvas-bridge";
import {
  useAnchoredDraftStore,
  type AnchoredCommentDraft,
} from "@/stores/comments/anchored-draft-store";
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

/** The id of the commented element, also one its comment had written for it. */
function commentedId({
  selection,
  insertedId,
  anchor,
}: AnchoredCommentDraft): string | null {
  const writtenId = "elementId" in anchor ? anchor.elementId : null;
  return selection?.element.tid ?? insertedId ?? writtenId;
}

/**
 * The commented element on the page as this view now shows it, or `null` where
 * another element can stand in its place since: only an element's own id
 * outlasts a change made by someone else.
 */
export function commentedOnPage(
  draft: AnchoredCommentDraft,
  { sha256 }: Pick<CanvasSelectionFrame, "sha256">,
): CanvasSelection | null {
  const { selection } = draft;
  if (selection === null || selection.element.tid !== null) return selection;
  // The page it was picked in does not show an id written since.
  const followed =
    sha256 === null ? null : followInsertedIds(selection, sha256);
  const tid = commentedId(draft);
  if (followed !== null || tid === null) return followed;
  return { ...selection, element: { ...selection.element, tid } };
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
  readDraft,
  onPageChanged,
}: {
  readonly registry: CanvasFrameRegistry;
  readonly selection: CanvasSelection | null;
  /**
   * The comment as it is when the page reports. The page can report between
   * the press that saves it and the render that tells.
   */
  readonly readDraft: () => AnchoredCommentDraft | null;
  /** Told when the page takes the element from its comment, or gives it back. */
  readonly onPageChanged: (isChanged: boolean) => void;
}): CommentedInPage {
  const readNow = useEffectEvent(readDraft);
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
    let asked: object | null = null;
    let stopAsking = (): void => undefined;
    const askPage = (): void => {
      const draft = readNow();
      if (draft?.selection !== selection) return;
      const { bridge, sha256, crashed } = registry.get(boardPath);
      const isSaving = draft.submitting === true;
      const tid = commentedId(draft);
      const now = { bridge, sha256, crashed, isSaving, tid };
      if (asked !== null && shallow(asked, now)) return;
      asked = now;
      stopAsking();
      stopAsking = () => undefined;
      // A message stands in for the page.
      if (crashed) {
        say("not-drawn");
        return;
      }
      // A page loading again, or a board far from view, has said nothing new.
      if (bridge === null || sha256 === null) return;
      const commented = commentedOnPage(draft, { sha256 });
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
        const isOutOfSight = (): boolean =>
          registry.get(boardPath).frame?.clientWidth === 0;
        const askedOutOfSight = isOutOfSight();
        const place = await bridge.elementPlace(locator);
        if (!isWanted() || place === null) return;
        // A view out of sight draws nothing, which says nothing of what is on
        // it: whether it was out of sight at the ask or is at the answer.
        if (place === "not-drawn" && (askedOutOfSight || isOutOfSight()))
          return;
        say(place);
      });
    };
    const stopPages = registry.subscribe(askPage);
    const stopDrafts = useAnchoredDraftStore.subscribe(askPage);
    askPage();
    return () => {
      stopPages();
      stopDrafts();
      stopAsking();
    };
  }, [registry, selection, listeners]);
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
