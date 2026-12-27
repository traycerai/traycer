import { useState, type ReactNode } from "react";
import { DndContext } from "@dnd-kit/core";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ConnectorInUseItem } from "@traycer/protocol/environment/connector-in-use";
import type { ConnectorServiceName } from "@traycer/protocol/environment/connector-service-name";
import type { SlackAppState } from "@traycer/protocol/environment/connector-slack-app";
import type { BotChannel } from "@traycer/protocol/environment/connector-bot-settings";
import type { GitlabBotResponse } from "@traycer/protocol/environment/gitlab-bots";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { ArchiveBotDialog } from "@/components/task-bots/archive-bot-dialog";
import { BotSettingsDialogMount } from "@/components/task-bots/bot-settings-dialog";
import { DeleteBotDialog } from "@/components/task-bots/delete-bot-dialog";
import { TaskAttentionScope } from "@/components/task-bots/task-panel/task-attention-scope";
import { TaskPanelBotsTab } from "@/components/task-bots/task-panel/task-panel-bots-tab";
import { TaskPanelDrawerContext } from "@/components/task-bots/task-panel/task-panel-drawer-context";
import { TaskPanelScrollerContext } from "@/components/task-bots/task-panel/task-rail-context";
import {
  useFrontBotChatId,
  useOpenTaskBots,
} from "@/components/task-bots/task-panel/use-task-bots";
import { Toaster } from "@/components/ui/sonner";
import {
  BotConnectorSettingsClientContext,
  type BotConnectorSettingsClient,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { __setAgentActivityStateForTests } from "@/stores/agent-activity-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { useSettingsStore } from "@/stores/settings/settings-store";
import "@/lib/theme-applier";
import "@/index.css";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  createFixtureSessionHostClient,
  fixtureTreeSlice,
  mountFixturePage,
  openFixtureSession,
} from "./chat-tree-fixture-session";
import { createPageQueryClient } from "./page-query-client";
import { triggerFormWorld } from "./trigger-form-world";

/**
 * The real Archive bot and Delete bot windows, open over their task, with a
 * stand-in for the connector server: the bot answers in Slack and GitLab, has
 * two Sentry triggers, one thread and one worker. `?mode=` is `archive`, `busy`
 * (its worker is working) or `delete`; `&list=long` adds sixteen webhooks, and
 * `&list=gitlab` puts the bot on GitLab under two names; `&theme=light` draws
 * it light.
 *
 * `?mode=menu` is the task's real Bots list instead, with the windows its row
 * menus open: "Incident triage", "Release helper" with one Sentry trigger, and
 * "Docs writer", whose worker is working. `&drawer=1` is the phone's.
 * `window.__botWindowsProbe` tells what was archived, deleted and removed.
 */
interface BotWindowsProbe {
  readonly archived: () => ReadonlyArray<string>;
  readonly deleted: () => ReadonlyArray<string>;
  /** The triggers and channels removed from each bot, by its chat. */
  readonly removed: () => Readonly<Record<string, ReadonlyArray<string>>>;
}

declare global {
  interface Window {
    __botWindowsProbe?: BotWindowsProbe;
  }
}

const PARAMS = new URLSearchParams(window.location.search);
const MODE = PARAMS.get("mode") ?? "archive";
const EPIC_ID = "bot-windows-epic";
const HOST_ID = mockLocalHostEntry.hostId;
const VIEWER_ID = "bot-windows-viewer";
const BOT_ID = "bot-triage";
const THREAD_ID = "thread-checkout";
const WORKER_ID = "worker-sentry";
const BOT_TITLE = "Incident triage";
const RELEASE_BOT_ID = "bot-release";
const DOCS_BOT_ID = "bot-docs";
const DOCS_WORKER_ID = "worker-screens";

