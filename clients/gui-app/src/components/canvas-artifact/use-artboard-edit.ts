import { useState } from "react";
import type { HostRpcRegistry } from "@traycer/protocol/host";
import type {
  ArtboardEdit,
  ArtboardElementLocator,
  EpicEditArtboardRequest,
  EpicEditArtboardResponse,
} from "@traycer/protocol/host/epic/artboard-edit";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import { useQueryClient } from "@tanstack/react-query";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { hostWriteFailureOutcome } from "@/lib/host/host-write-outcome";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useEpicStore } from "@/hooks/use-epic-store";
import {
  editInBoardOrder,
  followInsertedIds,
  hasInsertedText,
  noteSavedTid,
  savedTid,
} from "@/lib/comments/board-file-order";
import {
  sameCanvasElement,
  useCanvasSelectionStore,
  type CanvasSelection,
} from "./canvas-selection-store";
import { adoptSavedText } from "./adopt-saved-text";
import { MAY_BE_IN_FILE } from "./artboard-edit-refusals";
import type { CanvasSelectionFrame } from "./canvas-frame-registry";
import { adoptInsertedId } from "./insert-id-in-place";
import type { LiveBoardRevisions } from "./live-board-revisions";
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import { useComputerNeededFor } from "@/hooks/host/use-computer-needed";

export interface CanvasEditVariables {
  readonly selection: CanvasSelection;
  readonly edit: ArtboardEdit;
}
interface SentCanvasEdit extends CanvasEditVariables {
  /** Asked again right before the edit leaves, for one nobody pressed for. */
  readonly maySend: (() => boolean) | null;
}
interface CanvasEditContext {
  readonly hostId: string | null;
  /** The board as it was when the edit was asked for. */
  readonly pressed: CanvasSelectionFrame | null;
}
/** The selection in the file as this app last wrote it. */
function atNewestRevision(selection: CanvasSelection): CanvasSelection {
  return followInsertedIds(selection, null) ?? selection;
}
function canReuseSelection(
  current: CanvasSelection | null,
  selection: CanvasSelection,
): current is CanvasSelection {
  return (
    current !== null &&
    current.artifactId === selection.artifactId &&
    current.boardPath === selection.boardPath &&
    sameCanvasElement(current.element, selection.element) &&
    (current.servedSha256 === selection.servedSha256 ||
      (selection.element.tid !== null &&
        current.element.tid === selection.element.tid))
  );
}
/**
 * Whether the peer serving the task cannot take an element edit, so the edit
 * surfaces draw disabled and send nothing. The routing table decides it.
 */
export function useCanvasEditComputerNeeded(): boolean {
  return useComputerNeededFor(
    useRequesterHostId(useEpicSessionHostClient()),
    "epic.editArtboard",
  );
}

/**
 * All element edits, including id insertion, stay pending while waiting for
 * their board's comments outside the artifact scope. Other boards can edit.
 * Raw mutate would skip that wait. Try to apply saved text and ids to live
 * pages before sending the next edit. mayBeSaved flags a sent edit that may have
 * reached the file despite a missing reply.
 */
