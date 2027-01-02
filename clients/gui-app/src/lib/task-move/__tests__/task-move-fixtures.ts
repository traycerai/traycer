import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import type { ConfigurationConnectorServer } from "@traycer-clients/shared/environment/configuration-settings";
import type { MoveInputs } from "../task-move-overview";
import type { TaskMoveSurroundings } from "../task-move-progress";

export const MOVE_ID = "6f1c2a4e-8d3b-4c5a-9e7f-0a1b2c3d4e5f";

/** A person's own task moving to a team, being prepared. */
export function baseMove(overrides: Partial<TaskMove>): TaskMove {
  return {
    moveId: MOVE_ID,
    from: { kind: "personal", userId: "user-me" },
    to: { kind: "team", environmentId: "env-acme" },
    targetHostId: "host-box",
    state: "preparing",
    endReason: null,
    chats: [],
    requestedByUserId: null,
    expiresAt: null,
    pausedThreads: [],
    ...overrides,
  };
}

export function surroundingsOf(
  overrides: Partial<TaskMoveSurroundings>,
): TaskMoveSurroundings {
  return {
    toName: "Acme",
    agentTitles: new Map([["chat-1", "Find the p99 regression"]]),
    agentAppearances: new Map(),
    agentHosts: new Map([["chat-1", "host-laptop"]]),
    offlineHostIds: new Set(),
    busyChatIds: new Set(),
    stoppableChatIds: new Set(),
    startedHere: false,
    hostLabels: new Map([["host-box", "build-box-01"]]),
    names: new Map(),
    viewer: { userId: "user-me", adminOfEnvironmentIds: new Set() },
    ...overrides,
  };
}

export const LAPTOP = "host-laptop";
export const MINI = "host-mini";

export function makeServer(input: {
  readonly name: string;
  readonly url: string | null;
  readonly itemKey: string;
  readonly overrides: Partial<ConfigurationConnectorServer>;
}): ConfigurationConnectorServer {
  return {
    serverId: "srv-1",
    name: input.name,
    transport: "http",
    url: input.url,
    command: null,
    args: [],
    env: [],
    credential: {
      kind: "none",
      secretId: null,
      secretName: null,
      owned: false,
    },
    item: {
      key: input.itemKey,
      revision: 1,
      toolToggles: {},
      offFor: [],
    },
    updatedAt: undefined,
    authType: "NO_AUTH",
    oauthConnected: false,
    oauthPresent: false,
    ownCredential: false,
    hasCustomHeaders: false,
    ...input.overrides,
  };
}

export const INPUTS: MoveInputs = {
  collaborators: undefined,
  targetTeamId: null,
  sourceEnvironmentId: null,
  direction: "personal-to-team",
  teamName: "Acme Platform",
  environmentId: "env-acme",
  chats: [
    {
      chatId: "c-api",
      title: "Find the p99 regression",
      hostId: LAPTOP,
      ownerUserId: "user-me",
      isPrivate: false,
      providerId: null,
      parentChatId: null,
      chatKind: "bot",
      appearance: null,
      publishedAt: null,
    },
    {
      chatId: "c-notes",
      title: "Write the summary",
      hostId: LAPTOP,
      ownerUserId: "user-me",
      isPrivate: false,
      providerId: null,
      parentChatId: null,
      chatKind: "bot",
      appearance: null,
      publishedAt: null,
    },
    {
      chatId: "c-pool",
      title: "Compare pool sizes",
      hostId: MINI,
      ownerUserId: "user-me",
      isPrivate: false,
      providerId: null,
      parentChatId: null,
      chatKind: "bot",
      appearance: null,
      publishedAt: null,
    },
    {
      chatId: "c-scratch",
      title: "Flame graph scratch",
      hostId: LAPTOP,
      ownerUserId: "user-me",
      isPrivate: true,
      providerId: null,
      parentChatId: null,
      chatKind: "bot",
      appearance: null,
      publishedAt: null,
    },
  ],
  sources: [
    {
      hostId: LAPTOP,
      label: "MacBook Pro",
      state: "ok",
      facts: {
        truncated: false,
        chats: [
          {
            chatId: "c-api",
            folderPaths: ["/code/checkout-api"],
            requestedSecrets: ["STRIPE_KEY"],
            mcpServers: [],
          },
          {
            chatId: "c-notes",
            folderPaths: ["/code/latency-notes"],
            requestedSecrets: [],
            mcpServers: [],
          },
          {
            chatId: "c-scratch",
            folderPaths: ["/code/checkout-api"],
            requestedSecrets: ["PRIVATE_KEY"],
            mcpServers: [],
          },
        ],
        folders: [
          {
            folderPath: "/code/checkout-api",
            workspacePath: "/code/checkout-api",
            unpushedCommits: 3,
            uncommittedFiles: 4,
            checkFailed: false,
          },
          {
            folderPath: "/code/latency-notes",
            workspacePath: "/code/latency-notes",
            unpushedCommits: 0,
            uncommittedFiles: 0,
            checkFailed: false,
          },
        ],
      },
    },
    { hostId: MINI, label: "Mac mini", state: "off" },
  ],
  targets: [
    {
      hostId: "host-box",
      label: "build-box-01",
      sandbox: false,
      providerIds: null,
      off: false,
      sandboxState: null,
    },
  ],
  viewerUserId: "user-me",
  notInPersonal: [],
  preview: {
    refusals: [],
    losesAccess: [{ kind: "person", userId: "user-priya" }, { kind: "link" }],
    blockingChats: [],
    stayingChats: 1,
    bindingImpacts: [],
  },
  names: new Map([["user-priya", "Priya Shah"]]),
  activeTurnChatIds: new Set(),
  runningShellChatIds: new Set(),
  destinationAccess: { canEdit: true, transportReadOnly: false },
  destinationSecrets: {
    status: "ok",
    names: new Set(),
    computerNames: new Set(),
  },
  secretsReachComputers: false,
  destinationConnectors: {
    services: { status: "ok", services: [] },
    servers: { status: "ok", servers: [] },
  },
};

/** One thousand chats in one tree, and one bot on a second computer. */
export const LARGE_MOVE: MoveInputs = {
  ...INPUTS,
  chats: [
    INPUTS.chats[0],
    ...Array.from({ length: 999 }, (_, i) => ({
      ...INPUTS.chats[0],
      chatId: `worker-${String(i)}`,
      chatKind: "agent" as const,
      parentChatId: INPUTS.chats[0].chatId,
    })),
    INPUTS.chats[2],
  ],
};
