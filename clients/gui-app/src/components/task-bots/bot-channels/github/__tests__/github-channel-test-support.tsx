import { notifyManager, QueryClient } from "@tanstack/react-query";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, vi } from "vitest";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ListedMentionChoice } from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { GithubConnectorAccount } from "@traycer/protocol/environment/connector-installs";
import type { ConnectorTriggerDescriptor } from "@traycer/protocol/environment/connector-trigger-descriptors";
import {
  GITHUB_PATHS,
  githubAccount,
  githubRow,
} from "@/components/settings/environment/__tests__/environment-connectors-support";
import {
  connectRequests,
  createServer,
  EDITABLE,
  signIn,
  signOut,
  type HarnessOptions,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { HarnessTree } from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-harness";
import { OwnEnvironmentAuthProvider } from "@/hooks/environment/__tests__/own-environment-auth-provider";
import {
  authnHostRowFixture,
  createOwnEnvironmentAuthRuntime,
  installOwnEnvironmentTransport,
  jsonResponse,
  signInOwnEnvironment,
  WINDOW_HOST,
  type OwnEnvironmentAuthRuntime,
  type OwnEnvironmentTransport,
} from "@/hooks/environment/__tests__/own-environment-authn-test-support";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
  hostEntryFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import { setPhoneLayoutOnly } from "@/lib/mobile-app";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";

const BOT_HOST = "host-bot";
const ENVIRONMENT = "env-a";

export const ACME = githubAccount(1, { accountLogin: "acme" });
export const LABS = githubAccount(2, { accountLogin: "acme-labs" });

export function installKeyOf(account: GithubConnectorAccount): string {
  if (account.installKey === null) throw new Error("account without install");
  return account.installKey;
}

export const ADDRESS = "@traycerai Reviewer";

export function stopped(overrides: Partial<GithubConnectorAccount>) {
  return { ...ACME, status: "disconnected", ...overrides } as const;
}

export const SUSPENDED = stopped({ reason: "suspended" });
export const WAITING = stopped({
  status: "awaiting_approval",
  statusReason: "github_install_requested",
});

/** The bot taken off GitHub, with its account still there. */
export const OFF = [
  { provider: "github" as const, state: "removed" as const, scopes: [] },
];

export async function choose(user: UserEvent, item: string): Promise<void> {
  await user.click(screen.getByRole("button", { name: "More for GitHub" }));
  await user.click(await screen.findByRole("menuitem", { name: item }));
}

export function addPress(): Promise<HTMLElement> {
  return screen.findByRole("button", { name: "Connect GitHub" });
}

/** The bot's name as one account knows it. */
export function nameIn(account: GithubConnectorAccount, mentionName: string) {
  return {
    installKey: installKeyOf(account),
    scopeKey: null,
    mentionName,
    workspaceKey: String(account.revision).repeat(64),
    workspaceLabel: account.accountLogin ?? "",
    followsDisplayName: false,
  };
}

/** The bot on GitHub in every repository, named Reviewer in each account. */
export function onGithub(
  accounts: readonly GithubConnectorAccount[],
): ListedMentionChoice {
  return {
    provider: "github",
    state: "everywhere",
    scopes: [],
    names: accounts.map((account) => nameIn(account, "Reviewer")),
  };
}

export function descriptor(
  accounts: readonly GithubConnectorAccount[],
): ConnectorTriggerDescriptor {
  return {
    provider: "github",
    bindingSchema: {
      triggers: [],
      scopeKinds: ["repo"],
      mentionScope: {
        key: "all",
        label: "All repositories",
        narrowKind: "repo",
      },
    },
    installs: accounts.map((account) => ({
      installKey: installKeyOf(account),
      accountDisplayName: account.accountLogin,
    })),
  };
}

/** The bot's server for a bot that can answer in `installed`. */
export function githubServer(
  installed: readonly GithubConnectorAccount[],
  init: Parameters<typeof createServer>[0],
): Server {
  return createServer({
    channels: [],
    descriptors: [descriptor(installed)],
    mentions: installed.length === 0 ? [] : [onGithub(installed)],
    options: [
      { key: "repo:1", label: "acme/api" },
      { key: "repo:2", label: "acme/docs" },
      { key: "repo:3", label: "acme/web" },
    ],
    ...init,
  });
}

interface GithubWorld {
  /** What Connect lists in the bot's environment. */
  accounts: readonly GithubConnectorAccount[];
  /** The viewer's role there; a viewer may not change connectors. */
  role: "admin" | "viewer";
  /** The people the environment lists, beside the viewer. */
  members: ReadonlyArray<{
    readonly name: string;
    readonly role: "admin" | "editor";
  }>;
  /** Connect's read fails while set. */
  down: boolean;
  /** False for a computer that is off: it can't say where it is. */
  computerAnswers: boolean;
  phone: boolean;
  /** Traycer refuses to disconnect an account while set. */
  disconnectFails: boolean;
  /** Holds the answer to a disconnect. */
  disconnectGate: Promise<void> | null;
}

export interface GithubWorldHandle {
  readonly state: GithubWorld;
  /** The links the app opened outside. */
  readonly opened: () => string[];
  /** How often Connect's accounts were read. */
  readonly accountReads: () => number;
  /** The paths of the disconnects asked for. */
  readonly disconnects: () => string[];
  readonly mount: (
    server: Server,
    options: Partial<HarnessOptions>,
  ) => (next: Partial<HarnessOptions>) => void;
}

/** The bot's environment as Traycer answers it, for every test of a file. */
export function setupGithubWorld(): GithubWorldHandle {
  const state: GithubWorld = {
    accounts: [],
    role: "admin",
    members: [],
    down: false,
    computerAnswers: true,
    phone: false,
    disconnectFails: false,
    disconnectGate: null,
  };
  let runtime: OwnEnvironmentAuthRuntime;
  let transport: OwnEnvironmentTransport;
  const links: string[] = [];

  const directory = () => ({
    environments: [
      {
        environmentId: ENVIRONMENT,
        ownerKind: "organization",
        ownerId: "team-1",
        roomId: "room-a",
        label: "Acme Team",
        effectiveRole: state.role,
        kind: "team",
        hostCount: 1,
        providerHandle: null,
      },
    ],
  });
  const members = () => ({
    viewer: {
      effectiveRole: state.role,
      legacyRoleNoticeSeenAt: null,
      legacyMembers: [],
    },
    members: state.members.map(({ name, role }, index) => ({
      id: `member-${index}`,
      email: "",
      user: { id: `member-${index}`, name, avatarUrl: null },
      effectiveRole: role,
      linkedPlan: false,
      inviteState: "accepted",
      invitedAddress: null,
    })),
  });

  beforeEach(async () => {
    Object.assign(state, {
      accounts: [ACME],
      role: "admin",
      members: [],
      down: false,
      computerAnswers: true,
      phone: false,
      disconnectFails: false,
      disconnectGate: null,
    });
    links.length = 0;
    connectRequests.length = 0;
    transport = installOwnEnvironmentTransport((request) => {
      const path = request.url.pathname;
      if (path === "/api/environments") return jsonResponse(200, directory());
      if (path.endsWith("/hosts")) {
        return jsonResponse(200, {
          hosts: [authnHostRowFixture({ hostId: BOT_HOST })],
        });
      }
      if (path.endsWith("/members")) return jsonResponse(200, members());
      if (path.endsWith("/connector-services")) {
        return state.down
          ? jsonResponse(500, {})
          : jsonResponse(200, {
              connectors: [githubRow(state.accounts, true)],
            });
      }
      const target = state.accounts.find(
        ({ linkId }) => path === GITHUB_PATHS.disconnect(linkId),
      );
      if (request.method === "POST" && target !== undefined) {
        return (state.disconnectGate ?? Promise.resolve()).then(() => {
          if (state.disconnectFails) return jsonResponse(500, {});
          state.accounts = state.accounts.filter((item) => item !== target);
          return jsonResponse(200, { status: "disconnected" });
        });
      }
      return undefined;
    }, directory());
    runtime = createOwnEnvironmentAuthRuntime();
    await signInOwnEnvironment(runtime);
    signIn("user-1");
    vi.spyOn(runtime.runnerHost, "openExternalLink").mockImplementation(
      (url) => {
        links.push(url);
        return Promise.resolve();
      },
    );
  });

  afterEach(() => {
    cleanup();
    signOut();
    setPhoneLayoutOnly(false);
    transport.restore();
    runtime.dispose();
    resetNegotiatedManifests();
  });

  return {
    state,
    opened: () => links,
    accountReads: () =>
      transport.requests.filter((request) =>
        request.url.pathname.endsWith("/connector-services"),
      ).length,
    disconnects: () =>
      transport.requests.flatMap(({ method, url }) =>
        method === "POST" && url.pathname.endsWith("/disconnect")
          ? [url.pathname]
          : [],
      ),
    mount: (server, options) => {
      setPhoneLayoutOnly(state.phone);
      const host = buildEnvironmentClient({
        hostId: BOT_HOST,
        handlers: {
          "environment.status": () =>
            environmentStatusFixture({
              principal: { kind: "team", teamName: "Acme Team" },
            }),
        },
      });
      host.hosts.set(WINDOW_HOST, hostEntryFixture(WINDOW_HOST));
      if (state.computerAnswers) {
        recordNegotiatedHostMethods(BOT_HOST, ["environment.status"]);
      }
      // The app's own stale time: only an invalidation reads again.
      const queryClient = new QueryClient({
        defaultOptions: {
          queries: {
            queryKeyHashFn: hashAppQueryKey,
            retryDelay: 0,
            staleTime: 60_000,
            refetchOnWindowFocus: false,
          },
        },
      });
      const tree = (current: Partial<HarnessOptions>) => (
        <OwnEnvironmentAuthProvider
          binding={{ ...runtime.binding, hostClient: host.spine }}
        >
          <HarnessTree
            queryClient={queryClient}
            server={server}
            options={{
              ...EDITABLE,
              hostId: BOT_HOST,
              botName: "Reviewer",
              ...options,
              ...current,
            }}
            runnerHost={runtime.runnerHost}
          />
        </OwnEnvironmentAuthProvider>
      );
      const view = render(tree({}));
      return (next) => view.rerender(tree(next));
    },
  };
}

/**
 * Holds TanStack's scheduled observer notifications while `run` dispatches
 * presses, so rapid presses meet no pending state a notification would draw.
 */
export async function holdingNotifications(
  run: () => Promise<void>,
): Promise<void> {
  const held: Array<() => void> = [];
  notifyManager.setScheduler((callback) => {
    held.push(callback);
  });
  try {
    await run();
  } finally {
    notifyManager.setScheduler((callback) => setTimeout(callback, 0));
    for (const callback of held) callback();
  }
}

/** GitHub's row, once it says `line`; an open panel may say the same words. */
export function rowSaying(line: string): Promise<HTMLElement> {
  return waitFor(() => {
    const row = screen
      .getAllByText(line)
      .map((text) => text.closest('[role="status"]')?.parentElement)
      .find((parent) => parent !== null && parent !== undefined);
    if (row === undefined) throw new Error("no row");
    return row;
  });
}

export function buttonNamesIn(element: HTMLElement): string[] {
  return within(element)
    .queryAllByRole("button")
    .map((button) =>
      (button.getAttribute("aria-label") ?? button.textContent).trim(),
    );
}
