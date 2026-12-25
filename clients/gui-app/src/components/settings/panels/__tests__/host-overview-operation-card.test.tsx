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

// `HostRestartSessions` (mounted inside `RestartHostConfirmDialog` and
// `HostBusyForceDeferDialog`, both reachable from this card's Restart
// controls) calls `useFocusModel()` -> `useConnectableHostIds()` ->
// `useHostDirectoryList()`, which reads `binding.directory` unconditionally
// at render time and subscribes via `directory.onChange` in an effect. A
// binding mock with no `directory` throws ("Invalid value used as weak map
// key" / "directory.onChange is not a function") the moment either dialog
// opens, so every fixture below needs one even though this suite never reads
// its answer.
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

// `HostOverviewOperationCard` renders measured byte progress
// (`host-overview-operation-bytes`) independently of percentage — the
// counterpart to the landing banner's own bytes coverage, since both surfaces
// share `operationProgressBytes`/`showsProgressBar`.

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
 * A host binding whose `directory` answers with an empty listing and inert
 * change subscription — this suite never asserts on the directory itself,
 * only on the fact that `HostRestartSessions` can mount beneath it without
 * throwing.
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

// Same `QueryClient`/tree kept alive across a `rerender` - the shape
// `host-overview-lifecycle-gate.test.tsx`'s `renderPanelPersistent` uses -
// so a later mutation of `scopeOverrides.current`/`hostBindingMock.current`
// (a Settings host swap) is observed by the SAME mounted subtree rather than
// torn down and rebuilt with it. A fresh element on every call, not a
// captured/reused one: React bails out of re-rendering a subtree entirely
// when the SAME element reference is passed to `rerender` twice.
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

// Same as `statusWith`, but lets the coarse `updateProgress` marker vary
// independently of the attempt record - the shipped legacy `traycer host
// update` path reports `updateOperation: {kind:"none"}` with the marker
// carrying the whole signal, and that is exactly the shape this suite's
// coarse-progress tests below exercise.
function statusWithCoarseProgress(
  operation: HostStatusUpdateOperationV2,
  updateProgress: ResponseOfMethod<
    HostRpcRegistry,
    "host.status"
  >["updateProgress"],
): ResponseOfMethod<HostRpcRegistry, "host.status"> {
  return { ...statusWith(operation), updateProgress };
}

// Same shape as `statusWith`, but with `hostVersion`/`busy`/`busySessionCount`
// all explicit - `statusWith` hardcodes `hostVersion: "1.5.0"`, which the
// staged-wait fixture below must NOT inherit: the facts read `busy` and
// `busySessionCount` off this SAME `host.status` reply, and reusing
// `statusWith`'s fixed version would mismatch the fixture's own installed
// record and manufacture a spurious activation debt.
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

/**
 * The minimum-viable `HostInstallRecord`/`HostStagedRecord` pair for the
 * record-derived park suite below - every field the wire schema requires
 * (`protocol/src/config/installation-records.ts`), populated with benign
 * placeholders except `version`/`runtimeVersion`, which each test varies.
 */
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
 * ONE manifest, TWO versions with opposite floors: the staged rc.3 installs on
 * this host's tools, and a NEWER rc.4 does not. The summary walk picks rc.4 (it
 * scans newest first and a floored candidate still wins the walk), so
 * `updates.cliFloor` is non-null while a park on rc.3 is not floored at all.
 *
 * This is the separating case the two `floorParkFixture` cases cannot be: both
 * of those stage exactly the version the walk picks, so the walk's floor and
 * the park's floor coincide by construction and any predicate keyed on either
 * one passes.
 */
