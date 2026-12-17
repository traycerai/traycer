/**
 * The facet filters for the Agents and Artifacts panels, as raw MATCH sets.
 *
 * A match set is the honest answer to "which nodes does this filter select",
 * and it is deliberately all these hooks return. Ancestor expansion - pulling
 * in a matched node's parents so a nested match stays reachable - is a
 * RENDERING concession made by whoever draws a tree, and it belongs to that
 * caller: expanding here would mean every consumer inherits path nodes that
 * matched nothing. The sidebar trees expand through
 * {@link expandMatchesToVisibleIds}, once, after intersecting every narrowing;
 * the mobile switcher's flat lists never expand at all, because a flat list has
 * no path to keep reachable.
 *
 * `null` means "not narrowing" throughout, the same no-op value an inactive
 * search uses, so the two compose without either side special-casing the other.
 */
import { useMemo } from "react";
import { useEpicStore } from "@/hooks/use-epic-store";
import {
  artifactStatusesMatching,
  isArtifactFilterActive,
  useArtifactFilter,
} from "@/stores/epics/left-panel-store";

/**
 * Heading for a surface whose list is empty only because a filter is on. It has
 * to be distinguishable from "there is nothing here yet": one is a state the
 * user created and can undo, the other is not.
 */
export const FILTERED_EMPTY_TITLE = "No matches for the current filters.";

/**
 * The Artifacts counterpart. Named rather than derived because its two facets
 * combine freely - a status and a kind constraint routinely narrow together, so
 * singling one out would be a guess.
 */
export const ARTIFACT_FILTER_EMPTY_DESCRIPTION =
  "Status or Type may be hiding artifacts.";

/**
 * Artifacts the active status / kind filter MATCHES. Status is evaluated only
 * against artifacts that carry one; specs and reviews (status `null`, never
 * assignable) drop out whenever a status constraint is set. `null` when no
 * filter is active.
 */
export function useArtifactFilterMatchIds(
  epicId: string,
): ReadonlySet<string> | null {
  const filter = useArtifactFilter(epicId);
  const artifacts = useEpicStore((s) => s.artifacts);
  return useMemo(() => {
    if (!isArtifactFilterActive(filter)) return null;
    const statusSet = new Set<number>(
      artifactStatusesMatching(filter.statuses),
    );
    const kindSet = new Set<string>(filter.kinds);
    const matches = new Set<string>();
    for (const id of artifacts.allIds) {
      if (!Object.hasOwn(artifacts.byId, id)) continue;
      const artifact = artifacts.byId[id];
      if (kindSet.size > 0 && !kindSet.has(artifact.kind)) continue;
      if (
        statusSet.size > 0 &&
        (artifact.status === null || !statusSet.has(artifact.status))
      ) {
        continue;
      }
      matches.add(artifact.id);
    }
    return matches;
  }, [filter, artifacts]);
}
