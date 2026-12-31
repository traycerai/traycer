import { vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  createElement,
  Fragment,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import type { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import {
  authnAnswer,
  controlTeamSignIn,
  hostIdsOf,
  poolSource,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import type { EnvironmentHostListResponseV13 } from "@traycer/protocol/host/environment/contracts";
import {
  BATCH_UPDATE_CONCURRENCY,
  type HostBatchUpdateReceipt,
} from "@/components/settings/hosts/hosts-batch-update";
import { recordAnsweredVersionPolicy } from "@/hooks/environment/answered-version-policies";
import { useEnvironmentHostLists } from "@/hooks/environment/use-environment-host-lists-query";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { hostQueryKeys, sandboxQueryKeys, uiQueryKeys } from "@/lib/query-keys";
import { hostOverrideQueryKeys } from "@/lib/query-keys/host-override-keys";
import { observationFromStatus } from "@/lib/host/fleet-update/borrowed-status-read";
import {
  hostUpdateAttempt,
  parkedHostStatus,
  selectHostOverviewTab,
} from "@/components/settings/panels/__tests__/host-overview-test-support";
import {
  answerUpdateInstall,
  expectNullBoundReads,
  registerSweepHarness,
  renderSection,
  settle,
  sweepHarness,
  sweepTree,
} from "./settings-cloud-sweep-support";
import { sweepHostOptions } from "./settings-cloud-sweep-hosts";
import {
  ConfigurationSourceContext,
  type ConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useHostsPageStore } from "@/stores/settings/hosts-page-store";
import { LAPTOP_ID, STUDIO_ID } from "./settings-cloud-sweep-record";
import { SettingsPanelForSection } from "@/components/settings/settings-modal-content";
import { environmentCloudQuery } from "@/hooks/environment/use-environment-cloud";
import { installListLayout } from "@/components/settings/hosts/__tests__/hosts-list-layout";

vi.mock(
  "@traycer-clients/shared/host-client/host-rpc-routing",
  async (original) => {
    const actual =
      await original<
        typeof import("@traycer-clients/shared/host-client/host-rpc-routing")
      >();
    const { recordingRouting } = await import("./settings-cloud-sweep-record");
    return { ...actual, ...recordingRouting(actual) };
  },
);
vi.mock("@/hooks/host/use-host-stream-client-for", async (original) => {
  const actual =
    await original<typeof import("@/hooks/host/use-host-stream-client-for")>();
  const { recordingStreamBinding } =
    await import("./settings-cloud-sweep-record");
  return {
    ...actual,
    useHostStreamClientFor: recordingStreamBinding(
      actual.useHostStreamClientFor,
    ),
  };
});
vi.mock("@/hooks/host/use-host-queries", async (original) => {
  const actual =
    await original<typeof import("@/hooks/host/use-host-queries")>();
  const { recordingQueries } = await import("./settings-cloud-sweep-record");
  return {
    ...actual,
    useHostQueries: recordingQueries(actual.useHostQueries),
    useHostQueriesWithResponseMap: recordingQueries(
      actual.useHostQueriesWithResponseMap,
    ),
  };
});
vi.mock("@/hooks/host/use-host-query", async (original) => {
  const actual = await original<typeof import("@/hooks/host/use-host-query")>();
  const { recordingRead } = await import("./settings-cloud-sweep-record");
  return {
    ...actual,
    useHostQuery: recordingRead(actual.useHostQuery),
    useHostQueryWithResponseMap: recordingRead(
      actual.useHostQueryWithResponseMap,
    ),
  };
});
vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { sweepHostOptions } = await import("./settings-cloud-sweep-hosts");
  const { STUDIO_ID: studioId } = await import("./settings-cloud-sweep-record");
  const { sandboxHostListItemFixture } =
    await import("@/hooks/sandboxes/__tests__/sandbox-fixtures");
  const options = sweepHostOptions();
  // Studio is in the account's registry, so its Overview draws Auto-update.
  const hosts = options.hosts.map((host) =>
    host.hostId === studioId
      ? {
          ...host,
          item: {
            ...sandboxHostListItemFixture(studioId, null, false),
            displayName: "Studio",
            kind: "personal" as const,
          },
        }
      : host,
  );
  return { useHostOptions: () => ({ ...options, hosts }) };
});
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (original) => ({
  ...(await original<typeof import("@/hooks/chats/use-cloud-chat-queries")>()),
  useCloudChatViewerId: () => "user-me",
}));

const PERSONAL_ENVIRONMENT_ID = "env-personal";
const BEHIND = "1.4.1";
/** Studio's live version in the harness, so Studio is the one host up to date. */
const LATEST = studioVersion();
const AWAKE = "sandbox-awake";
const RESTING = "sandbox-resting";
const AUTOMATION = "sandbox-automation";
const STOPPED = "sandbox-stopped";
const HOST_LIST_METHOD = "environment.host.list";

function studioVersion(): string {
  const studio = sweepHostOptions().hosts.find(
    (host) => host.hostId === STUDIO_ID,
  );
  const version = studio?.version ?? null;
  if (version === null) throw new Error("the harness has no Studio version");
  return version;
}

interface InventoryHost {
  readonly hostId: string;
  readonly hostName: string;
  readonly hostKind: "personal" | "sandbox";
  readonly online: boolean;
  readonly appVersion: string | null;
  readonly sandboxState: SandboxSummary["state"] | null;
  readonly automation: boolean;
}

const STUDIO: InventoryHost = {
  hostId: STUDIO_ID,
  hostName: "Studio",
  hostKind: "personal",
  online: true,
  appVersion: LATEST,
  sandboxState: null,
  automation: false,
};

const SANDBOXES: readonly InventoryHost[] = [
  {
    hostId: AWAKE,
    hostName: "awake-box",
    hostKind: "sandbox",
    online: true,
    appVersion: BEHIND,
    sandboxState: "awake",
    automation: false,
  },
  {
    hostId: RESTING,
    hostName: "resting-box",
    hostKind: "sandbox",
    online: false,
    appVersion: BEHIND,
    sandboxState: "suspended",
    automation: false,
  },
  {
    hostId: AUTOMATION,
    hostName: "auto-box",
    hostKind: "sandbox",
    online: true,
    appVersion: BEHIND,
    sandboxState: "awake",
    automation: true,
  },
  {
    hostId: STOPPED,
    hostName: "stopped-box",
    hostKind: "sandbox",
    online: false,
    appVersion: BEHIND,
    sandboxState: "stopped",
    automation: false,
  },
];

/** One host-list request held until the test lets it answer. */
interface HeldRead {
  /** Resolves once the request is out. */
  readonly sent: Promise<void>;
  /** Answers with the hosts as authn read them when the request was sent. */
  readonly release: () => void;
}

/**
 * authn's `GET /environments/:id/hosts?include=…inventory`: each host's
 * version, its stored desired version and its sandbox state. A held request
 * answers with what authn held when it was sent.
 */
