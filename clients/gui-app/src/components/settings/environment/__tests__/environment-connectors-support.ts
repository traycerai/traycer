import { notifyManager, defaultScheduler } from "@tanstack/react-query";
import type {
  GithubConnectorAccount,
  GithubConnectorSummary,
  GithubPressResponse,
} from "@traycer/protocol/environment/connector-installs";

export const SELECTED_TOOLS_SERVER_ID = "550e8400-e29b-41d4-a716-446655440000";
export const CONNECTOR_SERVICES_PATH =
  "/api/v3/environments/env-a/connector-services";
export const MCP_SERVERS_PATH = "/api/v3/environments/env-a/mcp-servers";
/** The tools server of a tools-only catalogue row, with its read stamp. */
export const TOOLS_ACTION_SNAPSHOT = {
  tools: {
    serverId: SELECTED_TOOLS_SERVER_ID,
    updatedAt: "2026-12-12T08:30:00.000Z",
  },
  install: null,
} as const;
export const EMPTY_ACTION_SNAPSHOT = { tools: null, install: null } as const;
export const serviceOnlyCases = [
  {
    catalogueId: "discord",
    provider: "discord",
    origin: "https://discord.com",
    installKey: "dd0a1111-2222-4333-8444-555566667777",
  },
  {
    catalogueId: "teams",
    provider: "teams",
    origin: "https://login.microsoftonline.com",
    installKey: "ee0a1111-2222-4333-8444-555566667777",
  },
] as const;

/** The paths the native GitHub actions use in `env-a`. */
export const GITHUB_PATHS = {
  start: githubStartPath("env-a"),
  personStart:
    "/api/v3/environments/env-a/connector-installs/github/person-link/start",
  unlink:
    "/api/v3/environments/env-a/connector-installs/github/person-link/unlink",
  status: (pressId: string) =>
    `/api/v3/environments/env-a/connector-installs/github/presses/${pressId}/status`,
  cancel: (pressId: string) =>
    `/api/v3/environments/env-a/connector-installs/github/presses/${pressId}/cancel`,
  disconnect: (linkId: string) =>
    `/api/v3/environments/env-a/connector-installs/github/links/${linkId}/disconnect`,
} as const;

export const GITHUB_SELECTION_VERSION = "5".repeat(64);
export const GITHUB_AUTHORIZE_URL =
  "https://github.com/apps/traycer/installations/new";
const GITHUB_MANAGE_URL = "https://github.com/settings/installations/";

function numbered(prefix: string, n: number): string {
  return `${prefix}-0000-4000-8000-00000000000${n}`;
}

/** One authorized account whose identifiers all derive from `n` (1 to 9). */
export function githubAccount(
  n: number,
  overrides: Partial<GithubConnectorAccount>,
): GithubConnectorAccount {
  return {
    linkId: numbered("11111111", n),
    ownershipGeneration: numbered("22222222", n),
    revision: n,
    installKey: `github:${String(n).repeat(64)}`,
    accountLogin: `octo-${n}`,
    accountType: "Organization",
    status: "connected",
    statusReason: null,
    repositorySelection: "selected",
    repositoryCount: 3,
    manageUrl: `${GITHUB_MANAGE_URL}${n}`,
    toolsServerId: numbered("33333333", n),
    ...overrides,
  };
}

/** The GitHub row of the combined read, its aggregate status derived as the server does. */
export function githubRow(
  accounts: readonly GithubConnectorAccount[],
  personLinked: boolean,
): GithubConnectorSummary {
  const pending = accounts.some(
    (account) => account.status === "awaiting_approval",
  );
  const disconnected = pending ? "awaiting_approval" : "disconnected";
  const status = accounts.some((account) => account.status === "connected")
    ? "connected"
    : disconnected;
  return {
    catalogueId: "github",
    tools: null,
    events: { kind: "github_accounts", status, installs: [] },
    actionSnapshot: { tools: null, install: null },
    github: {
      selectionVersion: GITHUB_SELECTION_VERSION,
      personLinked,
      accounts: [...accounts],
    },
  };
}

/** The released shape: a tools row and a managed events marker, no `github` member. */
export function releasedGithubRow() {
  return {
    catalogueId: "github",
    tools: { status: "disconnected", serverId: SELECTED_TOOLS_SERVER_ID },
    events: { kind: "managed_elsewhere", status: "disconnected", installs: [] },
    actionSnapshot: TOOLS_ACTION_SNAPSHOT,
  } as const;
}

export function githubStartAnswer(pressId: string): {
  readonly url: string;
  readonly pressId: string;
  readonly expiresAtMs: number;
} {
  return {
    url: GITHUB_AUTHORIZE_URL,
    pressId,
    expiresAtMs: Date.now() + 10 * 60_000,
  };
}

/** A committed install result, from the account it created or changed. */
export function committedInstall(
  pressId: string,
  account: GithubConnectorAccount,
): GithubPressResponse {
  if (account.installKey === null)
    throw new Error("A committed link has a key.");
  return {
    pressId,
    purpose: "install",
    result: {
      kind: "connected",
      linkId: account.linkId,
      ownershipGeneration: account.ownershipGeneration,
      revision: account.revision,
      installKey: account.installKey,
    },
  };
}

/** A managed MCP server wire row the combined tools read folds into GitHub. */
export function managedGithubServer(account: GithubConnectorAccount) {
  return {
    id: account.toolsServerId ?? numbered("33333333", 9),
    name: `github_${account.revision}`,
    transport: "http",
    url: "https://api.githubcopilot.com/mcp/",
    command: null,
    args: [],
    env: [],
    toolToggles: {},
    status: "CONNECTED",
    authType: "OAUTH",
    managedGithub: {
      linkId: account.linkId,
      ownershipGeneration: account.ownershipGeneration,
      revision: account.revision,
      nativeKey: `github_${account.revision}`,
      accountLogin: account.accountLogin ?? "account",
    },
    credentials: {
      pat: { present: true, secretId: null },
      customHeaders: { present: false, secretId: null },
      oauth: { present: true },
    },
  };
}

export async function withHeldConnectorNotifications(run: () => Promise<void>) {
  const held: Array<() => void> = [];
  notifyManager.setScheduler((callback) => {
    held.push(callback);
  });
  try {
    await run();
  } finally {
    notifyManager.setScheduler(defaultScheduler);
    for (const callback of held) callback();
  }
}
export function githubStartPath(environmentId: string) {
  return `/api/v3/environments/${environmentId}/connector-installs/github/start`;
}
