import { useLayoutEffect } from "react";
import { useEpicIndexSubtreeDescendants } from "@/hooks/epic/use-epic-index-subtree-descendants";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import type { ArtifactDescendantCounts } from "@/lib/epic-tree-cascade";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";

/**
 * Asks the computer that serves a task read through the index lane what
 * deleting `artifactId` also deletes, for as long as it is mounted, and hands
 * each answer (`null` until there is one) to `onDescendants` in a layout
 * effect, so the dialog holding it never paints an answer the question has
 * moved past.
 *
 * A dialog mounts it only while it is open, so the question's host query
 * observer lives exactly that long; the dialog keeps the last answer it was
 * handed to draw while it closes. A menu, whose entries an answer removes
 * for the rest of its opening, reads the question in its own content.
 */
export function LaneSubtreeDescendants(props: {
  readonly session: ArtifactIndexSession;
  readonly epicId: string;
  readonly artifactId: string;
  readonly onDescendants: (
    descendants: ArtifactDescendantCounts | null,
  ) => void;
}): null {
  const descendants = useEpicIndexSubtreeDescendants({
    session: props.session,
    client: useEpicSessionHostClient(),
    epicId: props.epicId,
    artifactId: props.artifactId,
  });
  const { onDescendants } = props;
  useLayoutEffect(() => {
    onDescendants(descendants);
  }, [descendants, onDescendants]);
  return null;
}
