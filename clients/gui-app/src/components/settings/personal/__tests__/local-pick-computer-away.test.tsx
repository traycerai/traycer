// A development computer advertises no `environment.secrets.*`: secrets live in
// the cloud. These tests stage the Environment pages the way the app does, with
// the REAL scope hooks, status derivation, pick store, `PersonalPageFrame`,
// host-list projection (`hostListItemToDirectoryEntry` ->
// `buildHostScopeOptions` -> `deriveHostHealth`) and panels. Only the host
// lists' inputs and the host clients are stood in.

vi.mock("@/lib/analytics", async () =>
  (await import("./local-pick-computer-away-mocks")).analyticsModule(),
);
vi.mock(
  "@/components/settings/environment/use-hosts-running-configuration",
  async (importOriginal) =>
    (
      await import("./local-pick-computer-away-mocks")
    ).hostsRunningConfigurationModule(
      await importOriginal<
        typeof import("@/components/settings/environment/use-hosts-running-configuration")
      >(),
    ),
);
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) =>
  (await import("./local-pick-computer-away-mocks")).cloudChatQueriesModule(
    await importOriginal<
      typeof import("@/hooks/chats/use-cloud-chat-queries")
    >(),
  ),
);
vi.mock(
  "@/hooks/environment/use-registered-host-environment-statuses",
  async (importOriginal) =>
    (await import("./local-pick-computer-away-mocks")).registeredStatusesModule(
      await importOriginal<
        typeof import("@/hooks/environment/use-registered-host-environment-statuses")
      >(),
    ),
);
vi.mock(
  "@traycer-clients/shared/host-client/minimum-host-version",
  async (importOriginal) =>
    (await import("./local-pick-computer-away-mocks")).minimumHostVersionModule(
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/minimum-host-version")
      >(),
    ),
);
vi.mock("@/components/settings/host-scope/use-host-options", async () =>
  (await import("./local-pick-computer-away-mocks")).hostOptionsModule(),
);
vi.mock("@/hooks/host/use-host-client-for", async () =>
  (await import("./local-pick-computer-away-mocks")).hostClientForModule(),
);
vi.mock("@/lib/host", async (importOriginal) =>
  (await import("./local-pick-computer-away-mocks")).libHostModule(
    await importOriginal<typeof import("@/lib/host")>(),
  ),
);

import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { useLayoutEffect, type ComponentType, type ReactNode } from "react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { hostListItemToDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { RetryableTransportError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import {
  hostIdsOf,
  teamHostBoundary,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import { buildConfigHostFixture } from "@/components/settings/panels/__tests__/host-config-rpc-test-support";
import { secretRowFixture } from "@/components/settings/secrets/__tests__/secret-row-test-support";
import { hostLeaseFixture } from "@/components/settings/host-scope/host-scope-fixture";
import {
  useHostScopeFor,
  usePersonalHostScope,
} from "@/components/settings/host-scope/use-host-scope";
import { PersonalPageFrame } from "@/components/settings/personal/personal-page-frame";
import { ProvidersSettingsPanel } from "@/components/settings/panels/providers-settings-panel";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { SettingsPanelForSection } from "@/components/settings/settings-modal-content";
import { AGENT_MEMORIES } from "@/components/settings/panels/agent-memories.definitions";
import { ConfigurationNotReadError } from "@/lib/environment/settings-save-follow";
import { SecretsSettingsPanel } from "@/components/settings/panels/secrets-settings-panel";
import { ShellSettingsPanel } from "@/components/settings/panels/shell-settings-panel";
import {
  environmentPickValue,
  PERSONAL_PICK,
} from "@/lib/settings-environment-pages";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { settingsEnvironmentPickKey } from "@/lib/persist";
import { browserTabId } from "@/lib/browser-tab-identity";
import { SettingsEnvironmentPickPersistLifecycleBridge } from "@/providers/settings-environment-pick-persist-lifecycle-bridge";
import type { SettingsSectionId } from "@/lib/settings-sections";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

import type { HostLeaseSnapshot } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { HostRpcRegistry } from "@/lib/host";
import { configAgentMemoriesGetUpgradeV10ToV11 } from "@traycer/protocol/host/config/contracts";
import type { EnvironmentStatusResponseV13 } from "@traycer/protocol/host/environment-schemas";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { world } from "./local-pick-computer-away-mocks";
import {
  AWAY_HOST_ID,
  AWAY_HOST_NAME,
  CHOICE,
  DEVELOPMENT_MANIFEST,
  OTHER_HOST_ID,
  OTHER_HOST_NAME,
  PERSONAL_ENV,
  PERSONAL_ENVIRONMENT,
  RELAY_BASE_URL,
  SECONDS,
  TEAM_ID,
  TEAM_KEY,
  WINDOW_HOST_ID,
  answerMembers,
  answerPersonalMembers,
  chosenInside,
  expectTeamPicked,
  listAnswer,
  listItem,
  mountHostPage,
  mountWindowHost,
  personalStatusHandler,
  recordRegionManifests,
  renderLiveOnTeamShowingAway,
  resetAwayFixture,
  saveRestorableChoice,
  savedHost,
  setAccountComputers,
  shownHostName,
  showsHost,
  watchPage,
  SAVED_CHOICE,
} from "./local-pick-computer-away-support";

const UPDATE_HOST_TEXT = "Update this host to use your secrets here.";
const AWAY_DETAIL = "No connection is available to this host.";

afterEach(resetAwayFixture);

/** The account's two computers: the window's own, and G in `connectivity`. */
function setHostLists(input: {
  readonly awayConnectivity: HostListItem["status"]["connectivity"];
  readonly leases: readonly HostLeaseSnapshot[];
}): void {
  const awayItem = listItem(AWAY_HOST_ID, input.awayConnectivity);
  world.registry = [listItem(WINDOW_HOST_ID, "connectable"), awayItem];
  world.directory = [
    mockLocalHostEntry,
    hostListItemToDirectoryEntry(awayItem, RELAY_BASE_URL),
  ];
  world.leases = [...input.leases];
  world.activeHostId = WINDOW_HOST_ID;
  world.options = null;
}

