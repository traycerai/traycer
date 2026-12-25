/**
 * The record sweep over a real store and canvas: an artifact deleted while
 * the task was away keeps its tab until the new records say it is gone, and a
 * task whose records have not arrived closes nothing.
 */
import { createElement, type ReactNode } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  useEpicRouteSynchronization,
  type EpicRouteFocusIntent,
} from "@/components/epic-canvas/hooks/use-epic-route-synchronization";
import { createAppQueryClient } from "@/lib/query-client";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  pane,
  rootPane,
  TEST_HOST_ID,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import type { EpicNodeRef } from "@/stores/epics/canvas/types";
import { absentLaneUnaries } from "@/stores/epics/open-epic/test-support/absent-lane-unaries";
import {
  createLaneSessionDriver,
  laneTask,
  type LaneServedSession,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  announceAuthorityEpoch,
  reloadSpec,
  replaceRows,
  settleSession,
} from "@/stores/epics/open-epic/test-support/task-reload-rig";

const EPIC_ID = "epic-route-sync-reload";
const TAB_ID = "tab-route-sync-reload";

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => () => Promise.resolve(),
  useRouter: () => ({
    history: {},
    state: { location: { pathname: `/epics/${EPIC_ID}/${TAB_ID}` } },
  }),
}));
vi.mock("@/lib/persistent-history", () => ({
  getHistoryController: () => ({}),
}));
vi.mock("@/components/epic-canvas/hooks/use-canvas-host-id", async () => {
  const { TEST_HOST_ID: hostId } =
    await import("@/stores/epics/canvas/__tests__/canvas-test-fixtures");
  return { useCanvasHostId: () => hostId };
});
vi.mock("@/hooks/epic/use-epic-session-host-id", async () => {
  const { TEST_HOST_ID: hostId } =
    await import("@/stores/epics/canvas/__tests__/canvas-test-fixtures");
  return { useEpicSessionHostId: () => hostId };
});
vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => null,
}));
vi.mock("@/lib/epic-auto-open", () => ({
  resolveAutoOpenTarget: () => null,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => null,
}));
// A settled, successful, empty cloud list: the sweep waits for an answer.
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatList: () => ({
    data: { chats: [] },
    isEnabled: true,
    isSuccess: true,
    isError: false,
    isPending: false,
    isFetching: false,
    error: null,
  }),
  useCloudChatHasCloudAuthorization: () => true,
  useCloudChatViewerId: () => "",
  isCloudChatListSettled: () => true,
  cloudChatListAuthorizesRecordSweep: () => true,
}));
vi.mock("@/hooks/environment/use-environment-arms", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/environment/use-environment-arms")
  >()),
  useEnvironmentArmChatState: () => ({ chats: [], settled: true }),
}));

function specTile(id: string): EpicNodeRef {
  return {
    id,
    instanceId: `inst-${id}`,
    type: "spec",
    name: id,
    hostId: TEST_HOST_ID,
  };
}

const KEPT = specTile("kept");
const GONE = specTile("gone");
const ROWS = [reloadSpec(KEPT.id, "Kept"), reloadSpec(GONE.id, "Gone")];

const INTENT: EpicRouteFocusIntent = {
  epicId: EPIC_ID,
  tabId: TAB_ID,
  focusedAt: undefined,
  focusArtifactId: undefined,
  focusAgentPublicId: undefined,
  focusThreadId: undefined,
  focusPaneId: undefined,
  focusTileInstanceId: undefined,
};

function openTabs(): readonly string[] {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[TAB_ID];
  if (canvas === undefined) throw new Error("the tab has no canvas");
  return rootPane(canvas).tabInstanceIds;
}

function activeTab(): string | null {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[TAB_ID];
  if (canvas === undefined) throw new Error("the tab has no canvas");
  return rootPane(canvas).activeTabId;
}

let opened: LaneServedSession | null = null;
/** Back or forward: the route now names this tab. */
let goToTab: (instanceId: string) => void = () => undefined;

/** The route sync mounted over a session whose lanes have not answered. */
function mountOverNewSession(): LaneServedSession {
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
  const queryClient = createAppQueryClient();
  const wrapper = (props: { readonly children: ReactNode }): ReactNode =>
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(
        EpicSessionContext.Provider,
        { value: handle },
        props.children,
      ),
    );
  const view = renderHook(
    (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
    { initialProps: INTENT, wrapper },
  );
  goToTab = (instanceId) =>
    view.rerender({
      ...INTENT,
      focusPaneId: "p-root",
      focusTileInstanceId: instanceId,
    });
  return opened;
}

