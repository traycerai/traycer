/** `createArtifactRecordPort`: one handle's artifact records from its index lane's row pins. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { waitFor } from "@testing-library/react";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import {
  ROOT_LEVEL,
  entryOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import type { EpicIndexArtifact } from "@traycer/protocol/host/epic/index-subscribe";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import {
  applyIndexLevelChanged,
  canonicalIndexLevelKey,
  indexPinOf,
} from "@/stores/epics/artifact-index/artifact-index-store";
import { indexSessionOnLane } from "@/stores/epics/artifact-index/test-support/index-session-on-lane";
import { createArtifactRecordPort } from "../artifact-record-port";

const EPIC_ID = "epic-record-port";
const ARTIFACT_ID = "artifact-1";
const SPEC_IDENTITY = { kind: "spec", createdAt: 1 } as const;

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

  describe("the pinned row, the listed artifact and the authority", () => {
    it("answers a live pin's row, and none while the pin is pending", async () => {
      const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "queued" });
      lane.upsert([entryOf(ARTIFACT_ID, { kind: "spec" })]);
      const session = indexSessionOnLane(EPIC_ID, lane);
      sessions.push(session);
      const port = createArtifactRecordPort(
        sourcesOf({ readsThroughLane: true, session }).sources,
      );

      const release = port.hold(ARTIFACT_ID);
      expect(port.pinnedRow(ARTIFACT_ID)).toBeNull();

      await waitFor(() => {
        lane.flush();
        expect(port.pinnedRow(ARTIFACT_ID)?.artifact.id).toBe(ARTIFACT_ID);
      });
      release();
    });

    it("answers no row for a pin whose answer is only its previous one", async () => {
      const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
      lane.upsert([entryOf(ARTIFACT_ID, { kind: "spec" })]);
      const session = indexSessionOnLane(EPIC_ID, lane);
      sessions.push(session);
      const port = createArtifactRecordPort(
        sourcesOf({ readsThroughLane: true, session }).sources,
      );
      const release = port.hold(ARTIFACT_ID);
      await waitFor(() => expect(port.pinnedRow(ARTIFACT_ID)).not.toBeNull());

      lane.session.drop();

      expect(port.read(ARTIFACT_ID)).toEqual({ state: "pending" });
      expect(port.pinnedRow(ARTIFACT_ID)).toBeNull();
      release();
    });

    it("answers a listed artifact from a current range, and none once the range is stale", async () => {
      const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
      lane.upsert([entryOf(ARTIFACT_ID, { kind: "spec" })]);
      const session = indexSessionOnLane(EPIC_ID, lane);
      sessions.push(session);
      const port = createArtifactRecordPort(
        sourcesOf({ readsThroughLane: true, session }).sources,
      );
      expect(port.listedArtifact(ARTIFACT_ID)).toBeNull();
      const hold = session.holdLevel(ROOT_LEVEL);
      hold.setWindow({ start: 0, end: 10 });
      await waitFor(() =>
        expect(port.listedArtifact(ARTIFACT_ID)?.id).toBe(ARTIFACT_ID),
      );

      session.store.setState(
        applyIndexLevelChanged(
          session.store.getState(),
          canonicalIndexLevelKey(ROOT_LEVEL),
          "r-newer",
          { total: 1, folders: 0 },
        ),
      );

      expect(port.listedArtifact(ARTIFACT_ID)).toBeNull();
      hold.release();
    });

    it("says whether a current level lists the artifact under a parent", async () => {
      const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
      lane.upsert([entryOf("p", {}), entryOf(ARTIFACT_ID, { parentId: "p" })]);
      const session = indexSessionOnLane(EPIC_ID, lane);
      sessions.push(session);
      const port = createArtifactRecordPort(
        sourcesOf({ readsThroughLane: true, session }).sources,
      );
      expect(port.listedUnder(ARTIFACT_ID, "p", SPEC_IDENTITY)).toBe(false);
      const hold = session.holdLevel({
        position: { kind: "artifact", artifactId: "p" },
        sort: ROOT_LEVEL.sort,
      });
      hold.setWindow({ start: 0, end: 10 });
      await waitFor(() =>
        expect(port.listedUnder(ARTIFACT_ID, "p", SPEC_IDENTITY)).toBe(true),
      );

      expect(port.listedUnder(ARTIFACT_ID, "q", SPEC_IDENTITY)).toBe(false);
      expect(port.listedUnder(ARTIFACT_ID, null, SPEC_IDENTITY)).toBe(false);
      hold.release();
    });

    it("does not say it of a listed row of another artifact under the id", async () => {
      const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
      lane.upsert([
        entryOf("p", {}),
        entryOf(ARTIFACT_ID, { parentId: "p", createdAt: 2 }),
      ]);
      const session = indexSessionOnLane(EPIC_ID, lane);
      sessions.push(session);
      const port = createArtifactRecordPort(
        sourcesOf({ readsThroughLane: true, session }).sources,
      );
      const hold = session.holdLevel({
        position: { kind: "artifact", artifactId: "p" },
        sort: ROOT_LEVEL.sort,
      });
      hold.setWindow({ start: 0, end: 10 });
      await waitFor(() =>
        expect(
          port.listedUnder(ARTIFACT_ID, "p", { kind: "spec", createdAt: 2 }),
        ).toBe(true),
      );

      expect(port.listedUnder(ARTIFACT_ID, "p", SPEC_IDENTITY)).toBe(false);
      hold.release();
    });

    it("does not say it of a stale range, or of a handle that reads its projection", async () => {
      const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
      lane.upsert([entryOf("p", {}), entryOf(ARTIFACT_ID, { parentId: "p" })]);
      const session = indexSessionOnLane(EPIC_ID, lane);
      sessions.push(session);
      const port = createArtifactRecordPort(
        sourcesOf({ readsThroughLane: true, session }).sources,
      );
      const projection = createArtifactRecordPort(
        sourcesOf({ readsThroughLane: false, session }).sources,
      );
      const key = {
        position: { kind: "artifact" as const, artifactId: "p" },
        sort: ROOT_LEVEL.sort,
      };
      const hold = session.holdLevel(key);
      hold.setWindow({ start: 0, end: 10 });
      await waitFor(() =>
        expect(port.listedUnder(ARTIFACT_ID, "p", SPEC_IDENTITY)).toBe(true),
      );
      expect(projection.listedUnder(ARTIFACT_ID, "p", SPEC_IDENTITY)).toBe(
        false,
      );

      session.store.setState(
        applyIndexLevelChanged(
          session.store.getState(),
          canonicalIndexLevelKey(key),
          "r-newer",
          { total: 1, folders: 0 },
        ),
      );

      expect(port.listedUnder(ARTIFACT_ID, "p", SPEC_IDENTITY)).toBe(false);
      hold.release();
    });

    it("answers the index session's authority epoch", async () => {
      const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
      lane.upsert([entryOf(ARTIFACT_ID, { kind: "spec" })]);
      const session = indexSessionOnLane(EPIC_ID, lane);
      sessions.push(session);
      const port = createArtifactRecordPort(
        sourcesOf({ readsThroughLane: true, session }).sources,
      );
      const release = port.hold(ARTIFACT_ID);
      await waitFor(() => expect(port.authorityEpoch()).not.toBeNull());

      expect(port.authorityEpoch()).toBe(
        session.store.getState().authorityEpoch,
      );
      lane.changeAuthorityEpoch("epoch-2");
      await waitFor(() => expect(port.authorityEpoch()).toBe("epoch-2"));
      release();
    });

    it("answers none of the three for a handle that reads its projection, or has no session yet", () => {
      const session = laneSession("spec");
      const projection = createArtifactRecordPort(
        sourcesOf({ readsThroughLane: false, session }).sources,
      );
      const unopened = createArtifactRecordPort(
        sourcesOf({ readsThroughLane: true, session: null }).sources,
      );

      for (const port of [projection, unopened]) {
        expect(port.pinnedRow(ARTIFACT_ID)).toBeNull();
        expect(port.listedArtifact(ARTIFACT_ID)).toBeNull();
        expect(port.authorityEpoch()).toBeNull();
      }
    });
  });
});