function recordManifests(): void {
  recordNegotiatedHostManifest(WINDOW_HOST_ID, DEVELOPMENT_MANIFEST);
  recordNegotiatedHostManifest(AWAY_HOST_ID, DEVELOPMENT_MANIFEST);
}

function transportFailure(method: string): RetryableTransportError {
  return new RetryableTransportError({
    replaySafetyFromKey: false,
    code: "RPC_ERROR",
    message: "The relay did not answer.",
    requestId: "req-away",
    method,
    fatalDetails: null,
  });
}

/** What a dead relay dial gives: every request fails before it is sent. */
const AWAY_HANDLERS: MockHandlerMap<HostRpcRegistry> = {
  "environment.status": () => {
    throw transportFailure("environment.status");
  },
  "providers.list": () => {
    throw transportFailure("providers.list");
  },
  "config.shell.get": () => {
    throw transportFailure("config.shell.get");
  },
  "config.env.list": () => {
    throw transportFailure("config.env.list");
  },
  "config.shell.listDetected": () => {
    throw transportFailure("config.shell.listDetected");
  },
  "environment.review": () => {
    throw transportFailure("environment.review");
  },
};

/** G once a dial reaches it: valid, minimal answers to what the pages read. */
function reachableAwayClient(
  broker: "moved" | "local",
): HostClient<HostRpcRegistry> {
  return buildConfigHostFixture({
    hostId: AWAY_HOST_ID,
    isLocalMachine: false,
    overrideHandlers: {
      ...personalStatusHandler(broker),
      "providers.list": () => ({ providers: [], native: null }),
    },
  }).client;
}

function awayClient() {
  return buildEnvironmentClient({
    hostId: AWAY_HOST_ID,
    handlers: AWAY_HANDLERS,
  });
}

function localPick(): void {
  useSettingsEnvironmentPickStore.setState({
    pick: { kind: "local", hostId: AWAY_HOST_ID, hostName: AWAY_HOST_NAME },
  });
}

function pageTree(
  harness: TeamPageHarness,
  section: SettingsSectionId,
  Panel: ComponentType,
): ReactNode {
  return (
    <harness.Wrapper>
      <RunnerHostProvider runnerHost={harness.runnerHost}>
        <TooltipProvider>
          <PersonalPageFrame section={section}>
            <Panel />
          </PersonalPageFrame>
        </TooltipProvider>
      </RunnerHostProvider>
    </harness.Wrapper>
  );
}

interface EnvironmentPage {
  readonly name: string;
  readonly section: SettingsSectionId;
  readonly Panel: ComponentType;
  /** The page's own failure line, which an away computer must not show. */
  readonly ownFailure: string;
  readonly body: () => Promise<HTMLElement>;
}

const PAGES: readonly EnvironmentPage[] = [
  {
    name: "Secrets",
    section: "secrets",
    Panel: SecretsSettingsPanel,
    ownFailure: UPDATE_HOST_TEXT,
    body: () => screen.findByTestId("secrets-page"),
  },
  {
    name: "Providers",
    section: "providers",
    Panel: ProvidersSettingsPanel,
    ownFailure: "Connecting to the remote host…",
    body: () => screen.findByText("No providers reported by the host."),
  },
  {
    name: "Variables & shells",
    section: "shell",
    Panel: ShellSettingsPanel,
    ownFailure: "Couldn't read this host's shell settings.",
    body: () => screen.findByRole("button", { name: "Add a variable" }),
  },
];

/** Personal's directory entry, which names the environment a secrets call addresses. */
/** Fills the Add a secret form with NEW_KEY and saves it. */
async function addSecret(add: HTMLElement): Promise<void> {
  fireEvent.click(add);
  fireEvent.click(await screen.findByTestId("secret-kind-option-api_key"));
  fireEvent.change(await screen.findByTestId("secret-form-name"), {
    target: { value: "NEW_KEY" },
  });
  fireEvent.change(screen.getByTestId("secret-form-hosts"), {
    target: { value: "api.example.com" },
  });
  fireEvent.change(screen.getByTestId("secret-form-value"), {
    target: { value: "sk-typed-value" },
  });
  fireEvent.click(screen.getByTestId("secret-form-continue"));
  fireEvent.click(await screen.findByTestId("secret-save"));
}

describe("Personal pick, window computer moved to Personal: Secrets lists and saves Personal's secrets", () => {
  it("shows the real page, not the update line, and reads and writes Personal's environment", async () => {
    world.activeHostId = WINDOW_HOST_ID;
    world.registry = [listItem(WINDOW_HOST_ID, "connectable")];
    world.directory = [mockLocalHostEntry];
    useSettingsEnvironmentPickStore.setState({ pick: PERSONAL_PICK });
    recordManifests();
    const harness = mountWindowHost({
      ...personalStatusHandler("moved"),
      "environment.list": () => ({ environments: [PERSONAL_ENVIRONMENT] }),
      "environment.secrets.list": () => ({
        secrets: [secretRowFixture({})],
        removed: [],
      }),
      "environment.secrets.versions": () => ({
        versions: [],
        removal: null,
      }),
      "environment.secrets.rotation": () => ({
        rotation: null,
        lastVerify: null,
      }),
      "environment.secrets.create": () => ({
        outcome: "created" as const,
        secret: secretRowFixture({ secretId: "sec-2", name: "NEW_KEY" }),
      }),
    });
    render(pageTree(harness, "secrets", SecretsSettingsPanel));

    expect(await screen.findByTestId("secrets-page")).not.toBeNull();
    expect(screen.queryByText(UPDATE_HOST_TEXT)).toBeNull();
    const add = await screen.findByRole("button", { name: "Add a secret" });
    await waitFor(() => {
      expect(harness.paramsOf("environment.secrets.list")).toEqual([
        { environmentId: PERSONAL_ENV },
      ]);
    });

    await addSecret(add);

    await waitFor(() => {
      expect(harness.paramsOf("environment.secrets.create")).toHaveLength(1);
    });
    expect(harness.paramsOf("environment.secrets.create")).toEqual([
      expect.objectContaining({
        environmentId: PERSONAL_ENV,
        name: "NEW_KEY",
      }),
    ]);
  });
});

