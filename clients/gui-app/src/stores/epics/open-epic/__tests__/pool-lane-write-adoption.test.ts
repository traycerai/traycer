/**
 * A pool replacement carries the writes the replaced session still owes. A
 * lane write with no adoption proof is not carried: its waiter is refused, and
 * a lost move is reported for the successor to show. One with complete
 * enqueue evidence is carried, which `pool-lane-write-replacement.test.ts`
 * covers through two real sessions.
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { PoolReplacementAbandonedWriteError } from "@/lib/local-epic-write-outcome";
import { adoptPoolReplacementWrites } from "@/lib/registries/pool-replacement-write-disposition";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { EpicWriteCommandIntent } from "../runtime/epic-write-command";
import { openPoolWriteAdoptionFixture } from "../test-support/pool-write-adoption-fixture";

const TASK_ID = "lane-write-adoption-task";
const VIEWER = "lane-write-adoption-viewer";
const ARTIFACT_IDS = ["a1", "a2", "a3"];

const LANE = {
  pair: "state2Index1",
  authorityEpoch: "lane-epoch",
  baseline: { identity: { kind: "spec", createdAt: 10 }, value: "Original" },
  identity: { kind: "spec", createdAt: 10 },
  destinationChain: null,
} as const;

beforeEach(() => {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: VIEWER, userName: "Test viewer", email: "viewer@example.com" },
      { userId: VIEWER, username: "test-viewer" },
      [],
    );
});

afterEach(() => {
  __getOpenEpicRegistryForTests().disposeAll();
  useAuthStore.getState().setSignedOut();
});

function open(epoch: string) {
  return openPoolWriteAdoptionFixture({
    epoch,
    epicId: TASK_ID,
    userId: VIEWER,
    artifactIds: ARTIFACT_IDS,
    write: () => Promise.resolve({ hostId: POOL_HOST_ID }),
  });
}

async function replace(laneIntent: EpicWriteCommandIntent) {
  const source = open("lane-source");
  const successor = open("lane-successor");
  try {
    source.pause();
    const submit = async (intent: EpicWriteCommandIntent): Promise<string> => {
      const submission = source.handle.store
        .getState()
        .submitWriteCommand(intent);
      if (submission === "busy")
        throw new Error("Expected an idle write field");
      const commandId = await submission;
      if (commandId === null) throw new Error("Expected a queued write");
      return commandId;
    };
    const first = await submit({
      kind: "rename-artifact",
      artifactId: "a1",
      title: "First",
    });
    const last = await submit({
      kind: "rename-artifact",
      artifactId: "a3",
      title: "Last",
    });
    source.fence();
    const state = source.handle.store.getState();
    const evidence = state.poolReplacementWriteEvidence;
    if (evidence === null) throw new Error("Expected replacement evidence");
    const carried = (commandId: string) => {
      const found = state.writeCommands.find(
        (command) => command.commandId === commandId,
      );
      const proof = evidence.find(
        (entry) => entry.command.commandId === commandId,
      );
      if (found === undefined || proof === undefined) {
        throw new Error("Expected a carried write");
      }
      return {
        command: found,
        dispatch: proof.dispatch,
        baseline: proof.baseline,
        ended: proof.ended,
        confirmed: proof.confirmed,
      };
    };
    const lane = {
      command: {
        commandId: "lane-write",
        intent: laneIntent,
        issuedAtMs: 1,
        attempts: 0,
        expectedEntityVersion: null,
      },
      dispatch: "not-sent" as const,
      baseline: null,
      ended: null,
      confirmed: [],
    };
    const settlements = adoptPoolReplacementWrites({
      outgoing: source.handle,
      successor: successor.handle,
      ownsSuccessor: () => true,
      writes: [carried(first), lane, carried(last)],
    });
    return { settlements, first, last, successor };
  } finally {
    source.handle.dispose();
  }
}

it("adopts the state@1 writes around a lane rename, and refuses the rename's waiter", async () => {
  const { settlements, first, last, successor } = await replace({
    kind: "rename-artifact",
    artifactId: "a2",
    title: "Lane",
    lane: LANE,
  });
  try {
    await expect(settlements.get("lane-write")).rejects.toBeInstanceOf(
      PoolReplacementAbandonedWriteError,
    );
    expect(
      successor.handle.store
        .getState()
        .pendingPoolReplacementAdoptions()
        .map((entry) => entry.command.commandId),
    ).toEqual([first, last]);
    expect(
      successor.handle.store.getState().poolReplacementReparentFailures,
    ).toEqual([]);
  } finally {
    successor.handle.dispose();
  }
});

it("reports a lane reparent among the writes the successor lost", async () => {
  const intent: EpicWriteCommandIntent = {
    kind: "reparent-artifact",
    artifactId: "a2",
    parentId: "a1",
    lane: {
      ...LANE,
      destinationChain: [
        {
          artifactId: "a1",
          identity: { kind: "spec", createdAt: 1 },
          parentId: null,
        },
      ],
    },
  };
  const { settlements, successor } = await replace(intent);
  try {
    await expect(settlements.get("lane-write")).rejects.toBeInstanceOf(
      PoolReplacementAbandonedWriteError,
    );
    expect(
      successor.handle.store.getState().poolReplacementReparentFailures,
    ).toEqual([{ state: "abandoned", commandId: "lane-write", intent }]);
  } finally {
    successor.handle.dispose();
  }
});
