import { frameLocator } from "@/components/canvas-artifact/canvas-element-locator";
import { shallow } from "zustand/shallow";
import type { QueryClient } from "@tanstack/react-query";
import type { HtmlSource } from "@traycer/html-source";
import { readBoardText } from "@/components/canvas-artifact/canvas-board-document";
import type {
  CanvasFrameRegistry,
  CanvasSelectionFrame,
} from "@/components/canvas-artifact/canvas-frame-registry";
import type { CanvasSelection } from "@/components/canvas-artifact/canvas-selection-store";
import type { SandboxBridgeHost } from "@/lib/sandbox/bridge-host";
import { followInsertedIds } from "./board-file-order";
import { savesInBackground } from "./pending-comment-sender";
import {
  commentAnchorForSelection,
  literalCommentSelection,
} from "./frame-comment-anchor";
import {
  type AnchoredCommentDraft,
  type AnchoredDraftOwner,
  takeDraftTurn,
  useAnchoredDraftStore,
  yieldOpenDraft,
} from "@/stores/comments/anchored-draft-store";

/**
 * Whether a pick is on the element that the draft, of its page, is on. By its
 * id on any version of the page. Without one it is known by its place alone,
 * where a page changed by anyone else can have another element.
 */
function isSameElement(
  { insertedId }: AnchoredCommentDraft,
  picked: CanvasSelection,
  selection: CanvasSelection,
): boolean {
  const { marker, tid } = selection.element;
  if (tid !== null) return tid === picked.element.tid || tid === insertedId;
  const followed = followInsertedIds(picked, selection.servedSha256);
  return followed?.element.tid === null && followed.element.marker === marker;
}

function sameCommentAnchor(
  draft: AnchoredCommentDraft,
  target: Pick<AnchoredCommentDraft, "anchor" | "quotedText">,
): boolean {
  return (
    draft.quotedText === target.quotedText &&
    shallow(draft.anchor, target.anchor)
  );
}

/** The anchor with the id written for this comment, which the page may not show yet. */
function withInsertedId(
  anchor: AnchoredCommentDraft["anchor"],
  insertedId: string | undefined,
): AnchoredCommentDraft["anchor"] {
  if (
    insertedId === undefined ||
    anchor.kind === "artifact" ||
    anchor.kind === "canvas-point" ||
    anchor.elementId !== null
  )
    return anchor;
  return { ...anchor, elementId: insertedId };
}

/**
 * What a new pick keeps of the reader's open comment, whichever pane it was
 * opened in. One that has lost its element gives its text to whatever they pick
 * on the page or board that was on; otherwise only the same element keeps it.
 */
function keptFromDraft(
  current: AnchoredCommentDraft | undefined,
  selection: CanvasSelection,
  target: Pick<AnchoredCommentDraft, "anchor" | "quotedText">,
):
  | (Pick<
      AnchoredCommentDraft,
      "draftId" | "content" | "submissions" | "insertedId"
    > &
      Partial<Pick<AnchoredCommentDraft, "anchor">>)
  | null {
  const picked = current?.selection;
  if (
    current?.artifactId !== selection.artifactId ||
    picked?.boardPath !== selection.boardPath
  )
    return null;
  const { draftId, content, submissions } = current;
  const isSame = isSameElement(current, picked, selection);
  // An id is this element's only on the page it was picked in: on another
  // version the same place can hold a different element.
  const insertedId =
    picked.servedSha256 === selection.servedSha256
      ? current.insertedId
      : undefined;
  const anchor = withInsertedId(target.anchor, insertedId);
  const isSameComment =
    isSame &&
    sameCommentAnchor(current, { anchor, quotedText: target.quotedText });
  // Before all else: it may be saved already, with its answer lost. The same
  // comment is sent again under its key, and is not saved twice. Any other
  // would be a second one with these words, so it is asked about.
  if (submissions !== undefined)
    return isSameComment
      ? { draftId, content, insertedId, submissions, anchor }
      : null;
  if (current.elementLost !== undefined)
    return { draftId: crypto.randomUUID(), content };
  if (!isSame) return null;
  return isSameComment
    ? { draftId, content, insertedId, anchor }
    : { draftId, content, insertedId };
}

/** Where the text of the page being commented on comes from. */
interface BoardReader {
  readonly board: Pick<CanvasSelectionFrame, "adoptedText" | "source">;
  readonly registry: Pick<CanvasFrameRegistry, "parsedText">;
  readonly queryClient: QueryClient;
}

/**
 * The page's text, for a text selection. An element without an id needs it only
 * once its comment is saved, so the read and the parse just start here.
 */
async function readCommentDraftSource(
  epicId: string,
  selection: CanvasSelection,
  { board, registry, queryClient }: BoardReader,
): Promise<HtmlSource | null> {
  const read = async (): Promise<HtmlSource> =>
    registry.parsedText(
      selection.boardPath,
      await readBoardText(queryClient, selection, [board]),
    );
  if (selection.textRange !== null) return read();
  if (selection.element.tid === null && savesInBackground(epicId))
    void read()
      .then((source) => source.document)
      .catch(() => undefined);
  return null;
}

export async function openFrameCommentDraft(
  args: AnchoredDraftOwner &
    BoardReader & {
      readonly epicId: string;
      readonly artifactType: "html" | "canvas";
      readonly selection: CanvasSelection;
      readonly bridge: SandboxBridgeHost;
      readonly isCurrent: () => boolean;
    },
): Promise<string | null> {
  if (
    useAnchoredDraftStore.getState().byEpicId[args.epicId]?.submitting === true
  )
    return null;
  const holdsTurn = takeDraftTurn(args.epicId);
  const target = await literalCommentSelection(args.selection, args.bridge);
  if (!holdsTurn() || !args.isCurrent()) return null;
  if (target === null)
    return "You can't comment on this part of the page. Comment on the whole page instead.";
  const { selection, retargeted } = target;
  const locator = frameLocator(selection.element);
  const [described, servedSource] = await Promise.all([
    locator === null ? null : args.bridge.describeElement(locator),
    readCommentDraftSource(args.epicId, selection, args),
  ]);
  if (!holdsTurn() || !args.isCurrent()) return null;
  const anchor = commentAnchorForSelection(
    selection,
    described?.textSnapshot?.content ?? null,
    servedSource,
  );
  const store = useAnchoredDraftStore.getState();
  const current = store.byEpicId[args.epicId];
  const kept = keptFromDraft(current, selection, anchor);
  if (!yieldOpenDraft(args.epicId, kept !== null)) return null;
  store.setDraft(args.epicId, {
    tileId: args.tileId,
    commentCardId: args.commentCardId,
    artifactId: selection.artifactId,
    artifactType: args.artifactType,
    ...anchor,
    ...(kept ?? { draftId: crypto.randomUUID() }),
    selection,
    retargeted,
    // Beside what the reader pressed, not what the comment anchors to: a
    // script-built element is retargeted to a container that can span many
    // screens.
    rect: args.selection.textRange?.rects.at(0) ?? args.selection.element.box,
  });
  return null;
}
