import type { QueryClient } from "@tanstack/react-query";
import type { EpicEditArtboardResponse } from "@traycer/protocol/host/epic/artboard-edit";
import { insertedText } from "@/lib/comments/board-file-order";
import { canvasSourceAuthority } from "@/lib/query-keys/canvas-query-keys";
import { boardTextAfter, readBoardText } from "./canvas-board-document";
import type { CanvasSelectionFrame } from "./canvas-frame-registry";
import type { CanvasSelection } from "./canvas-selection-store";
import { adoptId, isLive, readLivePage } from "./element-stamper";
import type { LiveBoardRevisions } from "./live-board-revisions";

interface LiveBoards {
  readonly revisions: LiveBoardRevisions;
  readonly queryClient: QueryClient;
}

/**
 * Has the board's live page take in an id that was written into its file for
 * an element. The page is not loaded again for it, and keeps what a person
 * typed or opened there.
 */
export async function adoptInsertedId(
  { revisions, queryClient }: LiveBoards,
  inserted: {
    /** The element in the file the id went into. */
    readonly selection: CanvasSelection;
    /** The board as it was when the id was asked for. */
    readonly pressed: CanvasSelectionFrame;
    readonly answer: Extract<EpicEditArtboardResponse, { ok: true }>;
  },
): Promise<void> {
  const { registry } = revisions;
  const { selection, pressed, answer } = inserted;
  const { boardPath, servedSha256 } = selection;
  const { marker, tagName } = selection.element;
  const page = readLivePage(pressed);
  const { tid, sha256After } = answer;
  // The element had an id already, so there is nothing new in the file.
  const splice = answer.splices.at(0);
  if (page === null || splice === undefined || tid === null || marker === null)
    return;
  const authority = canvasSourceAuthority(pressed.source);
  const text =
    insertedText(selection, servedSha256, authority) ??
    (await readBoardText(queryClient, selection, [
      registry.get(boardPath),
      pressed,
    ]).catch(() => null));
  const textAfter = text === null ? null : await boardTextAfter(text, answer);
  const shown = registry.get(boardPath);
  if (
    textAfter === null ||
    shown.sha256 !== servedSha256 ||
    !isLive(page, shown)
  )
    return;
  const isStamped = await page.bridge
    .stampTid({ marker, tagName, tid })
    .catch(() => false);
  if (!isStamped) return;
  adoptId(revisions, {
    before: selection,
    page,
    after: { sha256: sha256After, text: textAfter, parsed: null, authority },
    splice: {
      at: splice.start,
      length: splice.replacement.length - (splice.end - splice.start),
    },
    onLost: () => {
      if (isLive(page, registry.get(boardPath))) revisions.disown(boardPath);
    },
  });
}
