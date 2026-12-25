import { useEffect, useState, type ReactNode } from "react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { ChatComposer } from "@/components/chat/composer/chat-composer";
import { NO_PROVIDER_FALLBACK } from "@/components/chat/fallback/fallback-state";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { ThemeProvider } from "@/providers/theme-provider";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useTabsStore } from "@/stores/tabs/store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  mountFixturePage,
  openFixtureSession,
} from "./chat-tree-fixture-session";
import type { EarlyMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import "@/lib/theme-applier";
import "@/index.css";
import { createPageQueryClient } from "./page-query-client";

const EPIC_ID = "at-menu-task-chats-epic";
const HOST_ID = "at-menu-task-chats-host";
const OWNER_ID = "at-menu-task-chats-owner";
useAuthStore.setState({
  status: "signed-in",
  profile: {
    userId: OWNER_ID,
    userName: "Owner",
    email: "owner@example.com",
  },
  contextMetadata: { userId: OWNER_ID, username: "Owner" },
});

const RELEASE_ID = "release-helper";
const BUILD_ID = "build-runner";
const RELEASE_THREAD_ID = "release-thread-one";
const RELEASE_THREAD_TWO_ID = "release-thread-two";
const RELEASE_WORKER_ID = "release-worker-one";
const RELEASE_WORKER_TWO_ID = "release-worker-two";
const RELEASE_THREAD_WORKER_ID = "release-thread-worker";
const BUILD_THREAD_ID = "build-thread-one";
const BUILD_THREAD_TWO_ID = "build-thread-two";
const BUILD_WORKER_ID = "build-worker-one";
const BUILD_WORKER_TWO_ID = "build-worker-two";
const DEFAULT_CHAT_ID = RELEASE_THREAD_ID;
const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "claude-sonnet-4-5",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

interface AtMenuProbe {
  readonly ready: true;
  mentions(): string[];
  draft(): { mentions: string[]; text: string };
  select(chatId: string): void;
  reset(): void;
}

declare global {
  interface Window {
    __atMenuProbe?: AtMenuProbe;
  }
}

const queryClient = createPageQueryClient();
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "at-menu-task-chats",
  extra: {},
});
const META: EarlyMetaEpic = {
  epicLight: {
    id: EPIC_ID,
    title: "Task chat mentions",
    initialUserPrompt: "",
    ticketCount: 0,
    specCount: 0,
    storyCount: 0,
    reviewCount: 0,
    status: "open",
    createdAt: 0,
    updatedAt: 0,
    createdBy: "fixture-user",
    version: "1",
  },
  permissionRole: "editor",
  repos: [],
  workspaces: [],
  repoMapping: [],
  workspaceFolders: [],
  unresolvedRepos: [],
};
const SESSION = openFixtureSession({
  epicId: EPIC_ID,
  userId: null,
  context: META,
});
handleHostIds.set(SESSION, HOST_ID);

const NOW = Date.now();
function taskChat(
  id: string,
  title: string,
  overrides: Partial<ChatProjection>,
): ChatProjection {
  return chatProjection(id, {
    title,
    hostId: HOST_ID,
    userId: OWNER_ID,
    ...overrides,
  });
}

const chatRows = [
  taskChat(RELEASE_ID, "Release helper", {
    chatKind: "bot",
    createdAt: NOW - 120_000,
  }),
  taskChat(BUILD_ID, "Build runner", {
    chatKind: "bot",
    createdAt: NOW - 110_000,
  }),
  taskChat(RELEASE_THREAD_ID, "Release thread one", {
    chatKind: "thread",
    threadOf: RELEASE_ID,
    createdAt: NOW - 105_000,
  }),
  taskChat(RELEASE_THREAD_TWO_ID, "Release thread two", {
    chatKind: "thread",
    threadOf: RELEASE_ID,
    createdAt: NOW - 95_000,
  }),
  taskChat(RELEASE_WORKER_ID, "Release worker one", {
    chatKind: "agent",
    parentId: RELEASE_ID,
    createdAt: NOW - 100_000,
  }),
  taskChat(RELEASE_WORKER_TWO_ID, "Release worker two", {
    chatKind: "agent",
    parentId: RELEASE_ID,
    archivedAt: NOW - 1_000,
    createdAt: NOW - 90_000,
  }),
  taskChat(RELEASE_THREAD_WORKER_ID, "Release thread one worker", {
    chatKind: "agent",
    parentId: RELEASE_THREAD_ID,
    createdAt: NOW - 85_000,
  }),
  taskChat(BUILD_THREAD_ID, "Build thread one", {
    chatKind: "thread",
    threadOf: BUILD_ID,
    createdAt: NOW - 80_000,
  }),
  taskChat(BUILD_THREAD_TWO_ID, "Build thread two", {
    chatKind: "thread",
    threadOf: BUILD_ID,
    createdAt: NOW - 75_000,
  }),
  taskChat(BUILD_WORKER_ID, "Build worker one", {
    chatKind: "agent",
    parentId: BUILD_ID,
    createdAt: NOW - 70_000,
  }),
  taskChat(BUILD_WORKER_TWO_ID, "Build worker two", {
    chatKind: "agent",
    parentId: BUILD_ID,
    createdAt: NOW - 65_000,
  }),
];
SESSION.store.setState({
  chats: {
    allIds: chatRows.map((chat) => chat.id),
    byId: Object.fromEntries(chatRows.map((chat) => [chat.id, chat])),
  },
});

