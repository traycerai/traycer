import { useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { LaneSubtreeDescendants } from "@/components/epic-canvas/sidebar/lane-subtree-descendants";
import { LazySidebarConfirmDialog } from "@/components/epic-canvas/sidebar/lazy-sidebar-confirm-dialog";
import { useDeletedArtifactsAvailable } from "@/hooks/epic/use-deleted-artifacts-available";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useEpicStore } from "@/hooks/use-epic-store";
import {
  describeTreeDeleteDisclosure,
  selectionDescendantCounts,
  type ArtifactDescendantCounts,
  type TreeDeleteDisclosure,
} from "@/lib/epic-tree-cascade";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { useArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

interface ArtifactRowDeleteDialogProps {
  readonly epicId: string;
  readonly nodeId: string;
  readonly title: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly isPending: boolean;
  readonly onConfirm: () => void;
}

function ArtifactDeleteConfirmDialog(
  props: ArtifactRowDeleteDialogProps & {
    readonly disclosure: TreeDeleteDisclosure;
    readonly blocked: boolean;
  },
) {
  const { disclosure } = props;
  return (
    <LazySidebarConfirmDialog
      blockedReason={props.blocked ? "" : null}
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={props.title}
      description={disclosure.description}
      cascadeSummary={disclosure.cascadeSummary}
      cascadeNestedUnder={disclosure.cascadeNestedUnder}
      actionLabel="Delete"
      isPending={props.isPending}
      onConfirm={props.onConfirm}
    />
  );
}

/** What deleting the row also deletes, counted off the projected tree. */
function TreeArtifactDeleteDialog(props: ArtifactRowDeleteDialogProps) {
  const { nodeId } = props;
  const restoreAvailable = useDeletedArtifactsAvailable(useEpicSessionHostId());
  // `useShallow` is required, not decorative: a deriving selector returns a
  // fresh object each call, so without it `useSyncExternalStore` sees a change
  // on every notification and loops. See `epic-sidebar-filter.ts`.
  const disclosure = useEpicStore(
    useShallow((state: OpenEpicState) =>
      describeTreeDeleteDisclosure({
        kind: "artifact",
        nodeIds: [nodeId],
        descendantsByKind: selectionDescendantCounts(state.tree, [nodeId]),
        restoreAvailable,
      }),
    ),
  );
  return (
    <ArtifactDeleteConfirmDialog
      {...props}
      disclosure={disclosure}
      blocked={false}
    />
  );
}

/**
 * What deleting the row also deletes, asked of the computer that serves a
 * task read through the index lane only while the dialog is open; it keeps
 * the last answer to draw while it closes. Its Delete stays disabled: the
 * lane's delete is checked against the summary the person confirmed
 * (`epic.index.deleteSubtree`), never sent unchecked.
 */
function LaneArtifactDeleteDialog(
  props: ArtifactRowDeleteDialogProps & {
    readonly session: ArtifactIndexSession;
  },
) {
  const { session, ...dialog } = props;
  const restoreAvailable = useDeletedArtifactsAvailable(useEpicSessionHostId());
  const [descendants, setDescendants] =
    useState<ArtifactDescendantCounts | null>(null);
  const disclosure = describeTreeDeleteDisclosure({
    kind: "artifact",
    nodeIds: [dialog.nodeId],
    descendantsByKind: descendants,
    restoreAvailable,
  });
  return (
    <>
      {dialog.open ? (
        <LaneSubtreeDescendants
          session={session}
          epicId={dialog.epicId}
          artifactId={dialog.nodeId}
          onDescendants={setDescendants}
        />
      ) : null}
      <ArtifactDeleteConfirmDialog
        {...dialog}
        disclosure={disclosure}
        blocked
      />
    </>
  );
}

/**
 * An artifact row's delete confirmation. Only a task read through the index
 * lane asks the serving computer anything, so a row of any other task
 * touches no host query.
 */
export function ArtifactRowDeleteDialog(props: ArtifactRowDeleteDialogProps) {
  const session = useArtifactIndexSession();
  return session === null ? (
    <TreeArtifactDeleteDialog {...props} />
  ) : (
    <LaneArtifactDeleteDialog {...props} session={session} />
  );
}