async function deliver(
  session: LaneServedSession,
  frame: () => void,
): Promise<void> {
  await act(async () => {
    frame();
    await settleSession(session);
  });
}

beforeEach(() => {
  useEpicCanvasStore
    .getState()
    .seedEpic(EPIC_ID, { tabId: TAB_ID, name: "Reload" }, []);
  useEpicCanvasStore.setState((state) => ({
    canvasByTabId: {
      ...state.canvasByTabId,
      [TAB_ID]: {
        root: pane("p-root", [KEPT.instanceId, GONE.instanceId]),
        activePaneId: "p-root",
        tilesByInstanceId: {
          [KEPT.instanceId]: KEPT,
          [GONE.instanceId]: GONE,
        },
        sizesByGroupId: {},
      },
    },
  }));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  opened?.handle.dispose();
  opened = null;
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("open tabs while a task loads again", () => {
  it("closes the tab of an artifact deleted while away only once the new records are in", async () => {
    const session = mountOverNewSession();
    await deliver(session, () => {
      session.lanes.serve(laneTask({ artifactRecords: ROWS }));
    });
    expect(openTabs()).toEqual([KEPT.instanceId, GONE.instanceId]);

    await deliver(session, () => {
      announceAuthorityEpoch(session, "epoch-2", "editor");
    });
    expect(session.handle.store.getState().snapshotLoaded).toBe(false);
    expect(openTabs()).toEqual([KEPT.instanceId, GONE.instanceId]);

    await deliver(session, () => {
      replaceRows(session, {
        authorityEpoch: "epoch-2",
        basis: "authorityEpochChanged",
        rows: [reloadSpec(KEPT.id, "Kept")],
      });
    });
    expect(openTabs()).toEqual([KEPT.instanceId]);
  });

  it("closes nothing while a task's records have not arrived", async () => {
    const session = mountOverNewSession();

    await deliver(session, () => {
      session.lanes
        .statusCallbacks()
        .onConnectionStatus("open", null, null, null);
      session.lanes
        .stateCallbacks()
        .onConnectionStatus("open", null, null, null);
      announceAuthorityEpoch(session, "epoch-1", "editor");
    });

    expect(openTabs()).toEqual([KEPT.instanceId, GONE.instanceId]);
  });
});

describe("back and forward while a task loads again", () => {
  /** The served task on its first tab, in the gap after a new epoch. */
  async function openReloadingOnKept(): Promise<LaneServedSession> {
    const session = mountOverNewSession();
    await deliver(session, () => {
      session.lanes.serve(laneTask({ artifactRecords: ROWS }));
    });
    await deliver(session, () => {
      goToTab(KEPT.instanceId);
    });
    await deliver(session, () => {
      announceAuthorityEpoch(session, "epoch-2", "editor");
    });
    expect(session.handle.store.getState().reloading).toBe(true);
    expect(activeTab()).toBe(KEPT.instanceId);
    return session;
  }

  async function landRecords(session: LaneServedSession): Promise<void> {
    await deliver(session, () => {
      replaceRows(session, {
        authorityEpoch: "epoch-2",
        basis: "authorityEpochChanged",
        rows: ROWS,
      });
    });
  }

  it("makes the route's tab active before the new records arrive", async () => {
    const session = await openReloadingOnKept();

    await deliver(session, () => {
      goToTab(GONE.instanceId);
    });

    expect(session.handle.store.getState().snapshotLoaded).toBe(false);
    expect(activeTab()).toBe(GONE.instanceId);
  });

  it("leaves keyboard focus where it was put after the move when the records land", async () => {
    vi.useFakeTimers({
      toFake: ["requestAnimationFrame", "cancelAnimationFrame"],
    });
    // What the canvas would draw for the tab moved to, and a field outside it.
    const tile = document.createElement("div");
    tile.tabIndex = -1;
    tile.dataset.tabInstanceId = GONE.instanceId;
    tile.dataset.selected = "true";
    const input = document.createElement("input");
    document.body.append(tile, input);
    onTestFinished(() => {
      tile.remove();
      input.remove();
    });
    const session = await openReloadingOnKept();

    await deliver(session, () => {
      goToTab(GONE.instanceId);
    });
    act(() => {
      vi.advanceTimersToNextFrame();
    });
    act(() => {
      input.focus();
    });
    await landRecords(session);
    act(() => {
      vi.advanceTimersToNextFrame();
    });

    expect(activeTab()).toBe(GONE.instanceId);
    expect(document.activeElement).toBe(input);
  });
});
