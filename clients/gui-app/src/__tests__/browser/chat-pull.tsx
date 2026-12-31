import { useEffect, type ReactNode } from "react";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { LocalHostSnapshot } from "@traycer-clients/shared/platform/runner-host";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import { useTabsStore } from "@/stores/tabs/store";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicMigrationModal } from "@/components/epic-canvas/dialogs/epic-migration-modal";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TaskChatsWindow } from "@/components/chat-role-change/task-chats-window";
import { ThemeProvider } from "@/providers/theme-provider";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import {
  BRANCH_COMPUTER_METHODS,
  manifestOf,
} from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureSessionHostClient,
  mountFixturePage,
  openFixtureSessionAtHost,
} from "./chat-tree-fixture-session";
import type { ChatRecordSummaryV116 } from "@traycer/protocol/host/epic/chat-records";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { PENDING_CLOUD_CHATS } from "@/components/migration-lesson/test-support/pending-cloud-chat-answer";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { createPageQueryClient } from "./page-query-client";
import type { RoleChangesSent } from "../../../browser-tests/support/chat-pull-globals";
import "@/lib/theme-applier";
import "@/index.css";

const EPIC_ID = "browser-chat-pull";
const HOST_ID = mockLocalHostEntry.hostId;
const OWNER_ID = "chat-pull-owner";
const host: LocalHostSnapshot = {
  hostId: HOST_ID,
  websocketUrl: "ws://127.0.0.1:9/chat-pull",
  version: "2.0.0",
  pid: 1,
  systemHostName: "fixture-host",
  displayName: "fixture-host",
  availability: "available",
};
const sent: Array<RoleChangesSent[number]> = [];
const chatRows: ReadonlyArray<ChatRecordSummaryV116> = [
  record("pull-bot", "bot", null),
  record("pull-worker-one", "agent", "pull-bot"),
  record("pull-worker-two", "agent", "pull-bot"),
  { ...record("pull-thread", "thread", "pull-bot"), threadOf: "pull-bot" },
];

function record(
  chatId: string,
  chatKind: "bot" | "agent" | "thread",
  parentChatId: string | null,
): ChatRecordSummaryV116 {
  return {
    chatId,
    ownerUserId: OWNER_ID,
    originHostId: HOST_ID,
    title: chatId,
    isTitleEditedByUser: false,
    parentChatId,
    parentKind: parentChatId === null ? "none" : "chat",
    createdAt: 100,
    updatedAt: 101,
    archived: false,
    archivedAt: null,
    runSettingsSummary: null,
    revision: 1,
    visibility: "private",
    origin: "own",
    docResident: false,
    evicted: false,
    publicId: null,
    pendingMove: false,
    ownerEpoch: 0,
    chatKind,
  };
}

const roleHandlers: MockHandlerMap<HostRpcRegistry> = {
  "epic.listChatRecords": () => ({
    kind: "snapshot",
    chats: [...chatRows],
    listStamp: null,
    publicationRedirectRevision: null,
  }),
  "epic.previewChatRoleChange": (params) => {
    if (params.kind === "supported") {
      return {
        kind: "supported",
        changes: [{ from: "agent", to: "bot" }],
        undo: true,
      };
    }
    sent.push("preview");
    return {
      kind: "change",
      epicId: params.epicId,
      mark: "browser-chat-pull-mark",
      maxChats: 200,
      stopped: null,
      chats: params.chatIds.map((chatId) => ({
        chatId,
        status: "can-change",
        workers: 0,
        threadsToBots: 0,
        archivedThreadsToBots: 0,
        threadsMovedUp: 0,
      })),
    };
  },
  "epic.changeChatRole": (params) => {
    sent.push("change");
    return {
      results:
        params.kind === "change"
          ? params.chatIds.map((chatId) => ({ chatId, status: "changed" }))
          : [],
      stopped: null,
      undo: null,
    };
  },
};