describe("Local pick of a computer the HOSTS list shows offline", () => {
  it.each(PAGES)(
    "$name shows the away notice, not its own failure, and its page once the computer is back",
    async (page) => {
      recordManifests();
      localPick();
      // G offline inside the relay fuse grace: still dialable, listed Offline.
      setHostLists({ awayConnectivity: "offline", leases: [] });
      const away = awayClient();
      world.clients.set(AWAY_HOST_ID, away.client);
      const harness = mountWindowHost(personalStatusHandler("moved"));
      const { rerender } = render(pageTree(harness, page.section, page.Panel));

      const notice = await screen.findByTestId("host-scope-unreachable");
      expect(
        within(notice).getByText(`Can't reach ${AWAY_HOST_NAME} from here`),
      ).not.toBeNull();
      expect(within(notice).getByText(AWAY_DETAIL)).not.toBeNull();
      expect(screen.queryByText(page.ownFailure)).toBeNull();
      // Nothing dialled the away computer to find that out.
      expect(away.messenger.calls).toEqual([]);

      // G returns. Secrets' status is Personal with its secrets already
      // moved, so the page reads Personal's environment in the cloud.
      setHostLists({ awayConnectivity: "connectable", leases: [] });
      world.clients.set(AWAY_HOST_ID, reachableAwayClient("moved"));
      rerender(pageTree(harness, page.section, page.Panel));

      expect(await page.body()).not.toBeNull();
      expect(screen.queryByTestId("host-scope-unreachable")).toBeNull();
    },
  );

  it("Secrets on a Local pick whose secrets moved reads and saves Personal's environment, not the computer's", async () => {
    recordManifests();
    localPick();
    setHostLists({ awayConnectivity: "connectable", leases: [] });
    // G's own client and the cloud stand-in (the window harness) are
    // distinct: a secrets call that reached G's client would be a call to
    // the computer's own, unmoved, environment.
    const reachable = buildEnvironmentClient({
      hostId: AWAY_HOST_ID,
      handlers: personalStatusHandler("moved"),
    });
    world.clients.set(AWAY_HOST_ID, reachable.client);
    const harness = mountWindowHost({
      ...personalStatusHandler("moved"),
      "environment.list": () => ({ environments: [PERSONAL_ENVIRONMENT] }),
      "environment.secrets.list": () => ({
        secrets: [secretRowFixture({})],
        removed: [],
      }),
      "environment.secrets.versions": () => ({
        versions: [],
        removal: null,
      }),
      "environment.secrets.rotation": () => ({
        rotation: null,
        lastVerify: null,
      }),
      "environment.secrets.create": () => ({
        outcome: "created" as const,
        secret: secretRowFixture({ secretId: "sec-2", name: "NEW_KEY" }),
      }),
    });
    render(pageTree(harness, "secrets", SecretsSettingsPanel));

    const add = await screen.findByRole("button", { name: "Add a secret" });
    await waitFor(() => {
      expect(harness.paramsOf("environment.secrets.list")).toEqual([
        { environmentId: PERSONAL_ENV },
      ]);
    });

    await addSecret(add);

    await waitFor(() => {
      expect(harness.paramsOf("environment.secrets.create")).toHaveLength(1);
    });
    expect(harness.paramsOf("environment.secrets.create")).toEqual([
      expect.objectContaining({
        environmentId: PERSONAL_ENV,
        name: "NEW_KEY",
      }),
    ]);
    expect(
      reachable.messenger.calls.filter((call) =>
        call.method.startsWith("environment.secrets."),
      ),
    ).toEqual([]);
  });

  it("a ready lease from another surface reopens the page", async () => {
    recordManifests();
    localPick();
    // The registry still says offline-in-grace; a dial made elsewhere is up.
    setHostLists({
      awayConnectivity: "offline",
      leases: [hostLeaseFixture(AWAY_HOST_ID, null)],
    });
    world.clients.set(AWAY_HOST_ID, reachableAwayClient("moved"));
    const harness = mountWindowHost(personalStatusHandler("moved"));
    const shell = PAGES.find((page) => page.section === "shell");
    if (shell === undefined) throw new Error("no Variables & shells page");
    render(pageTree(harness, shell.section, shell.Panel));

    expect(await shell.body()).not.toBeNull();
    expect(screen.queryByTestId("host-scope-unreachable")).toBeNull();
  });

  it("a caller that does not read a listed-offline computer as away still dials it", () => {
    recordManifests();
    setHostLists({ awayConnectivity: "offline", leases: [] });
    world.clients.set(AWAY_HOST_ID, reachableAwayClient("moved"));
    const harness = mountWindowHost(personalStatusHandler("moved"));
    const { result } = renderHook(
      () =>
        useHostScopeFor({
          scopedHostId: AWAY_HOST_ID,
          setScopedHostId: () => undefined,
          defaultsToFirstHost: true,
          offlineReadsAway: false,
        }),
      {
        wrapper: (props) => (
          <harness.Wrapper>
            <RunnerHostProvider runnerHost={harness.runnerHost}>
              {props.children}
            </RunnerHostProvider>
          </harness.Wrapper>
        ),
      },
    );

    expect(result.current.hostId).toBe(AWAY_HOST_ID);
    expect(result.current.host?.health.state).toBe("offline");
    expect(result.current.status).toBe("ready");
    expect(result.current.client).not.toBeNull();
  });

  it("keeps the update line for a Local pick whose secrets have not moved", async () => {
    recordManifests();
    localPick();
    setHostLists({ awayConnectivity: "connectable", leases: [] });
    const reachable = buildEnvironmentClient({
      hostId: AWAY_HOST_ID,
      handlers: personalStatusHandler("local"),
    });
    world.clients.set(AWAY_HOST_ID, reachable.client);
    const harness = mountWindowHost(personalStatusHandler("moved"));
    render(pageTree(harness, "secrets", SecretsSettingsPanel));

    await waitFor(() => {
      expect(
        reachable.messenger.calls.some(
          (call) => call.method === "environment.status",
        ),
      ).toBe(true);
    });
    expect((await screen.findByTestId("secrets-update-host")).textContent).toBe(
      UPDATE_HOST_TEXT,
    );
    expect(screen.queryByTestId("secrets-page")).toBeNull();
    expect(harness.paramsOf("environment.secrets.list")).toEqual([]);
    expect(
      reachable.messenger.calls.some(
        (call) => call.method === "environment.secrets.list",
      ),
    ).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Pages mounted the way Settings mounts them (`SettingsPanelForSection`), for
// the regions that read a host beneath the Local pick's binding.
// ---------------------------------------------------------------------------

function settingsPage(
  harness: TeamPageHarness,
  section: SettingsSectionId,
): ReactNode {
  return (
    <harness.Wrapper>
      <RunnerHostProvider runnerHost={harness.runnerHost}>
        <TooltipProvider>
          <SettingsPanelForSection section={section} />
        </TooltipProvider>
      </RunnerHostProvider>
    </harness.Wrapper>
  );
}

/** The requests a client's messenger recorded for methods starting `prefix`. */
function sentTo(
  messenger: { readonly calls: ReadonlyArray<{ readonly method: string }> },
  prefix: string,
): string[] {
  return messenger.calls
    .map((call) => call.method)
    .filter((method) => method.startsWith(prefix));
}

function expectAwayNotice(): void {
  const notice = screen.getByTestId("host-scope-unreachable");
  expect(
    within(notice).getByText(`Can't reach ${AWAY_HOST_NAME} from here`),
  ).not.toBeNull();
  expect(within(notice).getByText(AWAY_DETAIL)).not.toBeNull();
}

/**
 * Names G in the harness's host directory, so a request the page addresses to
 * G through the named client (`resolveNamedHostClient`, what
 * `useHostClientForHostId(G)` returns) reaches the harness messenger, which
 * records the host each request names. Without a row the named client for G
 * routes nowhere.
 */
function nameAwayHostInHarnessDirectory(): void {
  const directory = teamHostBoundary.directory;
  const entry = world.directory.find(
    (candidate) => candidate.hostId === AWAY_HOST_ID,
  );
  if (directory === null || entry === undefined) {
    throw new Error("mount the window harness and set the host lists first");
  }
  const findInHarness = directory.findById.bind(directory);
  vi.spyOn(directory, "findById").mockImplementation((hostId) =>
    hostId === AWAY_HOST_ID ? entry : findInHarness(hostId),
  );
}

/** What the real scope reports for the picked computer, for a test to await. */
function ScopeStatusProbe(): ReactNode {
  return (
    <span data-testid="scope-status">{usePersonalHostScope().status}</span>
  );
}

/** `settingsPage` beside a probe of the scope the page itself reads. */
function probedSettingsPage(
  harness: TeamPageHarness,
  section: SettingsSectionId,
): ReactNode {
  return (
    <harness.Wrapper>
      <RunnerHostProvider runnerHost={harness.runnerHost}>
        <TooltipProvider>
          <ScopeStatusProbe />
          <SettingsPanelForSection section={section} />
        </TooltipProvider>
      </RunnerHostProvider>
    </harness.Wrapper>
  );
}

/** A computer that has not moved: the Move offer is what its page shows. */
const NOT_MOVED_STATUS = environmentStatusFixture({
  principal: null,
  planes: { records: "local", broker: "local", room: "local" },
  consent: null,
  setup: null,
});

/**
 * G's cached answer when the person last looked: a move under way, or one that
 * stopped. `setup.stage`/`state` decide it (`hostSettingsCardState`).
 */
const MOVE_IN_PROGRESS_CASES: ReadonlyArray<{
  readonly name: string;
  readonly line: string;
  readonly testId: string;
  readonly status: EnvironmentStatusResponseV13;
  /** Longer than the status read's poll lane for this state. */
  readonly pollWaitMs: number;
}> = [
  {
    name: "A move running",
    line: "the move's progress",
    testId: "host-settings-card-progress",
    status: environmentStatusFixture({
      principal: null,
      planes: { records: "local", broker: "local", room: "local" },
      consent: null,
      setup: { stage: "moving_settings", state: "running" },
    }),
    pollWaitMs: 3000,
  },
  {
    name: "A move stopped",
    line: "the stopped move",
    testId: "host-settings-card-move-stopped",
    status: environmentStatusFixture({
      principal: null,
      planes: { records: "local", broker: "local", room: "local" },
      consent: null,
      setup: { stage: "moving_settings", state: "stalled" },
    }),
    pollWaitMs: 6500,
  },
];

const MOVE_PAGES: ReadonlyArray<{
  readonly name: string;
  readonly section: SettingsSectionId;
}> = [
  { name: "MCP servers", section: "mcp-servers" },
  { name: "Skills", section: "skills" },
  { name: "Sandboxes", section: "sandboxes" },
  { name: "Storage", section: "storage" },
];

describe("Local pick of a computer listed offline: the Move offer pages", () => {
  it.each(MOVE_PAGES)(
    "$name shows the away notice and no Move offer, dials nothing, and offers the move once the computer is back",
    async (page) => {
      recordRegionManifests();
      localPick();
      setHostLists({ awayConnectivity: "offline", leases: [] });
      const away = awayClient();
      world.clients.set(AWAY_HOST_ID, away.client);
      const harness = mountWindowHost({
        "environment.status": () => NOT_MOVED_STATUS,
      });
      nameAwayHostInHarnessDirectory();
      const { rerender } = render(settingsPage(harness, page.section));

      await screen.findByTestId("host-scope-unreachable");
      expectAwayNotice();
      expect(screen.queryByTestId("local-move-page-move")).toBeNull();
      expect(screen.queryByTestId("local-move-page")).toBeNull();
      // The status read the page would send to G through the named client
      // never went out.
      expect(hostIdsOf(harness, "environment.status")).not.toContain(
        AWAY_HOST_ID,
      );

      // G returns and answers its status: not moved.
      setHostLists({ awayConnectivity: "connectable", leases: [] });
      world.clients.set(
        AWAY_HOST_ID,
        buildEnvironmentClient({
          hostId: AWAY_HOST_ID,
          handlers: { "environment.status": () => NOT_MOVED_STATUS },
        }).client,
      );
      rerender(settingsPage(harness, page.section));

      expect(await screen.findByTestId("local-move-page-move")).not.toBeNull();
      expect(screen.queryByTestId("host-scope-unreachable")).toBeNull();
      await waitFor(() => {
        expect(hostIdsOf(harness, "environment.status")).toContain(
          AWAY_HOST_ID,
        );
      });
    },
  );

  // Every corner raises the floor to 1.4.0. A listed-offline computer is away
  // whatever its version; an online one below the floor is not away, so it
  // gets the Move offer and its status read, as it does on main.
  it.each([
    {
      name: "listed offline and current",
      connectivity: "offline" as const,
      version: "1.4.2",
      away: true,
    },
    {
      name: "listed offline and below the minimum version",
      connectivity: "offline" as const,
      version: "1.3.0",
      away: true,
    },
    {
      name: "online and below the minimum version",
      connectivity: "connectable" as const,
      version: "1.3.0",
      away: false,
    },
    {
      name: "online and current",
      connectivity: "connectable" as const,
      version: "1.4.2",
      away: false,
    },
  ])("Skills on a computer $name", async ({ connectivity, version, away }) => {
    world.minimumHostVersion = "1.4.0";
    world.awayAppVersion = version;
    recordRegionManifests();
    localPick();
    setHostLists({ awayConnectivity: connectivity, leases: [] });
    const awayCalls = awayClient();
    world.clients.set(
      AWAY_HOST_ID,
      away
        ? awayCalls.client
        : buildEnvironmentClient({
            hostId: AWAY_HOST_ID,
            handlers: { "environment.status": () => NOT_MOVED_STATUS },
          }).client,
    );
    const harness = mountWindowHost({
      "environment.status": () => NOT_MOVED_STATUS,
    });
    nameAwayHostInHarnessDirectory();
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
    });
    try {
      render(settingsPage(harness, "skills"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });

      if (away) {
        // Its detail line names the registry row's state, which this
        // computer's version changes, so only the title is held.
        expect(
          within(screen.getByTestId("host-scope-unreachable")).getByText(
            `Can't reach ${AWAY_HOST_NAME} from here`,
          ),
        ).not.toBeNull();
        expect(screen.queryByTestId("local-move-page-move")).toBeNull();
        expect(screen.queryByTestId("local-move-page")).toBeNull();
      } else {
        expect(screen.getByTestId("local-move-page-move")).not.toBeNull();
        expect(screen.queryByTestId("host-scope-unreachable")).toBeNull();
      }
      // Past the steady poll lane: a status read still enabled would have fired.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10 * SECONDS);
      });
      const sentToAway = hostIdsOf(harness, "environment.status").filter(
        (hostId) => hostId === AWAY_HOST_ID,
      );
      if (away) {
        expect(sentToAway).toEqual([]);
        expect(awayCalls.messenger.calls).toEqual([]);
        expect(screen.getByTestId("host-scope-unreachable")).not.toBeNull();
      } else {
        expect(sentToAway.length).toBeGreaterThanOrEqual(1);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(MOVE_IN_PROGRESS_CASES)(
    "$name: Skills keeps showing $line when the computer goes away, and sends it no further request",
    async (move) => {
      recordRegionManifests();
      localPick();
      setHostLists({ awayConnectivity: "connectable", leases: [] });
      world.clients.set(
        AWAY_HOST_ID,
        buildEnvironmentClient({
          hostId: AWAY_HOST_ID,
          handlers: { "environment.status": () => move.status },
        }).client,
      );
      const harness = mountWindowHost({
        "environment.status": () => move.status,
      });
      nameAwayHostInHarnessDirectory();
      // The poll arms its interval when the read mounts and only re-arms it
      // when its interval changes, so the fake clock is installed before the
      // render for a regression's interval to land on it.
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
      });
      try {
        const { rerender } = render(probedSettingsPage(harness, "skills"));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(0);
        });

        const line = screen.getByTestId(move.testId);
        const lineText = line.textContent;
        expect(lineText).not.toBe("");
        expect(screen.queryByTestId("local-move-page-move")).toBeNull();
        // G's status is being polled while it is reachable.
        await act(async () => {
          await vi.advanceTimersByTimeAsync(move.pollWaitMs);
        });
        expect(
          hostIdsOf(harness, "environment.status").filter(
            (hostId) => hostId === AWAY_HOST_ID,
          ).length,
        ).toBeGreaterThanOrEqual(2);

        // G drops off the HOSTS list, inside the relay grace.
        setHostLists({ awayConnectivity: "offline", leases: [] });
        world.clients.set(AWAY_HOST_ID, awayClient().client);
        rerender(probedSettingsPage(harness, "skills"));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(0);
        });
        expect(screen.getByTestId("scope-status").textContent).toBe(
          "unreachable",
        );
        const sentAtFlip = hostIdsOf(harness, "environment.status").filter(
          (hostId) => hostId === AWAY_HOST_ID,
        ).length;

        // The cached answer stays; the away notice does not replace it.
        expect(screen.getByTestId(move.testId).textContent).toBe(lineText);
        expect(screen.queryByTestId("host-scope-unreachable")).toBeNull();
        // Longer than the status read's poll lane: a read still enabled would
        // have fired by now.
        await act(async () => {
          await vi.advanceTimersByTimeAsync(move.pollWaitMs);
        });
        expect(
          hostIdsOf(harness, "environment.status").filter(
            (hostId) => hostId === AWAY_HOST_ID,
          ).length,
        ).toBe(sentAtFlip);
        expect(screen.getByTestId(move.testId).textContent).toBe(lineText);
        expect(screen.queryByTestId("host-scope-unreachable")).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    },
    30_000,
  );
});

