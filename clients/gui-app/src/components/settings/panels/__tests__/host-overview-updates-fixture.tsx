import type { ReactElement, ReactNode } from "react";
import {
  cleanup,
  render,
  renderHook,
  screen,
  type RenderHookResult,
  type RenderResult,
} from "@testing-library/react";
import { toast } from "sonner";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { vi } from "vitest";
import type {
  HostAvailableManifest,
  HostGetInstallationInfoResponseV11,
} from "@traycer/protocol/host/maintenance/index";
import type { HostStatusStoreFormats } from "@traycer/protocol/host/status/index";
import type {
  HostInstallRecord,
  HostStagedRecord,
  StoredCliInstallManifest,
} from "@traycer/protocol/config/installation-records";
import { HOST_APP_FLOOR_REASON } from "@traycer-clients/shared/host-version/client-floor-reason";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { __resetAppLocalNotificationsStoreForTests } from "@/stores/notifications/app-local-notifications-store";
import {
  recordNegotiatedHostManifest,
  recordNegotiatedHostMethods as recordNegotiatedHostMethodsByName,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ManifestMethodEntry } from "@traycer/protocol/framework/index";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { plainHostEntry } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { resetHostServiceWriteLatchesForTest } from "@/components/settings/panels/host-service-write-latch-store";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import type {
  DesktopAppUpdateSnapshot,
  DesktopAppUpdatesBridge,
} from "@/lib/windows/types";
import { HostSettingsPanel } from "@/components/settings/panels/host-settings-panel";
import {
  hostInstallRecord as installRecord,
  hostStagedRecord as stagedRecord,
  managedHostInstallation as managedInstallation,
  type OverviewHostFixture,
} from "@/components/settings/panels/__tests__/host-overview-test-support";
import {
  useHostOverviewUpdates,
  type HostOverviewUpdatesState,
} from "@/components/settings/panels/host-overview-updates-state";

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
const sandboxListState = vi.hoisted<{
  current: {
    readonly sandboxes: readonly { readonly hostId: string }[];
  } | null;
}>(() => ({ current: null }));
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
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", () => ({
  useSandboxList: () => ({ data: sandboxListState.current }),
}));

interface HostBindingMock {
  readonly hostClient: unknown;
  readonly directory: {
    readonly list: () => Promise<readonly []>;
    readonly onChange: (listener: () => void) => {
      readonly dispose: () => void;
    };
    readonly getLocalEntry: () => null;
    readonly getLocalHostId: () => string | null;
    readonly findById: (hostId: string) => HostDirectoryEntry | null;
  };
}
const hostBindingMock = vi.hoisted((): { current: HostBindingMock | null } => ({
  current: null,
}));
const toastObservation = vi.hoisted(
  (): {
    onToast: ((message: unknown, options: unknown) => void) | null;
    onErrorToast: ((message: unknown, options: unknown) => void) | null;
  } => ({ onToast: null, onErrorToast: null }),
);
vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return { ...actual, useHostBinding: () => hostBindingMock.current };
});

vi.mock("sonner", () => {
  const callable = vi.fn((message: unknown, options: unknown) => {
    toastObservation.onToast?.(message, options);
    return "test-toast-id";
  });
  return {
    toast: Object.assign(callable, {
      success: vi.fn(),
      error: vi.fn((message: unknown, options: unknown) => {
        toastObservation.onErrorToast?.(message, options);
        return "test-error-toast-id";
      }),
      info: vi.fn(),
      message: vi.fn(),
    }),
  };
});

export function cleanupOverviewUpdates(): void {
  resetHostServiceWriteLatchesForTest();
  __resetAppLocalNotificationsStoreForTests();
  useDesktopDialogStore.setState({ reportIssueAvailable: false });
  cleanup();
  resetNegotiatedManifests();
  scopeOverrides.current = {};
  hostBindingMock.current = null;
  sandboxListState.current = null;
  toastObservation.onToast = null;
  toastObservation.onErrorToast = null;
  vi.mocked(toast).mockClear();
  vi.mocked(toast.info).mockClear();
  vi.mocked(toast.error).mockClear();
  vi.mocked(toast.success).mockClear();
  vi.useRealTimers();
}

