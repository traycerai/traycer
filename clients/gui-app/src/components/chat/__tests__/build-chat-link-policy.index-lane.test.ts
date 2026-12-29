/**
 * A chat link clicked on a paged task that then loses its standing, over the
 * real session controller, registry and index lane. A workspace probe finds
 * the linked file inside the task's artifact tree. Only the probe is scripted.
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
import {
  buildChatLinkPolicy,
  type ChatLinkPolicyDeps,
} from "@/components/chat/build-chat-link-policy";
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
import { epicIndexConfirmationOf } from "@/hooks/epic/use-epic-index-question";
import { resetFakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  laneArtifactRecord,
  laneTask,
  servePagedTask,
  silentLaneFactories,
  type LaneSessionDriver,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";

import {
  createFileReadHostClient,
  readsOfFiles,
} from "./file-read-host-client";

const EPIC_ID = "epic-held-link";
const HOST_ID = "host-a";

const probe = vi.hoisted(() => ({
  exists: vi.fn<() => Promise<boolean>>(),
}));

vi.mock("@/lib/host/probe-workspace-file-exists", () => ({
  fetchWorkspaceFileExists: probe.exists,
}));

interface ProbedClick {
  readonly handle: OpenEpicStoreHandle;
  readonly lane: FakeEpicIndexLane;
  readonly lanes: LaneSessionDriver;
  readonly openTile: Mock<ChatLinkPolicyDeps["openTile"]>;
  readonly onAsyncFailure: Mock<() => void>;
  /** Finds the file, and lets what the click does with it run. */
  readonly findFile: () => Promise<void>;
}

/** Opens a paged task and clicks the link, up to its workspace probe. */
async function clickUpToProbe(): Promise<ProbedClick> {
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
  const session = await waitFor(() => {
    const active = getEpicSessionController().readArtifactIndexSession(EPIC_ID);
    if (active === null || epicIndexConfirmationOf(active) === null)
      throw new Error("the index is not confirmed");
    return active;
  });
  const handle = getOpenEpicRegistry().peek(EPIC_ID);
  if (handle === null) throw new Error("the task is not open");

  const found = Promise.withResolvers<boolean>();
  probe.exists.mockReturnValue(found.promise);
  const openTile = vi.fn<ChatLinkPolicyDeps["openTile"]>();
  const onAsyncFailure = vi.fn<() => void>();
  let pending: (() => void) | null = null;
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
    queryClient: new QueryClient(),
    client,
    indexPathSource: { session, client, hostId: HOST_ID },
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
      },
      beginClick: () => 1,
      isCurrent: () => true,
      onAsyncFailure,
    },
  );
  expect(probe.exists).toHaveBeenCalled();
  expect(onAsyncFailure).not.toHaveBeenCalled();
  return {
    handle,
    lane,
    lanes,
    openTile,
    onAsyncFailure,
    findFile: () =>
      act(async () => {
        found.resolve(true);
        await found.promise;
      }),
  };
}

beforeEach(() => {
  window.localStorage.clear();
  __getOpenEpicRegistryForTests().disposeAll();
  __resetEpicParkingForTests();
  resetFakeDurableStreamTransports();
  probe.exists.mockReset();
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

/** Holds the task's records lane, as a connection that dropped does. */
function holdRecords({ lanes }: ProbedClick): void {
  lanes
    .statusCallbacks()
    .onConnectionStatus("reconnecting", null, null, "held");
}

describe("a paged task's link, clicked and then losing its standing while its file is looked for", () => {
  it.each([
    {
      loss: "a hold",
      lose: holdRecords,
      stand: ({ lane, lanes }: ProbedClick) =>
        servePagedTask(lanes, lane.authorityEpoch),
    },
    {
      loss: "another paged authority",
      lose: (click: ProbedClick) => {
        holdRecords(click);
        click.lane.changeAuthorityEpoch("epoch-2");
      },
      stand: ({ lanes }: ProbedClick) => servePagedTask(lanes, "epoch-2"),
    },
    {
      loss: "a fresh load of its own authority",
      lose: ({ handle }: ProbedClick) => handle.requestFreshSnapshot(),
      stand: ({ lanes }: ProbedClick) => servePagedTask(lanes, "epoch-1"),
    },
    {
      loss: "another authority's whole list",
      lose: ({ lanes }: ProbedClick) =>
        lanes.serve(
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
      stand: () => undefined,
    },
    {
      loss: "the end of its session",
      lose: () => __getOpenEpicRegistryForTests().disposeAll(),
      stand: () => undefined,
    },
    {
      loss: "its session leaving the registry, kept for its unsynced work",
      lose: () =>
        __getOpenEpicRegistryForTests().release(EPIC_ID, "keep", {
          hostStamp: HOST_ID,
          ownerIdentityKey: "owner",
          keepsBodyCarrySource: true,
        }),
      stand: () => undefined,
    },
    {
      loss: "another session mounted in its place",
      lose: ({ handle }: ProbedClick) => {
        const successor = openStoreForTest({
          epicId: EPIC_ID,
          userId: null,
          factories: silentLaneFactories(),
          writeCommand: null,
        });
        expect(
          getOpenEpicRegistry().replaceMounted(EPIC_ID, handle, successor, {
            hostStamp: HOST_ID,
            ownerIdentityKey: null,
          }),
        ).toBe(true);
      },
      stand: () => undefined,
    },
  ])(
    "fails once, at $loss, and opens nothing after",
    async ({ lose, stand }) => {
      const click = await clickUpToProbe();

      let atLoss = 0;
      act(() => {
        lose(click);
        atLoss = click.onAsyncFailure.mock.calls.length;
      });
      act(() => {
        stand(click);
      });
      await click.findFile();

      expect(click.openTile).not.toHaveBeenCalled();
      expect(click.onAsyncFailure).toHaveBeenCalledOnce();
      expect(atLoss).toBe(1);
    },
  );
});
