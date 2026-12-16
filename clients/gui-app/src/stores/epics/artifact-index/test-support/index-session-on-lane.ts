import type { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { indexStreamClientFactory } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import {
  createArtifactIndexSession,
  type ArtifactIndexSession,
} from "@/stores/epics/artifact-index/artifact-index-session";

/** An index session for `epicId` on `lane`. The caller disposes it. */
export function indexSessionOnLane(
  epicId: string,
  lane: FakeEpicIndexLane,
): ArtifactIndexSession {
  return createArtifactIndexSession({
    epicId,
    streamClientFactory: indexStreamClientFactory(lane),
    schedule: queueMicrotask,
    now: () => performance.now(),
  });
}
