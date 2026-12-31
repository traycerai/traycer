import type { AuthenticatedUser } from "@traycer/protocol/auth";
import type {
  EnvironmentSecretV12,
  EnvironmentStatusResponseV12,
} from "@traycer/protocol/host/environment-schemas";
import type { RunningHost } from "@/components/settings/environment/hosts-running-configuration-model";
import type { ThisComputer } from "@/components/settings/move/this-computer";
import type { ThisComputersMove } from "@/components/settings/move/use-this-computers-move";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import type { StagedSandboxTarget } from "@/stores/composer/staged-sandbox-store";
import type { OpenSettingsModalOpts } from "@/stores/tabs/system-overlay-types";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  teamSubscription,
  userSubscription,
  userWith,
} from "@/lib/sandboxes/__tests__/auth-user-fixture";
import {
  profile,
  provider,
} from "@/components/settings/panels/permissions/__tests__/judge-test-support";
import { useOnePlanMoveStore } from "@/stores/settings/one-plan-move-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { armSettingsOpenIntent } from "@/stores/tabs/settings-open-intent-store";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsScopeStore } from "@/stores/settings/settings-scope-store";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";

const mocks = vi.hoisted(() => ({
  providers: [] as ProviderCliState[],
  secrets: [] as EnvironmentSecretV12[],
  tasks: [] as readonly { readonly id: string }[],
  hosts: [] as RunningHost[],
  status: null as EnvironmentStatusResponseV12 | null,
  user: null as AuthenticatedUser | null,
  staged: null as {
    readonly target: Pick<StagedSandboxTarget, "kind" | "configuration">;
  } | null,
  openLink: vi.fn(() => Promise.resolve()),
  thisComputer: {
    hostId: null as string | null,
    hostName: "this computer",
    client: null,
  },
  thisComputersMove: "unknown" as ThisComputersMove,
  useRealMove: false,
  teamTransport: vi.fn<() => Promise<{ status: number; text: string }>>(),
  refetchUser: vi.fn(() => Promise.resolve({})),
  openedSettings: null as OpenSettingsModalOpts | null,
}));

vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => mocks.openLink,
}));

vi.mock("@/hooks/providers/use-providers-list-query", () => ({
  useProvidersListForClient: () => ({
    data: { providers: mocks.providers },
  }),
}));

vi.mock("@/hooks/host/use-host-query", () => ({
  useHostQuery: (args: { readonly method: string }) => ({
    data: args.method === "environment.status" ? mocks.status : undefined,
    error: null,
  }),
}));

vi.mock("@/hooks/environment/use-host-own-environment", () => ({
  useHostOwnEnvironment: (
    client: unknown,
    hostId: string | null,
    enabled: boolean,
  ) => {
    const resolved = enabled && client !== null && hostId !== null;
    return {
      environmentId: resolved ? "env-personal" : null,
      resolved,
    };
  },
}));

vi.mock("@/hooks/environment/use-live-secrets-query", () => ({
  useLiveSecretsQuery: (args: { readonly enabled: boolean }) => ({
    data: args.enabled ? mocks.secrets : undefined,
    isError: false,
  }),
}));

vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostMethodSupport: () => true,
}));

vi.mock("@/hooks/host/use-requester-host-id", () => ({
  useRequesterHostId: () => "host-1",
}));

// This computer and where its settings stand: the move card's own boundary,
// faked here so these cases stay about the cards. The default says this
// window has no computer of its own, which hides the move card for every case
// but the one that sets it.
vi.mock("@/components/settings/move/this-computer", () => ({
  useThisComputer: () => mocks.thisComputer,
}));
vi.mock(
  "@/components/settings/move/use-this-computers-move",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/settings/move/use-this-computers-move")
      >();
    return {
      ...actual,
      useThisComputersMove: (
        computer: ThisComputer,
        enabled: boolean,
      ): ThisComputersMove =>
        mocks.useRealMove
          ? actual.useThisComputersMove(computer, enabled)
          : mocks.thisComputersMove,
    };
  },
);