/** The window's own computer is the active host, and G is the picked one. */
function setActiveAwayHostLists(input: {
  readonly awayConnectivity: HostListItem["status"]["connectivity"];
  readonly leases: readonly HostLeaseSnapshot[];
}): void {
  setHostLists(input);
  world.localHostId = WINDOW_HOST_ID;
  world.activeHostId = AWAY_HOST_ID;
  world.options = null;
  // The ambient requester follows the effective host, which is G itself: the
  // authority's own pick, the computer a person saved, with a live session.
  mountTestSelectionAuthority({
    hosts: [
      {
        hostId: WINDOW_HOST_ID,
        kind: "local",
        teamOwned: false,
        route: "relay",
      },
      {
        hostId: AWAY_HOST_ID,
        kind: "remote",
        teamOwned: false,
        route: "relay",
      },
    ],
    localHostId: WINDOW_HOST_ID,
    savedPick: AWAY_HOST_ID,
    readyComputers: [AWAY_HOST_ID],
    pool: "disabled",
  });
}

describe("Local pick naming the window's active computer, listed offline: regions that read the ambient host", () => {
  it("Permissions ▸ Browser shows the away notice, sends nothing to that computer, and renders once the computer is back", async () => {
    recordRegionManifests();
    localPick();
    setActiveAwayHostLists({ awayConnectivity: "offline", leases: [] });
    const harness = mountWindowHost({
      "config.browser.get": () => ({ agentAccess: true }),
      "config.browser.set": (request) => ({
        agentAccess: request.agentAccess,
      }),
    });
    nameAwayHostInHarnessDirectory();
    const { rerender } = render(settingsPage(harness, "permissions"));

    await userEvent.click(await screen.findByTestId("permissions-tab-browser"));
    const panel = await screen.findByRole("tabpanel");
    await within(panel).findByTestId("host-scope-unreachable");
    expect(
      within(panel).queryByTestId("settings-browser-agent-access"),
    ).toBeNull();
    expect(hostIdsOf(harness, "config.browser.get")).toEqual([]);

    setActiveAwayHostLists({ awayConnectivity: "connectable", leases: [] });
    rerender(settingsPage(harness, "permissions"));

    expect(
      await screen.findByTestId("settings-browser-agent-access"),
    ).not.toBeNull();
    expect(screen.queryByTestId("host-scope-unreachable")).toBeNull();
    await waitFor(() => {
      expect(hostIdsOf(harness, "config.browser.get")).toContain(AWAY_HOST_ID);
    });
  });
});

