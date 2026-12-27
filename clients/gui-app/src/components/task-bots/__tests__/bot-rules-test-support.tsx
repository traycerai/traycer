/**
 * The fake connector server, task session and mount the suites about what a
 * bot's rules do on archive and delete share. It mocks nothing: a suite that
 * renders a bot dialog repeats the `vi.mock` of the host runtime and assigns
 * its `spineRef` from {@link createSpine}.
 */
import { act, render, type RenderResult } from "@testing-library/react";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import {
  MockHostMessenger,
  type MockHandlerMap,
} from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type {
  BotConnectorSettingsAnswer,
  BotConnectorSettingsFailure,
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type {
  BotChannel,
  ConnectorBindingDetails,
} from "@traycer/protocol/environment/connector-bot-settings";
import type {
  ConnectorInUseItem,
  ConnectorInUseRemove,
} from "@traycer/protocol/environment/connector-in-use";
import type { ConnectorMentionChoice } from "@traycer/protocol/environment/connector-mentions";
import type { ConnectorTriggerDescriptors } from "@traycer/protocol/environment/connector-trigger-descriptors";
import type { GitlabBotResponse } from "@traycer/protocol/environment/gitlab-bots";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import {
  FakeClient,
  GITHUB_EVENTS,
  GITHUB_ROW,
  stored,
} from "@/components/task-bots/bot-triggers/__tests__/bot-triggers-test-support";
import { fixtureTreeSlice } from "@/__tests__/browser/chat-tree-fixture-session";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { createAppQueryClient } from "@/lib/query-client";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
} from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { newEmptyEpicSession } from "@/stores/epics/open-epic/test-support/empty-epic-session";
import type { LaneServedSession } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import type { UnaskedBotLeave } from "@/stores/task-bots/unasked-bot-leave-store";

/** The two calls about what a service keeps in a bot. */
export const IN_USE_LIST = "in-use.list";
export const IN_USE_REMOVE = "in-use.remove";

export const BOT_OWNER = "owner-1";

let pressed = 0;

/** A press with no window, as the task's surface hands it to the dialog. */
export function unaskedPress(
  press: Pick<UnaskedBotLeave, "taskId" | "botChatId" | "view" | "pressedAt">,
): UnaskedBotLeave {
  pressed += 1;
  return { ...press, id: pressed };
}

/** The bot chat an item names; no window reads it. */
const ITEM_BOT_CHAT = "bot-chat";

export function webhookRule(
  bindingId: string,
  name: string,
): ConnectorInUseItem {
  return {
    botChatId: ITEM_BOT_CHAT,
    provider: "webhook",
    bindingId,
    name,
    kind: "trigger",
  };
}

export function githubRule(
  bindingId: string,
  name: string,
): ConnectorInUseItem {
  return {
    botChatId: ITEM_BOT_CHAT,
    provider: "github",
    bindingId,
    name,
    kind: "trigger",
  };
}

/**
 * A bot called Reviewer that answers on GitHub in one repository and has three
 * triggers there. The server lists the triggers alone: the choice of
 * repository stays with an archived bot.
 */
export function reviewerServer(): RulesServer {
  const triggers = [
    { id: "g1", kind: "pull_request_opened" },
    { id: "g2", kind: "issue_opened" },
    { id: "g3", kind: "check_suite_failed" },
  ];
  const server = createRulesServer(
    triggers.map(({ id, kind }) => githubRule(id, kind)),
  );
  server.bindings = [...triggers, { id: "choice", kind: "comment" }].map(
    ({ id, kind }) => ({
      ...GITHUB_ROW,
      id,
      triggers: [{ kind, parameters: {} }],
    }),
  );
  server.descriptors = {
    providers: [
      {
        provider: "github",
        bindingSchema: GITHUB_EVENTS,
        installs: [{ installKey: "G1", accountDisplayName: null }],
      },
    ],
  };
  server.places = [{ key: "repo:1", label: "Repo One" }];
  server.mentions = [
    {
      provider: "github",
      state: "narrowed",
      scopes: [{ installKey: "G1", scopeKey: "repo:1" }],
      names: [{ installKey: "G1", scopeKey: null, mentionName: "reviewer" }],
    },
  ];
  return server;
}

/** The lines of {@link reviewerServer}'s triggers, in any order. */
export const REVIEWER_ROWS = [
  "GitHubRepo One · Failed check suites",
  "GitHubRepo One · New issues",
  "GitHubRepo One · New pull requests",
];

