// The Overview re-provides a scoped STREAM binding beside its unary one (for
// the Data & migration group), and the real hook reads `useAuthService` -
// which this suite deliberately does not stand up. `null` keeps the panel on
// the ambient stream, the arrangement every assertion below already assumed.
vi.mock("@/components/settings/host-scope/use-scoped-stream-binding", () => ({
  useScopedStreamBinding: () => null,
}));

// Same boundary as the sibling Overview suites: mock `useHostScope` and
// `@/lib/host`'s `useHostBinding` rather than standing up a host runtime.
const scopeOverrides = vi.hoisted((): { current: Record<string, unknown> } => ({
  current: {},
}));
vi.mock("@/components/settings/host-scope/use-host-scope", async () => {
  const { hostScopeFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  return {
    WINDOW_HOST_SELECTION: {
      scopedHostId: null,
      setScopedHostId: () => undefined,
      defaultsToFirstHost: false,
    },
    useHostScope: () => hostScopeFixture(scopeOverrides.current),
    // The Overview's upgrade card counts the window's computers through the
    // scope for the window's own selection.
    useHostScopeFor: () => hostScopeFixture(scopeOverrides.current),
  };
});

interface HostBindingMock {
  readonly hostClient: unknown;
  readonly directory: {
    readonly list: () => Promise<readonly []>;
    readonly onChange: (listener: () => void) => {
      readonly dispose: () => void;
    };
    readonly getLocalEntry: () => null;
  };
}
const hostBindingMock = vi.hoisted((): { current: HostBindingMock | null } => ({
  current: null,
}));
vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return { ...actual, useHostBinding: () => hostBindingMock.current };
});

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    message: vi.fn(),
  },
}));

import type { ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  recordNegotiatedHostManifest,
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ManifestMethodEntry } from "@traycer/protocol/framework/index";
import { noteHostUpdateIdleCapability } from "@traycer/protocol/framework/host-update-idle-capability";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import type { HostStatusUpdateOperationV2 } from "@traycer/protocol/host/status/index";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostGetInstallationInfoResponseV11 } from "@traycer/protocol/host/maintenance/index";
import type { HostAvailableManifest } from "@traycer/protocol/host/maintenance/index";
import type {
  HostInstallRecord,
  HostStagedRecord,
} from "@traycer/protocol/config/installation-records";
import type { HostRpcRegistry } from "@/lib/host";
import { hostQueryKeys } from "@/lib/query-keys";
import { hostControllerStatusQueryOptions } from "@/hooks/runner/use-runner-host-controller-status-query";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { resetHostServiceWriteLatchesForTest } from "@/components/settings/panels/host-service-write-latch-store";
import {
  HOST_UPDATE_COMPLETE_ACKNOWLEDGE_MS,
  useHostUpdateBannerStore,
} from "@/stores/settings/host-update-banner-store";
import { ConfigurationSourceContext } from "@/components/settings/environment/configuration-source";
import { teamConfigSource } from "@/components/settings/panels/__tests__/team-config-source-fixture";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { HostSettingsPanel } from "@/components/settings/panels/host-settings-panel";
import {
  buildOverviewHostFixture,
  overviewHostDirectoryFixture,
  selectHostOverviewTab,
  type OverviewHostFixture,
} from "@/components/settings/panels/__tests__/host-overview-test-support";
import { appFloorManifest } from "@/components/settings/panels/__tests__/host-overview-updates-fixture";

const ALL_OVERVIEW_METHODS = [
  "host.status",
  "host.identity.get",
  "host.identity.set",
  "host.getInstallationInfo",
  "host.restart",
  "host.doctor",
  "host.update.check",
  "host.update.install",
  "diagnostics.logs.tail",
] as const;

/** Reads the settled version directly from the host.status query this panel uses. */
function statusHostVersion(
  queryClient: QueryClient,
  hostId: string,
): string | null {
  return (
    queryClient.getQueryData<ResponseOfMethod<HostRpcRegistry, "host.status">>(
      hostQueryKeys.method<HostRpcRegistry, "host.status">(
        hostId,
        "host.status",
        {},
      ),
    )?.hostVersion ?? null
  );
}

function scopeFrom(
  hostId: string,
  fixture: OverviewHostFixture,
): Record<string, unknown> {
  return {
    host: hostScopeOptionFixture({
      hostId,
      isLocalMachine: true,
      connectable: true,
    }),
    hostId,
    status: "ready",
    client: fixture.client,
  };
}

/**
 * HostRestartSessions needs a directory to mount. Its contents are unused.
 */
function bindingWith(hostClient: unknown): HostBindingMock {
  return {
    hostClient,
    directory: overviewHostDirectoryFixture(),
  };
}

function makeRunnerHost(): IRunnerHost {
  return new MockRunnerHost({
    signInUrl: "https://example.invalid/signin",
    authnBaseUrl: "https://example.invalid",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
}

function renderPanel(): QueryClient {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={makeRunnerHost()}>
        <HostSettingsPanel />
      </RunnerHostProvider>
    </QueryClientProvider>,
  );
  return queryClient;
}

// Keep the same tree and QueryClient across Settings host swaps. Build a
// fresh element each time because React can skip a reused reference.
function renderPanelPersistent(): { rerender: () => void } {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const runnerHost = makeRunnerHost();
  const buildTree = (): ReactNode => (
    <QueryClientProvider client={client}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <HostSettingsPanel />
      </RunnerHostProvider>
    </QueryClientProvider>
  );
  const { rerender } = render(buildTree());
  return { rerender: () => rerender(buildTree()) };
}

function attemptOperation(
  overrides: Partial<Extract<HostStatusUpdateOperationV2, { kind: "attempt" }>>,
): HostStatusUpdateOperationV2 {
  return {
    kind: "attempt",
    attemptId: "attempt-1",
    generation: 1,
    sequence: 1,
    targetVersion: "2.1.0",
    trigger: "manual",
    phase: "downloading",
    execution: "active",
    continuation: null,
    progress: null,
    liveness: "active",
    livenessCause: null,
    busySessionCount: null,
    busyBreakdown: null,
    error: null,
    ...overrides,
  };
}

function statusWith(
  operation: HostStatusUpdateOperationV2,
): ResponseOfMethod<HostRpcRegistry, "host.status"> {
  return {
    ready: true,
    hostVersion: "1.5.0",
    protocolVersion: { major: 1, minor: 3 },
    busy: false,
    busySessionCount: 0,
    updateProgress: null,
    busyBreakdown: null,
    updateOperation: operation,
    updateTransaction: { recordSchemaVersion: 2, authority: "attempt" },
    storeFormats: null,
    install: null,
    processMemory: null,
    crossHostMessaging: null,
    sessions: null,
    updatesExternallyManaged: null,
    previousExit: null,
    recordsHub: false,
  };
}

// Legacy `traycer host update` can report progress with no attempt,
// so vary the coarse marker independently.
function statusWithCoarseProgress(
  operation: HostStatusUpdateOperationV2,
  updateProgress: ResponseOfMethod<
    HostRpcRegistry,
    "host.status"
  >["updateProgress"],
): ResponseOfMethod<HostRpcRegistry, "host.status"> {
  return { ...statusWith(operation), updateProgress };
}

/**
 * Negotiate the two minors the store-format floor reads - `host.update.install`
 * at 3 (loss consent and the typed refusal) and `host.status` at 4 (the
 * `storeFormats` report) - on top of the method names every other test in
 * this suite records. Without the manifest the framework projects
 * `storeFormats` away and the page withholds every downgrade as
 * `floor-unsupported`.
 */
function recordFloorCapableHostMethods(
  hostId: string,
  methods: readonly string[],
): void {
  recordNegotiatedHostMethods(hostId, methods);
  const manifest: Record<string, ManifestMethodEntry> = {};
  for (const method of methods) {
    manifest[method] = { major: 1, minor: floorCapableMinorFor(method) };
  }
  recordNegotiatedHostManifest(hostId, manifest);
}

function floorCapableMinorFor(method: string): number {
  if (method === "host.update.install") return 3;
  if (method === "host.status") return 4;
  return 0;
}

// Match the running and installed versions in staged-wait tests. A
// version mismatch would introduce unrelated activation debt.
function statusWithBusy(
  hostVersion: string,
  operation: HostStatusUpdateOperationV2,
  busy: boolean,
  busySessionCount: number,
): ResponseOfMethod<HostRpcRegistry, "host.status"> {
  return {
    ready: true,
    hostVersion,
    protocolVersion: { major: 1, minor: 3 },
    busy,
    busySessionCount,
    updateProgress: null,
    busyBreakdown: null,
    updateOperation: operation,
    updateTransaction: { recordSchemaVersion: 2, authority: "attempt" },
    storeFormats: null,
    install: null,
    processMemory: null,
    crossHostMessaging: null,
    sessions: null,
    updatesExternallyManaged: null,
    previousExit: null,
    recordsHub: false,
  };
}

// A pre-@1.3 peer: `updateOperation: null`, exactly what such a host sends -
// it cannot report an attempt record at all, only the coarse marker (unused
// here) and, since this feature, the install/staged records beside it.
function statusOperationNull(
  hostVersion: string,
): ResponseOfMethod<HostRpcRegistry, "host.status"> {
  return {
    ready: true,
    hostVersion,
    protocolVersion: { major: 1, minor: 0 },
    busy: false,
    busySessionCount: 0,
    updateProgress: null,
    busyBreakdown: null,
    updateOperation: null,
    updateTransaction: null,
    storeFormats: null,
    install: null,
    processMemory: null,
    crossHostMessaging: null,
    sessions: null,
    updatesExternallyManaged: null,
    previousExit: null,
    recordsHub: false,
  };
}

function installRecord(
  version: string,
  runtimeVersion: string | null,
): HostInstallRecord {
  return {
    installId: "install-1",
    version,
    runtimeVersion,
    platform: "darwin",
    arch: "arm64",
    installedAt: "2026-08-10T00:00:00Z",
    source: { kind: "registry", value: version },
    archiveSha256: "a".repeat(64),
    signatureVerifiedAt: "2026-08-10T00:00:00Z",
    signatureKeyId: "key-1",
    sizeBytes: 1024,
    executablePath: `/tmp/traycer/${version}/host`,
    executableSha256: "b".repeat(64),
  };
}

function stagedRecord(version: string): HostStagedRecord {
  return {
    schemaVersion: 1,
    stageId: null,
    version,
    runtimeVersion: null,
    archiveSha256: "a".repeat(64),
    sizeBytes: 1024,
    source: { kind: "registry", value: version },
    signatureKeyId: "key-1",
    signatureVerifiedAt: "2026-08-10T00:00:00Z",
    executablePath: `/tmp/traycer/${version}/host`,
    platform: "darwin",
    arch: "arm64",
    executableSha256: "b".repeat(64),
  };
}

function managedInstallation(
  install: HostInstallRecord,
  staged: HostStagedRecord | null,
): HostGetInstallationInfoResponseV11 {
  return {
    status: "managed",
    installRecord: install,
    stagedRecord: staged,
    cliManifest: null,
  };
}

function clearStagedManifest(version: string): HostAvailableManifest {
  return {
    schemaVersion: 1,
    generatedAt: "2026-09-06T00:00:00Z",
    latest: version,
    versions: [
      {
        version,
        releasedAt: "2026-09-06T00:00:00Z",
        releaseNotesUrl: "https://example.invalid/notes",
        yanked: false,
        deprecationReason: null,
        requiredCliVersion: null,
        platforms: {
          "darwin-arm64": {
            available: true,
            unavailableReason: null,
            url: "https://example.invalid/host.tar.gz",
            sizeBytes: 1024,
            sha256: "a".repeat(64),
            signatureUrl: "https://example.invalid/host.tar.gz.minisig",
            signatureAlgorithm: "minisign",
            publicKeyId: "key-1",
          },
        },
      },
    ],
  };
}

/**
 * The catalog picks the newer rc.4 even though the CLI cannot install
 * it. Staging installable rc.3 distinguishes the target's CLI requirement
 * from the catalog's. Staging the newest version would hide a mix-up.
 */
function splitFloorManifest(): HostAvailableManifest {
  // Both builders return exactly one version, so the
  // index is safe by construction rather than by a check the types reject.
  return {
    schemaVersion: 1,
    generatedAt: "2026-09-06T00:00:00Z",
    latest: "1.3.0-rc.4",
    versions: [
      floorStagedManifest("1.3.0-rc.4").versions[0],
      clearStagedManifest("1.3.0-rc.3").versions[0],
    ],
  };
}

function floorStagedManifest(version: string): HostAvailableManifest {
  const manifest = clearStagedManifest(version);
  return {
    ...manifest,
    versions: manifest.versions.map((entry) => ({
      ...entry,
      requiredCliVersion: "1.3.0",
      platforms: {
        "darwin-arm64": {
          ...entry.platforms["darwin-arm64"],
          available: false,
          unavailableReason:
            "Needs Traycer CLI 1.3.0 or newer (this host's CLI is 1.2.0).",
        },
      },
    })),
  };
}

afterEach(() => {
  resetHostServiceWriteLatchesForTest();
  cleanup();
  resetNegotiatedManifests();
  scopeOverrides.current = {};
  hostBindingMock.current = null;
  useHostUpdateBannerStore.setState({ landingDismissedAttemptIds: [] });
  vi.useRealTimers();
});

describe("HostOverviewOperationCard — measured byte progress (G5)", () => {
  it("bytes-only (percent absent) renders host-overview-operation-bytes and keeps the bar indeterminate", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.status": () =>
          statusWith(
            attemptOperation({
              progress: {
                percent: null,
                bytes: 80_000_000,
                totalBytes: 200_000_000,
              },
            }),
          ),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    await screen.findByTestId("host-overview-operation-card");
    const bytesEl = await screen.findByTestId("host-overview-operation-bytes");
    expect(bytesEl.textContent).not.toBe("");
    await screen.findByTestId("update-progress-indeterminate");
  });

  it("percent + bytes both present render together", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.status": () =>
          statusWith(
            attemptOperation({
              progress: {
                percent: 40,
                bytes: 80_000_000,
                totalBytes: 200_000_000,
              },
            }),
          ),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    await screen.findByTestId("host-overview-operation-card");
    const bytesEl = await screen.findByTestId("host-overview-operation-bytes");
    expect(bytesEl.textContent).not.toBe("");
    await waitFor(() => {
      expect(
        screen.getByTestId("host-overview-operation-card").textContent,
      ).toContain("40%");
    });
    await screen.findByTestId("update-progress-determinate");
  });

  it("a RETAINED (stale) attempt shows no bar at all once the read goes unhealthy, even though it still carries measured bytes", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let statusCalls = 0;
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.status": () => {
          statusCalls += 1;
          if (statusCalls === 1) {
            return statusWith(
              attemptOperation({
                progress: {
                  percent: null,
                  bytes: 80_000_000,
                  totalBytes: 200_000_000,
                },
              }),
            );
          }
          throw new Error("host unreachable");
        },
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    // The live baseline: the bar IS present while the read is healthy, so the
    // retained case below is a genuine transition rather than a card that
    // never draws a bar at all.
    await screen.findByTestId("update-progress-indeterminate");

    // Advance past the 10s `host.status` poll so the same query refetches and
    // fails, retaining the last (active) response.
    await vi.advanceTimersByTimeAsync(11_000);

    await waitFor(() => {
      expect(screen.queryByTestId("update-progress-indeterminate")).toBeNull();
      expect(screen.queryByTestId("update-progress-determinate")).toBeNull();
    });
    // The measured bytes are a claim about the past ("Last seen: …") and stay
    // on screen; only the animated bar withdraws.
    const bytesEl = screen.getByTestId("host-overview-operation-bytes");
    expect(bytesEl.textContent).not.toBe("");
    vi.useRealTimers();
  });
});

