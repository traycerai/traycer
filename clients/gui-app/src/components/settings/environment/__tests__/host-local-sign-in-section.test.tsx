import "./team-provider-profiles-test-support";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type {
  ProviderAuth,
  ProviderCliState,
  ProviderProfile,
  ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import {
  canEditSource,
  type ConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import { EnvironmentProviderSource } from "@/components/settings/environment/environment-provider-source";
import { HostProvidersTab } from "@/components/settings/hosts/tabs/host-providers-tab";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsScopeStore } from "@/stores/settings/settings-scope-store";
import { jsonEnvironmentAnswer } from "../../../../../__tests__/create-fake-runner-host";
import {
  admitCurrentUserToTeamWindow,
  configurationItem,
  mountTeamPageThroughBoundary,
  mountVerifiedTeamProvidersPage,
  personalPoolSource,
  poolSource,
  registerBorrowableRemoteSession,
  teamAwaitLoginSignInRequestAnswer,
  teamLoginStartedAnswer,
  teamProfileRecordHttpBoundary,
  teamProfileRecordsBody,
  type TeamBoundaryPageHarness,
  type TeamPageHarness,
  type TeamPageRole,
} from "./team-configuration-test-support";
import {
  negotiateMethods,
  negotiateMethodsOn,
  reachableHost,
} from "./mcp-skills-test-support";
import {
  claudeLoginProviderRow,
  handlers,
  teamProviderProfile,
} from "./team-providers-test-support";

type ProviderRow = ProvidersListResponse["providers"][number];
type PoolSource = Extract<ConfigurationSource, { kind: "pool" }>;

const SWITCH = "Allow agents to use the local sign-in on Mac mini";
const METHODS = {
  "providers.list": { major: 10, minor: 20 },
  "providers.setProfileEnabled": { major: 1, minor: 1 },
  "providers.startLogin": { major: 1, minor: 5 },
  "providers.awaitLogin": { major: 2, minor: 5 },
  "host.getRateLimitUsage": { major: 6, minor: 1 },
} as const;

/** The window's own computer, which the page with a changing role runs on. */
const WINDOW_HOST = { ...reachableHost, hostId: mockLocalHostEntry.hostId };

function localProfile(
  email: string | null,
  auth: Partial<ProviderAuth>,
): ProviderProfile {
  const row = teamProviderProfile({
    profileId: "ambient",
    label: email ?? "Local sign-in",
    authStatus: "authenticated",
    personNotice: null,
    apiKeyConfigured: false,
  });
  return {
    ...row,
    kind: "ambient",
    auth: { ...row.auth, ...auth },
    identity: email === null ? null : { email, tier: "Max", accountUuid: null },
  };
}

/** A profile this computer holds, which is what lets its own sign-in go Off. */
const heldProfile: ProviderProfile = {
  ...teamProviderProfile({
    profileId: "work",
    label: "Work",
    authStatus: "authenticated",
    personNotice: null,
    apiKeyConfigured: false,
  }),
  recordVersion: 1,
};

function claude(row: Partial<ProviderRow>): ProviderRow {
  return { ...claudeLoginProviderRow(), ...row };
}

const signedIn = claude({
  localSignIn: { status: "signed-in", needsSignIn: false },
  profiles: [localProfile("dev@example.com", {})],
});

const signedOut = claude({
  loginCapability: {
    oauthArgs: [],
    token: null,
    codePaste: null,
    terminalLogin: null,
    remoteSafe: {},
    selfOpensBrowser: null,
  } satisfies ProviderCliState["loginCapability"],
  localSignIn: { status: "signed-out", needsSignIn: true },
});

function pool(source: ConfigurationSource): PoolSource {
  if (source.kind !== "pool") throw new Error("expected a pool source");
  return source;
}

const teamViewer = () => poolSource("viewer");
const teamEditor = () => poolSource("editor");

/** A connected computer of `source`'s environment that reports `row` for Claude Code. */
async function mountComputer(
  source: PoolSource,
  row: ProviderRow,
  overrides: Parameters<typeof mountVerifiedTeamProvidersPage>[1],
): Promise<TeamPageHarness> {
  const harness = mountVerifiedTeamProvidersPage(
    source,
    {
      ...handlers(() => [
        configurationItem({
          kind: "provider_enabled",
          key: "claude",
          value: { enabled: true },
          revision: 1,
        }),
      ]),
      "environment.host.list": () => ({ hosts: [reachableHost] }),
      "providers.list": () => ({
        providers: [row],
        native: null,
        offersSignIns: true,
      }),
      "providers.setProfileEnabled": () => ({
        profileId: "ambient",
        enabled: false,
      }),
      "host.getRateLimitUsage": () => ({
        totalTokens: 0,
        remainingTokens: 0,
        providerRateLimits: {
          provider: "claude-code" as const,
          available: true as const,
          subscriptionType: "max",
          fiveHour: null,
          sevenDay: {
            usedPercent: 42,
            resetsAt: null,
            durationMinutes: 10_080,
          },
          sevenDayOpus: null,
          sevenDaySonnet: null,
          modelScoped: [],
          extraUsage: null,
        },
      }),
      "providers.startLogin": () => teamLoginStartedAnswer(),
      "providers.awaitLogin": () => teamAwaitLoginSignInRequestAnswer(),
      ...overrides,
    },
    METHODS,
  );
  harness.cloudResponses.set(
    `GET /api/v3/environments/${source.environmentId}/host-overrides`,
    () => jsonEnvironmentAnswer({ overrides: [] }),
  );
  negotiateMethods(METHODS);
  negotiateMethodsOn(reachableHost.hostId, METHODS);
  registerBorrowableRemoteSession(reachableHost.hostId);
  await waitFor(() => {
    expect(useAuthStore.getState().contextMetadata?.userId).toBe(
      "team-test-user",
    );
  });
  admitCurrentUserToTeamWindow();
  return harness;
}

async function openSection(
  source: ConfigurationSource,
  row: ProviderRow,
): Promise<TeamPageHarness> {
  const harness = await mountComputer(pool(source), row, {});
  renderSection(harness, pool(source), "claude");
  return harness;
}

function renderSection(
  harness: TeamPageHarness,
  source: PoolSource,
  providerId: "claude" | "codex" | "grok",
): void {
  render(
    <HostProvidersTab
      layout="list"
      environmentId={source.environmentId}
      hostId={reachableHost.hostId}
      canEdit={canEditSource(source)}
      providerId={providerId}
      segment="sign-in"
      focusKey={null}
      onSelect={() => undefined}
    />,
    { wrapper: harness.Wrapper },
  );
}

beforeEach(() => {
  useSettingsScopeStore.setState({
    entries: { providers: null, shell: null },
    handoffPending: false,
  });
  teamProfileRecordHttpBoundary.list = {
    status: 200,
    body: teamProfileRecordsBody([]),
  };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the Local sign-in section of a computer's page", () => {
  it("is where Choose host on Profiles & Limits leads", async () => {
    const harness = await mountComputer(pool(teamEditor()), signedOut, {});
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

    await userEvent.click(
      await screen.findByRole("button", { name: "Choose host" }),
    );
    await userEvent.click(await screen.findByRole("menuitem"));

    expect(
      await screen.findByRole("tab", { name: "Local sign-in", selected: true }),
    ).toBeTruthy();
    expect(await screen.findByText("Not signed in")).toBeTruthy();
  });

  it.each([
    { where: "a team", source: teamEditor },
    { where: "Personal", source: personalPoolSource },
  ])(
    "shows the account's whole email and limits, and turns it off for agents on $where",
    async ({ source }) => {
      const harness = await openSection(
        source(),
        claude({
          localSignIn: { status: "signed-in", needsSignIn: false },
          profiles: [localProfile("dev@example.com", {}), heldProfile],
        }),
      );

      expect(await screen.findByText("dev@example.com")).toBeTruthy();
      expect(screen.getByText("Max")).toBeTruthy();
      expect(await screen.findByText(/42% used/)).toBeTruthy();
      expect(harness.paramsOf("host.getRateLimitUsage")).toEqual([
        expect.objectContaining({ profileId: null }),
      ]);
      const toggle = screen.getByRole("switch", { name: SWITCH });
      expect(toggle.getAttribute("aria-checked")).toBe("true");
      await userEvent.click(toggle);

      await waitFor(() => {
        expect(harness.paramsOf("providers.setProfileEnabled")).toEqual([
          { providerId: "claude-code", profileId: "ambient", enabled: false },
        ]);
      });
    },
  );

  it("offers an Off sign-in back even with no profile on the computer", async () => {
    const harness = await openSection(
      teamEditor(),
      claude({
        localSignIn: {
          status: "disabled",
          needsSignIn: false,
          disabledProfile: {
            ...localProfile("dev@example.com", {}),
            enabled: false,
          },
        },
      }),
    );

    expect(await screen.findByText("dev@example.com")).toBeTruthy();
    const toggle = screen.getByRole("switch", { name: SWITCH });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(harness.paramsOf("host.getRateLimitUsage")).toEqual([]);
    await userEvent.click(toggle);

    await waitFor(() => {
      expect(harness.paramsOf("providers.setProfileEnabled")).toEqual([
        { providerId: "claude-code", profileId: "ambient", enabled: true },
      ]);
    });
  });

  it("starts the computer's own sign-in when nobody is signed in", async () => {
    const harness = await openSection(teamEditor(), signedOut);

    expect(await screen.findByText("Not signed in")).toBeTruthy();
    expect(screen.queryByRole("switch", { name: SWITCH })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));

    await screen.findByRole("dialog", { name: "Sign in on Mac mini" });
    await waitFor(() => {
      expect(harness.paramsOf("providers.startLogin")).toHaveLength(1);
    });
  });

  it("offers a viewer no sign-in", async () => {
    await openSection(teamViewer(), signedOut);

    expect(await screen.findByText("Not signed in")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
  });

  it("holds the switch for a viewer", async () => {
    await openSection(
      teamViewer(),
      claude({
        localSignIn: { status: "signed-in", needsSignIn: false },
        profiles: [localProfile("dev@example.com", {}), heldProfile],
      }),
    );

    const toggle = await screen.findByRole("switch", { name: SWITCH });
    expect(toggle.hasAttribute("disabled")).toBe(true);
  });

  it("names the kind of sign-in, and says so, when it reports no email", async () => {
    await openSection(
      teamEditor(),
      claude({
        localSignIn: { status: "signed-in", needsSignIn: false },
        profiles: [localProfile(null, { badgeText: "Claude API Key" })],
      }),
    );

    expect(await screen.findByText("Claude API Key")).toBeTruthy();
    expect(screen.getByText("No email reported")).toBeTruthy();
  });

  it("names the profile that is the same account, which holds the switch", async () => {
    const harness = await openSection(
      teamEditor(),
      claude({
        localSignIn: { status: "signed-in", needsSignIn: false },
        profiles: [
          {
            ...heldProfile,
            identity: {
              email: "dev@example.com",
              tier: "Max",
              accountUuid: null,
            },
            terminalOnThisComputer: true,
          },
        ],
      }),
    );

    expect(await screen.findByText("dev@example.com")).toBeTruthy();
    expect(screen.getByText(/Same account as the profile “Work”/)).toBeTruthy();
    expect(await screen.findByText(/42% used/)).toBeTruthy();
    expect(harness.paramsOf("host.getRateLimitUsage")).toEqual([
      expect.objectContaining({ profileId: "work" }),
    ]);
    expect(screen.queryByRole("switch", { name: SWITCH })).toBeNull();
  });

  it("says a computer that just joined is not confirmed yet, and shows it after Retry", async () => {
    let listed = false;
    const source = pool(teamEditor());
    const harness = await mountComputer(source, signedIn, {
      "environment.host.list": () => ({ hosts: listed ? [reachableHost] : [] }),
    });
    renderSection(harness, source, "claude");

    expect(await screen.findByText(/isn't confirmed in/)).toBeTruthy();
    listed = true;
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("dev@example.com")).toBeTruthy();
  });

  it("opens for a provider known only by a credential the computer could not check", async () => {
    const source = pool(teamEditor());
    const harness = await mountComputer(
      source,
      {
        ...claude({
          localSignIn: { status: "unchecked", needsSignIn: false },
          profiles: [
            localProfile(null, { status: "configured", badgeText: "API key" }),
          ],
        }),
        providerId: "grok",
      },
      {},
    );
    renderSection(harness, source, "grok");

    expect(await screen.findByText("API key")).toBeTruthy();
  });

  it.each([
    { page: "an editable page", transportReadOnly: false, offered: 1 },
    { page: "a page served read-only", transportReadOnly: true, offered: 0 },
  ])(
    "offers its owner $offered Codex resets on $page",
    async ({ transportReadOnly, offered }) => {
      const source = { ...pool(personalPoolSource()), transportReadOnly };
      const harness = await mountComputer(
        source,
        { ...signedIn, providerId: "codex" },
        {
          "host.getRateLimitUsage": () => ({
            totalTokens: 0,
            remainingTokens: 0,
            providerRateLimits: {
              provider: "codex" as const,
              available: true as const,
              planType: "plus",
              limitId: null,
              limitName: null,
              primary: {
                usedPercent: 80,
                resetsAt: null,
                durationMinutes: 300,
              },
              secondary: null,
              extraWindows: [],
              credits: null,
              individualLimit: null,
              resetCredits: { availableCount: 2, credits: null },
              rateLimitReachedType: null,
            },
          }),
        },
      );
      renderSection(harness, source, "codex");

      expect(await screen.findByText(/80% used/)).toBeTruthy();
      expect(
        screen.queryAllByRole("button", { name: "Use reset" }),
      ).toHaveLength(offered);
    },
  );
});

/** The section as Choose host opens it, on a page whose role can change. */
async function openWithChangingRole(
  row: ProviderRow,
  heldList: { current: Promise<void> },
): Promise<TeamBoundaryPageHarness> {
  const harness = mountTeamPageThroughBoundary(
    "editor",
    {
      ...handlers(() => []),
      "environment.host.list": () => ({ hosts: [WINDOW_HOST] }),
      "providers.list": async () => {
        await heldList.current;
        return { providers: [row], native: null, offersSignIns: true };
      },
      "providers.setProfileEnabled": () => ({
        profileId: "ambient",
        enabled: false,
      }),
      "providers.startLogin": () => teamLoginStartedAnswer(),
      "providers.awaitLogin": () => teamAwaitLoginSignInRequestAnswer(),
    },
    "providers",
  );
  harness.cloudResponses.set(
    "GET /api/v3/environments/env-a/host-overrides",
    () => jsonEnvironmentAnswer({ overrides: [] }),
  );
  negotiateMethods(METHODS);
  negotiateMethodsOn(WINDOW_HOST.hostId, METHODS);
  await waitFor(() => {
    expect(useAuthStore.getState().contextMetadata?.userId).toBe(
      "team-test-user",
    );
  });
  admitCurrentUserToTeamWindow();
  render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
  await userEvent.click(
    await screen.findByRole("button", { name: "Choose host" }),
  );
  await userEvent.click(await screen.findByRole("menuitem"));
  return harness;
}

/** Holds every later provider list until the returned function is called. */
function holdNextList(heldList: { current: Promise<void> }): () => void {
  let answer = (): void => undefined;
  heldList.current = new Promise((resolve) => {
    answer = resolve;
  });
  return answer;
}

async function changeRole(
  harness: TeamBoundaryPageHarness,
  role: TeamPageRole,
): Promise<void> {
  harness.environmentListState.currentRole = role;
  await harness.rereadEnvironmentList();
}

describe("a role that changes while the Local sign-in section is open", () => {
  it("closes a sign-in, and starts none when the permission returns", async () => {
    const harness = await openWithChangingRole(signedOut, {
      current: Promise.resolve(),
    });
    const starts = () => harness.paramsOf("providers.startLogin").length;

    await userEvent.click(
      await screen.findByRole("button", { name: "Sign in" }),
    );
    await screen.findByRole("dialog", { name: "Sign in on Mac mini" });
    await waitFor(() => {
      expect(starts()).toBe(1);
    });

    await changeRole(harness, "viewer");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    await changeRole(harness, "editor");
    await screen.findByRole("button", { name: "Sign in" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(starts()).toBe(1);
  });

  it("sends no sign-in that was still being checked when the permission went", async () => {
    const heldList = { current: Promise.resolve() };
    const harness = await openWithChangingRole(signedOut, heldList);
    const signIn = await screen.findByRole("button", { name: "Sign in" });
    const answer = holdNextList(heldList);
    const reads = harness.paramsOf("providers.list").length;

    await userEvent.click(signIn);
    await screen.findByRole("dialog", { name: "Sign in on Mac mini" });
    await waitFor(() => {
      expect(harness.paramsOf("providers.list").length).toBeGreaterThan(reads);
    });
    await changeRole(harness, "viewer");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    answer();

    await waitFor(() => {
      expect(harness.queryClient.isMutating()).toBe(0);
    });
    expect(harness.paramsOf("providers.startLogin")).toEqual([]);
  });

  it("sends no switch change once the permission is gone", async () => {
    const heldList = { current: Promise.resolve() };
    const harness = await openWithChangingRole(
      { ...signedIn, profiles: [...signedIn.profiles, heldProfile] },
      heldList,
    );
    const toggle = await screen.findByRole("switch", { name: SWITCH });
    const reads = harness.paramsOf("providers.list").length;
    const answer = holdNextList(heldList);

    await userEvent.click(toggle);
    await waitFor(() => {
      expect(harness.paramsOf("providers.list").length).toBeGreaterThan(reads);
    });
    await changeRole(harness, "viewer");
    await waitFor(() => {
      expect(
        screen.getByRole("switch", { name: SWITCH }).hasAttribute("disabled"),
      ).toBe(true);
    });
    answer();

    await waitFor(() => {
      expect(harness.queryClient.isMutating()).toBe(0);
    });
    expect(harness.paramsOf("providers.setProfileEnabled")).toEqual([]);
  });
});