class InventoryServer {
  readonly desired = new Map<string, string>();
  readonly latestByHost = new Map<string, string>();
  readonly failedPolicies = new Set<string>();
  readonly autoUpdate = new Set<string>();
  private hosts: readonly InventoryHost[];
  private readonly latest: string;
  private readonly holds: Array<{
    readonly sent: () => void;
    readonly released: Promise<void>;
  }> = [];

  constructor(hosts: readonly InventoryHost[], latest: string) {
    this.hosts = hosts;
    this.latest = latest;
  }

  current(): readonly InventoryHost[] {
    return this.hosts;
  }

  reportAwake(hostId: string, appVersion: string | null): void {
    this.hosts = this.hosts.map((host) =>
      host.hostId === hostId
        ? { ...host, online: true, sandboxState: "awake", appVersion }
        : host,
    );
  }

  holdNext(): HeldRead {
    const sent = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    onTestFinished(() => released.resolve());
    this.holds.push({ sent: sent.resolve, released: released.promise });
    return { sent: sent.promise, release: released.resolve };
  }

  async answer(): Promise<EnvironmentTransportAnswer> {
    const snapshot = authnAnswer(200, { hosts: this.rows() });
    const held = this.holds.shift();
    if (held !== undefined) {
      held.sent();
      await held.released;
    }
    return snapshot;
  }

  private rows(): unknown[] {
    return this.hosts.map((host) => ({
      hostId: host.hostId,
      hostName: host.hostName,
      hostKind: host.hostKind,
      reportedAt: 1,
      online: host.online,
      purgePending: false,
      items: [],
      hasLocalRow: false,
      enrolledByUserId: "user-me",
      boundAt: 1,
      hostPlatform: "linux",
      appVersion: host.appVersion,
      desiredVersion: this.desired.get(host.hostId) ?? null,
      updatePolicy: this.autoUpdate.has(host.hostId) ? "auto" : "manual",
      updatesExternallyManaged: host.automation,
      sandboxState: host.sandboxState,
      overrideCount: 0,
      latestAvailableVersion: this.latestByHost.get(host.hostId) ?? this.latest,
    }));
  }
}

function sandboxRows(hosts: readonly InventoryHost[]): SandboxSummary[] {
  return hosts.flatMap((host) =>
    host.sandboxState === null
      ? []
      : [
          sandboxSummaryFixture({
            id: `sbx-${host.hostId}`,
            hostId: host.hostId,
            displayName: host.hostName,
            state: host.sandboxState,
            kind: host.automation ? "automation" : "agent",
            environmentId: PERSONAL_ENVIRONMENT_ID,
          }),
        ],
  );
}

interface Venue {
  readonly harness: TeamPageHarness;
  readonly server: InventoryServer;
  /** `hostId:version` for each version-policy write, in order. */
  readonly policyWrites: string[];
  /** Sandbox ids written through the team sandbox route. */
  readonly teamRouteWrites: string[];
  /** For each write, the `host.update.install` requests already sent. */
  readonly installsBeforeWrite: Map<string, number>;
  /** Holds this host's next policy write with a `sent` signal and `release`. */
  readonly holdWriteGate: (hostId: string) => HeldRead;
}

function serveHosts(hosts: readonly InventoryHost[], latest: string): Venue {
  const harness = sweepHarness();
  const server = new InventoryServer(hosts, latest);
  harness.cloudResponses.set(
    `GET /api/v3/environments/${PERSONAL_ENVIRONMENT_ID}/hosts`,
    () => server.answer(),
  );
  harness.auth.listSandboxes = () =>
    Promise.resolve({
      kind: "ok",
      response: { sandboxes: sandboxRows(server.current()) },
    });
  const policyWrites: string[] = [];
  const teamRouteWrites: string[] = [];
  const installsBeforeWrite = new Map<string, number>();
  const heldWrites = new Map<
    string,
    { readonly sent: () => void; readonly released: Promise<void> }
  >();
  vi.spyOn(harness.auth, "updateHostVersionPolicy").mockImplementation(
    async (hostId, input) => {
      installsBeforeWrite.set(
        hostId,
        hostIdsOf(harness, "host.update.install").length,
      );
      const version = input.desiredVersion ?? null;
      if (version !== null) policyWrites.push(`${hostId}:${version}`);
      if (server.failedPolicies.has(hostId))
        throw new Error("policy write failed");
      const held = heldWrites.get(hostId);
      heldWrites.delete(hostId);
      if (held !== undefined) {
        held.sent();
        await held.released;
      }
      if (version !== null) server.desired.set(hostId, version);
      if (input.updatePolicy === "auto") server.autoUpdate.add(hostId);
      if (input.updatePolicy === "manual") server.autoUpdate.delete(hostId);
      return {
        kind: "ok",
        result: {
          hostId,
          updatePolicy: server.autoUpdate.has(hostId) ? "auto" : "manual",
          desiredVersion: server.desired.get(hostId) ?? null,
        },
      };
    },
  );
  vi.spyOn(harness.auth, "updateSandboxVersionPolicy").mockImplementation(
    (sandboxId) => {
      teamRouteWrites.push(sandboxId);
      return Promise.resolve({ kind: "unauthorized" });
    },
  );
  return {
    harness,
    server,
    policyWrites,
    teamRouteWrites,
    installsBeforeWrite,
    holdWriteGate: (hostId) => {
      const sent = Promise.withResolvers<void>();
      const gate = Promise.withResolvers<void>();
      onTestFinished(() => gate.resolve());
      heldWrites.set(hostId, { sent: sent.resolve, released: gate.promise });
      return { sent: sent.promise, release: gate.resolve };
    },
  };
}

function isHostList(queryKey: readonly unknown[]): boolean {
  return hostQueryKeys.matchesMethodOnAnyHost(queryKey, HOST_LIST_METHOD);
}

/** A host-list read sent now; resolves once its answer is in the cache. */
function readHostList(client: QueryClient): Promise<void> {
  return client.refetchQueries({
    predicate: (query) => isHostList(query.queryKey),
  });
}

/**
 * Resolves when the version-policy mutation `name` (the Update N hosts batch,
 * or one host's switch) has settled; its answer is recorded by then.
 */
function policyMutationSettled(
  client: QueryClient,
  name: "updateHostVersionPolicyBatch" | "updateHostVersionPolicy",
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const unsubscribe = client.getMutationCache().subscribe((event) => {
      if (event.type !== "updated") return;
      if (event.mutation.options.mutationKey?.[1] !== name) return;
      const { status } = event.mutation.state;
      if (status === "success") {
        unsubscribe();
        resolve(event.mutation.state.data);
      } else if (status === "error") {
        unsubscribe();
        reject(new Error(`${name} failed`));
      }
    });
    onTestFinished(unsubscribe);
  });
}

/** Resolves once a cached host list holds `version` as `hostId`'s desired version. */
function desiredOnCachedList(
  client: QueryClient,
  hostId: string,
  version: string,
): Promise<void> {
  return new Promise((resolve) => {
    const check = (): void => {
      const lists = client.getQueriesData<EnvironmentHostListResponseV13>({
        predicate: (query) => isHostList(query.queryKey),
      });
      const written = lists.some(([, data]) =>
        (data?.hosts ?? []).some(
          (host) => host.hostId === hostId && host.desiredVersion === version,
        ),
      );
      if (!written) return;
      unsubscribe();
      resolve();
    };
    const unsubscribe = client.getQueryCache().subscribe(check);
    onTestFinished(unsubscribe);
    check();
  });
}

