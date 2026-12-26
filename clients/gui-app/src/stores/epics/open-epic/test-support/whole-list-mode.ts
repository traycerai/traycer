import type { ArtifactRecordMode } from "../runtime/epic-runtime-projection";

/** Mode of a fixture that supplies an already matched whole-list projection. */
export const WHOLE_LIST_MODE = {
  pair: "state1",
  authorityEpoch: "epoch-1",
  replicaGeneration: 1,
  cycle: 1,
} as const satisfies ArtifactRecordMode;