function chatOf(
  id: string,
  title: string,
  overrides: Parameters<typeof chatProjection>[1],
) {
  return chatProjection(id, {
    title,
    hostId: HOST_ID,
    userId: VIEWER_ID,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  });
}

const BOT = chatOf(BOT_ID, BOT_TITLE, { chatKind: "bot" });
const CHATS = [
  BOT,
  chatOf(THREAD_ID, "Checkout errors", {
    chatKind: "thread",
    threadOf: BOT_ID,
    parentId: BOT_ID,
  }),
  chatOf(WORKER_ID, "Sentry triage", { chatKind: "agent", parentId: BOT_ID }),
  ...(MODE === "menu"
    ? [
        chatOf(RELEASE_BOT_ID, "Release helper", { chatKind: "bot" }),
        chatOf(DOCS_BOT_ID, "Docs writer", { chatKind: "bot" }),
        chatOf(DOCS_WORKER_ID, "Screenshot refresh", {
          chatKind: "agent",
          parentId: DOCS_BOT_ID,
        }),
      ]
    : []),
];

const SESSION = openFixtureSession({
  epicId: EPIC_ID,
  userId: VIEWER_ID,
  context: {
    epicLight: {
      id: EPIC_ID,
      title: "Fix the checkout bug",
      initialUserPrompt: "",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "open",
      createdAt: 0,
      updatedAt: 0,
      createdBy: VIEWER_ID,
      version: "1",
    },
    permissionRole: "owner",
    repos: [],
    workspaces: [],
    repoMapping: [],
    workspaceFolders: [],
    unresolvedRepos: [],
  },
});
handleHostIds.set(SESSION, HOST_ID);
SESSION.store.setState({
  hostTransportStatus: "open",
  snapshotLoaded: true,
  chatRecordListAuthoritative: true,
});
showChats(CHATS);

function showChats(chats: ReadonlyArray<ChatProjection>): void {
  SESSION.store.setState({
    chats: {
      allIds: chats.map((chat) => chat.id),
      byId: Object.fromEntries(chats.map((chat) => [chat.id, chat])),
    },
    tree: fixtureTreeSlice(
      chats.map((chat) => ({
        id: chat.id,
        parentId: chat.parentId,
        title: chat.title,
        type: "chat",
        createdAt: 1,
        updatedAt: 1,
      })),
    ),
  });
}

useAuthStore
  .getState()
  .setSignedIn(
    { userId: VIEWER_ID, userName: "Viewer", email: "viewer@example.com" },
    { userId: VIEWER_ID, username: "Viewer" },
    [],
  );
const working = [
  ...(MODE === "busy" ? [WORKER_ID] : []),
  ...(MODE === "menu" ? [DOCS_WORKER_ID] : []),
];
__setAgentActivityStateForTests(
  { [EPIC_ID]: { working, turn: working } },
  "local",
  "connected",
);

const sentry = triggerFormWorld({
  scene: "listed",
  long: false,
  botKey: { taskId: EPIC_ID, botOwnerKey: VIEWER_ID, botChatId: BOT_ID },
  viewerId: VIEWER_ID,
  authorId: VIEWER_ID,
  workerId: WORKER_ID,
});

function inUse(
  provider: ConnectorInUseItem["provider"],
  bindingId: string | null,
  name: string,
): ConnectorInUseItem {
  return {
    botChatId: BOT_ID,
    provider,
    bindingId,
    name,
    kind: bindingId === null ? "channel" : "trigger",
  };
}

const IN_USE = [
  inUse("slack", null, `@${BOT_TITLE}`),
  {
    ...inUse("gitlab", null, "GitLab"),
    bindingId: "gitlab-bot",
  },
  inUse("sentry", "66666666-6666-4666-8666-666666666666", "all"),
  inUse("sentry", "99999999-9999-4999-8999-999999999999", "checkout-web"),
  {
    ...inUse("sentry", "77777777-7777-4777-8777-777777777777", "release"),
    botChatId: RELEASE_BOT_ID,
  },
  ...(PARAMS.get("list") === "long"
    ? Array.from({ length: 16 }, (_, index) =>
        inUse(
          "webhook",
          `webhook-${String(index + 1)}`,
          `Deploy hook ${String(index + 1)}`,
        ),
      )
    : []),
];