/** The version line on Studio's Overview, which the page opens beside the list. */
function studioLine(): string | null {
  return screen.getByTestId(`host-update-line-${STUDIO_ID}`).textContent;
}

function batchButton(): HTMLElement | null {
  return screen.queryByTestId("hosts-update-batch-button");
}

/** Host-list and sandbox-list reads sent now; resolves once both answered. */
async function readLists(client: QueryClient): Promise<void> {
  await Promise.all([
    readHostList(client),
    client.refetchQueries({ queryKey: sandboxQueryKeys.listAll() }),
  ]);
}

function openBatchDialog(): HTMLElement {
  act(() => {
    fireEvent.click(screen.getByTestId("hosts-update-batch-button"));
  });
  return screen.getByTestId("hosts-batch-update-dialog");
}

function targetRows(dialog: HTMLElement): Array<string | null> {
  const targets = within(dialog).getByTestId("hosts-batch-update-targets");
  return [...targets.querySelectorAll("li")].map((item) => item.textContent);
}

/** The release after Studio's, so Studio, online, is behind it. */
const NEXT = LATEST.replace(/\d+$/, (patch) => String(Number(patch) + 1));
const SPARE_ONE = "sandbox-spare-one";
const SPARE_TWO = "sandbox-spare-two";

function spare(hostId: string, hostName: string): InventoryHost {
  return {
    hostId,
    hostName,
    hostKind: "sandbox",
    online: false,
    appVersion: BEHIND,
    sandboxState: "stopped",
    automation: false,
  };
}

/**
 * Studio online and behind, one awake sandbox behind, and two stopped
 * sandboxes that start later. Studio's install is accepted.
 */
function serveComputerFleet(): Venue {
  const venue = serveHosts(
    [
      STUDIO,
      ...SANDBOXES.filter((host) => host.hostId === AWAKE),
      spare(SPARE_ONE, "spare-one"),
      spare(SPARE_TWO, "spare-two"),
    ],
    NEXT,
  );
  answerUpdateInstall(() =>
    Promise.resolve({ outcome: "accepted", attemptId: null }),
  );
  return venue;
}

async function startSpares(venue: Venue): Promise<void> {
  venue.server.reportAwake(SPARE_ONE, BEHIND);
  venue.server.reportAwake(SPARE_TWO, BEHIND);
  await act(() => readLists(venue.harness.queryClient));
}

const sidebarReader = {
  rerender: (): void => {
    throw new Error("the sidebar's reader has not mounted");
  },
};

/** The settings sidebar's reader of every environment's host list, here Personal's. */
function SidebarReader(): ReactNode {
  const [, setTurn] = useState(0);
  useEffect(() => {
    sidebarReader.rerender = () => setTurn((turn) => turn + 1);
  }, []);
  useEnvironmentHostLists([PERSONAL_ENVIRONMENT_ID], true, "left-out");
  return null;
}

/**
 * The Hosts section with the sidebar's reader of the same host list beside
 * it, as the desktop shell mounts them. TanStack keeps one query per key, run
 * by the fetch function of whichever reader rendered last.
 */
async function renderHostsBesideSidebar(): Promise<void> {
  expectNullBoundReads("host");
  render(
    sweepTree(
      createElement(
        Fragment,
        null,
        createElement(SettingsPanelForSection, { section: "host" }),
        createElement(SidebarReader),
      ),
    ),
  );
  await settle();
}

// The desktop shell draws the list and the open host's Overview side by side.
registerSweepHarness("desktop");
afterEach(() => {
  cleanup();
  useHostsPageStore.getState().reset();
  vi.restoreAllMocks();
});

