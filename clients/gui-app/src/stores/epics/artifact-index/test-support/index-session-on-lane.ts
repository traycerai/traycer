import type { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { indexStreamClientFactory } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import {
  createArtifactIndexSession,
  type ArtifactIndexSession,
} from "@/stores/epics/artifact-index/artifact-index-session";
import type { ArtifactIndexReadMarksPort } from "@/stores/epics/artifact-index/artifact-index-read-sync";

/** A read-marks port that keeps none: the device has read nothing and records nothing. */
const NO_READ_MARKS: ArtifactIndexReadMarksPort = {
  read: () => null,
  subscribe: () => () => undefined,
  applyStanding: () => undefined,
  record: () => undefined,
};

/** An index session for `epicId` on `lane`, with no device read marks. The caller disposes it. */
export function indexSessionOnLane(
  epicId: string,
  lane: FakeEpicIndexLane,
): ArtifactIndexSession {
  return createArtifactIndexSession({
    epicId,
    streamClientFactory: indexStreamClientFactory(lane),
    readMarks: NO_READ_MARKS,
    schedule: queueMicrotask,
    now: () => performance.now(),
  });
}
