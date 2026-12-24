import { useId, useLayoutEffect, useRef, useState } from "react";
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
    onAnswer(answer === null ? null : { session, artifactId, answer });
  }, [answer, artifactId, onAnswer, session]);
  return null;
}

export function LaneArtifactDeleteDialog(props: {
  readonly session: ArtifactIndexSession;
  readonly tabId: string;
  readonly nodeId: string;
  readonly title: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly returnFocusTo?: HTMLElement | null;
}) {
  const { session, tabId, nodeId, open, onOpenChange } = props;
  const restoreAvailable = useDeletedArtifactsAvailable(useEpicSessionHostId());
  const [held, setSummary] = useState<HeldSubtreeAnswer | null>(null);
  const summary =
    held?.session === session && held.artifactId === nodeId
      ? held.answer
      : null;
  const [wasOpen, setWasOpen] = useState(open);
  const [read, setRead] = useState(0);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setSummary(null);
  }
  const committedSummary = useRef<EpicIndexSubtreeAnswer | null>(null);
  useLayoutEffect(() => {
    committedSummary.current = open ? summary : null;
    return () => {
      committedSummary.current = null;
    };
  }, [open, summary]);
  const confirming = useRef(false);
  const { deleteSubtrees, canDelete, isPending } =
    useEpicIndexCheckedDelete(session);
  const applyDeleted = useApplyCheckedArtifactDeletes(session.epicId, tabId);
  const refresh = (): void => {
    setSummary(null);
    setRead((value) => value + 1);
  };

  const confirm = async (): Promise<void> => {
    if (
      !open ||
      confirming.current ||
      summary === null ||
      summary.subtreeToken === null
    )
      return;
    const action = deleteSubtrees(
      summary.authority,
      [{ artifactId: nodeId, subtreeToken: summary.subtreeToken }],
      () => committedSummary.current === summary,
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
    descendantsByKind: summary?.descendantsByKind ?? null,
    restoreAvailable,
  });
  return (
    <>
      {open ? (
        <ReadSubtree
          key={read}
          session={session}
          artifactId={nodeId}
          onAnswer={setSummary}
        />
      ) : null}
      <LazySidebarConfirmDialog
        open={open}
        returnFocusTo={props.returnFocusTo}
        onOpenChange={onOpenChange}
        title={props.title}
        description={disclosure.description}
        cascadeSummary={disclosure.cascadeSummary}
        cascadeNestedUnder={disclosure.cascadeNestedUnder}
        actionLabel="Delete"
        blockedReason={
          !canDelete || summary === null || summary.subtreeToken === null
            ? ""
            : null
        }
        isPending={isPending}
        onConfirm={() => void confirm()}
      />
    </>
  );
}