vi.mock("@/hooks/epics/use-cloud-epic-tasks-query", () => ({
  useCloudEpicTasksQuery: () => ({ tasks: mocks.tasks }),
}));

// The computers Personal reaches come from one hook, not the account registry.
vi.mock(
  "@/components/settings/environment/use-hosts-running-configuration",
  () => ({
    useHostsRunningPersonal: () => ({
      hosts: mocks.hosts,
      state: "ready",
      collisions: [],
      retry: () => undefined,
    }),
  }),
);

vi.mock("@/hooks/auth/use-auth-user-query", () => ({
  useAuthUser: () => ({
    data: mocks.user,
    isPending: false,
    isError: false,
    isFetching: false,
    isSuccess: true,
    isStale: false,
    refetch: mocks.refetchUser,
  }),
}));

vi.mock("@/hooks/sandboxes/use-sandbox-list-query", () => ({
  useSandboxRows: () => ({ data: [] }),
}));

vi.mock("@/lib/sandboxes/staged-sandbox-in-window", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/lib/sandboxes/staged-sandbox-in-window")
    >();
  return {
    ...actual,
    useStagedSandboxInThisWindow: () => mocks.staged,
  };
});

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useOptionalHostClient: () => ({}),
    useAuthService: () => ({
      listCreditOffers: () => Promise.resolve({ kind: "ok", offers: [] }),
    }),
    useHostBinding: () => ({
      auth: {
        environmentCloud: () => ({
          authnBaseUrl: "https://traycer.test",
          bearer: { kind: "cloud", getBearerToken: () => "local" },
          transport: mocks.teamTransport,
          onOriginSignIn: () => true,
        }),
      },
    }),
  };
});

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => ({ signInUrl: "https://traycer.ai/sign-in" }),
  useRunnerHost: () => ({ signInUrl: "https://traycer.ai/sign-in" }),
}));
vi.mock("@/hooks/auth/use-refresh-credits-on-traycer-turn", () => ({
  useRefreshCreditsOnTraycerTurn: () => undefined,
}));

const navigateMock = vi.hoisted(() => vi.fn());
const activateTabIntentMock = vi.hoisted(() =>
  vi.fn((_navigate: unknown, _intent: unknown, _options: unknown) => true),
);
const setSectionMock = vi.hoisted(() => vi.fn());
const startNewTaskMock = vi.hoisted(() => vi.fn());

vi.mock(
  "@/components/task-bots/new-conversation-actions",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/task-bots/new-conversation-actions")
    >()),
    startNewTask: startNewTaskMock,
  }),
);

vi.mock("@/lib/tab-navigation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/tab-navigation")>();
  return { ...actual, activateTabIntent: activateTabIntentMock };
});

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@tanstack/react-router")>();
  return { ...actual, useNavigate: () => navigateMock };
});

vi.mock("@/stores/tabs/system-tab-modal-bridge", () => ({
  getSystemTabModalApi: () => ({
    isOverlayActive: () => true,
    setSection: setSectionMock,
    openSettings: (options: OpenSettingsModalOpts) => {
      mocks.openedSettings = options;
      armSettingsOpenIntent(options);
    },
  }),
}));

import { GettingStartedSettingsPanel } from "@/components/settings/panels/getting-started-settings-panel";
import { CreditsSettingsPanel } from "@/components/settings/panels/credits-settings-panel";
import {
  RETIRED_PROVIDER_VARIABLES,
  RETIRED_SECRET_ROW_FIELDS,
} from "@traycer/protocol/host/released-wire-rows";

function storedKeyProvider(): ProviderCliState {
  return {
    ...provider("claude-code", [profile("work", "managed")]),
    apiKey: { supported: true, configured: true, source: "stored" },
  };
}

function secret(): EnvironmentSecretV12 {
  return {
    ...RETIRED_SECRET_ROW_FIELDS,
    providerVariables: [...RETIRED_PROVIDER_VARIABLES],
    secretId: "secret-1",
    name: "DEPLOY_KEY",
    kind: "api_key",
    protocol: null,
    destinations: [],
    currentVersionId: "v1",
    revoked: false,
    updatedAt: 1,
    variables: [],
  };
}

