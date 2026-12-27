import type { ArtifactTypeResults } from "../use-artifact-type-results";

/**
 * The Type results of a task with no kind chosen. For a suite that mounts the
 * search box with its host reads stubbed and has no Type behavior to cover: one
 * object, so the box sees the same answer every render.
 */
export const IDLE_ARTIFACT_TYPE_RESULTS: ArtifactTypeResults = {
  state: "idle",
  results: [],
  resultsAnswered: false,
  isFetching: false,
  hasPreviousPage: false,
  previousPageLabel: "Previous",
  canTurnPage: false,
  hasNextPage: false,
  previousPage: () => undefined,
  nextPage: () => undefined,
  retry: () => undefined,
};
