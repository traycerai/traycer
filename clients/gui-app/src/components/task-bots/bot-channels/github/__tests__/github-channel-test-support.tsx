import {
  notifyManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, vi } from "vitest";
import type {
  EnvironmentHttpMethod,
  EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { teamSandboxEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import type { ListedMentionChoice } from "@traycer-clients/shared/host-client/bot-connector-settings";
import type {
  GithubConnectorAccount,
  GithubSignIn,
} from "@traycer/protocol/environment/connector-installs";
import type { GithubListedAccount } from "@traycer/protocol/environment/github-accounts";
import type { ConnectorTriggerDescriptor } from "@traycer/protocol/environment/connector-trigger-descriptors";
import {
  chatProjection,
  coolAllEpics,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  installConnectorReturnWire,
  mountConnectorReturnRuntime,
  wireJson,
  type ConnectorReturnWire,
  type ConnectorReturnWireOptions,
  type ConnectorRuntimeFixture,
} from "@/components/settings/environment/__tests__/connector-return-runtime-test-support";
import {
  GITHUB_PATHS,
  GITHUB_SELECTION_VERSION,
  githubAccount,
  githubRow,
} from "@/components/settings/environment/__tests__/environment-connectors-support";
import { negotiatedTeamSubscription } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import type { TeamEnvironmentCloudResponses } from "@/components/settings/environment/__tests__/team-environment-cloud-handlers";
import { MarkTask } from "@/components/task-bots/__tests__/mark-task";
import {
  BOT,
  connectRequests,
  createServer,
  EDITABLE,
  signIn,
  signOut,
  type HarnessOptions,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { HarnessTree } from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-harness";
import { ResolvedThemeContext } from "@/providers/use-resolved-theme";
import { OwnEnvironmentAuthProvider } from "@/hooks/environment/__tests__/own-environment-auth-provider";
import {
  authnHostRowFixture,
  createOwnEnvironmentAuthRuntime,
  installOwnEnvironmentTransport,
  jsonResponse,
  PROFILE,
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
import { handleHostIds } from "@/lib/registries/epic-session-registry";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { openStoreForTestAtHost } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { useGithubAccountsStore } from "@/stores/settings/github-accounts-store";

const BOT_HOST = "host-bot";
const ENVIRONMENT = "env-a";

function httpMethod(method: string): EnvironmentHttpMethod {
  switch (method) {
    case "GET":
    case "POST":
    case "PUT":
    case "PATCH":
    case "DELETE":
      return method;
    default:
      throw new Error(`Unsupported HTTP method: ${method}`);
  }
}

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
  return screen.findByRole("button", { name: "Add to GitHub" });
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
    // One right, which the server tells with each of its two reads.
    mayChange: init.canEditMentions,
    ...init,
  });
}

interface GithubWorld {
  /** What Connect lists in the bot's environment. */
  accounts: readonly GithubConnectorAccount[];
  /** Sign-in state reported on Connect's GitHub row. */
  signIn: GithubSignIn | null;
  /** The viewer's role there; a viewer may not change connectors. */
  role: "admin" | "viewer";
  /** The bot's environment kind. */
  environmentKind: "team" | "personal";
  /** Whether the window runs on a team's computer. */
  windowOnTeamComputer: boolean;
  /** The task session wrapping the rendered surface. */
  task: OpenEpicStoreHandle | null;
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
  /** Route answers for Connect return and account-list endpoints. */
  readonly cloudResponses: TeamEnvironmentCloudResponses;
}

/** Connect over its fake wire, and the browser. */
interface MountedReturns {
  readonly wire: ConnectorReturnWire;
  readonly runtime: ConnectorRuntimeFixture;
}

export interface GithubWorldHandle {
  readonly state: GithubWorld;
  /** Waits until nothing on screen is being read. */
  readonly settled: () => Promise<void>;
  readonly failedWrites: () => number;
  readonly writesSettled: () => Promise<void>;
  /** Opens the bot's task around what is mounted next. */
  readonly openTask: () => void;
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
  /** The same, where GitHub can be connected. */
  readonly mountConnect: (
    server: Server,
    options: Partial<HarnessOptions>,
    wireOverrides: Partial<ConnectorReturnWireOptions>,
  ) => Promise<
    MountedReturns & {
      readonly rerender: (next: Partial<HarnessOptions>) => void;
      /** Closes the first bot's window. */
      readonly close: () => void;
      /** Reads all that is on screen again. */
      readonly readAgain: () => Promise<void>;
      /** Draws another bot of the same environment beside the first. */
      readonly mountBeside: (
        server: Server,
        options: Partial<HarnessOptions>,
      ) => void;
    }
  >;
  /** Any surface, where GitHub can be connected. */
  readonly mountSurface: (
    surface: ReactNode,
    wireOverrides: Partial<ConnectorReturnWireOptions>,
  ) => Promise<MountedReturns>;
}

/** The bot's environment as Traycer answers it, for every test of a file. */
export function setupGithubWorld(): GithubWorldHandle {
  const cloudResponses: TeamEnvironmentCloudResponses = new Map();
  const state: GithubWorld = {
    accounts: [],
    signIn: null,
    role: "admin",
    environmentKind: "team",
    windowOnTeamComputer: false,
    task: null,
    members: [],
    down: false,
    computerAnswers: true,
    phone: false,
    disconnectFails: false,
    disconnectGate: null,
    cloudResponses,
  };
  let runtime: OwnEnvironmentAuthRuntime;
  let transport: OwnEnvironmentTransport;
  let queryClient: QueryClient;
  const links: string[] = [];

  const directory = () => ({
    environments: [
      state.environmentKind === "personal"
        ? {
            environmentId: ENVIRONMENT,
            ownerKind: "user",
            ownerId: "user-1",
            roomId: "room-a",
            label: "Personal",
            effectiveRole: "owner",
            kind: "personal",
            hostCount: 1,
            providerHandle: null,
          }
        : {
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
    cloudResponses.clear();
    Object.assign(state, {
      accounts: [ACME],
      signIn: null,
      role: "admin",
      environmentKind: "team",
      windowOnTeamComputer: false,
      task: null,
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
      const custom = cloudResponses.get(`${request.method} ${path}`);
      if (custom !== undefined) {
        let parsedBody: unknown = null;
        if (typeof request.body === "string" && request.body.length > 0) {
          parsedBody = JSON.parse(request.body);
        }
        const envRequest: EnvironmentTransportRequest = {
          url: request.url.toString(),
          method: httpMethod(request.method),
          headers: Object.fromEntries(request.headers.entries()),
          body: parsedBody,
          signal: request.signal ?? new AbortController().signal,
        };
        return Promise.resolve(custom(envRequest)).then(
          (answer) =>
            new Response(answer.text, {
              status: answer.status,
              headers: { "Content-Type": "application/json" },
            }),
        );
      }
      if (path === "/api/v3/user/negotiated") {
        return jsonResponse(200, {
          ...PROFILE,
          teamSubscriptions: [
            negotiatedTeamSubscription({ teamId: "team-1", slug: "acme" }),
          ],
        });
      }
      if (path === "/api/environments") return jsonResponse(200, directory());
      if (path.endsWith("/hosts")) {
        return jsonResponse(200, {
          hosts: [authnHostRowFixture({ hostId: BOT_HOST })],
        });
      }
      if (path.endsWith("/members")) return jsonResponse(200, members());
      if (path.endsWith("/connector-services")) {
        if (state.down) return jsonResponse(500, {});
        const row = githubRow(
          state.accounts,
          state.signIn === null ? true : state.signIn.status === "linked",
        );
        return jsonResponse(200, {
          connectors: [
            {
              ...row,
              github: {
                ...row.github,
                ...(state.signIn === null ? {} : { signIn: state.signIn }),
              },
            },
          ],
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
    coolAllEpics();
    state.task?.dispose();
    signOut();
    setPhoneLayoutOnly(false);
    useGithubAccountsStore.setState(
      useGithubAccountsStore.getInitialState(),
      true,
    );
    transport.restore();
    runtime.dispose();
    resetNegotiatedManifests();
  });

  function setupEnvironment() {
    setPhoneLayoutOnly(state.phone);
    const host = buildEnvironmentClient({
      hostId: BOT_HOST,
      handlers: {
        "environment.status": () =>
          environmentStatusFixture({
            principal:
              state.environmentKind === "personal"
                ? { kind: "personal" }
                : { kind: "team", teamName: "Acme Team" },
          }),
      },
    });
    host.hosts.set(WINDOW_HOST, hostEntryFixture(WINDOW_HOST));
    if (state.windowOnTeamComputer) {
      host.hosts.set(teamSandboxEntry.hostId, teamSandboxEntry);
    }
    if (state.computerAnswers) {
      recordNegotiatedHostMethods(BOT_HOST, ["environment.status"]);
    }
    // The app's own stale time: only an invalidation reads again.
    queryClient = new QueryClient({
      defaultOptions: {
        queries: {
          queryKeyHashFn: hashAppQueryKey,
          retryDelay: 0,
          staleTime: 60_000,
          refetchOnWindowFocus: false,
        },
      },
    });
    const hostClient = state.windowOnTeamComputer
      ? host.spine.createRequester(teamSandboxEntry)
      : host.spine;
    const Wrapper = ({ children }: { readonly children: ReactNode }) => (
      <ResolvedThemeContext.Provider
        value={{ resolvedTheme: "light", themePreset: "neutral" }}
      >
        <OwnEnvironmentAuthProvider
          binding={{ ...runtime.binding, hostClient }}
        >
          <QueryClientProvider client={queryClient}>
            {state.task === null ? (
              children
            ) : (
              <MarkTask handle={state.task}>{children}</MarkTask>
            )}
          </QueryClientProvider>
        </OwnEnvironmentAuthProvider>
      </ResolvedThemeContext.Provider>
    );
    const harnessTree = (server: Server, options: Partial<HarnessOptions>) => (
      <HarnessTree
        queryClient={queryClient}
        server={server}
        options={{
          ...EDITABLE,
          hostId: BOT_HOST,
          botName: "Reviewer",
          ...options,
        }}
        runnerHost={runtime.runnerHost}
      />
    );
    const connectable = async (
      wireOverrides: Partial<ConnectorReturnWireOptions>,
    ): Promise<MountedReturns> => ({
      wire: installConnectorReturnWire(cloudResponses, wireOverrides),
      runtime: await mountConnectorReturnRuntime(
        { auth: runtime.auth, runnerHost: runtime.runnerHost, Wrapper },
        wireOverrides.launch ?? "opens",
      ),
    });
    return { Wrapper, harnessTree, connectable };
  }

  return {
    state,
    failedWrites: () =>
      queryClient.getMutationCache().findAll({ status: "error" }).length,
    writesSettled: () =>
      waitFor(() => expect(queryClient.isMutating()).toBe(0)),
    settled: () => waitFor(() => expect(queryClient.isFetching()).toBe(0)),
    openTask: () => {
      const task = openStoreForTestAtHost(
        {
          epicId: BOT.taskId,
          userId: null,
          factories: silentLaneFactories(),
          writeCommand: null,
        },
        BOT_HOST,
      );
      task.store.setState({
        snapshotLoaded: true,
        chatRecordListAuthoritative: true,
        permissionRole: "owner",
        chats: {
          allIds: [BOT.botChatId],
          byId: {
            [BOT.botChatId]: chatProjection(BOT.botChatId, {
              title: "Reviewer",
              userId: BOT.botOwnerKey,
              ownedByViewer: true,
              hostId: BOT_HOST,
              chatKind: "bot",
            }),
          },
        },
      });
      handleHostIds.set(task, BOT_HOST);
      state.task = task;
    },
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
      const { Wrapper, harnessTree } = setupEnvironment();
      const view = render(harnessTree(server, options), { wrapper: Wrapper });
      return (next) =>
        view.rerender(harnessTree(server, { ...options, ...next }));
    },
    mountConnect: async (server, options, wireOverrides) => {
      const { Wrapper, harnessTree, connectable } = setupEnvironment();
      const returns = await connectable(wireOverrides);
      const view = render(harnessTree(server, options), { wrapper: Wrapper });
      return {
        ...returns,
        rerender: (next) =>
          view.rerender(harnessTree(server, { ...options, ...next })),
        close: () => view.unmount(),
        readAgain: () => act(() => queryClient.invalidateQueries()),
        mountBeside: (otherServer, otherOptions) => {
          render(harnessTree(otherServer, otherOptions), { wrapper: Wrapper });
        },
      };
    },
    mountSurface: async (surface, wireOverrides) => {
      const { Wrapper, connectable } = setupEnvironment();
      const returns = await connectable(wireOverrides);
      render(surface, { wrapper: Wrapper });
      return returns;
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

const GITHUB_ACCOUNTS =
  "/api/v3/environments/env-a/connector-installs/github/accounts";
/** Connects the account that was picked in the list. */
export const CONNECT_ACCOUNT = `POST ${GITHUB_ACCOUNTS}/connect`;

function listed(n: number, accountLogin: string): GithubListedAccount {
  return {
    installationId: String(n),
    accountLogin,
    accountType: "Organization",
    repositorySelection: "selected",
    repositoryCount: 3,
    state: "available",
    linkId: null,
    manageUrl: null,
    alsoIn: [],
  };
}

/** Someone whose GitHub user needs no browser, with two accounts to choose from. */
export function offerTwoAccounts(state: GithubWorld): void {
  state.accounts = [];
  state.signIn = {
    status: "known",
    login: "octocat",
    version: GITHUB_SELECTION_VERSION,
    severalUsers: false,
  };
  state.cloudResponses.set(`GET ${GITHUB_ACCOUNTS}`, () =>
    wireJson(200, {
      login: "octocat",
      version: "7".repeat(64),
      accounts: [listed(1, "acme"), listed(2, "labs")],
    }),
  );
}

/** Picks `account` in the open list. */
export async function pickAccount(
  user: UserEvent,
  account: string,
): Promise<void> {
  // The account list replaces its loading dialog when the read answers.
  const button = await waitFor(() => {
    const list = screen.getByRole("dialog", {
      name: "Choose a GitHub account",
    });
    return within(list).getByRole("button", { name: `Connect ${account}` });
  });
  await user.click(button);
}

/** The browser hands the last attempt back to the app. */
export function returnFromGithub({ wire, runtime }: MountedReturns): void {
  const attemptId = wire.prepares().at(-1)?.attemptId;
  if (typeof attemptId !== "string") throw new Error("no attempt was prepared");
  act(() => {
    runtime.receive({ attemptId, receipt: "github-receipt" });
  });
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

/** Presses the row and answers its panel. */
export async function openPanel(
  world: GithubWorldHandle,
  user: UserEvent,
  server: Server,
  line: string,
): Promise<HTMLElement> {
  world.mount(server, {});
  await rowSaying(line);
  await user.click(screen.getByRole("button", { name: "GitHub settings" }));
  return screen.findByRole("dialog", { name: "Listening in GitHub" });
}

export async function openRepositories(
  user: UserEvent,
  panel: HTMLElement,
  button: string,
): Promise<HTMLElement> {
  await user.click(within(panel).getByRole("button", { name: button }));
  return screen.findByRole("menu");
}

export function buttonNamesIn(element: HTMLElement): string[] {
  return within(element)
    .queryAllByRole("button")
    .map((button) =>
      (button.getAttribute("aria-label") ?? button.textContent).trim(),
    );
}
