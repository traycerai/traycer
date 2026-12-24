import type { QueryClient } from "@tanstack/react-query";
import type { ArtboardEdit } from "@traycer/protocol/host/epic/artboard-edit";
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import {
  followInsertedIds,
  isBehindFile,
  recordInsertedId,
  type BoardFile,
} from "@/lib/comments/board-file-order";
import { canvasSourceAuthority } from "@/lib/query-keys/canvas-query-keys";
import type { SandboxBridgeHost } from "@/lib/sandbox/bridge-host";
import {
  boardTextAfter,
  readBoardText,
  type SavedSplices,
} from "./canvas-board-document";
import {
  useCanvasSelectionStore,
  type CanvasSelection,
} from "./canvas-selection-store";
import { isLive, moveSelection, readLivePage } from "./element-stamper";
import type { LiveBoardRevisions } from "./live-board-revisions";

interface LiveBoards {
  readonly revisions: LiveBoardRevisions;
  readonly queryClient: QueryClient;
}

interface SavedText {
  /** What the text was sent for. */
  readonly selection: CanvasSelection;
  readonly edit: Extract<ArtboardEdit, { kind: "set-text-node" }>;
  readonly saved: SavedSplices & { readonly tid: string | null };
}

/**
 * Shows a saved text in the board's live page. The page counts as the changed
 * file from then on, so it stays when the host reports that file, seconds
 * later. A page that is not the file the text was saved in, as when an agent
 * has changed that, is left alone until one of the changed file takes its place.
 */
export async function adoptSavedText(
  { revisions, queryClient }: LiveBoards,
  { selection, edit, saved }: SavedText,
): Promise<void> {
  const { registry } = revisions;
  const { artifactId, boardPath } = selection;
  const { splices, sha256After, tid } = saved;
  const shown = registry.get(boardPath);
  const { sha256: servedSha256 } = shown;
  const page = readLivePage(shown);
  if (page === null || servedSha256 === null || splices.length === 0) return;
  // A page of the changed file can be there before the answer.
  if (servedSha256 === sha256After) return;
  const file = { artifactId, boardPath, servedSha256 };
  // The text is read through the shown page's source, and stands only under
  // that source's authority.
  const authority = canvasSourceAuthority(shown.source);
  const textAfter = await readBoardText(queryClient, file, [shown]).then(
    (before) => boardTextAfter(before, saved),
    () => null,
  );
  // Each place is one in the file before, so the last one moves first.
  const shifts = splices
    .toSorted((a, b) => b.start - a.start)
    .map(({ start, end, replacement }) => ({
      at: start,
      length: replacement.length - (end - start),
    }));
  const isTakenIn =
    textAfter !== null &&
    tid !== null &&
    (await page.bridge.setText({
      marker:
        followInsertedIds(selection, servedSha256)?.element.marker ?? null,
      tid,
      index: edit.index,
      before: edit.expectedText,
      after: edit.text,
      shifts: shifts.map(({ at, length }) => ({ at, delta: length })),
    }));
  const now = registry.get(boardPath);
  if (!isLive(page, now) || now.sha256 !== servedSha256) return;
  if (!isTakenIn) {
    revisions.addUnshown(boardPath, saved);
    return;
  }
  recordInsertedId(file, servedSha256, {
    shifts,
    sha256After,
    textAfter,
    authority,
  });
  revisions.adopt(boardPath, {
    sha256: sha256After,
    text: textAfter,
    authority,
  });
  moveSelection(file, sha256After);
  void readSelectedAgain(page.bridge, file, tid);
}

/** What can be done with a selected element quotes its text. */
async function readSelectedAgain(
  bridge: SandboxBridgeHost,
  { artifactId, boardPath }: BoardFile,
  tid: string,
): Promise<void> {
  const { selection, replace } = useCanvasSelectionStore.getState();
  if (
    selection?.artifactId !== artifactId ||
    selection.boardPath !== boardPath ||
    selection.element.tid !== tid
  )
    return;
  const element = await bridge.describeElement({ tid });
  if (element !== null)
    replace(selection, { ...selection, element, textRange: null });
}

/**
 * Whether a page of `source` would be without a text that is saved already: the
 * host reports a file seconds after it changed.
 */
export async function isBehindSavedText(
  { revisions, queryClient }: LiveBoards,
  file: BoardFile,
  source: SandboxSource,
): Promise<boolean> {
  if (source.kind !== "artifact") return false;
  const servedSha256 = source.manifest.files[source.entryPath].sha256;
  if (isBehindFile(file, servedSha256)) return true;
  // A text of the same length fits the file it is saved in as well.
  const unshown = revisions
    .unshown(file.boardPath)
    .filter(({ sha256After }) => sha256After !== servedSha256);
  if (unshown.length === 0) return false;
  const after = await readBoardText(queryClient, { ...file, servedSha256 }, [
    { source, adoptedText: null },
  ]).then(
    (text) => Promise.all(unshown.map((saved) => boardTextAfter(text, saved))),
    () => [],
  );
  return after.some((text) => text !== null);
}
