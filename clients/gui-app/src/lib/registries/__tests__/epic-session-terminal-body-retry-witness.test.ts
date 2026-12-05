import { afterEach, beforeEach, expect, it } from "vitest";
import { waitFor } from "@testing-library/react";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  edits,
  openReleaseRig,
  refuseBodyLane,
  prepareHeldBodyReleaseWorld,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import { assertTestFixture } from "@/lib/registries/test-support/epic-session-pool-test-support";

let restore: (() => void) | null = null;
beforeEach(() => {
  restore = prepareHeldBodyReleaseWorld();
});
afterEach(() => {
  restore?.();
  restore = null;
});

it("keeps an outgoing edit held through terminal candidate refusals until a new-GUID seed arrives", async () => {
  const rig = await openReleaseRig({
    name: "terminal-body-retry-witness",
    paragraphs: ["saved"],
    staysOnComputer: false,
    minors: { pool: 5, computer: 5 },
  });
  await rig.type(edits.append(0, "pool edit"));
  await rig.poolAnswers(72, undefined);
  await rig.poolLeaves();
  rig.typeWithoutSending(edits.append(0, "outgoing edit"));
  const epicId = "epic-terminal-body-retry-witness";
  const source = __getOpenEpicRegistryForTests().peek(epicId);
  assertTestFixture(source, "expected outgoing pool editor");
  const owed = source.readOwedBodyCuts?.(rig.artifactId).at(-1);
  assertTestFixture(owed, "expected outgoing pool edit");
  rig.computerStopsAnswering();
  await rig.computerSeeds({
    paragraphs: ["saved pool edit"],
    position: 72,
    beforeSeed: async ({ lane, guid }) => {
      const session = rig.transportSpy.sessions[2];
      assertTestFixture(session, "expected computer candidate session");
      const lanes = () =>
        session.bodyLanes.filter((item) => item.artifactId === rig.artifactId);
      const held = __getOpenEpicRegistryForTests().heldArtifactBody(
        epicId,
        rig.artifactId,
      );
      assertTestFixture(
        held,
        "expected outgoing body held before candidate seed",
      );
      expect(owed.isOwed()).toBe(true);
      const countBeforeFirst = lanes().length;
      refuseBodyLane(lane);
      await waitFor(() => expect(lanes()).toHaveLength(countBeforeFirst + 1));
      const reopened = lanes().at(-1);
      assertTestFixture(reopened, "expected automatic body retry");
      expect(reopened.authorityEpoch).toBe(lane.authorityEpoch);
      expect(held.source.mountedBodyIds?.()).toContain(rig.artifactId);
      refuseBodyLane(reopened);
      await rig.flushComputerWorker();
      expect(lanes()).toHaveLength(countBeforeFirst + 1);
      expect(held.source.mountedBodyIds?.()).toContain(rig.artifactId);

      await rig.reconnectComputerControl();
      await waitFor(() => expect(lanes()).toHaveLength(countBeforeFirst + 2));
      const afterReconnect = lanes().at(-1);
      assertTestFixture(
        afterReconnect,
        "expected body retry after control reconnect",
      );
      expect(afterReconnect.authorityEpoch).toBe(lane.authorityEpoch);
      expect(held.source.mountedBodyIds?.()).toContain(rig.artifactId);
      refuseBodyLane(afterReconnect);
      await waitFor(() => expect(lanes()).toHaveLength(countBeforeFirst + 3));
      const beforeControl = lanes().at(-1);
      assertTestFixture(
        beforeControl,
        "expected automatic retry on reconnected control",
      );
      await rig.reconnectComputerControl();
      expect(lanes()).toHaveLength(countBeforeFirst + 3);
      refuseBodyLane(beforeControl);
      await waitFor(() => expect(lanes()).toHaveLength(countBeforeFirst + 4));
      const final = lanes().at(-1);
      assertTestFixture(
        final,
        "expected a demand after the second control reconnect",
      );
      expect(owed.isOwed()).toBe(true);
      return { lane: final, guid: `${guid}-body-only-reseed` };
    },
  });
  expect(owed.isOwed()).toBe(true);
  await rig.computerReplayLastWriteAndAcknowledge();
  await rig.reaches({
    text: ["saved pool edit outgoing edit"],
    order: "exact",
  });
  expect(owed.isOwed()).toBe(false);
  expect(rig.snapshot().computerWrites).toBe(1);
}, 20_000);
