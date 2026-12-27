import { useRefreshArtifactMembership } from "@/hooks/epic/use-refresh-artifact-membership";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import {
  projectionDisplaysArtifactRecords,
  projectionHasCurrentArtifactMembership,
} from "@/lib/registries/artifact-index-seam";
import { useShallow } from "zustand/react/shallow";
import { LaneArtifactDeleteDialog } from "@/components/epic-canvas/sidebar/lane-artifact-delete-dialog";
import { LazySidebarConfirmDialog } from "@/components/epic-canvas/sidebar/lazy-sidebar-confirm-dialog";
import { useDeletedArtifactsAvailable } from "@/hooks/epic/use-deleted-artifacts-available";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useEpicStore } from "@/hooks/use-epic-store";
import {
  ARTIFACT_DELETE_WAITING_FOR_LIST,
  describeTreeDeleteDisclosure,
  selectionDescendantCounts,
} from "@/lib/epic-tree-cascade";
import { useArtifactIndexDisplaySession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

interface ArtifactRowDeleteDialogProps {
  readonly tabId: string;
  readonly nodeId: string;
  readonly name: string;
  readonly titleOf: (name: string) => string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly isPending: boolean;
  readonly onConfirm: () => void;
}

/** What deleting the row also deletes, counted off the projected tree. */
function TreeArtifactDeleteDialog(props: ArtifactRowDeleteDialogProps) {
  const { nodeId } = props;
  useRefreshArtifactMembership(props.open);
  const currentList = useEpicStore(projectionHasCurrentArtifactMembership);
  const restoreAvailable = useDeletedArtifactsAvailable(useEpicSessionHostId());
  // `useShallow` is required, not decorative: a deriving selector returns a
  // fresh object each call, so without it `useSyncExternalStore` sees a change
  // on every notification and loops. See `epic-sidebar-filter.ts`.
  const disclosure = useEpicStore(
    useShallow((state: OpenEpicState) =>
      describeTreeDeleteDisclosure({
        kind: "artifact",
        selectedCount: 1,
        descendantsByKind: selectionDescendantCounts(state.tree, [nodeId]),
        restoreAvailable,
      }),
    ),
  );
  return (
    <LazySidebarConfirmDialog
      blockedReason={currentList ? null : ARTIFACT_DELETE_WAITING_FOR_LIST}
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={props.titleOf(props.name)}
      description={disclosure.description}
      cascadeSummary={disclosure.cascadeSummary}
      cascadeNestedUnder={disclosure.cascadeNestedUnder}
      actionLabel="Delete"
      isPending={props.isPending}
      onConfirm={props.onConfirm}
    />
  );
}

/**
 * An artifact row's delete confirmation. Only a task read through the index
 * lane asks the serving computer anything, so a row of any other task
 * touches no host query.
 */
export function ArtifactRowDeleteDialog(props: ArtifactRowDeleteDialogProps) {
  const session = useArtifactIndexDisplaySession();
  const projected = useMaybeEpicStore(
    projectionDisplaysArtifactRecords,
    projectionDisplaysArtifactRecords(null),
  );
  if (session === null && !projected) return null;
  return session === null ? (
    <TreeArtifactDeleteDialog {...props} />
  ) : (
    // The row can be one read before a hold, so its name proves nothing.
    <LaneArtifactDeleteDialog {...props} name={null} session={session} />
  );
}
