import { markedLine } from "@/components/chat/__tests__/marked-line-matcher";
import {
  CHAT_ID,
  deferred,
  ENVIRONMENT_ID,
  EPIC_ID,
  HOST_ID,
  environmentAnswer,
  expectNoUrlOrReason,
  focusedRepositorySegment,
  githubServices,
  harness,
  installLiveHarness,
  personalDirectory,
  placementBinding,
  proposalDirectory,
  renderLive,
  scopeKey,
  servicesAnswer,
  VIEWER_ID,
  windowHost,
  type LiveRender,
} from "@/components/chat/segments/__tests__/connector-proposal-live-test-support";
import { teamViewerDirectory } from "@/components/chat/segments/__tests__/connector-proposal-live-wire-test-support";
import type { ProposedRepository } from "@/components/chat/segments/github-repository-proposal";
import {
  registerUnifiedConnectorConnect,
  type UnifiedConnectorConnect,
} from "@/components/chat/segments/connector-proposal-connect";
import { githubAccount } from "@/components/settings/environment/__tests__/environment-connectors-support";
import {
  installOwnEnvironmentTransport,
  jsonResponse,
  signInOwnEnvironmentAs,
  WINDOW_HOST,
} from "@/hooks/environment/__tests__/own-environment-authn-test-support";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
  hostEntryFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  recordNegotiatedHostManifest,
  recordNegotiatedHostMethods,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type {
  ChatConnectorProposalRequest,
  ChatConnectorProposalResponse,
} from "@traycer/protocol/host/chat/connector-proposal";
import type { EnvironmentListResponseV11 } from "@traycer/protocol/host/environment/contracts";
import type { GithubConnectorAccount } from "@traycer/protocol/environment/connector-installs";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

installLiveHarness();

const ASKED_REPOSITORY: ProposedRepository = {
  state: "asked",
  owner: "acme",
  name: "billing",
};
const ADDED_REPOSITORY: ProposedRepository = {
  ...ASKED_REPOSITORY,
  state: "added",
};
const MANAGE_URL =
  "https://github.com/organizations/acme/settings/installations/1";
const ACME_ACCOUNT = githubAccount(1, {
  accountLogin: "acme",
  manageUrl: MANAGE_URL,
});
const REACH_PATH_SUFFIX =
  "/connector-installs/github/reach/acme/billing" as const;

function installReachTransport(
  directory: EnvironmentListResponseV11,
  onReach: (path: string) => Response | Promise<Response>,
): string[] {
  const reachCalls: string[] = [];
  harness.transport?.restore();
  harness.transport = installOwnEnvironmentTransport(
    (request) => {
      const services = servicesAnswer(request);
      if (services !== undefined) return services;
      if (
        request.method === "GET" &&
        request.url.pathname.endsWith(REACH_PATH_SUFFIX)
      ) {
        reachCalls.push(request.url.pathname);
        return onReach(request.url.pathname);
      }
      if (
        request.method === "GET" &&
        request.url.pathname === "/api/environments"
      ) {
        return jsonResponse(200, { environments: directory.environments });
      }
      return undefined;
    },
    { environments: directory.environments },
  );
  return reachCalls;
}

function applyAppQueryDefaults(live: LiveRender): void {
  live.queryClient.setDefaultOptions({
    queries: {
      ...live.queryClient.getDefaultOptions().queries,
      staleTime: 60_000,
      refetchOnWindowFocus: false,
    },
  });
}

async function returnToApp(live: LiveRender): Promise<void> {
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    await Promise.resolve();
  });
  await waitFor(() => expect(live.queryClient.isFetching()).toBe(0));
}