describe("HostOverviewOperationCard - the coarse updateProgress marker beside {kind:'none'}", () => {
  it("updateOperation:{kind:'none'} with no coarse marker renders no card and no stale 'Host is up to date' text", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        // The live version differs from the registry copy (`1.5.0`) on
        // purpose. Reading this query's full cache key below proves the
        // `host.status` reply carrying `{kind:"none"}` + no marker is on
        // screen.
        "host.status": () => ({
          ...statusWithCoarseProgress({ kind: "none" }, null),
          hostVersion: "1.5.0-live",
        }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    const queryClient = renderPanel();

    // The card is also absent while the status query is still loading, so
    // wait for that reply in the same query cache before asserting its absence.
    await waitFor(() => {
      expect(statusHostVersion(queryClient, "host-a")).toBe("1.5.0-live");
    });
    expect(screen.queryByTestId("host-overview-operation-card")).toBeNull();
    expect(screen.queryByText(/Host is up to date/i)).toBeNull();
  });

  it("updateOperation:{kind:'none'} + coarse {state:'updating'} renders the card with 'Updating host' and an indeterminate bar", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.status": () =>
          statusWithCoarseProgress(
            { kind: "none" },
            { state: "updating", error: null },
          ),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    const card = await screen.findByTestId("host-overview-operation-card");
    expect(card.textContent).toContain("Updating host");
    await screen.findByTestId("update-progress-indeterminate");
  });

  it("updateOperation:{kind:'none'} + coarse {state:'failed', error} renders the card with 'Update failed: <error>'", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.status": () =>
          statusWithCoarseProgress(
            { kind: "none" },
            { state: "failed", error: "health probe failed" },
          ),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    const card = await screen.findByTestId("host-overview-operation-card");
    expect(card.textContent).toContain("Update failed: health probe failed");
  });
});

/**
 * Check the mounted card too. The CLI can verify a running target but
 * fail to write completion and exit nonzero, leaving a `verifying`
 * attempt with no executor. The running version distinguishes success
 * from an update that died before activation.
 */
describe("HostOverviewOperationCard — a refused completion write is not a failure", () => {
  /**
   * A refused write leaves the `updating` marker beside `verifying`.
   * Only a missing operation or `kind: "none"` should use the marker.
   */
  function statusRunning(
    operation: HostStatusUpdateOperationV2,
    hostVersion: string,
  ): ResponseOfMethod<HostRpcRegistry, "host.status"> {
    return {
      ...statusWith(operation),
      hostVersion,
      updateProgress: { state: "updating", error: null },
    };
  }

  const ABANDONED_VERIFY = attemptOperation({
    phase: "verifying",
    liveness: "interrupted",
    targetVersion: "2.1.0",
  });

  async function renderWithRunningVersion(hostVersion: string) {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.status": () => statusRunning(ABANDONED_VERIFY, hostVersion),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    return screen.findByTestId("host-overview-operation-card");
  }

  it("running the TARGET renders the success sentence on a non-destructive card", async () => {
    const card = await renderWithRunningVersion("2.1.0");
    await waitFor(() => {
      expect(
        screen.getByTestId("host-overview-operation-phase").textContent,
      ).toBe(
        "Updated to v2.1.0. The update record is still open; the next update reconciles it.",
      );
    });
    expect(card.className).not.toContain("destructive");
    // And not announced as an alert — nothing here interrupts anyone.
    expect(card.getAttribute("aria-live")).toBe("polite");
  });

  it("Q19: a host-refuses-rpc record renders non-destructively, with no destructive treatment in the DOM", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.status": () =>
          statusRunning(
            attemptOperation({
              phase: "failed",
              execution: "terminal",
              liveness: "interrupted",
              targetVersion: "2.1.0",
              error: {
                code: "host-refuses-rpc",
                message: "the host refused the authenticated check",
                phase: "verifying",
              },
            }),
            "2.1.0",
          ),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    const card = await screen.findByTestId("host-overview-operation-card");
    await waitFor(() => {
      expect(
        screen.getByTestId("host-overview-operation-phase").textContent,
      ).toBe(
        "Installed v2.1.0. The host is running but refused Traycer's authenticated check, so the update was not verified — see Diagnostics",
      );
    });
    // The terminal card has no force control, Retry or Diagnostics.
    // The banner suite checks Retry.
    expect(card.className).not.toContain("destructive");
    expect(card.getAttribute("aria-live")).toBe("polite");
    expect(
      screen.queryByTestId("host-overview-operation-force-update"),
    ).toBeNull();
    expect(
      screen.queryByTestId("host-overview-operation-force-restart"),
    ).toBeNull();
  });

  it("running the OLD version still renders the destructive failure card", async () => {
    const card = await renderWithRunningVersion("2.0.0");
    await waitFor(() => {
      expect(
        screen.getByTestId("host-overview-operation-phase").textContent,
      ).toContain("Update failed");
    });
    expect(card.className).toContain("destructive");
    expect(card.getAttribute("aria-live")).toBe("assertive");
  });
});

