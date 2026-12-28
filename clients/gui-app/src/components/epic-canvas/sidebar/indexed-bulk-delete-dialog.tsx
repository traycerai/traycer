import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { shallow } from "zustand/shallow";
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
import { beginArtifactDeletionCards } from "@/lib/artifacts/own-artifact-deletion-cards";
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
import {
  answerRefusesDelete,
  knownDeleteRows,
  useRefusedDeletes,
} from "@/hooks/epic/use-index-delete-refusal";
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
import { readArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";
import {
  indexedDeleteBlockedReason,
  sidebarBulkDeleteCopy,
  UNTITLED_DELETE_TITLE,
} from "./sidebar-bulk-delete-copy";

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
    // A late confirmation settles the notice only. Never act on a replacement row.
    if (outcome === "acknowledged") continue;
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
    unconfirmed > 0 ? definite.filter((row) => row.error !== null) : definite,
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
  /** Roots proven gone, moved or replaced. The rest of the selection stands. */
  readonly onRootsEnded: (ended: ReadonlySet<string>) => void;
  /** Roots this dialog deleted, each with its whole subtree. */
  readonly onRootsDeleted: (roots: ReadonlySet<string>) => void;
}

/**
 * What the sidebar still has selected of `asked`, without the `ended` roots.
 * A pick or a level can leave its selection while the dialog is open, and does
 * not rejoin by coming back. What a level leaves out is the sidebar's to say:
 * a row that ended is left out no more, and comes back selected with its
 * level. A level also leaves out the ended roots, which it lists again once
 * they are restored.
 */
function stillSelected(
  asked: EpicIndexSelection,
  current: EpicIndexSelection,
  ended: ReadonlySet<string>,
): EpicIndexSelection {
  const levels = new Set(current.positions.map(epicIndexSelectionPositionKey));
  const picks = new Set(current.include);
  const positions = asked.positions.filter((position) =>
    levels.has(epicIndexSelectionPositionKey(position)),
  );
  const include = asked.include.filter((id) => picks.has(id) && !ended.has(id));
  const exclude =
    positions.length === 0
      ? current.exclude
      : [...new Set([...current.exclude, ...ended])].sort();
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
  follows: boolean,
  ended: ReadonlySet<string>,
): EpicIndexSelection {
  const [selection, setSelection] = useState(props.snapshot.selection);
  const left = follows
    ? stillSelected(selection, props.currentSelection, ended)
    : selection;
  if (left !== selection) setSelection(left);
  return selection;
}

/**
 * The selection's summary for one opening of the dialog. The first is the
 * one the press asked for. Each later one, after the index was held, a delete
 * asked for a new read or a root was refused, stands for a fresh opening. A
 * complete summary is enough: its roots can be deleted, and the dialog closes
 * when it offers none. A root whose pin answers in the present confirmation
 * that it is gone, moved or replaced leaves the selection for good.
 *
 * The opening stands still while its delete is out: the lane can report the
 * rows gone before the reply says what became of each root.
 */
function useSelectionOpening(
  props: IndexedBulkDeleteDialogProps,
  deleting: boolean,
) {
  const { session, snapshot, onClose, onRootsEnded } = props;
  const [known] = useState(() =>
    knownDeleteRows(session, snapshot.selection.include),
  );
  const [openedUnder] = useState(() => epicIndexConfirmationOf(session));
  const confirmation = useEpicIndexConfirmation(session);
  /** How often a delete asked for a new read. */
  const [reads, setReads] = useState(0);
  /** The roots a delete answered for. */
  const [handled, setHandled] = useState<ReadonlySet<string>>(() => new Set());
  /** The roots a pin refused. */
  const [refused, setRefused] = useState<ReadonlySet<string>>(() => new Set());
  const ended = useMemo(
    () => new Set([...handled, ...refused]),
    [handled, refused],
  );
  const reopened =
    reads > 0 ||
    refused.size > 0 ||
    (confirmation !== null && confirmation !== openedUnder);
  const selection = useAskedSelection(props, reopened && !deleting, ended);
  const { result, refresh } = useEpicIndexSelectionSummary({
    session,
    client: useEpicSessionHostClient(),
    epicId: session.epicId,
    selection,
  });
  const answer = result.kind === "answer" ? result : null;
  const summary = answer?.summary ?? null;
  const empty =
    (selection.include.length === 0 && selection.positions.length === 0) ||
    summary?.subtrees.length === 0;

  const refusedNow = useRefusedDeletes(
    session,
    [
      ...selection.include,
      ...(summary?.subtrees.map((subtree) => subtree.artifactId) ?? []),
    ],
    known,
  );
  if (!deleting && refusedNow.some((id) => !refused.has(id)))
    setRefused(new Set([...refused, ...refusedNow]));
  // The picks of a fresh opening are asked for beside its summary. Delete
  // waits for none of the answers.
  const askPicks = useEffectEvent((signal: AbortSignal) => {
    const asked = selection.include.filter((id) => known.has(id));
    void mapWithConcurrency(
      asked,
      EPIC_INDEX_MAX_PIN_ANSWERS_PER_FRAME,
      async (id) => {
        const answer = await session.awaitPinAnswer(id, "row", signal);
        if (signal.aborted || answer.state === "cancelled") return;
        if (answerRefusesDelete(answer, known.get(id) ?? null))
          setRefused((previous) => new Set([...previous, id]));
      },
    );
  });
  useEffect(() => {
    if (!reopened || deleting || confirmation === null) return undefined;
    const controller = new AbortController();
    askPicks(controller.signal);
    return () => controller.abort();
  }, [confirmation, deleting, reads, reopened, session]);

  const reportEnded = useEffectEvent(onRootsEnded);
  useEffect(() => {
    if (summary !== null && summary.notLive.length > 0)
      reportEnded(new Set(summary.notLive));
  }, [summary]);
  useEffect(() => {
    if (refused.size > 0) reportEnded(refused);
  }, [refused]);
  const closeEmpty = useEffectEvent(onClose);
  useEffect(() => {
    if (empty) closeEmpty();
  }, [empty]);

  return {
    known,
    /** The read to confirm from, `null` until it is complete. */
    answer: empty ? null : answer,
    unavailable: result.kind === "unavailable",
    reopened,
    /** Reads again without `roots`, which the dialog never asks for again. */
    refresh: (roots: readonly string[]) => {
      setReads((value) => value + 1);
      setHandled((previous) => new Set([...previous, ...roots]));
      refresh();
    },
  };
}