function runningHost(hostId: string, kind: RunningHost["kind"]): RunningHost {
  return {
    hostId,
    hostName: hostId,
    name: hostId,
    kind,
    isThisComputer: false,
  };
}

function personalHost(hostId: string): RunningHost {
  return runningHost(hostId, "personal");
}

function zeroUser(): AuthenticatedUser {
  return userWith(
    userSubscription({
      totalPlanCredits: 0,
      consumedFromPlan: 0,
      bonusCredits: 0,
      consumedFromBonus: 0,
      bundleRemaining: 0,
    }),
    [],
  );
}

function positiveUser(): AuthenticatedUser {
  return userWith(
    userSubscription({
      totalPlanCredits: 100,
      consumedFromPlan: 30,
      bonusCredits: 0,
      consumedFromBonus: 0,
      bundleRemaining: 0,
    }),
    [],
  );
}

// The checklist reads Personal's environment through Query when no computer
// serves, so the panel renders under a client of its own per case.
function renderPanel() {
  const queryClient = new QueryClient();
  return render(
    <QueryClientProvider client={queryClient}>
      <GettingStartedSettingsPanel />
    </QueryClientProvider>,
  );
}

function renderChecklistWithDestination() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <GettingStartedSettingsPanel />
    </QueryClientProvider>,
  );
  return () =>
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <CreditsSettingsPanel />
      </QueryClientProvider>,
    );
}