describe("Update N hosts on the Hosts page", () => {
  it("hides the selected detail and batch action on no match, then restores them on clear", async () => {
    serveHosts(
      [
        STUDIO,
        ...SANDBOXES,
        ...Array.from({ length: 5 }, (_, index) =>
          spare(`extra-${index}`, `extra-${index}`),
        ),
      ],
      NEXT,
    );
    await renderSection("host");
    const search = screen.getByTestId("hosts-search-input");
    expect(screen.getByTestId("host-identity-card")).toBeTruthy();
    expect(batchButton()?.textContent).toContain("Update 3 hosts");
    fireEvent.change(search, { target: { value: "zz_no_match_793" } });
    await settle();
    expect(screen.queryByTestId("hosts-detail-pane")).toBeNull();
    expect(batchButton()).toBeNull();
    fireEvent.click(screen.getByTestId("hosts-search-clear"));
    await settle();
    expect(screen.getByTestId("host-identity-card").textContent).toContain(
      "Studio",
    );
    expect(batchButton()?.textContent).toContain("Update 3 hosts");
  });

  it.each([false, true])(
    "keeps the selected computer when clearing a suspended result, clicked %s",
    async (click) => {
      onTestFinished(installListLayout());
      // The harness's second registered host is the last guest in this fleet.
      const guests = Array.from({ length: 9 }, (_, index) => ({
        ...spare(
          index === 8 ? LAPTOP_ID : `guest-${index}`,
          index === 8 ? "Laptop" : `guest-${index}`,
        ),
        sandboxState: "suspended" as const,
      }));
      serveHosts([STUDIO, ...guests], NEXT);
      await renderSection("host");
      const search = screen.getByTestId("hosts-search-input");
      fireEvent.change(search, { target: { value: "Laptop" } });
      await settle();
      const hit = screen.getByTestId(`hosts-list-row-${LAPTOP_ID}`);
      if (click) fireEvent.click(hit);
      await settle();
      fireEvent.click(screen.getByTestId("hosts-search-clear"));
      await settle();
      expect(
        screen
          .getByTestId("hosts-segment-sandboxes")
          .getAttribute("aria-selected"),
      ).toBe(String(click));
      expect(
        screen
          .getByTestId(`hosts-list-row-${click ? LAPTOP_ID : STUDIO_ID}`)
          .getAttribute("aria-current"),
      ).toBe("true");
    },
  );

  it("confirms only the updateable hosts in the search even when another computer can update", async () => {
    const { harness, policyWrites } = serveHosts(
      [
        STUDIO,
        ...SANDBOXES,
        ...Array.from({ length: 5 }, (_, index) =>
          spare(`extra-${index}`, `extra-${index}`),
        ),
      ],
      NEXT,
    );
    await renderSection("host");
    const search = screen.getByTestId("hosts-search-input");
    fireEvent.change(search, { target: { value: "Studio" } });
    await settle();
    expect(batchButton()).toBeNull();
    fireEvent.change(search, { target: { value: "-box" } });
    await settle();
    expect(batchButton()?.textContent).toContain("Update 2 hosts");
    const dialog = openBatchDialog();
    expect(targetRows(dialog)).toHaveLength(2);
    expect(dialog.textContent).not.toContain("Studio");
    await act(() => readHostList(harness.queryClient));
    const settled = policyMutationSettled(
      harness.queryClient,
      "updateHostVersionPolicyBatch",
    );
    fireEvent.click(within(dialog).getByTestId("hosts-batch-update-confirm"));
    await act(() => settled);
    expect([...policyWrites].sort()).toEqual([
      `${AWAKE}:${NEXT}`,
      `${RESTING}:${NEXT}`,
    ]);
    expect(hostIdsOf(harness, "host.update.install")).toEqual([]);
    fireEvent.change(search, { target: { value: "" } });
  });

  it("keeps both settings links inherited when only a retired skill row remains", async () => {
    onTestFinished(installListLayout());
    const { harness } = serveHosts([STUDIO], NEXT);
    harness.cloudResponses.set(
      `GET /api/v3/environments/${PERSONAL_ENVIRONMENT_ID}/host-overrides/summary`,
      () =>
        authnAnswer(200, {
          hosts: [
            {
              hostId: STUDIO_ID,
              overrideRevision: "1",
              entries: [
                { kind: "host_skill", key: "retired", effectiveEnvOs: null },
              ],
            },
          ],
        }),
    );
    await renderSection("host");
    for (const tab of ["providers", "variables"]) {
      await waitFor(() =>
        expect(
          screen.getByTestId("host-settings-link-" + tab).textContent,
        ).toContain("From Personal"),
      );
    }
  });
  it("drops a host from the filtered list and batch when its last own setting clears", async () => {
    onTestFinished(installListLayout());
    const { harness } = serveHosts([STUDIO, ...SANDBOXES], NEXT);
    let studioOwnsCli = true;
    harness.cloudResponses.set(
      `GET /api/v3/environments/${PERSONAL_ENVIRONMENT_ID}/host-overrides/summary`,
      () =>
        authnAnswer(200, {
          hosts: [STUDIO_ID, AWAKE, RESTING].map((hostId) => ({
            hostId,
            overrideRevision: "1",
            entries:
              hostId === STUDIO_ID && !studioOwnsCli
                ? [
                    {
                      kind: "host_mcp_server",
                      key: "codex:node_repl",
                      effectiveEnvOs: null,
                      origin: "provider_config",
                    },
                  ]
                : [{ kind: "cli_path", key: "codex", effectiveEnvOs: null }],
          })),
        }),
    );
    await renderSection("host");
    act(() => useHostsPageStore.getState().setOwnOnly(true));
    expect(batchButton()?.textContent).toContain("Update 3 hosts");
    studioOwnsCli = false;
    await act(() =>
      harness.queryClient.refetchQueries({
        queryKey: hostOverrideQueryKeys.summary(
          PERSONAL_ENVIRONMENT_ID,
          "user-me",
        ),
      }),
    );
    expect(screen.queryByTestId(`hosts-list-row-${STUDIO_ID}`)).toBeNull();
    expect(batchButton()?.textContent).toContain("Update 2 hosts");
    expect(targetRows(openBatchDialog())).toEqual([
      `awake-boxTraycer ${BEHIND} · Awake`,
      `resting-boxTraycer ${BEHIND} · Suspended · updates when it resumes`,
    ]);
  });

  it("waits for a release and warns only for the personal computer taking the fallback", async () => {
    onTestFinished(installListLayout());
    const options = sweepHostOptions();
    const scope =
      await import("@/components/settings/host-scope/use-host-options");
    const hosts = options.hosts.map((host) => ({
      ...host,
      // The registry can identify a team computer before its owner is listed.
      kind: host.hostId === STUDIO_ID ? ("machine" as const) : host.kind,
      updateState: "available" as const,
    }));
    vi.spyOn(scope, "useHostOptions").mockReturnValue({
      ...options,
      hosts,
      readHosts: () => hosts,
    });
    const laptop = { ...STUDIO, hostId: LAPTOP_ID, hostName: "Laptop" };
    const { harness, server } = serveHosts([STUDIO, laptop], "");
    await renderSection("host");
    for (const hostId of [STUDIO_ID, LAPTOP_ID]) {
      expect(
        screen.getByTestId(`hosts-list-row-update-${hostId}`),
      ).toBeTruthy();
    }
    expect(batchButton()).toBeNull();

    const release = "2.0.0";
    server.latestByHost.set(STUDIO_ID, release);
    await act(() => readHostList(harness.queryClient));
    const dialog = openBatchDialog();
    server.latestByHost.clear();
    await act(() => readHostList(harness.queryClient));
    expect(batchButton()).toBeNull();
    expect(
      within(dialog).getByRole("heading", {
        name: `Update 2 hosts to Traycer ${release}`,
      }),
    ).toBeTruthy();
    expect(within(dialog).getByText(/desktop and phone apps/).textContent).toBe(
      "First update the Traycer desktop and phone apps you use with Laptop. Older apps will no longer connect to it.",
    );
    const settled = policyMutationSettled(
      harness.queryClient,
      "updateHostVersionPolicyBatch",
    );
    answerUpdateInstall(() =>
      Promise.resolve({ outcome: "accepted", attemptId: null }),
    );
    fireEvent.click(within(dialog).getByTestId("hosts-batch-update-confirm"));
    await act(() => settled);
    expect(server.desired).toEqual(
      new Map([
        [STUDIO_ID, release],
        [LAPTOP_ID, release],
      ]),
    );
  });

  it("counts and names the awake and suspended sandboxes, writes only their version policy, and stays gone once the answer lands", async () => {
    const { harness, server, policyWrites, teamRouteWrites } = serveHosts(
      [STUDIO, ...SANDBOXES],
      LATEST,
    );
    await renderSection("host");

    const button = batchButton();
    expect(button?.textContent).toContain("Update 2 hosts");
    const dialog = openBatchDialog();
    expect(
      within(dialog).getByRole("heading", {
        name: `Update 2 hosts to Traycer ${LATEST}`,
      }),
    ).toBeTruthy();
    expect(dialog.textContent).not.toContain("when they resume");
    expect(targetRows(dialog)).toEqual([
      `awake-boxTraycer ${BEHIND} · Awake`,
      `resting-boxTraycer ${BEHIND} · Suspended · updates when it resumes`,
    ]);

    // The host-list read the answer starts stays out while the page is checked.
    const afterAnswer = server.holdNext();
    const settled = policyMutationSettled(
      harness.queryClient,
      "updateHostVersionPolicyBatch",
    );
    act(() => {
      fireEvent.click(within(dialog).getByTestId("hosts-batch-update-confirm"));
    });
    await act(() => settled);
    await afterAnswer.sent;
    expect(batchButton()).toBeNull();

    afterAnswer.release();
    await act(() => readHostList(harness.queryClient));
    expect(batchButton()).toBeNull();
    expect(screen.getByTestId("hosts-batch-update-summary").textContent).toBe(
      "1 updating · 1 when it resumes",
    );
    expect([...policyWrites].sort()).toEqual([
      `${AWAKE}:${LATEST}`,
      `${RESTING}:${LATEST}`,
    ]);
    expect(teamRouteWrites).toEqual([]);
    expect(hostIdsOf(harness, "host.update.install")).toEqual([]);

    const observationKey = uiQueryKeys.hostUpdateObservation(RESTING);
    expect(harness.queryClient.getQueryState(observationKey)).toBeUndefined();
    server.reportAwake(RESTING, null);
    await act(() => readLists(harness.queryClient));
    expect(screen.getByTestId("hosts-batch-update-summary").textContent).toBe(
      "2 updating",
    );

    const progress = (
      phase: "waiting-for-work" | "failed",
      targetVersion: string,
      nowMs: number,
    ): string | null => {
      const waiting = phase === "waiting-for-work";
      const attempt = hostUpdateAttempt({
        targetVersion,
        phase,
        execution: waiting ? "parked" : "terminal",
        liveness: waiting ? "active" : "terminal",
      });
      act(() => {
        harness.queryClient.setQueryData(
          observationKey,
          observationFromStatus({
            hostId: RESTING,
            status: {
              ...parkedHostStatus(attempt, waiting, waiting ? 1 : 0),
              hostVersion: BEHIND,
            },
            nowMs,
            legacyFacts: null,
          }),
        );
      });
      return screen.getByTestId("hosts-batch-update-summary").textContent;
    };
    const now = Date.now();
    expect(progress("waiting-for-work", LATEST, now)).toBe(
      "1 updating · 1 waiting on busy sessions",
    );
    server.reportAwake(RESTING, BEHIND);
    await act(() => readHostList(harness.queryClient));
    expect(progress("failed", NEXT, now)).toBe("2 updating");
    expect(progress("failed", LATEST, 0)).toBe("2 updating");
    expect(progress("failed", LATEST, now)).toBe("1 updating · 1 failed");
  });

  it("offers no batch button for a single host that can update", async () => {
    serveHosts(
      [
        STUDIO,
        ...SANDBOXES.map((host) =>
          host.hostId === RESTING ? { ...host, appVersion: LATEST } : host,
        ),
      ],
      LATEST,
    );
    await renderSection("host");
    expect(screen.getByTestId("hosts-add-host-button")).toBeTruthy();
    expect(batchButton()).toBeNull();
  });

  it("a host-list read the sidebar's reader sends before an update's answer does not bring the count back; one sent after it speaks", async () => {
    const { harness, server } = serveHosts([STUDIO, ...SANDBOXES], LATEST);
    await renderHostsBesideSidebar();
    expect(batchButton()?.textContent).toContain("Update 2 hosts");

    // The sidebar renders last, so the read below runs its fetch function.
    act(() => sidebarReader.rerender());
    const early = server.holdNext();
    const earlyRead = readHostList(harness.queryClient);
    await early.sent;
    act(() => {
      recordAnsweredVersionPolicy(
        harness.queryClient,
        AWAKE,
        { updatePolicy: "manual", desiredVersion: LATEST },
        () => true,
      );
    });
    expect(batchButton()).toBeNull();

    early.release();
    await act(() => earlyRead);
    expect(batchButton()).toBeNull();

    // authn never stored this answer, and a read sent after it says so.
    await act(() => readHostList(harness.queryClient));
    expect(batchButton()?.textContent).toContain("Update 2 hosts");
  });

  it("counts an online computer out in its update's answer turn, and a host-list read sent before the answer does not count it back", async () => {
    const venue = serveComputerFleet();
    const { harness, server } = venue;
    await renderSection("host");
    await selectHostOverviewTab("updates");
    expect(batchButton()?.textContent).toContain("Update 2 hosts");
    expect(studioLine()).toBe(`${NEXT} is available`);
    const dialog = openBatchDialog();

    // Two sandboxes start behind the open dialog, so the page counts four.
    await startSpares(venue);
    expect(batchButton()?.textContent).toContain("Update 4 hosts");

    const early = server.holdNext();
    const earlyRead = readHostList(harness.queryClient);
    await early.sent;
    const awakeWrite = venue.holdWriteGate(AWAKE);
    const studioWritten = desiredOnCachedList(
      harness.queryClient,
      STUDIO_ID,
      NEXT,
    );
    const settled = policyMutationSettled(
      harness.queryClient,
      "updateHostVersionPolicyBatch",
    );
    act(() => {
      fireEvent.click(within(dialog).getByTestId("hosts-batch-update-confirm"));
    });
    // Studio's install is accepted and its write answered; the sandbox's write is not.
    await act(() => studioWritten);
    expect(batchButton()?.textContent).toContain("Update 3 hosts");
    expect(studioLine()).toBe(`Updating to ${NEXT}`);

    early.release();
    await act(() => earlyRead);
    expect(batchButton()?.textContent).toContain("Update 3 hosts");
    expect(studioLine()).toBe(`Updating to ${NEXT}`);

    const afterAnswer = server.holdNext();
    awakeWrite.release();
    await act(() => settled);
    await afterAnswer.sent;
    expect(batchButton()?.textContent).toContain("Update 2 hosts");
    afterAnswer.release();
    await act(() => readHostList(harness.queryClient));
    expect(batchButton()?.textContent).toContain("Update 2 hosts");
  });

  it("a second Update N hosts sends nothing for the computer whose install is in flight", async () => {
    const venue = serveComputerFleet();
    const { harness } = venue;
    await renderSection("host");
    const first = openBatchDialog();
    const firstSettled = policyMutationSettled(
      harness.queryClient,
      "updateHostVersionPolicyBatch",
    );
    act(() => {
      fireEvent.click(within(first).getByTestId("hosts-batch-update-confirm"));
    });
    await act(() => firstSettled);

    await startSpares(venue);
    expect(batchButton()?.textContent).toContain("Update 2 hosts");
    const second = openBatchDialog();
    expect(targetRows(second)).toEqual([
      `spare-oneTraycer ${BEHIND} · Awake`,
      `spare-twoTraycer ${BEHIND} · Awake`,
    ]);
    const secondSettled = policyMutationSettled(
      harness.queryClient,
      "updateHostVersionPolicyBatch",
    );
    act(() => {
      fireEvent.click(within(second).getByTestId("hosts-batch-update-confirm"));
    });
    await act(() => secondSettled);

    expect(
      venue.policyWrites.filter((write) => write.startsWith(`${STUDIO_ID}:`)),
    ).toEqual([`${STUDIO_ID}:${NEXT}`]);
    expect(hostIdsOf(harness, "host.update.install")).toEqual([STUDIO_ID]);
  });

  it("dismisses unsubmitted offers and preserves pending installs when the team changes", async () => {
    const { harness, server, policyWrites } = serveComputerFleet();
    const source = poolSource("admin");
    if (source.kind !== "pool")
      throw new Error("expected a team configuration");
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: source.environmentId },
    });
    const other = { ...source, environmentId: "env-b", roomId: "room-b" };
    for (const team of [source, other]) {
      harness.cloudResponses.set(
        `GET /api/v3/environments/${team.environmentId}/hosts`,
        () => server.answer(),
      );
    }
    const { HostsPage } =
      await import("@/components/settings/hosts/hosts-page");
    expectNullBoundReads("host");
    const tree = (configuration: ConfigurationSource) =>
      sweepTree(
        <ConfigurationSourceContext.Provider value={configuration}>
          <HostsPage />
        </ConfigurationSourceContext.Provider>,
      );
    const view = render(tree(source));
    await settle();
    const replacement = other;
    openBatchDialog();
    view.rerender(tree(replacement));
    expect(screen.queryByTestId("hosts-batch-update-dialog")).toBeNull();
    view.rerender(tree(source));
    await settle();

    const sent = Promise.withResolvers<void>();
    const install = Promise.withResolvers<InstallAnswer>();
    const releaseInstall = () =>
      install.resolve({ outcome: "accepted", attemptId: null });
    onTestFinished(releaseInstall);
    answerUpdateInstall(() => {
      sent.resolve();
      return install.promise;
    });
    const dialog = openBatchDialog();
    const settled = policyMutationSettled(
      harness.queryClient,
      "updateHostVersionPolicyBatch",
    );
    fireEvent.click(within(dialog).getByTestId("hosts-batch-update-confirm"));
    try {
      await sent.promise;
      view.rerender(tree(replacement));
      expect(screen.getByTestId("hosts-batch-update-pending")).toBeTruthy();
    } finally {
      releaseInstall();
    }
    const receipt = unwrapBatchReceipt(await act(() => settled));
    expect(policyWrites).toEqual([]);
    expect(
      receipt.results.find((item) => item.hostId === STUDIO_ID)?.state,
    ).toEqual({ kind: "updating" });
    expect(
      screen.getByTestId("hosts-add-host-button").hasAttribute("disabled"),
    ).toBe(false);
    expect(screen.queryByTestId("hosts-batch-update-summary")).toBeNull();
  });

  it("installs once and writes the versions shown at open after the offers refresh", async () => {
    const venue = serveComputerFleet();
    const { harness, server } = venue;
    server.latestByHost.set(AWAKE, "2.0.0");
    await renderSection("host");
    const dialog = openBatchDialog();
    server.latestByHost.clear();
    await act(() => readHostList(harness.queryClient));
    expect(
      within(dialog).getByRole("heading", { name: "Update 2 hosts" }),
    ).toBeTruthy();
    expect(targetRows(dialog)).toEqual([
      `StudioTraycer ${LATEST} → ${NEXT}`,
      `awake-boxTraycer ${BEHIND} → 2.0.0 · Awake`,
    ]);
    expect(within(dialog).queryByText(/desktop and phone apps/)).toBeNull();
    const settled = policyMutationSettled(
      harness.queryClient,
      "updateHostVersionPolicyBatch",
    );
    act(() => {
      fireEvent.click(within(dialog).getByTestId("hosts-batch-update-confirm"));
    });
    await act(() => settled);

    expect([...venue.policyWrites].sort()).toEqual([
      `${STUDIO_ID}:${NEXT}`,
      `${AWAKE}:2.0.0`,
    ]);
    expect(venue.installsBeforeWrite.get(STUDIO_ID)).toBe(1);
    expect(harness.paramsOf("host.update.install")).toMatchObject([
      { version: NEXT },
    ]);
    expect(hostIdsOf(harness, "host.update.install")).toEqual([STUDIO_ID]);
    expect(screen.getByTestId("hosts-batch-update-summary").textContent).toBe(
      "2 updating",
    );
  });

  it("names only the personal computers losing app support and writes the release shown at open", async () => {
    const venue = serveHosts(
      [
        STUDIO,
        {
          ...STUDIO,
          hostId: "legacy-computer",
          hostName: "Legacy",
          appVersion: "1.5.4",
        },
        {
          ...STUDIO,
          hostId: "current",
          hostName: "Current",
          appVersion: "2.0.0",
        },
        ...SANDBOXES.filter((host) => host.hostId === AWAKE),
      ],
      "2.0.1",
    );
    const { harness, server } = venue;
    await renderSection("host");
    const dialog = openBatchDialog();
    expect(targetRows(dialog)).toContain("LegacyTraycer 1.5.4");
    expect(
      within(dialog).getByRole("heading", {
        name: "Update 4 hosts to Traycer 2.0.1",
      }),
    ).toBeTruthy();

    server.latestByHost.set("legacy-computer", "1.5.5");
    await act(() => readHostList(harness.queryClient));
    expect(
      screen.getByRole("dialog", {
        description:
          "First update the Traycer desktop and phone apps you use with Studio and Legacy. Older apps will no longer connect to them.",
      }),
    ).toBe(dialog);
    expect(venue.policyWrites).toEqual([]);

    const settled = policyMutationSettled(
      harness.queryClient,
      "updateHostVersionPolicyBatch",
    );
    answerUpdateInstall(() =>
      Promise.resolve({ outcome: "accepted", attemptId: null }),
    );
    fireEvent.click(within(dialog).getByTestId("hosts-batch-update-confirm"));
    await act(() => settled);

    expect(venue.policyWrites).toContain("legacy-computer:2.0.1");
  });
});

