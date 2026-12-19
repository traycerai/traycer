import type { ReactElement, ReactNode } from "react";
import {
  cleanup,
  render,
  screen,
  type RenderResult,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { vi } from "vitest";
import {
  recordNegotiatedHostManifest,
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ManifestMethodEntry } from "@traycer/protocol/framework/index";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { SandboxListFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import type { HostStatusUpdateOperationV2 } from "@traycer/protocol/host/status/index";
import type { HostInstallRecord } from "@traycer/protocol/config/installation-records";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import {
  createFakeSandboxBinding,
  type FakeSandboxAuth,
} from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { resetHostDirectoryRows } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { useAuthStore } from "@/stores/auth/auth-store";
import { resetHostServiceWriteLatchesForTest } from "@/components/settings/panels/host-service-write-latch-store";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { HostSettingsPanel } from "@/components/settings/panels/host-settings-panel";
import {
  buildOverviewHostFixture,
  hostInstallRecord,
  hostStagedRecord as stagedRecord,
  hostUpdateAttempt as attempt,
  managedHostInstallation as managedInstallation,
  openHostOverviewMenu,
  updateCheckManifest,
  type OverviewHostFixture,
} from "@/components/settings/panels/__tests__/host-overview-test-support";

export {
  hostUpdateAttempt as attempt,
  managedHostInstallation as managedInstallation,
  hostStagedRecord as stagedRecord,
} from "@/components/settings/panels/__tests__/host-overview-test-support";

vi.mock("@/components/settings/host-scope/use-scoped-stream-binding", () => ({
  useScopedStreamBinding: () => null,
}));

// A marker carrying the host its scope names, so the Overview case below can
// see the section mounted for the picker's host.
vi.mock("@/components/settings/panels/host-overview-settings-card", () => ({
  HostOverviewOpening: (props: { readonly children: ReactNode }) =>
    props.children,
  HostOverviewSettingsCardSlot: (props: { readonly hostId: string | null }) => (
    <div data-testid="host-settings-source" data-host-id={props.hostId ?? ""} />
  ),
}));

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

// This directory also feeds the policy-route hook, so panel tests can change
// the host row and notify its existing subscription just as a registry update
// would. Restart confirmations use the same subscription for host sessions.
interface HostBindingMock {
  readonly hostClient: unknown;
  readonly auth: FakeSandboxAuth;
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
vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return { ...actual, useHostBinding: () => hostBindingMock.current };
});

vi.mock("sonner", () => {
  // `toast` is CALLABLE as well as a namespace: a pre-send transport notice
  // uses the plain `toast(...)` rather than `toast.error(...)`. A namespace-
  // only mock would throw on that path rather than fail an assertion.
  const base = vi.fn();
  return {
    toast: Object.assign(base, {
      success: vi.fn(),
      error: vi.fn(),
      info: vi.fn(),
      message: vi.fn(),
    }),
  };
});
vi.mock("@/lib/reportable-error-toast", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/reportable-error-toast")>();
  return {
    ...actual,
    reportableErrorToast: vi.fn(actual.reportableErrorToast),
  };
});

/** Every method the Overview reads, PLUS the two bound update dispatches. */
export const METHODS_WITH_BOUND = [
  "host.status",
  "host.identity.get",
  "host.identity.set",
  "host.getInstallationInfo",
  "host.restart",
  "host.doctor",
  "host.update.check",
  "host.update.install",
  "host.update.activate",
  "host.update.continue",
  "diagnostics.logs.tail",
] as const;

