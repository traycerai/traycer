import { StrictMode } from "react";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import { appLogger, type AppLogFields } from "@/lib/logger";
import { TileFindScope } from "@/components/epic-canvas/tile-find/tile-find-scope";
import { installOpenSelection } from "@/lib/perf/open-selection";
import { tabItemId } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";
import {
  SPEC_A,
  group,
  pane,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { renderWithQueryClient as render } from "@/components/composer/__tests__/composer-query-wrapper";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentType } from "react";
import type { SplitPaneComponentProps } from "@/components/epic-canvas/canvas/split-container";
import {
  tagRecordedChatTile,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  clearOpeningSends,
  recordOpeningSend,
} from "@/stores/sandboxes/opening-send-store";
import {
  selectHasActiveInitialChatHandoffForEpic,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";

const canvasTestSnapshot = vi.hoisted(() => ({ loaded: true }));
const HANDOFF_SETTINGS = {
  ultracode: false,
  harnessId: "codex",
  model: "codex-test",
  permissionMode: "supervised",
  reasoningEffort: "high",
  serviceTier: null,
  agentMode: "epic",
  profileId: null,
} satisfies ChatRunSettings;

const EPIC_ID = "epic-empty";
const TAB_ID = "tab-empty";

// The canvas's modules extend dnd-kit's sensors when they load, so the
// module keeps its real exports and only the hooks are replaced.
vi.mock("@dnd-kit/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@dnd-kit/core")>()),
  useDroppable: () => ({ setNodeRef: () => undefined }),
}));

vi.mock(
  "@/components/epic-canvas/snapshots/snapshot-loading-context-value",
  () => ({
    useSnapshotLoading: () => ({
      snapshotLoaded: canvasTestSnapshot.loaded,
      snapshotFetchError: null,
    }),
    useSnapshotShown: () => canvasTestSnapshot.loaded,
  }),
);

vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => "host-test",
}));

vi.mock("@/hooks/epic/use-deleted-artifacts-available", () => ({
  useDeletedArtifactsAvailable: () => false,
}));

vi.mock("@/lib/commands/registry", () => ({
  getOpenerItems: () => [],
}));

vi.mock("@/lib/commands/sources/open/deleted-artifacts-leaf", () => ({
  deletedArtifactsOpenerItem: () => null,
}));

vi.mock("@/components/command-palette/command-palette-context", () => ({
  useCommandPaletteRouter: () => ({
    getPathname: () => "/",
    navigateHome: () => undefined,
    navigateSettings: () => undefined,
    navigateToEpic: () => undefined,
    navigateToEpicTab: () => undefined,
    navigateToEpicList: () => undefined,
    navigateSettingsSection: () => undefined,
    navigateToTabIntent: () => undefined,
    goBack: () => undefined,
    goForward: () => undefined,
    isHistoryNavAvailable: () => false,
    canGoBack: () => false,
    canGoForward: () => false,
  }),
}));

// Reads the task's sandbox through a host runtime this harness doesn't mount,
// and it is no part of what the canvas seeds or measures.
vi.mock("@/components/sandboxes/rested-task-message-line", () => ({
  RestedTaskMessageLine: () => null,
}));

vi.mock("@/components/epic-canvas/canvas/split-container", () => ({
  SplitContainer: (props: {
    readonly root: SplitPaneComponentProps["pane"] | null;
    readonly PaneComponent: ComponentType<SplitPaneComponentProps>;
  }) =>
    props.root === null ? null : (
      <div data-testid="split-container" data-root-kind={props.root.kind}>
        <props.PaneComponent pane={props.root} />
      </div>
    ),
}));

vi.mock("@/components/epic-canvas/canvas/tab-group-view", async () => {
  const { PaneOpener } =
    await import("@/components/epic-canvas/canvas/pane-opener");
  return {
    TabGroupView: (props: {
      readonly epicId: string;
      readonly tabId: string;
      readonly pane: SplitPaneComponentProps["pane"];
    }) => (
      <PaneOpener
        epicId={props.epicId}
        tabId={props.tabId}
        groupId={props.pane.id}
        active
      />
    ),
  };
});

