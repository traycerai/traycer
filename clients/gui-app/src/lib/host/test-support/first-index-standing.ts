/**
 * A task of an index-lane rig that is open while none of its indexes has been
 * confirmed yet, which is how each paged task starts.
 *
 *   const start = holdFirstStanding(rig.lane, EPIC_ID, "unconfirmed");
 *   render(..., { wrapper: rig.Wrapper });
 *   await start.opened();
 *   act(start.stand); // the first confirmation
 *
 * Call it before the task opens, and `restore` before `disposeIndexLaneRig`.
 */
import { waitFor } from "@testing-library/react";
import type { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { installPagedIndexLane } from "@/lib/host/test-support/index-lane-session-rig";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";

/** Whether the task has yet to say it is paged, or has said so and waits. */
export type StartingTask = "unnamed" | "unconfirmed";

export interface FirstIndexStanding {
  /** Resolves once the task is open in that state. */
  readonly opened: () => Promise<void>;
  /** Brings the index's first confirmation. */
  readonly stand: () => void;
  readonly restore: () => void;
}

export function holdFirstStanding(
  lane: FakeEpicIndexLane,
  epicId: string,
  task: StartingTask,
): FirstIndexStanding {
  const unserved =
    task === "unnamed" ? installPagedIndexLane(lane, "byHand") : null;
  if (unserved === null) lane.setIndexConfirmed(false);
  return {
    opened: () =>
      waitFor(() => {
        const handle = __getOpenEpicRegistryForTests().peek(epicId);
        if (handle === null) throw new Error("the task has not opened");
        const mode = handle.store.getState().artifactRecordMode;
        const named = mode?.pair ?? null;
        if (named !== (unserved === null ? "state2Index1" : null))
          throw new Error("the task is not in the asked state");
        if (unserved !== null && unserved.tasks.length === 0)
          throw new Error("the task's lanes have not opened");
        if (
          getEpicSessionController().readArtifactIndexDisplaySession(epicId) !==
          null
        )
          throw new Error("the task's index has already stood");
      }),
    stand: () => {
      if (unserved === null) lane.setIndexConfirmed(true);
      else unserved.serveCurrentEpoch();
    },
    restore: () => unserved?.restore(),
  };
}