/**
 * One artifact's title as the present confirmation answers it. Until it has,
 * the question names no title and Delete does not wait for one.
 */
function useSelectedArtifactTitle(
  session: ArtifactIndexSession,
  selected: SingleSelectedArtifact | null,
  readHeldTitle: IndexedBulkDeleteDialogProps["readHeldTitle"],
  reopened: boolean,
): string {
  // The held row can trail the index that has just stood again.
  const heldTitle =
    selected === null || reopened ? null : readHeldTitle(selected);
  const pinId =
    selected !== null && "artifactId" in selected && heldTitle === null
      ? selected.artifactId
      : null;
  const { pin, confirmed } = useConfirmedArtifactRow(session, pinId);
  if (heldTitle !== null) return `Delete "${heldTitle}"?`;
  if (!confirmed || pin?.state !== "live") return UNTITLED_DELETE_TITLE;
  const { title, kind } = pin.row.artifact;
  return `Delete "${displayTitle(title, kind)}"?`;
}

function useSelectionDeleteTitle(
  props: IndexedBulkDeleteDialogProps,
  summary: EpicIndexSelectionSummary | null,
  reopened: boolean,
): { readonly title: string; readonly selectedCount: number } {
  const { session, snapshot, readHeldTitle } = props;
  const selectedCount = summary?.selectedCount ?? snapshot.selectedCount;
  let selected: SingleSelectedArtifact | null = null;
  if (selectedCount === 1) {
    selected =
      summary === null
        ? snapshot.onlySelected
        : { artifactId: summary.subtrees[0].artifactId };
  }
  const single = useSelectedArtifactTitle(
    session,
    selected,
    readHeldTitle,
    reopened,
  );
  return {
    title:
      selectedCount === 1
        ? single
        : `Delete ${selectedCount} selected artifacts?`,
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
  const restoreAvailable = useDeletedArtifactsAvailable(useEpicSessionHostId());
  const {
    deleteSubtrees,
    canDelete,
    requiresCurrentSelection,
    isPending: deleting,
  } = useEpicIndexCheckedDelete(session);
  const { known, answer, unavailable, reopened, refresh } = useSelectionOpening(
    props,
    deleting,
  );
  const applyDeleted = useApplyCheckedArtifactDeletes(session.epicId, tabId);
  const working = useRef(false);
  const summary = answer?.summary ?? null;
  const { title, selectedCount } = useSelectionDeleteTitle(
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
    if (working.current || !standing || !canDelete || answer === null) return;
    const { summary, authority } = answer;
    const action = deleteSubtrees(
      authority,
      summary.subtrees,
      known,
      props.selectionIsCurrent,
    );
    if (action === null) {
      if (requiresCurrentSelection && !props.selectionIsCurrent()) onClose();
      else refresh([]);
      return;
    }
    const cards = beginArtifactDeletionCards(
      tabId,
      summary.subtrees.map((subtree) => subtree.artifactId),
      null,
    );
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
        if (deleted.length > 0) props.onRootsDeleted(new Set(deleted));
        if (action.isCurrent()) {
          applyDeleted(
            deleted.filter(
              (id) =>
                !session.pinAnswerConfirmed(id) ||
                readArtifactPin(session, id, "row").state !== "live",
            ),
          );
          if (alreadyGone.length > 0) props.onRootsEnded(new Set(alreadyGone));
        }
        if (batch.refresh || !action.isCurrent()) {
          refresh([...deleted, ...alreadyGone]);
          return;
        }
        if (deleted.length === summary.subtrees.length) onDeletedSelection();
        onClose();
      })
      .finally(() => {
        cards.release();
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
      blockedReason={indexedDeleteBlockedReason(
        standing &&
          answer !== null &&
          canDelete &&
          (!requiresCurrentSelection || props.selectionIsCurrent()),
        unavailable,
      )}
      isPending={deleting || (answer === null && !unavailable)}
      dismissableWhilePending={!deleting}
      onConfirm={() => void confirm()}
    />
  );
}
