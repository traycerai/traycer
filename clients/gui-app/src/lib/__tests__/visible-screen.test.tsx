import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import type { VisibleScreen } from "@traycer-clients/shared/platform/runner-host";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { DesktopRunnerHost } from "../../../../desktop/src/renderer-shell/desktop-runner-host";
import { createFakeRunnerHost } from "../../../__tests__/create-fake-runner-host";
import { usePublishVisibleCanvasCounts } from "@/components/canvas-artifact/use-publish-visible-canvas-counts";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import { VisibleScreenPublisher } from "@/components/layout/bridges/visible-screen-publisher";
import {
  resolveVisibleScreenKind,
  standaloneScreenOf,
  type StandaloneScreenKind,
} from "@/lib/visible-screen";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import type { EpicCanvasState } from "@/stores/epics/canvas/types";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { TileKindId } from "@/stores/epics/canvas/tile-kinds";
import { useNotificationsPopoverStore } from "@/stores/notifications/notifications-popover-store";
import {
  resetTabsStoreForTest,
  seedActiveEpicTabInTabsStore,
} from "@/stores/tabs/test-support/tabs-store-fixtures";
import type { TabRef } from "@/stores/tabs/types";
import { useEngagedMobileTileStore } from "@/stores/engaged-mobile-tile-store";
import { useVisibleCanvasCountsStore } from "@/stores/visible-canvas-counts-store";

const EPIC_TAB_ID = "tab-visible-screen";
const ARTIFACT_ID = "artifact-canvas";
const INSTANCE_ID = "inst-canvas";

const TILE_KINDS: ReadonlyArray<readonly [TileKindId, string]> = [
  ["chat", "chat"],
  ["published-chat", "chat"],
  ["canvas", "canvas"],
  ["html", "page"],
  ["spec", "document"],
  ["ticket", "document"],
  ["story", "document"],
  ["review", "document"],
  ["file", "file"],
  ["workspace-file", "file"],
  ["terminal", "terminal"],
  ["terminal-agent", "terminal"],
  ["managed-command-output", "terminal"],
  ["browser-session", "browser"],
  ["git-diff", "diff"],
  ["snapshot-diff", "diff"],
  ["pr-diff", "diff"],
  ["pr-detail", "pull_request"],
  ["simulator", "simulator"],
  ["comm-graph", "graph"],
  ["blank", "task"],
  ["deleted-artifacts", "other"],
];

function kindOf(input: {
  readonly standalone?: StandaloneScreenKind | null;
  readonly notificationsOpen?: boolean;
  readonly focused?: TabRef | null;
  readonly tile?: TileKindId | null;
}): string {
  return resolveVisibleScreenKind({
    standalone: input.standalone ?? null,
    notificationsOpen: input.notificationsOpen ?? false,
    focused: input.focused ?? null,
    tile: input.tile ?? null,
  });
}

function canvasWithTile(): EpicCanvasState {
  return {
    root: {
      kind: "pane",
      id: "pane-1",
      tabInstanceIds: [INSTANCE_ID],
      activeTabId: INSTANCE_ID,
      previewTabId: null,
      activationHistory: [INSTANCE_ID],
    },
    activePaneId: "pane-1",
    tilesByInstanceId: {
      [INSTANCE_ID]: {
        id: ARTIFACT_ID,
        instanceId: INSTANCE_ID,
        type: "canvas",
        name: "Board",
        hostId: "host-1",
      },
    },
    sizesByGroupId: {},
  };
}

const CHAT_INSTANCE = "inst-chat";
const ENGAGED_CANVAS_INSTANCE = "inst-canvas-engaged";

function resetStores(): void {
  resetTabsStoreForTest();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useNotificationsPopoverStore.getState().setOpen(false);
  useVisibleCanvasCountsStore.setState({ byArtifactId: new Map() });
  useEngagedMobileTileStore.setState({ byTabId: new Map() });
}