// Overview combines installation records and status to offer Restart for
// activation debt or Force update for a staged wait blocked by live work.
describe("HostOverviewOperationCard — record-derived parks", () => {
  it("shows the idle activation a sandbox host reports", async () => {
    const status = statusWith(
      attemptOperation({
        phase: "waiting-to-activate",
        execution: "parked",
        continuation: "activate",
        busySessionCount: 0,
      }),
    );
    noteHostUpdateIdleCapability("host.status", status, true);
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: false,
      overrideHandlers: { "host.status": () => status },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = {
      ...scopeFrom("host-a", fixture),
      host: hostScopeOptionFixture({
        hostId: "host-a",
        kind: "sandbox",
        connectable: true,
      }),
    };
    renderPanel();

    const phase = await screen.findByTestId("host-overview-operation-phase");
    expect(phase.textContent).toBe("Update waits for work to finish");
  });

  it("uses the exact local Desktop poll when the host does not advertise idle activation", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.5.0",
      overrideHandlers: {
        "host.status": () =>
          statusWith(
            attemptOperation({
              phase: "waiting-to-activate",
              execution: "parked",
              continuation: "activate",
              busySessionCount: 0,
            }),
          ),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    const client = renderPanel();
    const phase = await screen.findByTestId("host-overview-operation-phase");
    expect(phase.textContent).toBe("Update installed — restart host to finish");

    act(() => {
      client.setQueryData(hostControllerStatusQueryOptions(null).queryKey, {
        download: null,
        mutation: null,
        installedVersion: "2.1.0",
        latestVersion: "2.1.0",
        stagedVersion: null,
        installedRuntimeVersion: "2.1.0",
        runningRuntimeVersion: "1.5.0",
        updateReady: false,
        activation: "pendingActivation",
        reachable: true,
        removedByUser: false,
        checkedAt: "2026-05-15T00:00:00Z",
        lastEnsureFailure: null,
        updateDeferral: null,
        activationPollGeneration: 1,
        localAttempt: {
          attemptId: "attempt-1",
          generation: 1,
          sequence: 1,
          activationInstallGeneration: "install-2.1.0",
          targetVersion: "2.1.0",
          phase: "waiting-to-activate",
          continuation: "activate",
          updatedAt: "2026-05-15T00:00:00Z",
          error: null,
          liveness: "live",
          livenessObservedAtMs: Date.now(),
        },
      });
    });
    await waitFor(() =>
      expect(
        screen.getByTestId("host-overview-operation-phase").textContent,
      ).toBe("Update waits for work to finish"),
    );
  });

  it("activation debt (kind:'none' peer) renders the restart sentence and ONLY the Restart control", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.3.0-rc.2",
      installation: managedInstallation(
        installRecord("1.3.0-rc.3", null),
        null,
      ),
      overrideHandlers: {
        "host.status": () =>
          statusWithBusy("1.3.0-rc.2", { kind: "none" }, false, 0),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    const card = await screen.findByTestId("host-overview-operation-card");
    expect(card.textContent).toContain(
      "Update installed — restart host to finish",
    );
    await screen.findByTestId("host-overview-operation-restart");
    expect(
      screen.queryByTestId("host-overview-operation-force-update"),
    ).toBeNull();
    expect(
      screen.queryByTestId("host-overview-operation-force-restart"),
    ).toBeNull();

    fireEvent.click(screen.getByTestId("host-overview-operation-restart"));
    const dialog = await screen.findByTestId("confirm-destructive-dialog");
    expect(dialog.textContent).toContain("Restart host?");
  });

  it("SAME activation debt under a pre-1.3 peer (updateOperation: null) - Restart still renders", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.3.0-rc.2",
      installation: managedInstallation(
        installRecord("1.3.0-rc.3", null),
        null,
      ),
      overrideHandlers: {
        "host.status": () => statusOperationNull("1.3.0-rc.2"),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    const card = await screen.findByTestId("host-overview-operation-card");
    expect(card.textContent).toContain(
      "Update installed — restart host to finish",
    );
    await screen.findByTestId("host-overview-operation-restart");

    fireEvent.click(screen.getByTestId("host-overview-operation-restart"));
    const dialog = await screen.findByTestId("confirm-destructive-dialog");
    expect(dialog.textContent).toContain("Restart host?");
  });

  it("a coarse 'failed' marker beside debt keeps the failure text AND still offers Restart - real evidence is not papered over", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.3.0-rc.2",
      installation: managedInstallation(
        installRecord("1.3.0-rc.3", null),
        null,
      ),
      overrideHandlers: {
        "host.status": () => ({
          ...statusWithBusy("1.3.0-rc.2", { kind: "none" }, false, 0),
          updateProgress: { state: "failed", error: "health probe failed" },
        }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    const card = await screen.findByTestId("host-overview-operation-card");
    expect(card.textContent).toContain("Update failed: health probe failed");
    // Restart depends on debt even when the failure sets the view kind.
    await screen.findByTestId("host-overview-operation-restart");
  });

  it("a TERMINAL superseded attempt beside real debt still renders the debt sentence AND Restart (D-49)", async () => {
    // Another actor installed rc.3 while rc.2 still runs. The superseded
    // attempt owes nothing, but the records show a restart is due.
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.3.0-rc.2",
      installation: managedInstallation(
        installRecord("1.3.0-rc.3", null),
        null,
      ),
      overrideHandlers: {
        "host.status": () => ({
          ...statusWithBusy("1.3.0-rc.2", { kind: "none" }, false, 0),
          updateOperation: {
            kind: "attempt" as const,
            attemptId: "a-superseded",
            generation: 1,
            sequence: 4,
            targetVersion: "1.3.0-rc.3",
            trigger: "manual" as const,
            phase: "superseded" as const,
            execution: "terminal" as const,
            continuation: null,
            progress: null,
            liveness: "terminal" as const,
            livenessCause: null,
            busySessionCount: null,
            busyBreakdown: null,
            error: null,
          },
        }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    await screen.findByTestId("host-overview-operation-card");
    expect(
      screen.getByTestId("host-overview-operation-phase").textContent,
    ).toBe("Update installed — restart host to finish");
    await screen.findByTestId("host-overview-operation-restart");
  });

  it("staged wait renders the blocked-sessions sentence and Force update…, dispatching host.update.install with force:true on confirm", async () => {
    const installCalls: Array<{ version: string; force: boolean }> = [];
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.3.0-rc.2",
      installation: managedInstallation(
        installRecord("1.3.0-rc.2", "1.3.0-rc.2"),
        stagedRecord("1.3.0-rc.3"),
      ),
      overrideHandlers: {
        "host.status": () =>
          statusWithBusy("1.3.0-rc.2", { kind: "none" }, true, 2),
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: true,
          includePreReleasesSource: "explicit-include" as const,
          // Conservative staged-floor gating needs positive evidence for the
          // staged version; an empty manifest means the entry is unknown.
          manifest: clearStagedManifest("1.3.0-rc.3"),
        }),
        "host.update.install": (req) => {
          installCalls.push({ version: req.version, force: req.force });
          return { outcome: "accepted" as const, attemptId: null };
        },
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    const card = await screen.findByTestId("host-overview-operation-card");
    expect(card.textContent).toContain("Update waits for 2 sessions to finish");
    expect(screen.queryByTestId("host-overview-operation-restart")).toBeNull();
    expect(
      screen.queryByTestId("host-overview-operation-force-restart"),
    ).toBeNull();

    fireEvent.click(
      await screen.findByTestId("host-overview-operation-force-update"),
    );
    const busyDialog = await screen.findByTestId(
      "host-busy-force-defer-dialog",
    );
    // Force UPDATE, not the header's force restart: this page can open
    // either verdict in the same dialog, and the purpose attribute is how
    // a pin on the shared test id tells them apart.
    expect(busyDialog.dataset.purpose).toBe("update");
    fireEvent.click(screen.getByTestId("host-busy-force"));

    await waitFor(() => {
      expect(installCalls).toEqual([{ version: "1.3.0-rc.3", force: true }]);
    });
  });

  it("a staged DOWNGRADE below the store floor keeps Force update…, names the loss as its own paragraph in the dialog, and dispatches force with store-loss consent", async () => {
    // The stage is 1.2.0 (format 8, from the fixed table) over a running
    // 1.3.0-rc.2 whose survey found a format-9 store: the row would show
    // Install anyway, so the staged wait's Force must carry the same
    // consent - a downgrade authorized that way and then parked on a busy
    // host had no other way to finish from this page. The loss sentence is
    // rendered as the dialog's `detail`, not folded into the busy blurb,
    // because a newline inside the description collapses.
    const installCalls: Array<{
      version: string;
      force: boolean;
      acceptStoreFormatLoss: boolean;
    }> = [];
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.3.0-rc.2",
      installation: managedInstallation(
        installRecord("1.3.0-rc.2", "1.3.0-rc.2"),
        stagedRecord("1.2.0"),
      ),
      overrideHandlers: {
        "host.status": () => ({
          ...statusWithBusy("1.3.0-rc.2", { kind: "none" }, true, 2),
          storeFormats: {
            chatDb: {
              current: 9,
              onDiskMax: 9,
              epicCount: 1,
              survey: "complete" as const,
            },
          },
        }),
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: true,
          includePreReleasesSource: "explicit-include" as const,
          manifest: clearStagedManifest("1.2.0"),
        }),
        "host.update.install": (req) => {
          installCalls.push({
            version: req.version,
            force: req.force,
            acceptStoreFormatLoss: req.acceptStoreFormatLoss,
          });
          return { outcome: "accepted" as const, attemptId: null };
        },
      },
    });
    recordFloorCapableHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    await screen.findByTestId("host-overview-operation-card");
    fireEvent.click(
      await screen.findByTestId("host-overview-operation-force-update"),
    );
    const busyDialog = await screen.findByTestId(
      "host-busy-force-defer-dialog",
    );
    expect(busyDialog.dataset.purpose).toBe("update");
    // The consent text, as its own paragraph, naming what becomes
    // unavailable; the busy sentence stays the description above it.
    const detail = screen.getByTestId("host-busy-force-defer-detail");
    expect(detail.textContent).toContain("1.2.0");
    expect(detail.textContent).toContain("agent data stores");
    expect(busyDialog.textContent).toContain(
      "v1.2.0 is downloaded and waiting",
    );

    fireEvent.click(screen.getByTestId("host-busy-force"));
    await waitFor(() => {
      expect(installCalls).toEqual([
        { version: "1.2.0", force: true, acceptStoreFormatLoss: true },
      ]);
    });
  });

  it("hides both force controls when the staged version is explicitly floored", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.3.0-rc.2",
      installation: managedInstallation(
        installRecord("1.3.0-rc.2", "1.3.0-rc.2"),
        stagedRecord("1.3.0-rc.3"),
      ),
      overrideHandlers: {
        "host.status": () =>
          statusWithBusy("1.3.0-rc.2", { kind: "none" }, true, 2),
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: true,
          includePreReleasesSource: "explicit-include" as const,
          manifest: floorStagedManifest("1.3.0-rc.3"),
        }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    await selectHostOverviewTab("updates");
    await screen.findByText(
      "Traycer couldn't determine how its command-line tools were installed on host-a.",
    );
    await screen.findByTestId("host-overview-operation-card");
    // Anchor the missing controls to the tools message. Closing both
    // sessions cannot make a staged version installable by an older CLI.
    expect(
      screen.getByTestId("host-overview-operation-phase").textContent,
    ).toBe(
      "Update waits for Traycer's command-line tools to be updated — see installation help",
    );
    expect(
      screen.queryByTestId("host-overview-operation-force-update"),
    ).toBeNull();
    expect(
      screen.queryByTestId("host-overview-operation-force-restart"),
    ).toBeNull();
  });

  it("hides both force controls when the staged version is absent from the check manifest", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.3.0-rc.2",
      installation: managedInstallation(
        installRecord("1.3.0-rc.2", "1.3.0-rc.2"),
        stagedRecord("1.3.0-rc.3"),
      ),
      overrideHandlers: {
        "host.status": () =>
          statusWithBusy("1.3.0-rc.2", { kind: "none" }, true, 2),
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: true,
          includePreReleasesSource: "explicit-include" as const,
          manifest: {
            ...clearStagedManifest("1.3.0-rc.2"),
            latest: "1.3.0-rc.2",
          },
        }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    const queryClient = renderPanel();

    await screen.findByTestId("host-overview-operation-card");
    // There is no answer card during this update. Wait for the check to
    // land in cache because a request count can pass during loading,
    // before the missing controls mean anything.
    await waitFor(() => {
      const queries = queryClient.getQueryCache().findAll({
        queryKey: hostQueryKeys.methodScope("host-a", "host.update.check"),
      });
      expect(queries.some((query) => query.state.status === "success")).toBe(
        true,
      );
    });
    await act(async () => {});
    expect(
      screen.getByTestId("host-overview-operation-phase").textContent,
    ).toBe("Update waits for 2 sessions to finish");
    // An absent entry leaves its CLI requirement unknown.
    expect(
      screen.queryByTestId("host-overview-operation-force-update"),
    ).toBeNull();
    expect(
      screen.queryByTestId("host-overview-operation-force-restart"),
    ).toBeNull();
  });

  it("revalidates a changed staged entry at confirmation and settles refusal synchronously", async () => {
    let checkCalls = 0;
    const installCalls: Array<{ version: string; force: boolean }> = [];
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.3.0-rc.2",
      installation: managedInstallation(
        installRecord("1.3.0-rc.2", "1.3.0-rc.2"),
        stagedRecord("1.3.0-rc.3"),
      ),
      overrideHandlers: {
        "host.status": () =>
          statusWithBusy("1.3.0-rc.2", { kind: "none" }, true, 2),
        "host.update.check": () => {
          checkCalls += 1;
          return {
            outcome: "ok" as const,
            effectiveIncludePreReleases: true,
            includePreReleasesSource: "explicit-include" as const,
            manifest:
              checkCalls === 1
                ? clearStagedManifest("1.3.0-rc.3")
                : floorStagedManifest("1.3.0-rc.3"),
          };
        },
        "host.update.install": (req) => {
          installCalls.push({ version: req.version, force: req.force });
          return { outcome: "accepted" as const, attemptId: null };
        },
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    const queryClient = renderPanel();
    // The failure and the force control that triggers it are both in the
    // notices strip, which is on screen on every tab.
    await selectHostOverviewTab("updates");

    const forceButton = await screen.findByTestId(
      "host-overview-operation-force-update",
    );
    fireEvent.click(forceButton);
    await screen.findByTestId("host-busy-force-defer-dialog");
    await queryClient.invalidateQueries();
    await waitFor(() => expect(checkCalls).toBeGreaterThan(1));
    fireEvent.click(screen.getByTestId("host-busy-force"));
    expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();

    await waitFor(() => {
      expect(installCalls).toEqual([]);
      expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();
      expect(
        screen.getByTestId("host-overview-update-failure").textContent,
      ).toContain("v1.3.0-rc.3 needs Traycer CLI 1.3.0 or newer on host-a.");
    });
  });

  it("refuses and closes when the staged entry disappears before confirmation", async () => {
    let checkCalls = 0;
    const installCalls: Array<{ version: string; force: boolean }> = [];
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.3.0-rc.2",
      installation: managedInstallation(
        installRecord("1.3.0-rc.2", "1.3.0-rc.2"),
        stagedRecord("1.3.0-rc.3"),
      ),
      overrideHandlers: {
        "host.status": () =>
          statusWithBusy("1.3.0-rc.2", { kind: "none" }, true, 2),
        "host.update.check": () => {
          checkCalls += 1;
          return {
            outcome: "ok" as const,
            effectiveIncludePreReleases: true,
            includePreReleasesSource: "explicit-include" as const,
            manifest:
              checkCalls === 1
                ? clearStagedManifest("1.3.0-rc.3")
                : clearStagedManifest("1.3.0-rc.2"),
          };
        },
        "host.update.install": (req) => {
          installCalls.push({ version: req.version, force: req.force });
          return { outcome: "accepted" as const, attemptId: null };
        },
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    const queryClient = renderPanel();
    await selectHostOverviewTab("updates");

    fireEvent.click(
      await screen.findByTestId("host-overview-operation-force-update"),
    );
    await screen.findByTestId("host-busy-force-defer-dialog");
    await queryClient.invalidateQueries();
    await waitFor(() => expect(checkCalls).toBeGreaterThan(1));
    fireEvent.click(screen.getByTestId("host-busy-force"));

    await waitFor(() => {
      // Bypassing describeForceUpdateRefusal would dispatch stale force:true;
      // this no-mutation pin and closed-dialog assertion redden that ablation.
      expect(installCalls).toEqual([]);
      expect(
        screen.getByTestId("host-overview-update-failure").textContent,
      ).toContain(
        "Traycer couldn't verify that v1.3.0-rc.3 can be installed on host-a.",
      );
      expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();
    });
  });

  it("no park (install matches running, host idle, nothing staged) - no card at all", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.5.0",
      installation: managedInstallation(installRecord("1.5.0", "1.5.0"), null),
      overrideHandlers: {
        "host.status": () => statusWith({ kind: "none" }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    const queryClient = renderPanel();

    // Wait for the panel's status reply before checking absence, or the
    // loading frame alone could pass.
    await waitFor(() => {
      expect(statusHostVersion(queryClient, "host-a")).toBe("1.5.0");
    });
    expect(screen.queryByTestId("host-overview-operation-card")).toBeNull();
  });

  it("activation debt + staged wait: an UNUSABLE scope keeps the sentence (qualified as retained) but withdraws Restart", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.3.0-rc.2",
      installation: managedInstallation(
        installRecord("1.3.0-rc.3", null),
        null,
      ),
      overrideHandlers: {
        "host.status": () =>
          statusWithBusy("1.3.0-rc.2", { kind: "none" }, false, 0),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    const panel = renderPanelPersistent();

    const card = await screen.findByTestId("host-overview-operation-card");
    expect(card.textContent).toContain(
      "Update installed — restart host to finish",
    );
    expect(card.textContent).not.toContain("Last seen:");
    await screen.findByTestId("host-overview-operation-restart");

    // Keep both cached reads. When the scope becomes unusable, the offline
    // notice takes over the retained phase and the card disappears.
    scopeOverrides.current = {
      ...scopeFrom("host-a", fixture),
      status: "unreachable",
    };
    panel.rerender();

    await waitFor(() => {
      expect(
        screen.getByTestId("host-overview-offline-notice").textContent,
      ).toContain("with v1.3.0-rc.3 installed and waiting for a restart");
    });
    expect(screen.queryByTestId("host-overview-operation-card")).toBeNull();
    expect(screen.queryByTestId("host-overview-operation-restart")).toBeNull();

    // The same phrase appears for a live phase, so it cannot prove
    // demotion. The retained-bytes test keeps the card visible to check
    // that transition on a usable scope.
  });

  it("staged wait: an UNUSABLE scope keeps the sentence (qualified as retained) but withdraws Force update…", async () => {
    // Both the unusable scope and an unknown phase can block Force update.
    // This checks the absence of a dispatch route without isolating either.
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.3.0-rc.2",
      installation: managedInstallation(
        installRecord("1.3.0-rc.2", "1.3.0-rc.2"),
        stagedRecord("1.3.0-rc.3"),
      ),
      overrideHandlers: {
        "host.status": () =>
          statusWithBusy("1.3.0-rc.2", { kind: "none" }, true, 2),
        // Force update renders only once the check proves the staged entry
        // clear of the CLI floor (`stagedEntryOfferable`), same as the positive
        // Force fixture above; without it the button never appears.
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: true,
          includePreReleasesSource: "explicit-include" as const,
          manifest: clearStagedManifest("1.3.0-rc.3"),
        }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    const panel = renderPanelPersistent();

    await screen.findByTestId("host-overview-operation-force-update");

    scopeOverrides.current = {
      ...scopeFrom("host-a", fixture),
      status: "unreachable",
    };
    panel.rerender();

    await waitFor(() => {
      expect(
        screen.getByTestId("host-overview-offline-notice").textContent,
      ).toMatch(/waited for work to finish/);
    });
    expect(screen.queryByTestId("host-overview-operation-card")).toBeNull();
    expect(
      screen.queryByTestId("host-overview-operation-force-update"),
    ).toBeNull();

    // The live phase uses the same wording, so this clause alone cannot
    // establish demotion.
  });

  it("(c4) an OPEN force-update offer CLOSES when the scope turns unusable — the withdrawal of the Force update… control, one commit late", async () => {
    // Close an existing dialog too. Confirmation would force an install
    // over a client the scope no longer vouches for.
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.3.0-rc.2",
      installation: managedInstallation(
        installRecord("1.3.0-rc.2", "1.3.0-rc.2"),
        stagedRecord("1.3.0-rc.3"),
      ),
      overrideHandlers: {
        "host.status": () =>
          statusWithBusy("1.3.0-rc.2", { kind: "none" }, true, 2),
        // Force update renders only once the check proves the staged entry
        // clear of the CLI floor (`stagedEntryOfferable`), same as the positive
        // Force fixture above; without it the button never appears.
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: true,
          includePreReleasesSource: "explicit-include" as const,
          manifest: clearStagedManifest("1.3.0-rc.3"),
        }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    const panel = renderPanelPersistent();

    fireEvent.click(
      await screen.findByTestId("host-overview-operation-force-update"),
    );
    await screen.findByTestId("host-busy-force-defer-dialog");

    // Control: rerendering with the scope still usable keeps the dialog
    // open — otherwise the assertion below would prove nothing about
    // `usable` specifically.
    panel.rerender();
    expect(screen.getByTestId("host-busy-force-defer-dialog")).toBeTruthy();

    scopeOverrides.current = {
      ...scopeFrom("host-a", fixture),
      status: "unreachable",
    };
    panel.rerender();

    await waitFor(() => {
      expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();
    });
  });
});

/**
 * A settable promise, so a fixture handler can hold `host.getInstallationInfo`
 * pending until the test is ready to resolve it - the deferred install read
 * these two pins each gate on a call count.
 */
function deferredInstallationResponse(): {
  readonly promise: Promise<HostGetInstallationInfoResponseV11>;
  readonly resolve: (value: HostGetInstallationInfoResponseV11) => void;
} {
  let resolve: (value: HostGetInstallationInfoResponseV11) => void = () => {
    throw new Error("resolve called before assignment");
  };
  const promise = new Promise<HostGetInstallationInfoResponseV11>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

// Wait for a known running version and use it as the installation query
// key so an old record cannot answer for a newer version.
describe("HostOverviewOperationCard — installation query keyed by running version", () => {
  it("a running-version change does not compare the OLD install record against the NEW version", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let statusCalls = 0;
    let installationCalls = 0;
    const installationReadsByStatusCall: number[] = [];
    const secondRead = deferredInstallationResponse();
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.status": () => {
          statusCalls += 1;
          return statusWithBusy(
            statusCalls === 1 ? "1.3.0-rc.2" : "1.3.0-rc.3",
            { kind: "none" },
            false,
            0,
          );
        },
        "host.getInstallationInfo": () => {
          installationCalls += 1;
          installationReadsByStatusCall.push(statusCalls);
          if (installationCalls === 1) {
            return managedInstallation(installRecord("1.3.0-rc.2", null), null);
          }
          // The read for the NEW key (running = rc.3) is slow/pending -
          // exactly the window a stale, unkeyed cache entry would otherwise
          // paper over with the rc.2 answer.
          return secondRead.promise;
        },
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    const queryClient = renderPanel();

    // Baseline: install matches the running rc.2 - no debt. Wait for the
    // status reply that supplies the version used to key the installation read.
    await waitFor(() => {
      expect(statusHostVersion(queryClient, "host-a")).toBe("1.3.0-rc.2");
    });
    expect(screen.queryByTestId("host-overview-operation-card")).toBeNull();

    // Advance past the 10s `host.status` poll: the host reports rc.3, and the
    // installation query re-keys onto a fresh, still-pending read. Anchor on
    // the status cache, which moves with the same reply.
    await vi.advanceTimersByTimeAsync(11_000);
    await waitFor(() => {
      expect(statusHostVersion(queryClient, "host-a")).toBe("1.3.0-rc.3");
    });
    // The 10 s status and installation polls can fire in either order.
    // The old key may poll again before status changes the key, so check
    // for a read under the new version without assuming an exact count.
    await waitFor(() => {
      expect(
        installationReadsByStatusCall.filter((call) => call > 1),
      ).not.toHaveLength(0);
    });
    expect(installationCalls).toBeGreaterThanOrEqual(2);

    // While that fresh read is pending, there is nothing to compare against -
    // "not observed", never a debt derived from the OLD rc.2 record.
    expect(screen.queryByTestId("host-overview-operation-card")).toBeNull();

    // Resolve it with the record a real host would now report - matching the
    // new running version - and the card stays absent.
    await act(async () => {
      secondRead.resolve(
        managedInstallation(installRecord("1.3.0-rc.3", null), null),
      );
      await secondRead.promise;
    });
    expect(screen.queryByTestId("host-overview-operation-card")).toBeNull();

    vi.useRealTimers();
  });

  it("a failed installation read withdraws the activation-debt park and its Restart - the status leg alone is projected", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let installationCalls = 0;
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.3.0-rc.2",
      overrideHandlers: {
        "host.status": () =>
          statusWithBusy("1.3.0-rc.2", { kind: "none" }, false, 0),
        "host.getInstallationInfo": () => {
          installationCalls += 1;
          if (installationCalls === 2) {
            throw new Error("host unreachable");
          }
          return managedInstallation(installRecord("1.3.0-rc.3", null), null);
        },
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    // Debt visible: record rc.3 ahead of the running rc.2 - live, unqualified.
    await screen.findByTestId("host-overview-operation-restart");
    expect(
      screen.getByTestId("host-overview-operation-card").textContent,
    ).not.toContain("Last seen:");

    // Only the installation read fails. Withdraw its facts while keeping
    // status live so a failure here cannot demote a live attempt. With no
    // operation in status, the card disappears.
    await vi.advanceTimersByTimeAsync(11_000);
    await waitFor(() => expect(installationCalls).toBe(2));
    await waitFor(() => {
      expect(screen.queryByTestId("host-overview-operation-card")).toBeNull();
    });
    expect(screen.queryByTestId("host-overview-operation-restart")).toBeNull();

    // The next successful poll restores the live park and its control.
    await vi.advanceTimersByTimeAsync(11_000);
    await waitFor(() => {
      expect(
        screen.getByTestId("host-overview-operation-phase").textContent,
      ).toBe("Update installed — restart host to finish");
    });
    await screen.findByTestId("host-overview-operation-restart");

    vi.useRealTimers();
  });

  it("a failed STATUS read withdraws the debt park's Restart while its last-known sentence stays - the offer needs a live status read, the projection keeps the evidence", async () => {
    // Retained status can still supply the last known version for display.
    // Restart needs live status because the host may already have activated.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let statusCalls = 0;
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.3.0-rc.2",
      overrideHandlers: {
        "host.status": () => {
          statusCalls += 1;
          if (statusCalls > 1) {
            throw new Error("host unreachable");
          }
          return statusWithBusy("1.3.0-rc.2", { kind: "none" }, false, 0);
        },
        "host.getInstallationInfo": () =>
          managedInstallation(installRecord("1.3.0-rc.3", null), null),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    // Debt visible and live: record rc.3 ahead of the running rc.2.
    await screen.findByTestId("host-overview-operation-restart");
    expect(
      screen.getByTestId("host-overview-operation-card").textContent,
    ).not.toContain("Last seen:");

    await vi.advanceTimersByTimeAsync(11_000);
    await waitFor(() => expect(statusCalls).toBe(2));
    await waitFor(() => {
      expect(
        screen.getByTestId("host-overview-operation-phase").textContent,
      ).toContain("Last seen:");
    });
    expect(screen.queryByTestId("host-overview-operation-restart")).toBeNull();

    vi.useRealTimers();
  });

  it("a failed installation read withdraws the staged-wait park and Force update…, not merely the debt row", async () => {
    // Activation debt and staged waits both need a live installation read.
    // Here the second read throws with retries off. The canonical status
    // tests cover paused and stale reads separately.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let installationCalls = 0;
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.3.0-rc.2",
      overrideHandlers: {
        "host.status": () =>
          statusWithBusy("1.3.0-rc.2", { kind: "none" }, true, 2),
        "host.getInstallationInfo": () => {
          installationCalls += 1;
          if (installationCalls === 2) {
            throw new Error("host unreachable");
          }
          return managedInstallation(
            installRecord("1.3.0-rc.2", "1.3.0-rc.2"),
            stagedRecord("1.3.0-rc.3"),
          );
        },
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: true,
          includePreReleasesSource: "explicit-include" as const,
          manifest: clearStagedManifest("1.3.0-rc.3"),
        }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    // Positive control: the installation read is fresh, the staged-wait
    // park and Force update… both show, live and unqualified.
    await screen.findByTestId("host-overview-operation-force-update");
    expect(
      screen.getByTestId("host-overview-operation-phase").textContent,
    ).toBe("Update waits for 2 sessions to finish");

    // Only installation polling fails. Status keeps answering.
    await vi.advanceTimersByTimeAsync(11_000);
    await waitFor(() => expect(installationCalls).toBe(2));
    // Withdrawn, not demoted - see the sibling pin above.
    await waitFor(() => {
      expect(screen.queryByTestId("host-overview-operation-card")).toBeNull();
    });
    expect(
      screen.queryByTestId("host-overview-operation-force-update"),
    ).toBeNull();

    // The next successful poll restores the live park and Force update….
    await vi.advanceTimersByTimeAsync(11_000);
    await waitFor(() => {
      expect(
        screen.getByTestId("host-overview-operation-phase").textContent,
      ).toBe("Update waits for 2 sessions to finish");
    });
    await screen.findByTestId("host-overview-operation-force-update");

    vi.useRealTimers();
  });

  it("an OPEN force-update offer stays open while the installation read is merely unobserved - only an OBSERVED record leg that drops the stage closes it", async () => {
    // The new version in this test has no cached installation data. Keep
    // the offer while its read is pending. A live read can confirm that
    // the stage is gone.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let statusCalls = 0;
    let installationCalls = 0;
    const installationReadsByStatusCall: number[] = [];
    const secondRead = deferredInstallationResponse();
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.status": () => {
          statusCalls += 1;
          return statusWithBusy(
            statusCalls === 1 ? "1.3.0-rc.2" : "1.3.0-rc.3",
            { kind: "none" },
            true,
            2,
          );
        },
        "host.getInstallationInfo": () => {
          installationCalls += 1;
          // See the sibling pin above: WHICH running version the read was
          // issued under is the property, not how many reads there were.
          installationReadsByStatusCall.push(statusCalls);
          if (installationCalls === 1) {
            return managedInstallation(
              installRecord("1.3.0-rc.2", "1.3.0-rc.2"),
              stagedRecord("1.3.0-rc.3"),
            );
          }
          // The running version moved (rc.2 -> rc.3) - the install query
          // re-keys onto a fresh key with no cached data, and this read is
          // left pending: "not observed", not failed.
          return secondRead.promise;
        },
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: true,
          includePreReleasesSource: "explicit-include" as const,
          manifest: clearStagedManifest("1.3.0-rc.3"),
        }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    fireEvent.click(
      await screen.findByTestId("host-overview-operation-force-update"),
    );
    await screen.findByTestId("host-busy-force-defer-dialog");

    // The next `host.status` poll reports the running version moved - the
    // install query re-keys onto a fresh, still-pending read. The dialog
    // stays open through it.
    await vi.advanceTimersByTimeAsync(11_000);
    await waitFor(() => {
      expect(
        installationReadsByStatusCall.filter((call) => call > 1),
      ).not.toHaveLength(0);
    });
    // Give any (incorrect) close a render cycle to have taken effect
    // before asserting the dialog is still there.
    await waitFor(() => {
      expect(screen.getByTestId("host-busy-force-defer-dialog")).toBeTruthy();
    });

    // The pending read now answers - an OBSERVED record leg, under the new
    // running version, that no longer carries the offer's stage. THIS is
    // what closes the dialog.
    await act(async () => {
      secondRead.resolve(
        managedInstallation(installRecord("1.3.0-rc.3", "1.3.0-rc.3"), null),
      );
      await secondRead.promise;
    });
    await waitFor(() => {
      expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();
    });

    vi.useRealTimers();
  });
});