type InstallAnswer = ResponseOfMethod<HostRpcRegistry, "host.update.install">;

/** Install answers that refuse the update, each named for its reason. */
const INSTALL_REFUSALS: ReadonlyArray<readonly [string, InstallAnswer]> = [
  [
    "newer chat stores",
    {
      outcome: "cli-failed",
      reason: null,
      storeFloor: {
        kind: "blocked",
        reason: "newer-chat-stores",
        targetVersion: NEXT,
        targetChatDb: 3,
        onDiskMax: 4,
        epicCount: 1,
        epicIds: ["epic-1"],
        unreadableEpicCount: 0,
        unreadableEpicIds: [],
      },
    },
  ],
  ["updates managed outside Traycer", { outcome: "externally-managed" }],
];

describe("Update N hosts when the online computer's install does not run", () => {
  it.each([
    {
      answer: { outcome: "already-updating", attemptId: null },
      failPolicy: false,
      state: { kind: "already-updating" },
      summary: "1 updating · 1 busy",
    },
    {
      answer: { outcome: "dispatch-indeterminate", reason: null },
      failPolicy: true,
      state: {
        kind: "failed",
        detail: "Couldn't confirm the install. policy write failed",
      },
      summary: "1 updating · 1 failed",
    },
    {
      answer: { outcome: "accepted", attemptId: null },
      failPolicy: true,
      state: { kind: "updating" },
      summary: "2 updating",
    },
  ] as const)(
    "reports $summary after $answer.outcome with policy failure $failPolicy",
    async ({ answer, failPolicy, state, summary }) => {
      const { harness, server } = serveComputerFleet();
      answerUpdateInstall(() => Promise.resolve(answer));
      if (failPolicy) server.failedPolicies.add(STUDIO_ID);
      await renderSection("host");
      const dialog = openBatchDialog();
      const settled = policyMutationSettled(
        harness.queryClient,
        "updateHostVersionPolicyBatch",
      );
      fireEvent.click(within(dialog).getByTestId("hosts-batch-update-confirm"));
      const receipt = unwrapBatchReceipt(await act(() => settled));
      expect(
        receipt.results.find((item) => item.hostId === STUDIO_ID)?.state,
      ).toEqual(state);
      expect(screen.getByTestId("hosts-batch-update-summary").textContent).toBe(
        summary,
      );
    },
  );

  it.each(INSTALL_REFUSALS)(
    "a refusal for %s writes no version, reads failed, and the computer stays offered",
    async (_name, refusal) => {
      const venue = serveComputerFleet();
      answerUpdateInstall(() => Promise.resolve(refusal));
      const { harness } = venue;
      await renderSection("host");
      await selectHostOverviewTab("updates");
      const dialog = openBatchDialog();
      const settled = policyMutationSettled(
        harness.queryClient,
        "updateHostVersionPolicyBatch",
      );
      act(() => {
        fireEvent.click(
          within(dialog).getByTestId("hosts-batch-update-confirm"),
        );
      });
      await act(() => settled);

      expect(venue.policyWrites).toEqual([`${AWAKE}:${NEXT}`]);
      expect(hostIdsOf(harness, "host.update.install")).toEqual([STUDIO_ID]);
      expect(screen.getByTestId("hosts-batch-update-summary").textContent).toBe(
        "1 updating · 1 failed",
      );
      expect(studioLine()).toBe(`${NEXT} is available`);

      // The next list read, with two sandboxes started, still offers Studio.
      await startSpares(venue);
      expect(batchButton()?.textContent).toContain("Update 3 hosts");
      expect(targetRows(openBatchDialog())[0]).toBe(`StudioTraycer ${LATEST}`);
    },
  );

  it("an install that could not be asked writes the version once, reads queued for check-in, and counts the computer out", async () => {
    const venue = serveComputerFleet();
    answerUpdateInstall(() => Promise.reject(new Error("the host hung up")));
    const { harness } = venue;
    await renderSection("host");
    const dialog = openBatchDialog();
    const settled = policyMutationSettled(
      harness.queryClient,
      "updateHostVersionPolicyBatch",
    );
    act(() => {
      fireEvent.click(within(dialog).getByTestId("hosts-batch-update-confirm"));
    });
    await act(() => settled);

    expect(
      venue.policyWrites.filter((write) => write.startsWith(`${STUDIO_ID}:`)),
    ).toEqual([`${STUDIO_ID}:${NEXT}`]);
    expect(screen.getByTestId("hosts-batch-update-summary").textContent).toBe(
      "1 updating · 1 queued for check-in",
    );

    await startSpares(venue);
    expect(batchButton()?.textContent).toContain("Update 2 hosts");
  });
});

