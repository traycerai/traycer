import { scopedBytes } from "@traycer/protocol/environment/__tests__/environment-operations-fixtures";
import { taskMoveSchema } from "@traycer/protocol/environment/operation-codecs";
import type { DirectoryPage } from "@traycer/protocol/environment/directory";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import type {
  TeamComputer,
  TeamComputersResult,
} from "@traycer-clients/shared/host-client/team-computers";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import type { TeamComputerReleaseResult } from "@traycer-clients/shared/host-client/team-computer-release";
import type { AuthService } from "@/lib/auth/auth-service";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import {
  ConfigurationSourceContext,
  type ConfigurationRole,
  type ConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import { TeamComputersSection } from "@/components/settings/team/team-computers-section";
import {
  mountTeamPage,
  mountVerifiedTeamProvidersPage,
  requireTeamHostClient,
  requireViewingHostClient,
  resetTeamPageHarness,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { subscribeSignInReadsReask } from "@/lib/auth/sign-in-moves";
import {
  fakeEnvironmentCloud,
  dashboardRunnerHost,
} from "@/components/settings/host-scope/__tests__/host-access-test-support";
import { useAuthStore } from "@/stores/auth/auth-store";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import {
  hasActiveMoveForHost,
  reconcileHostPlacement,
  useSettingsEnvironmentPickStore,
} from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { SettingsSaveSignInEndedError } from "@/lib/environment/settings-save-follow";

const ENVIRONMENT_ID = "env-a";
const OTHER_ENVIRONMENT_ID = "env-b";
const CURRENT_USER = "user-a";
const OTHER_USER = "user-b";
const hostBinding = vi.hoisted((): { value: unknown } => ({ value: null }));
const noteHostMembershipChanged = vi.hoisted(() =>
  vi.fn<(hostId: string) => void>(),
);
const toasts = vi.hoisted(() => ({ error: vi.fn() }));

const previewLocalFacts = vi.hoisted(
  (): {
    answer: () => { activeTurns: number | null; terminals: number | null };
  } => ({ answer: () => ({ activeTurns: null, terminals: null }) }),
);
const askedHostIds = vi.hoisted((): string[] => []);
const signInReadSubscriptions: Array<() => void> = [];

vi.mock("@/lib/host/local-admission-invalidation", () => ({
  noteHostMembershipChanged,
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) => {
    if (hostId === null) return requireTeamHostClient();
    askedHostIds.push(hostId);
    return requireViewingHostClient();
  },
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => hostBinding.value,
  useHostClient: () => requireTeamHostClient(),
}));
vi.mock("sonner", async (importOriginal) => ({
  ...(await importOriginal<typeof import("sonner")>()),
  toast: {
    error: toasts.error,
    success: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    message: vi.fn(),
    dismiss: vi.fn(),
  },
}));

const listTeamComputers =
  vi.fn<(environmentId: string) => Promise<TeamComputersResult>>();
const releaseTeamComputer =
  vi.fn<
    (
      hostId: string,
      environmentId: string,
    ) => Promise<TeamComputerReleaseResult>
  >();
const auth = {
  listTeamComputers,
  releaseTeamComputer,
} satisfies Pick<AuthService, "listTeamComputers" | "releaseTeamComputer">;
const directory = { refresh: vi.fn(() => Promise.resolve()) };

function computer(overrides: Partial<TeamComputer>): TeamComputer {
  return {
    hostId: "host-computer-a",
    environmentId: ENVIRONMENT_ID,
    hostName: "Studio",
    hostKind: "personal",
    sharingGeneration: 14,
    purgePending: false,
    ...overrides,
  };
}

function sourceFor(
  environmentId: string,
  effectiveRole: ConfigurationRole | null,
): ConfigurationSource {
  return {
    kind: "pool",
    configuration: "team",
    environmentId,
    roomId: `room-${environmentId}`,
    providerHandle: `handle-${environmentId}`,
    effectiveRole,
  };
}

function environment(
  environmentId: string,
  providerHandle: string | null,
): EnvironmentDescriptorV11 {
  return {
    environmentId,
    ownerKind: "organization",
    ownerId: `team-${environmentId}`,
    roomId: `room-${environmentId}`,
    label: "Acme",
    effectiveRole: "editor",
    kind: "team",
    hostCount: 2,
    providerHandle,
  };
}

function sectionTree(
  harness: TeamPageHarness,
  environmentId: string,
  effectiveRole: ConfigurationRole | null,
  runnerHost: IRunnerHost,
): ReactNode {
  return (
    <harness.Wrapper>
      <RunnerHostContext.Provider value={runnerHost}>
        <ConfigurationSourceContext.Provider
          value={sourceFor(environmentId, effectiveRole)}
        >
          <TeamComputersSection environmentId={environmentId} />
        </ConfigurationSourceContext.Provider>
      </RunnerHostContext.Provider>
    </harness.Wrapper>
  );
}

function mountSection(
  environmentId: string,
  effectiveRole: ConfigurationRole | null,
  providerHandle: string | null,
) {
  const environments = [
    environment(ENVIRONMENT_ID, providerHandle),
    environment(OTHER_ENVIRONMENT_ID, `handle-${OTHER_ENVIRONMENT_ID}`),
  ];
  const harness = mountTeamPage(sourceFor(environmentId, effectiveRole), {
    "environment.list": () => ({ environments }),
    "environment.previewLocalFacts": () => previewLocalFacts.answer(),
  });
  useAuthStore.setState({
    shareableTeams: environments.flatMap((row) =>
      row.providerHandle === null
        ? []
        : [{ teamId: row.ownerId, slug: row.providerHandle, avatarUrl: null }],
    ),
  });
  vi.spyOn(harness.auth, "listTeamComputers").mockImplementation(
    auth.listTeamComputers,
  );
  vi.spyOn(harness.auth, "releaseTeamComputer").mockImplementation(
    auth.releaseTeamComputer,
  );
  hostBinding.value = { auth: harness.auth, directory };
  const runnerHost = dashboardRunnerHost();
  const view = render(
    sectionTree(harness, environmentId, effectiveRole, runnerHost),
  );
  return { harness, view, runnerHost };
}

function setSignedInUser(userId: string): void {
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId, userName: userId, email: `${userId}@example.test` },
    contextMetadata: { userId, username: userId },
  });
}