const MEMORIES_SWITCH = AGENT_MEMORIES.definitions.traycerMemories.label;

function memoriesHandlers(
  environmentId: string,
): MockHandlerMap<HostRpcRegistry> {
  return {
    "environment.status": () => environmentStatusFixture({}),
    "config.agentMemories.get": () => ({
      enabled: false,
      revision: 5,
      environmentId,
    }),
    "config.agentMemories.set": (request) => ({
      enabled: request.enabled,
      state: "saved" as const,
      revision: 6,
      environmentId,
      uploadId: null,
    }),
  };
}

function recordMemoryManifests(awayGetMinor: 0 | 1): void {
  for (const [hostId, getMinor] of [
    [WINDOW_HOST_ID, 1],
    [AWAY_HOST_ID, awayGetMinor],
  ] as const) {
    recordNegotiatedHostManifest(hostId, {
      ...DEVELOPMENT_MANIFEST,
      "config.agentMemories.get": { major: 1, minor: getMinor },
      "config.agentMemories.set": { major: 1, minor: 1 },
    });
  }
}

describe("Local pick of a computer that is not the window's: Memories", () => {
  it("reads and writes the picked legacy computer, not the window's", async () => {
    recordMemoryManifests(0);
    localPick();
    setHostLists({ awayConnectivity: "connectable", leases: [] });
    const picked = buildEnvironmentClient({
      hostId: AWAY_HOST_ID,
      handlers: {
        ...memoriesHandlers("env-g"),
        // The mock messenger returns the canonical response directly.
        "config.agentMemories.get": () =>
          configAgentMemoriesGetUpgradeV10ToV11.upgradeResponse({
            enabled: false,
            revision: 5,
            environmentId: "env-g",
          }),
      },
    });
    world.clients.set(AWAY_HOST_ID, picked.client);
    const harness = mountWindowHost(memoriesHandlers("env-window"));
    render(settingsPage(harness, "agent-memories"));

    const toggle = await screen.findByRole("switch", { name: MEMORIES_SWITCH });
    await waitFor(() => {
      expect(sentTo(picked.messenger, "config.agentMemories.get")).not.toEqual(
        [],
      );
    });
    expect(sentTo(harness.messenger, "config.agentMemories")).toEqual([]);

    await waitFor(() => {
      expect(toggle.getAttribute("aria-checked")).toBe("false");
      expect(toggle.hasAttribute("disabled")).toBe(false);
    });
    fireEvent.click(toggle);

    await waitFor(() => {
      expect(sentTo(picked.messenger, "config.agentMemories.set")).toEqual([
        "config.agentMemories.set",
      ]);
    });
    expect(sentTo(harness.messenger, "config.agentMemories")).toEqual([]);
  });

  it("saves to a modern picked computer when it runs locally", async () => {
    recordMemoryManifests(1);
    localPick();
    setHostLists({ awayConnectivity: "connectable", leases: [] });
    const picked = buildEnvironmentClient({
      hostId: AWAY_HOST_ID,
      handlers: {
        ...memoriesHandlers("env-g"),
        "environment.status": () =>
          environmentStatusFixture({
            planes: { records: "local", broker: "local", room: "local" },
            principal: null,
            bindingGeneration: null,
            desiredRevision: null,
            receivedRevision: null,
            appliedRevision: null,
          }),
        "config.agentMemories.get": () => ({
          enabled: false,
          revision: null,
          environmentId: null,
        }),
        "config.agentMemories.set": (request) => ({
          enabled: request.enabled,
          state: "local_only",
        }),
      },
    });
    world.clients.set(AWAY_HOST_ID, picked.client);
    const harness = mountWindowHost(memoriesHandlers("env-window"));
    render(settingsPage(harness, "agent-memories"));

    const toggle = await screen.findByRole("switch", { name: MEMORIES_SWITCH });
    await waitFor(() => {
      expect(toggle.getAttribute("aria-checked")).toBe("false");
      expect(toggle.hasAttribute("disabled")).toBe(false);
    });
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(sentTo(picked.messenger, "config.agentMemories.set")).toEqual([
        "config.agentMemories.set",
      ]),
    );
    await waitFor(() =>
      expect(toggle.getAttribute("aria-checked")).toBe("true"),
    );
    expect(sentTo(harness.messenger, "config.agentMemories")).toEqual([]);
  });

  it("does not send a modern bound save to either computer when the binding cannot be read", async () => {
    recordMemoryManifests(1);
    localPick();
    setHostLists({ awayConnectivity: "connectable", leases: [] });
    const picked = buildEnvironmentClient({
      hostId: AWAY_HOST_ID,
      handlers: {
        ...memoriesHandlers("env-g"),
        "config.agentMemories.get": () => ({
          enabled: false,
          revision: 5,
          environmentId: "env-g",
          itemRevision: 1,
        }),
      },
    });
    world.clients.set(AWAY_HOST_ID, picked.client);
    const harness = mountWindowHost(memoriesHandlers("env-window"));
    render(settingsPage(harness, "agent-memories"));

    const toggle = await screen.findByRole("switch", {
      name: MEMORIES_SWITCH,
    });
    await waitFor(() => {
      expect(toggle.getAttribute("aria-checked")).toBe("false");
      expect(toggle.hasAttribute("disabled")).toBe(false);
    });
    fireEvent.click(toggle);
    await waitFor(() => {
      const mutations = harness.queryClient.getMutationCache().getAll();
      expect(mutations.length).toBeGreaterThan(0);
      expect(mutations.at(-1)?.state.status).toBe("error");
      expect(mutations.at(-1)?.state.error).toBeInstanceOf(
        ConfigurationNotReadError,
      );
    });
    expect(sentTo(picked.messenger, "config.agentMemories.set")).toEqual([]);
    expect(sentTo(harness.messenger, "config.agentMemories")).toEqual([]);
    expect(
      harness.cloudRequests.filter(
        (request) =>
          request.url.includes("/items/") &&
          (request.method === "PUT" || request.method === "DELETE"),
      ),
    ).toEqual([]);
  });

  it("shows the away notice, and sends neither computer a memories request, when the picked one is listed offline", async () => {
    recordRegionManifests();
    localPick();
    setHostLists({ awayConnectivity: "offline", leases: [] });
    const away = awayClient();
    world.clients.set(AWAY_HOST_ID, away.client);
    const harness = mountWindowHost(memoriesHandlers("env-window"));
    render(settingsPage(harness, "agent-memories"));

    await screen.findByTestId("host-scope-unreachable");
    expectAwayNotice();
    expect(screen.queryByRole("switch", { name: MEMORIES_SWITCH })).toBeNull();
    expect(sentTo(away.messenger, "config.agentMemories")).toEqual([]);
    expect(sentTo(harness.messenger, "config.agentMemories")).toEqual([]);
  });
});