describe("GitHub repository proposal card", () => {
  it("draws the open card for a case-insensitively matched account, shows 'Also changes' only with other environments, and dismisses", async () => {
    let alsoIn: readonly string[] = [];
    harness.servicesRoute = () =>
      githubServices([
        githubAccount(1, {
          accountLogin: "ACME",
          manageUrl: MANAGE_URL,
          alsoIn: [...alsoIn],
        }),
      ]);
    const reachCalls = installReachTransport(proposalDirectory, () =>
      jsonResponse(200, { reached: false }),
    );
    const dismiss = vi.fn<(request: ChatConnectorProposalRequest) => void>();
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: vi.fn<UnifiedConnectorConnect>(),
      dismiss,
      catalogueId: "github",
      repository: ASKED_REPOSITORY,
    });

    expect(await screen.findByText("Add billing to acme")).toBeTruthy();
    expect(
      await screen.findByRole("button", { name: "Change repositories" }),
    ).toBeTruthy();
    await waitFor(() => expect(live.queryClient.isFetching()).toBe(0));
    expect(reachCalls).toEqual([
      `/api/v3/environments/${ENVIRONMENT_ID}${REACH_PATH_SUFFIX}`,
    ]);
    expect(screen.getByText("GitHub")).toBeTruthy();
    expect(screen.queryByText(/Also changes/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    expect(screen.queryByText("Added")).toBeNull();
    expectNoUrlOrReason();

    alsoIn = ["Acme Team"];
    await act(async () => {
      await live.queryClient.invalidateQueries({ queryKey: scopeKey() });
    });

    expect(
      await screen.findByText("GitHub · Also changes Acme Team"),
    ).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", { name: "Change repositories" }),
    );
    expect(harness.openedLinks).toEqual([{ url: MANAGE_URL, kind: "account" }]);

    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(dismiss).toHaveBeenCalledWith({
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      blockId: "block-1",
      action: "dismiss",
    });
  });

  it("keeps Connect when no account is connected, the account is disconnected, or only another GitHub account is connected", async () => {
    let accounts = [githubAccount(2, { accountLogin: "octo-other" })];
    harness.servicesRoute = () => githubServices(accounts);
    const reachCalls = installReachTransport(proposalDirectory, () =>
      jsonResponse(200, { reached: true }),
    );
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: vi.fn<UnifiedConnectorConnect>(),
      dismiss: vi.fn(),
      catalogueId: "github",
      repository: ASKED_REPOSITORY,
    });

    for (const nextAccounts of [
      [githubAccount(2, { accountLogin: "octo-other" })],
      [githubAccount(1, { accountLogin: "acme", status: "disconnected" })],
      [],
    ]) {
      accounts = nextAccounts;
      await act(async () => {
        await live.queryClient.invalidateQueries({ queryKey: scopeKey() });
      });
      expect(
        await screen.findByText(markedLine("Connect GitHub to Personal")),
      ).toBeTruthy();
      expect(screen.getByRole("button", { name: "Connect" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Not now" })).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: "Change repositories" }),
      ).toBeNull();
    }

    expect(reachCalls).toEqual([]);
  });

  it.each([
    {
      name: "a chat viewer",
      directory: proposalDirectory,
      accounts: [ACME_ACCOUNT],
      canEdit: true,
      canWrite: true,
      canDismissConnect: false,
      viewer: true,
    },
    {
      name: "a non-editor",
      directory: proposalDirectory,
      accounts: [ACME_ACCOUNT],
      canEdit: false,
      canWrite: false,
      canDismissConnect: false,
      viewer: false,
    },
    {
      name: "a teammate who may write in the chat",
      directory: proposalDirectory,
      accounts: [ACME_ACCOUNT],
      canEdit: false,
      canWrite: true,
      canDismissConnect: false,
      viewer: false,
    },
    {
      name: "a team viewer",
      directory: teamViewerDirectory,
      accounts: [ACME_ACCOUNT],
      canEdit: true,
      canWrite: true,
      canDismissConnect: true,
      viewer: false,
    },
    {
      name: "a team viewer with no account connected",
      directory: teamViewerDirectory,
      accounts: [],
      canEdit: true,
      canWrite: true,
      canDismissConnect: true,
      viewer: false,
    },
    {
      name: "a teammate who may dismiss a Connect card",
      directory: proposalDirectory,
      accounts: [ACME_ACCOUNT],
      canEdit: false,
      canWrite: true,
      canDismissConnect: true,
      viewer: false,
    },
  ])(
    "shows $name only the title with nothing to press and asks nothing of the reach route",
    async (access) => {
      harness.servicesRoute = () => githubServices(access.accounts);
      const reachCalls = installReachTransport(access.directory, () =>
        jsonResponse(200, { reached: true }),
      );
      const live = renderLive({
        environmentResolver: environmentAnswer(ENVIRONMENT_ID),
        connect: vi.fn<UnifiedConnectorConnect>(),
        dismiss: vi.fn(),
        catalogueId: "github",
        repository: ASKED_REPOSITORY,
        canEdit: access.canEdit,
        canWrite: access.canWrite,
        canDismissConnect: access.canDismissConnect,
        viewer: access.viewer,
      });

      applyAppQueryDefaults(live);
      expect(await screen.findByText("Add billing to acme")).toBeTruthy();
      await waitFor(() =>
        expect(harness.servicesCalls).toContain(ENVIRONMENT_ID),
      );
      await waitFor(() => expect(live.queryClient.isFetching()).toBe(0));
      const requestsBefore = harness.transport?.requests.length;
      await returnToApp(live);
      expect(harness.transport?.requests.length).toBe(requestsBefore);
      expect(screen.getByText("Add billing to acme")).toBeTruthy();
      expect(screen.queryAllByRole("button")).toEqual([]);
      expect(screen.queryByText("GitHub")).toBeNull();
      expect(screen.queryByText("Added")).toBeNull();
      expect(reachCalls).toEqual([]);
    },
  );

  it("gives a teammate who may write in the chat the plain Connect card while no account is connected", async () => {
    harness.servicesRoute = () => githubServices([]);
    installReachTransport(proposalDirectory, () =>
      jsonResponse(200, { reached: true }),
    );
    renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: vi.fn<UnifiedConnectorConnect>(),
      dismiss: vi.fn(),
      catalogueId: "github",
      repository: ASKED_REPOSITORY,
      canEdit: false,
      canWrite: true,
    });

    expect(
      await screen.findByText(markedLine("Connect GitHub to Personal")),
    ).toBeTruthy();
    const connect = screen.getByRole("button", { name: "Connect" });
    await waitFor(() => expect(connect).toHaveProperty("disabled", false));
    expect(screen.queryByRole("button", { name: "Not now" })).toBeNull();
  });

  it("sends the dismissal once for a teammate who may press Not now on that Connect card", async () => {
    harness.servicesRoute = () => githubServices([]);
    installReachTransport(proposalDirectory, () =>
      jsonResponse(200, { reached: true }),
    );
    const dismiss = vi.fn<(request: ChatConnectorProposalRequest) => void>();
    renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: vi.fn<UnifiedConnectorConnect>(),
      dismiss,
      catalogueId: "github",
      repository: ASKED_REPOSITORY,
      canEdit: false,
      canWrite: true,
      canDismissConnect: true,
    });

    expect(
      await screen.findByText(markedLine("Connect GitHub to Personal")),
    ).toBeTruthy();
    const connect = screen.getByRole("button", { name: "Connect" });
    await waitFor(() => expect(connect).toHaveProperty("disabled", false));
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));

    expect(dismiss).toHaveBeenCalledExactlyOnceWith({
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      blockId: "block-1",
      action: "dismiss",
    });
  });

  it("shows the title and Not now without asking reach when the connector list cannot be read", async () => {
    harness.servicesRoute = () => jsonResponse(503, { code: "server_error" });
    const reachCalls = installReachTransport(proposalDirectory, () =>
      jsonResponse(200, { reached: true }),
    );
    const dismiss = vi.fn<(request: ChatConnectorProposalRequest) => void>();
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: vi.fn<UnifiedConnectorConnect>(),
      dismiss,
      catalogueId: "github",
      repository: ASKED_REPOSITORY,
    });

    expect(await screen.findByText("Add billing to acme")).toBeTruthy();
    await waitFor(() =>
      expect(harness.servicesCalls).toContain(ENVIRONMENT_ID),
    );
    await waitFor(() => expect(live.queryClient.isFetching()).toBe(0));
    expect(screen.getByRole("button", { name: "Not now" })).toHaveProperty(
      "disabled",
      false,
    );
    expect(
      screen.queryByRole("button", { name: "Change repositories" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    expect(screen.queryByText("GitHub")).toBeNull();
    expect(reachCalls).toEqual([]);

    // Read again, as a list that keeps failing is: only the first read holds it.
    const again = deferred<Response>();
    harness.servicesRoute = () => again.promise;
    const reads = harness.servicesCalls.length;
    act(() => {
      void live.queryClient.invalidateQueries({ queryKey: scopeKey() });
    });
    await waitFor(() =>
      expect(harness.servicesCalls.length).toBeGreaterThan(reads),
    );
    const notNow = screen.getByRole("button", { name: "Not now" });
    expect(notNow).toHaveProperty("disabled", false);
    fireEvent.click(notNow);
    expect(dismiss).toHaveBeenCalledExactlyOnceWith({
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      blockId: "block-1",
      action: "dismiss",
    });
  });

  it("holds Not now again while the list is first read after a renewed sign-in", async () => {
    if (harness.runtime === null) {
      throw new Error("auth runtime was not started");
    }
    const connected = () => githubServices([ACME_ACCOUNT]);
    harness.servicesRoute = connected;
    installReachTransport(proposalDirectory, () =>
      jsonResponse(200, { reached: false }),
    );
    renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: vi.fn<UnifiedConnectorConnect>(),
      dismiss: vi.fn(),
      catalogueId: "github",
      repository: ASKED_REPOSITORY,
    });
    await screen.findByRole("button", { name: "Change repositories" });
    const notNow = () => screen.getByRole("button", { name: "Not now" });
    await waitFor(() => expect(notNow()).toHaveProperty("disabled", false));

    const renewed = deferred<void>();
    harness.servicesRoute = () => renewed.promise.then(connected);
    const signedIn = harness.runtime;
    await act(async () => {
      await signInOwnEnvironmentAs(signedIn, VIEWER_ID, "user-1-rotated-token");
    });
    await waitFor(() => expect(notNow()).toHaveProperty("disabled", true));

    renewed.resolve();
    await waitFor(() => expect(notNow()).toHaveProperty("disabled", false));
  });

  it("asks again on every return to the app, without 'Change repositories' pressed, and stays open until GitHub reaches the repository", async () => {
    harness.servicesRoute = () =>
      githubServices([
        githubAccount(1, { accountLogin: "acme", manageUrl: MANAGE_URL }),
      ]);
    // In turn: on draw, a failed read, not there, not visible to the user.
    const answers: Array<() => Response> = [
      () => jsonResponse(200, { reached: false }),
      () => jsonResponse(503, { code: "github_unavailable" }),
      () => jsonResponse(200, { reached: false }),
      () => jsonResponse(200, { reached: false }),
    ];
    const reachCalls = installReachTransport(proposalDirectory, () => {
      const next = answers.shift();
      return next === undefined ? jsonResponse(200, { reached: true }) : next();
    });
    const hostActions: ChatConnectorProposalRequest[] = [];
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: vi.fn<UnifiedConnectorConnect>(),
      dismiss: (request) => hostActions.push(request),
      catalogueId: "github",
      repository: ASKED_REPOSITORY,
    });
    applyAppQueryDefaults(live);

    await screen.findByRole("button", { name: "Change repositories" });
    await waitFor(() => expect(live.queryClient.isFetching()).toBe(0));
    expect(reachCalls).toHaveLength(1);

    for (const asked of [2, 3, 4]) {
      await returnToApp(live);
      expect(reachCalls).toHaveLength(asked);
      expect(
        screen.getByRole("button", { name: "Change repositories" }),
      ).toBeTruthy();
      expect(screen.queryByText("Added")).toBeNull();
      expect(hostActions).toEqual([]);
    }

    await returnToApp(live);
    expect(await screen.findByText("Added")).toBeTruthy();
    expect(reachCalls).toHaveLength(5);
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(harness.openedLinks).toEqual([]);
    expect(hostActions).toEqual([
      {
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        blockId: "block-1",
        action: "added",
      },
    ]);
  });

  it.each([
    {
      meanwhile: "the account list cannot be read on one return",
      happen: async (live: LiveRender, setList: (up: boolean) => void) => {
        setList(false);
        await returnToApp(live);
        setList(true);
      },
    },
    {
      meanwhile: "the sign-in is renewed",
      happen: async (live: LiveRender) => {
        const runtime = harness.runtime;
        if (runtime === null) throw new Error("auth runtime was not started");
        await act(async () => {
          await signInOwnEnvironmentAs(runtime, VIEWER_ID, "rotated-token");
        });
        await waitFor(() => expect(live.queryClient.isFetching()).toBe(0));
      },
    },
  ])(
    "still asks on the next return, and turns to Added, when $meanwhile",
    async ({ happen }) => {
      let listUp = true;
      let reached = false;
      harness.servicesRoute = () =>
        listUp
          ? githubServices([
              githubAccount(1, {
                accountLogin: "acme",
                manageUrl: MANAGE_URL,
              }),
            ])
          : jsonResponse(503, { code: "server_error" });
      installReachTransport(proposalDirectory, () =>
        jsonResponse(200, { reached }),
      );
      const dismiss = vi.fn<(request: ChatConnectorProposalRequest) => void>();
      const live = renderLive({
        environmentResolver: environmentAnswer(ENVIRONMENT_ID),
        connect: vi.fn<UnifiedConnectorConnect>(),
        dismiss,
        catalogueId: "github",
        repository: ASKED_REPOSITORY,
      });
      applyAppQueryDefaults(live);
      await screen.findByRole("button", { name: "Change repositories" });
      await waitFor(() => expect(live.queryClient.isFetching()).toBe(0));

      await happen(live, (up) => {
        listUp = up;
      });
      reached = true;
      await returnToApp(live);

      expect(await screen.findByText("Added")).toBeTruthy();
      await waitFor(() => expect(dismiss).toHaveBeenCalledTimes(1));
    },
  );

  function renderAgainstHost(answer: () => ChatConnectorProposalResponse): {
    readonly live: LiveRender;
    readonly sent: string[];
  } {
    if (harness.runtime === null) {
      throw new Error("auth runtime was not started");
    }
    harness.servicesRoute = () =>
      githubServices([
        githubAccount(1, { accountLogin: "acme", manageUrl: MANAGE_URL }),
      ]);
    installReachTransport(proposalDirectory, () =>
      jsonResponse(200, { reached: true }),
    );
    const sent: string[] = [];
    const built = buildEnvironmentClient({
      hostId: HOST_ID,
      handlers: {
        "chat.connectorProposal": (params) => {
          sent.push(params.action);
          return answer();
        },
      },
    });
    built.hosts.set(HOST_ID, hostEntryFixture(HOST_ID));
    recordNegotiatedHostManifest(HOST_ID, {
      "chat.connectorProposal": { major: 1, minor: 1 },
    });
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: vi.fn<UnifiedConnectorConnect>(),
      dismiss: undefined,
      catalogueId: "github",
      repository: ASKED_REPOSITORY,
      binding: {
        ...harness.runtime.binding,
        hostClient: built.spine,
        hostId: null,
      },
    });
    applyAppQueryDefaults(live);
    return { live, sent };
  }

  async function advance(ms: number): Promise<void> {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  }

  it.each([
    {
      how: "refuses",
      answer: (): ChatConnectorProposalResponse => ({
        kind: "error",
        code: "session-unavailable",
      }),
    },
    {
      how: "fails the call",
      answer: (): ChatConnectorProposalResponse => {
        throw new Error("The connector proposal was not saved.");
      },
    },
  ])(
    "says Added and tells a host that $how again after 2 s, 10 s and 30 s, then on the next return",
    async ({ answer }) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const { live, sent } = renderAgainstHost(answer);
      expect(await screen.findByText("Added")).toBeTruthy();
      await waitFor(() => expect(sent).toHaveLength(1));

      for (const [wait, told] of [
        [2_000, 2],
        [10_000, 3],
        [30_000, 4],
      ]) {
        await advance(wait - 1_000);
        expect(sent).toHaveLength(told - 1);
        await advance(1_000);
        expect(sent).toHaveLength(told);
      }
      await advance(60_000);
      expect(sent).toHaveLength(4);
      expect(screen.getByText("Added")).toBeTruthy();

      await returnToApp(live);
      await waitFor(() => expect(sent).toHaveLength(5));
      expect(sent).toEqual(Array(5).fill("added"));
    },
  );

  it.each([
    {
      said: "proposal",
      answer: {
        kind: "proposal",
        proposal: {
          catalogueId: "github",
          reason: "Read billing.",
          dismissed: false,
          repository: ADDED_REPOSITORY,
        },
      },
    },
    { said: "not-proposal", answer: { kind: "error", code: "not-proposal" } },
    { said: "not-allowed", answer: { kind: "error", code: "not-allowed" } },
  ] satisfies ReadonlyArray<{
    said: string;
    answer: ChatConnectorProposalResponse;
  }>)(
    "does not tell the host again after it answers $said",
    async ({ answer }) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const { live, sent } = renderAgainstHost(() => answer);
      expect(await screen.findByText("Added")).toBeTruthy();
      await waitFor(() => expect(sent).toHaveLength(1));
      await waitFor(() => expect(live.queryClient.isMutating()).toBe(0));

      await advance(60_000);
      await returnToApp(live);
      await advance(60_000);

      expect(sent).toEqual(["added"]);
    },
  );

  it("withholds `added` while the host is unreachable, before handshake, or on 1.0, then sends it once when 1.1 is negotiated", async () => {
    if (harness.runtime === null) {
      throw new Error("auth runtime was not started");
    }
    harness.servicesRoute = () =>
      githubServices([
        githubAccount(1, { accountLogin: "acme", manageUrl: MANAGE_URL }),
      ]);
    installReachTransport(proposalDirectory, () =>
      jsonResponse(200, { reached: true }),
    );
    const proposals: ChatConnectorProposalRequest[] = [];
    const built = buildEnvironmentClient({
      hostId: HOST_ID,
      handlers: {
        "chat.connectorProposal": (params) => {
          proposals.push(params);
          return {
            kind: "proposal",
            proposal: {
              catalogueId: "github",
              reason: "Read billing.",
              dismissed: false,
              repository: ADDED_REPOSITORY,
            },
          };
        },
      },
    });
    // Start unreachable (not in host directory, no completed handshake).
    built.hosts.clear();
    const hostBinding = () => {
      if (harness.runtime === null) {
        throw new Error("auth runtime was not started");
      }
      return {
        ...harness.runtime.binding,
        hostClient: built.spine,
        hostId: null,
      };
    };
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: vi.fn<UnifiedConnectorConnect>(),
      dismiss: undefined,
      catalogueId: "github",
      repository: ASKED_REPOSITORY,
      binding: hostBinding(),
    });
    applyAppQueryDefaults(live);

    // Card shows "Added" locally, while unreachable host gets nothing.
    expect(await screen.findByText("Added")).toBeTruthy();
    await waitFor(() => expect(live.queryClient.isFetching()).toBe(0));
    expect(live.queryClient.getMutationCache().getAll()).toHaveLength(0);
    expect(proposals).toEqual([]);

    // Host becomes reachable before handshake completes (no manifest version).
    act(() => {
      built.hosts.set(HOST_ID, hostEntryFixture(HOST_ID));
      live.rebind(hostBinding());
    });
    expect(live.queryClient.getMutationCache().getAll()).toHaveLength(0);
    expect(proposals).toEqual([]);

    // Name-only recording without a negotiated schema version still withholds `added`.
    act(() => {
      recordNegotiatedHostMethods(HOST_ID, ["chat.connectorProposal"]);
    });
    expect(live.queryClient.getMutationCache().getAll()).toHaveLength(0);
    expect(proposals).toEqual([]);

    // Host completes handshake at 1.0: still must not send `added`.
    act(() => {
      recordNegotiatedHostManifest(HOST_ID, {
        "chat.connectorProposal": { major: 1, minor: 0 },
      });
    });
    expect(live.queryClient.getMutationCache().getAll()).toHaveLength(0);
    expect(proposals).toEqual([]);

    // Host upgrades to 1.1 while the card is on screen: sends `added` once.
    act(() => {
      recordNegotiatedHostManifest(HOST_ID, {
        "chat.connectorProposal": { major: 1, minor: 1 },
      });
    });
    const expectedCall: ChatConnectorProposalRequest = {
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      blockId: "block-1",
      action: "added",
    };
    await waitFor(() => expect(proposals).toEqual([expectedCall]));
    await waitFor(() => expect(live.queryClient.isMutating()).toBe(0));
    expect(proposals).toEqual([expectedCall]);

    // The host has saved it, so a later answer of GitHub's sends nothing.
    await act(async () => {
      await live.queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("reach"),
      });
    });
    await waitFor(() => expect(live.queryClient.isFetching()).toBe(0));
    expect(live.queryClient.getMutationCache().getAll()).toHaveLength(1);
    expect(proposals).toEqual([expectedCall]);
  });

  it.each([false, true])(
    "asks nothing of the server and shows Added when already stamped added (viewer: %o)",
    (viewer) => {
      const requestsBefore = harness.transport?.requests.length ?? 0;
      renderLive({
        environmentResolver: environmentAnswer(ENVIRONMENT_ID),
        connect: vi.fn<UnifiedConnectorConnect>(),
        dismiss: vi.fn(),
        catalogueId: "github",
        repository: ADDED_REPOSITORY,
        viewer,
      });

      expect(screen.getByText("Add billing to acme")).toBeTruthy();
      expect(screen.getByRole("status").textContent).toBe("Added");
      expect(screen.queryAllByRole("button")).toEqual([]);
      expect(harness.transport?.requests.slice(requestsBefore)).toEqual([]);
      expect(harness.servicesCalls).toEqual([]);
    },
  );

  function installConnectedAcme(): string[] {
    harness.servicesRoute = () =>
      githubServices([
        githubAccount(1, { accountLogin: "acme", manageUrl: MANAGE_URL }),
      ]);
    return installReachTransport(proposalDirectory, () =>
      jsonResponse(200, { reached: false }),
    );
  }

  it("reads the environment list again on the next return after it failed, and offers the button", async () => {
    let listUp = false;
    harness.servicesRoute = () =>
      githubServices([
        githubAccount(1, { accountLogin: "acme", manageUrl: MANAGE_URL }),
      ]);
    harness.transport?.restore();
    harness.transport = installOwnEnvironmentTransport(
      (request) => {
        const services = servicesAnswer(request);
        if (services !== undefined) return services;
        if (request.url.pathname.endsWith(REACH_PATH_SUFFIX))
          return jsonResponse(200, { reached: false });
        if (request.url.pathname === "/api/environments")
          return listUp
            ? jsonResponse(200, {
                environments: proposalDirectory.environments,
              })
            : jsonResponse(503, { code: "server_error" });
        return undefined;
      },
      { environments: proposalDirectory.environments },
    );
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: vi.fn<UnifiedConnectorConnect>(),
      dismiss: vi.fn(),
      catalogueId: "github",
      repository: ASKED_REPOSITORY,
    });
    applyAppQueryDefaults(live);
    expect(await screen.findByText("Add billing to acme")).toBeTruthy();
    await waitFor(() => expect(live.queryClient.isFetching()).toBe(0));
    expect(screen.queryAllByRole("button")).toEqual([]);

    listUp = true;
    await returnToApp(live);

    expect(
      await screen.findByRole("button", { name: "Change repositories" }),
    ).toBeTruthy();
  });

  it("reads the chat's computer again on the next return after that failed, and offers the button", async () => {
    let statusUp = false;
    installConnectedAcme();
    harness.transport?.restore();
    harness.transport = installOwnEnvironmentTransport(
      (request) => {
        const services = servicesAnswer(request);
        if (services !== undefined) return services;
        if (request.url.pathname.endsWith(REACH_PATH_SUFFIX))
          return jsonResponse(200, { reached: false });
        if (request.url.pathname.endsWith("/hosts"))
          return jsonResponse(200, { hosts: [windowHost] });
        if (request.url.pathname.endsWith("/members"))
          return jsonResponse(200, { viewer: { effectiveRole: "owner" } });
        if (request.url.pathname === "/api/environments")
          return jsonResponse(200, {
            environments: personalDirectory.environments,
          });
        return undefined;
      },
      { environments: personalDirectory.environments },
    );
    useAuthStore.setState({ shareableTeams: [] });
    const live = renderLive({
      environmentResolver: undefined,
      connect: vi.fn<UnifiedConnectorConnect>(),
      dismiss: vi.fn(),
      catalogueId: "github",
      repository: ASKED_REPOSITORY,
      transcriptHostId: WINDOW_HOST,
      binding: placementBinding(
        {
          "environment.status": () => {
            if (!statusUp) throw new Error("status unavailable");
            return environmentStatusFixture({
              principal: { kind: "personal" },
            });
          },
        },
        ["environment.status", "chat.connectorProposal"],
      ),
    });
    applyAppQueryDefaults(live);
    expect(await screen.findByText("Add billing to acme")).toBeTruthy();
    await waitFor(() => expect(live.queryClient.isFetching()).toBe(0));
    expect(screen.queryAllByRole("button")).toEqual([]);

    statusUp = true;
    await returnToApp(live);

    expect(
      await screen.findByRole("button", { name: "Change repositories" }),
    ).toBeTruthy();
  });

  it("reads the connectors and the repository once on a return with two open cards for it", async () => {
    const reachCalls = installConnectedAcme();
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: vi.fn<UnifiedConnectorConnect>(),
      dismiss: vi.fn(),
      catalogueId: "github",
      repository: ASKED_REPOSITORY,
      peerBlockId: "block-2",
    });
    applyAppQueryDefaults(live);
    await waitFor(() =>
      expect(
        screen.getAllByRole("button", { name: "Change repositories" }),
      ).toHaveLength(2),
    );
    await waitFor(() => expect(live.queryClient.isFetching()).toBe(0));
    const connectorReads = harness.servicesCalls.length;
    const reachReads = reachCalls.length;

    await returnToApp(live);

    expect(harness.servicesCalls.length - connectorReads).toBe(1);
    expect(reachCalls.length - reachReads).toBe(1);
  });

  it("reads nothing on a return for someone who may not act on the chat's proposals, even after a failed read", async () => {
    harness.servicesRoute = () => jsonResponse(503, { code: "server_error" });
    harness.transport?.restore();
    harness.transport = installOwnEnvironmentTransport(
      (request) => {
        const services = servicesAnswer(request);
        if (services !== undefined) return services;
        if (request.url.pathname === "/api/environments")
          return jsonResponse(503, { code: "server_error" });
        return undefined;
      },
      { environments: proposalDirectory.environments },
    );
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: vi.fn<UnifiedConnectorConnect>(),
      dismiss: vi.fn(),
      catalogueId: "github",
      repository: ASKED_REPOSITORY,
      canEdit: false,
    });
    applyAppQueryDefaults(live);
    expect(await screen.findByText("Add billing to acme")).toBeTruthy();
    await waitFor(() => expect(live.queryClient.isFetching()).toBe(0));
    const requestsBefore = harness.transport.requests.length;

    await returnToApp(live);

    expect(harness.transport.requests.length).toBe(requestsBefore);
  });

  describe("in a bot's conversation", () => {
    /** The window's computer, and the chat's, which takes the card's presses. */
    function botBinding(proposals: ChatConnectorProposalRequest[]) {
      if (harness.runtime === null) {
        throw new Error("auth runtime was not started");
      }
      const built = buildEnvironmentClient({
        hostId: WINDOW_HOST,
        handlers: {
          "environment.status": () =>
            environmentStatusFixture({ principal: { kind: "personal" } }),
          "chat.connectorProposal": (params) => {
            proposals.push(params);
            return {
              kind: "proposal",
              proposal: {
                catalogueId: "github",
                reason: "Read billing.",
                dismissed: true,
                repository: ASKED_REPOSITORY,
              },
            };
          },
        },
      });
      built.hosts.set(HOST_ID, hostEntryFixture(HOST_ID));
      recordNegotiatedHostMethods(WINDOW_HOST, [
        "environment.status",
        "chat.connectorProposal",
      ]);
      recordNegotiatedHostMethods(HOST_ID, ["chat.connectorProposal"]);
      return {
        ...harness.runtime.binding,
        hostClient: built.spine,
        hostId: WINDOW_HOST,
      };
    }

    function renderBotRepositoryProposal(input: {
      readonly repository: ProposedRepository;
      readonly dismissed: boolean;
      readonly accounts: Promise<readonly GithubConnectorAccount[]>;
      readonly proposals: ChatConnectorProposalRequest[];
      /** Whether GitHub already reaches the repository. */
      readonly reached: boolean;
    }): LiveRender {
      const { repository, dismissed, accounts, proposals, reached } = input;
      harness.servicesRoute = () => accounts.then(githubServices);
      harness.transport?.restore();
      harness.transport = installOwnEnvironmentTransport(
        (request) => {
          const services = servicesAnswer(request);
          if (services !== undefined) return services;
          if (
            request.method === "GET" &&
            request.url.pathname.endsWith(REACH_PATH_SUFFIX)
          ) {
            return jsonResponse(200, { reached });
          }
          if (
            request.url.pathname.endsWith("/hosts") &&
            request.method === "GET"
          ) {
            return jsonResponse(200, { hosts: [windowHost] });
          }
          if (
            request.url.pathname.endsWith("/members") &&
            request.method === "GET"
          ) {
            return jsonResponse(200, { viewer: { effectiveRole: "owner" } });
          }
          if (request.url.pathname === "/api/environments") {
            return jsonResponse(200, {
              environments: personalDirectory.environments,
            });
          }
          return undefined;
        },
        { environments: personalDirectory.environments },
      );
      useAuthStore.setState({ shareableTeams: [] });
      return renderLive({
        environmentResolver: undefined,
        connect: undefined,
        dismiss: undefined,
        transcriptHostId: WINDOW_HOST,
        focusedSegment: focusedRepositorySegment(repository, dismissed),
        binding: botBinding(proposals),
      });
    }

    it.each([
      {
        label: "a card stamped added",
        repository: ADDED_REPOSITORY,
        dismissed: false,
        verdict: "Added",
      },
      {
        label: "an open card once GitHub reaches the repository",
        repository: ASKED_REPOSITORY,
        dismissed: false,
        verdict: "Added",
      },
      {
        label: "a dismissed card",
        repository: ASKED_REPOSITORY,
        dismissed: true,
        verdict: "Dismissed",
      },
    ])(
      "shows $verdict with the repository title on the closed row for $label",
      async ({ repository, dismissed, verdict }) => {
        renderBotRepositoryProposal({
          repository,
          dismissed,
          accounts: Promise.resolve([
            githubAccount(1, { accountLogin: "acme", manageUrl: MANAGE_URL }),
          ]),
          proposals: [],
          reached: true,
        });

        const verdictNode = await screen.findByText(verdict);
        const card = verdictNode.closest<HTMLElement>(
          "[data-request-card][data-settled]",
        );
        if (card === null) {
          throw new Error("Expected a settled bot request card.");
        }
        expect(card.textContent).toContain("Add billing to acme");
        if (dismissed) {
          expect(within(card).getByRole("button").textContent).toContain(
            verdict,
          );
        } else {
          expect(within(card).queryByRole("button")).toBeNull();
        }
      },
    );

    /** The open card while GitHub's row is still being read: "Not now" waits. */
    async function renderWhileReading() {
      registerUnifiedConnectorConnect(() => Promise.resolve());
      const read = deferred<readonly GithubConnectorAccount[]>();
      const proposals: ChatConnectorProposalRequest[] = [];
      const live = renderBotRepositoryProposal({
        repository: ASKED_REPOSITORY,
        dismissed: false,
        accounts: read.promise,
        proposals,
        reached: false,
      });
      const notNow = await screen.findByRole("button", { name: "Not now" });
      await waitFor(() => expect(harness.servicesCalls).not.toHaveLength(0));
      expect(notNow).toHaveProperty("disabled", true);
      fireEvent.click(notNow);
      expect(live.queryClient.getMutationCache().getAll()).toHaveLength(0);
      expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
      return { live, proposals, release: read.resolve };
    }

    it("holds Not now while GitHub is read, then offers it beside Connect when no account is connected", async () => {
      const { release } = await renderWhileReading();

      release([]);

      const connect = await screen.findByRole("button", { name: "Connect" });
      await waitFor(() => expect(connect).toHaveProperty("disabled", false));
      expect(screen.getByText(markedLine("Connect GitHub to Personal")));
      expect(screen.getByRole("button", { name: "Not now" })).toHaveProperty(
        "disabled",
        false,
      );
    });

    it("sends one dismissal from Not now once GitHub is read with the account connected", async () => {
      const { proposals, release } = await renderWhileReading();

      release([githubAccount(1, { accountLogin: "acme" })]);

      await screen.findByRole("button", { name: "Change repositories" });
      const notNow = screen.getByRole("button", { name: "Not now" });
      await waitFor(() => expect(notNow).toHaveProperty("disabled", false));
      fireEvent.click(notNow);

      await waitFor(() =>
        expect(proposals).toEqual([
          expect.objectContaining({
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            action: "dismiss",
          }),
        ]),
      );
    });
  });
});