async function openClaimDialog(user: UserEvent) {
  await user.click(screen.getByRole("button", { name: "Claim this computer" }));
  return screen.findByRole("dialog");
}

async function closeClaimWhilePending() {
  const pending = Promise.withResolvers<TeamComputerReleaseResult>();
  releaseTeamComputer.mockReturnValue(pending.promise);
  const { harness } = mountSection(
    ENVIRONMENT_ID,
    "editor",
    `handle-${ENVIRONMENT_ID}`,
  );
  const user = userEvent.setup();
  await screen.findByRole("button", { name: "Claim this computer" });
  const dialog = await openClaimDialog(user);
  await user.click(
    within(dialog).getByRole("button", { name: "Claim this computer" }),
  );
  await waitFor(() =>
    expect(
      within(dialog)
        .getByRole("button", { name: "Claim this computer" })
        .hasAttribute("disabled"),
    ).toBe(true),
  );
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  return { pending, harness };
}

beforeEach(() => {
  toasts.error.mockReset();
  hostBinding.value = { auth, directory };
  previewLocalFacts.answer = () => ({ activeTurns: null, terminals: null });
  askedHostIds.length = 0;
  listTeamComputers.mockReset();
  releaseTeamComputer.mockReset();
  noteHostMembershipChanged.mockReset();
  directory.refresh.mockClear();
  listTeamComputers.mockImplementation((environmentId) =>
    Promise.resolve({
      kind: "ok",
      hosts: [computer({ environmentId })],
    }),
  );
  releaseTeamComputer.mockResolvedValue({ kind: "ok" });
  setSignedInUser(CURRENT_USER);
  useSettingsHostScopeStore.getState().reset();
});

afterEach(() => {
  cleanup();
  for (const unsubscribe of signInReadSubscriptions.splice(0)) unsubscribe();
  resetTeamPageHarness();
  hostBinding.value = null;
  useAuthStore.setState({
    status: "signed-out",
    profile: null,
    contextMetadata: null,
    shareableTeams: [],
    subscriptionStatus: null,
  });
  useSettingsHostScopeStore.getState().reset();
});

