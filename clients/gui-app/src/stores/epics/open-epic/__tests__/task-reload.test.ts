/**
 * A task that is on screen stays there while it loads again: the last known
 * records are kept until the new snapshot replaces them in one step, unless
 * the reason for loading again takes the task away from this person.
 */
import { createElement, type ReactNode } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useEpicSyncPillState } from "@/lib/epic-selectors";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import {
  announceAuthorityEpoch,
  openServedSession,
  reloadSpec,
  replaceRows,
  settleSession,
} from "../test-support/task-reload-rig";
import { absentLaneUnaries } from "../test-support/absent-lane-unaries";
import { openStoreForTest } from "../test-support/open-store-for-test";
import {
  createLaneSessionDriver,
  laneStatusSnapshot,
  laneTask,
  LIVE_TASK,
  type LaneServedSession,
} from "../test-support/lane-session-fixture";
import { epicStatusSubscribeServerFrameSchemaV13 } from "@traycer/protocol/host/epic/status-subscribe";
import { showsTask } from "../task-reload";
import type { OpenEpicState } from "../store";

const EPIC_ID = "epic-task-reload";
const OLD_ROWS = [reloadSpec("kept", "Kept"), reloadSpec("gone", "Gone")];
const NEW_ROWS = [reloadSpec("kept", "Renamed"), reloadSpec("new", "New")];
const OLD = ["gone:Gone", "kept:Kept"];
const NEW = ["kept:Renamed", "new:New"];

interface Seen {
  readonly loaded: boolean;
  readonly shown: boolean;
  readonly rows: readonly string[];
}

function observe(state: OpenEpicState): Seen {
  return {
    loaded: state.snapshotLoaded,
    shown: showsTask(state),
    rows: state.artifacts.allIds
      .map((id) => `${id}:${state.artifacts.byId[id].title}`)
      .toSorted(),
  };
}

function now(session: LaneServedSession): Seen {
  return observe(session.handle.store.getState());
}

/** Every state the store publishes from here on, in order. */
function recordStates(session: LaneServedSession): Seen[] {
  const seen: Seen[] = [];
  session.handle.store.subscribe((state) => {
    seen.push(observe(state));
  });
  return seen;
}

/** States that are neither wholly the old rows nor wholly the new ones. */
function broken(seen: readonly Seen[]): Seen[] {
  const whole = [OLD.join(), NEW.join()];
  return seen.filter(
    (state) => !state.shown || !whole.includes(state.rows.join()),
  );
}

let opened: LaneServedSession | null = null;

afterEach(() => {
  cleanup();
  opened?.handle.dispose();
  opened = null;
});

async function openShownTask(): Promise<LaneServedSession> {
  opened = await openServedSession(EPIC_ID, OLD_ROWS);
  expect(now(opened)).toEqual({ loaded: true, shown: true, rows: OLD });
  return opened;
}

