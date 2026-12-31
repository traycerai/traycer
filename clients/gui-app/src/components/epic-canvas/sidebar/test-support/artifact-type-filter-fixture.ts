/**
 * What the Type filter's suites share: the filter's store actions inside
 * `act`, and the hook that reads a task's chosen kinds beside its results.
 * Each suite keeps its own `vi.mock` calls, which hoist per file.
 */
import { act } from "@testing-library/react";
import type { EpicArtifactKind } from "@traycer/protocol/common/registry";
import {
  useArtifactTypeFilter,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import {
  useArtifactTypeResults,
  type ArtifactTypeResults,
} from "../use-artifact-type-results";

export interface TypeResultsView {
  readonly kinds: readonly EpicArtifactKind[];
  readonly results: ArtifactTypeResults;
}

/** The hook a suite renders: a task's chosen kinds and the results they give. */
export function useTypeResultsView(epicId: string): TypeResultsView {
  const kinds = useArtifactTypeFilter(epicId);
  return { kinds, results: useArtifactTypeResults({ epicId, enabled: true }) };
}

export function toggleArtifactKindInAct(
  epicId: string,
  kind: EpicArtifactKind,
): void {
  act(() => {
    useLeftPanelStore.getState().toggleArtifactKind(epicId, kind);
  });
}

export function clearArtifactTypeFilters(epicIds: readonly string[]): void {
  for (const epicId of epicIds) {
    useLeftPanelStore.getState().clearArtifactTypeFilter(epicId);
  }
}
