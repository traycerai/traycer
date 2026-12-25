import { notifyManager, defaultScheduler } from "@tanstack/react-query";
import { fireEvent, screen, within } from "@testing-library/react";
import type {
  GithubConnectorAccount,
  GithubConnectorSummary,
} from "@traycer/protocol/environment/connector-installs";
import type { TeamPageHarness } from "./team-configuration-test-support";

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

/** The paths GitHub's per-account actions use in `env-a`. The app start is the v1 return wire below. */
export const GITHUB_PATHS = {
  disconnect: (linkId: string) =>
    `/api/v3/environments/env-a/connector-installs/github/links/${linkId}/disconnect`,
} as const;

const RETURNS_BASE = "/api/v3/environments/env-a/connector-returns";

/** The connect-return wire paths GitHub uses in `env-a`. */
export const GITHUB_RETURN_PATHS = {
  capabilities: `${RETURNS_BASE}/capabilities`,
  prepare: `${RETURNS_BASE}/github/prepare`,
  start: `${RETURNS_BASE}/github/start`,
  status: (attemptId: string) => `${RETURNS_BASE}/${attemptId}/status`,
  cancel: (attemptId: string) => `${RETURNS_BASE}/${attemptId}/cancel`,
  redeem: (attemptId: string) => `${RETURNS_BASE}/${attemptId}/redeem`,
  choose: (attemptId: string) => `${RETURNS_BASE}/${attemptId}/choose`,
} as const;

/** The capabilities GitHub's list read, prepare and start each carry. */
export const GITHUB_CAPABILITY_HEADER = {
  name: "x-traycer-host-capabilities",
  value: "github-connect,github-account-list",
} as const;

export const GITHUB_SELECTION_VERSION = "5".repeat(64);
/** Where a v1 GitHub start sends the person; only the launcher's page ever carries it. */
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

/**
 * The selection a v1 GitHub prepare freezes from the row the press rendered:
 * events alone. GitHub never selects tools.
 */
export function githubSelection(row: GithubConnectorSummary) {
  return {
    catalogueId: "github",
    serverId: null,
    part: "events",
    selectionVersion: row.github.selectionVersion,
    offer: { tools: null, events: row.events.status },
    actionSnapshot: EMPTY_ACTION_SNAPSHOT,
    github: { trip: "connect" },
  } as const;
}

/** The committed link a connected result carries; its key is a GitHub install key, not a UUID. */
export function githubConnectedLink(account: GithubConnectorAccount) {
  if (account.installKey === null)
    throw new Error("A committed link has a key.");
  return {
    linkId: account.linkId,
    ownershipGeneration: account.ownershipGeneration,
    revision: account.revision,
    installKey: account.installKey,
  } as const;
}

/** A v1 connected result for an install that committed `account`. */
export function githubConnectedResult(account: GithubConnectorAccount) {
  return {
    kind: "connected",
    actionSnapshot: EMPTY_ACTION_SNAPSHOT,
    githubLink: githubConnectedLink(account),
  } as const;
}

interface GithubCandidate {
  readonly installationId: string;
  readonly accountLogin: string;
  readonly accountType: string;
}

/** One approved account the picker offers, derived from `n` (1 to 9). */
export function githubCandidate(n: number): GithubCandidate {
  return {
    installationId: `${n}${n}${n}${n}${n}${n}`,
    accountLogin: `candidate-${n}`,
    accountType: "Organization",
  };
}

export function githubChooseResult(
  candidates: readonly GithubCandidate[],
  allowAnother: boolean,
) {
  return { kind: "choose-github", candidates, allowAnother } as const;
}

/** The v1 result of a person link whose settlement committed. */
export const GITHUB_LINKED_RESULT = { kind: "linked" } as const;
/** The v1 result of a recorded request still waiting for GitHub owner approval. */
export const GITHUB_AWAITING_RESULT = { kind: "awaiting_approval" } as const;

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

/** Chooses "Disconnect from …" in the "⋯" of an account's own line. */
export function chooseDisconnect(line: HTMLElement): void {
  fireEvent.keyDown(within(line).getByRole("button", { name: /^More for / }), {
    key: "Enter",
  });
  fireEvent.click(screen.getByRole("menuitem", { name: /^Disconnect from / }));
}

/** Answers the open Disconnect question with its own Disconnect. */
export function confirmDisconnect(): void {
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Disconnect",
    }),
  );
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

export const BASE = "/api/v3/environments/env-a";

/** Where in the request log a request first appears, so two can be ordered. */
export function requestIndex(
  harness: TeamPageHarness,
  method: string,
  path: string,
): number {
  return harness.cloudRequests.findIndex(
    (request) =>
      request.method === method && new URL(request.url).pathname === path,
  );
}

export function postPaths(harness: TeamPageHarness): string[] {
  return harness.cloudRequests
    .filter((request) => request.method === "POST")
    .map((request) => new URL(request.url).pathname);
}
