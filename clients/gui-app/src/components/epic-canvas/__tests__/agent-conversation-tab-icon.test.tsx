import { makeOutsideActivityTileRef } from "@/stores/epics/canvas/tile-schema/outside-activity-tile";
import "fake-indexeddb/auto";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { TabItemIcon } from "@/components/epic-canvas/canvas/tab-strip";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { makeAgentConversationTileRef } from "@/stores/epics/canvas/tile-schema/agent-conversation-tile";
import { makeBlankTileRef } from "@/stores/epics/canvas/tile-schema/blank-tile";
import { makeBrowserSessionTileRef } from "@/stores/epics/canvas/tile-schema/browser-tile";
import { makeBotsDepthTileRef } from "@/stores/epics/canvas/tile-schema/bots-depth-tile";
import { makeCommGraphTileRef } from "@/stores/epics/canvas/tile-schema/comm-graph-tile";
import { makeDashboardTileRef } from "@/stores/epics/canvas/tile-schema/dashboard-tile";
import { makeDeletedArtifactsTileRef } from "@/stores/epics/canvas/tile-schema/deleted-artifacts-tile";
import { makeManagedCommandOutputTileRef } from "@/stores/epics/canvas/tile-schema/managed-command-output-tile";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import { makeSimulatorTileRef } from "@/stores/epics/canvas/tile-schema/simulator-tile";
import { makePrDetailTile } from "@/lib/pr/pr-detail-tile";
import { makePrDiffTile } from "@/lib/pr/pr-diff-tile";
import { makeGitBundleDiffTile } from "@/lib/git/git-diff-tile";
import { makeSnapshotCumulativeDiffTile } from "@/lib/chat/snapshot-diff-tile";
import type { EpicNodeRef } from "@/stores/epics/canvas/types";
import type { TileKindId } from "@/stores/epics/canvas/tile-kinds";
import type { TileKindToRefMap } from "@/stores/epics/canvas/tile-kind-types";
import {
  createChatDraft,
  useChatDrafts,
} from "@/stores/task-bots/chat-draft-store";

type NonNodeTileKind = Exclude<TileKindId, EpicNodeRef["type"]>;
type NonNodeTileRefs = { readonly [K in NonNodeTileKind]: TileKindToRefMap[K] };

const EPIC_ID = "agent-conversation-icon";

afterEach(() => {
  cleanup();
  coolAllEpics();
  useChatDrafts.setState(new Map(), true);
});

describe("agent conversation tile icon", () => {
  it("renders a fixed icon for every non-Epic-node tile kind", () => {
    warmEpic(EPIC_ID, [chatProjection("launch", { chatKind: "bot" })]);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("task missing");
    const tabs: NonNodeTileRefs = {
      "chat-draft": {
        type: "chat-draft",
        id: "chat-draft:bot",
        instanceId: "draft",
        name: "New bot",
        hostId: "host-a",
      },
      "chat-opening": {
        type: "chat-opening",
        id: "chat-opening-1",
        instanceId: "opening",
        name: "Fix the build",
        hostId: "host-a",
      },
      blank: makeBlankTileRef(),
      "browser-session": makeBrowserSessionTileRef({
        hostId: "host-a",
        sessionId: "session",
        tabId: "tab",
      }),
      "git-diff": makeGitBundleDiffTile({
        hostId: "host-a",
        runningDir: "/work/repo",
        bundleGroup: "changes",
        repositoryContext: null,
      }),
      "snapshot-diff": makeSnapshotCumulativeDiffTile({
        hostId: "host-a",
        chatId: "launch",
        filePath: "src/index.ts",
      }),
      "managed-command-output": makeManagedCommandOutputTileRef({
        commandId: "command",
        hostId: "host-a",
      }),
      "comm-graph": makeCommGraphTileRef(EPIC_ID),
      "bots-depth": makeBotsDepthTileRef(EPIC_ID),
      dashboard: makeDashboardTileRef({
        epicId: EPIC_ID,
        hostId: "host-a",
        dashboardTabId: null,
      }),
      "deleted-artifacts": makeDeletedArtifactsTileRef(EPIC_ID, "host-a"),
      "published-chat": makePublishedChatTileRef({
        taskId: EPIC_ID,
        chatId: "launch",
        ownerUserId: "viewer",
        ownerHostId: "host-a",
        name: "Published chat",
        hostId: "host-a",
      }),
      "outside-activity": makeOutsideActivityTileRef({
        epicId: EPIC_ID,
        hostId: "host-a",
        chatId: "launch",
        ownerUserId: "viewer",
        lineId: "line",
        day: 0,
        name: "#support",
        filter: "all",
        courier: true,
        place: null,
      }),
      "agent-conversation": makeAgentConversationTileRef({
        epicId: EPIC_ID,
        fromChatId: "launch",
        toChatId: "changelog",
        name: "Launch ⇄ Changelog",
      }),
      "pr-detail": makePrDetailTile({
        hostId: "host-a",
        githubHost: "github.com",
        owner: "traycerai",
        repo: "traycer",
        prNumber: 1,
        name: "Pull request",
      }),
      "pr-diff": makePrDiffTile({
        hostId: "host-a",
        githubHost: "github.com",
        owner: "traycerai",
        repo: "traycer",
        prNumber: 1,
      }),
      simulator: makeSimulatorTileRef({
        hostId: "host-a",
        simulatorId: "simulator",
        platform: "ios",
        name: "Simulator",
        instanceKey: null,
      }),
    };
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    function Providers(props: { readonly children: ReactNode }): ReactNode {
      return (
        <QueryClientProvider client={queryClient}>
          <EpicSessionContext value={handle}>
            {props.children}
          </EpicSessionContext>
        </QueryClientProvider>
      );
    }

    for (const tab of Object.values(tabs)) {
      const { container, unmount } = render(
        <TabItemIcon
          epicId={EPIC_ID}
          tab={tab}
          titleGenerationPending={false}
          browserPresentation={null}
        />,
        { wrapper: Providers },
      );
      expect(container.firstElementChild, tab.type).not.toBeNull();
      unmount();
    }
  });
});

describe("draft tab icon", () => {
  it.each([
    ["a new bot its mascot", null],
    [
      "a new thread the thread mark",
      { botChatId: "launch", anchorMessageId: null, anchorAt: null },
    ],
  ])("gives %s", async (_name, thread) => {
    const draft = await createChatDraft(
      {
        userId: "viewer",
        epicId: EPIC_ID,
        hostId: "host-a",
        thread,
        fork: null,
        anchorTitle: null,
        anchorText: null,
        startMessage: null,
      },
      null,
    );

    render(
      <QueryClientProvider client={new QueryClient()}>
        <TabItemIcon
          epicId={EPIC_ID}
          tab={{
            type: "chat-draft",
            id: draft.id,
            instanceId: "draft",
            name: "Draft",
            hostId: "host-a",
          }}
          titleGenerationPending={false}
          browserPresentation={null}
        />
      </QueryClientProvider>,
    );

    expect(screen.queryByTestId(`bot-mascot-${draft.chatId}`) !== null).toBe(
      thread === null,
    );
    expect(screen.queryByTestId("thread-mark") !== null).toBe(thread !== null);
  });
});