import { TileCanvas } from "@/components/epic-canvas/canvas/tile-canvas";

function resetCanvasStore(): void {
  useEpicCanvasStore.setState({
    tabsById: {},
    canvasByTabId: {},
    closedTilePayloadsByTabId: {},
    openTabOrder: [],
    activeTabId: null,
    mostRecentTabIdByEpicId: {},
    artifactTreeByEpicId: {},
    selfDeletedArtifactIds: new Set<string>(),
    preAckRootCreatesByEpic: {},
    pendingRootCreatesByEpic: {},
  });
  useEpicCanvasStore
    .getState()
    .seedEpic(EPIC_ID, { tabId: TAB_ID, name: "Empty Epic" }, []);
}

beforeEach(() => {
  canvasTestSnapshot.loaded = true;
  resetCanvasStore();
  useInitialChatHandoffStore.getState().resetForTests();
  useAuthStore.getState().setSignedOut();
});

afterEach(() => {
  cleanup();
  clearOpeningSends();
});

describe("<TileCanvas /> on a saved layout", () => {
  const copy = makePublishedChatTileRef({
    taskId: EPIC_ID,
    chatId: "their-bot",
    ownerUserId: "teammate",
    ownerHostId: "their-host",
    name: "Their bot",
    hostId: "host-test",
  });

  it("closes a published copy once the chat beside it learns its owner", () => {
    useEpicCanvasStore.getState().openTileInTab(TAB_ID, copy);
    useEpicCanvasStore.getState().openTileInTab(TAB_ID, {
      id: "their-bot",
      instanceId: "their-bot-tab",
      type: "chat",
      name: "Their bot",
      hostId: "their-host",
    });
    render(<TileCanvas epicId={EPIC_ID} tabId={TAB_ID} />);
    const savedPane = () =>
      useEpicCanvasStore.getState().canvasByTabId[TAB_ID]?.root;
    expect(savedPane()).toMatchObject({
      tabInstanceIds: [copy.instanceId, "their-bot-tab"],
    });

    act(() => {
      tagRecordedChatTile({
        address: {
          epicId: EPIC_ID,
          chatId: "their-bot",
          hostId: "their-host",
        },
        instanceId: "their-bot-tab",
        ownerUserId: "teammate",
      });
    });

    expect(savedPane()).toMatchObject({ tabInstanceIds: ["their-bot-tab"] });
  });

  it("closes a published copy beside its chat and leaves the chat selected", () => {
    useEpicCanvasStore.getState().openTileInTab(TAB_ID, copy);
    useEpicCanvasStore.getState().openTileInTab(TAB_ID, {
      id: "their-bot",
      instanceId: "their-bot-tab",
      type: "chat",
      name: "Their bot",
      hostId: "their-host",
      ownerUserId: "teammate",
    });

    render(<TileCanvas epicId={EPIC_ID} tabId={TAB_ID} />);

    const root = useEpicCanvasStore.getState().canvasByTabId[TAB_ID]?.root;
    expect(root).toMatchObject({
      tabInstanceIds: ["their-bot-tab"],
      activeTabId: "their-bot-tab",
    });
  });
});

