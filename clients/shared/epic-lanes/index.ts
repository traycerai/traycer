// Each adapter decodes one subscription into shared LaneAdapter events
// for records, control or artifact bodies. Replicas decide what to apply
// and the runtime orders events across planes.

export type {
  EpicStateLaneAdapter,
  EpicStateLaneAdapterSources,
  EpicStateAheadStreamClientFactory,
  EpicStateLaneStreamClient,
  EpicStateStreamClientFactory,
} from "./epic-state-lane-adapter";
export { createEpicStateLaneAdapter } from "./epic-state-lane-adapter";

export type {
  EpicStatusLaneAdapter,
  EpicStatusLaneAdapterSources,
  EpicStatusLaneStreamClient,
  EpicStatusStreamClientFactory,
} from "./epic-status-lane-adapter";
export { createEpicStatusLaneAdapter } from "./epic-status-lane-adapter";

export type {
  ArtifactLaneAdapter,
  ArtifactLaneAdapterSources,
  ArtifactLaneStreamClient,
  ArtifactStreamClientFactory,
  ArtifactStreamClientRequest,
} from "./artifact-lane-adapter";
export { createArtifactLaneAdapter } from "./artifact-lane-adapter";

export type { ArtifactLaneRequest, EpicStateLaneEvent } from "./lane-events";
export {
  EPIC_STATE_LANE_ID,
  EPIC_STATUS_LANE_ID,
  artifactLaneId,
} from "./lane-events";

export type { EpicStateRow } from "./epic-state-rows";
export {
  ARTIFACT_TOMBSTONE_REMOVE_REASON,
  COMMENT_THREAD_REMOVE_REASON,
  EPIC_META_ROW_ID,
  artifactRowId,
  artifactTombstoneRowId,
  commentThreadRowId,
} from "./epic-state-rows";

export type {
  WorkspaceContextRefreshCause,
  WorkspaceContextRefreshPolicy,
  WorkspaceContextRefreshSources,
} from "./workspace-context-refresh";
export { createWorkspaceContextRefreshPolicy } from "./workspace-context-refresh";

export { EPIC_LANE_METHODS, hostServesEpicLanes } from "./lane-capability";