const GITLAB_GROUPS =
  PARAMS.get("list") === "gitlab" ? ["acme", "northwind"] : ["acme"];
const ON_GITLAB: GitlabBotResponse = {
  connection: null,
  bot: {
    state: "on",
    base: "incident-triage",
    ending: "-acme",
    version: "00000000-0000-4000-8000-000000000072",
    names: GITLAB_GROUPS.map((group, index) => ({
      username: `incident-triage-${group}`,
      scope: "group",
      scopeId: String(index + 1),
      scopeLabel: group,
      url: `https://gitlab.com/${group}`,
    })),
    mentions: "all",
    missing: [],
    failure: null,
  },
};

let slackName = "Incident triage";
const serviceName = (name: string): ConnectorServiceName => ({
  name,
  followsDisplayName: name === BOT_TITLE,
  version: "service-name-v1",
  workspaceLabel: "Acme",
  maxLength: 35,
  username: null,
});
const SLACK_INSTALL_KEY = "00000000-0000-4000-8000-000000000010";
const slackApp = (): SlackAppState => ({
  state: "connected",
  installKey: SLACK_INSTALL_KEY,
  name: slackName,
  openUrl: "https://slack.com/app_redirect?app=A_FIXTURE",
});
const channels: readonly BotChannel[] = [
  {
    provider: "slack",
    state: "connected",
    installKey: SLACK_INSTALL_KEY,
    enabled: true,
    handle: "incident-triage",
    groupId: "slack-workspace",
    refusal: null,
  },
];

function answer(
  request: BotConnectorSettingsRequest,
): Promise<BotConnectorSettingsResult> {
  switch (request.op) {
    case "in-use.list":
      return Promise.resolve({
        kind: "ok",
        answer: {
          op: request.op,
          items: IN_USE.filter(
            (item) => item.botChatId === request.query.botChatId,
          ),
        },
      });
    case "in-use.remove": {
      const { botChatId, items } = request.write;
      removed[botChatId] = items.map((item) => item.bindingId ?? item.provider);
      return Promise.resolve({ kind: "ok", answer: { op: request.op } });
    }
    case "mentions.list":
      return Promise.resolve({
        kind: "ok",
        answer: {
          op: request.op,
          mentions: [],
          chatMentions: null,
          waitingNames: [],
          githubRemoved: false,
          canEdit: true,
        },
      });
    case "channels.list":
      return Promise.resolve({
        kind: "ok",
        answer: { op: request.op, channels, mayChange: true },
      });
    case "slack-app.get":
      return Promise.resolve({
        kind: "ok",
        answer: { op: request.op, slackApp: slackApp() },
      });
    case "service-name.get":
      return Promise.resolve({
        kind: "ok",
        answer: {
          op: request.op,
          name:
            request.query.provider === "slack" ? serviceName(slackName) : null,
        },
      });
    case "service-name.update": {
      if (request.write.name === "Already used")
        return Promise.resolve({
          kind: "service_name_refused",
          code: "SERVICE_NAME_CONFLICT",
        });
      slackName = request.write.name ?? BOT_TITLE;
      return Promise.resolve({
        kind: "ok",
        answer: { op: request.op, name: serviceName(slackName) },
      });
    }
    case "gitlab.get":
      return Promise.resolve({
        kind: "ok",
        answer: { op: request.op, gitlab: ON_GITLAB },
      });
    default:
      return sentry.answer(request) ?? Promise.resolve({ kind: "unavailable" });
  }
}