describe("a shown task loading again", () => {
  it("keeps the old rows from the new authority epoch until its records land", async () => {
    const session = await openShownTask();
    const seen = recordStates(session);

    announceAuthorityEpoch(session, "epoch-2", "editor");
    await settleSession(session);
    expect(now(session)).toEqual({ loaded: false, shown: true, rows: OLD });

    replaceRows(session, {
      authorityEpoch: "epoch-2",
      basis: "authorityEpochChanged",
      rows: NEW_ROWS,
    });
    await settleSession(session);
    expect(now(session)).toEqual({ loaded: true, shown: true, rows: NEW });
    expect(broken(seen)).toEqual([]);
  });

  it("replaces the rows in one step after resumeTooOld", async () => {
    const session = await openShownTask();
    const seen = recordStates(session);

    replaceRows(session, {
      authorityEpoch: "epoch-1",
      basis: "resumeTooOld",
      rows: NEW_ROWS,
    });
    await settleSession(session);

    expect(now(session)).toEqual({ loaded: true, shown: true, rows: NEW });
    expect(broken(seen)).toEqual([]);
  });

  it("keeps the old rows through a second drop and a third epoch in the gap", async () => {
    const session = await openShownTask();
    announceAuthorityEpoch(session, "epoch-2", "editor");
    await settleSession(session);
    const gap = { loaded: false, shown: true, rows: OLD };
    expect(now(session)).toEqual(gap);
    const seen = recordStates(session);

    for (const status of ["reconnecting", "open"] as const) {
      session.lanes
        .statusCallbacks()
        .onConnectionStatus(status, null, null, null);
      session.lanes
        .stateCallbacks()
        .onConnectionStatus(status, null, null, null);
      await settleSession(session);
      expect(now(session)).toEqual(gap);
    }
    announceAuthorityEpoch(session, "epoch-3", "editor");
    await settleSession(session);
    expect(now(session)).toEqual(gap);
    expect(seen.filter((state) => !state.shown || state.loaded)).toEqual([]);

    replaceRows(session, {
      authorityEpoch: "epoch-3",
      basis: "authorityEpochChanged",
      rows: NEW_ROWS,
    });
    await settleSession(session);
    expect(now(session)).toEqual({ loaded: true, shown: true, rows: NEW });
    expect(broken(seen)).toEqual([]);
  });

  it("keeps the old rows beside the error of a failed reload, until Retry loads the task again", async () => {
    const session = await openShownTask();
    announceAuthorityEpoch(session, "epoch-2", "editor");
    await settleSession(session);

    session.lanes.stateCallbacks().onConnectionStatus(
      "closed",
      {
        kind: "fatalError",
        details: {
          code: "INTERNAL",
          retryable: false,
          reason: "records failed",
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
        signInVerdict: null,
      },
      null,
      null,
    );
    await settleSession(session);
    expect(now(session)).toEqual({ loaded: false, shown: true, rows: OLD });
    expect(session.handle.store.getState().snapshotFetchError).not.toBeNull();

    session.handle.store.getState().requestFreshSnapshot();
    await settleSession(session);
    expect(now(session)).toEqual({ loaded: false, shown: false, rows: [] });

    session.lanes.serve(
      laneTask({ authorityEpoch: "epoch-2", artifactRecords: NEW_ROWS }),
    );
    await settleSession(session);
    expect(now(session)).toEqual({ loaded: true, shown: true, rows: NEW });
    expect(session.handle.store.getState().snapshotFetchError).toBeNull();
  });

  it("takes the task off screen while a fresh snapshot it asked for is on its way", async () => {
    const session = await openShownTask();

    session.handle.store.getState().requestFreshSnapshot();
    await settleSession(session);
    expect(now(session)).toEqual({ loaded: false, shown: false, rows: [] });

    session.lanes.serve(laneTask({ artifactRecords: NEW_ROWS }));
    await settleSession(session);
    expect(now(session)).toEqual({ loaded: true, shown: true, rows: NEW });
  });

  it("shows nothing of a task that has never loaded", async () => {
    const lanes = createLaneSessionDriver({
      unaries: absentLaneUnaries(),
      onLanesOpened: null,
    });
    const handle = openStoreForTest({
      epicId: EPIC_ID,
      userId: null,
      factories: lanes.factories,
      writeCommand: null,
    });
    opened = { handle, lanes };
    const seen = recordStates(opened);
    lanes.statusCallbacks().onConnectionStatus("open", null, null, null);
    lanes.stateCallbacks().onConnectionStatus("open", null, null, null);

    announceAuthorityEpoch(opened, "epoch-1", "editor");
    await settleSession(opened);
    announceAuthorityEpoch(opened, "epoch-2", "editor");
    await settleSession(opened);
    opened.handle.store.getState().requestFreshSnapshot();
    await settleSession(opened);

    expect(seen.length).toBeGreaterThan(0);
    expect(seen.filter((state) => state.shown)).toEqual([]);
  });
});

describe("the sync light of a shown task loading again", () => {
  it("reads reloading until the new records arrive", async () => {
    const session = await openShownTask();
    const wrapper = (props: { readonly children: ReactNode }): ReactNode =>
      createElement(
        EpicSessionContext.Provider,
        { value: session.handle },
        props.children,
      );
    const light = renderHook(() => useEpicSyncPillState(), { wrapper });
    expect(light.result.current).toBe("synced");

    await act(async () => {
      announceAuthorityEpoch(session, "epoch-2", "editor");
      await settleSession(session);
    });
    expect(light.result.current).toBe("reloading");

    await act(async () => {
      replaceRows(session, {
        authorityEpoch: "epoch-2",
        basis: "authorityEpochChanged",
        rows: NEW_ROWS,
      });
      await settleSession(session);
    });
    expect(light.result.current).toBe("synced");
  });
});

describe("what ends a shown task while it loads again", () => {
  /** The shown task, in the gap after a new authority epoch. */
  async function openReloadingTask(): Promise<LaneServedSession> {
    const session = await openShownTask();
    announceAuthorityEpoch(session, "epoch-2", "editor");
    await settleSession(session);
    expect(now(session)).toEqual({ loaded: false, shown: true, rows: OLD });
    return session;
  }

  /** A later reload must not bring back what the ending took away. */
  async function reloadAgain(session: LaneServedSession): Promise<void> {
    announceAuthorityEpoch(session, "epoch-3", "editor");
    await settleSession(session);
    expect(now(session)).toEqual({ loaded: false, shown: false, rows: [] });
    session.handle.store.getState().requestFreshSnapshot();
    await settleSession(session);
    expect(now(session)).toEqual({ loaded: false, shown: false, rows: [] });
  }

  it("lost access", async () => {
    const session = await openReloadingTask();
    const frame = epicStatusSubscribeServerFrameSchemaV13.parse({
      kind: "permissionChanged",
      hasBinaryPayload: false,
      authorityEpoch: "epoch-2",
      securityEpoch: 1,
      permissionRole: null,
    });
    if (frame.kind !== "permissionChanged") throw new Error(frame.kind);

    session.lanes.statusCallbacks().onTransition(frame, true);
    await settleSession(session);

    expect(session.handle.store.getState().accessLost).toBe(true);
    expect(now(session).shown).toBe(false);
    await reloadAgain(session);
  });

  it("the task deleted", async () => {
    const session = await openReloadingTask();

    session.lanes.statusCallbacks().onSnapshot(
      laneStatusSnapshot({
        authorityEpoch: "epoch-2",
        permissionRole: null,
        deletion: {
          state: "deleted",
          attribution: {
            deletedByDisplayName: "Dana",
            deletedByTraycerUserId: "user-dana",
          },
        },
        chatMigrationGeneration: null,
      }),
      true,
    );
    await settleSession(session);

    expect(session.handle.store.getState().epicDeleted).not.toBeNull();
    expect(now(session).shown).toBe(false);
    await reloadAgain(session);
  });

  it("access taken away under a new security epoch, which drops the old rows at once", async () => {
    const session = await openReloadingTask();

    session.lanes.statusCallbacks().onSnapshot(
      {
        ...laneStatusSnapshot({
          authorityEpoch: "epoch-2",
          permissionRole: null,
          deletion: LIVE_TASK,
          chatMigrationGeneration: null,
        }),
        securityEpoch: 2,
      },
      true,
    );
    await settleSession(session);

    expect(now(session)).toEqual({ loaded: false, shown: false, rows: [] });
    await reloadAgain(session);
  });
});
