import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  EpicLeftPanelLoneSection,
  EpicLeftPanelSlots,
  TreePanelActions,
} from "@/components/epic-canvas/sidebar/epic-sidebar";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";
import {
  registerInitialChatHandoff,
  retireNewTaskOpening,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import {
  openStoreForTest,
  openStoreForTestAtHost,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { absentLaneUnaries } from "@/stores/epics/open-epic/test-support/absent-lane-unaries";
import {
  createLaneSessionDriver,
  laneArtifactRecord,
  laneTask,
  silentLaneFactories,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";

const EPIC_ID = "epic-1";
const CHAT_ID = "chat-1";
const HOST_ID = "test-host";

beforeEach(() => {
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId: "user-1", userName: "Owner", email: "o@example.com" },
  });
  registerInitialChatHandoff({
    hostId: HOST_ID,
    userId: "user-1",
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    content: { type: "doc", content: [] },
    settings: {
      ultracode: false,
      harnessId: "codex",
      model: "codex-test",
      permissionMode: "supervised",
      reasoningEffort: "high",
      serviceTier: null,
      agentMode: "epic",
      profileId: null,
    },
    worktreeIntent: null,
    placement: null,
    opensNewTask: true,
    messageId: "msg-1",
    clientActionId: "cai-1",
    createdAt: 1,
  });
});

afterEach(() => {
  cleanup();
  useInitialChatHandoffStore.getState().resetForTests();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("<TreePanelActions /> for a sent task", () => {
  it("draws Add artifact disabled while the role has not followed the snapshot", () => {
    const handle = openStoreForTest({
      epicId: EPIC_ID,
      userId: null,
      factories: silentLaneFactories(),
      writeCommand: null,
    });
    handle.store.setState({ snapshotLoaded: true, permissionRole: null });

    render(
      <QueryClientProvider client={new QueryClient()}>
        <TooltipProvider>
          <EpicSessionContext.Provider value={handle}>
            <TreePanelActions
              epicId={EPIC_ID}
              tabId="tab-1"
              panelId="artifacts"
              addLabel="Add artifact"
              menuTestId="menu"
              triggerTestId="add"
              itemTestId={(type) => type}
              excludeTypes={[]}
            />
          </EpicSessionContext.Provider>
        </TooltipProvider>
      </QueryClientProvider>,
    );

    const add = screen.getByTestId("add");
    expect(add.getAttribute("aria-disabled")).toBe("true");
    expect(add).toHaveProperty("disabled", false);
    expect(add.className).toContain("aria-disabled:cursor-not-allowed");
    expect(add.dataset.retainEnabledAppearance).toBeUndefined();
  });
});

function openingTask(hostId: string) {
  const lanes = createLaneSessionDriver({
    unaries: absentLaneUnaries(),
    onLanesOpened: null,
  });
  const handle = openStoreForTestAtHost(
    {
      epicId: EPIC_ID,
      userId: "user-1",
      factories: lanes.factories,
      writeCommand: null,
    },
    hostId,
  );
  return { handle, lanes };
}

function renderArtifacts(handle: OpenedStoreForTest) {
  const client = new QueryClient();
  const panel = (task: OpenedStoreForTest) => (
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <EpicSessionContext.Provider value={task}>
          <SnapshotLoadingProvider
            value={{ snapshotLoaded: false, snapshotFetchError: null }}
          >
            <EpicLeftPanelLoneSection
              epicId={EPIC_ID}
              tabId="tab-1"
              panelId="artifacts"
            />
          </SnapshotLoadingProvider>
        </EpicSessionContext.Provider>
      </TooltipProvider>
    </QueryClientProvider>
  );
  const view = render(panel(handle));
  return {
    unmount: view.unmount,
    show: (task: OpenedStoreForTest) => view.rerender(panel(task)),
  };
}

describe("the Artifacts sidebar before the task's records arrive", () => {
  it("keeps its empty opening panel after the handle arrives and yields to the records", async () => {
    const { handle, lanes } = openingTask(HOST_ID);
    const view = renderArtifacts(handle);
    try {
      expect(screen.getByTestId("epic-artifact-sidebar-empty")).toBeTruthy();
      expect(
        screen
          .getByRole("button", { name: "Add artifact" })
          .getAttribute("aria-disabled"),
      ).toBe("true");
      expect(
        screen.getByRole("button", { name: "More artifact actions" }),
      ).toHaveProperty("disabled", false);
      expect(screen.queryByTestId("artifacts-panel-skeleton")).toBeNull();

      await act(async () => {
        lanes.serve(
          laneTask({
            artifactRecords: [
              {
                ...laneArtifactRecord({
                  id: "plan",
                  kind: "spec",
                  title: "Ready plan",
                  parentId: null,
                  revision: 1,
                }),
                layout: "file",
              },
            ],
          }),
        );
        await handle.flush();
      });
      expect(screen.getByTestId("epic-artifact-tree-region")).toBeTruthy();
      expect(screen.queryByTestId("epic-artifact-sidebar-empty")).toBeNull();
    } finally {
      view.unmount();
      handle.dispose();
    }
  });

  it.each([
    ["cold", () => useInitialChatHandoffStore.getState().resetForTests()],
    ["opened on another computer", () => retireNewTaskOpening(EPIC_ID)],
  ] as const)("shows a loading tree for a task %s", (_case, prepare) => {
    prepare();
    const { handle } = openingTask(HOST_ID);
    const view = renderArtifacts(handle);
    try {
      expect(screen.getByTestId("artifacts-panel-skeleton")).toBeTruthy();
    } finally {
      view.unmount();
      handle.dispose();
    }
  });

  it("shows a loading tree when the opening task moves to another host", () => {
    const local = openingTask(HOST_ID);
    const moved = openingTask("moved-host");
    const view = renderArtifacts(local.handle);
    try {
      expect(screen.getByTestId("epic-artifact-sidebar-empty")).toBeTruthy();
      view.show(moved.handle);
      expect(screen.getByTestId("artifacts-panel-skeleton")).toBeTruthy();
    } finally {
      view.unmount();
      local.handle.dispose();
      moved.handle.dispose();
    }
  });
});

describe("the Comments header for a sent task", () => {
  it("names its first chat a new bot before the task has a session", () => {
    const tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
    useEpicCanvasStore.getState().openTileInTab(
      tabId,
      makeOpenableNodeRef({
        id: CHAT_ID,
        instanceId: `${CHAT_ID}-instance`,
        type: "chat",
        name: "Chat",
        hostId: HOST_ID,
      }),
    );

    render(
      <QueryClientProvider client={new QueryClient()}>
        <TooltipProvider>
          <EpicLeftPanelSlots epicId={EPIC_ID} panelId="comments">
            {(panel) =>
              panel.Subtitle === null ? null : (
                <panel.Subtitle epicId={EPIC_ID} tabId={tabId} />
              )
            }
          </EpicLeftPanelSlots>
        </TooltipProvider>
      </QueryClientProvider>,
    );

    expect(screen.getByText("New bot")).toBeTruthy();
  });
});
