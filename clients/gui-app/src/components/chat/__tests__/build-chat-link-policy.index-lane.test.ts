/**
 * A chat link clicked while a paged task is held, over the real session
 * controller, registry, index lane and projection wait. A workspace probe
 * finds the linked file inside the task's artifact tree, so the click opens
 * its artifact once the task's authority is back. Only the probe and the path
 * lookup are scripted.
 */
import { QueryClient } from "@tanstack/react-query";
import { act, cleanup, waitFor } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import type { ResolveArtifactByPathResult } from "@traycer/protocol/host/epic/unary-schemas";
import {
  buildChatLinkPolicy,
  type ChatLinkPolicyDeps,
} from "@/components/chat/build-chat-link-policy";
import type { FetchResolveArtifactByPathArgs } from "@/lib/host/resolve-artifact-by-path";
import { __syncEpicParkingOpenTabsForTests } from "@/lib/epics/epic-parking-open-tabs";
import { __resetEpicParkingForTests } from "@/lib/epics/epic-parking";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import {
  __getOpenEpicRegistryForTests,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import {
  defaultTestEpicSessionEnvironment,
  installTestEpicSessionEnvironment,
  installTestLaneEpicSessions,
  openTestEpicTab,
  setTestArtifactIndexLane,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import { resetFakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import {
  laneArtifactRecord,
  laneTask,
  servePagedTask,
  type LaneSessionDriver,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";

import {
  createFileReadHostClient,
  readsOfFiles,
} from "./file-read-host-client";

const EPIC_ID = "epic-held-link";
const HOST_ID = "host-a";
const PHASES = ["path is resolved", "artifact is awaited"] as const;

const mocks = vi.hoisted(() => ({
  resolveArtifactByPath:
    vi.fn<
      (
        args: FetchResolveArtifactByPathArgs,
      ) => Promise<ResolveArtifactByPathResult | null>
    >(),
}));

vi.mock("@/lib/host/resolve-artifact-by-path", () => ({
  fetchResolveArtifactByPath: mocks.resolveArtifactByPath,
}));
vi.mock("@/lib/host/probe-workspace-file-exists", () => ({
  fetchWorkspaceFileExists: () => Promise.resolve(true),
}));

interface HeldClick {
  readonly handle: OpenEpicStoreHandle;
  readonly lane: FakeEpicIndexLane;
  readonly lanes: LaneSessionDriver;
  readonly openTile: Mock<ChatLinkPolicyDeps["openTile"]>;
  readonly onAsyncFailure: Mock<() => void>;
  /** Answers the path and waits until the click opened or failed. */
  readonly settle: () => Promise<void>;
}

/** Opens a paged task, holds it, and clicks the link, up to `phase`. */
async function clickInHold(phase: (typeof PHASES)[number]): Promise<HeldClick> {
  const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
  setTestArtifactIndexLane({
    streamClientFor: () => lane,
    serves: (_client, state) =>
      state?.artifactRecordMode?.pair === "state2Index1" ? true : null,
  });
  const streams: LaneSessionDriver[] = [];
  installTestLaneEpicSessions(streams);
  openTestEpicTab("t1", EPIC_ID, "Title");
  __syncEpicParkingOpenTabsForTests();
  getEpicSessionController().attachSurface(EPIC_ID, "t1");
  await waitFor(() => expect(streams).toHaveLength(1));
  const lanes = streams[0];
  act(() => servePagedTask(lanes, lane.authorityEpoch));
  await waitFor(() =>
    expect(
      getEpicSessionController().readArtifactIndexSession(EPIC_ID),
    ).not.toBeNull(),
  );
  const handle = getOpenEpicRegistry().peek(EPIC_ID);
  if (handle === null) throw new Error("the task is not open");
  act(() =>
    lanes
      .statusCallbacks()
      .onConnectionStatus("reconnecting", null, null, "held"),
  );
  expect(handle.store.getState().artifactRecordMode).toBeNull();

  const reply = Promise.withResolvers<ResolveArtifactByPathResult>();
  const asked = Promise.withResolvers<void>();
  mocks.resolveArtifactByPath.mockImplementationOnce(() => {
    asked.resolve();
    return reply.promise;
  });
  const openTile = vi.fn<ChatLinkPolicyDeps["openTile"]>();
  const onAsyncFailure = vi.fn<() => void>();
  const settled = Promise.withResolvers<void>();
  openTile.mockImplementation(() => settled.resolve());
  onAsyncFailure.mockImplementation(() => settled.resolve());
  const awaited = Promise.withResolvers<void>();
  let pending: (() => void) | null = null;
  const queryClient = new QueryClient();
  const client = createFileReadHostClient(
    HOST_ID,
    readsOfFiles([]),
    () => null,
  );
  buildChatLinkPolicy({
    tabId: "t1",
    hostId: HOST_ID,
    workspaceRoots: [`/repo/epics/${EPIC_ID}/artifacts`],
    activeHostId: HOST_ID,
    openEpicId: EPIC_ID,
    epicHandle: handle,
    queryClient,
    client,
    workspaceClient: client,
    computerOutOfReach: false,
    navigate: vi.fn(),
    openTile,
    peek: false,
  })(
    {
      path: "some-spec/index.md",
      line: null,
      col: null,
      isDirectory: false,
      mustExist: false,
    },
    {
      isDisposed: () => false,
      getPendingProjectedOpenCancel: () => pending,
      setPendingProjectedOpenCancel: (cancel) => {
        pending = cancel;
        if (cancel !== null) awaited.resolve();
      },
      beginClick: () => 1,
      isCurrent: () => true,
      onAsyncFailure,
    },
  );
  await asked.promise;
  const answerPath = (): void =>
    reply.resolve({ artifactId: "linked", kind: "spec" });
  if (phase === "artifact is awaited") {
    act(() => servePagedTask(lanes, lane.authorityEpoch));
    await waitFor(() =>
      expect(
        getEpicSessionController().readArtifactIndexSession(EPIC_ID),
      ).not.toBeNull(),
    );
    answerPath();
    await awaited.promise;
  }
  const settle = (): Promise<void> => {
    answerPath();
    return settled.promise;
  };
  return { handle, lane, lanes, openTile, onAsyncFailure, settle };
}

const LINKED = entryOf("linked", { kind: "spec", title: "Linked spec" });

beforeEach(() => {
  window.localStorage.clear();
  __getOpenEpicRegistryForTests().disposeAll();
  __resetEpicParkingForTests();
  resetFakeDurableStreamTransports();
  mocks.resolveArtifactByPath.mockReset();
  installTestEpicSessionEnvironment(defaultTestEpicSessionEnvironment());
  mountTestSelectionAuthority({
    hosts: [
      { hostId: HOST_ID, kind: "remote", teamOwned: false, route: "relay" },
    ],
    readyComputers: [HOST_ID],
    pool: "disabled",
  });
});

afterEach(() => {
  cleanup();
  __getOpenEpicRegistryForTests().disposeAll();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  __resetEpicParkingForTests();
});

describe.each(PHASES)(
  "a link clicked in a paged hold, while its %s",
  (phase) => {
    it("opens once the same authority is back", async () => {
      const click = await clickInHold(phase);
      act(() => {
        click.lane.upsert([LINKED]);
        servePagedTask(click.lanes, click.lane.authorityEpoch);
      });
      await click.settle();

      expect(click.openTile).toHaveBeenCalledOnce();
      expect(click.openTile.mock.calls[0][0].node).toMatchObject({
        id: "linked",
        name: "Linked spec",
      });
      expect(click.onAsyncFailure).not.toHaveBeenCalled();
    });

    it.each([
      {
        renewal: "another paged authority",
        epoch: "epoch-2",
        begin: ({ lane, lanes }: HeldClick) => {
          lane.changeAuthorityEpoch("epoch-2");
          servePagedTask(lanes, "epoch-2");
        },
      },
      {
        renewal: "its own authority afresh",
        epoch: "epoch-1",
        begin: ({ handle }: HeldClick) => handle.requestFreshSnapshot(),
      },
    ])(
      "opens nothing once the same session loads $renewal in place",
      async ({ epoch, begin }) => {
        const click = await clickInHold(phase);
        act(() => {
          begin(click);
          click.lane.upsert([LINKED]);
        });
        // The records lane reopens, and is served afresh.
        await waitFor(() =>
          expect(click.handle.store.getState().artifactRecordMode).toBeNull(),
        );
        act(() => servePagedTask(click.lanes, epoch));
        expect(click.handle.store.getState().artifactRecordMode).toMatchObject({
          pair: "state2Index1",
          authorityEpoch: epoch,
          replicaGeneration: 1,
        });
        expect(getOpenEpicRegistry().peek(EPIC_ID)).toBe(click.handle);
        await click.settle();

        expect(click.openTile).not.toHaveBeenCalled();
        expect(click.onAsyncFailure).toHaveBeenCalledOnce();
      },
    );

    it("opens nothing once the same session loads another authority's whole list in place", async () => {
      const click = await clickInHold(phase);
      act(() =>
        click.lanes.serve(
          laneTask({
            authorityEpoch: "epoch-2",
            artifactRecords: [
              laneArtifactRecord({
                id: "linked",
                title: "Replacement spec",
                kind: "spec",
                parentId: null,
                revision: 1,
              }),
            ],
          }),
        ),
      );
      expect(getOpenEpicRegistry().peek(EPIC_ID)).toBe(click.handle);
      await click.settle();

      expect(click.openTile).not.toHaveBeenCalled();
      expect(click.onAsyncFailure).toHaveBeenCalledOnce();
    });

    it.each(["disposed", "kept for its unsynced work"] as const)(
      "opens nothing once its session leaves the registry and is %s",
      async (fate) => {
        const click = await clickInHold(phase);
        act(() => {
          if (fate === "disposed") __getOpenEpicRegistryForTests().disposeAll();
          else
            __getOpenEpicRegistryForTests().release(EPIC_ID, "keep", {
              hostStamp: HOST_ID,
              ownerIdentityKey: "owner",
              keepsBodyCarrySource: true,
            });
        });
        expect(getOpenEpicRegistry().peek(EPIC_ID)).toBeNull();
        expect(click.handle.store.getState().writeSessionEnded).toBe(true);
        await click.settle();

        expect(click.openTile).not.toHaveBeenCalled();
        expect(click.onAsyncFailure).toHaveBeenCalledOnce();
      },
    );
  },
);