/** G is in neither list; the window's own computer is the only one left. */
function removeAwayComputer(listsFailed: boolean): void {
  world.registry = [listItem(WINDOW_HOST_ID, "connectable")];
  world.directory = [mockLocalHostEntry];
  world.activeHostId = WINDOW_HOST_ID;
  world.options = null;
  world.listsFailed = listsFailed;
}

describe("Local pick of a computer that left the account: Memories", () => {
  it("shows the same page on Personal, and asks the removed computer nothing", async () => {
    recordRegionManifests();
    localPick();
    removeAwayComputer(false);
    const away = awayClient();
    world.clients.set(AWAY_HOST_ID, away.client);
    const harness = mountWindowHost(memoriesHandlers("env-window"));
    render(settingsPage(harness, "agent-memories"));

    await waitFor(() => {
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        PERSONAL_PICK,
      );
    });
    expect(screen.queryByTestId("host-scope-vanished")).toBeNull();
    expect(sentTo(away.messenger, "config.agentMemories")).toEqual([]);
  });

  it("keeps the pick while the account's host list could not be read", async () => {
    recordRegionManifests();
    localPick();
    removeAwayComputer(true);
    const harness = mountWindowHost(memoriesHandlers("env-window"));
    render(settingsPage(harness, "agent-memories"));

    await screen.findByTestId("host-scope-lists-failed");
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "local",
      hostId: AWAY_HOST_ID,
      hostName: AWAY_HOST_NAME,
    });
  });
});

