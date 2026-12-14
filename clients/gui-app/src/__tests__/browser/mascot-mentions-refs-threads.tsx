import type { ReactNode } from "react";
import { QueryClient } from "@tanstack/react-query";
import * as Y from "yjs";
import { credentialsIdentityFromAuthenticatedUser } from "@traycer-clients/shared/auth/auth-validation";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ReferencedAgent } from "@traycer/protocol/host/agent/reference";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { ChatExpansionTestProviders } from "@/components/chat/__tests__/chat-expansion-test-providers";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { ChatTranscriptProvider } from "@/components/chat/chat-transcript-context";
import { ChatUserMessageContent } from "@/components/chat/chat-user-message-content";
import { UserMessageBody } from "@/components/chat/chat-message-user-body";
import { LocatedAgentReferenceChip } from "@/components/chat/located-agent-reference-chip";
import { TextSegment } from "@/components/chat/segments/text-segment";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { ManagedCommandChatBacklink } from "@/components/managed-commands/managed-command-chat-backlink";
import type {
  TaskBotSummary,
  TaskChatRow,
} from "@/components/task-bots/task-panel/task-bots-model";
import { TaskPanelThreadsTab } from "@/components/task-bots/task-panel/task-panel-threads-tab";
import { teammateTaskBots } from "@/components/task-bots/task-panel/teammate-task-chats";
import { TeammateTaskBotsContext } from "@/components/task-bots/task-panel/use-teammate-task-bots";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { TraycerChatReference } from "@/markdown/components/traycer-chat-reference";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  mountFixturePage,
  openFixtureSession,
} from "./chat-tree-fixture-session";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * THE MARKS ON MENTIONS, REFERENCES, BACKLINKS AND THREAD HEADINGS, in real
 * Chrome.
 *
 * One dark-theme gallery of the real components, a section per surface
 * (`[data-surface]`) and one `[data-item]` per row or chip inside it, over two
 * open tasks: the one the gallery sits in and another open in the same window.
 *
 * - `m6-mention`: a plain-text sent mention of a bot, a thread and a worker;
 * - `d4-reference`: an agent reference of each, drawn from the task's list;
 * - `d5-traycer-chat`: a `<traycer-chat>` chip of the other task's bot,
 *   thread and worker, and of a task not open here (`closed`);
 * - `d6-located`: a located agent chip of the other task's bot;
 * - `d1d2-a2a-card`: a received agent message card from the other task's bot;
 * - `n25-backlink`: a managed command's chat backlink to a bot, a thread and
 *   a worker;
 * - `n11-heading`: the Threads panel's group headings, `own` and `teammate`.
 */

const EPIC_ID = "mascot-refs-epic";
const OTHER_EPIC_ID = "mascot-refs-other-epic";
const CLOSED_EPIC_ID = "mascot-refs-closed-epic";
const HOST_ID = "mascot-refs-host";
const VIEW_TAB_ID = "mascot-refs-tab";
const VIEWER_ID = "mascot-refs-viewer";

const BOT_ID = "main-bot";
const THREAD_ID = "main-thread";
const WORKER_ID = "main-worker";
const OTHER_BOT_ID = "other-bot";
const OTHER_THREAD_ID = "other-thread";
const OTHER_WORKER_ID = "other-worker";
const N11_BOT_ID = "n11-own-bot";
const N11_THREAD_ID = "n11-own-thread";
const THEIR_BOT_ID = "n11-their-bot";
const THEIR_THREAD_ID = "n11-their-thread";

const BOT_PUBLIC_ID = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const THREAD_PUBLIC_ID = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const WORKER_PUBLIC_ID = "2a3b4c5d-6e7f-4a8b-8c9d-1e2f3a4b5c6d";
const LOCATED_PUBLIC_ID = "3a4b5c6d-7e8f-4a9b-8c0d-2e3f4a5b6c7d";

const OWN_LOOK: ChatAppearance = {
  mark: { kind: "mascot", shape: "cat" },
  color: "#e5484d",
};

const BODY: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [{ type: "text", text: "Please look at the failing test." }],
    },
  ],
};

function encodeBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function makeMeta(epicId: string): SnapshotMetaEpic {
  return {
    schemaVersion: "1.0",
    epicLight: {
      id: epicId,
      title: "Task",
      initialUserPrompt: "",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "open",
      createdAt: 0,
      updatedAt: 0,
      createdBy: "u",
      version: "1",
    },
    permissionRole: "editor",
    repos: [],
    workspaces: [],
    repoMapping: [],
    workspaceFolders: [],
    unresolvedRepos: [],
    hostStateVectorBase64: encodeBase64(Y.encodeStateVector(new Y.Doc())),
  };
}

