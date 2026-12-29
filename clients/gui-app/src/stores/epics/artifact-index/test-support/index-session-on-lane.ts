import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { indexStreamClientFactory } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { createArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-stream-session";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";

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

/**
 * Resolves once the session has stated the task's deletions. The server
 * leads a new subscription with the deletions cue; the session moves it as
 * it reads the frame, so the store says when it has connected.
 */
export function deletionsStated(session: ArtifactIndexSession): Promise<void> {
  return new Promise<void>((resolve) => {
    if (session.store.getState().deletionsCue > 0) {
      resolve();
      return;
    }
    const stop = session.store.subscribe((state) => {
      if (state.deletionsCue === 0) return;
      stop();
      resolve();
    });
  });
}

/**
 * An index session for `epicId` on a new lane, connected and past the
 * deletions cue the server leads with. The caller disposes the session.
 */
export async function connectedIndexSession(epicId: string): Promise<{
  readonly lane: FakeEpicIndexLane;
  readonly session: ArtifactIndexSession;
}> {
  const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
  const session = indexSessionOnLane(epicId, lane);
  session.acquirePin("warm-up", "row");
  await deletionsStated(session);
  if (lane.sessions.length !== 1)
    throw new Error("the lane did not open exactly one subscription");
  return { lane, session };
}