export function linearChannelRule(botChatId: string): ConnectorInUseItem {
  return {
    botChatId,
    provider: "linear",
    bindingId: "ln:22222222222242228222222222222222",
    name: "Linear",
    kind: "channel",
  };
}

/** A name another service's members reach the bot by: it has no rule. */
export function nameOnly(name: string): ConnectorInUseItem {
  return {
    botChatId: ITEM_BOT_CHAT,
    provider: "slack",
    bindingId: null,
    name,
    kind: "channel",
  };
}

/** A bot's own name in Jira, then `triggers` of its rules there. */
export function ownJiraApp(
  address: string,
  triggers: ReadonlyArray<string>,
): ConnectorInUseItem[] {
  const item = {
    botChatId: ITEM_BOT_CHAT,
    provider: "jira",
  } as const;
  return [
    {
      ...item,
      bindingId: "jira-app",
      name: address,
      kind: "channel",
      ownApp: true,
    },
    ...triggers.map((bindingId): ConnectorInUseItem => ({
      ...item,
      bindingId,
      name: bindingId,
      kind: "trigger",
    })),
  ];
}

/** A bot's own Telegram bot, and a group it hears everything in. */
export const TELEGRAM_IN_USE: ConnectorInUseItem[] = [
  {
    botChatId: ITEM_BOT_CHAT,
    provider: "telegram",
    bindingId: null,
    name: "Telegram",
    kind: "channel",
    stays: "release_notes_bot",
  },
  {
    botChatId: ITEM_BOT_CHAT,
    provider: "telegram",
    bindingId: "group-1",
    name: "Launch team · All messages",
    kind: "trigger",
  },
];

/** What a removal names of each item. */
export function removedItems(
  items: ReadonlyArray<ConnectorInUseItem>,
): ConnectorInUseRemove["items"] {
  return items.map(({ provider, bindingId, kind }) => ({
    provider,
    bindingId,
    kind,
  }));
}

/**
 * A webhook rule as the bindings list carries it, received by `receiver`;
 * undefined leaves the field out.
 */
export function receivedBinding(
  id: string,
  receiver: string | null | undefined,
): ConnectorBindingDetails {
  const binding = stored({
    id,
    provider: "webhook",
    installKey: "W1",
    scopeKey: `hook:${id}`,
    triggers: [],
  });
  return receiver === undefined
    ? binding
    : { ...binding, receiverChatId: receiver };
}

/** The archive's and delete's read-back of the record they changed. */
export function emptyChatRecords() {
  return {
    kind: "snapshot" as const,
    publicationRedirectRevision: null,
    listStamp: null,
    chats: [],
  };
}

export interface RulesServer {
  rules: ConnectorInUseItem[];
  bindings: ConnectorBindingDetails[];
  inUseFailure: BotConnectorSettingsFailure | null;
  bindingsFailure: BotConnectorSettingsFailure | null;
  /** What the next removals answer, one each; once empty they succeed. */
  removeFailures: BotConnectorSettingsFailure[];
  /** Holds the in-use read until it settles. */
  inUseHold: Promise<void> | null;
  /** The reads a row's words come from; null leaves that read unanswered. */
  descriptors: ConnectorTriggerDescriptors | null;
  linearApp: Promise<BotConnectorSettingsResult>;
  mentions: ConnectorMentionChoice[] | null;
  channels: BotChannel[] | null;
  gitlab: GitlabBotResponse | null;
  places: Array<{ key: string; label: string }> | null;
  readonly requests: BotConnectorSettingsRequest[];
  /** Calls in the order they arrived; a suite appends the host's own. */
  readonly events: string[];
  readonly client: FakeClient;
  /** What each removal wrote, in the order sent. */
  removals(): ReadonlyArray<ConnectorInUseRemove>;
  count(op: string): number;
}

/** `answer` with what the server holds; holding null leaves the read unanswered. */
function answered<T>(
  held: T | null,
  answer: (held: T) => BotConnectorSettingsAnswer,
): BotConnectorSettingsResult {
  return held === null
    ? { kind: "unavailable" }
    : { kind: "ok", answer: answer(held) };
}