function openSession(epicId: string): OpenedStoreForTest {
  const session = openFixtureSession({
    epicId,
    userId: null,
    meta: makeMeta(epicId),
    seedDoc: Y.encodeStateAsUpdate(new Y.Doc()),
  });
  handleHostIds.set(session, HOST_ID);
  return session;
}

function chatOf(
  id: string,
  title: string,
  kind: "bot" | "thread" | "agent",
  overrides: Parameters<typeof chatProjection>[1],
) {
  return chatProjection(id, {
    title,
    hostId: HOST_ID,
    userId: VIEWER_ID,
    chatKind: kind,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  });
}

const SESSION = openSession(EPIC_ID);
const OTHER_SESSION = openSession(OTHER_EPIC_ID);

const MAIN_CHATS = [
  chatOf(BOT_ID, "Release helper", "bot", { appearance: OWN_LOOK }),
  chatOf(THREAD_ID, "Changelog thread", "thread", { threadOf: BOT_ID }),
  chatOf(WORKER_ID, "Test fixer", "agent", { parentId: BOT_ID }),
  chatOf(N11_BOT_ID, "Planning helper", "bot", { appearance: OWN_LOOK }),
  chatOf(N11_THREAD_ID, "Quarter plan", "thread", { threadOf: N11_BOT_ID }),
];
const OTHER_CHATS = [
  chatOf(OTHER_BOT_ID, "Other task helper", "bot", { appearance: OWN_LOOK }),
  chatOf(OTHER_THREAD_ID, "Other task thread", "thread", {
    threadOf: OTHER_BOT_ID,
  }),
  chatOf(OTHER_WORKER_ID, "Other task fixer", "agent", {
    parentId: OTHER_BOT_ID,
  }),
];

function seed(session: OpenedStoreForTest, chats: typeof MAIN_CHATS): void {
  session.store.setState({
    hostTransportStatus: "open",
    snapshotLoaded: true,
    chats: {
      allIds: chats.map((chat) => chat.id),
      byId: Object.fromEntries(chats.map((chat) => [chat.id, chat])),
    },
  });
}
seed(SESSION, MAIN_CHATS);
seed(OTHER_SESSION, OTHER_CHATS);

useAuthStore
  .getState()
  .setSignedIn(
    { userId: VIEWER_ID, userName: "Viewer", email: "viewer@example.com" },
    { userId: VIEWER_ID, username: "Viewer" },
    [],
  );

// The task's reference list, which D4's chips are drawn from.
SESSION.store.getState().applyChatRecordRefs(
  [
    [BOT_ID, BOT_PUBLIC_ID, "Release helper"],
    [THREAD_ID, THREAD_PUBLIC_ID, "Changelog thread"],
    [WORKER_ID, WORKER_PUBLIC_ID, "Test fixer"],
  ].map(([chatId, publicId, title]) => ({
    chatId,
    ownerUserId: VIEWER_ID,
    originHostId: HOST_ID,
    title,
    publicId,
    pendingMove: false,
  })),
  null,
  true,
  VIEWER_ID,
);

const LOCATED_AGENT: ReferencedAgent = {
  identity: {
    taskId: OTHER_EPIC_ID,
    chatId: OTHER_BOT_ID,
    ownerUserId: VIEWER_ID,
  },
  ownerHostId: HOST_ID,
  publicId: LOCATED_PUBLIC_ID,
  title: "Other task helper",
};

recordNegotiatedHostMethods(HOST_ID, [
  "agent.resolveReference",
  "agent.resolveMessagePeer",
]);

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const localHost = {
  hostId: HOST_ID,
  websocketUrl: "ws://127.0.0.1:9/rpc",
  version: "2.0.0",
  pid: 4343,
  systemHostName: "mascot-refs-fixture",
  displayName: "mascot-refs-fixture",
  availability: "available",
} as const;

const SIGN_IN_TOKEN = "mascot-refs-token";
const baseUser = createAuthenticatedUserFixture(undefined);
const fixtureUser = createAuthenticatedUserFixture({
  user: { ...baseUser.user, id: VIEWER_ID },
});

/** A signed-in window: its host requests carry a bearer the runner accepts. */
class SignedInRunnerHost extends MockRunnerHost {
  override validateAuthTokenIdentity(bearer: string) {
    return Promise.resolve(
      bearer === SIGN_IN_TOKEN
        ? { kind: "valid" as const, user: fixtureUser }
        : { kind: "rejected" as const },
    );
  }
}

const runnerHost = new SignedInRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});