export const ALL_OVERVIEW_METHODS = [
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

export function recordOverviewHostMethods(
  hostId: string,
  methods: readonly string[],
  installMinor: number,
  statusMinor: number,
): void {
  recordNegotiatedHostMethodsByName(hostId, methods);
  const manifest: Record<string, ManifestMethodEntry> = {};
  for (const method of methods) {
    manifest[method] = {
      major: 1,
      minor: negotiatedMinorFor(method, installMinor, statusMinor),
    };
  }
  recordNegotiatedHostManifest(hostId, manifest);
}

/** Only the two methods this suite varies carry a negotiated minor. */
function negotiatedMinorFor(
  method: string,
  installMinor: number,
  statusMinor: number,
): number {
  if (method === "host.update.install") return installMinor;
  if (method === "host.status") return statusMinor;
  return 0;
}

// Keep existing fixture call sites concise while retaining the negotiated
// minor needed by explicit downgrade rows.
export function recordNegotiatedHostMethods(
  hostId: string,
  methods: readonly string[],
): void {
  recordOverviewHostMethods(hostId, methods, 2, 0);
}

export function scopeFrom(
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
export function bindingWith(hostClient: unknown): HostBindingMock {
  return bindingWithDirectory(hostClient, plainHostEntry);
}

export function bindingWithDirectory(
  hostClient: unknown,
  findById: (hostId: string) => HostDirectoryEntry | null,
): HostBindingMock {
  return {
    hostClient,
    directory: {
      list: () => Promise.resolve([]),
      onChange: () => ({ dispose: () => undefined }),
      getLocalEntry: () => null,
      getLocalHostId: () => null,
      findById,
    },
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

export async function waitForButton(name: string): Promise<HTMLElement> {
  return screen.findByRole("button", { name });
}

/**
 * The panel tree, over a caller-supplied query client.
 *
 * Split from `renderPanel` so a test can RE-render the same element with the
 * same client — which is what a scoped-host switch actually is. Building a
 * fresh client would tear the subtree down instead, and a test whose subtree
 * remounts cannot observe state that is supposed to survive a remount or be
 * cleared without one.
 */
export function panelElement(client: QueryClient): ReactElement {
  return panelElementIn(client, makeRunnerHost());
}

function panelElementIn(
  client: QueryClient,
  runnerHost: IRunnerHost,
): ReactElement {
  return (
    <QueryClientProvider client={client}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <HostSettingsPanel />
      </RunnerHostProvider>
    </QueryClientProvider>
  );
}

export function newQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
}

export function renderPanel(): RenderResult & {
  readonly queryClient: QueryClient;
} {
  const queryClient = newQueryClient();
  return { ...render(panelElement(queryClient)), queryClient };
}

/** The panel in a desktop app whose updater is in the given state. */
export function renderPanelInDesktop(
  snapshot: DesktopAppUpdateSnapshot,
): RenderResult {
  const answer = () => Promise.resolve(snapshot);
  const appUpdates: DesktopAppUpdatesBridge = {
    getSnapshot: answer,
    checkForUpdates: answer,
    downloadUpdate: answer,
    installUpdate: answer,
    setAllowPrerelease: () =>
      Promise.resolve({ outcome: "unchanged", snapshot }),
    resolveCompatRecovery: () =>
      Promise.resolve({
        route: "manual",
        rcCandidateVersion: null,
        stagedVersion: null,
      }),
    onChange: (handler) => {
      queueMicrotask(() => handler(snapshot));
      return { dispose: () => undefined };
    },
  };
  return render(
    panelElementIn(
      newQueryClient(),
      Object.assign(makeRunnerHost(), { appUpdates }),
    ),
  );
}

/** The provenance an explicit override produces — never `installed-rc`. */
export function sourceForExplicit(
  include: boolean,
): "explicit-include" | "explicit-exclude" {
  return include ? "explicit-include" : "explicit-exclude";
}

/**
 * A `host.update.check` manifest with an arbitrary number of versions, in the
 * same shape `updateCheckManifest` (`host-overview-test-support.ts`) builds —
 * that helper deliberately produces only ONE entry, so the multi-version
 * cases here assemble the manifest by hand instead of growing a second
 * exported helper for a shape only this file needs.
 */
export function multiVersionManifest(
  versions: readonly string[],
): HostAvailableManifest {
  return {
    schemaVersion: 1,
    generatedAt: "2026-08-12T00:00:00Z",
    latest: versions[0],
    versions: versions.map((version) => ({
      version,
      releasedAt: "2026-08-12T00:00:00Z",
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
          signatureAlgorithm: "minisign" as const,
          publicKeyId: "key-1",
        },
      },
    })),
  };
}

/**
 * A one-version manifest whose entry carries exactly ONE platform key — the
 * ambiguous shape `platformAssetFor` must judge: a current CLI's projected
 * answer and a legacy single-platform release both look like this, and only
 * the registry's platform string says which host the key belongs to.
 */
export function soleKeyManifest(
  version: string,
  soleKey: string,
): HostAvailableManifest {
  return {
    schemaVersion: 1,
    generatedAt: "2026-08-12T00:00:00Z",
    latest: version,
    versions: [
      {
        version,
        releasedAt: "2026-08-12T00:00:00Z",
        releaseNotesUrl: "https://example.invalid/notes",
        yanked: false,
        deprecationReason: null,
        requiredCliVersion: null,
        platforms: {
          [soleKey]: {
            available: true,
            unavailableReason: null,
            url: "https://example.invalid/host.tar.gz",
            sizeBytes: 1024,
            sha256: "a".repeat(64),
            signatureUrl: "https://example.invalid/host.tar.gz.minisig",
            signatureAlgorithm: "minisign" as const,
            publicKeyId: "key-1",
          },
        },
      },
    ],
  };
}

export function rowFor(
  rows: readonly HTMLElement[],
  version: string,
): HTMLElement {
  const row = rows.find((candidate) =>
    candidate.textContent.includes(`v${version}`),
  );
  if (row === undefined) {
    throw new Error(`no version row rendered for v${version}`);
  }
  return row;
}

// Not `export … from`: Vitest runs that line before this file's `vi.mock`
// calls, and every module it loads would keep the real `sonner`.
export { installRecord, stagedRecord, managedInstallation };

export function managedInstallationWithCli(
  install: HostInstallRecord,
  cliVersion: string,
  source: StoredCliInstallManifest["source"],
  binaryPath: string,
): HostGetInstallationInfoResponseV11 {
  // Built directly rather than spread from `managedInstallation`: that helper
  // returns the response UNION, and TypeScript will not add `cliManifest` to a
  // spread it cannot narrow to the managed arm.
  return {
    status: "managed",
    installRecord: install,
    stagedRecord: null,
    cliManifest: {
      version: cliVersion,
      installedAt: "2026-09-06T00:00:00Z",
      binaryPath,
      source,
      pendingUpgrade: null,
    },
  };
}

export function managedInstallationWithCliAndStage(
  install: HostInstallRecord,
  staged: HostStagedRecord,
): HostGetInstallationInfoResponseV11 {
  return {
    status: "managed",
    installRecord: install,
    stagedRecord: staged,
    cliManifest: {
      version: "1.2.0",
      installedAt: "2026-09-06T00:00:00Z",
      binaryPath: "/home/u/.local/bin/traycer",
      source: "manual",
      pendingUpgrade: null,
    },
  };
}

export function floorManifest(
  version: string,
  available: boolean,
): HostAvailableManifest {
  const base = multiVersionManifest([version]);
  return {
    ...base,
    versions: base.versions.map((entry) => ({
      ...entry,
      requiredCliVersion: "1.3.0",
      platforms: {
        "darwin-arm64": {
          ...entry.platforms["darwin-arm64"],
          available,
          unavailableReason: available
            ? null
            : "Needs Traycer CLI 1.3.0 or newer (this host's CLI is 1.2.0).",
        },
      },
    })),
  };
}

/** The executing CLI found the app on its computer too old for `version`. */
export function appFloorManifest(version: string): HostAvailableManifest {
  const base = multiVersionManifest([version]);
  return {
    ...base,
    versions: base.versions.map((entry) => ({
      ...entry,
      platforms: {
        "darwin-arm64": {
          ...entry.platforms["darwin-arm64"],
          available: false,
          unavailableReason: HOST_APP_FLOOR_REASON,
        },
      },
    })),
  };
}

export function floorManifestWithoutRequiredVersion(
  version: string,
): HostAvailableManifest {
  const manifest = floorManifest(version, false);
  return {
    ...manifest,
    versions: manifest.versions.map((entry) => ({
      ...entry,
      requiredCliVersion: null,
      platforms: {
        "darwin-arm64": {
          ...entry.platforms["darwin-arm64"],
          unavailableReason: "Needs Traycer CLI ",
        },
      },
    })),
  };
}

export function lowerRcFallbackManifest(): HostAvailableManifest {
  const stableFloor = floorManifest("1.3.0", false).versions[0];
  const rc = multiVersionManifest(["1.3.0-rc.2"]).versions[0];
  return {
    schemaVersion: 1,
    generatedAt: "2026-09-06T00:00:00Z",
    latest: "1.3.0",
    versions: [stableFloor, { ...rc, requiredCliVersion: "1.2.0" }],
  };
}

export const SELECTED_RC_CASES = [
  {
    name: "a yanked floor-refused stable",
    stableYanked: true,
    stableReason:
      "Needs Traycer CLI 1.3.0 or newer (this host's CLI is 1.2.0).",
  },
  {
    name: "a non-floor unavailable stable",
    stableYanked: false,
    stableReason: "platform build withdrawn",
  },
] as const;

type SelectedRcCase = (typeof SELECTED_RC_CASES)[number];

export function selectedRcManifest(
  testCase: SelectedRcCase,
): HostAvailableManifest {
  const stableBase = multiVersionManifest(["1.3.0"]).versions[0];
  const rcBase = multiVersionManifest(["1.3.0-rc.2"]).versions[0];
  const stable = {
    ...stableBase,
    yanked: testCase.stableYanked,
    requiredCliVersion: "1.3.0",
    platforms: {
      "darwin-arm64": {
        ...stableBase.platforms["darwin-arm64"],
        available: false,
        unavailableReason: testCase.stableReason,
      },
    },
  };
  const rc = {
    ...rcBase,
    requiredCliVersion: "1.3.0-rc.4",
    platforms: {
      "darwin-arm64": {
        ...rcBase.platforms["darwin-arm64"],
        available: false,
        unavailableReason:
          "Needs Traycer CLI 1.3.0-rc.4 or newer (this host's CLI is 1.2.0).",
      },
    },
  };
  return {
    ...multiVersionManifest(["1.3.0", "1.3.0-rc.2"]),
    latest: "1.3.0",
    versions: [stable, rc],
  };
}

interface UpdatesHookFixture {
  readonly client: OverviewHostFixture["client"];
  readonly hostId: string;
  readonly runningVersion: string;
  readonly stagedVersion: string | null;
  readonly storeFormats: HostStatusStoreFormats | null;
}

export function renderUpdatesHook(
  input: UpdatesHookFixture,
): RenderHookResult<
  HostOverviewUpdatesState,
  { readonly children: ReactNode }
> & { readonly queryClient: QueryClient } {
  return renderUpdatesHookWithWritable({ ...input, writable: true });
}

export function renderUpdatesHookWithWritable({
  client,
  hostId,
  runningVersion,
  stagedVersion,
  storeFormats,
  writable,
}: UpdatesHookFixture & { readonly writable: boolean }): RenderHookResult<
  HostOverviewUpdatesState,
  { readonly children: ReactNode }
> & { readonly queryClient: QueryClient } {
  const queryClient = newQueryClient();
  const rendered = renderHook(
    () =>
      useHostOverviewUpdates({
        client,
        hostName: "host-a",
        hostId,
        runningVersion,
        storeFormats,
        install: null,
        activationDebt: null,
        platformKey: "darwin-arm64",
        cliManifest: null,
        isLocalMachine: false,
        desktopUpdate: null,
        stagedVersion,
        enabled: true,
        checkDegrade: null,
        installDegrade: null,
        busy: false,
        inFlight: false,
        writable,
        incarnation: "test-incarnation",
        foregroundUpdateLine: null,
      }),
    {
      wrapper: (props: { readonly children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          {props.children}
        </QueryClientProvider>
      ),
    },
  );
  return { ...rendered, queryClient };
}
export { scopeOverrides };
export { sandboxListState };
export { hostBindingMock };
export { toastObservation };
