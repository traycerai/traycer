import { StrictMode } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentType } from "react";
import type { SplitPaneComponentProps } from "@/components/epic-canvas/canvas/split-container";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useAuthStore } from "@/stores/auth/auth-store";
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
});

describe("<TileCanvas /> with no layout", () => {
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
