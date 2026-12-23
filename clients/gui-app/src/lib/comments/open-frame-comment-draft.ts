import { frameLocator } from "@/components/canvas-artifact/canvas-structure-identity";
import { shallow } from "zustand/shallow";
import type { QueryClient } from "@tanstack/react-query";
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import { readCanvasBoardDocument } from "@/components/canvas-artifact/canvas-board-document";
import { canvasQueryKeys } from "@/lib/query-keys/canvas-query-keys";
import type { CanvasSelection } from "@/components/canvas-artifact/canvas-selection-store";
import type { SandboxBridgeHost } from "@/lib/sandbox/bridge-host";
import {
  commentAnchorForSelection,
  frameCommentScreenRect,
  literalCommentSelection,
} from "./frame-comment-anchor";
import {
  type AnchoredCommentDraft,
  type AnchoredDraftOwner,
  ownsAnchoredDraft,
  useAnchoredDraftStore,
  yieldOpenDraft,
} from "@/stores/comments/anchored-draft-store";

function matchesDraft(
  current: AnchoredCommentDraft | undefined,
  owner: AnchoredDraftOwner,
  selection: CanvasSelection,
): current is AnchoredCommentDraft {
  return (
    ownsAnchoredDraft(current, owner) &&
    current.artifactId === selection.artifactId &&
    current.selection !== null &&
    current.selection.boardPath === selection.boardPath &&
    current.selection.element.marker === selection.element.marker &&
    // The page may not show the id written for this comment yet.
    (current.selection.element.tid === selection.element.tid ||
      (current.insertedId !== undefined &&
        current.insertedId === selection.element.tid))
  );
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
 * What a new pick keeps of the reader's open comment. Asked to select again,
 * they get their text on whatever they pick; otherwise only the same element
 * keeps it.
 */
function keptFromDraft(
  current: AnchoredCommentDraft | undefined,
  owner: AnchoredDraftOwner,
  selection: CanvasSelection,
  target: Pick<AnchoredCommentDraft, "anchor" | "quotedText">,
):
  | (Pick<
      AnchoredCommentDraft,
      "draftId" | "content" | "submission" | "insertedId"
    > &
      Partial<Pick<AnchoredCommentDraft, "anchor">>)
  | null {
  if (
    ownsAnchoredDraft(current, owner) &&
    current.artifactId === selection.artifactId &&
    current.selectAgain === true
  )
    return { draftId: crypto.randomUUID(), content: current.content };
  if (!matchesDraft(current, owner, selection)) return null;
  const { draftId, content } = current;
  // An id is this element's only on the page it was picked in: on another
  // version the same place can hold a different element.
  const insertedId =
    current.selection?.servedSha256 === selection.servedSha256
      ? current.insertedId
      : undefined;
  // A comment already sent keeps its key and its element's id, or a later pick
  // or press saves it again.
  const anchor = withInsertedId(target.anchor, insertedId);
  return sameCommentAnchor(current, { anchor, quotedText: target.quotedText })
    ? { draftId, content, insertedId, submission: current.submission, anchor }
    : { draftId, content, insertedId };
}

async function readCommentDraftSource(
  selection: CanvasSelection,
  source: SandboxSource | null,
  queryClient: QueryClient,
): Promise<string | null> {
  if (selection.textRange === null) return null;
  if (
    source?.kind !== "artifact" ||
    source.manifest.files[source.entryPath]?.sha256 !== selection.servedSha256
  )
    throw new Error("The page changed. Select the text again.");
  const document = await queryClient.fetchQuery({
    queryKey: canvasQueryKeys.source(
      selection.artifactId,
      selection.boardPath,
      selection.servedSha256,
      source,
    ),
    staleTime: Infinity,
    retry: false,
    queryFn: ({ signal }) => readCanvasBoardDocument(source, signal),
  });
  return document.text;
}

export async function openFrameCommentDraft(
  args: AnchoredDraftOwner & {
    readonly epicId: string;
    readonly artifactType: "html" | "canvas";
    readonly selection: CanvasSelection;
    readonly bridge: SandboxBridgeHost;
    readonly frame: HTMLIFrameElement;
    readonly source: SandboxSource | null;
    readonly queryClient: QueryClient;
    readonly isCurrent: () => boolean;
  },
): Promise<string | null> {
  if (
    useAnchoredDraftStore.getState().byEpicId[args.epicId]?.submitting === true
  )
    return null;
  const target = await literalCommentSelection(args.selection, args.bridge);
  if (!args.isCurrent()) return null;
  if (target === null)
    return "This element has no container in the page. Comment on the whole page instead.";
  const { selection, retargeted } = target;
  const locator = frameLocator(selection.element);
  const [described, servedSource] = await Promise.all([
    locator === null ? null : args.bridge.describeElement(locator),
    readCommentDraftSource(selection, args.source, args.queryClient),
  ]);
  if (!args.isCurrent()) return null;
  const anchor = commentAnchorForSelection(
    selection,
    described?.textSnapshot?.content ?? null,
    servedSource,
  );
  const store = useAnchoredDraftStore.getState();
  const current = store.byEpicId[args.epicId];
  const kept = keptFromDraft(current, args, selection, anchor);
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
    rect: frameCommentScreenRect(
      args.frame,
      args.selection.textRange?.rects.at(0) ?? args.selection.element.box,
    ),
  });
  return null;
}