function isBatchReceipt(value: unknown): value is HostBatchUpdateReceipt {
  return (
    typeof value === "object" &&
    value !== null &&
    "targetVersion" in value &&
    typeof value.targetVersion === "string" &&
    "results" in value &&
    Array.isArray(value.results)
  );
}

function unwrapBatchReceipt(value: unknown): HostBatchUpdateReceipt {
  if (!isBatchReceipt(value)) {
    throw new Error("expected HostBatchUpdateReceipt");
  }
  return value;
}

function cachedDesiredVersions(
  client: QueryClient,
): ReadonlyMap<string, string | null> {
  const out = new Map<string, string | null>();
  const lists = client.getQueriesData<EnvironmentHostListResponseV13>({
    predicate: (query) => isHostList(query.queryKey),
  });
  for (const [, data] of lists) {
    for (const host of data?.hosts ?? []) {
      out.set(host.hostId, host.desiredVersion ?? null);
    }
  }
  return out;
}

async function waitForBatchStarts(
  signals: readonly Promise<void>[],
): Promise<void> {
  const deadlineMs = 100;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const started = Promise.race([
      Promise.all(signals).then(() => true),
      new Promise<boolean>((resolve) => {
        setTimeout(() => resolve(false), deadlineMs);
      }),
    ]);
    await vi.advanceTimersByTimeAsync(deadlineMs);
    expect(await started, "All held requests should have started").toBe(true);
  } finally {
    vi.useRealTimers();
  }
}