const CONNECTOR_SERVER: BotConnectorSettingsClient = {
  signIn: () => SIGN_IN,
  subscribe: () => () => undefined,
  send: answer,
};
const SIGN_IN = { identity: VIEWER_ID, session: 1, credential: 0 };

const archived: string[] = [];
const deleted: string[] = [];
const removed: Record<string, ReadonlyArray<string>> = {};
window.__botWindowsProbe = {
  archived: () => archived,
  deleted: () => deleted,
  removed: () => removed,
};
const shownChats = (): ReadonlyArray<ChatProjection> =>
  Object.values(SESSION.store.getState().chats.byId);

const queryClient = createPageQueryClient();
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "bot-windows",
  extra: {},
});
const sessionHostClient = createFixtureSessionHostClient({
  queryClient,
  requestId: () => "bot-windows-session-request",
  bearerToken: "bot-windows-token",
  handlers: {
    "epic.setChatArchived": ({ chatId }) => {
      archived.push(chatId);
      showChats(
        shownChats().map((chat) =>
          chat.id === chatId ? { ...chat, archivedAt: 2 } : chat,
        ),
      );
      return { updated: true, outcome: "applied" };
    },
    "epic.deleteChat": ({ chatId }) => {
      deleted.push(chatId);
      showChats(shownChats().filter((chat) => chat.id !== chatId));
      return {
        deleted: true,
        publicationChatId: null,
        outcome: "applied",
      };
    },
  },
});
useSettingsStore
  .getState()
  .setTheme(PARAMS.get("theme") === "light" ? "light" : "dark");

recordNegotiatedHostManifest(HOST_ID, {
  "epic.setChatArchived": { major: 1, minor: 1 },
  "epic.deleteChat": { major: 1, minor: 2 },
});
const TAB_ID = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");

const nothing = (): void => undefined;
const WINDOW = {
  epicId: EPIC_ID,
  bot: BOT,
  unasked: null,
  onOpenChange: nothing,
  returnFocusTo: null,
  onFocusReturnComplete: undefined,
  onPresent: undefined,
};

export function BotsList(): ReactNode {
  const bots = useOpenTaskBots(EPIC_ID);
  const frontBotId = useFrontBotChatId(TAB_ID);
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  return (
    <TaskPanelDrawerContext value={PARAMS.has("drawer") ? nothing : null}>
      <TaskAttentionScope epicId={EPIC_ID} tabId={TAB_ID}>
        <div ref={setScroller} className="h-safe-dvh w-full max-w-80">
          <TaskPanelScrollerContext value={scroller}>
            <TaskPanelBotsTab
              epicId={EPIC_ID}
              tabId={TAB_ID}
              sessionHostId={HOST_ID}
              bots={bots}
              frontBotId={frontBotId}
            />
          </TaskPanelScrollerContext>
        </div>
      </TaskAttentionScope>
    </TaskPanelDrawerContext>
  );
}

export function BotWindow(): ReactNode {
  switch (MODE) {
    case "menu":
      return (
        <EpicViewTabContext value={TAB_ID}>
          <DndContext>
            <BotsList />
          </DndContext>
          <BotSettingsDialogMount epicId={EPIC_ID} />
          <Toaster />
        </EpicViewTabContext>
      );
    case "delete":
      return <DeleteBotDialog {...WINDOW} onDeleted={nothing} />;
    default:
      return (
        <ArchiveBotDialog {...WINDOW} hostId={HOST_ID} onArchived={nothing} />
      );
  }
}

export function BotWindowsPage(): ReactNode {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <BotConnectorSettingsClientContext value={CONNECTOR_SERVER}>
        <EpicSessionContext value={SESSION}>
          <EpicSessionHostClientContext value={sessionHostClient}>
            <div className="min-h-safe-dvh w-full bg-canvas">
              <BotWindow />
            </div>
          </EpicSessionHostClientContext>
        </EpicSessionContext>
      </BotConnectorSettingsClientContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <BotWindowsPage />);
