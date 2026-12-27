/** A bot and its environment's Linear, as the fake connector server holds them. */
import type { ChatService } from "@traycer/protocol/environment/connector-chat-services";
import type { Reply as LinearAppReply } from "@traycer/protocol/environment/connector-linear-app";
import type { ConnectorMentionChoice } from "@traycer/protocol/environment/connector-mentions";
import type {
  ConnectorPlaceRow,
  ConnectorPlacesResponse,
} from "@traycer/protocol/environment/connector-places";
import type { ConnectorTriggerDescriptor } from "@traycer/protocol/environment/connector-trigger-descriptors";
import {
  createServer,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import type {
  BotConnectorSettingsFailure,
  BotConnectorSettingsRequest,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import {
  placeRow,
  placesPage,
} from "@/components/task-bots/bot-channels/__tests__/bot-places-fixtures";

export const INSTALL = "linear-install-1";
export const HANDLE = "@Reviewer";

export const INSTALLED: ConnectorTriggerDescriptor = {
  provider: "linear",
  bindingSchema: {
    triggers: [],
    scopeKinds: ["team"],
    mentionScope: { key: "all", label: "All teams", narrowKind: "team" },
  },
  installs: [{ installKey: INSTALL, accountDisplayName: "Acme" }],
};
export const NOT_INSTALLED: ConnectorTriggerDescriptor = {
  ...INSTALLED,
  installs: [],
};

export const EVERYWHERE: ConnectorMentionChoice = {
  provider: "linear",
  state: "everywhere",
  scopes: [],
  names: [
    {
      installKey: INSTALL,
      scopeKey: null,
      mentionName: "Reviewer",
      workspaceKey: "a".repeat(64),
      workspaceLabel: "Acme",
      followsDisplayName: false,
    },
  ],
};
export const IN_ENGINEERING: ConnectorMentionChoice = {
  ...EVERYWHERE,
  state: "narrowed",
  scopes: [{ installKey: INSTALL, scopeKey: "team:engineering" }],
};

const TEAMS = [
  { key: "team:engineering", label: "Engineering" },
  { key: "team:design", label: "Design" },
];

export const ENGINEERING = placeRow({
  place: "team:engineering",
  name: "Engineering",
  kind: "team",
  level: "everything",
  receiverChatId: "worker-1",
  posts: { count: 12, more: false },
});
export const ISSUE = placeRow({
  place: "team:engineering",
  thread: "ENG-42",
  name: "ENG-42 Checkout fails on expired cards",
  inPlace: "Engineering",
  kind: "issue",
  level: "replies",
  receiverChatId: "thread-1",
});

function hearing(rows: readonly ConnectorPlaceRow[]): ConnectorPlacesResponse {
  return placesPage({
    places: rows.filter((row) => row.thread === null),
    threads: rows.filter((row) => row.thread !== null),
    levels: {
      place: ["everything", "mentions"],
      thread: ["everything", "replies", "mentions"],
    },
  });
}

export interface Linear {
  /** The bot's place in Linear; null where Linear isn't connected. */
  readonly choice: ConnectorMentionChoice | null;
  readonly services: readonly ChatService[] | null;
  readonly rows: readonly ConnectorPlaceRow[] | null;
  /** Override the default app for this bot. */
  readonly app?: LinearAppReply;
  readonly appFailure?: BotConnectorSettingsFailure | null;
  readonly onAppAction?: (
    request: Extract<
      BotConnectorSettingsRequest,
      { op: "linear-app.connect" | "linear-app.change" }
    >,
  ) => LinearAppReply | BotConnectorSettingsFailure;
}

export const ADDED: Linear = { choice: EVERYWHERE, services: [], rows: [] };

const APP_REF = {
  installKey: "11111111-1111-4111-8111-111111111111",
  ownershipGeneration: "22222222-2222-4222-8222-222222222222",
  stamp: "33333333-3333-4333-8333-333333333333",
};

export function linearApp(name: string): LinearAppReply {
  return {
    linearApp: {
      state: "connected",
      ref: APP_REF,
      workspaceName: "Acme",
      workspaceUrl: "https://linear.app/acme",
      name,
      number: null,
      expiresAt: null,
      actions: ["disconnect"],
    },
  };
}

export function linearAppNone(): LinearAppReply {
  return {
    linearApp: {
      state: "none",
      ref: null,
      workspaceName: null,
      workspaceUrl: null,
      name: null,
      number: null,
      expiresAt: null,
      actions: ["connect"],
    },
  };
}

export function linearServer({
  choice,
  services,
  rows,
  app: appOverride,
  appFailure,
  onAppAction,
}: Linear): Server {
  const app =
    appOverride ??
    (choice === null
      ? {
          linearApp: {
            state: "service" as const,
            ref: null,
            workspaceName: null,
            workspaceUrl: null,
            name: null,
            number: null,
            expiresAt: null,
            actions: ["connect" as const],
          },
        }
      : linearApp("Reviewer"));
  const appAction =
    onAppAction ??
    ((
      request: Extract<
        BotConnectorSettingsRequest,
        { op: "linear-app.connect" | "linear-app.change" }
      >,
    ) => {
      if (request.op === "linear-app.connect") return linearApp("Reviewer");
      if (request.action === "disconnect") return linearAppNone();
      return { kind: "not_found" } as const;
    });
  return createServer({
    channels: [],
    descriptors: [choice === null ? NOT_INSTALLED : INSTALLED],
    mentions: choice === null ? [] : [choice],
    optionsByScopeKind: { team: TEAMS },
    chatServices: services,
    places: rows === null ? null : hearing(rows),
    linearApp: app,
    linearAppFailure: appFailure ?? null,
    onLinearApp: appAction,
  });
}

/** Linear's name route can be varied without changing the shared connector fake. */
export function linearNameServer(linear: Linear, name: string | null): Server {
  const server = linearServer(linear);
  if (name !== null)
    server.state.serviceNameByInstall[`linear:${APP_REF.installKey}`] = {
      name,
      followsDisplayName: false,
      version: "linear-name-v1",
      workspaceLabel: "Acme",
      maxLength: 120,
      username: null,
    };
  return server;
}