await runnerHost.tokenStore.signIn(
  { token: SIGN_IN_TOKEN, refreshToken: "mascot-refs-refresh" },
  credentialsIdentityFromAuthenticatedUser(fixtureUser),
);
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "mascot-mentions-refs-threads",
  extra: {
    "agent.resolveReference": () => ({
      result: { match: "agent", agent: LOCATED_AGENT },
    }),
    "agent.resolveMessagePeer": () => ({
      peer: {
        epicId: OTHER_EPIC_ID,
        agentId: OTHER_BOT_ID,
        hostId: HOST_ID,
        title: "Other task helper",
        surface: "gui",
        bot: null,
      },
    }),
  },
});

function receivedFromOtherTask(): ChatMessage {
  return {
    ...makeMessageAt(1, "user", 1),
    content: "Please look at the failing test.",
    structuredContent: BODY,
    persistentMessageId: "received-1",
    senderLabel: "Other task helper",
    agentSenderInfo: {
      agentId: OTHER_BOT_ID,
      senderTitle: "Other task helper",
      expectReply: false,
      responseId: null,
    },
    agentMessage: {
      kind: "agent",
      content: BODY,
      fromAgentId: OTHER_BOT_ID,
      senderTitle: "Other task helper",
      senderHarnessId: "codex",
      reply: { expectsReply: false },
    },
  };
}

function theirRow(
  chatId: string,
  extra: Partial<CloudChatSummaryV13>,
): CloudChatSummaryV13 {
  return {
    identity: { taskId: EPIC_ID, chatId, ownerUserId: "teammate-user" },
    ownerHostId: "teammate-host",
    createdAt: 100,
    visibility: "task",
    title: null,
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 200,
    headSha256: null,
    publishedAt: null,
    throughRecordSeq: null,
    isOwnedByViewer: false,
    ...extra,
  };
}

const TEAMMATES = teammateTaskBots(
  [
    theirRow(THEIR_BOT_ID, { title: "Roadmap helper", chatKind: "bot" }),
    theirRow(THEIR_THREAD_ID, {
      title: "Which quarter first?",
      chatKind: "thread",
      threadOf: THEIR_BOT_ID,
    }),
  ],
  { statesKinds: true, artifactIds: [] },
);

function taskRow(
  id: string,
  title: string,
  extra: Partial<TaskChatRow>,
): TaskChatRow {
  return {
    id,
    title,
    parentId: null,
    threadOf: null,
    chatKind: null,
    appearance: undefined,
    createdAt: 1,
    updatedAt: 1,
    archivedAt: null,
    ownedByViewer: true,
    hostId: HOST_ID,
    userId: VIEWER_ID,
    starterUserId: VIEWER_ID,
    pendingMove: false,
    ...extra,
  };
}

const OWN_BOTS: ReadonlyArray<TaskBotSummary> = [
  {
    chat: taskRow(N11_BOT_ID, "Planning helper", {
      chatKind: "bot",
      appearance: OWN_LOOK,
    }),
    state: {
      activity: "idle",
      needsYou: null,
      failed: false,
      ownFailed: false,
      activeWorkers: 0,
    },
    threads: [
      {
        chat: taskRow(N11_THREAD_ID, "Quarter plan", {
          chatKind: "thread",
          threadOf: N11_BOT_ID,
        }),
        botId: N11_BOT_ID,
        working: false,
        needsYou: false,
      },
    ],
    archivedThreadIds: [],
    archivedThreads: [],
    failedHostIds: [],
  },
];
useTaskPanelStore.getState().setThreadFilter(VIEW_TAB_ID, "all");

useSettingsStore.getState().setTheme("dark");

function Surface(props: {
  readonly name: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <section
      data-surface={props.name}
      className="flex w-full flex-col gap-1.5 rounded-lg border border-border p-3"
    >
      <h2 className="text-ui-xs tracking-wider text-muted-foreground uppercase">
        {props.name}
      </h2>
      {props.children}
    </section>
  );
}

function Item(props: {
  readonly name: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div data-item={props.name} className="flex w-full items-center text-ui-sm">
      {props.children}
    </div>
  );
}

function LocatedChip(): ReactNode {
  const client = useHostClientForHostId(HOST_ID);
  if (client === null) return null;
  return (
    <LocatedAgentReferenceChip
      publicId={LOCATED_PUBLIC_ID}
      hostClient={client}
      fallback={<span data-located-fallback />}
    />
  );
}

function Mention(props: { readonly chatId: string }): ReactNode {
  return (
    <ChatUserMessageContent
      openMentions={false}
      content={`@chat:${EPIC_ID}/${props.chatId}`}
      attachments={[]}
    />
  );
}

