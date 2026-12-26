import { useEpicIndexConfirmation } from "@/hooks/epic/use-epic-index-question";
import { useOpenedArtifact } from "@/hooks/epic/use-opened-artifact";
import { useArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { toHostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { LazySidebarConfirmDialog } from "@/components/epic-canvas/sidebar/lazy-sidebar-confirm-dialog";
import { useApplyCheckedArtifactDeletes } from "@/hooks/epic/use-apply-checked-artifact-deletes";
import { useDeletedArtifactsAvailable } from "@/hooks/epic/use-deleted-artifacts-available";
import { useEpicIndexCheckedDelete } from "@/hooks/epic/use-epic-index-checked-delete";
import {
  useEpicIndexSubtreeAnswer,
  type EpicIndexSubtreeAnswer,
} from "@/hooks/epic/use-epic-index-subtree-descendants";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { describeTreeDeleteDisclosure } from "@/lib/epic-tree-cascade";
import { toastFromHostError } from "@/lib/host-error-toast";
import {
  nextBatchResultToastId,
  toastIndeterminateHostWrite,
} from "@/lib/host/host-write-notice";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";

interface HeldSubtreeAnswer {
  readonly session: ArtifactIndexSession;
  readonly artifactId: string;
  readonly answer: EpicIndexSubtreeAnswer;
}

function ReadSubtree(props: {
  readonly session: ArtifactIndexSession;
  readonly artifactId: string;
  readonly onAnswer: (answer: HeldSubtreeAnswer | null) => void;
}): null {
  const passId = useId();
  const client = useEpicSessionHostClient();
  const confirmation = useEpicIndexConfirmation(props.session);
  const answer = useEpicIndexSubtreeAnswer(
    {
      session: props.session,
      client,
      epicId: props.session.epicId,
      artifactId: props.artifactId,
    },
    passId,
  );
  const { artifactId, onAnswer, session } = props;
  useLayoutEffect(() => {
    // Held, the question answers nothing and the dialog keeps what it drew.
    if (confirmation === null) return;
    onAnswer(answer === null ? null : { session, artifactId, answer });
  }, [answer, artifactId, confirmation, onAnswer, session]);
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
  readonly active: boolean;
}) {
  const { session, nodeId, open, active } = args;
  const confirmation = useEpicIndexConfirmation(session);
  const standing = active ? confirmation : null;
  const [held, setSummary] = useState<HeldSubtreeAnswer | null>(null);
  const [wasOpen, setWasOpen] = useState(open);
  const [read, setRead] = useState(0);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setSummary(null);
  }
  const last =
    held?.session === session && held.artifactId === nodeId
      ? held.answer
      : null;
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
    /** Keys the read, so each one asks afresh. */
    read,
    setSummary,
    isCommitted: (summary: EpicIndexSubtreeAnswer): boolean =>
      committed.current === summary,
    refresh: (): void => {
      setSummary(null);
      setRead((value) => value + 1);
    },
  };
}

export function LaneArtifactDeleteDialog(props: {
  readonly session: ArtifactIndexSession;
  readonly tabId: string;
  readonly nodeId: string;
  /** The opener's name for the row, drawn until the index confirms its own. */
  readonly name: string;
  readonly titleOf: (name: string) => string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly returnFocusTo?: HTMLElement | null;
}) {
  const { session, tabId, nodeId, open, onOpenChange } = props;
  const active = useArtifactIndexSession() === session;
  const close = useCallback(() => onOpenChange(false), [onOpenChange]);
  const target = useOpenedArtifact({ session, nodeId, open, onEnded: close });
  const restoreAvailable = useDeletedArtifactsAvailable(useEpicSessionHostId());
  const summary = useSubtreeSummary({ session, nodeId, open, active });
  const confirming = useRef(false);
  const { deleteSubtrees, canDelete, isPending } =
    useEpicIndexCheckedDelete(session);
  const applyDeleted = useApplyCheckedArtifactDeletes(session.epicId, tabId);
  const { current, refresh } = summary;
  const subtreeToken = current?.subtreeToken ?? null;
  const canConfirm = target.confirmed && canDelete && subtreeToken !== null;
  // A read with no token found no live artifact. The row's pin can trail it.
  const gone = open && current !== null && subtreeToken === null;
  useLayoutEffect(() => {
    if (gone) close();
  }, [close, gone]);

  const confirm = async (): Promise<void> => {
    if (!open || !canConfirm || confirming.current || current === null) return;
    const action = deleteSubtrees(
      current.authority,
      [
        {
          artifactId: nodeId,
          subtreeToken,
          identityIsCurrent: target.isCurrent,
        },
      ],
      () => summary.isCommitted(current),
    );
    if (action === null) {
      refresh();
      return;
    }
    confirming.current = true;
    await action.results
      .then(([result]) => {
        if (!action.mayReport()) return;
        if (!action.isCurrent()) {
          toastIndeterminateHostWrite();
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
          onAnswer={summary.setSummary}
        />
      ) : null}
      <LazySidebarConfirmDialog
        open={open}
        returnFocusTo={props.returnFocusTo}
        onOpenChange={onOpenChange}
        title={props.titleOf(target.name ?? props.name)}
        description={disclosure.description}
        cascadeSummary={disclosure.cascadeSummary}
        cascadeNestedUnder={disclosure.cascadeNestedUnder}
        actionLabel="Delete"
        blockedReason={canConfirm ? null : ""}
        isPending={isPending}
        onConfirm={() => void confirm()}
      />
    </>
  );
}
