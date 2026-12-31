import {
  useArtifactRowDelete,
  useArtifactRowDeletePending,
} from "@/hooks/epic/use-artifact-row-delete";
import type { LaneWriteBaseline } from "@/stores/epics/open-epic/runtime/epic-write-command";
import {
  useCallback,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { useEpicNestedFocusNavigation } from "@/hooks/epic/use-epic-nested-focus-navigation";
import { useEpicRenameArtifact } from "@/hooks/epic/use-epic-node-mutations";
import {
  artifactRenameRefused,
  useOpenedArtifact,
} from "@/hooks/epic/use-opened-artifact";
import { useRenameEditor } from "@/hooks/epic/use-rename-editor";
import { readWriteFieldBusy } from "@/hooks/epic/use-write-field-busy";
import { ExpiredEpicWriteOutcomeError } from "@/lib/local-epic-write-outcome";
import { useArtifactIndexDisplaySession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import {
  findOpenArtifactInTab,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";

/** An artifact row's inline rename and delete. */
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
  const renameArtifact = useEpicRenameArtifact(nodeId, true);
  const renameArtifactInTab = useEpicCanvasStore((s) => s.renameArtifactInTab);
  const epicHandle = useOpenEpicHandle();

  const indexSession = useArtifactIndexDisplaySession();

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

  const deletePending = useArtifactRowDeletePending(nodeId);
  const { remove } = useArtifactRowDelete({
    epicId,
    tabId,
    artifactId: nodeId,
    onDeleted: () => {
      const found = findOpenArtifactInTab(tabId, nodeId);
      if (found === null) return;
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
    },
  });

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
    performDelete: () => {
      if (canMutate) remove();
    },
    deletePending,
    renameBusy: renameArtifact.isPending,
  };
}