function Reference(props: { readonly publicId: string }): ReactNode {
  return (
    <TextSegment
      findUnitId={null}
      markdown={props.publicId}
      isStreaming={false}
      nextStepActions={null}
    />
  );
}

function ChatChip(props: {
  readonly epicId: string;
  readonly chatId: string;
}): ReactNode {
  return (
    <TraycerChatReference
      data-epic-id={props.epicId}
      data-chat-id={props.chatId}
    >
      written label
    </TraycerChatReference>
  );
}

function Backlink(props: { readonly chatId: string }): ReactNode {
  return (
    <ManagedCommandChatBacklink
      tabId={VIEW_TAB_ID}
      chatId={props.chatId}
      fallbackHostId={HOST_ID}
      testId={`backlink-${props.chatId}`}
      className={undefined}
    />
  );
}

export function MascotMentionsRefsThreadsFixture(): ReactNode {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <EpicSessionContext value={SESSION}>
        <SnapshotLoadingProvider
          value={{ snapshotLoaded: true, snapshotFetchError: null }}
        >
          <EpicViewTabContext value={VIEW_TAB_ID}>
            <TabHostContext value={HOST_ID}>
              <ChatTranscriptProvider
                value={{
                  chatId: "gallery-chat",
                  hostId: HOST_ID,
                  payerHostId: HOST_ID,
                }}
              >
                <ChatExpansionTestProviders tileInstanceId="mascot-refs-tile">
                  <TeammateTaskBotsContext value={TEAMMATES}>
                    <div className="min-h-safe-dvh w-full bg-canvas p-4 text-canvas-foreground">
                      <div className="flex w-full max-w-[720px] flex-col gap-3">
                        <Surface name="m6-mention">
                          <Item name="bot">
                            <Mention chatId={BOT_ID} />
                          </Item>
                          <Item name="thread">
                            <Mention chatId={THREAD_ID} />
                          </Item>
                          <Item name="worker">
                            <Mention chatId={WORKER_ID} />
                          </Item>
                        </Surface>
                        <Surface name="d4-reference">
                          <Item name="bot">
                            <Reference publicId={BOT_PUBLIC_ID} />
                          </Item>
                          <Item name="thread">
                            <Reference publicId={THREAD_PUBLIC_ID} />
                          </Item>
                          <Item name="worker">
                            <Reference publicId={WORKER_PUBLIC_ID} />
                          </Item>
                        </Surface>
                        <Surface name="d5-traycer-chat">
                          <Item name="bot">
                            <ChatChip
                              epicId={OTHER_EPIC_ID}
                              chatId={OTHER_BOT_ID}
                            />
                          </Item>
                          <Item name="thread">
                            <ChatChip
                              epicId={OTHER_EPIC_ID}
                              chatId={OTHER_THREAD_ID}
                            />
                          </Item>
                          <Item name="worker">
                            <ChatChip
                              epicId={OTHER_EPIC_ID}
                              chatId={OTHER_WORKER_ID}
                            />
                          </Item>
                          <Item name="closed">
                            <ChatChip
                              epicId={CLOSED_EPIC_ID}
                              chatId="closed-chat"
                            />
                          </Item>
                        </Surface>
                        <Surface name="d6-located">
                          <Item name="bot">
                            <LocatedChip />
                          </Item>
                        </Surface>
                        <Surface name="d1d2-a2a-card">
                          <Item name="bot">
                            <div className="w-full">
                              <UserMessageBody
                                actions={null}
                                message={receivedFromOtherTask()}
                              />
                            </div>
                          </Item>
                        </Surface>
                        <Surface name="n25-backlink">
                          <Item name="bot">
                            <Backlink chatId={BOT_ID} />
                          </Item>
                          <Item name="thread">
                            <Backlink chatId={THREAD_ID} />
                          </Item>
                          <Item name="worker">
                            <Backlink chatId={WORKER_ID} />
                          </Item>
                        </Surface>
                        <Surface name="n11-heading">
                          <div className="w-full max-w-80">
                            <TaskPanelThreadsTab
                              epicId={EPIC_ID}
                              tabId={VIEW_TAB_ID}
                              bots={OWN_BOTS}
                            />
                          </div>
                        </Surface>
                      </div>
                    </div>
                  </TeammateTaskBotsContext>
                </ChatExpansionTestProviders>
              </ChatTranscriptProvider>
            </TabHostContext>
          </EpicViewTabContext>
        </SnapshotLoadingProvider>
      </EpicSessionContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <MascotMentionsRefsThreadsFixture />);
