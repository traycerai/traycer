import { useEffect, useEffectEvent, useRef, useState } from "react";
import { shallow } from "zustand/shallow";
import type { LaneArtifactIdentity } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { toHostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  epicIndexSelectionPositionKey,
  type EpicIndexSelection,
} from "@traycer/protocol/host/epic/index-questions";
import {
  EPIC_INDEX_MAX_PIN_ANSWERS_PER_FRAME,
  type EpicIndexPosition,
} from "@traycer/protocol/host/epic/index-subscribe";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { useApplyCheckedArtifactDeletes } from "@/hooks/epic/use-apply-checked-artifact-deletes";
import { useConfirmedArtifactRow } from "@/hooks/epic/use-confirmed-artifact-row";
import { useDeletedArtifactsAvailable } from "@/hooks/epic/use-deleted-artifacts-available";
import {
  useEpicIndexCheckedDelete,
  type EpicIndexCheckedDeleteResult,
} from "@/hooks/epic/use-epic-index-checked-delete";
import {
  epicIndexConfirmationOf,
  useEpicIndexConfirmation,
} from "@/hooks/epic/use-epic-index-question";
import {
  useEpicIndexSelectionSummary,
  type EpicIndexSelectionSummary,
  type EpicIndexSummarizedSubtree,
} from "@/hooks/epic/use-epic-index-selection-summary";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { displayTitle } from "@/lib/display-title";
import {
  describeTreeDeleteDisclosure,
  type ArtifactDescendantCounts,
} from "@/lib/epic-tree-cascade";
import { mapWithConcurrency } from "@/lib/map-with-concurrency";
import {
  toastFromOwnerHostBatchWriteFailuresWithUnconfirmed,
  type OwnerHostBatchWriteOutcome,
} from "@/lib/owner-host-write-error-toast";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { useArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { isHeldRangeCurrent } from "@/stores/epics/artifact-index/artifact-index-store";
import { sameLaneIdentity } from "@/stores/epics/open-epic/runtime/epic-write-command";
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

/**
 * Says how the batch went. A root a checked delete finds already gone is
 * neither deleted by it nor in doubt, so the notice leaves it out.
 */
function reportBatch(
  settled: readonly SubtreeOutcome[],
  hostId: string,
  checked: boolean,
): {
  readonly deleted: readonly string[];
  readonly alreadyGone: readonly string[];
  readonly refresh: boolean;
} {
  let unconfirmed = 0;
  let refresh = false;
  const deleted: string[] = [];
  const alreadyGone: string[] = [];
  const definite: OwnerHostBatchWriteOutcome[] = [];
  for (const { subtree, result } of settled) {
    const { outcome } = result;
    if (outcome === "notLive" && checked) {
      alreadyGone.push(subtree.artifactId);
      continue;
    }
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
  return { deleted, alreadyGone, refresh };
}

interface IndexedBulkDeleteDialogProps {
  readonly session: ArtifactIndexSession;
  readonly tabId: string;
  readonly snapshot: IndexedDeleteSelection;
  /** What the sidebar has selected now. */
  readonly currentSelection: EpicIndexSelection;
  readonly returnFocusTo: HTMLElement;
  readonly readHeldTitle: (target: SingleSelectedArtifact) => string | null;
  readonly selectionIsCurrent: () => boolean;
  readonly onClose: () => void;
  readonly onDeletedSelection: () => void;
  /** Roots proven gone or replaced. The rest of the selection stands. */
  readonly onRootsEnded: (ended: ReadonlySet<string>) => void;
}

interface PickedRoot {
  readonly artifactId: string;
  readonly identity: LaneArtifactIdentity;
}

/** What the rows picked one by one were when Delete was pressed. */
function pickedRootsAtOpen(
  session: ArtifactIndexSession,
  include: readonly string[],
): ReadonlyMap<string, LaneArtifactIdentity> {
  const wanted = new Set(include);
  const picked = new Map<string, LaneArtifactIdentity>();
  if (wanted.size === 0) return picked;
  for (const level of Object.values(session.store.getState().levels)) {
    for (const range of level.ranges) {
      const current = isHeldRangeCurrent(level, range);
      for (const row of range.rows) {
        if (row.row !== "artifact" || !wanted.has(row.artifact.id)) continue;
        if (current || !picked.has(row.artifact.id))
          picked.set(row.artifact.id, row.artifact);
      }
    }
  }
  return picked;
}

/**
 * The picked roots that ended: the ones the summary found no live artifact
 * at, and any whose row is gone or has another kind or creation time. A root
 * the summary leaves out because another selected one covers it is still
 * live. Asked after the summary, so a row replaced before that read is found.
 * `null` when the index stopped answering first.
 */
async function endedRoots(
  session: ArtifactIndexSession,
  picked: readonly PickedRoot[],
  notLive: readonly string[],
  signal: AbortSignal,
): Promise<ReadonlySet<string> | null> {
  const ended = new Set(notLive);
  const asked = picked.filter((root) => !ended.has(root.artifactId));
  const answers = await mapWithConcurrency(
    asked,
    EPIC_INDEX_MAX_PIN_ANSWERS_PER_FRAME,
    ({ artifactId }) => session.awaitPinAnswer(artifactId, "row", signal),
  );
  for (const [index, answer] of answers.entries()) {
    if (answer.state === "cancelled") return null;
    const { artifactId, identity } = asked[index];
    if (
      answer.state !== "live" ||
      !sameLaneIdentity(identity, answer.row.artifact)
    )
      ended.add(artifactId);
  }
  return ended;
}

/**
 * The selection without the roots in `gone`. A level selected whole names no
 * root: its rows are whichever are live when it is read.
 */
function withoutRoots(
  selection: EpicIndexSelection,
  gone: ReadonlySet<string>,
): EpicIndexSelection {
  const include = selection.include.filter((id) => !gone.has(id));
  return include.length === selection.include.length
    ? selection
    : { ...selection, include };
}

/**
 * What the sidebar still has selected of `asked`. A pick or a level can leave
 * its selection while the dialog is open, and does not rejoin by coming back.
 * What a level leaves out is the sidebar's to say: a row that ended is left
 * out no more, and comes back selected with its level.
 */
function stillSelected(
  asked: EpicIndexSelection,
  current: EpicIndexSelection,
): EpicIndexSelection {
  const levels = new Set(current.positions.map(epicIndexSelectionPositionKey));
  const picks = new Set(current.include);
  const positions = asked.positions.filter((position) =>
    levels.has(epicIndexSelectionPositionKey(position)),
  );
  const include = asked.include.filter((id) => picks.has(id));
  const { exclude } = current;
  return positions.length === asked.positions.length &&
    include.length === asked.include.length &&
    shallow(exclude, asked.exclude)
    ? asked
    : { positions, include, exclude };
}

/**
 * The selection the dialog reads: the one the press asked for, and in each
 * later opening what the sidebar still has selected of it.
 */
function useAskedSelection(
  props: IndexedBulkDeleteDialogProps,
  openedUnder: string | null,
  readAgain: boolean,
) {
  const [selection, setSelection] = useState(props.snapshot.selection);
  const confirmation = useEpicIndexConfirmation(props.session);
  const laterOpening =
    readAgain || (confirmation !== null && confirmation !== openedUnder);
  const left = laterOpening
    ? stillSelected(selection, props.currentSelection)
    : selection;
  if (left !== selection) setSelection(left);
  return [selection, setSelection] as const;
}

function selectionOpeningIsEmpty(
  selection: EpicIndexSelection,
  reopened: boolean,
  summary: EpicIndexSelectionSummary | null,
): boolean {
  return (
    (selection.include.length === 0 && selection.positions.length === 0) ||
    (reopened && summary?.subtrees.length === 0)
  );
}

/**
 * The selection's summary for one opening of the dialog. The first is the
 * one the press asked for. Each later one, after the index was held or a
 * delete asked for a new read, stands for a fresh opening: the roots picked
 * by ID are matched with what they were at the press, the ones that ended
 * leave the selection for good, and the dialog closes when none is left.
 */
function useSelectionOpening(props: IndexedBulkDeleteDialogProps) {
  const { session, snapshot, onClose, onRootsEnded } = props;
  const [opening] = useState(() => ({
    confirmation: epicIndexConfirmationOf(session),
    picked: pickedRootsAtOpen(session, snapshot.selection.include),
  }));
  const [readAgain, setReadAgain] = useState(false);
  const [selection, setSelection] = useAskedSelection(
    props,
    opening.confirmation,
    readAgain,
  );
  const [checked, setChecked] = useState<EpicIndexSelectionSummary | null>(
    null,
  );
  const { result, refresh } = useEpicIndexSelectionSummary({
    session,
    client: useEpicSessionHostClient(),
    epicId: session.epicId,
    selection,
  });
  const answer = result.kind === "answer" ? result : null;
  const reopened =
    readAgain ||
    (answer !== null && answer.authority.confirmation !== opening.confirmation);
  const summary = answer?.summary ?? null;
  const { include } = selection;
  const empty = selectionOpeningIsEmpty(selection, reopened, summary);
  const { picked } = opening;
  const mustCheck =
    reopened &&
    !empty &&
    summary !== null &&
    (summary.notLive.length > 0 || include.some((id) => picked.has(id)));
  const unchecked = mustCheck && summary !== checked ? summary : null;

  const dropEnded = useEffectEvent(
    (of: EpicIndexSelectionSummary, ended: ReadonlySet<string>) => {
      const left = withoutRoots(selection, ended);
      if (left === selection) {
        setChecked(of);
        return;
      }
      setSelection(left);
      onRootsEnded(ended);
    },
  );
  useEffect(() => {
    if (unchecked === null) return undefined;
    const controller = new AbortController();
    const { signal } = controller;
    const roots = include.flatMap((artifactId) => {
      const identity = picked.get(artifactId);
      return identity === undefined ? [] : [{ artifactId, identity }];
    });
    void endedRoots(session, roots, unchecked.notLive, signal).then((ended) => {
      if (ended !== null && !signal.aborted) dropEnded(unchecked, ended);
    });
    return () => controller.abort();
  }, [include, picked, session, unchecked]);
  const reportNotLive = useEffectEvent(onRootsEnded);
  useEffect(() => {
    if (summary !== null && summary.notLive.length > 0)
      reportNotLive(new Set(summary.notLive));
  }, [summary]);
  const closeEmpty = useEffectEvent(onClose);
  useEffect(() => {
    if (empty) closeEmpty();
  }, [empty]);

  return {
    /** The read to confirm from, `null` until it is complete and checked. */
    answer: unchecked === null && !empty ? answer : null,
    unavailable: result.kind === "unavailable",
    reopened,
    /** Reads again without the roots in `gone`. */
    refresh: (gone: ReadonlySet<string>) => {
      setReadAgain(true);
      setSelection((previous) => withoutRoots(previous, gone));
      refresh();
    },
  };
}

function useSelectedArtifactTitle(
  session: ArtifactIndexSession,
  selected: SingleSelectedArtifact | null,
  readHeldTitle: IndexedBulkDeleteDialogProps["readHeldTitle"],
  reopened: boolean,
): string | null {
  // The held row can trail the index that has just stood again.
  const heldTitle =
    selected === null || reopened ? null : readHeldTitle(selected);
  const pinId =
    selected !== null && "artifactId" in selected && heldTitle === null
      ? selected.artifactId
      : null;
  const { pin, confirmed } = useConfirmedArtifactRow(session, pinId);
  if (heldTitle !== null) return `Delete "${heldTitle}"?`;
  if (!confirmed) return null;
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
  reopened: boolean,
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
  const title = useSelectedArtifactTitle(
    session,
    selected,
    readHeldTitle,
    reopened,
  );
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

interface DrawnQuestion {
  readonly title: string;
  readonly selectedCount: number;
  readonly descendantsByKind: ArtifactDescendantCounts | null;
}

/** What the dialog asks. While the index is held, the last it asked. */
function useDrawnQuestion(
  question: DrawnQuestion,
  standing: boolean,
): DrawnQuestion {
  const [drawn, setDrawn] = useState(question);
  if (!standing) return drawn;
  if (
    drawn.title !== question.title ||
    drawn.selectedCount !== question.selectedCount ||
    drawn.descendantsByKind !== question.descendantsByKind
  )
    setDrawn(question);
  return question;
}

export function IndexedBulkDeleteDialog(props: IndexedBulkDeleteDialogProps) {
  const { session, tabId, onClose, onDeletedSelection } = props;
  const active = useArtifactIndexSession() === session;
  const standing = useEpicIndexConfirmation(session) !== null && active;
  const { answer, unavailable, reopened, refresh } = useSelectionOpening(props);
  const restoreAvailable = useDeletedArtifactsAvailable(useEpicSessionHostId());
  const {
    deleteSubtrees,
    canDelete,
    requiresCurrentSelection,
    isPending: deleting,
  } = useEpicIndexCheckedDelete(session);
  const applyDeleted = useApplyCheckedArtifactDeletes(session.epicId, tabId);
  const working = useRef(false);
  const summary = answer?.summary ?? null;
  const { title, titlePending, selectedCount } = useSelectionDeleteTitle(
    props,
    summary,
    reopened,
  );
  const drawn = useDrawnQuestion(
    {
      title,
      selectedCount,
      descendantsByKind: summary?.descendantsByKind ?? null,
    },
    standing,
  );

  const confirm = async (): Promise<void> => {
    if (
      working.current ||
      !standing ||
      !canDelete ||
      answer === null ||
      titlePending
    )
      return;
    const { summary, authority } = answer;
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
      else refresh(new Set());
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
        const batch = reportBatch(outcomes, authority.hostId, action.checked);
        const { deleted, alreadyGone } = batch;
        if (action.isCurrent()) {
          applyDeleted(deleted);
          if (alreadyGone.length > 0) props.onRootsEnded(new Set(alreadyGone));
        }
        if (batch.refresh || !action.isCurrent()) {
          refresh(new Set([...deleted, ...alreadyGone]));
          return;
        }
        if (deleted.length === summary.subtrees.length) onDeletedSelection();
        onClose();
      })
      .finally(() => {
        working.current = false;
      });
  };

  const disclosure = describeTreeDeleteDisclosure({
    kind: "artifact",
    selectedCount: drawn.selectedCount,
    descendantsByKind: drawn.descendantsByKind,
    restoreAvailable,
  });
  return (
    <ConfirmDestructiveDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      returnFocusTo={props.returnFocusTo}
      title={drawn.title}
      description={disclosure.description}
      cascadeSummary={disclosure.cascadeSummary}
      cascadeNestedUnder={disclosure.cascadeNestedUnder}
      actionLabel="Delete"
      blockedReason={
        standing &&
        answer !== null &&
        canDelete &&
        !titlePending &&
        (!requiresCurrentSelection || props.selectionIsCurrent())
          ? null
          : ""
      }
      isPending={
        deleting ||
        (answer === null && !unavailable) ||
        (answer !== null && titlePending)
      }
      dismissableWhilePending={!deleting}
      onConfirm={() => void confirm()}
    />
  );
}