recordNegotiatedHostManifest(
  HOST_ID,
  manifestOf(
    [
      ...BRANCH_COMPUTER_METHODS,
      "epic.previewChatRoleChange",
      "epic.changeChatRole",
    ],
    { "epic.listChatRecords": { major: 1, minor: 18 } },
  ),
);
useAuthStore.setState({
  status: "signed-in",
  profile: { userId: OWNER_ID, userName: OWNER_ID, email: "owner@example.com" },
  contextMetadata: { userId: OWNER_ID, username: OWNER_ID },
});

const queryClient = createPageQueryClient();
const runnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: host,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: true,
  traycerCli: undefined,
});
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "browser-chat-pull",
  extra: roleHandlers,
});
const sessionClient = createFixtureSessionHostClient({
  queryClient,
  requestId: () => "browser-chat-pull-session",
  bearerToken: "fixture-token",
  handlers: roleHandlers,
});
const SESSION = openFixtureSessionAtHost(
  {
    epicId: EPIC_ID,
    userId: OWNER_ID,
    context: {
      epicLight: {
        id: EPIC_ID,
        title: "Chat pull",
        initialUserPrompt: "",
        ticketCount: 0,
        specCount: 0,
        storyCount: 0,
        reviewCount: 0,
        status: "open",
        createdAt: 0,
        updatedAt: 0,
        createdBy: OWNER_ID,
        version: "1",
      },
      permissionRole: "owner",
      repos: [],
      workspaces: [],
      repoMapping: [],
      workspaceFolders: [],
      unresolvedRepos: [],
    },
  },
  HOST_ID,
);
handleHostIds.set(SESSION, HOST_ID);
await SESSION.flush();
const projections: ReadonlyArray<ChatProjection> = chatRows.map((chat) =>
  chatProjection(chat.chatId, {
    title: chat.title,
    hostId: HOST_ID,
    userId: OWNER_ID,
    chatKind: chat.chatKind,
    parentId: chat.parentChatId,
    threadOf: chat.threadOf,
    createdAt: chat.createdAt,
  }),
);
SESSION.store.setState({
  chatRecordListAuthoritative: true,
  chatRecordListCycle: SESSION.store.getState().statusCycle,
  chatRecordListFailed: false,
  chats: {
    allIds: projections.map((chat) => chat.id),
    byId: Object.fromEntries(projections.map((chat) => [chat.id, chat])),
  },
});
const tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
useTabsStore.getState().ensurePresent({ kind: "epic", id: tabId });

function Ready(props: { readonly children: ReactNode }): ReactNode {
  const binding = useHostBinding();
  useEffect(() => {
    binding?.hostClient.setRequestContext(
      createRendererContextFixture({ bearerToken: "fixture-token" }),
    );
  }, [binding]);
  return props.children;
}

/** The lesson of a migrated task in a pane of that many pixels, if asked for. */
const lessonPane = new URLSearchParams(window.location.search).get("lesson");
if (lessonPane !== null) {
  useWhatsNewStore.setState({ phase: "closed" });
  SESSION.store.setState({
    hasCurrentStatusSnapshot: true,
    lesson: { state: "due", migratedAt: 20000, hideForOtherTasks: "off" },
  });
}

export function ChatPullFixture(): ReactNode {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <ThemeProvider>
        <EpicSessionContext value={SESSION}>
          <EpicSessionHostClientContext value={sessionClient}>
            <EpicViewTabContext value={tabId}>
              <TabHostContext value={HOST_ID}>
                <Ready>
                  {lessonPane === null ? (
                    <TaskChatsWindow
                      epicId={EPIC_ID}
                      tabId={tabId}
                      onClose={() => undefined}
                    />
                  ) : (
                    <div
                      style={{ width: Number(lessonPane) }}
                      className="relative h-safe-dvh"
                    >
                      <EpicMigrationModal
                        tabId={tabId}
                        cloudChats={PENDING_CLOUD_CHATS}
                      />
                    </div>
                  )}
                </Ready>
              </TabHostContext>
            </EpicViewTabContext>
          </EpicSessionHostClientContext>
        </EpicSessionContext>
      </ThemeProvider>
    </FixtureProviders>
  );
}

mountFixturePage(ChatPullFixture);
window.__roleChangesSent = sent;
