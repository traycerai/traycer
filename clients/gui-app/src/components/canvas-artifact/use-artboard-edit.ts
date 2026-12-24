import { useState } from "react";
import type { HostRpcRegistry } from "@traycer/protocol/host";
import type {
  ArtboardEdit,
  ArtboardElementLocator,
  EpicEditArtboardRequest,
  EpicEditArtboardResponse,
} from "@traycer/protocol/host/epic/artboard-edit";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { useQueryClient } from "@tanstack/react-query";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { hostWriteFailureOutcome } from "@/lib/host/host-write-outcome";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useEpicStore } from "@/hooks/use-epic-store";
import {
  editInBoardOrder,
  followInsertedIds,
  insertedText,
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
import type { LiveBoardRevisions } from "./live-board-revisions";
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import { useComputerNeededFor } from "@/hooks/host/use-computer-needed";

export interface CanvasEditVariables {
  readonly selection: CanvasSelection;
  readonly edit: ArtboardEdit;
}
interface CanvasEditContext {
  readonly hostId: string | null;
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
 * The one mutation behind every element edit, the id insert included, with
 * `computerNeeded` from {@link useCanvasEditComputerNeeded}. `mayBeSaved` tells
 * whether an edit that failed with `error` can be in the file all the same: it
 * left the app, and no answer came.
 *
 * An edit first waits, still pending, for the comments being saved into its
 * board. It waits outside the mutation's scope, which holds the whole
 * artifact's edits, so other boards are edited meanwhile. The mutation's own
 * `mutate` would skip that wait, so it is not handed out.
 *
 * A saved text is shown in the live pages of `revisions` before the next edit
 * goes out; null where there are none.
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
    CanvasEditVariables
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
    options: {
      scope: {
        id: `canvas-edit:${requesterHostId ?? ""}:${epicId}:${artifactId}`,
      },
      retry: false,
      onMutate: () => ({ hostId: client?.getActiveHostId() ?? null }),
      onSuccess: async (result, { selection: made, edit }, context) => {
        if (!result.ok || context.hostId !== client?.getActiveHostId()) return;
        if (result.tid !== null) noteSavedTid(result.tid);
        const selection = atNewestRevision(made);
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
        // Where the page cannot take it in, servedSha256 stays frozen until the
        // replacement frame supplies its revision; subsequent edits can resolve
        // via the acknowledged tid.
        if (revisions !== null && edit.kind === "set-text-node")
          await adoptSavedText(
            { revisions, queryClient },
            { selection, edit, saved: result },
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
  const mutateAsync = ({
    selection,
    edit,
  }: CanvasEditVariables): Promise<EpicEditArtboardResponse> => {
    setWaiting((count) => count + 1);
    return editInBoardOrder(
      selection,
      () => mutation.mutateAsync({ selection, edit }),
      (outcome) => {
        if (outcome.status === "rejected") return mayBeSaved(outcome.reason);
        const answer = outcome.value;
        return answer.ok
          ? answer.splices.length > 0 &&
              insertedText(selection, answer.sha256After) === null
          : MAY_BE_IN_FILE.has(answer.reason);
      },
    ).finally(() => setWaiting((count) => count - 1));
  };
  return {
    mutateAsync,
    isPending: waiting > 0 || mutation.isPending,
    computerNeeded,
    mayBeSaved,
  };
}