describe("Update N hosts when sign-in switches mid-batch", () => {
  it("stops queued targets after 6 held workers switch accounts, preserves order, and skips stale cache writes", async () => {
    const boxes: InventoryHost[] = Array.from({ length: 8 }, (_, index) => ({
      hostId: `sandbox-batch-${index}`,
      hostName: `batch-box-${index}`,
      hostKind: "sandbox",
      online: true,
      appVersion: BEHIND,
      sandboxState: "awake",
      automation: false,
    }));
    const venue = serveHosts([STUDIO, ...boxes], LATEST);
    const { harness } = venue;
    const signIn = controlTeamSignIn(harness);

    await renderSection("host");
    const dialog = openBatchDialog();
    const expectedOrder = boxes.map((box) => box.hostId);
    expect(targetRows(dialog)).toHaveLength(boxes.length);

    const settled = policyMutationSettled(
      harness.queryClient,
      "updateHostVersionPolicyBatch",
    );
    const started = expectedOrder.slice(0, BATCH_UPDATE_CONCURRENCY);
    const gates = expectedOrder.map(venue.holdWriteGate);
    try {
      fireEvent.click(within(dialog).getByTestId("hosts-batch-update-confirm"));
      await waitForBatchStarts(
        gates.slice(0, started.length).map((gate) => gate.sent),
      );
      expect(venue.policyWrites).toHaveLength(BATCH_UPDATE_CONCURRENCY);
      signIn.switchTo("user-other");
    } finally {
      for (const gate of gates) gate.release();
    }
    const receipt = unwrapBatchReceipt(await act(() => settled));

    expect(venue.policyWrites).toEqual(
      started.map((hostId) => `${hostId}:${LATEST}`),
    );
    expect(hostIdsOf(harness, "host.update.install")).toEqual([]);
    expect(receipt.results.map((item) => item.hostId)).toEqual(expectedOrder);

    const startedSet = new Set(started);
    for (const item of receipt.results) {
      if (startedSet.has(item.hostId)) {
        expect(item.state).toEqual({ kind: "updating" });
      } else {
        expect(item.state).toEqual({
          kind: "failed",
          detail: "Sign-in ended before this host could be updated.",
        });
      }
    }

    // Released answers from account A must not write stale policies into cache.
    const cached = cachedDesiredVersions(harness.queryClient);
    for (const hostId of started) {
      expect(cached.get(hostId)).toBeNull();
    }
  });

  it.each(["accepted", "thrown"] as const)(
    "skips the registry policy write and cache update when sign-in switches during a held direct install (%s)",
    async (outcome) => {
      const venue = serveComputerFleet();
      const { harness } = venue;
      const signIn = controlTeamSignIn(harness);

      const installSent = Promise.withResolvers<void>();
      const installGate = Promise.withResolvers<void>();
      onTestFinished(() => installGate.resolve());
      answerUpdateInstall(async () => {
        installSent.resolve();
        await installGate.promise;
        if (outcome === "thrown") throw new Error("the host hung up");
        return { outcome: "accepted", attemptId: null };
      });

      await renderSection("host");
      const dialog = openBatchDialog();
      const settled = policyMutationSettled(
        harness.queryClient,
        "updateHostVersionPolicyBatch",
      );
      const awake = venue.holdWriteGate(AWAKE);
      try {
        fireEvent.click(
          within(dialog).getByTestId("hosts-batch-update-confirm"),
        );
        await waitForBatchStarts([installSent.promise, awake.sent]);
        signIn.switchTo("user-other");
      } finally {
        awake.release();
        installGate.resolve();
      }
      const receipt = unwrapBatchReceipt(await act(() => settled));

      // Studio must not follow up with a policy write under account B.
      expect(
        venue.policyWrites.filter((write) => write.startsWith(`${STUDIO_ID}:`)),
      ).toEqual([]);
      expect(hostIdsOf(harness, "host.update.install")).toEqual([STUDIO_ID]);

      const studioResult = receipt.results.find(
        (item) => item.hostId === STUDIO_ID,
      );
      expect(studioResult?.state).toEqual(
        outcome === "accepted"
          ? { kind: "updating" }
          : {
              kind: "failed",
              detail: "Sign-in ended before this host could be updated.",
            },
      );
      const cached = cachedDesiredVersions(harness.queryClient);
      expect(cached.get(STUDIO_ID)).toBeNull();
      expect(cached.get(AWAKE)).toBeNull();
    },
  );
});

