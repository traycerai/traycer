import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  entryOf,
  indexStreamClientFactory,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  EpicLeftPanelLoneSection,
  EpicLeftPanelSlots,
  TreePanelActions,
} from "@/components/epic-canvas/sidebar/epic-sidebar";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { createArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-stream-session";
import {
  ArtifactIndexDisplaySessionContext,
  ArtifactIndexSessionContext,
} from "@/stores/epics/artifact-index/artifact-index-session-context";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";
import {
  registerInitialChatHandoff,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import {
  openStoreForTest,
  openStoreForTestAtHost,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { absentLaneUnaries } from "@/stores/epics/open-epic/test-support/absent-lane-unaries";
import {
  announcePagedTask,
  createLaneSessionDriver,
  servePagedTask,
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
});

function registerOpening(hostId: string): void {
  registerInitialChatHandoff({
    hostId,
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
}

afterEach(() => {
  cleanup();
  useInitialChatHandoffStore.getState().resetForTests();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("<TreePanelActions /> for a sent task", () => {
  it("draws Add artifact disabled while the role has not followed the snapshot", () => {
    registerOpening(HOST_ID);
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

describe("the Artifacts sidebar after a new task changes serving authority", () => {
  it.each([
    {
      reason: "the task moves to another computer",
      hostId: "destination-host",
      replace: false,
    },
    {
      reason: "its serving session is replaced",
      hostId: POOL_HOST_ID,
      replace: true,
    },
  ])("keeps the loading state when $reason", async ({ hostId, replace }) => {
    registerOpening(replace ? hostId : HOST_ID);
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
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "queued" });
    lane.upsert([entryOf("plan", { title: "Already indexed plan" })]);
    const index = createArtifactIndexSession({
      epicId: EPIC_ID,
      streamClientFactory: indexStreamClientFactory(lane),
      schedule: queueMicrotask,
      now: () => 0,
    });
    const client = new QueryClient();
    const body = (attachIndex: boolean) => (
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <EpicSessionContext.Provider value={handle}>
            <ArtifactIndexSessionContext.Provider
              value={attachIndex ? index : null}
            >
              <ArtifactIndexDisplaySessionContext.Provider
                value={attachIndex ? index : null}
              >
                <SnapshotLoadingProvider
                  value={{ snapshotLoaded: true, snapshotFetchError: null }}
                >
                  <EpicLeftPanelLoneSection
                    epicId={EPIC_ID}
                    tabId="tab-1"
                    panelId="artifacts"
                  />
                </SnapshotLoadingProvider>
              </ArtifactIndexDisplaySessionContext.Provider>
            </ArtifactIndexSessionContext.Provider>
          </EpicSessionContext.Provider>
        </TooltipProvider>
      </QueryClientProvider>
    );
    try {
      servePagedTask(lanes, "first-authority");
      await handle.flush();
      expect(handle.store.getState().artifactRecordMode?.pair).toBe(
        "state2Index1",
      );
      const view = render(body(false));
      if (replace) {
        expect(screen.getByTestId("epic-artifact-sidebar-empty")).toBeTruthy();
        await act(async () => {
          announcePagedTask(lanes, "replacement-authority");
          await handle.flush();
        });
        expect(handle.store.getState().poolTaskStatus).toBe("replace");
        expect(screen.queryByTestId("epic-artifact-sidebar-empty")).toBeNull();
        expect(screen.getByTestId("artifacts-panel-skeleton")).toBeTruthy();
        return;
      }
      const emptyBeforeIndex =
        screen.queryByTestId("epic-artifact-sidebar-empty") !== null;
      view.rerender(body(true));
      await waitFor(() => {
        expect(
          lane.session.sentFrames.some(
            (frame) =>
              frame.kind === "watch" &&
              frame.levels.some((level) => level.ranges.length > 0),
          ),
        ).toBe(true);
      });
      const emptyBeforeReply =
        screen.queryByTestId("epic-artifact-sidebar-empty") !== null;
      act(() => lane.flush());
      expect(
        screen.getByRole("tree", { name: "Task artifacts tree" }),
      ).toBeTruthy();
      expect(screen.queryByTestId("epic-artifact-sidebar-empty")).toBeNull();
      expect({ emptyBeforeIndex, emptyBeforeReply }).toEqual({
        emptyBeforeIndex: false,
        emptyBeforeReply: false,
      });
    } finally {
      cleanup();
      index.dispose();
      handle.dispose();
    }
  });
});

describe("the Comments header for a sent task", () => {
  it("names its first chat a new bot before the task has a session", () => {
    registerOpening(HOST_ID);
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
