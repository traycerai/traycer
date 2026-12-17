import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  EpicLeftPanelSlots,
  TreePanelActions,
} from "@/components/epic-canvas/sidebar/epic-sidebar";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";
import {
  registerInitialChatHandoff,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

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
  it("draws Add artifact enabled while the role has not followed the snapshot", () => {
    const handle = openStoreForTest({
      epicId: EPIC_ID,
      userId: null,
      factories: {
        streamClientFactory: () => ({
          applyUpdate: () => undefined,
          awareness: () => undefined,
          applyArtifactRoomUpdate: () => undefined,
          artifactRoomAwareness: () => undefined,
          retryMigration: () => undefined,
          close: () => undefined,
        }),
        laneSelection: null,
      },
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

    expect(screen.getByTestId("add").dataset.retainEnabledAppearance).toBe(
      "true",
    );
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
