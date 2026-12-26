/**
 * `refreshNegative`: a stale negative answer is asked again, once per answer,
 * and only while the index is confirmed now.
 */
import {
  pinFrameCount,
  waitForPinFrame,
} from "@/stores/epics/artifact-index/test-support/pin-frame";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import {
  entryOf,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { indexPinOf } from "@/stores/epics/artifact-index/artifact-index-store";
import { indexSessionOnLane } from "@/stores/epics/artifact-index/test-support/index-session-on-lane";
import type { ArtifactRecordPort } from "@/stores/epics/open-epic/artifact-record";
import { createArtifactRecordPort } from "../artifact-record-port";

const ARTIFACT_ID = "artifact-refreshed";

const sessions: ArtifactIndexSession[] = [];

interface Rig {
  readonly lane: FakeEpicIndexLane;
  readonly session: ArtifactIndexSession;
  readonly port: ArtifactRecordPort;
  readonly reanswers: { readonly count: () => number };
}

function openRig(lane: FakeEpicIndexLane): Rig {
  const session = indexSessionOnLane("epic-refresh", lane);
  sessions.push(session);
  const reanswer = vi.spyOn(session, "reanswerPin");
  const port = createArtifactRecordPort({
    readsThroughLane: () => true,
    session: () => session,
    subscribe: () => () => undefined,
  });
  return {
    lane,
    session,
    port,
    reanswers: { count: () => reanswer.mock.calls.length },
  };
}

/** Resolves once the session's store satisfies the check. */
function until(
  session: ArtifactIndexSession,
  check: () => boolean,
): Promise<void> {
  return new Promise((resolve) => {
    const test = (): void => {
      if (check()) {
        off();
        resolve();
      }
    };
    const off = session.store.subscribe(test);
    test();
  });
}

async function answered(rig: Rig): Promise<void> {
  await until(
    rig.session,
    () =>
      (indexPinOf(rig.session.store.getState(), ARTIFACT_ID)?.answer ??
        null) !== null,
  );
}

async function flap(rig: Rig): Promise<void> {
  rig.lane.setIndexConfirmed(false);
  await until(rig.session, () => !rig.session.store.getState().indexConfirmed);
  rig.lane.setIndexConfirmed(true);
  await until(rig.session, () => rig.session.store.getState().indexConfirmed);
}

afterEach(() => {
  for (const session of sessions.splice(0)) session.dispose();
});

describe("ArtifactRecordPort.refreshNegative", () => {
  it("does nothing for a live answer", async () => {
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
    lane.upsert([entryOf(ARTIFACT_ID, { kind: "spec" })]);
    const rig = openRig(lane);
    rig.port.hold(ARTIFACT_ID);
    await answered(rig);
    await flap(rig);

    rig.port.refreshNegative(ARTIFACT_ID);

    expect(rig.reanswers.count()).toBe(0);
  });

  it("does nothing for a negative answer the index confirmed now", async () => {
    const rig = openRig(
      new FakeEpicIndexLane({ autoConnect: true, mode: "sync" }),
    );
    rig.port.hold(ARTIFACT_ID);
    await answered(rig);

    rig.port.refreshNegative(ARTIFACT_ID);

    expect(rig.reanswers.count()).toBe(0);
  });

  it("does nothing while the index is not confirmed", async () => {
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
    lane.remove([markerOf(ARTIFACT_ID)]);
    const rig = openRig(lane);
    rig.port.hold(ARTIFACT_ID);
    await answered(rig);
    expect(rig.session.pinAnswerConfirmed(ARTIFACT_ID)).toBe(true);
    const marker = indexPinOf(
      rig.session.store.getState(),
      ARTIFACT_ID,
    )?.answer;
    expect(marker?.state).toBe("deleted");
    // No replacement answer arrives while the old marker is unconfirmed.
    lane.mode = "queued";
    lane.setIndexConfirmed(false);
    await until(
      rig.session,
      () => !rig.session.store.getState().indexConfirmed,
    );
    expect(indexPinOf(rig.session.store.getState(), ARTIFACT_ID)?.answer).toBe(
      marker,
    );
    expect(rig.port.read(ARTIFACT_ID)?.state).toBe("deleted");

    rig.port.refreshNegative(ARTIFACT_ID);

    expect(rig.reanswers.count()).toBe(0);
  });

  it("asks a stale negative once, never again for the same answer, and again for a new stale answer", async () => {
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
    const rig = openRig(lane);
    rig.port.hold(ARTIFACT_ID);
    await answered(rig);
    const before = pinFrameCount(lane, ARTIFACT_ID);
    lane.mode = "queued";
    await flap(rig);
    await waitForPinFrame(lane, ARTIFACT_ID, before + 1);

    rig.port.refreshNegative(ARTIFACT_ID);
    rig.port.refreshNegative(ARTIFACT_ID);
    expect(rig.reanswers.count()).toBe(1);
    expect(rig.session.pinAnswerConfirmed(ARTIFACT_ID)).toBe(false);

    lane.flush();
    await until(rig.session, () => rig.session.pinAnswerConfirmed(ARTIFACT_ID));
    await flap(rig);
    rig.port.refreshNegative(ARTIFACT_ID);
    rig.port.refreshNegative(ARTIFACT_ID);

    expect(rig.reanswers.count()).toBe(2);
  });
});