describe("A computer chosen inside a configuration that left the account: Memories", () => {
  const AWAY_CHOICE = { hostId: AWAY_HOST_ID, name: AWAY_HOST_NAME };
  const TEAM = environmentPickValue({
    kind: "team",
    environmentId: "env-team",
  });

  function chooseAwayInPersonalAndTeam(): void {
    useSettingsEnvironmentPickStore.setState({ pick: PERSONAL_PICK });
    useSettingsHostScopeStore.setState({
      hostByEnvironment: { personal: AWAY_CHOICE, [TEAM]: AWAY_CHOICE },
    });
  }

  it("drops it from every configuration, which stays picked and opens with none chosen", async () => {
    recordRegionManifests();
    chooseAwayInPersonalAndTeam();
    removeAwayComputer(false);
    const away = awayClient();
    world.clients.set(AWAY_HOST_ID, away.client);
    const harness = mountWindowHost(memoriesHandlers("env-window"));
    render(settingsPage(harness, "agent-memories"));

    await waitFor(() => {
      expect(chosenInside()).toEqual({});
    });
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
      PERSONAL_PICK,
    );
    expect(screen.queryByTestId("host-scope-vanished")).toBeNull();
    expect(sentTo(away.messenger, "config.agentMemories")).toEqual([]);
  });

  it("drops it the same way when a reload restored it", async () => {
    recordRegionManifests();
    removeAwayComputer(false);
    const away = awayClient();
    world.clients.set(AWAY_HOST_ID, away.client);
    const harness = mountWindowHost(memoriesHandlers("env-window"));
    const userId = useAuthStore.getState().contextMetadata?.userId ?? null;
    window.localStorage.setItem(
      settingsEnvironmentPickKey(userId, browserTabId()),
      JSON.stringify({
        state: {
          pick: PERSONAL_PICK,
          host: { environment: "personal", ...AWAY_CHOICE },
        },
        version: 1,
      }),
    );
    render(
      <>
        <SettingsEnvironmentPickPersistLifecycleBridge />
        {settingsPage(harness, "agent-memories")}
      </>,
    );

    await waitFor(() => {
      expect(chosenInside()).toEqual({});
    });
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
      PERSONAL_PICK,
    );
    expect(screen.queryByTestId("host-scope-vanished")).toBeNull();
    expect(sentTo(away.messenger, "config.agentMemories")).toEqual([]);
  });

  it("drops only that entry, keeping a choice made after the page rendered", () => {
    recordRegionManifests();
    chooseAwayInPersonalAndTeam();
    removeAwayComputer(false);
    const harness = mountWindowHost(memoriesHandlers("env-window"));
    const windowChoice = { hostId: WINDOW_HOST_ID, name: "Window computer" };
    const OTHER_TEAM = environmentPickValue({
      kind: "team",
      environmentId: "env-other-team",
    });
    // Lands after the page rendered and before its effects ran.
    function LaterChoice(): null {
      useLayoutEffect(() => {
        useSettingsHostScopeStore.setState((state) => ({
          hostByEnvironment: {
            ...state.hostByEnvironment,
            personal: windowChoice,
            [OTHER_TEAM]: windowChoice,
          },
        }));
      }, []);
      return null;
    }

    render(
      <>
        {settingsPage(harness, "agent-memories")}
        <LaterChoice />
      </>,
    );

    expect(chosenInside()).toEqual({
      personal: windowChoice,
      [OTHER_TEAM]: windowChoice,
    });
  });

  it("keeps it while the account's host list could not be read", () => {
    recordRegionManifests();
    chooseAwayInPersonalAndTeam();
    removeAwayComputer(true);
    const harness = mountWindowHost(memoriesHandlers("env-window"));
    render(settingsPage(harness, "agent-memories"));

    expect(chosenInside()).toEqual({
      personal: AWAY_CHOICE,
      [TEAM]: AWAY_CHOICE,
    });
  });
});

