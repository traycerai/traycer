import type { QueryClient } from "@tanstack/react-query";
import { insertTid } from "@traycer/html-source";
import {
  boardIsReloading,
  followInsertedIds,
  forgetInsertedId,
  recordInsertedId,
} from "@/lib/comments/board-file-order";
import type {
  ElementStamp,
  ElementStamper,
  StampInsertion,
} from "@/lib/comments/element-stamp";
import type { SandboxBridgeHost } from "@/lib/sandbox/bridge-host";
import { boardTextSha256, readBoardText } from "./canvas-board-document";
import type {
  CanvasFrameRegistry,
  CanvasSelectionFrame,
} from "./canvas-frame-registry";
import {
  useCanvasSelectionStore,
  type CanvasSelection,
} from "./canvas-selection-store";
import type { LiveBoardRevisions } from "./live-board-revisions";

interface ElementStamperSurface {
  readonly registry: CanvasFrameRegistry;
  readonly revisions: LiveBoardRevisions;
  readonly queryClient: QueryClient;
}

/** One document in a board's frame. A bridge can serve several in turn. */
interface LivePage {
  readonly bridge: SandboxBridgeHost;
  readonly generation: number | null;
}

function readLivePage({ bridge }: CanvasSelectionFrame): LivePage | null {
  return bridge === null
    ? null
    : { bridge, generation: bridge.servedDocumentGeneration() };
}

function isLive(page: LivePage, frame: CanvasSelectionFrame): boolean {
  return (
    frame.bridge === page.bridge &&
    page.bridge.servedDocumentGeneration() === page.generation
  );
}

/** How long a changed file may take to show as a new page. */
const RELOAD_WAIT_MS = 15_000;

/** Resolves once another page is shown for the board, or none came in time. */
function pageReplaced(
  registry: CanvasFrameRegistry,
  boardPath: string,
  page: LivePage,
): Promise<void> {
  return new Promise((resolve) => {
    const check = (): void => {
      const frame = registry.get(boardPath);
      if (frame.bridge === null || isLive(page, frame)) return;
      done();
    };
    const stop = registry.subscribe(check);
    const timer = window.setTimeout(() => done(), RELOAD_WAIT_MS);
    const done = (): void => {
      window.clearTimeout(timer);
      stop();
      resolve();
    };
    check();
  });
}

/** Keeps what is selected on the board selected as an id moves its place. */
function moveSelection(
  { artifactId, boardPath }: CanvasSelection,
  sha256: string,
): void {
  const { selection, replace } = useCanvasSelectionStore.getState();
  if (selection?.artifactId !== artifactId || selection.boardPath !== boardPath)
    return;
  const moved = followInsertedIds(selection, sha256);
  if (moved !== null) replace(selection, moved);
}

function stampOf(
  { registry, revisions, queryClient }: ElementStamperSurface,
  stamped: {
    readonly picked: CanvasSelection;
    readonly elementId: string;
    readonly pressed: CanvasSelectionFrame;
    readonly page: LivePage;
  },
): ElementStamp {
  const { picked, elementId, pressed, page } = stamped;
  const { boardPath } = picked;
  let disowned = false;
  let insertedOn: string | null = null;
  /** `null` once anything but this app's own ids changed the page. */
  const target = (): CanvasSelection | null =>
    disowned ? null : followInsertedIds(picked, registry.get(boardPath).sha256);
  const disown = (): void => {
    if (disowned) return;
    disowned = true;
    if (insertedOn === null) return;
    forgetInsertedId(picked, insertedOn);
    if (isLive(page, registry.get(boardPath))) revisions.disown(boardPath);
  };
  /** Makes the live page the file that has the id, in one step. */
  const adopt = (
    before: CanvasSelection,
    after: { readonly sha256: string; readonly text: string },
    splice: { readonly at: number; readonly length: number },
  ): void => {
    insertedOn = before.servedSha256;
    recordInsertedId(before, before.servedSha256, {
      ...splice,
      sha256After: after.sha256,
    });
    const frame = registry.get(boardPath);
    if (frame.sha256 !== before.servedSha256 || !isLive(page, frame)) return;
    // The page takes messages in order, so whatever is asked of it from here
    // on finds the moved markers. A page that lost the move is not the file.
    void page.bridge
      .shiftMarkers({ at: splice.at, delta: splice.length })
      .catch(() => false)
      .then((shifted) => {
        if (!shifted) disown();
      });
    revisions.adopt(boardPath, after);
    moveSelection(before, after.sha256);
  };
  const insertion = async (): Promise<
    StampInsertion | "page-changed" | "page-unreadable"
  > => {
    const before = target();
    if (before === null || before.element.marker === null)
      return "page-changed";
    const { servedSha256 } = before;
    const { marker: startTagOffset, tagName } = before.element;
    const read = await readBoardText(queryClient, before, [
      registry.get(boardPath),
      pressed,
    ]).catch(() => null);
    if (read === null) return "page-unreadable";
    const inserted = insertTid(
      read,
      { kind: "position", startTagOffset, tagName },
      elementId,
    );
    if (!inserted.ok) return "page-changed";
    const sha256After = await boardTextSha256(inserted.text);
    if (target()?.servedSha256 !== servedSha256) return "page-changed";
    const [splice] = inserted.splices;
    adopt(
      before,
      { sha256: sha256After, text: inserted.text },
      {
        at: splice.start,
        length: splice.replacement.length - (splice.end - splice.start),
      },
    );
    return {
      insert: { boardPath, servedSha256, startTagOffset, tagName },
      sha256After,
    };
  };
  return { insertion, disown };
}

export function createElementStamper(
  surface: ElementStamperSurface,
): ElementStamper {
  const { registry } = surface;
  const stampedPages = new Map<string, LivePage>();
  return {
    stamp: async (picked, elementId) => {
      const { artifactId, boardPath } = picked;
      const shown = readLivePage(registry.get(boardPath));
      // The page loaded for an edit does not have the stamp. The element is
      // picked again there, once there is a page to pick it in.
      if (shown !== null && (await boardIsReloading(picked))) {
        await pageReplaced(registry, boardPath, shown);
        return null;
      }
      const pressed = registry.get(boardPath);
      const page = readLivePage(pressed);
      const target = followInsertedIds(picked, pressed.sha256);
      if (
        page === null ||
        pressed.sha256 === null ||
        target === null ||
        target.element.marker === null
      )
        return null;
      const { marker, tagName } = target.element;
      const stamped = await page.bridge
        .stampTid({ marker, tagName, tid: elementId })
        .catch(() => false);
      const frame = registry.get(boardPath);
      const current = followInsertedIds(target, frame.sha256);
      if (!stamped || current === null || !isLive(page, frame)) return null;
      stampedPages.set(elementId, page);
      useCanvasSelectionStore
        .getState()
        .updateTid(artifactId, boardPath, current.element.marker, elementId);
      return stampOf(surface, { picked: current, elementId, pressed, page });
    },
    isInFile: async (boardPath, elementId) => {
      const frame = registry.get(boardPath);
      const stampedPage = stampedPages.get(elementId);
      if (
        frame.bridge === null ||
        (stampedPage !== undefined && isLive(stampedPage, frame))
      )
        return false;
      const element = await frame.bridge
        .describeElement({ tid: elementId })
        .catch(() => null);
      return element !== null;
    },
  };
}