describe("TeamComputersSection", () => {
  it("shows the translated list error and keeps Refresh available to retry it", async () => {
    const host = computer({ hostId: "host-after-refresh", hostName: "Ready" });
    listTeamComputers
      .mockResolvedValueOnce({ kind: "unauthorized" })
      .mockResolvedValueOnce({ kind: "ok", hosts: [host] });
    mountSection(ENVIRONMENT_ID, "editor", `handle-${ENVIRONMENT_ID}`);

    expect(
      await screen.findByText("Sign in again to manage this team's computers."),
    ).toBeTruthy();
    const refresh = screen.getByRole("button", { name: "Refresh" });
    await userEvent.setup().click(refresh);

    expect(await screen.findByText("Ready")).toBeTruthy();
    expect(listTeamComputers).toHaveBeenCalledTimes(2);
  });

  it("reads the team computer list again under the refreshed bearer", async () => {
    const environmentRow = environment(
      ENVIRONMENT_ID,
      `handle-${ENVIRONMENT_ID}`,
    );
    const harness = mountVerifiedTeamProvidersPage(
      sourceFor(ENVIRONMENT_ID, "editor"),
      {
        "environment.list": () => ({ environments: [environmentRow] }),
      },
      null,
    );
    await waitFor(() =>
      expect(harness.auth.currentAuthEra().identity).toBe("team-test-user"),
    );
    const fixture = createAuthenticatedUserFixture(undefined);
    const user = {
      ...fixture,
      user: { ...fixture.user, id: "team-test-user" },
      userSubscription: {
        ...fixture.userSubscription,
        userID: "team-test-user",
      },
    };
    const refreshBearer = (token: string): void =>
      harness.auth.applyExternalSession({
        status: "signed-in",
        token,
        profile: {
          userId: "team-test-user",
          userName: "Team Test User",
          email: "team-test@example.invalid",
          avatarUrl: null,
        },
        user,
      });
    act(() => refreshBearer("token-a"));
    hostBinding.value = { auth: harness.auth, directory };
    signInReadSubscriptions.push(
      subscribeSignInReadsReask({
        auth: harness.auth,
        queryClient: harness.queryClient,
      }),
    );

    const bearers: string[] = [];
    const baseFetch = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      let url: URL;
      if (typeof input === "string") url = new URL(input);
      else if (input instanceof URL) url = input;
      else url = new URL(input.url);
      if (url.pathname !== `/api/v3/environments/${ENVIRONMENT_ID}/hosts`)
        return baseFetch(input, init);
      const authorization = new Headers(init?.headers).get("authorization");
      bearers.push(authorization ?? "");
      return Promise.resolve(
        authorization === "Bearer token-a"
          ? new Response(null, { status: 401 })
          : new Response(
              JSON.stringify({
                hosts: [computer({ hostName: "Fresh computer" })],
              }),
              { status: 200, headers: { "Content-Type": "application/json" } },
            ),
      );
    });

    render(sectionTree(harness, ENVIRONMENT_ID, "editor", harness.runnerHost));

    expect(
      await screen.findByText("Sign in again to manage this team's computers."),
    ).toBeTruthy();
    act(() => refreshBearer("token-a2"));

    expect(await screen.findByText("Fresh computer")).toBeTruthy();
    const refreshedRead = bearers.indexOf("Bearer token-a2");
    expect(refreshedRead).toBeGreaterThan(0);
    expect(
      bearers
        .slice(0, refreshedRead)
        .every((bearer) => bearer === "Bearer token-a"),
    ).toBe(true);
    expect(
      bearers
        .slice(refreshedRead)
        .every((bearer) => bearer === "Bearer token-a2"),
    ).toBe(true);
  });

  it("binds attended and unattended installation to the selected environment and retires the dialog when access is lost", async () => {
    const { harness } = mountSection(ENVIRONMENT_ID, "owner", "acme");
    const mint = vi
      .spyOn(harness.auth, "mintTeamComputerInstallToken")
      .mockResolvedValue({
        kind: "ok",
        token: "one-time-value",
        environmentId: ENVIRONMENT_ID,
        expiresAt: Date.now() + 60000,
      });
    const { source } = taskMoveSchema.parse(JSON.parse(scopedBytes.move));
    const owner = { kind: "team" as const, teamId: "team-" + ENVIRONMENT_ID };
    const page: DirectoryPage = {
      nextCursor: null,
      owners: [
        {
          owner,
          directoryRevision: source.directoryRevision,
          total: 2,
          seatId: "seat",
          capabilities: [],
        },
      ],
      authorized: [
        {
          ...source,
          environmentId: ENVIRONMENT_ID,
          owner,
          name: "Production",
          audience: "chosen",
          role: "editor",
          isDefault: false,
          orderKey: "2",
          capabilities: ["read", "useComputer", "installComputer"],
        },
      ],
    };
    const metadata = {
      userId: CURRENT_USER,
      username: CURRENT_USER,
      scopedMethods: new Map([["scoped.host.install", { major: 1, minor: 0 }]]),
    };
    act(() =>
      useAuthStore.setState({
        contextMetadata: { ...metadata, directory: page },
      }),
    );
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "Add a computer" }),
    );
    expect(screen.getByTestId("team-computers-add-command").textContent).toBe(
      "traycer host install --environment env-a",
    );
    expect(screen.queryByText(/Already installed/)).toBeNull();
    await user.click(
      screen.getByRole("button", { name: "Create install token" }),
    );
    await screen.findByText("one-time-value");
    expect(mint).toHaveBeenCalledWith(ENVIRONMENT_ID);
    expect(
      screen.getByText(
        "traycer host install --team 'env-a' < install-token.txt",
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Get-Content install-token.txt | traycer host install --team 'env-a'",
      ),
    ).toBeTruthy();
    act(() =>
      useAuthStore.setState({
        contextMetadata: {
          ...metadata,
          directory: {
            ...page,
            authorized: [
              { ...page.authorized[0], capabilities: ["read", "useComputer"] },
            ],
          },
        },
      }),
    );
    expect(screen.queryByText("one-time-value")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add a computer" })).toBeNull();
  });

  it("prints install and use commands with the team's provider handle", async () => {
    mountSection(ENVIRONMENT_ID, "owner", `handle-${ENVIRONMENT_ID}`);
    const user = userEvent.setup();

    await user.click(
      await screen.findByRole("button", { name: "Add a computer" }),
    );

    expect(screen.getByTestId("team-computers-add-command").textContent).toBe(
      "traycer host install --team handle-env-a",
    );
    expect(screen.getByText(/Already installed\? Run/).textContent).toContain(
      "traycer host use handle-env-a",
    );
  });

  it("does not offer a command when the team has no provider handle", async () => {
    mountSection(ENVIRONMENT_ID, "owner", null);

    await waitFor(() =>
      expect(listTeamComputers).toHaveBeenCalledWith(ENVIRONMENT_ID),
    );
    expect(screen.queryByRole("button", { name: "Add a computer" })).toBeNull();
  });

  it("refreshes a successful empty list after an external enrollment", async () => {
    const hostName = "New computer";
    const enrolled = computer({
      hostId: "host-new-computer",
      hostName,
      sharingGeneration: 42,
    });
    const refreshed = Promise.withResolvers<TeamComputersResult>();
    listTeamComputers
      .mockResolvedValue({ kind: "ok", hosts: [enrolled] })
      .mockResolvedValueOnce({ kind: "ok", hosts: [] })
      .mockReturnValueOnce(refreshed.promise);
    mountSection(ENVIRONMENT_ID, "editor", `handle-${ENVIRONMENT_ID}`);
    const user = userEvent.setup();

    expect(await screen.findByText("This team has no computers.")).toBeTruthy();
    const refresh = screen.getByRole("button", { name: "Refresh" });
    await user.click(refresh);
    await waitFor(() => expect(refresh.hasAttribute("disabled")).toBe(true));
    expect(
      within(refresh).getByTestId("team-computers-refresh-progress"),
    ).toBeTruthy();
    await act(async () => {
      refreshed.resolve({ kind: "ok", hosts: [enrolled] });
      await refreshed.promise;
    });

    const row = await screen.findByRole("listitem");
    expect(within(row).getByText(hostName)).toBeTruthy();
  });

  it("leaves an unresolved move intact when a claim is rejected", async () => {
    const { harness } = mountSection(
      ENVIRONMENT_ID,
      "editor",
      `handle-${ENVIRONMENT_ID}`,
    );
    const cloud = fakeEnvironmentCloud((req) =>
      req.method === "GET"
        ? { status: 200, body: { personalAt: 7 } }
        : { status: 409, body: null },
    );
    vi.spyOn(harness.auth, "environmentCloud").mockReturnValue(cloud.cloud);
    const user = userEvent.setup();
    await screen.findByRole("button", { name: "Claim this computer" });
    const dialog = await openClaimDialog(user);
    await within(dialog).findByRole("radio", {
      name: /^Personal/,
      checked: true,
    });
    const hostId = "host-computer-a";
    const picks = useSettingsEnvironmentPickStore.getState();
    const act = picks.tryStartMove(hostId, CURRENT_USER);
    if (act === null) throw new Error("Expected the first move to start");
    try {
      await user.click(
        within(dialog).getByRole("button", { name: "Claim this computer" }),
      );
      await within(dialog).findByRole("alert");
      expect(
        hasActiveMoveForHost(
          useSettingsEnvironmentPickStore.getState(),
          hostId,
          CURRENT_USER,
        ),
      ).toBe(true);
    } finally {
      picks.finishMoveAttempt(hostId, act);
    }
  });

  it("offers Personal by default and claims only the generation on offer", async () => {
    const { harness } = mountSection(
      ENVIRONMENT_ID,
      "editor",
      `handle-${ENVIRONMENT_ID}`,
    );
    const offer = Promise.withResolvers<void>();
    const cloud = fakeEnvironmentCloud(async (req) => {
      if (req.method === "GET") {
        await offer.promise;
        return { status: 200, body: { personalAt: 7 } };
      }
      return { status: 204, body: null };
    });
    vi.spyOn(harness.auth, "environmentCloud").mockReturnValue(cloud.cloud);
    const user = userEvent.setup();
    await screen.findByRole("button", { name: "Claim this computer" });
    const dialog = await openClaimDialog(user);
    const confirm = within(dialog).getByRole("button", {
      name: "Claim this computer",
    });
    expect(confirm.hasAttribute("disabled")).toBe(true);
    expect(
      within(confirm).getByTestId("team-computer-claim-progress"),
    ).toBeTruthy();
    offer.resolve();
    expect(
      await within(dialog).findByRole("radio", {
        name: /^Personal/,
        checked: true,
      }),
    ).toBeTruthy();
    expect(confirm.hasAttribute("disabled")).toBe(false);
    expect(
      within(confirm).queryByTestId("team-computer-claim-progress"),
    ).toBeNull();
    await user.click(within(dialog).getByRole("radio", { name: /^Local/ }));
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    const reopened = await openClaimDialog(user);
    await within(reopened).findByRole("radio", {
      name: /^Personal/,
      checked: true,
    });
    await user.click(
      within(reopened).getByRole("button", { name: "Claim this computer" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(cloud.requests.filter((req) => req.method === "POST")).toMatchObject(
      [
        {
          url: "https://authn.test/api/v3/hosts/host-computer-a/team-release",
          body: { environmentId: ENVIRONMENT_ID, personalAt: 7 },
        },
      ],
    );
    expect(releaseTeamComputer).not.toHaveBeenCalled();
    const picks = useSettingsEnvironmentPickStore.getState();
    const owner = { act: picks.acts, hostId: "host-computer-a" };
    expect(
      reconcileHostPlacement(
        owner,
        { kind: "team", environmentId: ENVIRONMENT_ID },
        environmentStatusFixture({ sharingGeneration: 7 }),
        () => true,
      ),
    ).toBe(false);
    expect(
      reconcileHostPlacement(
        owner,
        { kind: "local", hostId: owner.hostId, hostName: "Studio" },
        environmentStatusFixture({ sharingGeneration: 8 }),
        undefined,
      ),
    ).toBe(false);
    expect(
      reconcileHostPlacement(
        owner,
        { kind: "personal" },
        environmentStatusFixture({ sharingGeneration: 9 }),
        () => true,
      ),
    ).toBe(true);
  });

  it("lets a team member claim a computer after confirming", async () => {
    const pending = Promise.withResolvers<TeamComputerReleaseResult>();
    releaseTeamComputer.mockReturnValue(pending.promise);
    mountSection(ENVIRONMENT_ID, "editor", `handle-${ENVIRONMENT_ID}`);
    const user = userEvent.setup();

    expect(
      await screen.findByRole("button", {
        name: "Claim this computer",
      }),
    ).toBeTruthy();
    const dialog = await openClaimDialog(user);
    expect(screen.getByRole("heading", { name: "Claim Studio?" })).toBeTruthy();
    expect(
      screen.getByText(
        "This computer will become yours. The team will lose access to it.",
      ),
    ).toBeTruthy();
    expect(releaseTeamComputer).not.toHaveBeenCalled();

    await user.click(
      within(dialog).getByRole("button", { name: "Claim this computer" }),
    );

    const confirm = screen.getByRole("button", { name: "Claim this computer" });
    await waitFor(() => expect(confirm.hasAttribute("disabled")).toBe(true));
    expect(
      confirm.querySelector('[data-testid="team-computer-claim-progress"]'),
    ).not.toBeNull();
    await act(async () => {
      pending.resolve({ kind: "ok" });
      await pending.promise;
    });
    await waitFor(() =>
      expect(noteHostMembershipChanged).toHaveBeenCalledWith("host-computer-a"),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await waitFor(() =>
      expect(releaseTeamComputer).toHaveBeenCalledWith(
        "host-computer-a",
        ENVIRONMENT_ID,
      ),
    );
    expect(noteHostMembershipChanged).toHaveBeenCalledTimes(1);
  });

  it("closes a pending claim on Escape and lets the claim finish", async () => {
    const { pending } = await closeClaimWhilePending();

    expect(releaseTeamComputer).toHaveBeenCalledOnce();
    await act(async () => {
      pending.resolve({ kind: "ok" });
      await pending.promise;
    });
    await waitFor(() =>
      expect(noteHostMembershipChanged).toHaveBeenCalledWith("host-computer-a"),
    );
    expect(noteHostMembershipChanged).toHaveBeenCalledOnce();
  });

  it("toasts a claim failure answered after its dialog closes", async () => {
    const { pending } = await closeClaimWhilePending();

    await act(async () => {
      pending.reject(new Error("The claim request failed."));
      await pending.promise.catch(() => undefined);
    });

    await waitFor(() =>
      expect(toasts.error).toHaveBeenCalledWith("The claim request failed."),
    );
    expect(toasts.error).toHaveBeenCalledOnce();
    expect(noteHostMembershipChanged).not.toHaveBeenCalled();
  });

  it("does not toast an ended claim after its dialog closes", async () => {
    const { pending, harness } = await closeClaimWhilePending();
    const error = new SettingsSaveSignInEndedError(
      "teamComputer.claim",
      { shows: () => false, hold: () => undefined },
      null,
      null,
    );
    await act(async () => {
      pending.reject(error);
      await pending.promise.catch(() => undefined);
    });
    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
    expect(toasts.error).not.toHaveBeenCalled();
  });

  it.each([
    ["answers no count", () => ({ activeTurns: null, terminals: null })],
    [
      "fails the read",
      () => {
        throw new Error("The computer did not answer.");
      },
    ],
  ] as const)(
    "says running chats will stop when the computer %s",
    async (_case, answer) => {
      previewLocalFacts.answer = answer;
      const { harness } = mountSection(
        ENVIRONMENT_ID,
        "editor",
        `handle-${ENVIRONMENT_ID}`,
      );
      const user = userEvent.setup();
      await screen.findByRole("button", { name: "Claim this computer" });

      const dialog = await openClaimDialog(user);

      await waitFor(() =>
        expect(harness.paramsOf("environment.previewLocalFacts")).toEqual([
          { environmentId: ENVIRONMENT_ID, subject: { kind: "computer" } },
        ]),
      );
      expect(askedHostIds).toContain("host-computer-a");
      expect(
        within(dialog).getByText("Running agents will stop."),
      ).toBeTruthy();
      expect(within(dialog).queryByText(/running and will stop/)).toBeNull();
    },
  );

  it.each([
    [3, "3 agents are running and will stop."],
    [1, "1 agent is running and will stop."],
  ] as const)(
    "says how many chats will stop when the computer counts %i",
    async (activeTurns, line) => {
      previewLocalFacts.answer = () => ({ activeTurns, terminals: 0 });
      mountSection(ENVIRONMENT_ID, "editor", `handle-${ENVIRONMENT_ID}`);
      const user = userEvent.setup();
      await screen.findByRole("button", { name: "Claim this computer" });

      const dialog = await openClaimDialog(user);

      expect(await within(dialog).findByText(line)).toBeTruthy();
      expect(
        within(dialog).queryByText("Running agents will stop."),
      ).toBeNull();
    },
  );

  it("draws no running-chats line when the computer has none running", async () => {
    previewLocalFacts.answer = () => ({ activeTurns: 0, terminals: 0 });
    const { harness } = mountSection(
      ENVIRONMENT_ID,
      "editor",
      `handle-${ENVIRONMENT_ID}`,
    );
    const user = userEvent.setup();
    await screen.findByRole("button", { name: "Claim this computer" });

    const dialog = await openClaimDialog(user);

    await waitFor(() =>
      expect(
        within(dialog).queryByText("Running agents will stop."),
      ).toBeNull(),
    );
    expect(harness.paramsOf("environment.previewLocalFacts")).toHaveLength(1);
    expect(
      within(dialog).getByText(
        "This computer will become yours. The team will lose access to it.",
      ),
    ).toBeTruthy();
    expect(within(dialog).queryByText(/running and will stop/)).toBeNull();
  });

  it("says running chats will stop when a read after a count of none fails", async () => {
    previewLocalFacts.answer = () => ({ activeTurns: 0, terminals: 0 });
    const { harness } = mountSection(
      ENVIRONMENT_ID,
      "editor",
      `handle-${ENVIRONMENT_ID}`,
    );
    const user = userEvent.setup();
    await screen.findByRole("button", { name: "Claim this computer" });
    const dialog = await openClaimDialog(user);
    await waitFor(() =>
      expect(harness.paramsOf("environment.previewLocalFacts")).toHaveLength(1),
    );
    expect(within(dialog).queryByText("Running agents will stop.")).toBeNull();

    previewLocalFacts.answer = () => {
      throw new Error("The computer did not answer.");
    };
    await harness.queryClient.invalidateQueries();

    expect(harness.paramsOf("environment.previewLocalFacts")).toHaveLength(2);
    expect(
      await within(dialog).findByText("Running agents will stop."),
    ).toBeTruthy();
  });

  it.each([
    ["a Viewer", "viewer"],
    ["a role not known", null],
  ] as const)(
    "offers %s no Claim and no Add a computer",
    async (_who, role) => {
      mountSection(ENVIRONMENT_ID, role, `handle-${ENVIRONMENT_ID}`);

      await screen.findByText("Studio");
      expect(
        screen.queryByRole("button", { name: "Claim this computer" }),
      ).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Add a computer" }),
      ).toBeNull();
      expect(
        screen
          .getByRole("button", { name: "Refresh" })
          .hasAttribute("disabled"),
      ).toBe(false);
    },
  );

  it("shows a fixed error when claiming a computer fails", async () => {
    releaseTeamComputer.mockResolvedValue({ kind: "network-error" });
    mountSection(ENVIRONMENT_ID, "editor", `handle-${ENVIRONMENT_ID}`);
    const user = userEvent.setup();

    await screen.findByRole("button", { name: "Claim this computer" });
    const dialog = await openClaimDialog(user);
    await user.click(
      within(dialog).getByRole("button", { name: "Claim this computer" }),
    );

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      "Could not claim this computer. Refresh the list to check what changed.",
    );
    expect(releaseTeamComputer).toHaveBeenCalledWith(
      "host-computer-a",
      ENVIRONMENT_ID,
    );
    expect(noteHostMembershipChanged).not.toHaveBeenCalled();
  });

  it("clears claim confirmation when the signed-in account changes", async () => {
    mountSection(ENVIRONMENT_ID, "editor", `handle-${ENVIRONMENT_ID}`);
    const user = userEvent.setup();
    await screen.findByRole("button", { name: "Claim this computer" });
    await openClaimDialog(user);

    act(() => setSignedInUser(OTHER_USER));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("clears claim confirmation when the selected environment changes", async () => {
    const { harness, view, runnerHost } = mountSection(
      ENVIRONMENT_ID,
      "editor",
      `handle-${ENVIRONMENT_ID}`,
    );
    const user = userEvent.setup();
    await screen.findByRole("button", { name: "Claim this computer" });
    await openClaimDialog(user);

    view.rerender(
      sectionTree(harness, OTHER_ENVIRONMENT_ID, "editor", runnerHost),
    );

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() =>
      expect(listTeamComputers).toHaveBeenCalledWith(OTHER_ENVIRONMENT_ID),
    );
  });
});