/** The first tile is a chat. A second tile is the canvas whose counts are published. */
function taskWithChatFirst(): EpicCanvasState {
  return {
    root: {
      kind: "pane",
      id: "pane-1",
      tabInstanceIds: [CHAT_INSTANCE, ENGAGED_CANVAS_INSTANCE],
      activeTabId: CHAT_INSTANCE,
      previewTabId: null,
      activationHistory: [CHAT_INSTANCE],
    },
    activePaneId: "pane-1",
    tilesByInstanceId: {
      [CHAT_INSTANCE]: {
        id: "chat-1",
        instanceId: CHAT_INSTANCE,
        type: "chat",
        name: "Chat",
        hostId: "host-1",
      },
      [ENGAGED_CANVAS_INSTANCE]: {
        id: ARTIFACT_ID,
        instanceId: ENGAGED_CANVAS_INSTANCE,
        type: "canvas",
        name: "Board",
        hostId: "host-1",
      },
    },
    sizesByGroupId: {},
  };
}

function seedCanvas(boards: number, liveBoards: number): void {
  seedActiveEpicTabInTabsStore(EPIC_TAB_ID);
  useEpicCanvasStore.setState({
    canvasByTabId: { [EPIC_TAB_ID]: canvasWithTile() },
  });
  useVisibleCanvasCountsStore.setState({
    byArtifactId: new Map([
      [ARTIFACT_ID, { boards, liveBoards, inCanvasPage: false }],
    ]),
  });
}

function renderPublisher(
  reportVisibleScreen: (screen: VisibleScreen) => void,
): void {
  render(
    <RunnerHostProvider
      runnerHost={createFakeRunnerHost({ reportVisibleScreen })}
    >
      <VisibleScreenPublisher standalone={null} />
    </RunnerHostProvider>,
  );
}

function CountsProbe(props: {
  readonly artifactId: string;
  readonly boards: number;
  readonly liveBoards: number;
  readonly inCanvasPage: boolean;
  readonly paneVisible: boolean;
  readonly tabSelected: boolean;
}) {
  return (
    <PaneVisibilityContext.Provider value={props.paneVisible}>
      <TabBodySelectedContext.Provider value={props.tabSelected}>
        <CountsHook
          artifactId={props.artifactId}
          boards={props.boards}
          liveBoards={props.liveBoards}
          inCanvasPage={props.inCanvasPage}
        />
      </TabBodySelectedContext.Provider>
    </PaneVisibilityContext.Provider>
  );
}

function CountsHook(props: {
  readonly artifactId: string;
  readonly boards: number;
  readonly liveBoards: number;
  readonly inCanvasPage: boolean;
}) {
  usePublishVisibleCanvasCounts(
    props.artifactId,
    props.boards,
    props.liveBoards,
    props.inCanvasPage,
  );
  return null;
}

afterEach(() => {
  cleanup();
  resetStores();
});

describe("resolveVisibleScreenKind", () => {
  it("takes a standalone screen ahead of notifications and the focused tab", () => {
    expect(
      kindOf({
        standalone: "onboarding",
        notificationsOpen: true,
        focused: { kind: "epic", id: EPIC_TAB_ID },
        tile: "canvas",
      }),
    ).toBe("onboarding");
    expect(kindOf({ standalone: "sign_in", notificationsOpen: true })).toBe(
      "sign_in",
    );
  });

  it("reports notifications while they are open over a screen", () => {
    expect(
      kindOf({
        notificationsOpen: true,
        focused: { kind: "settings", id: "settings" },
      }),
    ).toBe("notifications");
  });

  it("maps each focused tab, and home when nothing is focused", () => {
    expect(kindOf({})).toBe("home");
    expect(kindOf({ focused: { kind: "home", id: "home" } })).toBe("home");
    expect(kindOf({ focused: { kind: "draft", id: "draft-1" } })).toBe(
      "new_task",
    );
    expect(kindOf({ focused: { kind: "history", id: "history" } })).toBe(
      "task_history",
    );
    expect(kindOf({ focused: { kind: "bot", id: "bot-1" } })).toBe("tracy");
    expect(kindOf({ focused: { kind: "settings", id: "settings" } })).toBe(
      "settings",
    );
    expect(
      kindOf({
        focused: { kind: "sample-workspace", id: "sample" },
      }),
    ).toBe("sample_workspace");
    expect(kindOf({ focused: { kind: "epic", id: EPIC_TAB_ID } })).toBe("task");
  });

  it("maps an epic's tile, including blank to task and deleted artifacts to other", () => {
    const focused = { kind: "epic", id: EPIC_TAB_ID } as const;
    for (const [tile, screen] of TILE_KINDS) {
      expect(kindOf({ focused, tile }), tile).toBe(screen);
    }
  });
});

