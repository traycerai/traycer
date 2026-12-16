/** `createArtifactRecordPort`: one handle's artifact records from its index lane's row pins. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { waitFor } from "@testing-library/react";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import type { EpicIndexArtifact } from "@traycer/protocol/host/epic/index-subscribe";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { indexPinOf } from "@/stores/epics/artifact-index/artifact-index-store";
import { indexSessionOnLane } from "@/stores/epics/artifact-index/test-support/index-session-on-lane";
import { createArtifactRecordPort } from "../artifact-record-port";

const EPIC_ID = "epic-record-port";
const ARTIFACT_ID = "artifact-1";

const sessions: ArtifactIndexSession[] = [];

function laneSession(kind: EpicIndexArtifact["kind"]): ArtifactIndexSession {
  const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
  lane.upsert([entryOf(ARTIFACT_ID, { kind })]);
  const session = indexSessionOnLane(EPIC_ID, lane);
  sessions.push(session);
  return session;
}

/** What the handle's controller says now, and who it tells of a change. */
function sourcesOf(initial: {
  readsThroughLane: boolean | null;
  session: ArtifactIndexSession | null;
}) {
  const state = { ...initial };
  const listeners = new Set<() => void>();
  return {
    state,
    listeners,
    changed: () => {
      for (const listener of [...listeners]) listener();
    },
    sources: {
      readsThroughLane: () => state.readsThroughLane,
      session: () => state.session,
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
  };
}

const holds = (session: ArtifactIndexSession): boolean =>
  indexPinOf(session.store.getState(), ARTIFACT_ID) !== null;

afterEach(() => {
  for (const session of sessions.splice(0)) session.dispose();
});

describe("createArtifactRecordPort", () => {
  it("answers nothing for a handle that does not read through the lane, and pending until its session opens or its transport can say", () => {
    const off = sourcesOf({ readsThroughLane: false, session: null });
    const undecided = sourcesOf({ readsThroughLane: null, session: null });
    const unopened = sourcesOf({ readsThroughLane: true, session: null });

    expect(createArtifactRecordPort(off.sources).read(ARTIFACT_ID)).toBeNull();
    expect(
      createArtifactRecordPort(undecided.sources).read(ARTIFACT_ID),
    ).toEqual({ state: "pending" });
    expect(
      createArtifactRecordPort(unopened.sources).read(ARTIFACT_ID),
    ).toEqual({ state: "pending" });
  });

  it("tells its listeners when the lane decision moves from undecided to refused, with no session bound, and then answers nothing", () => {
    const world = sourcesOf({ readsThroughLane: null, session: null });
    const port = createArtifactRecordPort(world.sources);
    const listener = vi.fn<() => void>();
    port.subscribe(listener);
    expect(port.read(ARTIFACT_ID)).toEqual({ state: "pending" });
    listener.mockClear();

    world.state.readsThroughLane = false;
    world.changed();

    expect(listener).toHaveBeenCalledTimes(1);
    expect(port.read(ARTIFACT_ID)).toBeNull();
  });

  it("answers from the row pin once the session holds one", async () => {
    const session = laneSession("spec");
    const port = createArtifactRecordPort(
      sourcesOf({ readsThroughLane: true, session }).sources,
    );

    const release = port.hold(ARTIFACT_ID);

    await waitFor(() =>
      expect(port.read(ARTIFACT_ID)).toEqual({ state: "live", kind: "spec" }),
    );
    release();
  });

  it("takes a hold made before the session opens onto it when it does, and tells its listeners", () => {
    const world = sourcesOf({ readsThroughLane: true, session: null });
    const port = createArtifactRecordPort(world.sources);
    const listener = vi.fn<() => void>();
    port.subscribe(listener);
    const release = port.hold(ARTIFACT_ID);
    const session = laneSession("spec");

    world.state.session = session;
    world.changed();

    expect(holds(session)).toBe(true);
    expect(listener).toHaveBeenCalled();
    release();
  });

  it("moves its holds to the next session when the handle's session is replaced", async () => {
    const first = laneSession("spec");
    const second = laneSession("spec");
    const world = sourcesOf({ readsThroughLane: true, session: first });
    const port = createArtifactRecordPort(world.sources);
    const release = port.hold(ARTIFACT_ID);
    expect(holds(first)).toBe(true);

    world.state.session = second;
    world.changed();

    expect(holds(second)).toBe(true);
    await waitFor(() => expect(holds(first)).toBe(false));
    release();
  });

  it("releases its pin and stops watching the handle when the last hold and listener are gone", async () => {
    const session = laneSession("spec");
    const world = sourcesOf({ readsThroughLane: true, session });
    const port = createArtifactRecordPort(world.sources);
    const stop = port.subscribe(() => undefined);
    const release = port.hold(ARTIFACT_ID);
    expect(holds(session)).toBe(true);
    expect(world.listeners.size).toBe(1);

    release();
    expect(world.listeners.size, "a listener still watches").toBe(1);
    stop();

    await waitFor(() => expect(holds(session)).toBe(false));
    expect(world.listeners.size).toBe(0);
  });
});
