import { useEffect, useEffectEvent, useRef, useSyncExternalStore } from "react";
import { toast } from "sonner";
import type { CanvasElementCapture } from "@traycer/protocol/persistence/epic/messages";
import { useTileBodyVisible } from "@/components/epic-canvas/hooks/use-tile-body-visible";
import { followPlace, type BoardFile } from "@/lib/comments/board-file-order";
import {
  awaitedAttachedComment,
  finishAttachedComment,
  isStillAt,
  selectOpened,
  subscribeToReveals,
  type AwaitedAttachedComment,
} from "@/lib/comments/comment-editor-registry";
import type {
  CanvasElement,
  CanvasElementLocator,
} from "@/lib/sandbox/canvas-bridge";
import type { CanvasFrameRegistry } from "./canvas-frame-registry";
import { measureOnLayout } from "./canvas-selection-refresh";
import {
  useCanvasSelectionStore,
  type CanvasSelection,
} from "./canvas-selection-store";

/**
 * How long a loaded page is asked before its element counts as missing: a page
 * can go on drawing itself with a script for a moment.
 */
const PATIENCE_MS = 1_000;

const CHANGED = "This element was changed or removed";
const NOT_FOUND = "Couldn't find this element";
const HIDDEN = "This element is hidden right now";

/** An element that is merely not found may still be there, unharmed. */
function tell(notice: string): void {
  if (notice === NOT_FOUND) toast.info(notice);
  else toast.error(notice);
}

/** Whether `selector` is the element's own HTML id, and not a place in the page. */
function isHtmlId(selector: string): boolean {
  return selector.startsWith("#") && !selector.includes(" > ");
}

function wordsOf({
  textPreview,
  accessibleName,
}: Pick<CanvasElement, "accessibleName"> & {
  readonly textPreview: string | null;
}): string {
  return JSON.stringify([textPreview ?? "", accessibleName ?? ""]);
}

/** Whether the element at the attached one's place still reads as it did. */
function isStillAttached(
  found: CanvasElement,
  attached: CanvasElementCapture,
): boolean {
  if (
    found.tagName !== attached.tagName ||
    found.elementId !== attached.elementId ||
    found.ariaRole !== attached.ariaRole ||
    wordsOf(found) !== wordsOf(attached)
  )
    return false;
  // One without words, such as an icon, is told apart by its classes.
  return (
    Boolean(found.textPreview || found.accessibleName) ||
    found.classNames.join(" ") === attached.classNames.join(" ")
  );
}

/**
 * Where to look for the attached element on the page's revision `sha256`, or
 * `null` where nothing says for certain which element that is. Its Traycer id
 * and its HTML id outlast any change. Its offset in the file and its place among
 * others lead to the same element only while nothing but this app's own ids and
 * texts changed the file: a row can have gone where an equal one stands now.
 */
function placeOfAttached(
  file: BoardFile,
  attached: CanvasElementCapture,
  servedSha256: string | null,
  sha256: string,
): CanvasElementLocator | null {
  const { tid, sourceRange, selector } = attached;
  if (tid !== null) return { tid };
  const marker = sourceRange?.start ?? null;
  const now =
    servedSha256 === null
      ? null
      : followPlace(file, { servedSha256, marker }, sha256);
  if (now === null) return isHtmlId(selector) ? { selector } : null;
  return now.marker === null ? { selector } : { marker: now.marker };
}

interface FoundElement {
  readonly locator: CanvasElementLocator;
  readonly selection: CanvasSelection;
}

/**
 * Brings the element of an attached comment into view on its board, and selects
 * it, once: the board can load again later and stays where the reader has it.
 */