describe("standaloneScreenOf", () => {
  it("answers onboarding, sign-in, or neither", () => {
    expect(standaloneScreenOf(true, false)).toBe("onboarding");
    expect(standaloneScreenOf(true, true)).toBe("onboarding");
    expect(standaloneScreenOf(false, false)).toBe("sign_in");
    expect(standaloneScreenOf(false, true)).toBeNull();
  });
});

describe("VisibleScreenPublisher", () => {
  it("reports a focused canvas with the counts in the store", () => {
    seedCanvas(200, 8);
    const reportVisibleScreen = vi.fn();
    renderPublisher(reportVisibleScreen);
    expect(reportVisibleScreen).toHaveBeenCalledTimes(1);
    expect(reportVisibleScreen).toHaveBeenCalledWith({
      kind: "canvas",
      counts: { boards: 200, liveBoards: 8, inCanvasPage: false },
    });
  });

  it("reports notifications when they open", () => {
    seedCanvas(200, 8);
    const reportVisibleScreen = vi.fn();
    renderPublisher(reportVisibleScreen);
    act(() => {
      useNotificationsPopoverStore.getState().setOpen(true);
    });
    expect(reportVisibleScreen).toHaveBeenLastCalledWith({
      kind: "notifications",
    });
  });

  it("reports again when the canvas counts change", () => {
    seedCanvas(200, 8);
    const reportVisibleScreen = vi.fn();
    renderPublisher(reportVisibleScreen);
    act(() => {
      useVisibleCanvasCountsStore.setState({
        byArtifactId: new Map([
          [ARTIFACT_ID, { boards: 201, liveBoards: 9, inCanvasPage: false }],
        ]),
      });
    });
    expect(reportVisibleScreen).toHaveBeenLastCalledWith({
      kind: "canvas",
      counts: { boards: 201, liveBoards: 9, inCanvasPage: false },
    });
  });

  it("reports again when the canvas moves into the canvas page", () => {
    seedCanvas(200, 8);
    const reportVisibleScreen = vi.fn();
    renderPublisher(reportVisibleScreen);
    act(() => {
      useVisibleCanvasCountsStore.setState({
        byArtifactId: new Map([
          [ARTIFACT_ID, { boards: 200, liveBoards: 8, inCanvasPage: true }],
        ]),
      });
    });
    expect(reportVisibleScreen).toHaveBeenLastCalledWith({
      kind: "canvas",
      counts: { boards: 200, liveBoards: 8, inCanvasPage: true },
    });
  });

  it("reports the engaged canvas and that canvas's counts when the first tile is a chat", () => {
    const canvas = taskWithChatFirst();
    const engaged = canvas.tilesByInstanceId[ENGAGED_CANVAS_INSTANCE];
    if (engaged === undefined) throw new Error("canvas tile missing");
    seedActiveEpicTabInTabsStore(EPIC_TAB_ID);
    useEpicCanvasStore.setState({
      canvasByTabId: { [EPIC_TAB_ID]: canvas },
    });
    useVisibleCanvasCountsStore.setState({
      byArtifactId: new Map([
        [ARTIFACT_ID, { boards: 200, liveBoards: 8, inCanvasPage: false }],
      ]),
    });
    useEngagedMobileTileStore.setState({
      byTabId: new Map([[EPIC_TAB_ID, engaged]]),
    });
    const reportVisibleScreen = vi.fn();
    renderPublisher(reportVisibleScreen);
    expect(reportVisibleScreen).toHaveBeenCalledWith({
      kind: "canvas",
      counts: { boards: 200, liveBoards: 8, inCanvasPage: false },
    });
  });

  it("reports the first tile when the tab has not published one in use", () => {
    seedActiveEpicTabInTabsStore(EPIC_TAB_ID);
    useEpicCanvasStore.setState({
      canvasByTabId: { [EPIC_TAB_ID]: taskWithChatFirst() },
    });
    const reportVisibleScreen = vi.fn();
    renderPublisher(reportVisibleScreen);
    expect(reportVisibleScreen).toHaveBeenCalledWith({ kind: "chat" });
  });

  it("does not report the same screen again", () => {
    seedCanvas(200, 8);
    const reportVisibleScreen = vi.fn();
    renderPublisher(reportVisibleScreen);
    const calls = reportVisibleScreen.mock.calls.length;
    act(() => {
      useVisibleCanvasCountsStore.setState({
        byArtifactId: new Map([
          [ARTIFACT_ID, { boards: 200, liveBoards: 8, inCanvasPage: false }],
        ]),
      });
    });
    expect(reportVisibleScreen.mock.calls.length).toBe(calls);
  });
});

