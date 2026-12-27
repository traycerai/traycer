import "../../../../__tests__/test-browser-apis";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, renderHook, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { assistantTaskIdFor } from "@traycer/protocol/host/epic/assistant-task";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { useSubagentContinueAsChat } from "@/components/chat/segments/subagent-continue-as-chat";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import { OlderComputerCloneAction } from "@/components/epic-canvas/renderers/older-computer-clone-action";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { stubRouter } from "@/components/epic-canvas/canvas/__tests__/pane-opener-test-fixture";
import { SendToButton } from "@/components/task-bots/send-to-button";
import { BotRowMenuContent } from "@/components/task-bots/task-panel/bot-row-menu";
import { taskChatRowOf } from "@/components/task-bots/task-panel/task-bots-model";
import { TooltipProvider } from "@/components/ui/tooltip";
import { composerSource } from "@/lib/commands/sources/composer.source";
import { useBotsOpenerItems } from "@/lib/commands/sources/open/agents-subpage";
import type { CommandContext } from "@/lib/commands/types";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { newEmptyEpicSession } from "@/stores/epics/open-epic/test-support/empty-epic-session";

vi.mock("@/hooks/epic/use-epic-continue-subagent-mutation", () => ({
  useEpicContinueSubagent: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/host/use-host-supports-method", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-supports-method")
  >()),
  useHostMethodSchemaVersion: () => ({ major: 1, minor: 1 }),
}));
vi.mock(
  "@/components/epic-canvas/renderers/use-chat-clone-on-host-switch",
  () => ({
    useChatCloneOnHostSwitch: () => ({
      clone: vi.fn(),
      cloning: false,
      unavailableOnPool: false,
      readUnavailableOnPool: () => false,
    }),
  }),
);
// The Bots sub-page's reads of a task no computer is serving yet.
vi.mock("@/lib/commands/sources/open/use-active-epic-projection", () => ({
  useActiveEpicProjection: () => null,
  useActiveEpicHandle: () => null,
  useActiveEpicHostId: () => null,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => null,
}));
vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({ data: [] }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatList: () => ({
    data: { chats: [] },
    isEnabled: false,
    isPending: false,
    isError: false,
    error: null,
  }),
}));
vi.mock("@/hooks/epics/use-epic-collaborators-query", () => ({
  useEpicCollaboratorsQuery: () => ({ data: { flatRows: [] } }),
}));
vi.mock(
  "@/hooks/chats/use-chat-publication-targets",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/chats/use-chat-publication-targets")
    >()),
    useChatPublicationTargets: () => ({ data: undefined }),
  }),
);

const USER_ID = "user-1";

function commandContext(epicId: string): CommandContext {
  return {
    pathname: "/",
    router: stubRouter,
    activeTabId: "tab-1",
    activeEpicId: epicId,
    focusedComposerKind: "chat-tile",
    targetGroupId: "group-1",
  };
}

function paletteNewBot(epicId: string): boolean {
  const { result } = renderHook(() =>
    composerSource.useItems(commandContext(epicId)),
  );
  return result.current.some((item) => item.id === "composer:new-chat:replace");
}

function openerNewBot(epicId: string): boolean {
  const { result } = renderHook(() =>
    useBotsOpenerItems(commandContext(epicId)),
  );
  return result.current.some((item) => item.id === "open:chats:new");
}

async function sendToNewBot(epicId: string): Promise<boolean> {
  render(
    <TooltipProvider>
      <SendToButton
        epicId={epicId}
        recipients={[
          {
            chatId: "bot-1",
            kind: "bot",
            title: "Kickoff",
            appearance: null,
            canReceive: true,
          },
        ]}
        sendTo={null}
        verb="Send to"
        onSend={vi.fn()}
        onNewBot={vi.fn()}
        variant="outline"
        disabled={false}
        pending={false}
        onMenuOpenChange={null}
        onMenuClosed={null}
        menuContainer={null}
      />
    </TooltipProvider>,
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Choose who to send to" }),
  );
  await screen.findByRole("menuitem", { name: "Kickoff" });
  return screen.queryByRole("menuitem", { name: "New bot" }) !== null;
}