export function createRulesServer(rules: ConnectorInUseItem[]): RulesServer {
  const requests: BotConnectorSettingsRequest[] = [];
  const events: string[] = [];
  const respond = async (
    request: BotConnectorSettingsRequest,
  ): Promise<BotConnectorSettingsResult> => {
    requests.push(request);
    events.push(request.op);
    switch (request.op) {
      case IN_USE_LIST: {
        if (server.inUseHold !== null) await server.inUseHold;
        return (
          server.inUseFailure ?? {
            kind: "ok",
            answer: { op: IN_USE_LIST, items: [...server.rules] },
          }
        );
      }
      case IN_USE_REMOVE:
        return (
          server.removeFailures.shift() ?? {
            kind: "ok",
            answer: { op: IN_USE_REMOVE },
          }
        );
      case "bindings.list":
        return (
          server.bindingsFailure ?? {
            kind: "ok",
            answer: {
              op: "bindings.list",
              bindings: [...server.bindings],
              supportsPause: true,
            },
          }
        );
      case "descriptors.list":
        return answered(server.descriptors, (descriptors) => ({
          op: "descriptors.list",
          descriptors,
        }));
      case "linear-app.get":
        return server.linearApp;
      case "mentions.list":
        return server.mentions === null
          ? { kind: "unavailable" }
          : {
              kind: "ok",
              answer: {
                op: request.op,
                mentions: server.mentions,
                chatMentions: null,
                waitingNames: [],
                githubRemoved: false,
                canEdit: true,
              },
            };
      case "channels.list":
        return answered(server.channels, (channels) => ({
          op: "channels.list",
          channels,
        }));
      case "gitlab.get":
        return answered(server.gitlab, (gitlab) => ({
          op: "gitlab.get",
          gitlab,
        }));
      case "options.list":
        return server.places === null
          ? { kind: "unavailable" }
          : {
              kind: "ok",
              answer: {
                op: request.op,
                page: { options: server.places, nextCursor: null },
              },
            };
      default:
        return { kind: "unavailable" };
    }
  };
  const server: RulesServer = {
    rules,
    bindings: [],
    inUseFailure: null,
    bindingsFailure: null,
    removeFailures: [],
    inUseHold: null,
    descriptors: null,
    linearApp: Promise.resolve({ kind: "unavailable" }),
    mentions: null,
    channels: null,
    gitlab: null,
    places: null,
    requests,
    events,
    client: new FakeClient(respond),
    removals: () =>
      requests.flatMap((request) =>
        request.op === IN_USE_REMOVE ? [request.write] : [],
      ),
    count: (op) => requests.filter((request) => request.op === op).length,
  };
  return server;
}

/** The app's own client, so its `staleTime` applies; retries come at once. */
export function rulesQueryClient(): QueryClient {
  const client = createAppQueryClient();
  const defaults = client.getDefaultOptions();
  client.setDefaultOptions({
    queries: { ...defaults.queries, retryDelay: 0 },
    mutations: { ...defaults.mutations, retryDelay: 0 },
  });
  return client;
}

export function createSpine(
  queryClient: QueryClient,
  handlers: MockHandlerMap<HostRpcRegistry>,
): HostClient<HostRpcRegistry> {
  let requestCount = 0;
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (id) =>
      id === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => `bot-rules-req-${String((requestCount += 1))}`,
      handlers,
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "bot-rules-token",
    }),
  );
  return spine;
}

export interface MountedBotTask {
  readonly view: RenderResult;
  readonly epic: LaneServedSession["handle"];
  /** Draws `dialog` in place of the one shown; null closes it. */
  show(dialog: ReactNode): void;
}

export function mountBotTask(input: {
  readonly taskId: string;
  readonly chats: ReadonlyArray<ChatProjection>;
  readonly queryClient: QueryClient;
  readonly spine: HostClient<HostRpcRegistry>;
  readonly server: RulesServer;
  readonly dialog: ReactNode;
}): MountedBotTask {
  const { taskId, chats, queryClient, spine, server } = input;
  const epic = newEmptyEpicSession(taskId, mockLocalHostEntry.hostId).handle;
  act(() => {
    epic.store.setState({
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
          createdAt: 0,
          updatedAt: 0,
        })),
      ),
      chatRecordListAuthoritative: true,
    });
  });
  const viewTabId = useEpicCanvasStore.getState().openEpicTab(taskId, "Task");
  const tree = (dialog: ReactNode): ReactNode => (
    <QueryClientProvider client={queryClient}>
      <BotConnectorSettingsClientContext value={server.client}>
        <EpicSessionContext value={epic}>
          <EpicSessionHostClientContext
            value={spine.createRequester(mockLocalHostEntry)}
          >
            <EpicViewTabContext value={viewTabId}>{dialog}</EpicViewTabContext>
          </EpicSessionHostClientContext>
        </EpicSessionContext>
      </BotConnectorSettingsClientContext>
    </QueryClientProvider>
  );
  const view = render(tree(input.dialog));
  return {
    view,
    epic,
    show: (dialog) => view.rerender(tree(dialog)),
  };
}
