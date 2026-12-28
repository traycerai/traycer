import type { EpicIndexArtifact } from "@traycer/protocol/host/epic/index-subscribe";
import { useConfirmedArtifactRow } from "@/hooks/epic/use-confirmed-artifact-row";
import {
  epicIndexConfirmationOf,
  useEpicIndexConfirmation,
} from "@/hooks/epic/use-epic-index-question";
import {
  indexedDeleteBlockedReason,
  UNTITLED_DELETE_TITLE,
} from "@/components/epic-canvas/sidebar/sidebar-bulk-delete-copy";
import { useArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import {
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { toast } from "sonner";
import { toHostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { LazySidebarConfirmDialog } from "@/components/epic-canvas/sidebar/lazy-sidebar-confirm-dialog";
import { beginArtifactDeletionCards } from "@/lib/artifacts/own-artifact-deletion-cards";
import { useApplyCheckedArtifactDeletes } from "@/hooks/epic/use-apply-checked-artifact-deletes";
import { useDeletedArtifactsAvailable } from "@/hooks/epic/use-deleted-artifacts-available";
import { useEpicIndexCheckedDelete } from "@/hooks/epic/use-epic-index-checked-delete";
import {
  useEpicIndexSubtreeRead,
  type EpicIndexSubtreeAnswer,
  type EpicIndexSubtreeRead,
} from "@/hooks/epic/use-epic-index-subtree-read";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import {
  knownDeleteRows,
  pinRefusesDelete,
  useRefusedDeletes,
  type KnownDeleteRows,
} from "@/hooks/epic/use-index-delete-refusal";
import { displayTitle } from "@/lib/display-title";
import { describeTreeDeleteDisclosure } from "@/lib/epic-tree-cascade";
import { toastFromHostError } from "@/lib/host-error-toast";
import {
  nextBatchResultToastId,
  toastIndeterminateHostWrite,
} from "@/lib/host/host-write-notice";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { confirmedLevelArtifact } from "@/stores/epics/artifact-index/artifact-index-store";
import { useDrawnIndexArtifact } from "@/stores/epics/artifact-index/use-drawn-index-artifact";

interface HeldSubtreeRead extends EpicIndexSubtreeRead {
  readonly session: ArtifactIndexSession;
  readonly artifactId: string;
  readonly confirmation: string;
}

function ReadSubtree(props: {
  readonly session: ArtifactIndexSession;
  readonly artifactId: string;
  readonly onRead: (read: HeldSubtreeRead) => void;
}): null {
  const passId = useId();
  const client = useEpicSessionHostClient();
  const confirmation = useEpicIndexConfirmation(props.session);
  const { answer, failed } = useEpicIndexSubtreeRead(
    {
      session: props.session,
      client,
      epicId: props.session.epicId,
      artifactId: props.artifactId,
    },
    passId,
  );
  const { artifactId, onRead, session } = props;
  useLayoutEffect(() => {
    // Held, the question answers nothing and the dialog keeps what it drew.
    if (confirmation === null) return;
    onRead({ session, artifactId, confirmation, answer, failed });
  }, [answer, artifactId, confirmation, failed, onRead, session]);
  return null;
}

/**
 * What the dialog last read of the row's subtree. Only a summary read in the
 * index's current standing can be confirmed. An earlier one is drawn while
 * the index is held, and dropped once it stands again.
 */
function useSubtreeSummary(args: {
  readonly session: ArtifactIndexSession;
  readonly nodeId: string;
  readonly open: boolean;
  readonly standing: string | null;
}) {
  const { session, nodeId, open, standing } = args;
  const [held, setHeld] = useState<HeldSubtreeRead | null>(null);
  const [wasOpen, setWasOpen] = useState(open);
  const [read, setRead] = useState(0);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setHeld(null);
  }
  const lastRead =
    held?.session === session && held.artifactId === nodeId ? held : null;
  const last = lastRead?.answer ?? null;
  const current =
    standing !== null && last?.authority.confirmation === standing
      ? last
      : null;
  const committed = useRef<EpicIndexSubtreeAnswer | null>(null);
  useLayoutEffect(() => {
    committed.current = open ? current : null;
    return () => {
      committed.current = null;
    };
  }, [current, open]);

  return {
    current,
    drawn: standing === null ? last : current,
    failed:
      standing !== null &&
      lastRead?.confirmation === standing &&
      lastRead.failed,
    /** Keys the read, so each one asks afresh. */
    read,
    setHeld,
    isCommitted: (summary: EpicIndexSubtreeAnswer): boolean =>
      committed.current === summary,
    refresh: (): void => {
      setHeld(null);
      setRead((value) => value + 1);
    },
  };
}

interface Opening {
  readonly open: boolean;
  readonly confirmation: string | null;
  /** The row the index stated in the confirmation the dialog opened under. */
  readonly known: KnownDeleteRows;
  /** The last name drawn. */
  readonly name: string | null;
}

/** Titles from the opener or the index's current answer, with the last title held. */
function deleteRowName(args: {
  readonly held: boolean;
  readonly last: string | null;
  readonly initial: string | null;
  readonly current: EpicIndexArtifact | null;
}): string | null {
  if (args.held) return args.last;
  const { current } = args;
  return current === null
    ? args.initial
    : displayTitle(current.title, current.kind);
}

function useConfirmedDeletePin(
  session: ArtifactIndexSession | null,
  nodeId: string,
): EpicIndexArtifact | null {
  const { pin, confirmed } = useConfirmedArtifactRow(session, nodeId);
  return confirmed && pin?.state === "live" ? pin.row.artifact : null;
}

function useListedDeleteRow(
  session: ArtifactIndexSession,
  artifactId: string | undefined,
): EpicIndexArtifact | null {
  return useSyncExternalStore(session.store.subscribe, () =>
    artifactId === undefined
      ? null
      : confirmedLevelArtifact(session.store.getState(), artifactId),
  );
}

/**
 * The row while the dialog is open. `name` is the one the index answers in its
 * present confirmation, or the opener's in the confirmation it opened under,
 * and `null` until either says one. While the index is held, it is the last
 * one drawn. `refused` once the present confirmation answers that the row is
 * gone, moved or replaced.
 */
function useOpenedRow(args: {
  readonly session: ArtifactIndexSession;
  readonly nodeId: string;
  readonly open: boolean;
  readonly standing: string | null;
  readonly name: string | null;
}): {
  readonly name: string | null;
  readonly known: KnownDeleteRows;
  readonly refused: boolean;
  /** Reads whether no answer refuses the row now, as a request leaves. */
  readonly isCurrent: () => boolean;
} {
  const { session, nodeId, open, standing } = args;
  const openedIds = open ? [nodeId] : [];
  const openNow = (): Opening => ({
    open,
    confirmation: epicIndexConfirmationOf(session),
    known: knownDeleteRows(session, openedIds),
    name: args.name,
  });
  const [opening, setOpening] = useState(openNow);
  const { known } = opening;
  const answered = useConfirmedDeletePin(open ? session : null, nodeId);
  const refused = useRefusedDeletes(session, openedIds, known).length > 0;
  const listed = useListedDeleteRow(session, openedIds[0]);
  const row = useDrawnIndexArtifact(answered ?? listed);
  const openedHere = standing !== null && standing === opening.confirmation;
  const name = deleteRowName({
    held: !open || standing === null || refused,
    last: opening.name,
    initial: openedHere ? args.name : null,
    current: row,
  });
  if (open !== opening.open) {
    // Closing keeps the name for the way out.
    setOpening(open ? openNow() : { ...opening, open });
  } else if (openedHere && answered !== null && known.size === 0) {
    setOpening({ ...opening, name, known: new Map([[nodeId, answered]]) });
  } else if (name !== opening.name) {
    setOpening({ ...opening, name });
  }
  return {
    name,
    known,
    refused,
    isCurrent: () =>
      !pinRefusesDelete(session, nodeId, known.get(nodeId) ?? null),
  };
}

export function LaneArtifactDeleteDialog(props: {
  readonly session: ArtifactIndexSession;
  readonly tabId: string;
  readonly nodeId: string;
  /**
   * A name the index answered the opener in its present confirmation, outside
   * the rows and pins the session holds, or `null` with none.
   */
  readonly name: string | null;
  readonly titleOf: (name: string) => string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly returnFocusTo?: HTMLElement | null;
}) {
  const { session, tabId, nodeId, open, onOpenChange } = props;
  const active = useArtifactIndexSession() === session;
  const confirmation = useEpicIndexConfirmation(session);
  const standing = active ? confirmation : null;
  const close = useCallback(() => onOpenChange(false), [onOpenChange]);
  const { name, known, refused, isCurrent } = useOpenedRow({
    session,
    nodeId,
    open,
    standing,
    name: props.name,
  });
  const restoreAvailable = useDeletedArtifactsAvailable(useEpicSessionHostId());
  const summary = useSubtreeSummary({ session, nodeId, open, standing });
  const confirming = useRef(false);
  const { deleteSubtrees, canDelete, isPending } =
    useEpicIndexCheckedDelete(session);
  const applyDeleted = useApplyCheckedArtifactDeletes(session.epicId, tabId);
  const { current, refresh } = summary;
  const subtreeToken = current?.subtreeToken ?? null;
  const canConfirm = canDelete && subtreeToken !== null;
  // A read with no token found no live artifact.
  const gone = current !== null && subtreeToken === null;
  // While its delete is out, the reply says what became of the row.
  const ended = open && !isPending && (gone || refused);
  useLayoutEffect(() => {
    if (ended) close();
  }, [close, ended]);

  const confirm = async (): Promise<void> => {
    if (!open || !canConfirm || confirming.current || current === null) return;
    const action = deleteSubtrees(
      current.authority,
      [{ artifactId: nodeId, subtreeToken, identityIsCurrent: isCurrent }],
      known,
      () => summary.isCommitted(current),
    );
    if (action === null) {
      refresh();
      return;
    }
    const cards = beginArtifactDeletionCards(tabId, [nodeId], null);
    confirming.current = true;
    await action.results
      .then(([result]) => {
        if (!action.mayReport() || result.outcome === "acknowledged") return;
        if (!action.isCurrent()) {
          if (result.outcome !== "deleted") toastIndeterminateHostWrite();
          return;
        }
        if (result.outcome === "pending") {
          toastIndeterminateHostWrite();
          refresh();
          return;
        }
        switch (result.outcome) {
          case "deleted":
            onOpenChange(false);
            applyDeleted([nodeId]);
            break;
          case "changed":
            refresh();
            break;
          case "notLive":
            toast.error("Couldn't confirm deletion.", {
              id: nextBatchResultToastId(),
            });
            onOpenChange(false);
            break;
          case "withheld":
            toastFromHostError(
              toHostRpcError(
                new Error("Deletion was refused."),
                "epic.index.deleteSubtree",
              ),
              "Couldn't delete artifact.",
            );
            refresh();
            break;
          case "refused":
            toastFromHostError(result.error, "Couldn't delete artifact.");
            refresh();
            break;
        }
      })
      .finally(() => {
        cards.release();
        confirming.current = false;
      });
  };

  const disclosure = describeTreeDeleteDisclosure({
    kind: "artifact",
    selectedCount: 1,
    descendantsByKind: summary.drawn?.descendantsByKind ?? null,
    restoreAvailable,
  });
  return (
    <>
      {open && active ? (
        <ReadSubtree
          key={summary.read}
          session={session}
          artifactId={nodeId}
          onRead={summary.setHeld}
        />
      ) : null}
      <LazySidebarConfirmDialog
        open={open}
        returnFocusTo={props.returnFocusTo}
        onOpenChange={onOpenChange}
        title={name === null ? UNTITLED_DELETE_TITLE : props.titleOf(name)}
        description={disclosure.description}
        cascadeSummary={disclosure.cascadeSummary}
        cascadeNestedUnder={disclosure.cascadeNestedUnder}
        actionLabel="Delete"
        blockedReason={indexedDeleteBlockedReason(canConfirm, summary.failed)}
        isPending={isPending}
        onConfirm={() => void confirm()}
      />
    </>
  );
}
