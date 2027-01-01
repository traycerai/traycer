/**
 * Whether the artifact panel offers search at all.
 *
 * Lives apart from `epic-sidebar-artifact-search.tsx` so both that component
 * and the panel header's action row can read it without either importing the
 * other's module graph (and so the component file keeps exporting only
 * components, for Fast Refresh).
 */
import { useEpicStore } from "@/hooks/use-epic-store";
import { useEpicPermissionRole } from "@/lib/epic-selectors";
import { isEditableRole } from "@/lib/epic-permissions";
import { useArtifactIndexDisplaySession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { useArtifactIndexRootTotal } from "@/stores/epics/artifact-index/use-artifact-index-root-total";

/**
 * Offer search on any nonempty, writable task. An indexed task has no
 * artifact list, so use the root total. An unknown total counts as empty.
 * Keep the last total while the index is withheld because disabling search
 * closes the panel's input and clears its text.
 *
 * Read-only access is a dead end of a different kind: the host only runs epic
 * file sync (which writes the on-disk artifact mirror the search RPC greps)
 * for writable roles, so on a viewer's device `epic.searchArtifacts` reports
 * `mirror-unavailable` forever - the "still syncing" empty state would be a
 * permanent lie. Until search works without the mirror, withhold the
 * affordance entirely for viewers (a null, not-yet-known role counts as
 * read-only rather than briefly advertising a search that may then vanish).
 */
export function useArtifactSearchAvailable(): boolean {
  const indexSession = useArtifactIndexDisplaySession();
  const rootTotal = useArtifactIndexRootTotal(indexSession);
  const holdsArtifacts = useEpicStore((s) => s.artifacts.allIds.length > 0);
  const hasArtifacts =
    indexSession === null
      ? holdsArtifacts
      : rootTotal !== null && rootTotal > 0;
  const writable = isEditableRole(useEpicPermissionRole());
  return hasArtifacts && writable;
}