function subagentContinueAsChat(epicId: string): boolean {
  const { result } = renderHook(() =>
    useSubagentContinueAsChat({
      drillIn: { openId: "card-1", open: vi.fn(), close: vi.fn() },
      messages: [
        {
          ...makeMessage(1, "assistant"),
          segments: [
            {
              id: "card-1",
              kind: "subagent",
              name: "reviewer",
              agentType: null,
              task: "Review",
              progressUpdates: [],
              result: null,
              isStreaming: false,
              endState: null,
              stopped: false,
              startedAt: null,
              durationMs: null,
              spawnToolCallId: null,
              parentId: null,
              workflowMeta: null,
              toolImageResults: [],
              children: [],
            },
          ],
        },
      ],
      epicId,
      chatId: "chat-1",
      hostId: "host-1",
      viewTabId: "tab-1",
      settings: {
        ultracode: false,
        harnessId: "codex",
        model: "model-1",
        permissionMode: "supervised",
        reasoningEffort: null,
        serviceTier: null,
        agentMode: "regular",
        profileId: null,
      },
      canAct: true,
      isLiveSession: true,
    }),
  );
  return result.current !== null;
}

function olderComputerClone(epicId: string): boolean {
  render(
    <OlderComputerCloneAction
      chat={{ epicId, tabId: "tab-1", chatId: "chat-1" }}
      sourceHostId="host-1"
    />,
  );
  return screen.queryByTestId("chat-older-computer-clone") !== null;
}

function botMenuIds(epicId: string): ReadonlyArray<string> {
  recordNegotiatedHostMethods("host-1", ["epic.setChatArchived"]);
  const { handle } = newEmptyEpicSession(epicId, "host-1");
  let ids: ReadonlyArray<string> = [];
  render(
    <EpicSessionContext value={handle}>
      <BotRowMenuContent
        target={{
          epicId,
          sessionHostId: "host-1",
          bot: taskChatRowOf(
            chatProjection("bot-1", { chatKind: "bot", hostId: "host-1" }),
            {},
          ),
          offersThread: false,
          openSkills: () => undefined,
          openChangeList: () => undefined,
          opener: () => null,
          holdAnchor: null,
          privacy: null,
        }}
        render={(entries) => {
          ids = entries.map((entry) => entry.id);
          return null;
        }}
      />
    </EpicSessionContext>,
  );
  return ids;
}

interface AssistantTaskEntry {
  readonly name: string;
  readonly offered: (epicId: string) => boolean | Promise<boolean>;
}

const ENTRIES: ReadonlyArray<AssistantTaskEntry> = [
  { name: "the palette's New bot", offered: paletteNewBot },
  { name: "the Bots sub-page's New bot", offered: openerNewBot },
  { name: "Send to's New bot", offered: sendToNewBot },
  {
    name: "Continue as an agent on a subagent",
    offered: subagentContinueAsChat,
  },
  { name: "Clone for an older computer", offered: olderComputerClone },
  {
    name: "Archive in the bot's menu",
    offered: (epicId) => botMenuIds(epicId).includes("archive-bot"),
  },
  {
    name: "Delete in the bot's menu",
    offered: (epicId) => botMenuIds(epicId).includes("delete-bot"),
  },
];

beforeEach(() => {
  useAuthStore.setState({
    contextMetadata: { userId: USER_ID, username: "User" },
  });
});

afterEach(() => {
  cleanup();
  __getOpenEpicRegistryForTests().disposeAll();
  resetNegotiatedManifests();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

describe("the assistant task keeps its one bot", () => {
  it.each(ENTRIES)(
    "offers $name in an ordinary task and not in the assistant task",
    async ({ offered }) => {
      expect(await offered("epic-1")).toBe(true);
      cleanup();

      expect(await offered(assistantTaskIdFor(USER_ID))).toBe(false);
    },
  );

  it("offers Change to… only for another bot in its menu", () => {
    const ordinary = botMenuIds("epic-1");
    expect(ordinary.indexOf("change-to")).toBeGreaterThan(
      ordinary.indexOf("notifications"),
    );
    expect(ordinary.indexOf("change-to")).toBeLessThan(
      ordinary.indexOf("archive-bot"),
    );

    expect(botMenuIds(assistantTaskIdFor(USER_ID))).not.toContain("change-to");
  });
});