describe("Auto-update on the open host's Updates tab", () => {
  it("reads on in the switch's answer turn, with the host-list reads sent before and after it held", async () => {
    const venue = serveComputerFleet();
    const { harness, server } = venue;
    await renderSection("host");
    await selectHostOverviewTab("updates");
    const autoSwitch = (): HTMLElement =>
      screen.getByTestId(`host-auto-update-${STUDIO_ID}`);
    expect(autoSwitch().getAttribute("aria-checked")).toBe("false");
    expect(studioLine()).toBe(`${NEXT} is available`);

    const { queryKey } = environmentCloudQuery(
      HOST_LIST_METHOD,
      { environmentId: PERSONAL_ENVIRONMENT_ID },
      "user-me",
      [],
    );
    const list = harness.queryClient
      .getQueryCache()
      .find<EnvironmentHostListResponseV13>({ queryKey });
    const read = list?.options.queryFn;
    if (!list || typeof read !== "function")
      throw new Error("Missing host-list reader");

    // Invalidation silently cancels the refetch and its promise follows the
    // replacement. Keep the reader's own answer to check the older snapshot
    // while the replacement is still held.
    const early = server.holdNext();
    const snapshot = Promise.withResolvers<EnvironmentHostListResponseV13>();
    const refreshed = list.fetch({
      ...list.options,
      queryFn: (context) => {
        const answer = read(context);
        snapshot.resolve(answer);
        return answer;
      },
    });
    await early.sent;
    const afterAnswer = server.holdNext();
    const answered = policyMutationSettled(
      harness.queryClient,
      "updateHostVersionPolicy",
    );
    act(() => {
      fireEvent.click(autoSwitch());
    });
    await act(() => answered);
    await afterAnswer.sent;
    expect(autoSwitch().getAttribute("aria-checked")).toBe("true");
    expect(studioLine()).toBe(`${NEXT} installs on its own`);

    early.release();
    const older = await snapshot.promise;
    expect(
      older.hosts.find((host) => host.hostId === STUDIO_ID)?.updatePolicy,
    ).toBe("auto");
    expect(studioLine()).toBe(`${NEXT} installs on its own`);
    afterAnswer.release();
    await act(() => refreshed);
    expect(autoSwitch().getAttribute("aria-checked")).toBe("true");
    expect(studioLine()).toBe(`${NEXT} installs on its own`);
  });
});

describe("A removed sandbox on the Hosts page", () => {
  it("stays out on a fresh mount while the host list still mirrors its old state, because the server's sandbox list says it is destroying", async () => {
    const awake = SANDBOXES.filter((host) => host.hostId === AWAKE);
    const failed: InventoryHost = {
      ...spare("sandbox-venue-failed", "Venue failed"),
      sandboxState: "failed",
    };
    const { harness } = serveHosts([STUDIO, ...awake, failed], LATEST);
    // The server owns the lifecycle; authn's mirror has not caught up. Its
    // list never carries a destroyed sandbox, only one still destroying.
    harness.auth.listSandboxes = () =>
      Promise.resolve({
        kind: "ok",
        response: {
          sandboxes: sandboxRows([
            ...awake,
            { ...failed, sandboxState: "destroying" },
          ]),
        },
      });
    await renderSection("host");

    expect(screen.getByTestId("hosts-segment-sandboxes").textContent).toBe(
      "Sandboxes1",
    );
  });
});

describe("Update N hosts for a team viewer", () => {
  it("opens the dialog and sends the updates, leaving out a team sandbox the sandbox list does not carry", async () => {
    const awake = SANDBOXES.filter((host) => host.hostId === AWAKE);
    const resting = SANDBOXES.filter((host) => host.hostId === RESTING);
    const unlisted: InventoryHost = {
      ...spare("sandbox-unlisted", "unlisted-box"),
      sandboxState: "suspended",
    };
    const { harness, server, teamRouteWrites, policyWrites } = serveHosts(
      [STUDIO, ...awake, ...resting, unlisted],
      LATEST,
    );
    const source = poolSource("viewer");
    if (source.kind !== "pool")
      throw new Error("expected a team configuration");
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: source.environmentId },
    });
    harness.cloudResponses.set(
      `GET /api/v3/environments/${source.environmentId}/hosts`,
      () => server.answer(),
    );
    harness.auth.listSandboxes = () =>
      Promise.resolve({
        kind: "ok",
        response: { sandboxes: sandboxRows([...awake, ...resting]) },
      });
    vi.spyOn(harness.auth, "updateSandboxVersionPolicy").mockImplementation(
      (sandboxId, input) => {
        teamRouteWrites.push(sandboxId);
        return Promise.resolve({
          kind: "ok",
          result: {
            hostId: sandboxId.replace(/^sbx-/, ""),
            updatePolicy: "manual",
            desiredVersion: input.desiredVersion ?? null,
          },
        });
      },
    );
    const { HostsPage } =
      await import("@/components/settings/hosts/hosts-page");
    expectNullBoundReads("host");
    render(
      sweepTree(
        <ConfigurationSourceContext.Provider value={source}>
          <HostsPage />
        </ConfigurationSourceContext.Provider>,
      ),
    );
    await settle();

    expect(batchButton()?.textContent).toContain("Update 2 hosts");
    expect(batchButton()?.hasAttribute("disabled")).toBe(false);
    const dialog = openBatchDialog();
    expect(targetRows(dialog)).toHaveLength(2);
    expect(dialog.textContent).not.toContain("unlisted-box");
    const settled = policyMutationSettled(
      harness.queryClient,
      "updateHostVersionPolicyBatch",
    );
    fireEvent.click(within(dialog).getByTestId("hosts-batch-update-confirm"));
    await act(() => settled);
    expect([...teamRouteWrites].sort()).toEqual([
      `sbx-${AWAKE}`,
      `sbx-${RESTING}`,
    ]);
    expect(policyWrites).toEqual([]);
  });
});