describe("GettingStartedSettingsPanel", () => {
  beforeEach(() => {
    mocks.providers = [];
    mocks.secrets = [];
    mocks.tasks = [];
    mocks.hosts = [];
    mocks.status = null;
    mocks.user = zeroUser();
    mocks.teamTransport.mockReset();
    mocks.teamTransport.mockResolvedValue({
      status: 200,
      text: JSON.stringify({
        organization: { id: "team-1" },
        bundleSummary: { bundleRemaining: 0.001 },
        isOrgAdmin: true,
      }),
    });
    mocks.staged = null;
    mocks.thisComputer = {
      hostId: null,
      hostName: "this computer",
      client: null,
    };
    mocks.thisComputersMove = "unknown";
    mocks.useRealMove = false;
    mocks.openLink.mockClear();
    mocks.refetchUser.mockClear();
    mocks.openedSettings = null;
    navigateMock.mockReset();
    activateTabIntentMock.mockClear();
    startNewTaskMock.mockReset();
    setSectionMock.mockReset();
    useSettingsEnvironmentPickStore.setState({ pick: null });
    useAccountContextStore.setState({ accountContext: { type: "PERSONAL" } });
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "u1", userName: "Ada", email: "ada@example.com" },
        { userId: "u1", username: "ada" },
        [],
      );
    useSettingsScopeStore.getState().reset();
    useOnePlanMoveStore.setState({
      request: null,
      keptLocalHostIds: new Set(),
      keptLocalByAccount: {},
    });
  });

  afterEach(() => {
    cleanup();
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    useSettingsScopeStore.getState().reset();
    useAccountContextStore.setState({ accountContext: { type: "PERSONAL" } });
    useOnePlanMoveStore.setState({
      request: null,
      keptLocalHostIds: new Set(),
      keptLocalByAccount: {},
    });
  });

  it("draws the design's four always-on steps and no tour, appearance, or browser cards", () => {
    renderPanel();

    expect(screen.getByRole("status").textContent).toBe("0 of 4 complete");
    expect(
      screen.getByRole("button", {
        name: "Add a key or sign in to a coding agent, Not started",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Start a task, Not started" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Add a secret if agents need one, Not started",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Install Traycer on another computer, Not started",
      }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Initial tour/ })).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Agent selection/ }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Appearance and layout/ }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Browser sign-ins/ }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /Add credits/ })).toBeNull();
  });

  it("completes Install on another computer from two Personal computers, not a computer and a sandbox", () => {
    mocks.hosts = [
      personalHost("a"),
      { ...personalHost("box"), kind: "sandbox" },
    ];
    renderPanel();
    expect(
      screen.getByRole("button", {
        name: "Install Traycer on another computer, Not started",
      }),
    ).toBeTruthy();
    cleanup();

    mocks.hosts = [personalHost("a"), personalHost("b")];
    renderPanel();
    expect(
      screen.getByRole("button", {
        name: "Install Traycer on another computer, Complete",
      }),
    ).toBeTruthy();
    expect(
      screen.getByTestId("getting-started-card-install").textContent,
    ).toContain("So your settings follow you to it.");
  });

  it("hides the credits step until a sandbox is staged in this window", () => {
    renderPanel();
    expect(screen.queryByTestId("getting-started-card-credits")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("0 of 4 complete");
  });

  it("shows the credits step once a sandbox is staged in this window", () => {
    mocks.staged = {
      target: { kind: "new", configuration: { kind: "personal" } },
    };
    renderPanel();

    expect(
      screen.getByRole("button", { name: "Add credits, Not started" }),
    ).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("0 of 5 complete");
    expect(
      screen.getByTestId("getting-started-card-credits").textContent,
    ).toContain("Credits pay for your sandboxes.");
  });

  it("completes a step by the fact it names, never by a click", () => {
    mocks.providers = [storedKeyProvider()];
    renderPanel();

    expect(screen.getByRole("status").textContent).toBe("1 of 4 complete");
    expect(
      screen.getByRole("button", {
        name: "Add a key or sign in to a coding agent, Complete",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Start a task, Not started" }),
    ).toBeTruthy();
  });

  it("keeps every step, ticked, once all are done", () => {
    mocks.providers = [storedKeyProvider()];
    mocks.tasks = [{ id: "task-1" }];
    mocks.secrets = [secret()];
    mocks.hosts = [personalHost("a"), personalHost("b")];
    renderPanel();

    expect(screen.getByRole("status").textContent).toBe("4 of 4 complete");
    expect(screen.getAllByRole("button", { name: /, Complete$/ })).toHaveLength(
      4,
    );
  });

  it("counts the credits step while a staged sandbox still needs credits", () => {
    mocks.providers = [storedKeyProvider()];
    mocks.tasks = [{ id: "task-1" }];
    mocks.secrets = [secret()];
    mocks.hosts = [personalHost("a"), personalHost("b")];
    mocks.staged = {
      target: { kind: "new", configuration: { kind: "personal" } },
    };
    mocks.user = zeroUser();
    renderPanel();

    expect(screen.getByRole("status").textContent).toBe("4 of 5 complete");
    expect(
      screen.getByRole("button", { name: "Add credits, Not started" }),
    ).toBeTruthy();
  });

  it("opens Providers, Secrets, Credits, a new task, and the download page from the cards", () => {
    mocks.staged = {
      target: { kind: "new", configuration: { kind: "personal" } },
    };
    renderPanel();

    fireEvent.click(screen.getByTestId("getting-started-card-provider"));
    expect(setSectionMock).toHaveBeenCalledWith("providers");

    fireEvent.click(screen.getByTestId("getting-started-card-secret"));
    expect(setSectionMock).toHaveBeenCalledWith("secrets");

    fireEvent.click(screen.getByTestId("getting-started-card-credits"));
    expect(useSettingsScopeStore.getState().credits).toEqual({
      userId: "u1",
      payer: { type: "PERSONAL" },
    });
    expect(useAccountContextStore.getState().accountContext).toEqual({
      type: "PERSONAL",
    });

    // A new task opens as every New task control opens one, with its bot's greeting.
    fireEvent.click(screen.getByTestId("getting-started-card-task"));
    expect(startNewTaskMock).toHaveBeenCalledExactlyOnceWith({
      replace: false,
    });
    expect(activateTabIntentMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("getting-started-card-install"));
    expect(mocks.openLink).toHaveBeenCalledWith(
      "https://traycer.ai/download",
      "app",
      expect.objectContaining({ type: "click" }),
    );
  });

  it.each([
    ["secret", "secrets"],
    ["provider", "providers"],
  ])(
    "opens this window's own configuration from the %s card under a team pick",
    (card, section) => {
      useSettingsEnvironmentPickStore.setState({
        pick: { kind: "team", environmentId: "env-team" },
      });
      renderPanel();

      fireEvent.click(screen.getByTestId(`getting-started-card-${card}`));

      expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();
      expect(setSectionMock).toHaveBeenCalledWith(section);
    },
  );

  it("marks credits complete once the balance is above zero", async () => {
    mocks.staged = {
      target: { kind: "new", configuration: { kind: "personal" } },
    };
    mocks.user = positiveUser();
    renderPanel();

    expect(
      await screen.findByRole("button", { name: "Add credits, Complete" }),
    ).toBeTruthy();
  });

  it.each(["new", "existing"] as const)(
    "completes the staged team credits step for %s",
    async (kind) => {
      mocks.staged = {
        target: {
          kind,
          configuration: { kind: "team", teamId: "team-1", teamName: "acme" },
        },
      };
      mocks.user = { ...zeroUser(), teamSubscriptions: [teamSubscription(0)] };
      renderPanel();

      expect(
        await screen.findByRole("button", { name: "Add credits, Complete" }),
      ).toBeTruthy();
      expect(screen.getByRole("status").textContent).toBe("1 of 5 complete");
    },
  );

  it("keeps an empty staged team incomplete even when Personal is funded", async () => {
    mocks.staged = {
      target: {
        kind: "new",
        configuration: { kind: "team", teamId: "team-1", teamName: "acme" },
      },
    };
    mocks.user = {
      ...positiveUser(),
      teamSubscriptions: [teamSubscription(0)],
    };
    mocks.teamTransport.mockResolvedValue({
      status: 200,
      text: JSON.stringify({
        organization: { id: "team-1" },
        bundleSummary: { bundleRemaining: 0 },
        isOrgAdmin: false,
      }),
    });
    const showCredits = renderChecklistWithDestination();
    expect(
      await screen.findByRole("button", { name: "Add credits, Not started" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByTestId("getting-started-card-credits"));
    showCredits();
    expect(await screen.findByText("acme · $0.00 left")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "View team billing" }),
    ).toBeTruthy();
    expect(useAccountContextStore.getState().accountContext).toEqual({
      type: "PERSONAL",
    });
  });

  it("opens a staged Personal balance without changing the selected team", async () => {
    mocks.staged = {
      target: { kind: "new", configuration: { kind: "personal" } },
    };
    mocks.user = {
      ...positiveUser(),
      teamSubscriptions: [teamSubscription(0)],
    };
    useAccountContextStore.setState({
      accountContext: { type: "TEAM", teamId: "team-1" },
    });
    const showCredits = renderChecklistWithDestination();
    fireEvent.click(screen.getByTestId("getting-started-card-credits"));
    showCredits();
    expect(await screen.findByText("Personal · $70.00 left")).toBeTruthy();
    expect(useAccountContextStore.getState().accountContext).toEqual({
      type: "TEAM",
      teamId: "team-1",
    });
  });

  it("shares a failed staged team read with Credits and keeps Retry available", async () => {
    mocks.staged = {
      target: {
        kind: "new",
        configuration: { kind: "team", teamId: "team-1", teamName: "acme" },
      },
    };
    mocks.user = {
      ...positiveUser(),
      teamSubscriptions: [teamSubscription(0)],
    };
    mocks.teamTransport.mockResolvedValueOnce({ status: 503, text: "" });
    const showCredits = renderChecklistWithDestination();
    expect(
      await screen.findByRole("button", { name: "Add credits, Not started" }),
    ).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("0 of 5 complete");
    expect(mocks.teamTransport).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("getting-started-card-credits"));
    showCredits();
    expect(await screen.findByTestId("credits-error")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(mocks.teamTransport).toHaveBeenCalledTimes(1);
    mocks.refetchUser.mockClear();
    mocks.teamTransport.mockResolvedValueOnce({
      status: 200,
      text: JSON.stringify({
        organization: { id: "team-1" },
        bundleSummary: { bundleRemaining: 0.001 },
        isOrgAdmin: true,
      }),
    });
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("acme · $0.00 left")).toBeTruthy();
    expect(mocks.refetchUser).toHaveBeenCalled();
  });

  it("does not fall back to funded Personal when the staged team is unavailable", async () => {
    mocks.staged = {
      target: {
        kind: "new",
        configuration: {
          kind: "team",
          teamId: "missing-team",
          teamName: "acme",
        },
      },
    };
    mocks.user = positiveUser();
    const showCredits = renderChecklistWithDestination();
    expect(
      await screen.findByRole("button", { name: "Add credits, Not started" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByTestId("getting-started-card-credits"));
    showCredits();
    expect(await screen.findByTestId("credits-error")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add credits" })).toBeNull();
    expect(mocks.teamTransport).not.toHaveBeenCalled();
  });

  it("clears a rejected staged team visit before opening Credits directly", async () => {
    mocks.staged = {
      target: {
        kind: "new",
        configuration: { kind: "team", teamId: "team-1", teamName: "acme" },
      },
    };
    mocks.user = {
      ...positiveUser(),
      teamSubscriptions: [teamSubscription(0)],
    };
    mocks.teamTransport.mockResolvedValue({
      status: 200,
      text: JSON.stringify({
        organization: { id: "team-1" },
        bundleSummary: { bundleRemaining: 60 },
        isOrgAdmin: true,
      }),
    });
    const showCredits = renderChecklistWithDestination();
    fireEvent.click(screen.getByTestId("getting-started-card-credits"));
    mocks.openedSettings?.onRejected?.();
    showCredits();
    expect(await screen.findByText("Personal · $70.00 left")).toBeTruthy();
    expect(screen.queryByText("acme · $60.00 left")).toBeNull();
  });

  it("invites the move and opens the sheet that shows what moves", () => {
    mocks.thisComputer = {
      hostId: "old",
      hostName: "Old laptop",
      client: null,
    };
    mocks.thisComputersMove = "not_moved";
    renderPanel();

    const card = screen.getByTestId("getting-started-card-move");
    expect(card.textContent).toContain("Move this computer to Personal");
    expect(card.textContent).toContain(
      "Computers in Personal share your settings. Your chats still run on the same computers.",
    );
    expect(card.textContent).toContain("Move to Personal");

    fireEvent.click(card);

    expect(useOnePlanMoveStore.getState().request).toEqual({
      hostId: "old",
      from: "local",
      to: { kind: "personal" },
      picked: null,
      opening: 1,
    });
  });

  it("shows the move item when consent is awaited after all planes moved", () => {
    mocks.useRealMove = true;
    mocks.thisComputer = {
      hostId: "old",
      hostName: "Old laptop",
      client: null,
    };
    mocks.status = environmentStatusFixture({
      principal: null,
      planes: { records: "moved", broker: "moved", room: "moved" },
      consent: null,
      setup: { stage: "moving_settings", state: "awaiting_consent" },
    });
    renderPanel();

    const card = screen.getByTestId("getting-started-card-move");
    expect(
      screen.getByRole("button", {
        name: "Move this computer to Personal, Not started",
      }),
    ).toBe(card);
    expect(card.textContent).toContain("Move this computer to Personal");
    expect(card.textContent).toContain("Move to Personal");

    fireEvent.click(card);

    expect(useOnePlanMoveStore.getState().request).toEqual({
      hostId: "old",
      from: "local",
      to: { kind: "personal" },
      picked: null,
      opening: 1,
    });
  });

  it("completes the move once this computer's settings are in Personal", () => {
    mocks.thisComputer = {
      hostId: "old",
      hostName: "Old laptop",
      client: null,
    };
    mocks.thisComputersMove = "moved";
    renderPanel();

    expect(
      screen.getByRole("button", {
        name: "Move this computer to Personal, Complete",
      }),
    ).toBeTruthy();
  });

  it("does not show the move card for a team-owned computer", () => {
    mocks.thisComputer = {
      hostId: "old",
      hostName: "Old laptop",
      client: null,
    };
    mocks.thisComputersMove = "team";
    renderPanel();

    expect(screen.queryByTestId("getting-started-card-move")).toBeNull();
  });
});
