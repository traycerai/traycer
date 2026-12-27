import type { LaneWriteBaseline } from "@/stores/epics/open-epic/runtime/epic-write-command";
import { projectionHasCurrentArtifactMembership } from "@/lib/registries/artifact-index-seam";
import {
  useCallback,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { useEpicNestedFocusNavigation } from "@/hooks/epic/use-epic-nested-focus-navigation";
import {
  useEpicDeleteArtifact,
  useEpicRenameArtifact,
} from "@/hooks/epic/use-epic-node-mutations";
import {
  artifactRenameRefused,
  useOpenedArtifact,
} from "@/hooks/epic/use-opened-artifact";
import { useRenameEditor } from "@/hooks/epic/use-rename-editor";
import { readWriteFieldBusy } from "@/hooks/epic/use-write-field-busy";
import { useEpicStore } from "@/hooks/use-epic-store";
import { ExpiredEpicWriteOutcomeError } from "@/lib/local-epic-write-outcome";
import {
  useArtifactIndexDisplaySession,
  useArtifactIndexSession,
} from "@/stores/epics/artifact-index/artifact-index-session-context";
import {
  findOpenArtifactInTab,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { artifactSubtreeIds } from "@/stores/epics/open-epic/artifact-record";
import { captureDeleteConfirmation } from "@/stores/epics/open-epic/runtime/epic-write-adoption-baseline";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

/** An artifact row's inline rename and its confirmed delete. */
export interface ArtifactRenameDelete {
  readonly isRenaming: boolean;
  /** A rename is out, and the editor opens again if it is refused. */
  readonly renameSent: boolean;
  readonly renameValue: string;
  /** Read-only while the index is held. */
  readonly renameHeld: boolean;
  readonly setRenameValue: (value: string) => void;
  readonly renameInputRef: RefObject<HTMLInputElement | null>;
  readonly startRename: () => void;
  readonly commitRename: () => void;
  readonly handleRenameKeyDown: (
    event: KeyboardEvent<HTMLInputElement>,
  ) => void;
  readonly performDelete: () => void;
  readonly confirmDelete: () => void;
  readonly confirmDeleteOpen: boolean;
  /** First-open latch: see the note beside `deleteDialogEverOpened`. */
  readonly renderDeleteDialog: boolean;
  readonly changeConfirmDeleteOpen: (open: boolean) => void;
  readonly deletePending: boolean;
  /** A rename of this artifact is in flight: the menu's Rename waits for it. */
  readonly renameBusy: boolean;
}

export function useArtifactRenameDelete(args: {
  readonly epicId: string;
  readonly tabId: string;
  readonly nodeId: string;
  readonly nodeName: string;
  readonly canMutate: boolean;
  readonly rowBaseline?: LaneWriteBaseline;
}): ArtifactRenameDelete {
  const { epicId, tabId, nodeId, nodeName, canMutate, rowBaseline } = args;
  const navigateNested = useEpicNestedFocusNavigation();
  const prepareCloseCanvasTabFocusTarget = useEpicCanvasStore(
    (s) => s.prepareCloseCanvasTabFocusTarget,
  );
  const markArtifactSelfDeleted = useEpicCanvasStore(
    (s) => s.markArtifactSelfDeleted,
  );
  const unmarkArtifactSelfDeleted = useEpicCanvasStore(
    (s) => s.unmarkArtifactSelfDeleted,
  );
  const deleteArtifact = useEpicDeleteArtifact(nodeId);
  const renameArtifact = useEpicRenameArtifact(nodeId, true);
  const renameArtifactInTab = useEpicCanvasStore((s) => s.renameArtifactInTab);
  const epicHandle = useOpenEpicHandle();

  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const indexSession = useArtifactIndexDisplaySession();
  // The index dialog owns the checked delete. This hook owns the tree write.
  const deleteBlocked = useArtifactIndexSession() !== null;
  // The artifacts the person confirmed the delete against, read only while
  // the dialog is open.
  const confirmedArtifacts = useEpicStore((state: OpenEpicState) =>
    confirmDeleteOpen && !deleteBlocked ? state.artifacts : null,
  );

  const {
    isOpen: isRenaming,
    isSent: renameSent,
    setOpen: setRenaming,
    send: sendRename,
  } = useRenameEditor();
  const [renameValue, setRenameValue] = useState("");
  const renameInputRef = useRef<HTMLInputElement>(null);
  const stopRenaming = useCallback(() => setRenaming(false), [setRenaming]);
  const { writable: renameWritable, openedOn } = useOpenedArtifact({
    session: indexSession,
    nodeId,
    fromRow: true,
    rowBaseline,
    open: isRenaming || renameSent,
    onEnded: stopRenaming,
  });
  // The write queue takes a whole-list rename whatever the connection.
  const renameHeld = indexSession !== null && !canMutate;

  // Mount the delete dialog on FIRST open and keep it mounted thereafter,
  // rather than rendering it for every row unconditionally.
  //
  // Radix already keeps the dialog CONTENT unmounted while closed, but
  // `ConfirmDestructiveDialog` itself still ran on every row render - forty
  // rows' worth, during bursts nobody clicked, and ~105ms of self time in the
  // burst profile. The latch is what makes gating safe: unmounting the moment
  // `open` goes false would tear the dialog out from under Radix's exit
  // transition. Rows never asked to delete anything - all of them, during a
  // burst or a cold open - never pay for it.
  const [deleteDialogEverOpened, setDeleteDialogEverOpened] = useState(false);
  const changeConfirmDeleteOpen = useCallback((open: boolean) => {
    if (open) setDeleteDialogEverOpened(true);
    setConfirmDeleteOpen(open);
  }, []);
  const deletePending = deleteArtifact.isPending;

  const startRename = useCallback(() => {
    if (
      !canMutate ||
      readWriteFieldBusy(epicHandle, "rename", nodeId) ||
      artifactRenameRefused(indexSession, nodeId, rowBaseline?.identity ?? null)
    )
      return;
    setRenameValue(nodeName);
    setRenaming(true);
    setTimeout(() => {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    }, 0);
  }, [
    canMutate,
    epicHandle,
    indexSession,
    nodeId,
    nodeName,
    rowBaseline,
    setRenaming,
  ]);

  const commitRename = useCallback(() => {
    if (
      renameHeld ||
      !renameWritable ||
      readWriteFieldBusy(epicHandle, "rename", nodeId)
    )
      return;
    const trimmed = renameValue.trim();
    if (trimmed.length === 0 || trimmed === nodeName) {
      setRenaming(false);
      return;
    }
    // Settle the editor on COMMIT, not on the ack. The overlay stamped below
    // IS the feedback, and `useInlineRename` — the shared state machine both
    // tab strips rename through — already calls `setIsEditing(false)` before
    // its `onCommit`. Holding the input open for the round trip made this row
    // the one surface where a rename did not feel instant: every other surface
    // bound to the node repainted from the overlay while the row the cursor
    // was in sat there for the whole RPC (~1.2 s against a local host, and
    // unbounded against a slow one).
    //
    // Failure is not silent: the mutation hook toasts (`Couldn't rename
    // artifact.`) and `retire("failed")` rolls the overlay back to the old
    // title. The editor then opens again on the draft, and is NOT focused:
    // that would steal focus seconds later, wherever the user had moved on
    // to. A write that may have applied is not a refusal and opens nothing.
    const settled = sendRename(renameValue);
    // The command queue owns the optimistic overlay and its terminal record.
    void renameArtifact
      .mutateAsync({ epicId, artifactId: nodeId, title: trimmed, openedOn })
      .then(
        (result) => {
          if (result.updated) renameArtifactInTab(tabId, nodeId, trimmed, null);
          settled(!result.updated);
        },
        (error: unknown) =>
          settled(!(error instanceof ExpiredEpicWriteOutcomeError)),
      );
  }, [
    epicHandle,
    epicId,
    nodeName,
    nodeId,
    openedOn,
    renameArtifactInTab,
    renameArtifact,
    renameHeld,
    renameValue,
    renameWritable,
    sendRename,
    setRenaming,
    tabId,
  ]);

  const handleRenameKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key === "Enter") {
        event.preventDefault();
        commitRename();
      } else if (event.key === "Escape") {
        event.preventDefault();
        setRenaming(false);
      }
    },
    [commitRename, setRenaming],
  );

  const performDelete = () => {
    if (!canMutate) return;
    changeConfirmDeleteOpen(true);
  };

  const confirmDelete = () => {
    // The confirm button is disabled then; a keyboard submit is not the button.
    if (
      deleteBlocked ||
      !projectionHasCurrentArtifactMembership(epicHandle.store.getState())
    )
      return;
    const selfDeletedIds = artifactSubtreeIds(
      confirmedArtifacts ?? epicHandle.store.getState().artifacts,
      nodeId,
    );
    selfDeletedIds.forEach((id) => {
      markArtifactSelfDeleted(id);
    });
    const handleDeleteSuccess = () => {
      changeConfirmDeleteOpen(false);
      const found = findOpenArtifactInTab(tabId, nodeId);
      if (found !== null) {
        navigateNested(
          epicId,
          tabId,
          () =>
            prepareCloseCanvasTabFocusTarget(
              tabId,
              found.paneId,
              found.instanceId,
            ),
          "user",
        );
      }
    };
    const handleDeleteError = () => {
      selfDeletedIds.forEach((id) => {
        unmarkArtifactSelfDeleted(id);
      });
    };
    deleteArtifact.mutate(
      {
        epicId,
        artifactId: nodeId,
        ...captureDeleteConfirmation({
          taskId: epicId,
          artifactId: nodeId,
          artifacts: confirmedArtifacts,
        }),
      },
      { onSuccess: handleDeleteSuccess, onError: handleDeleteError },
    );
  };

  return {
    isRenaming,
    renameSent,
    renameValue,
    renameHeld,
    setRenameValue,
    renameInputRef,
    startRename,
    commitRename,
    handleRenameKeyDown,
    performDelete,
    confirmDelete,
    confirmDeleteOpen,
    renderDeleteDialog: confirmDeleteOpen || deleteDialogEverOpened,
    changeConfirmDeleteOpen,
    deletePending,
    renameBusy: renameArtifact.isPending,
  };
}