const VIEW_TAB_ID = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
useTabsStore.getState().ensurePresent({ kind: "epic", id: VIEW_TAB_ID });
useSettingsStore.getState().setTheme("dark");

function draftSnapshot(chatId: string): { mentions: string[]; text: string } {
  const ids: string[] = [];
  const text: string[] = [];
  const visit = (node: JsonContent): void => {
    if (node.type === "mention" && typeof node.attrs?.chatId === "string") {
      ids.push(node.attrs.chatId);
    }
    if (node.type === "text" && typeof node.text === "string") {
      text.push(node.text);
    }
    for (const child of node.content ?? []) visit(child);
  };
  visit(readComposerDraftSnapshot({ epicId: EPIC_ID, chatId }).content);
  return { mentions: ids, text: text.join("") };
}

export function Page(): ReactNode {
  const [chatId, setChatId] = useState(
    new URLSearchParams(window.location.search).get("chat") ?? DEFAULT_CHAT_ID,
  );
  useEffect(() => {
    window.__atMenuProbe = {
      ready: true,
      mentions: () => draftSnapshot(chatId).mentions,
      draft: () => draftSnapshot(chatId),
      select: setChatId,
      reset: () => {
        useComposerDraftStore
          .getState()
          .clearDraft({ epicId: EPIC_ID, chatId });
      },
    };
    return () => {
      delete window.__atMenuProbe;
    };
  }, [chatId]);

  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <ThemeProvider>
        <EpicSessionContext value={SESSION}>
          <EpicViewTabContext value={VIEW_TAB_ID}>
            <TabHostContext value={HOST_ID}>
              <main className="flex h-safe-dvh w-full flex-col bg-canvas text-canvas-foreground">
                <div className="min-h-0 flex-1" />
                <div data-bot-composer={chatId}>
                  <ChatComposer
                    taskId={chatId}
                    isActive
                    sendDisabled={false}
                    sendDisabledHint={null}
                    sendDisabledNotice="toast"
                    mentionRoots={[]}
                    runWorkingDirectory={null}
                    fallbackToGlobalMentionRoots={false}
                    currentEpicId={EPIC_ID}
                    viewTabId={VIEW_TAB_ID}
                    settingsSeed={SETTINGS}
                    fallbackSettingsSeed={SETTINGS}
                    providerFallback={NO_PROVIDER_FALLBACK}
                    onSubmitMessage={() => false}
                    onSideChat={null}
                    onSettingsChange={null}
                    activeTurnStatus={null}
                    steerCapable={false}
                    steerProtocolSupported={false}
                    autoPermissionModeProtocolSupported={null}
                    ultracodeProtocolSupported={false}
                    supplyFiles={() => null}
                    getDraftBlobBridgeSupported={() => false}
                    getActiveTurnForSteer={() => null}
                    editingQueueItemId={null}
                    onCancelQueueEdit={null}
                    hasPendingApprovals={false}
                    stopDisabled={false}
                    onStopTurn={null}
                    workspaceControls={null}
                    workspaceAvailability={{
                      status: "ready",
                      disabledHint: null,
                    }}
                    topSpacing="normal"
                    topSlot={null}
                    restingSandbox={null}
                  />
                </div>
              </main>
            </TabHostContext>
          </EpicViewTabContext>
        </EpicSessionContext>
      </ThemeProvider>
    </FixtureProviders>
  );
}

mountFixturePage(() => <Page />);