describe("A computer chosen inside a configuration that stops running it: Host page", () => {
  it("stays on the team and shows its remaining computer when the one it showed leaves the account", async () => {
    recordRegionManifests();
    answerMembers(AWAY_HOST_ID, OTHER_HOST_ID);
    setAccountComputers({ awayListed: true, awayConnectivity: "connectable" });
    const { view, tree } = await renderLiveOnTeamShowingAway();
    const page = watchPage();

    // The team still names it: only the account's lists decide here.
    setAccountComputers({ awayListed: false, awayConnectivity: "offline" });
    view.rerender(tree());

    await showsHost(OTHER_HOST_NAME);
    await waitFor(() => {
      expect(chosenInside()[TEAM_KEY]).toBeUndefined();
      expect(savedHost()).toBeNull();
    });
    expectTeamPicked();
    // Held until the team's answer confirmed the removal: no notice, and no
    // computer but D once the choice is dropped.
    expect(page.notices()).toEqual([]);
    expect(page.hostNames()).toEqual([OTHER_HOST_NAME]);
  });

  it("does the same when a reload restored the computer that left the account", async () => {
    recordRegionManifests();
    answerMembers(AWAY_HOST_ID, OTHER_HOST_ID);
    setAccountComputers({ awayListed: false, awayConnectivity: "offline" });
    saveRestorableChoice(browserTabId());
    const { tree } = mountHostPage(true);
    render(tree());

    await showsHost(OTHER_HOST_NAME);
    await waitFor(() => {
      expect(chosenInside()[TEAM_KEY]).toBeUndefined();
      expect(savedHost()).toBeNull();
    });
    expectTeamPicked();
  });

  it("keeps the choice, and stays on that computer, while it is listed offline", async () => {
    recordRegionManifests();
    // The cloud's row for G says it is not reachable; the team still runs it.
    listAnswer.unreachable = new Set([AWAY_HOST_ID]);
    answerMembers(AWAY_HOST_ID, OTHER_HOST_ID);
    setAccountComputers({ awayListed: true, awayConnectivity: "offline" });
    const { harness } = await renderLiveOnTeamShowingAway();

    await waitFor(() => {
      expect(harness.paramsOf("environment.host.list")).toContainEqual({
        environmentId: TEAM_ID,
      });
    });
    expectTeamPicked();
    expect(shownHostName()).toBe(AWAY_HOST_NAME);
    expect(chosenInside()).toEqual({ [TEAM_KEY]: CHOICE });
    expect(savedHost()).toEqual(SAVED_CHOICE);
  });

  it("reads no configuration's computers from a page without the Environment picker when no team computer is chosen", async () => {
    recordRegionManifests();
    answerMembers(AWAY_HOST_ID, OTHER_HOST_ID);
    setAccountComputers({ awayListed: true, awayConnectivity: "connectable" });
    useSettingsEnvironmentPickStore.getState().setPick(PERSONAL_PICK);
    // A choice kept for a team the person is not on is not read either.
    useSettingsHostScopeStore.setState({
      hostByEnvironment: { [TEAM_KEY]: CHOICE },
    });
    const { harness, generalTree } = mountHostPage(false);
    render(generalTree());

    await waitFor(() => {
      expect(
        document.querySelector("[data-settings-panel-shell]"),
      ).not.toBeNull();
    });
    await waitFor(() => {
      expect(harness.queryClient.isFetching()).toBe(0);
    });
    // Nothing on General names a configuration's computers, so the upkeep's
    // own read of a team's list, or of Personal's, is the only one there
    // could be.
    expect(harness.paramsOf("environment.host.list")).toEqual([]);
    expect(harness.paramsOf("environment.list")).toEqual([]);
  });

  it("Personal keeps its page, its notice and its choice when the computer leaves Personal but stays in the account", async () => {
    recordRegionManifests();
    answerPersonalMembers(OTHER_HOST_ID);
    setAccountComputers({ awayListed: true, awayConnectivity: "connectable" });
    useSettingsEnvironmentPickStore.getState().setPick(PERSONAL_PICK);
    useSettingsHostScopeStore.setState({
      hostByEnvironment: { personal: CHOICE },
    });
    const { tree } = mountHostPage(false);
    render(tree());

    const notice = await screen.findByTestId("host-scope-vanished");
    expect(
      within(notice).getByText(`${AWAY_HOST_NAME} is no longer here.`),
    ).not.toBeNull();
    expect(screen.getByTestId("host-scope-forget-vanished")).not.toBeNull();
    expect(chosenInside()).toEqual({ personal: CHOICE });
  });
});