// Force restart cannot activate a pending stage. Wait for installation
// records to confirm there is no staged wait before offering it.
describe("HostOverviewOperationCard — onForceRestart (attempt park)", () => {
  function attemptParkStatus(
    busySessionCount: number,
  ): ResponseOfMethod<HostRpcRegistry, "host.status"> {
    return statusWith(
      attemptOperation({
        phase: "waiting-for-work",
        execution: "active",
        liveness: "active",
        busySessionCount,
      }),
    );
  }

  it("an attempt park with an UNOBSERVED installation read offers no Force restart…", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.5.0",
      overrideHandlers: {
        "host.status": () => attemptParkStatus(2),
        "host.getInstallationInfo": () => new Promise(() => {}),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    await screen.findByTestId("host-overview-operation-card");
    expect(
      screen.queryByTestId("host-overview-operation-force-restart"),
    ).toBeNull();
  });

  it("an attempt park with an OBSERVED installation read carrying no staged wait offers Force restart…", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.5.0",
      // Default `host.getInstallationInfo` answers `{status: "unmanaged"}` -
      // an OBSERVED read whose `deriveLegacyUpdateFacts` carries a null
      // `stagedWait` (nothing to force-activate a stage into).
      overrideHandlers: {
        "host.status": () => attemptParkStatus(2),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    await screen.findByTestId("host-overview-operation-force-restart");
  });

  it("an attempt park on a team's computer offers a viewer no Force restart…", async () => {
    let installationReads = 0;
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.5.0",
      overrideHandlers: {
        "host.status": () => attemptParkStatus(2),
        "host.getInstallationInfo": () => {
          installationReads += 1;
          return { status: "unmanaged" as const };
        },
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    render(
      <ConfigurationSourceContext.Provider value={teamConfigSource("viewer")}>
        <QueryClientProvider client={queryClient}>
          <RunnerHostProvider runnerHost={makeRunnerHost()}>
            <HostSettingsPanel />
          </RunnerHostProvider>
        </QueryClientProvider>
      </ConfigurationSourceContext.Provider>,
    );

    await screen.findByTestId("host-overview-operation-card");
    await waitFor(() => {
      expect(installationReads).toBeGreaterThan(0);
      expect(queryClient.isFetching()).toBe(0);
    });
    expect(
      screen.queryByTestId("host-overview-operation-force-restart"),
    ).toBeNull();
  });

  it("an attempt park with an OBSERVED staged wait offers no Force restart… - Restart cannot activate a stage", async () => {
    // The staged wait is a LEGACY fact from the records, independent of
    // this attempt's own park - Force restart would relaunch the host
    // without ever installing what the stage still waits to apply.
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.5.0",
      installation: managedInstallation(
        installRecord("1.5.0", "1.5.0"),
        stagedRecord("1.6.0"),
      ),
      overrideHandlers: {
        "host.status": () => attemptParkStatus(2),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    await screen.findByTestId("host-overview-operation-card");
    expect(
      screen.queryByTestId("host-overview-operation-force-restart"),
    ).toBeNull();
  });
});

describe("HostOverviewOperationCard — capability gates", () => {
  it("Restart is withheld when host.restart is not negotiated, and an OPEN confirm closes the moment it drops out", async () => {
    // Losing host.restart closes an idle cooperative confirmation. The
    // bridge route needs no such method.
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.3.0-rc.2",
      installation: managedInstallation(
        installRecord("1.3.0-rc.3", null),
        null,
      ),
      overrideHandlers: {
        "host.status": () =>
          statusWithBusy("1.3.0-rc.2", { kind: "none" }, false, 0),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    fireEvent.click(
      await screen.findByTestId("host-overview-operation-restart"),
    );
    await screen.findByTestId("confirm-destructive-dialog");

    // The negotiated set is a subscribed store (`useHostMethodSupport`), so
    // re-recording it under the mounted page is the same signal a
    // re-handshake sends.
    act(() => {
      recordNegotiatedHostMethods(
        "host-a",
        ALL_OVERVIEW_METHODS.filter((method) => method !== "host.restart"),
      );
    });
    await waitFor(() => {
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    });
    expect(screen.queryByTestId("host-overview-operation-restart")).toBeNull();
    // The park itself is still reported - the evidence stays, the dispatch
    // does not.
    expect(
      screen.getByTestId("host-overview-operation-phase").textContent,
    ).toBe("Update installed — restart host to finish");
  });

  it("Force update… is withheld when host.update.install is not negotiated, while the check still runs and the staged entry is offerable", async () => {
    // The check still runs and lists the staged version even when install
    // is unavailable. The card must therefore check support separately.
    let checks = 0;
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.3.0-rc.2",
      installation: managedInstallation(
        installRecord("1.3.0-rc.2", "1.3.0-rc.2"),
        stagedRecord("1.3.0-rc.3"),
      ),
      overrideHandlers: {
        "host.status": () =>
          statusWithBusy("1.3.0-rc.2", { kind: "none" }, true, 2),
        "host.update.check": () => {
          checks += 1;
          return {
            outcome: "ok" as const,
            effectiveIncludePreReleases: true,
            includePreReleasesSource: "explicit-include" as const,
            manifest: clearStagedManifest("1.3.0-rc.3"),
          };
        },
      },
    });
    recordNegotiatedHostMethods(
      "host-a",
      ALL_OVERVIEW_METHODS.filter((method) => method !== "host.update.install"),
    );
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    const card = await screen.findByTestId("host-overview-operation-card");
    expect(card.textContent).toContain("Update waits for 2 sessions to finish");
    // Wait for the check to answer so the absence is the gate's, not the
    // loading frame's: the same fixture WITH the install method negotiated
    // renders the button once this manifest lands (the dispatch pin above).
    await waitFor(() => expect(checks).toBeGreaterThan(0));
    expect(
      screen.queryByTestId("host-overview-operation-force-update"),
    ).toBeNull();
  });
});

/**
 * A zero session count cannot explain a blocked update. Mount the panel
 * to verify that it supplies the CLI requirement to the copy helper,
 * which would otherwise accept either boolean.
 */
describe("HostOverviewOperationCard — a work park under an unmet CLI floor", () => {
  function floorParkFixture(
    manifest: HostAvailableManifest,
  ): OverviewHostFixture {
    return buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.3.0-rc.2",
      installation: managedInstallation(
        installRecord("1.3.0-rc.2", "1.3.0-rc.2"),
        stagedRecord("1.3.0-rc.3"),
      ),
      overrideHandlers: {
        // The observed shape: NOT busy, zero blocking sessions, and an attempt
        // parked with a claim. `busy: false` distinguishes this zero-count
        // case from active work that the session total does not include.
        "host.status": () =>
          statusWithBusy(
            "1.3.0-rc.2",
            attemptOperation({
              phase: "waiting-for-work",
              execution: "active",
              liveness: "active",
              targetVersion: "1.3.0-rc.3",
              busySessionCount: 0,
            }),
            false,
            0,
          ),
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: true,
          includePreReleasesSource: "explicit-include" as const,
          manifest,
        }),
      },
    });
  }

  it("reads the command-line-tools sentence, not the zero-session count", async () => {
    const fixture = floorParkFixture(floorStagedManifest("1.3.0-rc.3"));
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    // While Overview is active, the operation card itself exposes the
    // installation help button beside the CLI-floor sentence so the user
    // does not have to hunt for the Updates tab first.
    await screen.findByTestId("host-overview-operation-installation-help");

    // Once on Updates, the Updates answer card owns "Show installation help"
    // so the notice strip drops its duplicate button.
    await selectHostOverviewTab("updates");
    await screen.findByText(
      "Traycer couldn't determine how its command-line tools were installed on host-a.",
    );
    await waitFor(() => {
      expect(
        screen.getByTestId("host-overview-operation-phase").textContent,
      ).toBe(
        "Update waits for Traycer's command-line tools to be updated — see installation help",
      );
    });
    expect(
      screen.queryByTestId("host-overview-operation-installation-help"),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Show installation help" }),
    ).toBeTruthy();
  });

  it("positive control — the SAME zero-count park with the floor met stays unquantified", async () => {
    const fixture = floorParkFixture(clearStagedManifest("1.3.0-rc.3"));
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    await waitFor(() => {
      expect(
        screen.getByTestId("host-overview-operation-phase").textContent,
      ).toBe("Update waits for work to finish");
    });
  });
});

