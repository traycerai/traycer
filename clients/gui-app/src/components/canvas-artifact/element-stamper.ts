import type { QueryClient } from "@tanstack/react-query";
import {
  insertTid,
  type EditResult,
  type HtmlSource,
} from "@traycer/html-source";
import {
  boardIsReloading,
  followInsertedIds,
  forgetInsertedId,
  insertedText,
  noteMissedRevision,
  noteStampedTid,
  recordInsertedId,
  type BoardFile,
} from "@/lib/comments/board-file-order";
import type {
  ElementStamp,
  ElementStamper,
  StampFailure,
  StampInsertion,
} from "@/lib/comments/element-stamp";
import { canvasSourceAuthority } from "@/lib/query-keys/canvas-query-keys";
import type { SandboxBridgeHost } from "@/lib/sandbox/bridge-host";
import { NEEDS_NEW_PICK } from "./artboard-edit-refusals";
import {
  boardTextSha256,
  loadedBoardText,
  readBoardText,
} from "./canvas-board-document";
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

export function readLivePage({
  bridge,
}: CanvasSelectionFrame): LivePage | null {
  return bridge === null
    ? null
    : { bridge, generation: bridge.servedDocumentGeneration() };
}

export function isLive(page: LivePage, frame: CanvasSelectionFrame): boolean {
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

/** Keeps what is selected on the board selected as an edit moves its place. */
export function moveSelection(
  { artifactId, boardPath }: BoardFile,
  sha256: string,
): void {
  const { selection, replace } = useCanvasSelectionStore.getState();
  if (selection?.artifactId !== artifactId || selection.boardPath !== boardPath)
    return;
  const moved = followInsertedIds(selection, sha256);
  if (moved !== null) replace(selection, moved);
}

/** The change that puts an id on an element of one revision of its file. */
interface TriedInsertion {
  readonly servedSha256: string;
  readonly result: EditResult;
}

function tryInsertion(
  source: HtmlSource,
  { servedSha256, element }: CanvasSelection,
  startTagOffset: number,
  elementId: string,
): TriedInsertion {
  const { tagName } = element;
  return {
    servedSha256,
    result: insertTid(
      source,
      { kind: "position", startTagOffset, tagName },
      elementId,
    ),
  };
}

function stampOf(
  { registry, revisions, queryClient }: ElementStamperSurface,
  stamped: {
    readonly picked: CanvasSelection;
    readonly elementId: string;
    readonly pressed: CanvasSelectionFrame;
    readonly page: LivePage;
    /** Worked out at the press already, when the text was there. */
    readonly tried: TriedInsertion | null;
  },
): ElementStamp {
  const { picked, elementId, pressed, page, tried } = stamped;
  const { boardPath } = picked;
  // Text this stamp derives stands only while the board is read under the
  // authority it was pressed under; under another, its readers set it aside
  // for the file.
  const authority = canvasSourceAuthority(pressed.source);
  let disowned = false;
  let insertedOn: string | null = null;
  /**
   * The element in the file as this app last wrote it, which a page of another
   * surface may not show yet. `null` once anything else changed the page.
   */
  const target = (): CanvasSelection | null =>
    disowned ||
    followInsertedIds(picked, registry.get(boardPath).sha256) === null
      ? null
      : followInsertedIds(picked, null);
  const disown = (): void => {
    if (disowned) return;
    disowned = true;
    const live = isLive(page, registry.get(boardPath));
    if (insertedOn !== null) {
      forgetInsertedId(picked, insertedOn);
      if (live) revisions.disown(boardPath);
      return;
    }
    // The page is still its file but for this id.
    if (live)
      void page.bridge.unstampTid({ tid: elementId }).catch(() => false);
    useCanvasSelectionStore.getState().dropTid(elementId);
  };
  /** Makes the live page the file that has the id, in one step. */
  const adopt = (
    before: CanvasSelection,
    after: { readonly sha256: string; readonly source: HtmlSource },
    splice: { readonly at: number; readonly length: number },
  ): void => {
    insertedOn = before.servedSha256;
    recordInsertedId(before, before.servedSha256, {
      shifts: [splice],
      sha256After: after.sha256,
      textAfter: after.source.text,
      authority,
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
    registry.keepParsedText(boardPath, after.source);
    revisions.adopt(boardPath, {
      sha256: after.sha256,
      text: after.source.text,
      authority,
    });
    moveSelection(before, after.sha256);
  };
  const insertion = async (): Promise<StampInsertion | StampFailure> => {
    const before = target();
    if (before === null || before.element.marker === null)
      return "page-changed";
    const { servedSha256 } = before;
    const { marker: startTagOffset, tagName } = before.element;
    let current = tried;
    if (current?.servedSha256 !== servedSha256) {
      const read =
        insertedText(before, servedSha256, authority) ??
        (await readBoardText(queryClient, before, [
          registry.get(boardPath),
          pressed,
        ]).catch(() => null));
      if (read === null) return "page-unreadable";
      current = tryInsertion(
        registry.parsedText(boardPath, read),
        before,
        startTagOffset,
        elementId,
      );
    }
    const inserted = current.result;
    // The page picked in shows no id there. Either it is behind the file, or
    // the file was put back and what is known of it no longer holds.
    if (
      !inserted.ok &&
      inserted.reason === "already-has-tid" &&
      servedSha256 !== picked.servedSha256
    ) {
      noteMissedRevision(before, servedSha256);
      return "page-changed";
    }
    if (!inserted.ok)
      return NEEDS_NEW_PICK.has(inserted.reason)
        ? "page-changed"
        : "not-insertable";
    const sha256After = await boardTextSha256(inserted.text);
    if (target()?.servedSha256 !== servedSha256) return "page-changed";
    const [splice] = inserted.splices;
    adopt(
      before,
      { sha256: sha256After, source: inserted.after },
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
  const { registry, queryClient } = surface;
  /** The ids put on the elements of each bridge's page. */
  const stampedTids = new WeakMap<
    SandboxBridgeHost,
    { readonly page: LivePage; readonly tids: Set<string> }
  >();
  const stampedOn = (frame: CanvasSelectionFrame): Set<string> | null => {
    const stamped =
      frame.bridge === null ? undefined : stampedTids.get(frame.bridge);
    return stamped !== undefined && isLive(stamped.page, frame)
      ? stamped.tids
      : null;
  };
  return {
    stamp: async (picked, elementId) => {
      const { artifactId, boardPath } = picked;
      const shown = readLivePage(registry.get(boardPath));
      // The page loaded for an edit does not have the stamp. The element is
      // picked again there, once there is a page to pick it in.
      if (shown !== null && (await boardIsReloading(picked))) {
        await pageReplaced(registry, boardPath, shown);
        return "page-changed";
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
        return "page-changed";
      const { marker, tagName } = target.element;
      const text = loadedBoardText(queryClient, target, pressed);
      const tried =
        text === null
          ? null
          : tryInsertion(
              registry.parsedText(boardPath, text),
              target,
              marker,
              elementId,
            );
      if (tried?.result.ok === false)
        return NEEDS_NEW_PICK.has(tried.result.reason)
          ? "page-changed"
          : "refused";
      const stamped = await page.bridge
        .stampTid({ marker, tagName, tid: elementId })
        .catch(() => false);
      const frame = registry.get(boardPath);
      const current = followInsertedIds(target, frame.sha256);
      if (current === null || !isLive(page, frame)) return "page-changed";
      if (!stamped) return "refused";
      const others = stampedOn(frame) ?? new Set<string>();
      stampedTids.set(page.bridge, { page, tids: others.add(elementId) });
      noteStampedTid(elementId);
      useCanvasSelectionStore
        .getState()
        .updateTid(artifactId, boardPath, current.element.marker, elementId);
      return stampOf(surface, {
        picked: current,
        elementId,
        pressed,
        page,
        tried,
      });
    },
    isInFile: async (boardPath, elementId) => {
      const frame = registry.get(boardPath);
      if (frame.bridge === null || stampedOn(frame)?.has(elementId) === true)
        return false;
      const element = await frame.bridge
        .describeElement({ tid: elementId })
        .catch(() => null);
      return element !== null;
    },
  };
}