describe("usePublishVisibleCanvasCounts", () => {
  it("publishes while the pane is visible and the tab is selected", () => {
    render(
      <CountsProbe
        artifactId={ARTIFACT_ID}
        boards={200}
        liveBoards={8}
        inCanvasPage={false}
        paneVisible
        tabSelected
      />,
    );
    expect(
      useVisibleCanvasCountsStore.getState().byArtifactId.get(ARTIFACT_ID),
    ).toEqual({ boards: 200, liveBoards: 8, inCanvasPage: false });
  });

  it("publishes whether the canvas is drawn in the canvas page, and again when that changes", () => {
    const view = render(
      <CountsProbe
        artifactId={ARTIFACT_ID}
        boards={200}
        liveBoards={8}
        inCanvasPage
        paneVisible
        tabSelected
      />,
    );
    const published = () =>
      useVisibleCanvasCountsStore.getState().byArtifactId.get(ARTIFACT_ID);
    expect(published()).toEqual({
      boards: 200,
      liveBoards: 8,
      inCanvasPage: true,
    });

    view.rerender(
      <CountsProbe
        artifactId={ARTIFACT_ID}
        boards={200}
        liveBoards={8}
        inCanvasPage={false}
        paneVisible
        tabSelected
      />,
    );
    expect(published()).toEqual({
      boards: 200,
      liveBoards: 8,
      inCanvasPage: false,
    });
  });

  it("removes the entry when the pane is hidden or the tab is not selected", () => {
    const view = render(
      <CountsProbe
        artifactId={ARTIFACT_ID}
        boards={200}
        liveBoards={8}
        inCanvasPage={false}
        paneVisible
        tabSelected
      />,
    );
    view.rerender(
      <CountsProbe
        artifactId={ARTIFACT_ID}
        boards={200}
        liveBoards={8}
        inCanvasPage={false}
        paneVisible={false}
        tabSelected
      />,
    );
    expect(
      useVisibleCanvasCountsStore.getState().byArtifactId.has(ARTIFACT_ID),
    ).toBe(false);

    view.rerender(
      <CountsProbe
        artifactId={ARTIFACT_ID}
        boards={200}
        liveBoards={8}
        inCanvasPage={false}
        paneVisible
        tabSelected
      />,
    );
    view.rerender(
      <CountsProbe
        artifactId={ARTIFACT_ID}
        boards={200}
        liveBoards={8}
        inCanvasPage={false}
        paneVisible
        tabSelected={false}
      />,
    );
    expect(
      useVisibleCanvasCountsStore.getState().byArtifactId.has(ARTIFACT_ID),
    ).toBe(false);
  });

  it("removes the entry when the editor unmounts", () => {
    const view = render(
      <CountsProbe
        artifactId={ARTIFACT_ID}
        boards={200}
        liveBoards={8}
        inCanvasPage={false}
        paneVisible
        tabSelected
      />,
    );
    view.unmount();
    expect(
      useVisibleCanvasCountsStore.getState().byArtifactId.has(ARTIFACT_ID),
    ).toBe(false);
  });
});

describe("runner hosts with no crash report of their own", () => {
  it("ignores the screen", () => {
    const screen = { kind: "home" } as const;
    expect(
      createFakeRunnerHost({}).reportVisibleScreen(screen),
    ).toBeUndefined();
    expect(
      MockRunnerHost.prototype.reportVisibleScreen.call(undefined, screen),
    ).toBeUndefined();
    expect(
      DesktopRunnerHost.prototype.reportVisibleScreen.call(undefined, screen),
    ).toBeUndefined();
  });
});