/**
 * The catalog's CLI requirement alone establishes neither the target's
 * requirement nor the visibility of installation help.
 */
describe("HostOverviewOperationCard — the floor sentence and its affordance", () => {
  function parkStatus(
    targetVersion: string,
    busySessionCount: number,
  ): ResponseOfMethod<HostRpcRegistry, "host.status"> {
    return statusWithBusy(
      "1.3.0-rc.2",
      attemptOperation({
        phase: "waiting-for-work",
        execution: "active",
        liveness: "active",
        targetVersion,
        busySessionCount,
      }),
      busySessionCount > 0,
      busySessionCount,
    );
  }

  function bindFixture(
    fixture: OverviewHostFixture,
    methods: readonly string[],
  ) {
    recordNegotiatedHostMethods("host-a", methods);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
  }

  // ── J1: the sentence must not outlive the button it names ────────────────

  it("(J1a) a RETIRED updates region shows no help button, so the zero-count park stays unquantified", async () => {
    // `installDegrade` (no `host.update.install` negotiated) retires the
    // region: `HostOverviewUpdatesRegion` short-circuits to the degraded
    // notice and renders no remedy row at all. The card is behind no such
    // gate. Falsifies `cliFloorBlocked = updates.cliFloor !== null`, which is
    // true here — the check still runs and the walk still finds the floor.
    let checks = 0;
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.3.0-rc.2",
      installation: managedInstallation(
        installRecord("1.3.0-rc.2", "1.3.0-rc.2"),
        stagedRecord("1.3.0-rc.3"),
      ),
      overrideHandlers: {
        "host.status": () => parkStatus("1.3.0-rc.3", 0),
        "host.update.check": () => {
          checks += 1;
          return {
            outcome: "ok" as const,
            effectiveIncludePreReleases: true,
            includePreReleasesSource: "explicit-include" as const,
            manifest: floorStagedManifest("1.3.0-rc.3"),
          };
        },
      },
    });
    bindFixture(
      fixture,
      ALL_OVERVIEW_METHODS.filter((method) => method !== "host.update.install"),
    );
    renderPanel();
    await selectHostOverviewTab("updates");

    await screen.findByTestId("host-overview-updates-degraded");
    // The floor really was read — otherwise this pin would pass for the
    // trivial reason that there was no floor to substitute on.
    await waitFor(() => expect(checks).toBeGreaterThan(0));
    expect(
      screen.queryByRole("button", { name: "Show installation help" }),
    ).toBeNull();
    expect(
      screen.getByTestId("host-overview-operation-phase").textContent,
    ).toBe("Update waits for work to finish");
  });

  it("does not say that a waiting update waits for the app when the app is too old", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.3.0-rc.2",
      installation: managedInstallation(
        installRecord("1.3.0-rc.2", "1.3.0-rc.2"),
        stagedRecord("1.3.0-rc.3"),
      ),
      overrideHandlers: {
        "host.status": () => parkStatus("1.3.0-rc.3", 0),
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: true,
          includePreReleasesSource: "explicit-include" as const,
          manifest: appFloorManifest("1.3.0-rc.3"),
        }),
      },
    });
    bindFixture(fixture, ALL_OVERVIEW_METHODS);
    renderPanel();
    await selectHostOverviewTab("updates");

    // The app's remedy is on screen, so the floor was read.
    await screen.findByText(/This host update needs a newer version/);
    expect(
      screen.getByTestId("host-overview-operation-phase").textContent,
    ).toBe("Update waits for work to finish");
    expect(
      screen.queryByRole("button", { name: "Show installation help" }),
    ).toBeNull();
  });

  it("(J1b) a scope that turns UNUSABLE takes the help button with it, and the retained sentence drops the floor clause", async () => {
    // Change reachability while keeping the same client and cached manifest.
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.3.0-rc.2",
      installation: managedInstallation(
        installRecord("1.3.0-rc.2", "1.3.0-rc.2"),
        stagedRecord("1.3.0-rc.3"),
      ),
      overrideHandlers: {
        "host.status": () => parkStatus("1.3.0-rc.3", 0),
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: true,
          includePreReleasesSource: "explicit-include" as const,
          manifest: floorStagedManifest("1.3.0-rc.3"),
        }),
      },
    });
    bindFixture(fixture, ALL_OVERVIEW_METHODS);
    const panel = renderPanelPersistent();
    await selectHostOverviewTab("updates");

    // Healthy first: the substitution is on, and its button is really there.
    await waitFor(() => {
      expect(
        screen.getByTestId("host-overview-operation-phase").textContent,
      ).toBe(
        "Update waits for Traycer's command-line tools to be updated — see installation help",
      );
    });
    expect(
      screen.getByRole("button", { name: "Show installation help" }),
    ).toBeTruthy();

    scopeOverrides.current = {
      ...scopeFrom("host-a", fixture),
      status: "unreachable",
    };
    panel.rerender();

    await waitFor(() => {
      expect(
        screen.queryByRole("button", { name: "Show installation help" }),
      ).toBeNull();
    });
    // The offline notice replaces the card. Its phase clause omits CLI
    // advice because installation help is unavailable.
    expect(screen.queryByTestId("host-overview-operation-card")).toBeNull();
    const notice = screen.getByTestId(
      "host-overview-offline-notice",
    ).textContent;
    expect(notice).toContain("waited for work to finish");
    expect(notice).not.toContain("installation help");
  });

  // ── J2: the floor named must be the PARK's, not the summary walk's ───────

  it("(J2a) a park on an INSTALLABLE version keeps the count sentence, though the walk's own candidate is floored", async () => {
    // The catalog selects rc.4, but the parked rc.3 is installable.
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.3.0-rc.2",
      installation: managedInstallation(
        installRecord("1.3.0-rc.2", "1.3.0-rc.2"),
        stagedRecord("1.3.0-rc.3"),
      ),
      overrideHandlers: {
        "host.status": () => parkStatus("1.3.0-rc.3", 2),
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: true,
          includePreReleasesSource: "explicit-include" as const,
          manifest: splitFloorManifest(),
        }),
      },
    });
    bindFixture(fixture, ALL_OVERVIEW_METHODS);
    renderPanel();
    await selectHostOverviewTab("updates");

    // The walk DID find a floor — the remedy row is on screen. Without this
    // the pin would pass on a page with no floor anywhere.
    await screen.findByRole("button", { name: "Show installation help" });
    expect(
      screen.getByTestId("host-overview-operation-phase").textContent,
    ).toBe("Update waits for 2 sessions to finish");
  });

  it("(J2b) the same manifest, with the park ON the floored version, does substitute", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.3.0-rc.2",
      installation: managedInstallation(
        installRecord("1.3.0-rc.2", "1.3.0-rc.2"),
        stagedRecord("1.3.0-rc.3"),
      ),
      overrideHandlers: {
        "host.status": () => parkStatus("1.3.0-rc.4", 0),
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: true,
          includePreReleasesSource: "explicit-include" as const,
          manifest: splitFloorManifest(),
        }),
      },
    });
    bindFixture(fixture, ALL_OVERVIEW_METHODS);
    renderPanel();
    await selectHostOverviewTab("updates");

    await screen.findByRole("button", { name: "Show installation help" });
    await waitFor(() => {
      expect(
        screen.getByTestId("host-overview-operation-phase").textContent,
      ).toBe(
        "Update waits for Traycer's command-line tools to be updated — see installation help",
      );
    });
  });

  // ── 3b: never beside a force control that works ──────────────────────────

  it("(3b) a BOUND park with live work keeps the count sentence AND its working Force update…", async () => {
    // Two floors, not one. The manifest's per-version requirement is what
    // gates the record-derived staged force; a bound attempt's Force dispatches
    // `host.update.continue`, which the host answers against its OWN
    // bound-intent floor (`cli-failed {cli-too-old}`) and which this page does
    // not gate on the catalog. So the button here is live, and a sentence
    // saying the update waits on the command-line tools while the button that
    // resumes it sits beside the words is the same lie in the other direction.
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.3.0-rc.2",
      installation: managedInstallation(
        installRecord("1.3.0-rc.2", "1.3.0-rc.2"),
        stagedRecord("1.3.0-rc.3"),
      ),
      overrideHandlers: {
        "host.status": () => parkStatus("1.3.0-rc.3", 2),
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: true,
          includePreReleasesSource: "explicit-include" as const,
          manifest: floorStagedManifest("1.3.0-rc.3"),
        }),
      },
    });
    bindFixture(fixture, [...ALL_OVERVIEW_METHODS, "host.update.continue"]);
    renderPanel();

    const force = await screen.findByTestId(
      "host-overview-operation-force-update",
    );
    expect(force.hasAttribute("disabled")).toBe(false);
    expect(
      screen.getByTestId("host-overview-operation-phase").textContent,
    ).toBe("Update waits for 2 sessions to finish");
  });

  it("(3b zero count) a BOUND park with NO live work substitutes, and renders no Force at all", async () => {
    // Negotiating `host.update.continue` supplies a handler, but at zero
    // sessions `offersForceRestart` hides the button. The tools sentence
    // therefore contradicts no working control.
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.3.0-rc.2",
      installation: managedInstallation(
        installRecord("1.3.0-rc.2", "1.3.0-rc.2"),
        stagedRecord("1.3.0-rc.3"),
      ),
      overrideHandlers: {
        "host.status": () => parkStatus("1.3.0-rc.3", 0),
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: true,
          includePreReleasesSource: "explicit-include" as const,
          manifest: floorStagedManifest("1.3.0-rc.3"),
        }),
      },
    });
    bindFixture(fixture, [...ALL_OVERVIEW_METHODS, "host.update.continue"]);
    renderPanel();
    await selectHostOverviewTab("updates");

    await screen.findByRole("button", { name: "Show installation help" });
    await waitFor(() => {
      expect(
        screen.getByTestId("host-overview-operation-phase").textContent,
      ).toBe(
        "Update waits for Traycer's command-line tools to be updated — see installation help",
      );
    });
    // The half that makes this cell different from (3b): the handler exists,
    // the button does not.
    expect(
      screen.queryByTestId("host-overview-operation-force-update"),
    ).toBeNull();
  });

  it("(3b positive control) the RECORD-derived staged wait under the same floor substitutes, and offers no Force", async () => {
    // Without `host.update.continue`, the CLI requirement blocks the
    // legacy Force update route even with two sessions.
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.3.0-rc.2",
      installation: managedInstallation(
        installRecord("1.3.0-rc.2", "1.3.0-rc.2"),
        stagedRecord("1.3.0-rc.3"),
      ),
      overrideHandlers: {
        "host.status": () => parkStatus("1.3.0-rc.3", 2),
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: true,
          includePreReleasesSource: "explicit-include" as const,
          manifest: floorStagedManifest("1.3.0-rc.3"),
        }),
      },
    });
    bindFixture(fixture, ALL_OVERVIEW_METHODS);
    renderPanel();
    await selectHostOverviewTab("updates");

    await screen.findByRole("button", { name: "Show installation help" });
    await waitFor(() => {
      expect(
        screen.getByTestId("host-overview-operation-phase").textContent,
      ).toBe(
        "Update waits for Traycer's command-line tools to be updated — see installation help",
      );
    });
    expect(
      screen.queryByTestId("host-overview-operation-force-update"),
    ).toBeNull();
  });
});

