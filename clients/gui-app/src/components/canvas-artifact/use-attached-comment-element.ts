import { useEffect, useEffectEvent, useSyncExternalStore } from "react";
import { toast } from "sonner";
import type { CanvasElementCapture } from "@traycer/protocol/persistence/epic/messages";
import { useTileBodyVisible } from "@/components/epic-canvas/hooks/use-tile-body-visible";
import {
  awaitedAttachedComment,
  finishAttachedComment,
  isStillAt,
  subscribeToReveals,
  type AwaitedAttachedComment,
} from "@/lib/comments/comment-editor-registry";
import type { SandboxBridgeHost } from "@/lib/sandbox/bridge-host";
import type {
  CanvasElement,
  CanvasElementLocator,
} from "@/lib/sandbox/canvas-bridge";
import type { CanvasFrameRegistry } from "./canvas-frame-registry";
import { measureOnLayout } from "./canvas-selection-refresh";
import { useCanvasSelectionStore } from "./canvas-selection-store";

/**
 * How long a loaded page is asked before its element counts as missing: a page
 * can go on drawing itself with a script for a moment.
 */
const PATIENCE_MS = 1_000;

function wordsOf({
  textPreview,
  accessibleName,
}: Pick<CanvasElement, "accessibleName"> & {
  readonly textPreview: string | null;
}): string {
  return JSON.stringify([textPreview ?? "", accessibleName ?? ""]);
}

/** Whether an element found by its place alone is still the one attached. */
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
 * Where the page has the attached element, or `null` where that cannot be told
 * for certain. Its id outlasts any change. Its offset in the page's file and
 * its selector can be another element's since, so they need its words too.
 */
async function locateAttached(
  bridge: SandboxBridgeHost,
  attached: CanvasElementCapture,
): Promise<CanvasElementLocator | null> {
  const { tid, sourceRange, selector } = attached;
  if (tid !== null && (await bridge.describeElement({ tid })) !== null)
    return { tid };
  const places: readonly CanvasElementLocator[] = [
    ...(sourceRange === null ? [] : [{ marker: sourceRange.start }]),
    { selector },
  ];
  const found = await Promise.all(
    places.map((place) => bridge.describeElement(place)),
  );
  return (
    places.find((_place, index) => {
      const element = found[index];
      return element !== null && isStillAttached(element, attached);
    }) ?? null
  );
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
    let missingSince: number | null = null;
    // A page that gave way to another leaves the element to that one.
    const isPageOnShow = (): boolean => {
      const onShow = registry.get(boardPath);
      return onShow.bridge === bridge && onShow.readyDocument === readyDocument;
    };
    const giveUp = (notice: string): void => {
      missingSince ??= performance.now();
      if (performance.now() - missingSince < PATIENCE_MS) return;
      if (finishAttachedComment(awaitedHere)) toast.error(notice);
    };
    const select = async (
      locator: CanvasElementLocator,
      generation: number,
    ): Promise<void> => {
      // The revision the page describes the element on.
      const { page, sha256 } = registry.get(boardPath);
      // The page can answer much later, and must not take what the person does
      // by now.
      const maySelect = (): boolean =>
        useCanvasSelectionStore.getState().generation === generation &&
        (registry.view?.commenting === true ||
          registry.view?.outlinesSelection === true) &&
        isPageOnShow() &&
        isStillHere(awaitedHere);
      if (sha256 === null || !maySelect()) return;
      const element = await bridge.describeElement(locator);
      if (element === null || !maySelect()) return;
      useCanvasSelectionStore.getState().select({
        artifactId,
        boardPath,
        page,
        servedSha256: sha256,
        element,
        textRange: null,
      });
    };
    return measureOnLayout(bridge, async (isWanted) => {
      const locator = await locateAttached(bridge, attached);
      const drawn =
        locator === null ? null : await bridge.elementPlace(locator);
      if (!isWanted() || !isPageOnShow()) return;
      if (locator === null) {
        giveUp("This element was changed or removed");
        return;
      }
      if (drawn === "not-drawn") {
        giveUp("This element is hidden right now");
        return;
      }
      // Also ends what an earlier press has yet to select.
      useCanvasSelectionStore.getState().clear();
      const { generation } = useCanvasSelectionStore.getState();
      // The page would report text the reader had selected there as picked in
      // this element, which opens a comment on it.
      void bridge.clearTextSelection();
      if (!(await bridge.revealElement(locator)) || !isPageOnShow()) return;
      if (!finishAttachedComment(awaitedHere)) return;
      await select(locator, generation);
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
