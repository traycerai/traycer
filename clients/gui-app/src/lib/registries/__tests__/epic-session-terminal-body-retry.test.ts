import { afterEach, beforeEach, expect, it } from "vitest";
import { act, waitFor } from "@testing-library/react";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  edits,
  makeBodyFromUpdate,
  openReleaseRig,
  refuseBodyLane,
  prepareHeldBodyReleaseWorld,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import {
  assertPoolTaskLanes,
  assertTestFixture,
} from "@/lib/registries/test-support/epic-session-pool-test-support";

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
    name: "terminal-body-retry",
    paragraphs: ["saved"],
    staysOnComputer: false,
    minors: { pool: 5, computer: 5 },
  });
  await rig.type(edits.append(0, "pool edit"));
  await rig.poolAnswers(72, undefined);
  await rig.poolLeaves();
  rig.typeWithoutSending(edits.append(0, "outgoing edit"));
  const epicId = "epic-terminal-body-retry";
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

async function openMountedPool(name: string) {
  const rig = await openReleaseRig({
    name,
    paragraphs: ["saved"],
    staysOnComputer: false,
    minors: { pool: 5, computer: 5 },
  });
  const handle = __getOpenEpicRegistryForTests().peek(`epic-${name}`);
  assertTestFixture(handle, "expected the installed pool");
  const session = rig.transportSpy.sessions.at(-1);
  assertPoolTaskLanes(session, "expected the pool session");
  const body = () => {
    const lane = session.bodyLanes.findLast(
      (item) => item.artifactId === rig.artifactId && !item.closed,
    );
    assertTestFixture(lane, "expected an open pool body lane");
    return lane;
  };
  expect(rig.snapshot().shown).toEqual(["saved"]);
  return { rig, session, handle, body };
}

it.each(["role downgrade", "body move"] as const)(
  "drops the clean mounted pool body after a terminal refusal following a %s",
  async (change) => {
    const { rig, session, handle, body } = await openMountedPool(
      `refused-clean-${change.replace(" ", "-")}`,
    );
    const first = body();
    if (change === "role downgrade") {
      expect(handle.store.getState().permissionRole).toBe("owner");
      act(() =>
        session.status.onTransition(
          {
            kind: "permissionChanged",
            hasBinaryPayload: false,
            authorityEpoch: first.authorityEpoch,
            securityEpoch: 1,
            permissionRole: "editor",
          },
          true,
        ),
      );
      await waitFor(() =>
        expect(handle.store.getState().permissionRole).toBe("editor"),
      );
    } else {
      act(() =>
        first.callbacks.onUnavailable({
          kind: "unavailable",
          hasBinaryPayload: false,
          artifactId: first.artifactId,
          authorityEpoch: first.authorityEpoch,
          code: "bodyMoved",
          terminal: true,
          reason: "the pool moved this document",
        }),
      );
      await waitFor(() => expect(body()).not.toBe(first));
      expect(rig.snapshot().shown).toEqual(["saved"]);
    }
    const refused = body();
    refuseBodyLane(refused);
    await waitFor(() => {
      expect(
        handle.store.getState().getArtifactBodyAvailability(rig.artifactId),
      ).toBe("unavailable");
      expect(
        handle.store.getState().isArtifactBodyReconnecting(rig.artifactId),
      ).toBe(false);
      expect(rig.snapshot().shown).toBeNull();
    });
    expect(session.bodyLanes.filter((item) => !item.closed)).toHaveLength(0);
  },
);

it("preserves an unanswered pool edit after a terminal refusal", async () => {
  const { rig, handle, body } = await openMountedPool("refused-dirty-pool");
  await rig.type(edits.append(0, "pending"));
  expect(rig.poolDelivery().inFlight).toBe(true);
  refuseBodyLane(body());
  await waitFor(() => {
    expect(
      handle.store.getState().getArtifactBodyAvailability(rig.artifactId),
    ).toBe("unavailable");
    expect(
      handle.store.getState().isArtifactBodyReconnecting(rig.artifactId),
    ).toBe(true);
  });
  expect(rig.snapshot()).toMatchObject({
    shown: ["saved pending"],
    unsynced: true,
  });
});

it.each(["finish", "cancel"] as const)(
  "keeps a refused clean incumbent writable while a pending move can %s",
  async (outcome) => {
    const name = `pending-return-refusal-${outcome}`;
    const { rig, handle, body } = await openMountedPool(name);
    const before = handle.store.getState().getArtifactFragment(rig.artifactId);
    assertTestFixture(before, "expected the mounted incumbent");
    const authority = rig.poolSavedUpdate();
    await rig.beginComputerReturn();
    expect(
      getEpicSessionController().readEntryStatusForTests(`epic-${name}`)
        ?.hasPendingSuccessor,
    ).toBe(true);
    refuseBodyLane(body());
    await waitFor(() =>
      expect(
        handle.store.getState().artifactRooms.stateByArtifactId[rig.artifactId],
      ).toBe("unavailable"),
    );
    expect(handle.store.getState().getArtifactFragment(rig.artifactId)).toBe(
      before,
    );
    expect(
      handle.store.getState().isArtifactBodyReconnecting(rig.artifactId),
    ).toBe(true);
    expect(
      handle.store.getState().displayedWriterByArtifactId[rig.artifactId],
    ).toBe("writable");
    if (outcome === "cancel") {
      await rig.abandonComputerReturn();
      await waitFor(() => {
        expect(
          handle.store.getState().isArtifactBodyReconnecting(rig.artifactId),
        ).toBe(false);
        expect(rig.snapshot().shown).toBeNull();
      });
    } else {
      await rig.type(edits.append(0, "late"));
      expect(rig.snapshot().shown).toEqual(["saved late"]);
      await rig.poolLeaves();
      await rig.computerSeeds({
        paragraphs: ["saved"],
        makeBody: makeBodyFromUpdate(authority),
        position: 71,
      });
      await rig.reaches({ text: ["saved late"], order: "exact" });
    }
  },
);