// Only Settings shows success and auto-collapses it. Failed attempts
// require manual dismissal. Settings and the landing banner share
// `landingDismissedAttemptIds`, so one dismissal hides that failure on both
// and spares newer attempts.
describe("HostOverviewOperationCard — terminal acknowledgement (Settings)", () => {
  const HOST_ID = "host-a";

  function completeOperation(attemptId: string): HostStatusUpdateOperationV2 {
    return attemptOperation({
      attemptId,
      phase: "complete",
      execution: "terminal",
      liveness: "terminal",
    });
  }

  function bindComplete(attemptId: string): void {
    const fixture = buildOverviewHostFixture({
      hostId: HOST_ID,
      isLocalMachine: true,
      overrideHandlers: {
        "host.status": () => statusWith(completeOperation(attemptId)),
      },
    });
    recordNegotiatedHostMethods(HOST_ID, ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom(HOST_ID, fixture);
  }

  it("a completed attempt offers a manual Dismiss (host-overview-operation-dismiss), and clicking it hides the card immediately", async () => {
    bindComplete("attempt-complete-a");
    renderPanel();

    const card = await screen.findByTestId("host-overview-operation-card");
    expect(card.textContent).toMatch(/Updated to v2\.1\.0/);

    fireEvent.click(
      await screen.findByTestId("host-overview-operation-dismiss"),
    );
    await waitFor(() => {
      expect(screen.queryByTestId("host-overview-operation-card")).toBeNull();
    });
    expect(
      useHostUpdateBannerStore.getState().landingDismissedAttemptIds,
    ).toContain("attempt-complete-a");
  });

  it("the Settings surface auto-collapses a completed attempt on its own after HOST_UPDATE_COMPLETE_ACKNOWLEDGE_MS, with no landing banner mounted", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    bindComplete("attempt-complete-timer");
    renderPanel();

    await screen.findByTestId("host-overview-operation-card");
    expect(
      useHostUpdateBannerStore.getState().landingDismissedAttemptIds,
    ).not.toContain("attempt-complete-timer");

    await vi.advanceTimersByTimeAsync(
      HOST_UPDATE_COMPLETE_ACKNOWLEDGE_MS + 100,
    );

    await waitFor(() => {
      expect(screen.queryByTestId("host-overview-operation-card")).toBeNull();
    });
    expect(
      useHostUpdateBannerStore.getState().landingDismissedAttemptIds,
    ).toContain("attempt-complete-timer");
  });

  it("a finalizing-record view (a refused completion write, running the target version) is dismissible the same way", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: HOST_ID,
      isLocalMachine: true,
      overrideHandlers: {
        "host.status": () => ({
          ...statusWith(
            attemptOperation({
              attemptId: "attempt-finalizing-1",
              phase: "verifying",
              liveness: "interrupted",
              targetVersion: "2.1.0",
            }),
          ),
          hostVersion: "2.1.0",
          updateProgress: { state: "updating", error: null },
        }),
      },
    });
    recordNegotiatedHostMethods(HOST_ID, ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom(HOST_ID, fixture);
    renderPanel();

    const card = await screen.findByTestId("host-overview-operation-card");
    await waitFor(() => {
      expect(card.textContent).toMatch(/update record is still open/);
    });

    fireEvent.click(
      await screen.findByTestId("host-overview-operation-dismiss"),
    );
    await waitFor(() => {
      expect(screen.queryByTestId("host-overview-operation-card")).toBeNull();
    });
    expect(
      useHostUpdateBannerStore.getState().landingDismissedAttemptIds,
    ).toContain("attempt-finalizing-1");
  });

  it("a dismissal survives a remount, and does not pre-dismiss a NEWER attempt id on the same host", async () => {
    bindComplete("attempt-old-settings");
    const queryClient1 = renderPanel();

    await screen.findByTestId("host-overview-operation-card");
    fireEvent.click(
      await screen.findByTestId("host-overview-operation-dismiss"),
    );
    await waitFor(() => {
      expect(screen.queryByTestId("host-overview-operation-card")).toBeNull();
    });
    await waitFor(() => {
      expect(queryClient1.isFetching()).toBe(0);
    });

    // Remount to verify the dismissal survives outside component state.
    cleanup();
    hostBindingMock.current = null;
    bindComplete("attempt-old-settings");
    const queryClient2 = renderPanel();
    // Wait for the status reply before asserting absence; the card is also
    // absent during the initial loading frame.
    await waitFor(() => {
      expect(statusHostVersion(queryClient2, "host-a")).toBe("1.5.0");
    });
    expect(screen.queryByTestId("host-overview-operation-card")).toBeNull();

    // A NEWER attempt id on the same host is not pre-dismissed.
    cleanup();
    hostBindingMock.current = null;
    bindComplete("attempt-new-settings");
    renderPanel();
    await screen.findByTestId("host-overview-operation-card");
  });

  function bindFailed(attemptId: string): void {
    const fixture = buildOverviewHostFixture({
      hostId: HOST_ID,
      isLocalMachine: true,
      overrideHandlers: {
        "host.status": () =>
          statusWith(
            attemptOperation({
              attemptId,
              phase: "failed",
              execution: "terminal",
              liveness: "terminal",
              error: {
                code: "verify-timeout",
                message: "the host did not become healthy at that version",
                phase: "verifying",
              },
            }),
          ),
      },
    });
    recordNegotiatedHostMethods(HOST_ID, ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom(HOST_ID, fixture);
  }

  it("a FAILED attempt offers a manual Dismiss, clicking it hides the card, and the dismissal is remembered by attempt id", async () => {
    bindFailed("attempt-failed-dismiss");
    renderPanel();

    const card = await screen.findByTestId("host-overview-operation-card");
    expect(card.textContent).toMatch(/Update failed/);
    fireEvent.click(
      await screen.findByTestId("host-overview-operation-dismiss"),
    );
    await waitFor(() => {
      expect(screen.queryByTestId("host-overview-operation-card")).toBeNull();
    });
    expect(
      useHostUpdateBannerStore.getState().landingDismissedAttemptIds,
    ).toContain("attempt-failed-dismiss");
  });

  it("a FAILED attempt is never auto-collapsed — only the person dismisses it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      bindFailed("attempt-failed-no-timer");
      renderPanel();
      await screen.findByTestId("host-overview-operation-card");
      await vi.advanceTimersByTimeAsync(
        HOST_UPDATE_COMPLETE_ACKNOWLEDGE_MS * 2,
      );
      expect(
        screen.queryByTestId("host-overview-operation-card"),
      ).not.toBeNull();
      expect(
        useHostUpdateBannerStore.getState().landingDismissedAttemptIds,
      ).not.toContain("attempt-failed-no-timer");
    } finally {
      vi.useRealTimers();
    }
  });

  it("a FAILED attempt already dismissed (by id) on the landing banner is dismissed on Settings too, and a NEWER failed attempt id is not", async () => {
    useHostUpdateBannerStore
      .getState()
      .dismissLandingAttempt("attempt-failed-shared");
    bindFailed("attempt-failed-shared");
    const queryClient = renderPanel();
    await waitFor(() => {
      expect(statusHostVersion(queryClient, HOST_ID)).toBe("1.5.0");
    });
    expect(screen.queryByTestId("host-overview-operation-card")).toBeNull();
    await waitFor(() => {
      expect(queryClient.isFetching()).toBe(0);
    });

    // Tear the first tree down for real (`QueryClient.unmount` would only
    // detach the cache, leaving the panel mounted beside the next one).
    cleanup();
    hostBindingMock.current = null;
    bindFailed("attempt-failed-newer");
    renderPanel();
    const card = await screen.findByTestId("host-overview-operation-card");
    expect(card.textContent).toMatch(/Update failed/);
    expect(
      screen.queryByTestId("host-overview-operation-dismiss"),
    ).not.toBeNull();
  });

  const NON_TERMINAL_CASES: ReadonlyArray<{
    readonly name: string;
    readonly operation: HostStatusUpdateOperationV2;
  }> = [
    {
      name: "active (downloading)",
      operation: attemptOperation({ phase: "downloading" }),
    },
    {
      name: "parked (waiting-for-work)",
      operation: attemptOperation({
        phase: "waiting-for-work",
        execution: "parked",
        busySessionCount: 2,
      }),
    },
  ];

  it.each(NON_TERMINAL_CASES)(
    "offers no dismiss control for a $name attempt",
    async ({ operation }) => {
      const fixture = buildOverviewHostFixture({
        hostId: HOST_ID,
        isLocalMachine: true,
        overrideHandlers: {
          "host.status": () => statusWith(operation),
        },
      });
      recordNegotiatedHostMethods(HOST_ID, ALL_OVERVIEW_METHODS);
      hostBindingMock.current = bindingWith(fixture.client);
      scopeOverrides.current = scopeFrom(HOST_ID, fixture);
      renderPanel();

      await screen.findByTestId("host-overview-operation-card");
      expect(
        screen.queryByTestId("host-overview-operation-dismiss"),
      ).toBeNull();
    },
  );

  // Disconnect keeps the attempt id while the view changes to `unknown`.
  // Dismissals and the completion timer must still follow that id.
  describe("retained (stale) success — PR2069 regression", () => {
    function bindDisconnectable(operation: HostStatusUpdateOperationV2): {
      readonly disconnect: () => void;
    } {
      const fixture = buildOverviewHostFixture({
        hostId: HOST_ID,
        isLocalMachine: true,
        overrideHandlers: {
          "host.status": () => statusWith(operation),
        },
      });
      recordNegotiatedHostMethods(HOST_ID, ALL_OVERVIEW_METHODS);
      hostBindingMock.current = bindingWith(fixture.client);
      const connectedScope = scopeFrom(HOST_ID, fixture);
      scopeOverrides.current = connectedScope;
      return {
        disconnect: () => {
          scopeOverrides.current = { ...connectedScope, status: "unreachable" };
        },
      };
    }

    it("a completed attempt is dismissible while reachable; once the scope goes unusable the offline notice takes over and the card (with it) withdraws", async () => {
      // The offline notice has no phase clause for a completed attempt.
      const { disconnect } = bindDisconnectable(
        completeOperation("attempt-retained-dismiss"),
      );
      const panel = renderPanelPersistent();

      await screen.findByTestId("host-overview-operation-card");
      await waitFor(() => {
        expect(
          screen.getByTestId("host-overview-operation-phase").textContent,
        ).toBe("Updated to v2.1.0");
      });

      fireEvent.click(
        await screen.findByTestId("host-overview-operation-dismiss"),
      );
      await waitFor(() => {
        expect(screen.queryByTestId("host-overview-operation-card")).toBeNull();
      });
      expect(
        useHostUpdateBannerStore.getState().landingDismissedAttemptIds,
      ).toContain("attempt-retained-dismiss");

      // Going unusable afterward is a no-op for the (already dismissed) card:
      // the offline notice is the tab's only unreachable wording now.
      disconnect();
      panel.rerender();
      await screen.findByTestId("host-overview-offline-notice");
      expect(screen.queryByTestId("host-overview-operation-card")).toBeNull();
    });

    it("a FRESH dismissal stays hidden once the view demotes to retained/stale — it does not reappear on disconnect", async () => {
      const { disconnect } = bindDisconnectable(
        completeOperation("attempt-fresh-then-retained"),
      );
      const panel = renderPanelPersistent();

      await screen.findByTestId("host-overview-operation-card");
      fireEvent.click(
        await screen.findByTestId("host-overview-operation-dismiss"),
      );
      await waitFor(() => {
        expect(screen.queryByTestId("host-overview-operation-card")).toBeNull();
      });

      // Same transition the sibling test above renders "Last seen: …" for
      // when not dismissed; here it must not resurrect a dismissed card.
      disconnect();
      panel.rerender();
      expect(screen.queryByTestId("host-overview-operation-card")).toBeNull();
    });

    it("a FAILED attempt is dismissible while reachable; once the scope goes unusable the offline notice replaces the card and the dismissal holds", async () => {
      // Failures have no offline phase clause. A dismissal made while
      // reachable must survive the transition to `unknown`.
      const { disconnect } = bindDisconnectable(
        attemptOperation({
          attemptId: "attempt-retained-failed",
          phase: "failed",
          execution: "terminal",
          liveness: "terminal",
        }),
      );
      const panel = renderPanelPersistent();

      await screen.findByTestId("host-overview-operation-card");
      await waitFor(() => {
        expect(
          screen.getByTestId("host-overview-operation-phase").textContent,
        ).toBe("Update failed");
      });
      fireEvent.click(
        await screen.findByTestId("host-overview-operation-dismiss"),
      );
      await waitFor(() => {
        expect(screen.queryByTestId("host-overview-operation-card")).toBeNull();
      });
      expect(
        useHostUpdateBannerStore.getState().landingDismissedAttemptIds,
      ).toContain("attempt-retained-failed");

      disconnect();
      panel.rerender();
      await screen.findByTestId("host-overview-offline-notice");
      expect(screen.queryByTestId("host-overview-operation-card")).toBeNull();
    });

    it("a fresh success that demotes to retained mid-window still auto-collapses at the original deadline, not a restarted one", async () => {
      // The panel owns the timer. Disconnect hides the card immediately,
      // so only the store shows whether the original deadline fired.
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const { disconnect } = bindDisconnectable(
        completeOperation("attempt-deadline"),
      );
      const panel = renderPanelPersistent();

      await screen.findByTestId("host-overview-operation-card");

      // Disconnect mid-window: same attemptId, so the timer isn't re-armed.
      await vi.advanceTimersByTimeAsync(
        HOST_UPDATE_COMPLETE_ACKNOWLEDGE_MS / 2,
      );
      disconnect();
      panel.rerender();
      await screen.findByTestId("host-overview-offline-notice");
      expect(screen.queryByTestId("host-overview-operation-card")).toBeNull();
      expect(
        useHostUpdateBannerStore.getState().landingDismissedAttemptIds,
      ).not.toContain("attempt-deadline");

      await vi.advanceTimersByTimeAsync(
        HOST_UPDATE_COMPLETE_ACKNOWLEDGE_MS / 2 + 100,
      );
      await waitFor(() => {
        expect(
          useHostUpdateBannerStore.getState().landingDismissedAttemptIds,
        ).toContain("attempt-deadline");
      });
    });
  });
});
