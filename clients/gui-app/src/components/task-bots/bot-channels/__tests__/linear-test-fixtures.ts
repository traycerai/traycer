/** A bot and its environment's Linear, as the fake connector server holds them. */
import type { ChatService } from "@traycer/protocol/environment/connector-chat-services";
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
import {
  placeRow,
  placesPage,
} from "@/components/task-bots/bot-channels/__tests__/bot-places-fixtures";

export const INSTALL = "linear-install-1";
export const HANDLE = "@traycerai Reviewer";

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
export const REMOVED: ConnectorMentionChoice = {
  ...EVERYWHERE,
  state: "removed",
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
}

export const ADDED: Linear = { choice: EVERYWHERE, services: [], rows: [] };

export function linearServer({ choice, services, rows }: Linear): Server {
  return createServer({
    channels: [],
    descriptors: [choice === null ? NOT_INSTALLED : INSTALLED],
    mentions: choice === null ? [] : [choice],
    optionsByScopeKind: { team: TEAMS },
    chatServices: services,
    places: rows === null ? null : hearing(rows),
  });
}