export function useAttachedCommentElement({
  epicId,
  artifactId,
  boardPath,
  registry,
  tileInstanceId,
  shown,
}: {
  readonly epicId: string;
  readonly artifactId: string;
  readonly boardPath: string;
  readonly registry: CanvasFrameRegistry;
  readonly tileInstanceId: string | null;
  /** Whether the board draws what is selected on it. */
  readonly shown: boolean;
}): void {
  const awaited = useSyncExternalStore(subscribeToReveals, () =>
    awaitedAttachedComment({ epicId, artifactId }, tileInstanceId),
  );
  const awaitedHere = awaited?.place.boardPath === boardPath ? awaited : null;
  const entry = useSyncExternalStore(registry.subscribe, () =>
    registry.get(boardPath),
  );
  const { bridge, readyDocument, crashed } = entry;
  const served = entry.sha256 !== null;
  const onScreen = useTileBodyVisible();
  const isStillHere = useEffectEvent(
    (comment: AwaitedAttachedComment) => onScreen && isStillAt(comment),
  );
  /** The generation of the selection this made last. */
  const selected = useRef<number | null>(null);
  /** What this selected and nobody has touched since. */
  const ownSelection = useEffectEvent((): CanvasSelection | null => {
    const { generation, selection } = useCanvasSelectionStore.getState();
    return generation === selected.current ? selection : null;
  });
  // Without an id, what is selected is another element on another page.
  useEffect(
    () => () => {
      if (ownSelection()?.element.tid === null)
        useCanvasSelectionStore.getState().clear();
    },
    [bridge, readyDocument],
  );
  useEffect(() => {
    const attached = awaitedHere?.place.element ?? null;
    if (awaitedHere === null || attached === null || bridge === null || !shown)
      return;
    // The page before this one can have failed too.
    if (crashed && bridge.status !== "loading") {
      finishAttachedComment(awaitedHere);
      return;
    }
    if (readyDocument === null || !served) return;
    // Only an id says for certain that the element itself is gone.
    const missing =
      attached.tid !== null || isHtmlId(attached.selector)
        ? CHANGED
        : NOT_FOUND;
    let missingSince: number | null = null;
    // A page that gave way to another leaves the element to that one.
    const isPageOnShow = (): boolean => {
      const onShow = registry.get(boardPath);
      return onShow.bridge === bridge && onShow.readyDocument === readyDocument;
    };
    const giveUp = (notice: string): void => {
      missingSince ??= performance.now();
      if (performance.now() - missingSince < PATIENCE_MS) return;
      if (!finishAttachedComment(awaitedHere)) return;
      // What an earlier press outlined would look like the one not found.
      if (ownSelection() !== null) useCanvasSelectionStore.getState().clear();
      tell(notice);
    };
    /** The element as the page draws it now, or what to tell the reader. */
    const find = async (): Promise<FoundElement | string> => {
      // The revision the page describes the element on.
      const { page, sha256 } = registry.get(boardPath);
      if (sha256 === null) return missing;
      const locator = placeOfAttached(
        { artifactId, boardPath },
        attached,
        awaitedHere.place.servedSha256,
        sha256,
      );
      if (locator === null) return missing;
      const [box, element] = await Promise.all([
        bridge.elementPlace(locator),
        bridge.describeElement(locator),
      ]);
      if (
        element === null ||
        (attached.tid === null && !isStillAttached(element, attached))
      )
        return missing;
      if (box === "not-drawn") return HIDDEN;
      if (box === null || box === "not-there") return missing;
      return {
        locator,
        selection: {
          artifactId,
          boardPath,
          page,
          servedSha256: sha256,
          element,
          textRange: null,
        },
      };
    };
    const select = async (): Promise<void> => {
      // Also ends what an earlier press has yet to select.
      useCanvasSelectionStore.getState().clear();
      const { generation } = useCanvasSelectionStore.getState();
      // The page would report text the reader had selected there as picked in
      // this element, which opens a comment on it.
      void bridge.clearTextSelection();
      // The page can answer much later, and must not take what the person does
      // by now.
      const maySelect = (): boolean =>
        useCanvasSelectionStore.getState().generation === generation &&
        (registry.view?.commenting === true ||
          registry.view?.outlinesSelection === true) &&
        isPageOnShow() &&
        isStillHere(awaitedHere);
      if (!maySelect()) return;
      // A script can have put another element there since it was found.
      const found = await find();
      if (!maySelect()) return;
      if (typeof found === "string") {
        tell(found);
        return;
      }
      useCanvasSelectionStore.getState().select(found.selection);
      selected.current = useCanvasSelectionStore.getState().generation;
    };
    return measureOnLayout(bridge, ["layout"], async (isWanted) => {
      const found = await find();
      if (!isWanted() || !isPageOnShow()) return;
      if (typeof found === "string") {
        giveUp(found);
        return;
      }
      const isInView = await bridge.revealElement(found.locator);
      if (!isPageOnShow()) return;
      if (!isInView) giveUp(missing);
      else if (finishAttachedComment(awaitedHere))
        await selectOpened(awaitedHere, select);
    });
  }, [
    awaitedHere,
    bridge,
    readyDocument,
    crashed,
    served,
    shown,
    registry,
    boardPath,
    artifactId,
  ]);
}
