import { useEffect, useSyncExternalStore } from "react";
import { toast } from "sonner";
import type { CanvasElementCapture } from "@traycer/protocol/persistence/epic/messages";
import {
  awaitedAttachedPlace,
  finishAttachedPlace,
  subscribeToReveals,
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
    awaitedAttachedPlace({ epicId, artifactId }, tileInstanceId),
  );
  const place = awaited?.boardPath === boardPath ? awaited : null;
  const bridge = useSyncExternalStore(
    registry.subscribe,
    () => registry.get(boardPath).bridge,
  );
  const readyDocument = useSyncExternalStore(
    registry.subscribe,
    () => registry.get(boardPath).readyDocument,
  );
  useEffect(() => {
    const attached = place?.element ?? null;
    if (
      place === null ||
      attached === null ||
      bridge === null ||
      readyDocument === null ||
      !shown
    )
      return;
    let missingSince: number | null = null;
    // Not once the wait is over, nor on a page that gave way to another, which
    // leaves the element to that one.
    const isCurrent = (): boolean => {
      const onShow = registry.get(boardPath);
      return (
        awaitedAttachedPlace({ epicId, artifactId }, tileInstanceId) ===
          place &&
        onShow.bridge === bridge &&
        onShow.readyDocument === readyDocument &&
        onShow.sha256 !== null
      );
    };
    const giveUp = (notice: string): void => {
      missingSince ??= performance.now();
      if (performance.now() - missingSince < PATIENCE_MS) return;
      finishAttachedPlace(epicId, place);
      toast.error(notice);
    };
    return measureOnLayout(bridge, async (isWanted) => {
      if (!isCurrent()) return;
      const locator = await locateAttached(bridge, attached);
      const drawn =
        locator === null ? null : await bridge.elementPlace(locator);
      if (!isWanted() || !isCurrent()) return;
      if (locator === null) {
        giveUp("This element was changed or removed");
        return;
      }
      if (drawn === "not-drawn") {
        giveUp("This element is hidden right now");
        return;
      }
      // The page would report text the reader had selected there as picked in
      // this element, which opens a comment on it.
      void bridge.clearTextSelection();
      await bridge.revealElement(locator);
      const element = await bridge.describeElement(locator);
      const { sha256, page } = registry.get(boardPath);
      if (!isWanted() || !isCurrent() || element === null || sha256 === null)
        return;
      finishAttachedPlace(epicId, place);
      useCanvasSelectionStore.getState().select({
        artifactId,
        boardPath,
        page,
        servedSha256: sha256,
        element,
        textRange: null,
      });
    });
  }, [
    place,
    bridge,
    readyDocument,
    shown,
    registry,
    boardPath,
    epicId,
    artifactId,
    tileInstanceId,
  ]);
}