function splitFloorManifest(): HostAvailableManifest {
  // Both builders return exactly one version (their own doc says so), so the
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

// The coarse `updateProgress` marker, carried BESIDE `updateOperation:
// {kind:"none"}` - the shipped legacy `traycer host update` path's whole
// vocabulary for "in flight" or "just failed". Before this field was wired
// through, a @1.3 host running that path rendered as "Host is up to date"
// (the pre-fix `idle` card) on the very Overview whose Update had just
// started - the incident `isQuietUpdateView`'s gate exists to prevent.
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
 * Q11, at the CARD rather than at the projector.
 *
 * The projector's own suite pins the routing; this pins that the Overview
 * actually MOUNTS it — the seam and its consumers are separate failures, and
 * this epic has already shipped a fix whose call site was unwired.
 *
 * The situation: `traycer host update` verified the host healthy at the target
 * and then could not durably conclude the attempt record. The CLI leaves the
 * record alone and exits non-zero, so the host reports a `verifying` attempt
 * whose executor is gone while serving the target version. Before this, that
 * rendered the destructive failure card — "update failed" over a machine
 * provably running the new version.
 */
describe("HostOverviewOperationCard — a refused completion write is not a failure", () => {
  /**
   * `statusWith`, but the running version is the thing under test — and the
   * COARSE MARKER is present, because that is the production shape.
   *
   * The CLI's refusal arm writes nothing at all, which means it also does not
   * clear its own `{state:"updating"}` marker: what a host actually reports
   * here is that marker BESIDE the untouched `verifying` record. Pinning with
   * `updateProgress: null` would have tested a shape that never occurs and
   * left the marker's precedence unverified — the projector consults the
   * coarse marker only for `operation === null` / `{kind:"none"}`, and this is
   * what holds it to that.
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
    // The failure treatment, asserted as ABSENT rather than assumed: the card
    // picks its border/fill/text colour off `view.kind === "failed"`, so this
    // is the difference between a red card and a neutral one.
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
    // On THIS surface the destructive treatment is the whole of the failure
    // arm — the Overview card has no Retry and no Diagnostics button, and
    // `offersForceRestart` is false for a terminal record — so asserting its
    // absence is asserting the absence of every destructive affordance the card
    // can express. The banner suite holds the Retry half, which is where a
    // retry affordance actually exists.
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
    // The control, and the half that must not regress: an executor that died
    // in `verifying` on a host still serving the old version IS a failed
    // update, and it keeps every bit of its failure treatment.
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

// The two record-derived parks (`legacy-update-facts.ts`), mounted end to
// end through `HostSettingsPanel`: the Overview derives `legacyFacts` from
// `host.getInstallationInfo` beside `host.status`, and the card renders
// exactly one control per park - Restart for activation debt, Force update…
// for a staged wait blocked on live work.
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
    // Falsification: gating `onForceUpdate` on the view kind instead of the
    // `stagedWait` fact, or gating `onForceRestart`'s button on the wrong
    // predicate, would put one of these on screen beside Restart.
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
    // Falsification: keying `onRestart` off `view.kind === "waiting-to-activate"`
    // instead of the `activationDebt` fact would make this null once the
    // coarse marker outranked the park's own kind.
    await screen.findByTestId("host-overview-operation-restart");
  });

  it("a TERMINAL superseded attempt beside real debt still renders the debt sentence AND Restart (D-49)", async () => {
    // The mounted end of `fleet-update-view.test.ts`'s D-49 pins, and the
    // state D-47 produces: another actor delivered rc.3, this host is still
    // running rc.2, and the executor ended ITS attempt `superseded` - no
    // error, nothing owed on the attempt. The records are the only thing that
    // knows a restart is owed.
    //
    // Falsification: drop the terminal fall-through in `fleet-update-view.ts`
    // and the attempt arm takes the frame, `superseded` projects `idle`,
    // `isQuietUpdateView` hides the card, and BOTH assertions below go red -
    // which is the "nothing on screen after an Updating… toast" outcome the
    // rule exists to prevent.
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

    // The card exists at all, which `superseded` -> `idle` would not produce:
    // `idle` is quiet and the Overview renders nothing for it.
    await screen.findByTestId("host-overview-operation-card");
    // And it is the DEBT park's sentence, not the attempt's.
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

    // The remedy sentence is the answer card's own answer, on Updates; the
    // operation card itself lives in the notices strip and is on screen on
    // every tab regardless.
    await selectHostOverviewTab("updates");
    await screen.findByText(
      "Traycer couldn't determine how its command-line tools were installed on host-a.",
    );
    await screen.findByTestId("host-overview-operation-card");
    // The negatives below are half a pin on their own: a card rendered in some
    // other view would also have no force controls. Anchor them to the
    // staged-wait phase they are about.
    //
    // The anchor is the TOOLS sentence, not the count, and that is the point
    // of the substitution rather than a weakening of this pin: this fixture is
    // a park under an unmet floor, and the two sessions it names are not what
    // is holding the update. Closing them would resume nothing — the floored
    // stage is unreachable to this host's CLI at any session count, which is
    // exactly why the two force controls below are withheld. See
    // `host-update-operation-copy.test.ts` for the rule and its floor-met half.
    expect(
      screen.getByTestId("host-overview-operation-phase").textContent,
    ).toBe(
      "Update waits for Traycer's command-line tools to be updated — see installation help",
    );
    // Removing `!updates.stagedEntryOfferable` from the panel's Force gate
    // would expose Force update for this CLI-floor refusal (the floored
    // staged version is not offerable); this negative affordance pin must
    // turn RED under that ablation.
    expect(
      screen.queryByTestId("host-overview-operation-force-update"),
    ).toBeNull();
    // Restoring a non-null onForceRestart for a staged wait would offer a
    // fallback restart control that cannot activate the floored stage; this
    // negative no-restart pin must turn RED under that ablation.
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
    // The answer card withholds its own answer while an update is in flight
    // (this park has neither a CLI-floor remedy nor activation debt to
    // except it), and a current host's answer is quiet anyway, so no answer
    // card renders here. The settled-render anchor is the check's
    // OWN answer landing in the cache — not merely REQUESTED
    // (`checkCalls > 0` can pass during the still-loading frame, before the
    // negative assertions below have anything to be negative ABOUT).
    await waitFor(() => {
      const queries = queryClient.getQueryCache().findAll({
        queryKey: hostQueryKeys.methodScope("host-a", "host.update.check"),
      });
      expect(queries.some((query) => query.state.status === "success")).toBe(
        true,
      );
    });
    await act(async () => {});
    // Same anchor as above: the absent controls must be absent FROM the
    // staged-wait card, not from some other view.
    expect(
      screen.getByTestId("host-overview-operation-phase").textContent,
    ).toBe("Update waits for 2 sessions to finish");
    // Treating an absent staged entry as clear would make Force reachable while
    // its floor is unknown; this negative unknown-evidence pin must turn RED.
    expect(
      screen.queryByTestId("host-overview-operation-force-update"),
    ).toBeNull();
    // Restoring a non-null onForceRestart for a staged wait would offer a
    // fallback restart control that cannot activate the absent stage; this
    // negative no-restart pin must turn RED under that ablation.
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
    // The failure line lands on the answer card's own answer, on Updates;
    // the force control that triggers it is the notices strip's operation
    // card, which is on screen on every tab regardless.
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
      // Removing click-time revalidation would dispatch the stale staged
      // version; this negative mutation pin must turn RED under that ablation.
      expect(installCalls).toEqual([]);
      expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();
      expect(
        screen.getByTestId("host-overview-update-attempt-failed").textContent,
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
    // The failure line lands on the answer card's own answer, on Updates.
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
        screen.getByTestId("host-overview-update-attempt-failed").textContent,
      ).toContain(
        "Traycer couldn't verify that v1.3.0-rc.3 can be installed on host-a.",
      );
      expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();
    });
  });

  it("no park (install matches running, host idle, nothing staged) - no card at all", async () => {
    // Regression pin. Falsification: `legacyFactsView` (or the panel's own
    // `legacyFacts` derivation) returning a non-null park here would put the
    // card back on screen for a host with nothing to report.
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

    // Wait for a render derived from the status/installation reply before
    // asserting absence, exactly as the sibling "no coarse marker" test above
    // does - otherwise the assertion would pass vacuously during the loading
    // frame. Read the same status query the panel uses to establish that its
    // reply has arrived.
    await waitFor(() => {
      expect(statusHostVersion(queryClient, "host-a")).toBe("1.5.0");
    });
    expect(screen.queryByTestId("host-overview-operation-card")).toBeNull();
  });

  it("activation debt + staged wait: an UNUSABLE scope keeps the sentence (qualified as retained) but withdraws Restart", async () => {
    // Mirrors `host-overview-lifecycle-gate.test.tsx`'s (c2): the retained
    // record-derived facts survive an unusable scope (nothing about the
    // READ changes - same cached `host.status`/`host.getInstallationInfo`
    // responses), but `hasLiveSource`/`connected` (both wired to `usable`)
    // demote the projection to `unknown` with a retained `lastKnownKind`,
    // which `describeUpdateOperation` renders as an inline "Last seen: …"
    // qualification (`carriesQualificationInline`) rather than the separate
    // `(last known)` marker - so the phase sentence itself is the proof of
    // qualification here, exactly as (c2) reads it for the live attempt. The
    // panel's own `!usable` guard on `onRestart` (`host-overview-panel.tsx`)
    // withdraws the control entirely rather than merely disabling it - the
    // same rule (c2) pins for the header actions.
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

    // Nothing about the read changes - only the scope stops being usable,
    // the way a negotiated peer going unreachable would leave it. The
    // notices strip's `!offline` gate (`host-overview-panel.tsx`'s
    // `operationShown`) withholds the operation card entirely once the scope
    // is unusable — the offline notice is the strip's only wording then, and
    // it carries the retained phase clause itself — so the qualification
    // this pin is about now shows there instead of on
    // `host-overview-operation-phase`.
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

    // The offline notice's clause alone does not prove demotion: a live
    // `waiting-to-activate` view prints the identical "with vX installed and
    // waiting for a restart" phrase, since `describeLastSeenUpdateClause`'s
    // table is keyed on the phase, not on `qualified`. The surface that used
    // to make that distinction (the header pill's own table) is gone along
    // with the pill, and the operation card that still carries a
    // demoted-vs-live phrase table is itself withdrawn here by the same
    // `!offline` gate. The demotion mechanism stays covered independent of
    // this unusable-scope scenario — see the retained-bytes test above
    // (a genuine live-to-demoted transition on a scope that stays USABLE,
    // where the card is still on screen to show it) and the
    // `inFlightUpdateKind` retained-view cases in
    // `host-overview-notices.test.tsx`.
  });

  it("staged wait: an UNUSABLE scope keeps the sentence (qualified as retained) but withdraws Force update…", async () => {
    // Doubly guaranteed here, unlike the Restart case above: `offersForceRestart`
    // (`fleet-update-view.ts`) requires `view.kind === "waiting-for-work"`,
    // and the SAME demotion that qualifies the sentence also flips `view.kind`
    // to `unknown` - so the button's absence is not a clean isolation of the
    // panel's own `!usable` guard on `onForceUpdate` the way the Restart
    // button's absence isolates its `!usable` guard (that one has no
    // `view.kind`-based gate of its own). Both guards agree here; this pins
    // the observable requirement (no dispatch route on an unusable scope),
    // not which of the two guards is doing the work for THIS control.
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

    // The notices strip's `!offline` gate withholds the operation card
    // entirely once the scope is unusable (the offline notice is the
    // strip's only wording then, and it carries the retained phase clause
    // itself).
    await waitFor(() => {
      expect(
        screen.getByTestId("host-overview-offline-notice").textContent,
      ).toMatch(/waited for work to finish/);
    });
    expect(screen.queryByTestId("host-overview-operation-card")).toBeNull();
    expect(
      screen.queryByTestId("host-overview-operation-force-update"),
    ).toBeNull();

    // Same as the activation-debt pin above: a live `waiting-for-work` view
    // prints the identical "waited for work to finish" phrase, so the
    // offline notice's clause alone cannot prove demotion, and the surface
    // that used to prove it (the header pill) is gone along with the card
    // it would have discriminated against. See that pin's comment for where
    // the demotion mechanism stays covered.
  });

  it("(c4) an OPEN force-update offer CLOSES when the scope turns unusable — the withdrawal of the Force update… control, one commit late", async () => {
    // Companion to `host-overview-lifecycle-gate.test.tsx`'s (c3), for the
    // OTHER dialog `host-overview-panel.tsx`'s `!usable` rule closes:
    // `if (!usable && forceUpdateOffer !== null) setForceUpdateOffer(null);`.
    // The sibling test above ("staged wait ... withdraws Force update…")
    // pins that the CONTROL disappears on an unusable scope; this pins the
    // stronger claim - an offer already OPEN before the scope turned
    // unusable does not survive either, because confirming it would dispatch
    // `host.update.install {force: true}` over a client the scope no longer
    // vouches for. Falsification: comment out that `if` in the panel and the
    // final `waitFor` below goes red while the dialog stays on screen.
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

    // THE FIX: the scope turns unusable — same predicate the sibling test
    // above demotes the phase sentence and withdraws the control on — and
    // the already-open offer closes, one commit late.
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

// `useHostInstallationInfoQuery` (`host-overview-rpc.ts`): keyed by the
// RUNNING version the caller has observed (`cacheKeyIdentity: [runningVersion]`)
// and disabled until one is known. Both pins ablate by reverting to the OLD
// shape - no key, no gate - which is exactly what let a record fetched under
// the PREVIOUS running version answer a comparison against a version that has
// since moved.
describe("HostOverviewOperationCard — installation query keyed by running version", () => {
  it("a running-version change does not compare the OLD install record against the NEW version", async () => {
    // Falsification: drop `cacheKeyIdentity: [runningVersion]` from
    // `useHostInstallationInfoQuery` (set `undefined`) and the SAME query
    // keeps serving the rc.2 install record while `host.status` already
    // reports rc.3 - the debt card renders "v1.3.0-rc.2 is installed" for a
    // host that has already moved past it.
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
          // WHICH running version this read was issued under, which is the
          // property the pin is actually about. A raw call COUNT is not: the
          // old key has its own 10 s poll, and whether that fires before or
          // after the status response re-keys the query is timer-interleaving,
          // not behaviour — an extra read on a key the observer is about to
          // abandon changes nothing on screen.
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
    // AT LEAST two, not exactly two: the installation query's own 10 s poll
    // and the status poll that re-keys it fire from the same tick, and their
    // order is not this pin's to assume - when the installation poll lands
    // first it is the second call (served the pending read below) and the
    // re-key is the third. Every call past the first returns the still-pending
    // read, so the count says only that the re-key asked afresh; the
    // load-bearing assertions are the two card checks below.
    await waitFor(() => {
      // A read issued UNDER the new running version — the re-key actually
      // happened — rather than "exactly two reads have happened", which the
      // old key's own poll can make false without changing anything the pin
      // is about.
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
    // Falsification: drop `!installationLive` from the `legacyFacts`
    // derivation in `host-overview-panel.tsx` (back to a bare data check)
    // and the card keeps showing the LAST successful record's debt, with a
    // live Restart, through a read that has since started failing.
    // `canonicalReadIsLive` withdraws on `isError` too, so this pin
    // exercises that arm specifically; the "activation debt + staged wait:
    // an UNUSABLE scope…" pin above exercises the status-leg demotion via
    // `usable`, which is the one that keeps a qualified sentence.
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

    // The next installation poll throws - the status read keeps succeeding
    // beside it, so this failure is the installation leg's alone. The
    // record leg is WITHDRAWN, not demoted: `host.status` reports no
    // operation, so with no facts there is nothing for the card to show -
    // no "Last seen" sentence, no Restart. (An UNUSABLE scope is the case
    // that keeps the sentence qualified; that demotion travels through the
    // status leg - see the unusable-scope pins. Expiring the whole
    // observation here instead would demote a live attempt on one failed
    // record read.)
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
    // The status leg's twin of the installation-read pin above. `legacyFacts`
    // keeps the retained status payload on purpose - its `hostVersion` is
    // what lets the projection render the park qualified - but the OFFERS
    // are gated on `statusLive` (`canonicalReadIsLive` over the status
    // read's health, `usable` included): a Restart pressed off an old
    // `hostVersion` would restart a host that may already have activated.
    // Falsification: gate `onRestart` on `usable` alone again and the
    // Restart below stays pressable under the "Last seen:" sentence.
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

    // The next status poll throws; the installation read keeps succeeding
    // beside it, so this is the status leg's own failure. The park is
    // DEMOTED, not withdrawn - the retained payload still says what was last
    // seen - and the control that would act on it is gone.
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
    // The sibling of the activation-debt pin above, for the OTHER row
    // `legacyFacts` feeds: `deriveLegacyUpdateFacts` computes `activationDebt`
    // and `stagedWait` off the SAME object, so an isError read must withdraw
    // both, not just whichever one an earlier pin happened to check.
    // `host.status` keeps answering the whole time - the busy/session-count
    // sentence and the Force offer both come from ONE `legacyFacts`
    // derivation, so this is still the installation leg's own
    // `!installationLive` gate, not a `host.status`-side demotion (the
    // production doc's other two `canonicalReadIsLive` arms - `paused` and
    // `isStale` - are exercised directly against the function in
    // `canonical-status-observation.test.ts`; this app's queries run with
    // `networkMode: "always"`, so a real installation-read outage always
    // surfaces as `isError` here, per the production comment above
    // `installationLive`).
    //
    // Falsification: drop `!installationLive` from the `legacyFacts`
    // derivation and the card keeps offering Force update… through a read
    // that has started failing.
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

    // The next installation poll throws - `host.status` keeps succeeding
    // beside it, so this failure is the installation leg's alone. The
    // sentence is retained and qualified; Force update… is withdrawn.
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
    // Companion to "(c4)" (which closes the dialog on `!usable`): a demoted
    // installation read is a DIFFERENT signal from scope reachability. The
    // panel's close guard is `legacyFacts !== null && stagedVersion
    // mismatch` - an unobserved read (`legacyFacts === null`) fails that
    // first clause and leaves the dialog alone, because "we don't know
    // right now" is not "the stage is gone".
    //
    // "Unobserved" is `installationQuery.data === undefined` - which, per
    // the production comment above `installationLive`
    // (`host-overview-panel.tsx`), only arises on first load or when the
    // RUNNING version moves and the install query re-keys onto a fresh,
    // still-pending read (`cacheKeyIdentity: [runningVersion]`). A read that
    // has merely started failing is NOT this: `canonicalReadIsLive` demotes
    // it, but the cache still carries its last successful payload, so
    // `legacyFacts` stays non-null (retained) - the case the sibling pins
    // above pin as a DEMOTION of the sentence, not an absence of facts. This
    // pin therefore drives "unobserved" through a running-version bump
    // whose fresh key is left pending, not through an `isError` read.
    //
    // Falsification: drop the `legacyFacts !== null` guard (close whenever
    // `(legacyFacts?.stagedWait ?? null)?.stagedVersion !== offer.stagedVersion`,
    // treating null facts as a mismatch) and the dialog closes as soon as
    // the running version moves, before the fresh read ever answers.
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

// `HostOverviewOperationCard` — `onForceRestart` (an ATTEMPT park's Force
// restart…, as opposed to a legacy staged wait's Force update…): gated on
// `legacyFacts !== null && legacyFacts.stagedWait === null` in
// `host-overview-panel.tsx` - an attempt park offers no route to activate a
// stage the records still describe, and an UNOBSERVED record leg does not
// vouch that no stage waits either.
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
    // Falsification: drop the `legacyFacts !== null` half of the gate
    // (offer whenever `stagedWait === null`, treating an unobserved read as
    // "no stage") and the button below appears despite the installation
    // read never having answered.
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.5.0",
      overrideHandlers: {
        "host.status": () => attemptParkStatus(2),
        // Never answers - `legacyFacts` stays "not observed" (`undefined`
        // data), same gate `installationQuery.data === undefined` already
        // gives it, no isError/isStale needed to prove this half.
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
    // The card's controls sit behind the same capability gates as the
    // header's Restart: a method the handshake declined is not offered from
    // the card either. Two halves, two falsifications: drop
    // `restartDegrade === null` from the card's `onRestart` gate in
    // `host-overview-panel.tsx` and the button survives the drop; drop the
    // render-time close on `restartDegrade !== null` and the confirm stays
    // open over a control the page no longer offers.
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
    // `installDegrade` retires the updates REGION but leaves the check
    // query enabled, so the manifest still lists the staged version and
    // `stagedEntryOfferable` is true - the only thing between this button
    // and a dispatch the host would refuse is the card's own
    // `updates.degrade !== null` gate. Falsification: drop it from
    // `onForceUpdate` in `host-overview-panel.tsx` and the button renders.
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
 * The WIRING for the CLI-floor park sentence, from a matrix run on real
 * hardware: an rc-era CLI in the slot (below the projected release's floor), a
 * host sitting `Online · Idle`, and an attempt parked at `waiting-for-work`
 * with a claim. The page must use its own CLI-floor finding for the remedy;
 * the zero session count does not name the reason the host cannot resume.
 *
 * `host-update-operation-copy.test.ts` pins the substitution RULE against the
 * copy table directly. What that cannot see is whether this surface passes the
 * flag at all, or passes a constant: `describeUpdateOperation` is handed a
 * boolean and will honour `false` for a floored host exactly as faithfully as
 * it honours `true`. So this mounts the real panel and lets the region's own
 * summary walk find the floor, which is the fact `cliFloorBlocked` claims.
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
    // The affordance the sentence points at is genuinely on screen. Without
    // this the pin would pass for a sentence sending people to a button the
    // floor gate never rendered.
    expect(
      screen.getByRole("button", { name: "Show installation help" }),
    ).toBeTruthy();
  });

  it("positive control — the SAME zero-count park with the floor met stays unquantified", async () => {
    // Discriminates on the floor rather than on the park: everything but the
    // manifest is identical, so a `cliFloorBlocked` hard-wired to `true` (or a
    // substitution that ignored the flag) turns this red.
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
 * The three ways the floor-park sentence's PREDICATE can be wrong while its
 * RULE is right, each found by a mounted probe rather than by reading. The
 * first shipped version keyed on `updates.cliFloor !== null`, which is neither
 * what puts the help button on screen nor a fact about the park's own version.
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

  it("(J1b) a scope that turns UNUSABLE takes the help button with it, and the retained sentence drops the floor clause", async () => {
    // The floor is read while everything is healthy, then only the SCOPE
    // changes — same client, same cached manifest, nothing about the read
    // moves. The whole region sits behind `!usable`, the card does not. The
    // shipped predicate left "Last seen: Update waits for Traycer's
    // command-line tools… — see installation help" on screen with no help
    // anywhere on the page.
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
    // The Status tab withholds the update card entirely once the host
    // can't be reached - the offline notice is the tab's only unreachable
    // wording then, and its clause (`describeLastSeenUpdateClause`) never
    // names the CLI-floor fix at all (it is built with `cliFloorBlocked:
    // false` unconditionally) - so there is no route left to a "Last seen: …
    // — see installation help" sentence with no button anywhere on the page.
    expect(screen.queryByTestId("host-overview-operation-card")).toBeNull();
    const notice = screen.getByTestId(
      "host-overview-offline-notice",
    ).textContent;
    expect(notice).toContain("waited for work to finish");
    expect(notice).not.toContain("installation help");
  });

  // ── J2: the floor named must be the PARK's, not the summary walk's ───────

  it("(J2a) a park on an INSTALLABLE version keeps the count sentence, though the walk's own candidate is floored", async () => {
    // `splitFloorManifest`: the walk picks the floored rc.4, so
    // `updates.cliFloor` is non-null — but the park is on rc.3, which this
    // host's tools install perfectly well. The sentence must describe the
    // park. Falsifies any predicate keyed on the walk's candidate.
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
    // The positive half of J2a: identical fixture but the park targets rc.4.
    // Discriminates on the park's version alone.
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
    // The cell that isolates the RENDER half of condition 3, and the observed
    // hardware case besides. `host.update.continue` IS negotiated here, so
    // `parkForceControl` is non-null exactly as in (3b) — but at a zero count
    // `offersForceRestart` is false and the card draws no button, so there is
    // no working control for the sentence to contradict and it must
    // substitute. Falsifies narrowing condition 3 to the HANDLER alone
    // (`!(parkForceControl !== null)`), which (3b) and its control both
    // survive: the first has a live count and the second has no bound method,
    // so neither one moves when the `offersForceRestart` half is dropped.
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
    // Same manifest, same count, `host.update.continue` NOT negotiated — so
    // the park routes to `legacyStagedForce`, which the floor withholds
    // (a floored stage is not `stagedEntryOfferable`). Nothing to contradict
    // the sentence, so the sentence stands. This and the case above differ by
    // one negotiated method.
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

// `useHostUpdateCompletion` (`hooks/host/use-host-update-completion.ts`):
// a completed/finalizing-record update is SETTINGS-ONLY. The landing banner
// never renders that kind at all and never calls this hook (G9,
// `host-update-banner-bound.test.tsx`), so there is no cross-surface contract
// to pin for a success — this card owns the manual dismiss, the auto-collapse
// timer, and its own write into `landingDismissedAttemptIds`. A FAILURE is
// dismissible here as well, by hand only, through the same per-attempt list
// the landing banner writes: one dismissal hides the failure on both
// surfaces, and a newer attempt id arrives undismissed.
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
    // Same shape the "a refused completion write is not a failure" suite
    // above uses to reach `finalizing-record`: an abandoned `verifying`
    // executor, host running the target, coarse `{state:"updating"}` marker
    // beside the untouched record.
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

    // Remount: unmount the tree and mount a fresh one, same attempt id. The
    // dismissal is persisted zustand state (not component state), so it
    // survives a genuine unmount/remount, not merely a rerender.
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
    // A prior landing dismissal writes this attempt id into the SAME
    // per-attempt list the Settings card consults, so the failure is hidden
    // on both surfaces at once.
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

  // Disconnecting demotes a live view to
  // `unknown`/`lastKnownKind` with the same attemptId, and the completion
  // hook used to resolve an id only off `view.kind` — so a retained success
  // lost its dismiss/timer, and a fresh dismissal stopped matching once the
  // kind changed and the card reappeared.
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
      // The Status tab changes what "retained" MEANS for this card: it now
      // withholds the update card entirely while the host can't be reached
      // (`offline`) and shows the ONE offline notice in its place — carrying
      // whatever phase clause applies, which for `complete` is none (see
      // `LAST_SEEN_CLAUSE.complete === null` in `host-update-operation-copy.ts`).
      // So a stale completed attempt is no longer dismissible from a scope
      // that has gone unusable; dismissing it is still live right up to that
      // point, which is what this pin now proves.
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
      // A terminal `failed` phase: staleness retains the raw phase, so only
      // a phase that already IS "failed" retains as failed. The Status tab
      // withholds the update card entirely once the host can't be reached —
      // the offline notice is the tab's only unreachable wording then — so
      // the retained "Last seen: Update failed" sentence this pin used to
      // read off the card now lives there instead (with no phase clause:
      // `LAST_SEEN_CLAUSE.failed === null`). The dismiss is offered for the
      // failure exactly as for a success, and a dismissal taken while
      // reachable is not resurrected by the demotion to `unknown`.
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
      // The timer this pin is about (`useHostUpdateCompletion`) lives at
      // PANEL level, not on the card, specifically so it keeps running
      // whatever the card is showing — see that hook's own doc comment. Once
      // the scope goes unusable the Status tab withholds the card in favor
      // of the offline notice, which makes `host-overview-operation-card`
      // absent from the moment of disconnect regardless of the timer — so
      // this pin now reads the timer's effect off the STORE it writes to,
      // the one observable that still distinguishes "still counting down"
      // from "fired".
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
