import { useRef } from "react";
import { toHostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { EpicIndexSelection } from "@traycer/protocol/host/epic/index-questions";
import type { EpicIndexPosition } from "@traycer/protocol/host/epic/index-subscribe";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { useApplyCheckedArtifactDeletes } from "@/hooks/epic/use-apply-checked-artifact-deletes";
import { useDeletedArtifactsAvailable } from "@/hooks/epic/use-deleted-artifacts-available";
import {
  useEpicIndexCheckedDelete,
  type EpicIndexCheckedDeleteResult,
} from "@/hooks/epic/use-epic-index-checked-delete";
import {
  useEpicIndexSelectionSummary,
  type EpicIndexSelectionSummary,
  type EpicIndexSummarizedSubtree,
} from "@/hooks/epic/use-epic-index-selection-summary";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { displayTitle } from "@/lib/display-title";
import { describeTreeDeleteDisclosure } from "@/lib/epic-tree-cascade";
import {
  toastFromOwnerHostBatchWriteFailuresWithUnconfirmed,
  type OwnerHostBatchWriteOutcome,
} from "@/lib/owner-host-write-error-toast";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { useArtifactPinOn } from "@/stores/epics/artifact-index/use-artifact-pin";
import { sidebarBulkDeleteCopy } from "./sidebar-bulk-delete-copy";

export type SingleSelectedArtifact =
  | { readonly artifactId: string }
  | { readonly position: EpicIndexPosition };

export interface IndexedDeleteSelection {
  readonly selection: EpicIndexSelection;
  readonly selectedCount: number;
  readonly onlySelected: SingleSelectedArtifact | null;
}

const ARTIFACT_DELETE_COPY = sidebarBulkDeleteCopy([{ kind: "artifact" }]);

interface SubtreeOutcome {
  readonly subtree: EpicIndexSummarizedSubtree;
  readonly result: EpicIndexCheckedDeleteResult;
}

function reportBatch(
  settled: readonly SubtreeOutcome[],
  hostId: string,
): { readonly deleted: readonly string[]; readonly refresh: boolean } {
  let unconfirmed = 0;
  let refresh = false;
  const deleted: string[] = [];
  const definite: OwnerHostBatchWriteOutcome[] = [];
  for (const { subtree, result } of settled) {
    const { outcome } = result;
    if (outcome === "pending" || outcome === "notLive") {
      unconfirmed += subtree.selected;
      if (outcome === "pending") refresh = true;
      continue;
    }
    if (outcome === "deleted") deleted.push(subtree.artifactId);
    if (outcome === "changed") refresh = true;
    let error: OwnerHostBatchWriteOutcome["error"] = null;
    if (outcome === "refused") {
      error = result.error;
    } else if (outcome !== "deleted") {
      error = toHostRpcError(
        new Error("Deletion was refused."),
        "epic.index.deleteSubtree",
      );
    }
    definite.push({
      kind: "artifact",
      hostId,
      selectedRows: subtree.selected,
      error,
    });
  }
  toastFromOwnerHostBatchWriteFailuresWithUnconfirmed(
    definite,
    {
      beforeDispatch: 0,
      afterDispatch: unconfirmed,
      reportBySelectedRow: true,
    },
    ARTIFACT_DELETE_COPY,
  );
  return { deleted, refresh };
}

interface IndexedBulkDeleteDialogProps {
  readonly session: ArtifactIndexSession;
  readonly tabId: string;
  readonly snapshot: IndexedDeleteSelection;
  readonly returnFocusTo: HTMLElement;
  readonly readHeldTitle: (target: SingleSelectedArtifact) => string | null;
  readonly selectionIsCurrent: () => boolean;
  readonly onClose: () => void;
  readonly onDeletedSelection: () => void;
}

function useSelectedArtifactTitle(
  session: ArtifactIndexSession,
  selected: SingleSelectedArtifact | null,
  readHeldTitle: IndexedBulkDeleteDialogProps["readHeldTitle"],
): string | null {
  const heldTitle = selected === null ? null : readHeldTitle(selected);
  const pinId =
    selected !== null && "artifactId" in selected && heldTitle === null
      ? selected.artifactId
      : null;
  const pin = useArtifactPinOn(session, pinId, "row");
  if (heldTitle !== null) return `Delete "${heldTitle}"?`;
  switch (pin?.state) {
    case "live":
      return `Delete "${displayTitle(pin.row.artifact.title, pin.row.artifact.kind)}"?`;
    case "deleted":
    case "unknownId":
      return "Delete selected item?";
    default:
      return null;
  }
}

function useSelectionDeleteTitle(
  props: IndexedBulkDeleteDialogProps,
  summary: EpicIndexSelectionSummary | null,
): {
  readonly title: string;
  readonly titlePending: boolean;
  readonly selectedCount: number;
} {
  const { session, snapshot, readHeldTitle } = props;
  const selectedCount = summary?.selectedCount ?? snapshot.selectedCount;
  let selected: SingleSelectedArtifact | null = null;
  if (selectedCount === 1) {
    selected =
      summary === null
        ? snapshot.onlySelected
        : { artifactId: summary.subtrees[0].artifactId };
  }
  const title = useSelectedArtifactTitle(session, selected, readHeldTitle);
  if (title !== null) return { title, titlePending: false, selectedCount };
  if (selectedCount === 0 && snapshot.selectedCount === 1) {
    return {
      title: "Delete selected item?",
      titlePending: false,
      selectedCount,
    };
  }
  const noun = selectedCount === 1 ? "artifact" : "artifacts";
  return {
    title: `Delete ${selectedCount} selected ${noun}?`,
    titlePending: selectedCount === 1,
    selectedCount,
  };
}

export function IndexedBulkDeleteDialog(props: IndexedBulkDeleteDialogProps) {
  const { session, tabId, snapshot, onClose, onDeletedSelection } = props;
  const { result, refresh } = useEpicIndexSelectionSummary({
    session,
    client: useEpicSessionHostClient(),
    epicId: session.epicId,
    selection: snapshot.selection,
  });
  const restoreAvailable = useDeletedArtifactsAvailable(useEpicSessionHostId());
  const {
    deleteSubtrees,
    canDelete,
    requiresCurrentSelection,
    isPending: deleting,
  } = useEpicIndexCheckedDelete(session);
  const applyDeleted = useApplyCheckedArtifactDeletes(session.epicId, tabId);
  const working = useRef(false);
  const summary = result.kind === "answer" ? result.summary : null;
  const { title, titlePending, selectedCount } = useSelectionDeleteTitle(
    props,
    summary,
  );

  const confirm = async (): Promise<void> => {
    if (working.current || result.kind !== "answer" || titlePending) return;
    const { summary, authority } = result;
    if (summary.subtrees.length === 0) {
      onClose();
      return;
    }
    const action = deleteSubtrees(
      authority,
      summary.subtrees,
      props.selectionIsCurrent,
    );
    if (action === null) {
      if (requiresCurrentSelection && !props.selectionIsCurrent()) onClose();
      else refresh();
      return;
    }
    working.current = true;
    await action.results
      .then((results) => {
        if (!action.mayReport()) return;
        const outcomes = results.map((result, index) => ({
          subtree: summary.subtrees[index],
          result,
        }));
        const batch = reportBatch(outcomes, authority.hostId);
        if (action.isCurrent()) applyDeleted(batch.deleted);
        if (batch.refresh || !action.isCurrent()) {
          refresh();
          return;
        }
        if (batch.deleted.length === summary.subtrees.length)
          onDeletedSelection();
        onClose();
      })
      .finally(() => {
        working.current = false;
      });
  };

  const disclosure = describeTreeDeleteDisclosure({
    kind: "artifact",
    selectedCount,
    descendantsByKind: summary?.descendantsByKind ?? null,
    restoreAvailable,
  });
  return (
    <ConfirmDestructiveDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      returnFocusTo={props.returnFocusTo}
      title={title}
      description={disclosure.description}
      cascadeSummary={disclosure.cascadeSummary}
      cascadeNestedUnder={disclosure.cascadeNestedUnder}
      actionLabel="Delete"
      blockedReason={
        result.kind === "answer" &&
        canDelete &&
        !titlePending &&
        (!requiresCurrentSelection || props.selectionIsCurrent())
          ? null
          : ""
      }
      isPending={
        deleting ||
        result.kind === "pending" ||
        (result.kind === "answer" && titlePending)
      }
      dismissableWhilePending={!deleting}
      onConfirm={() => void confirm()}
    />
  );
}