export function useArtboardEdit(
  artifactId: string,
  revisions: LiveBoardRevisions | null,
) {
  const client = useEpicSessionHostClient();
  const queryClient = useQueryClient();
  const epicId = useEpicStore((state) => state.epicId);
  const requesterHostId = useRequesterHostId(client);
  const computerNeeded = useComputerNeededFor(
    requesterHostId,
    "epic.editArtboard",
  );
  const mutation = useHostMutation<
    HostRpcRegistry,
    "epic.editArtboard",
    CanvasEditContext,
    SentCanvasEdit
  >({
    client,
    method: "epic.editArtboard",
    mapVariables: ({ selection: made, edit }): EpicEditArtboardRequest => {
      if (made.artifactId !== artifactId)
        throw new Error("Select an element to edit.");
      // Asked only now: the edits it waited for have changed the file.
      const selection = atNewestRevision(made);
      const current = useCanvasSelectionStore.getState().selection;
      // A previous queued edit may have inserted its tid. Reuse that identity,
      // but never borrow a new selection's offset or its served revision.
      // An id only the live page has finds nothing in the file.
      const tid = savedTid(
        selection.element.tid ??
          (canReuseSelection(current, selection) ? current.element.tid : null),
      );
      let locator: ArtboardElementLocator | null = null;
      if (tid !== null) locator = { kind: "tid", tid };
      else if (selection.element.marker !== null)
        locator = {
          kind: "position",
          startTagOffset: selection.element.marker,
          tagName: selection.element.tagName,
        };
      if (locator === null)
        throw new Error(
          "This element has no editable source. Ask the agent to change it.",
        );
      return {
        epicId,
        artifactId,
        boardPath: selection.boardPath,
        servedSha256: selection.servedSha256,
        locator,
        fallbackTid: tid,
        edit,
      };
    },
    dispatchSignalFor: ({ maySend }) =>
      maySend === null
        ? undefined
        : guardHostDispatch(new AbortController().signal, maySend),
    options: {
      scope: {
        id: `canvas-edit:${requesterHostId ?? ""}:${epicId}:${artifactId}`,
      },
      retry: false,
      onMutate: ({ selection }) => ({
        hostId: client?.getActiveHostId() ?? null,
        pressed: revisions?.registry.get(selection.boardPath) ?? null,
      }),
      onSuccess: async (
        result,
        { selection: made, edit, maySend },
        context,
      ) => {
        if (context.hostId !== client?.getActiveHostId()) return;
        if (result.ok && result.tid !== null) noteSavedTid(result.tid);
        const selection = atNewestRevision(made);
        if (!result.ok) {
          // A person is told of a refused edit. This one goes unnoticed.
          if (maySend !== null && result.reason === "stale")
            revisions?.fileIsNotAt(selection, selection.servedSha256);
          return;
        }
        const state = useCanvasSelectionStore.getState();
        if (
          result.tid !== null &&
          canReuseSelection(state.selection, selection)
        )
          state.updateTid(
            artifactId,
            selection.boardPath,
            selection.element.marker,
            result.tid,
          );
        // Taken in before the next edit is sent, which goes by the file this one
        // left. Where the page cannot take it in, servedSha256 stays frozen until
        // the replacement frame supplies its revision; subsequent edits can
        // resolve via the acknowledged tid.
        if (revisions !== null && edit.kind === "set-text-node")
          await adoptSavedText(
            { revisions, queryClient },
            { selection, edit, saved: result },
          );
        if (
          revisions !== null &&
          context.pressed !== null &&
          edit.kind === "insert-tid-only"
        )
          await adoptInsertedId(
            { revisions, queryClient },
            { selection, pressed: context.pressed, answer: result },
          );
      },
      // Errors and normal refusals are shown beside the text field.
    },
  });
  const mayBeSaved = (error: unknown): boolean =>
    error instanceof HostRpcError &&
    hostWriteFailureOutcome(error, client?.getActiveHostId() ?? null) ===
      "unknown";
  const [waiting, setWaiting] = useState(0);
  const sendEdit = ({
    selection,
    edit,
    maySend,
  }: SentCanvasEdit): Promise<EpicEditArtboardResponse> => {
    setWaiting((count) => count + 1);
    const send = () => mutation.mutateAsync({ selection, edit, maySend });
    return editInBoardOrder(
      selection,
      revisions !== null && edit.kind === "insert-tid-only"
        ? () => revisions.keepDuring(selection.boardPath, send)
        : send,
      (outcome) => {
        if (outcome.status === "rejected") return mayBeSaved(outcome.reason);
        const answer = outcome.value;
        return answer.ok
          ? answer.splices.length > 0 &&
              !hasInsertedText(selection, answer.sha256After)
          : MAY_BE_IN_FILE.has(answer.reason);
      },
    ).finally(() => setWaiting((count) => count - 1));
  };
  return {
    mutateAsync: (variables: CanvasEditVariables) =>
      sendEdit({ ...variables, maySend: null }),
    /** The edit leaves only if `maySend` holds once its turn has come. */
    mutateAsyncWhile: (
      variables: CanvasEditVariables,
      maySend: () => boolean,
    ) => sendEdit({ ...variables, maySend }),
    isPending: waiting > 0 || mutation.isPending,
    computerNeeded,
    mayBeSaved,
  };
}