/** The pre-cutover manifest — no `host.update.activate` / `.continue`. */
export const METHODS_WITHOUT_BOUND = [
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

export function record(hostId: string, methods: readonly string[]): void {
  recordNegotiatedHostMethods(hostId, methods);
  const manifest: Record<string, ManifestMethodEntry> = {};
  for (const method of methods) manifest[method] = { major: 1, minor: 0 };
  manifest["host.update.install"] = { major: 1, minor: 2 };
  recordNegotiatedHostManifest(hostId, manifest);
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
  const sandboxBinding = createFakeSandboxBinding();
  return {
    hostClient,
    auth: sandboxBinding.auth,
    directory: {
      list: () => Promise.resolve([]),
      onChange: () => ({ dispose: () => undefined }),
      getLocalEntry: () => null,
      getLocalHostId: () => null,
      findById: () => null,
    },
  };
}

export function bindingWithMutableEntry(
  hostClient: unknown,
  initialEntry: HostDirectoryEntry | null,
): {
  readonly binding: HostBindingMock;
  readonly setEntry: (entry: HostDirectoryEntry | null) => void;
} {
  const listeners = new Set<() => void>();
  let entry = initialEntry;
  const sandboxBinding = createFakeSandboxBinding();
  const pendingList = new Promise<SandboxListFetchResult>(() => undefined);
  sandboxBinding.auth.listSandboxes.mockImplementation(() => pendingList);
  return {
    binding: {
      hostClient,
      auth: sandboxBinding.auth,
      directory: {
        list: () => Promise.resolve([]),
        onChange: (listener) => {
          listeners.add(listener);
          return {
            dispose: () => {
              listeners.delete(listener);
            },
          };
        },
        getLocalEntry: () => null,
        getLocalHostId: () => null,
        findById: () => entry,
      },
    },
    setEntry: (next) => {
      entry = next;
      for (const listener of listeners) listener();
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

function newQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
}

export function panelElement(client: QueryClient): ReactElement {
  return (
    <QueryClientProvider client={client}>
      <RunnerHostProvider runnerHost={makeRunnerHost()}>
        <HostSettingsPanel />
      </RunnerHostProvider>
    </QueryClientProvider>
  );
}

export function renderPanel(): RenderResult & {
  readonly queryClient: QueryClient;
} {
  const queryClient = newQueryClient();
  return { ...render(panelElement(queryClient)), queryClient };
}

export function stagedWaitFixture(): {
  readonly fixture: OverviewHostFixture;
  readonly installCalls: unknown[];
} {
  const installCalls: unknown[] = [];
  const fixture = buildOverviewHostFixture({
    hostId: "host-a",
    isLocalMachine: true,
    busy: true,
    busySessionCount: 1,
    hostVersion: "1.2.0",
    installation: managedInstallation(
      installRecord("1.2.0"),
      stagedRecord("1.3.0"),
    ),
    overrideHandlers: {
      "host.update.check": () => ({
        outcome: "ok" as const,
        effectiveIncludePreReleases: false,
        includePreReleasesSource: "stable-default" as const,
        manifest: updateCheckManifest("1.3.0"),
      }),
      "host.update.install": (request) => {
        installCalls.push(request);
        return { outcome: "accepted" as const, attemptId: null };
      },
    },
  });
  return { fixture, installCalls };
}

export function parkedContinuationFixture(): {
  readonly fixture: OverviewHostFixture;
  readonly continueCalls: unknown[];
} {
  const continueCalls: unknown[] = [];
  const fixture = buildOverviewHostFixture({
    hostId: "host-a",
    isLocalMachine: true,
    installation: { status: "unmanaged" as const },
    overrideHandlers: {
      "host.status": () => ({
        ready: true,
        hostVersion: "1.5.0",
        protocolVersion: { major: 1, minor: 3 },
        busy: true,
        busySessionCount: 2,
        updateProgress: null,
        busyBreakdown: null,
        updateOperation: attempt({
          phase: "waiting-for-work",
          execution: "parked",
          targetVersion: "1.6.0",
          busySessionCount: 2,
        }),
        updateTransaction: {
          recordSchemaVersion: 2 as const,
          authority: "attempt" as const,
        },
        storeFormats: null,
        install: null,
        processMemory: null,
        crossHostMessaging: null,
        sessions: null,
        updatesExternallyManaged: null,
        previousExit: null,
        recordsHub: false,
      }),
      "host.update.check": () => ({
        outcome: "ok" as const,
        effectiveIncludePreReleases: false,
        includePreReleasesSource: "stable-default" as const,
        manifest: updateCheckManifest("1.6.0"),
      }),
      "host.update.continue": (request) => {
        continueCalls.push(request);
        return { outcome: "accepted" as const, attemptId: "a1" };
      },
    },
  });
  return { fixture, continueCalls };
}

/** The (a)/(b)/(c) sequence's three `host.status` frames, by phase. */
export function sequencePinOperation(
  phase: "idle" | "preparing" | "parked",
): HostStatusUpdateOperationV2 {
  if (phase === "idle") return { kind: "none" };
  if (phase === "preparing") return attempt({});
  return attempt({
    phase: "waiting-to-activate",
    execution: "parked",
    sequence: 4,
    busySessionCount: 2,
  });
}

/** Pin (d)'s three `host.status` frames: idle, a stale a0, then a1 parked. */
export function ackRaceOperation(
  phase: "idle" | "a0" | "a1-parked",
): HostStatusUpdateOperationV2 {
  if (phase === "idle") return { kind: "none" };
  if (phase === "a0") return attempt({ attemptId: "a0", phase: "preparing" });
  return attempt({
    attemptId: "a1",
    phase: "waiting-to-activate",
    execution: "parked",
    sequence: 4,
    busySessionCount: 2,
  });
}

export function installRecord(version: string): HostInstallRecord {
  return hostInstallRecord(version, null);
}

export async function restartMenuButton(): Promise<HTMLElement> {
  await openHostOverviewMenu();
  return screen.getByTestId("host-overview-restart");
}

export function cleanupBoundDispatchFixture(): void {
  resetHostServiceWriteLatchesForTest();
  cleanup();
  resetHostDirectoryRows();
  resetNegotiatedManifests();
  scopeOverrides.current = {};
  hostBindingMock.current = null;
  vi.useRealTimers();
  // BOTH, and in this order. `restoreAllMocks` undoes spies (pin (g)'s
  // `newOverviewIncarnation`), but the `toast` doubles come from this file's
  // `vi.mock` factory — they are plain `vi.fn()`s that no restore touches, so
  // their call history would otherwise accumulate across the whole suite and a
  // "was never called" assertion would be reading the previous test's toast.
  vi.clearAllMocks();
  vi.restoreAllMocks();
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
}
export { scopeOverrides };
export { hostBindingMock };
