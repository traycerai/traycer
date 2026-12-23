import { act } from "@testing-library/react";
import { expect, it, onTestFinished } from "vitest";
import * as Y from "yjs";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  edits,
  openReleaseRig,
  prepareHeldBodyReleaseWorld,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import { assertTestFixture } from "@/lib/registries/test-support/epic-session-pool-test-support";
import { encodeBase64 } from "@/stores/epics/open-epic/runtime/dirty-watermark";

it("retires only the offered cut when its ACK follows a retryable body reseed", async () => {
  onTestFinished(prepareHeldBodyReleaseWorld());
  const name = "pool-retryable-reseed-ack";
  const rig = await openReleaseRig({
    name,
    paragraphs: ["base"],
    minors: { pool: 5, computer: 5 },
    staysOnComputer: false,
  });
  const { artifactId } = rig;
  const handle = __getOpenEpicRegistryForTests().peek(`epic-${name}`);
  const poolSession = rig.transportSpy.sessions.at(1);
  assertTestFixture(handle, "expected the pool handle");
  assertTestFixture(poolSession, "expected the pool session");
  const lane = poolSession.bodyLanes.findLast(
    (candidate) => candidate.artifactId === artifactId && !candidate.closed,
  );
  assertTestFixture(lane, "expected the pool body lane");
  const owedSequences = () =>
    handle.readOwedBodyCuts?.(artifactId).map(({ sequence }) => sequence);

  await rig.type(edits.append(0, "offered"));
  const offered = lane.updates[0];
  assertTestFixture(offered, "expected the first wire write");
  await rig.type(edits.append(0, "queued-first"));
  await rig.type(edits.append(0, "queued-second"));
  const fullText = ["base offered queued-first queued-second"];
  expect(lane.updates).toHaveLength(1);
  expect(owedSequences()).toEqual([1, 2, 3]);

  act(() =>
    lane.callbacks.onUnavailable({
      kind: "unavailable",
      hasBinaryPayload: false,
      authorityEpoch: lane.authorityEpoch,
      artifactId,
      code: "bodyUnavailable",
      reason: "temporary loss of body service",
      terminal: false,
    }),
  );
  await rig.send();

  const seed = rig.poolSavedUpdate();
  act(() =>
    lane.callbacks.onDoc(
      {
        kind: "doc",
        hasBinaryPayload: true,
        authorityEpoch: lane.authorityEpoch,
        artifactId,
        docGuid: offered.docGuid,
        stateVectorBase64: encodeBase64(Y.encodeStateVectorFromUpdate(seed)),
        publishedSeq: 70,
      },
      seed,
    ),
  );
  await rig.send();
  expect(lane.closed).toBe(false);
  expect(lane.updates).toHaveLength(1);
  expect(rig.snapshot()).toMatchObject({
    pool: ["base"],
    shown: fullText,
    unsynced: true,
  });
  expect(rig.poolDelivery()).toEqual({
    inFlight: true,
    owed: true,
    confirmed: null,
  });

  await rig.poolAnswers(71, 1);
  expect.soft(owedSequences()).toEqual([2, 3]);
  expect.soft(rig.poolDelivery()).toEqual({
    inFlight: true,
    owed: true,
    confirmed: { publishedSeq: 71, revision: 1 },
  });
  expect(rig.snapshot()).toMatchObject({
    pool: ["base offered"],
    shown: fullText,
    unsynced: true,
  });
  expect(lane.updates).toHaveLength(2);

  await rig.poolAnswers(72, 1);
  expect(owedSequences()).toEqual([]);
  expect(rig.poolDelivery()).toEqual({
    inFlight: false,
    owed: false,
    confirmed: { publishedSeq: 72, revision: 3 },
  });
  expect(rig.snapshot()).toMatchObject({
    pool: fullText,
    shown: fullText,
    poolWrites: 2,
    unsynced: false,
  });
});
