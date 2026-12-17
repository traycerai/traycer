import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TreePanelActions } from "@/components/epic-canvas/sidebar/epic-sidebar";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  registerInitialChatHandoff,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

const EPIC_ID = "epic-1";

afterEach(() => {
  cleanup();
  useInitialChatHandoffStore.getState().resetForTests();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

describe("<TreePanelActions /> for a sent task", () => {
  it("draws Add artifact disabled while the role has not followed the snapshot", () => {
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
    useAuthStore.setState({
      status: "signed-in",
      profile: { userId: "user-1", userName: "Owner", email: "o@example.com" },
    });
    registerInitialChatHandoff({
      hostId: "test-host",
      userId: "user-1",
      epicId: EPIC_ID,
      chatId: "chat-1",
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