describe("<TileCanvas /> with no layout", () => {
  it("times the live opener after the canvas skeleton leaves, without waiting for a chat", async () => {
    vi.useFakeTimers({
      toFake: [
        "setTimeout",
        "clearTimeout",
        "requestAnimationFrame",
        "cancelAnimationFrame",
        "performance",
      ],
    });
    const shown = Promise.withResolvers<AppLogFields>();
    const log = vi
      .spyOn(appLogger, "info")
      .mockImplementation((message, fields) => {
        if (message === "[open-timing]") shown.resolve(fields);
      });
    const originalTabs = useTabsStore.getState();
    const stop = installOpenSelection();
    try {
      canvasTestSnapshot.loaded = false;
      const ref = { kind: "epic", id: TAB_ID } as const;
      const id = tabItemId(ref);
      act(() => {
        useTabsStore.setState({
          items: [{ kind: "tab", ref, id }],
          activeItemId: id,
          stripOrder: [ref],
        });
      });
      const view = render(<TileCanvas epicId={EPIC_ID} tabId={TAB_ID} />);
      expect(screen.getByTestId("canvas-skeleton")).not.toBeNull();
      await vi.advanceTimersByTimeAsync(950);
      canvasTestSnapshot.loaded = true;
      view.rerender(<TileCanvas epicId={EPIC_ID} tabId={TAB_ID} />);
      expect(screen.queryByTestId("canvas-skeleton")).toBeNull();
      expect(screen.getByTestId("pane-opener")).not.toBeNull();
      vi.setTimerTickMode("nextTimerAsync");
      const fields = await shown.promise;
      expect(fields).toMatchObject({
        outcome: "shown",
        kind: "empty-pane",
        canvasLiveMs: 950,
        rowsPaintedMs: null,
      });
    } finally {
      stop();
      useTabsStore.setState(originalTabs, true);
      log.mockRestore();
      vi.useRealTimers();
    }
  });

  it("draws the pane of a chat that is opening before the snapshot, with no handoff", () => {
    canvasTestSnapshot.loaded = false;
    useEpicCanvasStore.setState({
      canvasByTabId: {
        [TAB_ID]: {
          root: pane("opening-pane", ["opening-tile"]),
          activePaneId: "opening-pane",
          tilesByInstanceId: {
            "opening-tile": {
              type: "chat-opening",
              id: "opening-chat",
              instanceId: "opening-tile",
              name: "New chat",
              hostId: UNKNOWN_HOST_PLACEHOLDER,
            },
          },
          sizesByGroupId: {},
        },
      },
    });
    recordOpeningSend({
      sendId: "send-opening",
      epicId: EPIC_ID,
      instanceId: "opening-tile",
      content: MESSAGE_CONTENT,
      settings: PICKED_SETTINGS,
      createdAt: 1_000,
      typed: null,
      selection: null,
    });

    render(<TileCanvas epicId={EPIC_ID} tabId={TAB_ID} />);

    expect(screen.getByTestId("split-container")).not.toBeNull();
    expect(screen.queryByTestId("canvas-skeleton")).toBeNull();
  });

  it("finishes a focused empty split before a later placement takes its own start", async () => {
    const { PaneOpener } =
      await import("@/components/epic-canvas/canvas/pane-opener");
    const originalTabs = useTabsStore.getState();
    const ref = { kind: "epic", id: TAB_ID } as const;
    const id = tabItemId(ref);
    const shown = Promise.withResolvers<AppLogFields>();
    const switched = Promise.withResolvers<AppLogFields>();
    const log = vi
      .spyOn(appLogger, "info")
      .mockImplementation((message, fields) => {
        if (message !== "[open-timing]") return;
        if (fields.kind === "empty-pane") shown.resolve(fields);
        if (fields.kind === "spec") switched.resolve(fields);
      });
    vi.useFakeTimers({
      toFake: [
        "performance",
        "requestAnimationFrame",
        "cancelAnimationFrame",
        "setTimeout",
        "clearTimeout",
      ],
    });
    const stop = installOpenSelection();
    try {
      useEpicCanvasStore.setState({
        canvasByTabId: {
          [TAB_ID]: {
            root: group("split", "horizontal", [
              pane("left", [SPEC_A.instanceId]),
              pane("empty", []),
            ]),
            tilesByInstanceId: { [SPEC_A.instanceId]: SPEC_A },
            activePaneId: "empty",
            sizesByGroupId: {},
          },
        },
      });
      useTabsStore.setState({
        items: [{ kind: "tab", ref, id }],
        activeItemId: id,
        stripOrder: [ref],
      });
      render(
        <PaneOpener epicId={EPIC_ID} tabId={TAB_ID} groupId="empty" active />,
      );
      vi.setTimerTickMode("nextTimerAsync");
      const first = await shown.promise;
      expect(first.outcome).toBe("shown");
      vi.setTimerTickMode("manual");
      vi.advanceTimersByTime(10_000);
      act(() => {
        useEpicCanvasStore.getState().setActiveTilePane(TAB_ID, "left");
      });
      render(
        <TileFindScope
          node={SPEC_A}
          epicId={EPIC_ID}
          viewTabId={TAB_ID}
          tileId="left"
          isActive
        >
          <div>Spec</div>
        </TileFindScope>,
      );
      vi.setTimerTickMode("nextTimerAsync");
      const next = await switched.promise;
      expect(next.openId).not.toBe(first.openId);
      expect(next.outcome).toBe("shown");
      expect(next.tileShownMs).toBeLessThan(10_000);
    } finally {
      stop();
      useTabsStore.setState(originalTabs, true);
      log.mockRestore();
      vi.useRealTimers();
    }
  });

  it("shows B the empty composer after snapshot while A's handoff stays pending", async () => {
    canvasTestSnapshot.loaded = false;
    useAuthStore.getState().setSignedIn(
      {
        userId: "account-a",
        userName: "Account A",
        email: "a@example.test",
      },
      { userId: "account-a", username: "Account A" },
      [],
    );
    useInitialChatHandoffStore.getState().register({
      hostId: "host-test",
      userId: "account-a",
      epicId: EPIC_ID,
      chatId: "pending-chat",
      content: { type: "doc", content: [] } satisfies JsonContent,
      settings: HANDOFF_SETTINGS,
      worktreeIntent: null,
      placement: null,
      opensNewTask: false,
      messageId: "pending-message",
      clientActionId: "pending-action",
      createdAt: 1,
    });
    const view = render(
      <StrictMode>
        <TileCanvas epicId={EPIC_ID} tabId={TAB_ID} />
      </StrictMode>,
    );
    expect(screen.getByTestId("canvas-skeleton")).not.toBeNull();
    expect(
      selectHasActiveInitialChatHandoffForEpic(
        useInitialChatHandoffStore.getState(),
        EPIC_ID,
        "account-a",
      ),
    ).toBe(true);

    act(() => {
      canvasTestSnapshot.loaded = true;
      useAuthStore.getState().setSignedIn(
        {
          userId: "account-b",
          userName: "Account B",
          email: "b@example.test",
        },
        { userId: "account-b", username: "Account B" },
        [],
      );
    });

    await waitFor(() => {
      const canvas = useEpicCanvasStore.getState().canvasByTabId[TAB_ID];
      if (canvas === undefined) {
        throw new Error("expected a seeded canvas");
      }
      const root = canvas.root;
      if (root?.kind !== "pane") {
        throw new Error("expected a seeded root pane");
      }
      expect(root.tabInstanceIds).toHaveLength(0);
      expect(root.activeTabId).toBeNull();
    });
    expect(await screen.findByTestId("pane-opener")).not.toBeNull();
    expect(
      screen.getByRole("combobox", { name: "Open into pane" }),
    ).not.toBeNull();
    expect(screen.queryByTestId("canvas-skeleton")).toBeNull();
    expect(
      selectHasActiveInitialChatHandoffForEpic(
        useInitialChatHandoffStore.getState(),
        EPIC_ID,
        "account-a",
      ),
    ).toBe(true);
    expect(
      selectHasActiveInitialChatHandoffForEpic(
        useInitialChatHandoffStore.getState(),
        EPIC_ID,
        "account-b",
      ),
    ).toBe(false);
    view.unmount();
  });
});
