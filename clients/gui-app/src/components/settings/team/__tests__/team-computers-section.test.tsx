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
import { sandboxQueryKeys } from "@/lib/query-keys";
import type {
  SandboxListFetchResult,
  SandboxOwnershipFetchResult,
  SandboxOwnershipStep,
} from "@traycer-clients/shared/host-client/sandbox-control";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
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
import { dashboardRunnerHost } from "@/components/settings/host-scope/__tests__/host-access-test-support";
import { useAuthStore } from "@/stores/auth/auth-store";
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
const listSandboxes = vi.fn<() => Promise<SandboxListFetchResult>>();
const runSandboxOwnership =
  vi.fn<(step: SandboxOwnershipStep) => Promise<SandboxOwnershipFetchResult>>();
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
  vi.spyOn(harness.auth, "listSandboxes").mockImplementation(listSandboxes);
  vi.spyOn(harness.auth, "runSandboxOwnership").mockImplementation(
    runSandboxOwnership,
  );
  // The press's sign-in is the account the store holds, so `setSignedInUser`
  // ends it as a sign-in elsewhere does.
  vi.spyOn(harness.auth, "chosenSignIn").mockImplementation(() => ({
    identityGeneration: 0,
    accountGeneration: 0,
    sessionFamily: null,
    userId: useAuthStore.getState().contextMetadata?.userId ?? null,
  }));
  vi.spyOn(harness.auth, "signInCurrent").mockImplementation(
    (chosen) =>
      chosen.userId ===
      (useAuthStore.getState().contextMetadata?.userId ?? null),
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

/** A claim pressed, then its dialog closed by Escape while the claim is out. */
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
  listSandboxes.mockReset();
  runSandboxOwnership.mockReset();
  listSandboxes.mockResolvedValue({ kind: "ok", response: { sandboxes: [] } });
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

describe("TeamComputersSection: a team's sandboxes", () => {
  const SANDBOX_HOST_ID = "host-team-sandbox";
  const SANDBOX_GENERATION = 31;
  /** The sandbox's own id, which the server's routes take: not its host's. */
  const SANDBOX_ID = "sbx_team_1";
  const NOT_CLAIMED =
    "Could not claim this computer. Refresh the list to check what changed.";

  function teamSandbox(): TeamComputer {
    return computer({
      hostId: SANDBOX_HOST_ID,
      hostName: "Build box",
      hostKind: "sandbox",
      sharingGeneration: SANDBOX_GENERATION,
    });
  }

  function listsSandbox(offer: "take-back" | null): void {
    // A personal computer beside it gives the list a row to wait for.
    listTeamComputers.mockResolvedValue({
      kind: "ok",
      hosts: [computer({}), teamSandbox()],
    });
    listSandboxes.mockResolvedValue({
      kind: "ok",
      response: {
        sandboxes: [
          sandboxSummaryFixture({
            id: SANDBOX_ID,
            hostId: SANDBOX_HOST_ID,
            ...(offer === null ? {} : { ownerChange: { offer } }),
          }),
        ],
      },
    });
  }

  it("lets an Admin take back a sandbox the list offers, with the row's generation", async () => {
    listsSandbox("take-back");
    runSandboxOwnership.mockResolvedValue({ kind: "ok", outcome: "done" });
    mountSection(ENVIRONMENT_ID, "admin", `handle-${ENVIRONMENT_ID}`);
    const user = userEvent.setup();

    const row = (await screen.findByText("Build box")).closest("li");
    if (row === null) throw new Error("The sandbox row is missing");
    await user.click(
      within(row).getByRole("button", { name: "Claim this computer" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(runSandboxOwnership).not.toHaveBeenCalled();
    await user.click(
      within(dialog).getByRole("button", { name: "Claim this computer" }),
    );

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(runSandboxOwnership.mock.calls.map(([step]) => step)).toEqual([
      {
        kind: "preview",
        sandboxId: SANDBOX_ID,
        request: {
          direction: "take-back",
          observedSharingGeneration: SANDBOX_GENERATION,
        },
      },
      {
        kind: "confirm",
        sandboxId: SANDBOX_ID,
        request: {
          direction: "take-back",
          observedSharingGeneration: SANDBOX_GENERATION,
        },
      },
    ]);
    expect(releaseTeamComputer).not.toHaveBeenCalled();
  });

  it("shows no row for a sandbox the server holds for an owner change", async () => {
    listTeamComputers.mockResolvedValue({
      kind: "ok",
      hosts: [computer({}), teamSandbox()],
    });
    listSandboxes.mockResolvedValue({
      kind: "ok",
      response: {
        sandboxes: [
          sandboxSummaryFixture({
            id: SANDBOX_ID,
            hostId: SANDBOX_HOST_ID,
            state: "stopped",
            ownerChangeHeld: true,
          }),
        ],
      },
    });
    mountSection(ENVIRONMENT_ID, "admin", `handle-${ENVIRONMENT_ID}`);

    await screen.findByText("Studio");
    await waitFor(() => expect(listSandboxes).toHaveBeenCalled());
    expect(screen.queryByText("Build box")).toBeNull();
  });

  it("does not show a Viewer a sandbox row", async () => {
    listsSandbox("take-back");
    mountSection(ENVIRONMENT_ID, "viewer", `handle-${ENVIRONMENT_ID}`);

    await screen.findByText("Studio");
    expect(screen.queryByText("Build box")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Claim this computer" }),
    ).toBeNull();
  });

  it("shows no row where the list does not offer a take back, such as a suspended sandbox", async () => {
    listsSandbox(null);
    mountSection(ENVIRONMENT_ID, "admin", `handle-${ENVIRONMENT_ID}`);

    await screen.findByText("Studio");
    await waitFor(() => expect(listSandboxes).toHaveBeenCalled());
    expect(screen.queryByText("Build box")).toBeNull();
  });

  it("keeps the dialog and finishes its change when the list drops the offer while the confirm is pending", async () => {
    listsSandbox("take-back");
    const confirm = Promise.withResolvers<SandboxOwnershipFetchResult>();
    runSandboxOwnership.mockImplementation((step) =>
      step.kind === "preview"
        ? Promise.resolve({ kind: "ok", outcome: "available" })
        : confirm.promise,
    );
    const { harness } = mountSection(
      ENVIRONMENT_ID,
      "admin",
      `handle-${ENVIRONMENT_ID}`,
    );
    const user = userEvent.setup();

    const row = (await screen.findByText("Build box")).closest("li");
    if (row === null) throw new Error("The sandbox row is missing");
    await user.click(
      within(row).getByRole("button", { name: "Claim this computer" }),
    );
    const dialog = await screen.findByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", { name: "Claim this computer" }),
    );
    await waitFor(() =>
      expect(runSandboxOwnership.mock.calls.map(([step]) => step.kind)).toEqual(
        ["preview", "confirm"],
      ),
    );

    // The server is moving the row: its list no longer offers the take back.
    const reads = listSandboxes.mock.calls.length;
    listsSandbox(null);
    await act(async () => {
      await harness.queryClient.refetchQueries({
        queryKey: sandboxQueryKeys.listAll(),
      });
    });
    expect(listSandboxes.mock.calls.length).toBeGreaterThan(reads);
    expect(screen.getByRole("dialog")).toBe(dialog);

    await act(async () => {
      confirm.resolve({ kind: "ok", outcome: "done" });
      await confirm.promise;
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      runSandboxOwnership.mock.calls.map(([step]) => step.sandboxId),
    ).toEqual([SANDBOX_ID, SANDBOX_ID]);
  });

  it("says nothing changed when the server refuses with owner_change_unavailable", async () => {
    listsSandbox("take-back");
    runSandboxOwnership.mockResolvedValue({
      kind: "refused",
      status: 409,
      code: "owner_change_unavailable",
      reason: null,
      shortfallMc: null,
      newRateMcPerHour: null,
      currentAwakeBurnMcPerHour: null,
      message: null,
    });
    mountSection(ENVIRONMENT_ID, "admin", `handle-${ENVIRONMENT_ID}`);
    const user = userEvent.setup();

    const row = (await screen.findByText("Build box")).closest("li");
    if (row === null) throw new Error("The sandbox row is missing");
    await user.click(
      within(row).getByRole("button", { name: "Claim this computer" }),
    );
    const dialog = await screen.findByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", { name: "Claim this computer" }),
    );

    expect(await within(dialog).findByText(NOT_CLAIMED)).toBeTruthy();
    expect(screen.getByRole("dialog")).toBe(dialog);
  });

  it("toasts a take back's refusal answered after its dialog closes", async () => {
    listsSandbox("take-back");
    const confirm = Promise.withResolvers<SandboxOwnershipFetchResult>();
    runSandboxOwnership.mockImplementation((step) =>
      step.kind === "preview"
        ? Promise.resolve({ kind: "ok", outcome: "available" })
        : confirm.promise,
    );
    mountSection(ENVIRONMENT_ID, "admin", `handle-${ENVIRONMENT_ID}`);
    const user = userEvent.setup();

    const row = (await screen.findByText("Build box")).closest("li");
    if (row === null) throw new Error("The sandbox row is missing");
    await user.click(
      within(row).getByRole("button", { name: "Claim this computer" }),
    );
    const dialog = await screen.findByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", { name: "Claim this computer" }),
    );
    await waitFor(() =>
      expect(runSandboxOwnership.mock.calls.map(([step]) => step.kind)).toEqual(
        ["preview", "confirm"],
      ),
    );
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(toasts.error).not.toHaveBeenCalled();

    await act(async () => {
      confirm.resolve({
        kind: "refused",
        status: 409,
        code: "owner_change_unavailable",
        reason: null,
        shortfallMc: null,
        newRateMcPerHour: null,
        currentAwakeBurnMcPerHour: null,
        message: null,
      });
      await confirm.promise;
    });
    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith(NOT_CLAIMED));
    expect(toasts.error).toHaveBeenCalledOnce();
  });

  async function claimSandbox(user: UserEvent): Promise<HTMLElement> {
    const row = (await screen.findByText("Build box")).closest("li");
    if (row === null) throw new Error("The sandbox row is missing");
    await user.click(
      within(row).getByRole("button", { name: "Claim this computer" }),
    );
    const dialog = await screen.findByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", { name: "Claim this computer" }),
    );
    return dialog;
  }

  const SIGN_IN_ENDED = "The sign-in ended before the save was sent";

  it("sends no further confirm and toasts no ended-save line once another user signs in", async () => {
    listsSandbox("take-back");
    let confirms = 0;
    runSandboxOwnership.mockImplementation((step) => {
      if (step.kind === "preview")
        return Promise.resolve({ kind: "ok", outcome: "available" });
      confirms += 1;
      return Promise.resolve({ kind: "ok", outcome: "pending" });
    });
    mountSection(ENVIRONMENT_ID, "admin", `handle-${ENVIRONMENT_ID}`);
    const user = userEvent.setup();
    vi.useFakeTimers({ toFake: ["setTimeout"], shouldAdvanceTime: true });
    try {
      await claimSandbox(user);
      await waitFor(() => expect(confirms).toBe(1));

      act(() => setSignedInUser(OTHER_USER));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10 * 2_000);
      });
    } finally {
      vi.useRealTimers();
    }
    expect(confirms).toBe(1);
    expect(
      toasts.error.mock.calls.filter(([text]) =>
        String(text).includes(SIGN_IN_ENDED),
      ),
    ).toEqual([]);
  });

  it("says the claim's own words, never the ended-save line, where the account's dialog is still open when its sign-in ends", async () => {
    listsSandbox("take-back");
    runSandboxOwnership.mockImplementation((step) =>
      Promise.resolve({
        kind: "ok",
        outcome: step.kind === "preview" ? "available" : "pending",
      }),
    );
    const { harness } = mountSection(
      ENVIRONMENT_ID,
      "admin",
      `handle-${ENVIRONMENT_ID}`,
    );
    const user = userEvent.setup();
    vi.useFakeTimers({ toFake: ["setTimeout"], shouldAdvanceTime: true });
    let dialog: HTMLElement;
    try {
      dialog = await claimSandbox(user);
      await waitFor(() => expect(runSandboxOwnership).toHaveBeenCalledTimes(2));
      // The same account's sign-in ends: its page is open, so its notice shows.
      vi.spyOn(harness.auth, "signInCurrent").mockReturnValue(false);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10 * 2_000);
      });
    } finally {
      vi.useRealTimers();
    }
    expect(
      await within(dialog).findByText("Couldn't claim this computer."),
    ).toBeTruthy();
    expect(screen.queryByText(SIGN_IN_ENDED)).toBeNull();
    expect(runSandboxOwnership).toHaveBeenCalledTimes(2);
  });

  it("holds every row's Claim while a take back runs after its dialog closed, and frees them when it is done", async () => {
    listsSandbox("take-back");
    const confirm = Promise.withResolvers<SandboxOwnershipFetchResult>();
    runSandboxOwnership.mockImplementation((step) =>
      step.kind === "preview"
        ? Promise.resolve({ kind: "ok", outcome: "available" })
        : confirm.promise,
    );
    mountSection(ENVIRONMENT_ID, "admin", `handle-${ENVIRONMENT_ID}`);
    const user = userEvent.setup();
    await claimSandbox(user);
    await waitFor(() => expect(runSandboxOwnership).toHaveBeenCalledTimes(2));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    const claims = (): HTMLElement[] =>
      screen.getAllByRole("button", { name: "Claim this computer" });
    expect(claims()).toHaveLength(2);
    for (const button of claims())
      expect(button.hasAttribute("disabled")).toBe(true);

    await act(async () => {
      confirm.resolve({ kind: "ok", outcome: "done" });
      await confirm.promise;
    });
    await waitFor(() => {
      for (const button of claims())
        expect(button.hasAttribute("disabled")).toBe(false);
    });
  });

  it("ends a take back at a confirm it cannot read, after one confirm, saying it was not claimed", async () => {
    listsSandbox("take-back");
    runSandboxOwnership.mockImplementation((step) =>
      Promise.resolve(
        step.kind === "preview"
          ? { kind: "ok", outcome: "available" }
          : { kind: "unreadable" },
      ),
    );
    mountSection(ENVIRONMENT_ID, "admin", `handle-${ENVIRONMENT_ID}`);
    const user = userEvent.setup();
    const dialog = await claimSandbox(user);

    expect(await within(dialog).findByText(NOT_CLAIMED)).toBeTruthy();
    expect(runSandboxOwnership.mock.calls.map(([step]) => step.kind)).toEqual([
      "preview",
      "confirm",
    ]);
  });
});
