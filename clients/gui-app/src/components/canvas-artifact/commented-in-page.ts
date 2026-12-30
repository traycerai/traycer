import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { shallow } from "zustand/shallow";
import { followInsertedIds } from "@/lib/comments/board-file-order";
import type { SandboxBridgeHost } from "@/lib/sandbox/bridge-host";
import type { CanvasElementPlace } from "@/lib/sandbox/canvas-bridge";
import {
  useAnchoredDraftStore,
  type AnchoredCommentDraft,
} from "@/stores/comments/anchored-draft-store";
import { frameLocator } from "./canvas-element-locator";
import {
  isBoardOnShow,
  type CanvasFrameRegistry,
  type CanvasSelectionFrame,
} from "./canvas-frame-registry";
import { measureOnLayout, sameCanvasBox } from "./canvas-selection-refresh";
import type { CanvasSelection } from "./canvas-selection-store";

/** `page-changed` where it cannot be told from another since the page did. */
type PlaceInPage = CanvasElementPlace | "page-changed";

/** What the pages of one view say of the element its open comment is on. */
export interface CommentedInPage {
  /** Where its page has it as that is now, `undefined` before it has said. */
  readonly placeOf: (selection: CanvasSelection) => PlaceInPage | undefined;
  /**
   * Has its page scroll to it if it is out of view there, as in a list scrolled
   * past it. Once answered, `placeOf` has it where that left it. `false` if the
   * comment has been closed by then, the reader has done something else, or
   * this was asked again.
   */
  readonly reveal: () => Promise<boolean>;
  readonly subscribe: (listener: () => void) => () => void;
}

/** For a view that takes no comments on its pages. */
export const NO_COMMENTED_PAGES: CommentedInPage = {
  placeOf: () => undefined,
  reveal: () => Promise.resolve(true),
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

function isLost(place: PlaceInPage): boolean {
  return place === "page-changed" || place === "not-there";
}

function samePlace(a: PlaceInPage, b: PlaceInPage): boolean {
  return typeof a === "string" || typeof b === "string"
    ? a === b
    : sameCanvasBox(a, b) && a.isCutOff === b.isCutOff;
}

/**
 * Asks this view's own copy of the page where the element its comment is on
 * is. The outline cannot tell: every view of the artifact shares it, and each
 * can have scrolled its copy elsewhere.
 */
export function useCommentedInPage({
  registry,
  watchReader,
  selection,
  readDraft,
  hasLeft,
  onShown,
  onLost,
}: {
  readonly registry: CanvasFrameRegistry;
  /** Tells, from the call on, whether the reader has done something else. */
  readonly watchReader: () => () => boolean;
  readonly selection: CanvasSelection | null;
  /**
   * The comment as it is when the page reports. The page can report between
   * the press that saves it and the render that tells.
   */
  readonly readDraft: () => AnchoredCommentDraft | null;
  /** Whether the frame that a page is filed with shows another one by now. */
  readonly hasLeft: (path: string) => boolean;
  /** Told when a page that was not there before has the element. */
  readonly onShown: () => void;
  /** Told whether the element's own page has lost it, each time the page says. */
  readonly onLost: (isLost: boolean) => void;
}): CommentedInPage {
  const readNow = useEffectEvent(readDraft);
  const left = useEffectEvent(hasLeft);
  const shown = useEffectEvent(onShown);
  const lost = useEffectEvent(onLost);
  const said = useRef<{
    readonly selection: CanvasSelection;
    readonly place: PlaceInPage;
  } | null>(null);
  const [listeners] = useState(() => new Set<() => void>());
  const revealing = useRef(NO_COMMENTED_PAGES.reveal);
  const reveals = useRef(0);
  useEffect(() => {
    if (selection === null) return;
    const { boardPath } = selection;
    const say = (place: PlaceInPage): void => {
      const before =
        said.current?.selection === selection ? said.current.place : undefined;
      lost(isLost(place));
      if (before !== undefined && samePlace(before, place)) return;
      said.current = { selection, place };
      for (const listener of listeners) listener();
    };
    let asked: object | null = null;
    let stopAsking = (): void => undefined;
    const stop = (): void => {
      asked = null;
      stopAsking();
      stopAsking = () => undefined;
      revealing.current = NO_COMMENTED_PAGES.reveal;
    };
    let watching: SandboxBridgeHost | null = null;
    // Asked again, the same page goes on from the answer it gave last. So this is
    // only for a page that is asked no more.
    const releasePage = (): void => {
      void watching?.stopWatchingSight();
      watching = null;
    };
    const askPage = (): void => {
      const draft = readNow();
      if (draft?.selection !== selection) return;
      const { bridge, sha256, crashed } = registry.get(boardPath);
      const isSaving = draft.submitting === true;
      const tid = commentedId(draft);
      const isOnShow = isBoardOnShow(registry, boardPath);
      const now = { bridge, sha256, crashed, isOnShow, isSaving, tid };
      if (asked !== null && shallow(asked, now)) return;
      stop();
      asked = now;
      if (bridge !== watching) releasePage();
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
        releasePage();
        say("page-changed");
        return;
      }
      let isNew = true;
      const hasActed = watchReader();
      const measure = async (
        question: () => Promise<CanvasElementPlace | null>,
        isWanted: () => boolean,
      ): Promise<void> => {
        // A page still loading does not have all of its elements yet.
        if (bridge.status !== "ready") return;
        const isOutOfSight = (): boolean =>
          registry.get(boardPath).frame?.clientWidth === 0;
        const askedOutOfSight = isOutOfSight();
        const place = await question();
        if (!isWanted() || place === null) return;
        // The page after it answered, and does not have its elements.
        if (left(boardPath)) return;
        // A view out of sight draws nothing, which says nothing of what is on
        // it: whether it was out of sight at the ask or is at the answer.
        if (place === "not-drawn" && (askedOutOfSight || isOutOfSight()))
          return;
        say(place);
        // A script can put the element in a while after the page has loaded.
        if (!isNew || typeof place === "string") return;
        isNew = false;
        if (!hasActed()) shown();
      };
      watching = bridge;
      const askPlace = (isWanted: () => boolean): Promise<void> =>
        measure(
          () => bridge.elementPlace(locator, { watchesSight: true }),
          isWanted,
        );
      const stopMeasuring = measureOnLayout(bridge, askPlace);
      const stopHearing = bridge.onPageActivity((activity) => {
        if (activity.kind === "sight") void askPlace(() => asked === now);
      });
      stopAsking = () => {
        stopMeasuring();
        stopHearing();
      };
      revealing.current = async () => {
        await measure(
          () => bridge.keepElementInView(locator),
          () => asked === now,
        );
        return readNow()?.draftId === draft.draftId;
      };
    };
    const stopPages = registry.subscribe(askPage);
    const stopDrafts = useAnchoredDraftStore.subscribe(askPage);
    askPage();
    return () => {
      stopPages();
      stopDrafts();
      stop();
      releasePage();
    };
  }, [registry, watchReader, selection, listeners]);
  return useMemo(
    () => ({
      placeOf: (commented) =>
        said.current?.selection === commented ? said.current.place : undefined,
      reveal: async () => {
        reveals.current += 1;
        const reveal = reveals.current;
        const hasActed = watchReader();
        const isOpen = await revealing.current();
        return isOpen && !hasActed() && reveal === reveals.current;
      },
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    }),
    [watchReader, listeners],
  );
}
