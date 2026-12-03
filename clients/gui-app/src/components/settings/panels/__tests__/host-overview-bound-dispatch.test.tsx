// The bound update dispatches (`host.update.activate` /
// `host.update.continue`), dispatch OWNERSHIP (the per-host `updateDispatch`
// slot), and the one-shot activation dialog auto-open.
//
// A SIBLING to `host-overview-updates.test.tsx` rather than an addition to
// it: that file is already ~2850 lines and organised around the legacy
// install/picker surface, while every pin here is about the newer bound-
// dispatch machinery (`host-overview-rpc.ts`'s `useHostUpdateActivate` /
// `useHostUpdateContinue`, `host-service-write-latch-store.ts`'s dispatch
// slot, and `host-overview-panel.tsx`'s `deriveActivationAutoOpen` /
// `deriveAttemptControl`). Keeping it separate means a reader chasing one
// mechanism does not have to wade through the other's fixtures.
//
// Harness lifted from the throwaway `zz-smoke-tmp.test.tsx` proof (now
// deleted) and from `host-overview-updates.test.tsx`'s `renderPanel` /
// `panelElement` split, which pin (h) below needs to remount over the SAME
// `QueryClient`.

vi.mock("@/components/settings/host-scope/use-scoped-stream-binding", () => ({
  useScopedStreamBinding: () => null,
}));

// A marker carrying the host its scope names, so the Overview case below can
// see the section mounted for the picker's host.
vi.mock("@/components/settings/panels/host-overview-settings-card", () => ({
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
  return { useHostScope: () => hostScopeFixture(scopeOverrides.current) };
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

import type { ReactElement } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  type RenderResult,
} from "@testing-library/react";
import { toast } from "sonner";
import { reportableErrorToast } from "@/lib/reportable-error-toast";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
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
import type { HostGetInstallationInfoResponseV11 } from "@traycer/protocol/host/maintenance/index";
import type {
  HostInstallRecord,
  HostStagedRecord,
} from "@traycer/protocol/config/installation-records";
import { STALE_ATTEMPT_CLOSED_SUFFIX } from "@traycer/protocol/config/host-update-ack-reason";
import {
  HOST_UPDATE_CLI_FAILED_REASONS,
  HOST_UPDATE_KNOWN_INDETERMINATE_DISPATCH_REASONS,
} from "@traycer/protocol/config/host-update-bound-dispatch-reasons";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  HostRequestAbortedError,
  HostRpcError,
  HostTransportFailureError,
  RetryableTransportError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  markMayHaveReachedHost,
  markNeverSent,
  mayHaveReachedHost,
} from "@traycer/protocol/host-transport/remote/rpc-types";
import { hostQueryKeys } from "@/lib/query-keys";
import type { BoundDispatchResponse } from "@/components/settings/panels/host-overview-rpc";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import {
  createFakeSandboxBinding,
  type FakeSandboxAuth,
} from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import {
  resetHostDirectoryRows,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  resetHostServiceWriteLatchesForTest,
  useHostServiceWriteLatchStore,
} from "@/components/settings/panels/host-service-write-latch-store";
import * as latchStoreModule from "@/components/settings/panels/host-service-write-latch-store";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { HostSettingsPanel } from "@/components/settings/panels/host-settings-panel";
import {
  buildOverviewHostFixture,
  openHostOverviewMenu,
  selectHostOverviewTab,
  updateCheckManifest,
  type OverviewHostFixture,
} from "@/components/settings/panels/__tests__/host-overview-test-support";

/** Every method the Overview reads, PLUS the two bound update dispatches. */
const METHODS_WITH_BOUND = [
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
const METHODS_WITHOUT_BOUND = [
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

function record(hostId: string, methods: readonly string[]): void {
  recordNegotiatedHostMethods(hostId, methods);
  const manifest: Record<string, ManifestMethodEntry> = {};
  for (const method of methods) manifest[method] = { major: 1, minor: 0 };
  manifest["host.update.install"] = { major: 1, minor: 2 };
  recordNegotiatedHostManifest(hostId, manifest);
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
  const sandboxBinding = createFakeSandboxBinding();
  return {
    hostClient,
    auth: sandboxBinding.auth,
    directory: {
      list: () => Promise.resolve([]),
      onChange: () => ({ dispose: () => undefined }),
      getLocalEntry: () => null,
      findById: () => null,
    },
  };
}

function bindingWithMutableEntry(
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

function panelElement(client: QueryClient): ReactElement {
  return (
    <QueryClientProvider client={client}>
      <RunnerHostProvider runnerHost={makeRunnerHost()}>
        <HostSettingsPanel />
      </RunnerHostProvider>
    </QueryClientProvider>
  );
}

function renderPanel(): RenderResult & { readonly queryClient: QueryClient } {
  const queryClient = newQueryClient();
  return { ...render(panelElement(queryClient)), queryClient };
}

function attempt(
  overrides: Partial<Extract<HostStatusUpdateOperationV2, { kind: "attempt" }>>,
): HostStatusUpdateOperationV2 {
  return {
    kind: "attempt",
    attemptId: "a1",
    generation: 1,
    sequence: 1,
    targetVersion: "1.6.0",
    trigger: "manual",
    phase: "preparing",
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

function stagedWaitFixture(): {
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

function parkedContinuationFixture(): {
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
function sequencePinOperation(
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
function ackRaceOperation(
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

function installRecord(version: string): HostInstallRecord {
  return {
    installId: "install-1",
    version,
    runtimeVersion: null,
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

async function restartMenuButton(): Promise<HTMLElement> {
  await openHostOverviewMenu();
  return screen.getByTestId("host-overview-restart");
}

afterEach(() => {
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
});

describe("HostOverviewPanel — bound-dispatch sequence: accept, park, auto-open, Defer, Restart (a/b/c)", () => {
  it("accepted a1 -> preparing (latch released) -> waiting-to-activate a1 opens the dialog with no click; Defer keeps it closed on the next identical poll; the card's Restart reopens it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let phase: "idle" | "preparing" | "parked" = "idle";
    const activateCalls: unknown[] = [];
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.status": () => ({
          ready: true,
          hostVersion: "1.5.0",
          protocolVersion: { major: 1, minor: 3 },
          busy: false,
          busySessionCount: 2,
          // ⚠ THE PIN: the preparing frames MUST also carry the coarse
          // `updateProgress: {state:"updating"}` marker. Falsifies: dropping
          // this from the fixture would leave `updateInstallAcceptedAt`
          // armed (no `view.updateProgress.state === "updating"` frame ever
          // releases it — see `host-overview-panel.tsx`'s effect beside that
          // latch), so "preparing frames released the latch" reddens exactly
          // as named.
          updateProgress:
            phase === "preparing"
              ? { state: "updating" as const, error: null }
              : null,
          busyBreakdown: null,
          updateOperation: sequencePinOperation(phase),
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
        }),
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: false,
          includePreReleasesSource: "stable-default" as const,
          manifest: updateCheckManifest("1.6.0"),
        }),
        "host.update.install": () => {
          phase = "preparing";
          return { outcome: "accepted" as const, attemptId: "a1" };
        },
        "host.update.activate": (req) => {
          activateCalls.push(req);
          return { outcome: "accepted" as const, attemptId: "a1" };
        },
      },
    });
    record("host-a", METHODS_WITH_BOUND);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    fireEvent.click(await screen.findByRole("button", { name: "Update now" }));
    // (a), first half: the preparing frames release the accepted latch and
    // the page keeps polling — no dialog yet, nothing parked.
    await vi.advanceTimersByTimeAsync(11_000);
    await waitFor(() => {
      expect(
        screen.getByTestId("host-overview-operation-phase").textContent,
      ).toContain("Preparing");
    });
    expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();

    // (a), second half: parked — the dialog opens WITH NO CLICK.
    phase = "parked";
    await vi.advanceTimersByTimeAsync(11_000);
    await screen.findByTestId("host-busy-force-defer-dialog");

    // (b): Defer, then the next poll with the SAME `waiting-to-activate a1`
    // frame — stays closed. Falsifies: dropping the `autoOpenedFor` write
    // — without it this poll would
    // re-satisfy `deriveActivationAutoOpen` and reopen the dialog.
    fireEvent.click(screen.getByTestId("host-busy-defer"));
    await waitFor(() => {
      expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();
    });
    await vi.advanceTimersByTimeAsync(11_000);
    expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();

    // (c): the card's own Restart reopens it — `attemptControl.intent ===
    // "activate"` routes `onRestart` to `openBoundOffer`, which never reads
    // `autoOpenedFor` (that guard is the AUTO-open's alone); it only records
    // the shot as spent, see the held-gate suite below.
    fireEvent.click(screen.getByTestId("host-overview-operation-restart"));
    await screen.findByTestId("host-busy-force-defer-dialog");

    // Force from THIS reopened dialog dispatches the bound activate.
    fireEvent.click(screen.getByTestId("host-busy-force"));
    await waitFor(() => {
      expect(activateCalls).toEqual([
        // `sequence: 4`, not the `1` this attempt was `preparing` at: the
        // dialog was opened from the PARKED frame, and the position sent is
        // the one the confirmation was rendered from. That the two differ in
        // this fixture is what makes the assertion meaningful — a payload
        // built from the first frame seen, or from a default, reads `1`.
        {
          attemptId: "a1",
          force: true,
          expected: { generation: 1, sequence: 4 },
        },
      ]);
    });
  });
});

describe("HostOverviewPanel — dispatch ownership: ACK racing the cache, an un-owned park, and already-updating (d/e/f)", () => {
  it("(d) an ACK for a1 while host.status still reports a DIFFERENT attempt (a0) keeps the slot — the dialog opens once a1 is later seen parked", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // Falsifies: clearing the slot on ANY different attempt id regardless of
    // `seen` — that would drop the a1 slot the
    // moment the a0 frame arrived and this test's final `findByTestId` would
    // time out.
    //
    // Starts `idle` so `host.status` reports nothing active — a live a0
    // attempt from the very first render would hold the lifecycle gate and
    // DISABLE "Update now" before this test ever gets to click it. `a0` only
    // appears in the poll AFTER the dispatch, standing in for the ordinary
    // race between an accept and a `staleTime`-cached read of a DIFFERENT,
    // pre-existing attempt.
    let phase: "idle" | "a0" | "a1-parked" = "idle";
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.status": () => ({
          ready: true,
          hostVersion: "1.5.0",
          protocolVersion: { major: 1, minor: 3 },
          busy: false,
          busySessionCount: 2,
          // Releases the accepted latch the moment a0 is observed, exactly
          // as the (a) sequence's own preparing frames do — otherwise
          // `updateGatePending` stays true for the full 60s bounded timer
          // and `deriveActivationAutoOpen`'s `gateArmed` check refuses the
          // eventual a1 park regardless of the slot.
          updateProgress:
            phase === "a0" ? { state: "updating" as const, error: null } : null,
          busyBreakdown: null,
          updateOperation: ackRaceOperation(phase),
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
        }),
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: false,
          includePreReleasesSource: "stable-default" as const,
          manifest: updateCheckManifest("1.6.0"),
        }),
        // The ACK names a1 while `host.status` keeps answering a0 for the
        // next polls — the ordinary race between the accept and the poll.
        "host.update.install": () => {
          phase = "a0";
          return { outcome: "accepted" as const, attemptId: "a1" };
        },
      },
    });
    record("host-a", METHODS_WITH_BOUND);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    fireEvent.click(await screen.findByRole("button", { name: "Update now" }));
    await waitFor(() => {
      expect(
        useHostServiceWriteLatchStore.getState().byHost["host-a"]
          ?.updateDispatch,
      ).not.toBeNull();
    });
    // Two polls still serving a0 — the slot (attemptId a1, seen:false) must
    // survive both, since a0 is "old news" until a1 is seen.
    await vi.advanceTimersByTimeAsync(11_000);
    await vi.advanceTimersByTimeAsync(11_000);
    expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();

    // a1 is finally observed, parked — the slot's `seen` flips and the
    // auto-open condition is satisfied for the FIRST time.
    phase = "a1-parked";
    await vi.advanceTimersByTimeAsync(11_000);
    await screen.findByTestId("host-busy-force-defer-dialog");
  });

  it("(e) a park for an attempt this page never dispatched (b2) opens no dialog", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.status": () => ({
          ready: true,
          hostVersion: "1.5.0",
          protocolVersion: { major: 1, minor: 3 },
          busy: false,
          busySessionCount: 2,
          updateProgress: null,
          busyBreakdown: null,
          updateOperation: attempt({
            attemptId: "b2",
            phase: "waiting-to-activate",
            execution: "parked",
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
        }),
      },
    });
    record("host-a", METHODS_WITH_BOUND);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    // Falsifies: `deriveActivationAutoOpen` reached without a `dispatch !==
    // null` guard — this page never dispatched anything (`updateDispatch`
    // stays null for host-a), so a park that was already there on load must
    // never open a modal nobody asked for.
    await screen.findByTestId("host-overview-operation-phase");
    expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();
  });

  it("(f) already-updating {attemptId: a1} records no slot — a1 later parking still opens nothing", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let phase: "idle" | "a1-parked" = "idle";
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.status": () => ({
          ready: true,
          hostVersion: "1.5.0",
          protocolVersion: { major: 1, minor: 3 },
          busy: false,
          busySessionCount: 2,
          updateProgress: null,
          busyBreakdown: null,
          updateOperation:
            phase === "idle"
              ? { kind: "none" as const }
              : attempt({
                  attemptId: "a1",
                  phase: "waiting-to-activate",
                  execution: "parked",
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
        }),
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: false,
          includePreReleasesSource: "stable-default" as const,
          manifest: updateCheckManifest("1.6.0"),
        }),
        "host.update.install": () => ({
          outcome: "already-updating" as const,
          attemptId: null,
        }),
      },
    });
    record("host-a", METHODS_WITH_BOUND);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    fireEvent.click(await screen.findByRole("button", { name: "Update now" }));
    await waitFor(() => {
      expect(
        useHostServiceWriteLatchStore.getState().byHost["host-a"]
          ?.updateDispatch ?? null,
      ).toBeNull();
    });

    // a1 later parks anyway (someone else's dispatch, or a pre-existing
    // park) — with no slot recorded for it, nothing opens.
    phase = "a1-parked";
    await vi.advanceTimersByTimeAsync(11_000);
    await screen.findByTestId("host-overview-operation-phase");
    expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();
  });
});

describe("HostOverviewPanel — dispatch ownership: unusable scope and unmount-before-settle (g/h)", () => {
  it("(g) an otherwise-qualifying slot (seen, matching incarnation) opens nothing while the scope is unreachable", async () => {
    // The auto-open decision is `deriveActivationAutoOpen`, a private
    // function of `host-overview-panel.tsx` with no export — so the slot's
    // OWN half of "otherwise qualifying" (seen, this mount's incarnation) is
    // set up directly against the exported dispatch store rather than
    // through a real dispatch, and `newOverviewIncarnation` is pinned so the
    // manufactured slot names the SAME incarnation the mounted panel
    // registers.
    //
    // ⚠ HONEST LIMIT, stated so nobody later reads more into this pin than it
    // carries: `deriveActivationAutoOpen`'s `!input.usable` clause is NOT
    // independently falsifiable through the mounted panel, and deleting that
    // clause alone leaves this test green. `usable` is
    // `isHostScopeUsable(scope.status) && client !== null`, and the same
    // predicate gates the `host.status` query, so an unusable scope has no
    // live view to offer either — while the record leg, which IS still read
    // for a local host, can only ever project `restarting` or `unknown` and
    // never the `waiting-to-activate` the auto-open requires. The clause is
    // defence in depth over a state the wiring already forecloses. What this
    // pin does hold is the OUTCOME the invariant names — no bound
    // dispatch surfaces on an unusable scope — against the compound
    // condition, which is what would actually regress if either half moved.
    const FIXED_INCARNATION = "fixed-incarnation-g";
    vi.spyOn(latchStoreModule, "newOverviewIncarnation").mockReturnValue(
      FIXED_INCARNATION,
    );
    useHostServiceWriteLatchStore.getState().armUpdateDispatch("host-a", {
      attemptId: "a1",
      incarnation: FIXED_INCARNATION,
    });
    useHostServiceWriteLatchStore
      .getState()
      .observeUpdateDispatchFrame("host-a", {
        attemptId: "a1",
        terminal: false,
      });
    expect(
      useHostServiceWriteLatchStore.getState().byHost["host-a"]?.updateDispatch
        ?.seen,
    ).toBe(true);

    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.status": () => {
          throw new Error("host unreachable — no live route in this fixture");
        },
      },
    });
    record("host-a", METHODS_WITH_BOUND);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = {
      ...scopeFrom("host-a", fixture),
      status: "unreachable",
    };
    renderPanel();

    await screen.findByTestId("host-overview-edit-name").catch(() => {
      // An unreachable scope withdraws the header entirely — absence here is
      // itself part of what this pin proves, so a missing element is not an
      // error to surface, only a fact to not wait forever on.
    });
    expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();
  });

  it("(h) unmounting before host.update.install settles, then remounting: no auto-open, the latch still settles, the reads still invalidate, and Restart still works", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    interface AcceptedInstallResponse {
      readonly outcome: "accepted";
      readonly attemptId: string;
    }
    const deferredInstall: {
      resolve: ((value: AcceptedInstallResponse) => void) | null;
    } = { resolve: null };
    const install = new Promise<AcceptedInstallResponse>((resolve) => {
      deferredInstall.resolve = resolve;
    });
    let phase: "idle" | "preparing" = "idle";
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.status": () => ({
          ready: true,
          hostVersion: "1.5.0",
          protocolVersion: { major: 1, minor: 3 },
          busy: false,
          busySessionCount: 2,
          updateProgress:
            phase === "preparing"
              ? { state: "updating" as const, error: null }
              : null,
          busyBreakdown: null,
          updateOperation:
            phase === "idle" ? { kind: "none" as const } : attempt({}),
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
        }),
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: false,
          includePreReleasesSource: "stable-default" as const,
          manifest: updateCheckManifest("1.6.0"),
        }),
        "host.update.install": () => install,
      },
    });
    record("host-a", METHODS_WITH_BOUND);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    // A real `gcTime`, unlike every other pin's `newQueryClient()`: this test
    // needs the `host.status` / `host.getInstallationInfo` queries to SURVIVE
    // the unmount below long enough for the settle's invalidation to have
    // something to mark. `gcTime: 0` (this suite's usual default, for fast
    // cleanup between tests) would garbage-collect them the instant the last
    // observer unsubscribes, which is exactly what this pin's own unmount
    // does — and the assertion would pass or fail for the wrong reason.
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const firstMount = render(panelElement(queryClient));
    await selectHostOverviewTab("updates");

    fireEvent.click(await screen.findByRole("button", { name: "Update now" }));
    // Dispatched, still pending — `host.update.install` has not answered.
    firstMount.unmount();

    // Falsifies: gating the latch settlement / read invalidation on the
    // incarnation — that would leave both
    // stranded when the settle for a retired mount runs, which is exactly
    // what this resolves next.
    phase = "preparing";
    deferredInstall.resolve?.({ outcome: "accepted", attemptId: "a1" });
    await waitFor(() => {
      const statusQueries = queryClient.getQueryCache().findAll({
        queryKey: hostQueryKeys.methodScope("host-a", "host.status"),
      });
      expect(statusQueries.some((query) => query.state.isInvalidated)).toBe(
        true,
      );
    });

    // The ownership WRITE, in contrast, must NOT have happened for the
    // retired mount: unmounting ran the panel's incarnation DISPOSER, which
    // retires the token from `liveOverviewIncarnations`, so
    // `settleUpdateDispatch`'s `isLiveOverviewIncarnation` check refuses it.
    // (Nothing here concerns `host.service.deregister`, which is a different
    // mechanism that clears the slot for its own reason — see the pin for it.)
    expect(
      useHostServiceWriteLatchStore.getState().byHost["host-a"]
        ?.updateDispatch ?? null,
    ).toBeNull();

    // Remount over the SAME query client — a fresh incarnation, the same
    // cache. No auto-open: the slot the first mount would have owned was
    // never armed.
    render(panelElement(queryClient));
    await waitFor(() => {
      expect(
        screen.getByTestId("host-overview-operation-phase").textContent,
      ).toContain("Preparing");
    });
    expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();

    // The latch itself settles on the remount's own effect (a fresh
    // `updating` frame releases it — see `host-overview-panel.tsx`).
    await waitFor(() => {
      expect(
        useHostServiceWriteLatchStore.getState().byHost["host-a"]
          ?.updateInstallAcceptedAt ?? null,
      ).toBeNull();
    });

    // The page's Restart still works: the incarnation gate is scoped to the
    // dispatch SLOT alone. The
    // attempt itself finishing is what releases the LIFECYCLE gate (a
    // `preparing` attempt legitimately disables the header while it runs,
    // same as the lifecycle-gate matrix) — clear it here to prove the page as a whole
    // is not bricked by the earlier unmount, not to re-test the gate itself.
    phase = "idle";
    await vi.advanceTimersByTimeAsync(11_000);
    await waitFor(async () => {
      expect(
        (await screen.findByTestId("host-overview-edit-name")).hasAttribute(
          "disabled",
        ),
      ).toBe(false);
    });
    fireEvent.click(await restartMenuButton());
    await screen.findByTestId("confirm-destructive-dialog");
  });
});

describe("HostOverviewPanel — an accepted host-service deregister clears the dispatch slot (cold review C, F2)", () => {
  it("clears the slot, so a re-register under the same hostId does not inherit the removed service's activation offer", async () => {
    // THE PIN. The slot's fourth clear. `host.service.deregister` removes the
    // service the dispatch was made about; `hostId` is a stable string, so
    // installing the service again reuses it — and without this clear the
    // freshly registered service's first `waiting-to-activate a1` frame is
    // read as this page's own dispatch parking, and opens a dialog about an
    // attempt belonging to a service that no longer exists.
    //
    // Falsifies: dropping the `clearUpdateDispatch` from
    // `useHostServiceDeregister`'s accepted arm (`host-overview-rpc.ts`).
    // Without it the slot survives, `seen` flips on the frame below, and the
    // dialog opens.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // Four phases, and the middle two are what make the page ANSWERABLE when
    // the deregister is clicked. `preparing` carries the coarse marker that
    // releases the accepted latch and flips the slot's `seen`; `quiet` then
    // reports `{kind: "none"}`, which drops the lifecycle gate — an active
    // attempt disables the service controls, exactly as it should — while
    // deliberately PRESERVING the slot, since a frame naming no attempt is not
    // a different attempt (`nextDispatchSlot`). So by the deregister the slot
    // is armed, seen, and the only thing standing between this page and an
    // auto-open is the clear under test.
    let phase: "idle" | "preparing" | "quiet" | "parked" = "idle";
    const statusOperation = (): HostStatusUpdateOperationV2 => {
      if (phase === "quiet") return { kind: "none" };
      return sequencePinOperation(phase);
    };
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.status": () => ({
          ready: true,
          hostVersion: "1.5.0",
          protocolVersion: { major: 1, minor: 3 },
          busy: false,
          busySessionCount: 2,
          updateProgress:
            phase === "preparing"
              ? { state: "updating" as const, error: null }
              : null,
          busyBreakdown: null,
          updateOperation: statusOperation(),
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
        }),
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: false,
          includePreReleasesSource: "stable-default" as const,
          manifest: updateCheckManifest("1.6.0"),
        }),
        "host.update.install": () => {
          phase = "preparing";
          return { outcome: "accepted" as const, attemptId: "a1" };
        },
      },
    });
    record("host-a", [
      ...METHODS_WITH_BOUND,
      "host.service.status",
      "host.service.register",
      "host.service.deregister",
    ]);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    fireEvent.click(await screen.findByRole("button", { name: "Update now" }));
    await waitFor(() => {
      expect(
        useHostServiceWriteLatchStore.getState().byHost["host-a"]
          ?.updateDispatch ?? null,
      ).not.toBeNull();
    });

    // Let the preparing frame land (latch released, `seen` flipped), then let
    // the attempt fall quiet so the page is not gated by a live update.
    await vi.advanceTimersByTimeAsync(11_000);
    await waitFor(() => {
      expect(
        useHostServiceWriteLatchStore.getState().byHost["host-a"]
          ?.updateDispatch?.seen,
      ).toBe(true);
    });
    phase = "quiet";
    await vi.advanceTimersByTimeAsync(11_000);

    await selectHostOverviewTab("installation");
    fireEvent.click(
      await screen.findByTestId("host-overview-service-deregister"),
    );
    await screen.findByTestId("confirm-destructive-dialog");
    fireEvent.click(screen.getByTestId("confirm-action"));

    await waitFor(() => {
      expect(
        useHostServiceWriteLatchStore.getState().byHost["host-a"]
          ?.updateDispatch ?? null,
      ).toBeNull();
    });

    // The service comes back under the same id and its attempt parks. With no
    // slot there is nothing to own it, so nothing opens.
    phase = "parked";
    await vi.advanceTimersByTimeAsync(11_000);
    expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();
  });
});

describe("HostOverviewPanel — the dialog's Force bypasses the catalog gate (i), and a stage-less waiting-for-work Force (j)", () => {
  it("(i) the dialog's Force dispatches host.update.activate carrying the OBSERVED attempt position, even though the catalog lacks the attempt's target version", async () => {
    const activateCalls: unknown[] = [];
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.status": () => ({
          ready: true,
          hostVersion: "1.5.0",
          protocolVersion: { major: 1, minor: 3 },
          busy: false,
          busySessionCount: 2,
          updateProgress: null,
          busyBreakdown: null,
          updateOperation: attempt({
            // Deliberately NOT the fixture default of 1/1. `expected` must be
            // the position this page OBSERVED, and an assertion against 1/1
            // would pass equally against a hardcoded default or a value
            // synthesised at the dispatch site — the two failures this field
            // exists to prevent. Distinct numbers are what make the assertion
            // below evidence of provenance rather than of shape.
            generation: 4,
            sequence: 7,
            phase: "waiting-to-activate",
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
        }),
        // The catalog does NOT list "1.6.0" — the attempt's own target.
        // Falsifies: routing the dialog's Force through `installForce`
        // — `installForce` would call
        // `describeForceUpdateRefusal`, find no entry for "1.6.0", and show
        // #1756's refusal notice instead of dispatching.
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: false,
          includePreReleasesSource: "stable-default" as const,
          manifest: updateCheckManifest("9.9.9"),
        }),
        "host.update.activate": (req) => {
          activateCalls.push(req);
          return { outcome: "accepted" as const, attemptId: "a1" };
        },
      },
    });
    record("host-a", METHODS_WITH_BOUND);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    // This park was never dispatched by this page (`updateDispatch` is
    // null), so no dialog opens by itself — reached instead via the card's
    // own Restart, which routes through `attemptControl` regardless of
    // ownership (see the (a)/(c) pin for the auto-open path).
    fireEvent.click(
      await screen.findByTestId("host-overview-operation-restart"),
    );
    await screen.findByTestId("host-busy-force-defer-dialog");
    expect(screen.queryByText(/Traycer couldn't verify/)).toBeNull();

    fireEvent.click(screen.getByTestId("host-busy-force"));
    await waitFor(() => {
      expect(activateCalls).toEqual([
        {
          attemptId: "a1",
          force: true,
          expected: { generation: 4, sequence: 7 },
        },
      ]);
    });
  });

  it("(j) a waiting-for-work attempt with NO staged record and a positive busySessionCount shows Force update… and dispatches host.update.continue", async () => {
    const continueCalls: unknown[] = [];
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      // Unmanaged: no staged record at all — the case `installForce` cannot
      // express, which is the whole reason `continueAttempt` exists.
      installation: { status: "unmanaged" as const },
      overrideHandlers: {
        "host.status": () => ({
          ready: true,
          hostVersion: "1.5.0",
          protocolVersion: { major: 1, minor: 3 },
          busy: true,
          // ⚠ THE PIN: a POSITIVE reported count. Falsifies: forgetting that
          // `offersForceRestart` still gates the control on a positive
          // host-reported count — this rule was
          // NOT changed by this cutover. A `null` or zero count here would
          // hide "Force update…" even though `attemptControl` names the
          // continuation.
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
        }),
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: false,
          includePreReleasesSource: "stable-default" as const,
          manifest: updateCheckManifest("1.6.0"),
        }),
        "host.update.continue": (req) => {
          continueCalls.push(req);
          return { outcome: "accepted" as const, attemptId: "a1" };
        },
      },
    });
    record("host-a", METHODS_WITH_BOUND);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    fireEvent.click(
      await screen.findByTestId("host-overview-operation-force-update"),
    );
    await screen.findByTestId("host-busy-force-defer-dialog");
    fireEvent.click(screen.getByTestId("host-busy-force"));
    await waitFor(() => {
      expect(continueCalls).toEqual([
        {
          attemptId: "a1",
          force: true,
          expected: { generation: 1, sequence: 1 },
        },
      ]);
    });
  });
});

describe("HostOverviewPanel — a host without the two methods keeps the legacy routes (k)", () => {
  it("activation debt still opens the cooperative restart confirmation, never the bound dialog", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.2.0",
      installation: managedInstallation(installRecord("1.2.1"), null),
    });
    record("host-a", METHODS_WITHOUT_BOUND);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    // No auto-open and no bound dispatch reachable: `updates.activate` /
    // `updates.continueAttempt` are both `null` for this host, and this
    // legacy-facts park carries no `attemptId` at all, so
    // `deriveAttemptControl` returns `null` regardless. The notices strip
    // carries the debt sentence while it is in-flight - the answer card
    // withholds its own answer for any in-flight kind (see
    // host-overview-notices.test.tsx's duplication regression).
    await waitFor(() => {
      expect(
        screen.getByTestId("host-overview-operation-card").textContent,
      ).toContain("Update installed — restart host to finish");
    });
    expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();

    fireEvent.click(screen.getByTestId("host-overview-operation-restart"));
    await screen.findByTestId("confirm-destructive-dialog");
  });

  it("an ATTEMPT-reporting host whose manifest lacks the methods offers NO activation route at all — no control, no dialog, no dispatch", async () => {
    // The cohort the method gate actually exists for, and the one the two
    // pins around it cannot reach: a host new enough to report a schema-v2
    // attempt (so `deriveAttemptControl` HAS an `attemptId` to work with) but
    // whose handshake never negotiated `host.update.activate`. The
    // legacy-facts cases beside this one return `null` from
    // `deriveAttemptControl` before the gate is consulted at all, so they stay
    // green whether or not it exists.
    //
    // What this host correctly offers is NOTHING. The frame declares
    // `authority: "attempt"`, which suppresses the legacy activation-debt
    // route the previous pin uses (the install record below is present and
    // deliberately ignored), and the bound route is gated off — so the card
    // renders no Restart control rather than one that leads somewhere the
    // transport would refuse.
    //
    // Falsifies: carrying the intent as a REQUEST FIELD instead of as its own
    // method. With nothing to negotiate, every
    // host reads as capable, `deriveAttemptControl` names the activation, and
    // `onRestart` becomes `openBoundOffer` — the control reappears and this
    // pin's first assertion reddens.
    const activateCalls: unknown[] = [];
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.2.0",
      installation: managedInstallation(installRecord("1.2.1"), null),
      overrideHandlers: {
        "host.status": () => ({
          ready: true,
          hostVersion: "1.2.0",
          protocolVersion: { major: 1, minor: 3 },
          busy: false,
          busySessionCount: 2,
          updateProgress: null,
          busyBreakdown: null,
          updateOperation: attempt({
            phase: "waiting-to-activate",
            execution: "parked",
            targetVersion: "1.2.1",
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
        }),
        // Registered so "never called" is a fact about the page's routing and
        // not about a handler that was missing anyway.
        "host.update.activate": (request) => {
          activateCalls.push(request);
          return { outcome: "accepted" as const, attemptId: "a1" };
        },
      },
    });
    record("host-a", METHODS_WITHOUT_BOUND);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    await screen.findByTestId("host-overview-operation-phase");
    expect(screen.queryByTestId("host-overview-operation-restart")).toBeNull();
    expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();
    expect(activateCalls).toEqual([]);
  });

  it("a staged wait still dispatches host.update.install {force: true} through the legacy Force route", async () => {
    // The WHOLE request, not a projection of it. `toEqual` against the exact
    // three-field shape is what makes this pin falsify "carry the intent as a
    // request field instead of a method": an added `intent` (or any other
    // field smuggled onto the legacy install) reddens here, where recording
    // only `version` and `force` would have swallowed it.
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
    record("host-a", METHODS_WITHOUT_BOUND);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    fireEvent.click(
      await screen.findByTestId("host-overview-operation-force-update"),
    );
    await screen.findByTestId("host-busy-force-defer-dialog");
    fireEvent.click(screen.getByTestId("host-busy-force"));
    await waitFor(() => {
      expect(installCalls).toEqual([
        {
          version: "1.3.0",
          force: true,
          acceptStoreFormatLoss: false,
        },
      ]);
    });
  });
});

describe("HostOverviewPanel — the bound methods' cli-failed and dispatch-indeterminate copy (l/m)", () => {
  it("(l) cli-failed {reason: cli-too-old} toasts the CLI-too-old copy and releases the accepted latch", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.status": () => ({
          ready: true,
          hostVersion: "1.5.0",
          protocolVersion: { major: 1, minor: 3 },
          busy: false,
          busySessionCount: 2,
          updateProgress: null,
          busyBreakdown: null,
          updateOperation: attempt({
            phase: "waiting-to-activate",
            execution: "parked",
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
        }),
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: false,
          includePreReleasesSource: "stable-default" as const,
          manifest: updateCheckManifest("1.6.0"),
        }),
        "host.update.activate": () => ({
          outcome: "cli-failed" as const,
          reason: "cli-too-old" as const,
        }),
      },
    });
    record("host-a", METHODS_WITH_BOUND);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    fireEvent.click(
      await screen.findByTestId("host-overview-operation-restart"),
    );
    await screen.findByTestId("host-busy-force-defer-dialog");
    fireEvent.click(screen.getByTestId("host-busy-force"));

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        "This computer's Traycer CLI is too old to resume the update. Update the CLI, then try again.",
      );
    });
    // The page-wide gate is not held by a refusal: `settleUpdateDispatch`'s
    // `refused` arm releases `updateInstallAcceptedAt` unconditionally, so
    // the version rows / Update now are not disabled by it.
    await waitFor(() => {
      expect(
        useHostServiceWriteLatchStore.getState().byHost["host-a"]
          ?.updateInstallAcceptedAt ?? null,
      ).toBeNull();
    });
    expect(
      screen
        .queryByRole("button", { name: "Update now" })
        ?.hasAttribute("disabled"),
    ).not.toBe(true);
  });

  it("(m2) the BOUND dispatch's own indeterminate and already-updating arms toast info, not the cli-failed error, and release the latch", async () => {
    // Pin (m) below drives every reason through `host.update.install`, which
    // reaches `classifyInstallOutcome` — a different function from the one the
    // bound methods use. So deleting `handleBoundDispatchOutcome`'s
    // `dispatch-indeterminate` / `already-updating` arms left nothing red:
    // both outcomes would fall through to the `cli-failed` tail below them and
    // toast an ERROR with `response.reason` read off an arm that has none.
    //
    // Falsifies: exactly that deletion. Both arms are routed through
    // `host.update.activate` here, and the assertions separate `toast.info`
    // from `toast.error` rather than just checking a string.
    const scenarios: ReadonlyArray<{
      readonly label: string;
      readonly response: BoundDispatchResponse;
      readonly expected: string;
      /**
       * Whether this outcome RELEASES the page-wide accepted latch, which is a
       * real difference between the two and not incidental: an indeterminate
       * dispatch means nothing is known to be running, so holding lifecycle
       * controls shut would be locking the page on a guess; `already-updating`
       * means an update genuinely IS running, and the latch stays armed until
       * a coarse `updating` frame supersedes it exactly as an accept's would.
       */
      readonly releasesLatch: boolean;
    }> = [
      {
        label: "dispatch-indeterminate",
        response: {
          outcome: "dispatch-indeterminate" as const,
          reason: "recovered-complete",
        },
        expected: "The last update already finished.",
        releasesLatch: true,
      },
      {
        // Q26, on the BOUND arm. Pin (m) drives the install call site; this
        // row is the only one that shows the bound one strips too, which is
        // the difference between one shared decider and a second copy of the
        // arms that would pass (m) while reading
        // "Couldn't confirm the update started on host-a:
        // nothing-to-do-stale-attempt-closed" here.
        label: "dispatch-indeterminate, suffixed",
        response: {
          outcome: "dispatch-indeterminate" as const,
          reason: `nothing-to-do${STALE_ATTEMPT_CLOSED_SUFFIX}`,
        },
        expected:
          "host-a is already up to date. An interrupted update record was also cleaned up.",
        releasesLatch: true,
      },
      {
        label: "already-updating",
        response: { outcome: "already-updating" as const, attemptId: "a1" },
        expected: "host-a is already installing an update.",
        releasesLatch: false,
      },
    ];

    for (const scenario of scenarios) {
      const fixture = buildOverviewHostFixture({
        hostId: "host-a",
        isLocalMachine: true,
        overrideHandlers: {
          "host.status": () => ({
            ready: true,
            hostVersion: "1.5.0",
            protocolVersion: { major: 1, minor: 3 },
            busy: false,
            busySessionCount: 2,
            updateProgress: null,
            busyBreakdown: null,
            updateOperation: attempt({
              phase: "waiting-to-activate",
              execution: "parked",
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
          }),
          "host.update.check": () => ({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: updateCheckManifest("1.6.0"),
          }),
          "host.update.activate": () => scenario.response,
        },
      });
      record("host-a", METHODS_WITH_BOUND);
      hostBindingMock.current = bindingWith(fixture.client);
      scopeOverrides.current = scopeFrom("host-a", fixture);
      renderPanel();

      fireEvent.click(
        await screen.findByTestId("host-overview-operation-restart"),
      );
      await screen.findByTestId("host-busy-force-defer-dialog");
      fireEvent.click(screen.getByTestId("host-busy-force"));

      await waitFor(() => {
        expect(toast.info).toHaveBeenCalledWith(scenario.expected);
      });
      // The arm below these two in `handleBoundDispatchOutcome` is
      // `cli-failed`, and falling into it is the precise regression — so the
      // absence of an error toast is half of what this pin asserts.
      expect(vi.mocked(toast.error).mock.calls).toEqual([]);
      const latchAfter = (): number | null =>
        useHostServiceWriteLatchStore.getState().byHost["host-a"]
          ?.updateInstallAcceptedAt ?? null;
      if (scenario.releasesLatch) {
        await waitFor(() => {
          expect(latchAfter()).toBeNull();
        });
      } else {
        expect(latchAfter()).not.toBeNull();
      }

      cleanup();
      resetHostServiceWriteLatchesForTest();
      resetNegotiatedManifests();
      scopeOverrides.current = {};
      hostBindingMock.current = null;
      vi.clearAllMocks();
    }
  });

  /**
   * Q26. The copy is decided on the BASE reason, so a decline that also closed
   * a stranded attempt reads as the same answer it would have read without the
   * closure, plus at most one clause.
   *
   * WHAT THE SUFFIXED HALF OF THIS TABLE IS. It tests the DECISION FUNCTION,
   * not a census of what hosts emit.
   *
   * The suffix is appended by ONE gate on the decline path, and which bases can
   * pass that gate is a property of the PRODUCER, not of the grammar. That
   * property moves: `refused-attempt-moved` can pass the gate as this is
   * written and cannot once the bound-identity guard widens, because the
   * widened guard fires exactly when that reason is minted. A comment counting
   * today's passers would be false twice inside one round — and false at the
   * moment this branch merges, since the commit that falsifies it is picked
   * directly beneath this one.
   *
   * So these rows test the decision function against the GRAMMAR, which permits
   * the suffix on any base. They are not a census, and a row is not evidence
   * that a producer emits that form.
   *
   * Same distinction the null-target rows in `host-update-operation-copy` had
   * to be retitled for: a pin can have correct coverage and a false
   * description, and the description is what the next reader reasons from.
   */
  it("(m) copy is decided on the base reason — each base reads the same plain or suffixed — and a suffixed decline adds the closure clause except where the lead sentence is already about a concluded record", async () => {
    const HOST_CHANGED =
      "The host changed while the update was being prepared. Try again.";
    const CLOSURE_CLAUSE = "An interrupted update record was also cleaned up.";
    const bases: ReadonlyArray<{
      readonly base: string;
      readonly lead: string;
      /**
       * Whether the suffixed form appends the closure clause. False on the two
       * recovery arms and only there: their lead sentence is already about a
       * record being concluded, so the clause would narrate one event twice.
       */
      readonly clauseOnSuffix: boolean;
    }> = [
      {
        base: "nothing-to-do",
        lead: "host-a is already up to date.",
        clauseOnSuffix: true,
      },
      {
        base: "recovered-complete",
        lead: "The last update already finished.",
        clauseOnSuffix: false,
      },
      {
        base: "recovered-failed",
        lead: "The last update failed.",
        clauseOnSuffix: false,
      },
      {
        base: "refused-attempt-gone",
        lead: HOST_CHANGED,
        clauseOnSuffix: true,
      },
      {
        // Its OWN sentence, not HOST_CHANGED. Two producers mean different
        // things by this reason — the host, an undecodable record; the CLI,
        // three consent failures — and "the host changed" is false of all
        // three of the latter.
        base: "refused-unverifiable",
        lead: "host-a could not verify this request against the update record, so nothing was started.",
        clauseOnSuffix: true,
      },
      {
        base: "refused-install-changed",
        lead: HOST_CHANGED,
        clauseOnSuffix: true,
      },
      {
        // P1 window A's answer at the binding site: the attempt is present and
        // is the one named, but its POSITION moved. Its own sentence, because
        // the only correct response differs — look again, rather than retry.
        base: "refused-attempt-moved",
        lead: "The update moved on while you were deciding, so host-a did not act on it. Re-read the confirmation and confirm again.",
        clauseOnSuffix: true,
      },
    ];

    const scenarios: ReadonlyArray<{
      readonly reason: string;
      readonly expected: string;
      /** Whether this sentence is allowed to show the wire suffix. */
      readonly showsSuffix: boolean;
    }> = [
      ...bases.flatMap((row) => [
        { reason: row.base, expected: row.lead, showsSuffix: false },
        {
          reason: `${row.base}${STALE_ATTEMPT_CLOSED_SUFFIX}`,
          expected: row.clauseOnSuffix
            ? `${row.lead} ${CLOSURE_CLAUSE}`
            : row.lead,
          showsSuffix: false,
        },
      ]),
      // The DIAGNOSTIC arm, both forms. An unenumerated reason keeps the
      // generic sentence with the reason named — and names it UNSTRIPPED,
      // which is the one place the suffix is meant to reach the eye: this
      // sentence exists to be pasted into a support thread, so it reports the
      // raw vocabulary the host used. It adds no clause either, for the same
      // reason the recovery arms do not: the string already says it.
      {
        reason: "refused-something-else",
        expected:
          "Couldn't confirm the update started on host-a: refused-something-else. Watching for progress.",
        showsSuffix: false,
      },
      {
        reason: `refused-something-else${STALE_ATTEMPT_CLOSED_SUFFIX}`,
        expected: `Couldn't confirm the update started on host-a: refused-something-else${STALE_ATTEMPT_CLOSED_SUFFIX}. Watching for progress.`,
        showsSuffix: true,
      },
    ];

    for (const scenario of scenarios) {
      const fixture = buildOverviewHostFixture({
        hostId: "host-a",
        isLocalMachine: true,
        overrideHandlers: {
          "host.update.check": () => ({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: updateCheckManifest("1.6.0"),
          }),
          "host.update.install": () => ({
            outcome: "dispatch-indeterminate" as const,
            reason: scenario.reason,
          }),
        },
      });
      record("host-a", METHODS_WITH_BOUND);
      hostBindingMock.current = bindingWith(fixture.client);
      scopeOverrides.current = scopeFrom("host-a", fixture);
      renderPanel();
      await selectHostOverviewTab("updates");

      fireEvent.click(
        await screen.findByRole("button", { name: "Update now" }),
      );
      await waitFor(() => {
        expect(vi.mocked(toast.info).mock.calls.length).toBeGreaterThan(0);
      });
      const message = vi.mocked(toast.info).mock.calls.at(-1)?.[0];

      // Asserted BEFORE the sentence, because it is the fact that separates a
      // decided sentence from the generic one, and it is the whole signature
      // of the regression this pin watches: comparing the raw reason drops
      // every suffixed decline into the diagnostic arm, where the suffix
      // reaches the eye. A row that only compared the full string would go red
      // there too, but would not say WHY.
      expect(
        typeof message === "string" &&
          message.includes(STALE_ATTEMPT_CLOSED_SUFFIX),
      ).toBe(scenario.showsSuffix);
      expect(message).toBe(scenario.expected);

      cleanup();
      resetHostServiceWriteLatchesForTest();
      resetNegotiatedManifests();
      scopeOverrides.current = {};
      hostBindingMock.current = null;
      vi.clearAllMocks();
    }
  });

  it("(m3) the imported suffix constant IS the wire string, so a protocol rename reddens here rather than in production", () => {
    // Pin (m) builds every suffixed reason FROM the constant, which is what
    // keeps a second spelling of the suffix out of gui-app — and is also why
    // pin (m) alone cannot tell a rename from a rewrite: rename the constant
    // and those rows agree with the new value while a real host keeps sending
    // the old one. This row is the other half. It is the only place in gui-app
    // that spells the suffix out.
    expect(STALE_ATTEMPT_CLOSED_SUFFIX).toBe("-stale-attempt-closed");
  });
});

/**
 * The bound control behind the page's OWN gates.
 *
 * `main` gave the card's three legacy controls a live status read plus the
 * two page-wide gates the header's Restart and the region's Update now take
 * (`restartDegrade` / `updates.degrade`, `anyPending`); the reconciliation
 * puts the bound control behind the same two, because a control whose confirm
 * the render-time rules would close in the same commit is not a control.
 *
 * A live STATUS read is deliberately not pinned here as a fourth case: the
 * projector already demotes a stale wire observation to `unknown`, so
 * `deriveAttemptControl` finds no `waiting-to-activate` kind to key on and
 * the control is gone before `statusLive` is consulted. Passing `statusLive`
 * rather than `usable` is the uniform statement of a rule the view enforces,
 * not an independently falsifiable guard, and a pin claiming otherwise would
 * be green under its own ablation.
 */
describe("HostOverviewPanel — the bound control takes the page's gates (ticket 08)", () => {
  /** The parked `waiting-to-activate` frame used by these gate and copy pins. */
  function parkedActivationFixture(
    overrides: Record<string, unknown>,
    busySessionCount: number,
  ): OverviewHostFixture {
    return buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.status": () => ({
          ready: true,
          hostVersion: "1.5.0",
          protocolVersion: { major: 1, minor: 3 },
          busy: false,
          busySessionCount,
          updateProgress: null,
          busyBreakdown: null,
          updateOperation: attempt({
            phase: "waiting-to-activate",
            execution: "parked",
            targetVersion: "1.6.0",
            busySessionCount,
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
        }),
        ...overrides,
      },
    });
  }

  it("(n1) the page-wide gate WITHDRAWS the bound Restart while it is armed, and the control returns when it clears", async () => {
    // `anyPending`, reached through the accepted latch — the same gate that
    // freezes Check now, Update now and the header's Restart. Falsification:
    // drop `|| anyPending` from `openBoundOffer` in `host-overview-panel.tsx`
    // and the second assertion below stays green with a button on screen
    // whose confirm the stale-open rule closes in the commit it opens.
    const fixture = parkedActivationFixture({}, 2);
    record("host-a", METHODS_WITH_BOUND);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    // Control: the same park, same host, gate clear — the button IS offered,
    // so the absence below is the gate's and not the fixture's.
    await screen.findByTestId("host-overview-operation-restart");

    act(() => {
      useHostServiceWriteLatchStore
        .getState()
        .armUpdateInstallAccepted("host-a");
    });
    await waitFor(() => {
      expect(
        screen.queryByTestId("host-overview-operation-restart"),
      ).toBeNull();
    });
    // The park itself is still reported — the evidence stays, the dispatch
    // does not — which is what makes this a withdrawal rather than the card
    // disappearing for some other reason.
    expect(
      screen.getByTestId("host-overview-operation-phase").textContent,
    ).toContain("Update installed");

    act(() => {
      useHostServiceWriteLatchStore
        .getState()
        .releaseUpdateInstallAccepted("host-a");
    });
    await screen.findByTestId("host-overview-operation-restart");
  });

  it("(n2) a RETIRED updates region withdraws the bound Restart, and closes an offer that is already open", async () => {
    // The region gate `main` put on the card's Force update…, applied to the
    // bound control and to the offer it opens. Two halves, two
    // falsifications: drop `updates.degrade !== null` from `openBoundOffer`
    // and the button survives the withdrawal of `host.update.install`; drop
    // the `boundOffer !== null && updates.degrade !== null` close rule and
    // the dialog stays answerable over a region that renders a notice in
    // place of the card's controls.
    //
    // `host.update.install` is deliberately the method withdrawn rather than
    // `host.update.activate`: withdrawing the bound method itself would take
    // the control away through `deriveAttemptControl`'s own `canActivate`
    // gate (pin (k) covers that route) and prove nothing about the region.
    const fixture = parkedActivationFixture({}, 2);
    record("host-a", METHODS_WITH_BOUND);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    fireEvent.click(
      await screen.findByTestId("host-overview-operation-restart"),
    );
    await screen.findByTestId("host-busy-force-defer-dialog");

    // The negotiated set is a subscribed store, so re-recording it under the
    // mounted page is the same signal a re-handshake sends. Recorded as a
    // MANIFEST rather than through this file's `record` helper, which pins
    // `host.update.install`'s version unconditionally and so would put the
    // method straight back into the negotiated set.
    act(() => {
      const manifest: Record<string, ManifestMethodEntry> = {};
      for (const method of METHODS_WITH_BOUND) {
        if (method === "host.update.install") continue;
        manifest[method] = { major: 1, minor: 0 };
      }
      recordNegotiatedHostManifest("host-a", manifest);
    });

    await waitFor(() => {
      expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();
    });
    expect(screen.queryByTestId("host-overview-operation-restart")).toBeNull();
  });

  it("(n3) the bound confirmation marks itself as an UPDATE, like the region's force and unlike the force-restart beside it", async () => {
    // `HostBusyForceDeferDialog` grew a `purpose` in `main` precisely because
    // one page can mount more than one of these and a pin on the shared test
    // id cannot tell them apart. Force here dispatches a bound UPDATE method
    // on both legs — an activation's restart is the update finishing, not a
    // `host.restart` — so this dialog is an update's. Falsification: pass
    // `purpose="restart"` at the bound dialog in `host-overview-panel.tsx`
    // and the assertion below reddens.
    const fixture = parkedActivationFixture({}, 2);
    record("host-a", METHODS_WITH_BOUND);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    fireEvent.click(
      await screen.findByTestId("host-overview-operation-restart"),
    );
    const dialog = await screen.findByTestId("host-busy-force-defer-dialog");
    expect(dialog.getAttribute("data-purpose")).toBe("update");
    // And the heading is the bound offer's own, not the "Host is busy" the
    // two legacy confirmations state: this park is typically an idle host
    // waiting to be restarted.
    expect(dialog.textContent).toContain("Restart to finish the update");
  });

  it("a zero-count bound activation confirmation says the restart finishes the update without claiming it ends sessions", async () => {
    const fixture = parkedActivationFixture({}, 0);
    record("host-a", METHODS_WITH_BOUND);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    fireEvent.click(
      await screen.findByTestId("host-overview-operation-restart"),
    );
    const dialog = await screen.findByTestId("host-busy-force-defer-dialog");
    expect(dialog.textContent).toContain(
      "Restarting the host now finishes the update.",
    );
    expect(dialog.textContent).not.toContain("ends 0 sessions");
  });
});

/**
 * WHAT DEFER PROMISES, by park.
 *
 * The staged-wait force's Defer was rewritten because a stage on disk has
 * nobody scheduled to install it. The rule it established is about EVIDENCE,
 * not phrasing, so the three dialogs land differently and nothing pinned that:
 * the `waiting-for-work` park is resumed by the reconciler and keeps the
 * promise; the `waiting-to-activate` park is resumed by nobody and must not.
 */
describe("HostOverviewPanel — the Defer promise follows the continuation (ticket 08)", () => {
  it("(n4) the ACTIVATION dialog promises no continuation; the BUSY-PARK dialog does", async () => {
    // Falsification, both halves at once: give `boundDispatchMessage`'s
    // `activate` arm the continue arm's Defer sentence (or hoist one sentence
    // for both intents) and the first `not.toContain` reddens; take the
    // promise off the `continue` arm and the second assertion reddens.
    const PROMISE = "continue on its own once the host is idle";

    const activateFixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.status": () => ({
          ready: true,
          hostVersion: "1.5.0",
          protocolVersion: { major: 1, minor: 3 },
          busy: false,
          busySessionCount: 2,
          updateProgress: null,
          busyBreakdown: null,
          updateOperation: attempt({
            phase: "waiting-to-activate",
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
        }),
      },
    });
    record("host-a", METHODS_WITH_BOUND);
    hostBindingMock.current = bindingWith(activateFixture.client);
    scopeOverrides.current = scopeFrom("host-a", activateFixture);
    renderPanel();

    fireEvent.click(
      await screen.findByTestId("host-overview-operation-restart"),
    );
    const activateDialog = await screen.findByTestId(
      "host-busy-force-defer-dialog",
    );
    // Anchor first: this IS the activation dialog and it IS counting the
    // park's work, so the absence below is about the Defer sentence and not
    // about having found some other dialog.
    expect(activateDialog.textContent).toContain(
      "Restart to finish the update",
    );
    expect(activateDialog.textContent).toContain("Defer to restart later.");
    expect(activateDialog.textContent).not.toContain(PROMISE);

    cleanup();
    resetHostServiceWriteLatchesForTest();
    resetNegotiatedManifests();

    const continueFixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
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
        }),
      },
    });
    record("host-a", METHODS_WITH_BOUND);
    hostBindingMock.current = bindingWith(continueFixture.client);
    scopeOverrides.current = scopeFrom("host-a", continueFixture);
    renderPanel();

    fireEvent.click(
      await screen.findByTestId("host-overview-operation-force-update"),
    );
    const continueDialog = await screen.findByTestId(
      "host-busy-force-defer-dialog",
    );
    expect(continueDialog.textContent).toContain("Finish the update now");
    expect(continueDialog.textContent).toContain(PROMISE);
  });
});

/**
 * H1: the region-retire close must not SPEND the
 * one-shot auto-open.
 *
 * The close rule and the auto-open resolve the same question forty lines
 * apart, and `updates.degrade` is recoverable — `check.sticky` is derived from
 * the latest answer, `installDiscovered` is cleared by refutation, and
 * `UPDATE_CHECK_CLI_RECOVERY_POLL_LANE` re-asks at 5 s so a reinstalled CLI
 * revives the region unprompted. So a retirement that lasts a few seconds was
 * consuming a one-shot that exists for the life of the park.
 */
describe("HostOverviewPanel — a RECOVERABLE region retirement does not spend the one-shot (H1)", () => {
  it("an owned park that arrives while the region is retired auto-opens when the region recovers, and exactly once", async () => {
    // Falsification: restore `gateArmed: anyPending` at
    // `host-overview-panel.tsx`'s `deriveActivationAutoOpen` call and the
    // first `findByTestId` below times out — the dialog was armed and closed
    // in the same render pass while `cli-unavailable` held, `autoOpenedFor`
    // was recorded, and the recovery finds the shot already spent.
    const FIXED_INCARNATION = "fixed-incarnation-h1";
    vi.spyOn(latchStoreModule, "newOverviewIncarnation").mockReturnValue(
      FIXED_INCARNATION,
    );
    // The slot's own half of "otherwise qualifying", set up directly against
    // the store as pin (g) does: this page dispatched a1, and the host has
    // published it at least once (`seen`).
    useHostServiceWriteLatchStore.getState().armUpdateDispatch("host-a", {
      attemptId: "a1",
      incarnation: FIXED_INCARNATION,
    });
    useHostServiceWriteLatchStore
      .getState()
      .observeUpdateDispatchFrame("host-a", {
        attemptId: "a1",
        terminal: false,
      });

    // The RECOVERABLE retirement, through the named path: one
    // `cli-unavailable` check answer retires the region (`check.sticky`), and
    // the next `ok` answer un-retires it. Nothing else about the fixture
    // changes across the transition.
    let checkCalls = 0;
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.status": () => ({
          ready: true,
          hostVersion: "1.5.0",
          protocolVersion: { major: 1, minor: 3 },
          busy: false,
          busySessionCount: 2,
          updateProgress: null,
          busyBreakdown: null,
          updateOperation: attempt({
            attemptId: "a1",
            phase: "waiting-to-activate",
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
        }),
        "host.update.check": () => {
          checkCalls += 1;
          if (checkCalls === 1) {
            return { outcome: "cli-unavailable" as const };
          }
          return {
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: updateCheckManifest("1.6.0"),
          };
        },
      },
    });
    record("host-a", METHODS_WITH_BOUND);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    const panel = renderPanel();

    // The park is on screen and the region is retired, so nothing has opened.
    await screen.findByTestId("host-overview-operation-card");
    await waitFor(() => expect(checkCalls).toBeGreaterThan(0));
    expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();

    // The region recovers: the next check answers `ok`, `check.sticky` clears,
    // and the one shot — held rather than spent — fires.
    await act(async () => {
      await panel.queryClient.invalidateQueries({
        queryKey: hostQueryKeys.methodScope("host-a", "host.update.check"),
      });
    });
    const dialog = await screen.findByTestId("host-busy-force-defer-dialog");
    expect(dialog.textContent).toContain("Restart to finish the update");

    // EXACTLY once: Defer records the shot, and a further recovery pass must
    // not re-open it. This is the half that keeps the fix from turning the
    // one-shot into a modal that returns on every poll.
    fireEvent.click(screen.getByTestId("host-busy-defer"));
    await waitFor(() => {
      expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();
    });
    await act(async () => {
      await panel.queryClient.invalidateQueries({
        queryKey: hostQueryKeys.methodScope("host-a", "host.update.check"),
      });
    });
    panel.rerender(panelElement(panel.queryClient));
    expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();
  });
});

/**
 * The auto-open is on hold while a catalog answer is in flight
 * (`awaitingAnswer`), and the card's Restart is live through that hold. A
 * manual open there has to spend the one shot: otherwise the answer landing
 * fires it for the same attempt and brings back a dialog the person just
 * deferred.
 */
describe("HostOverviewPanel — a manual activate open during the held gate spends the one-shot", () => {
  it("Restart from the card while the check is in flight, then Defer: the answer landing does not reopen the dialog", async () => {
    // Falsification: drop the `setAutoOpenedFor` write from `openBoundOffer`
    // and the final assertion fails — the check answering releases the gate,
    // `autoOpenedFor` still differs from `a1`, and the auto-open fires.
    const FIXED_INCARNATION = "fixed-incarnation-held-gate";
    vi.spyOn(latchStoreModule, "newOverviewIncarnation").mockReturnValue(
      FIXED_INCARNATION,
    );
    useHostServiceWriteLatchStore.getState().armUpdateDispatch("host-a", {
      attemptId: "a1",
      incarnation: FIXED_INCARNATION,
    });
    useHostServiceWriteLatchStore
      .getState()
      .observeUpdateDispatchFrame("host-a", {
        attemptId: "a1",
        terminal: false,
      });

    const okAnswer = {
      outcome: "ok" as const,
      effectiveIncludePreReleases: false,
      includePreReleasesSource: "stable-default" as const,
      manifest: updateCheckManifest("1.6.0"),
    };
    const heldCheck: { resolve: ((value: typeof okAnswer) => void) | null } = {
      resolve: null,
    };
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.status": () => ({
          ready: true,
          hostVersion: "1.5.0",
          protocolVersion: { major: 1, minor: 3 },
          busy: false,
          busySessionCount: 2,
          updateProgress: null,
          busyBreakdown: null,
          updateOperation: attempt({
            attemptId: "a1",
            phase: "waiting-to-activate",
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
        }),
        // The first ask is held open; every later one answers at once.
        "host.update.check": () =>
          heldCheck.resolve === null
            ? new Promise<typeof okAnswer>((resolve) => {
                heldCheck.resolve = resolve;
              })
            : okAnswer,
      },
    });
    record("host-a", METHODS_WITH_BOUND);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    const panel = renderPanel();

    // The park is on screen, the check is in flight, and the gate holds the
    // auto-open: nothing has opened, but the card's Restart is live.
    await screen.findByTestId("host-overview-operation-card");
    await waitFor(() => expect(heldCheck.resolve).not.toBeNull());
    expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();
    fireEvent.click(screen.getByTestId("host-overview-operation-restart"));
    await screen.findByTestId("host-busy-force-defer-dialog");

    fireEvent.click(screen.getByTestId("host-busy-defer"));
    await waitFor(() => {
      expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();
    });

    // The answer lands and the gate releases. The shot was spent by the
    // manual open, so the deferred dialog stays closed.
    act(() => {
      heldCheck.resolve?.(okAnswer);
    });
    await waitFor(() => {
      const checkQueries = panel.queryClient.getQueryCache().findAll({
        queryKey: hostQueryKeys.methodScope("host-a", "host.update.check"),
      });
      expect(checkQueries.length).toBeGreaterThan(0);
      for (const query of checkQueries) {
        expect(query.state.status).toBe("success");
        expect(query.state.fetchStatus).toBe("idle");
      }
    });
    panel.rerender(panelElement(panel.queryClient));
    expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();
  });
});

/**
 * The error path of `host.update.install`, `host.update.activate` and
 * `host.update.continue`.
 *
 * The three verbs share one mutation key and one settle, so each case is
 * parameterized over the call. The latch, the `host.status` refresh and the
 * toast follow `mayHaveReachedHost` on the error the mutation settled.
 *
 * - The request may have reached the host: latch stays armed, `host.status`
 *   is re-read, and the only toast is the watching info line. A plain
 *   `HostTransportFailureError` with no verdict, a marked plain
 *   `HostRpcError` (the session closed, or went fatal, with the request
 *   pending — an unreadable answer is that same plain error), a keyed
 *   `RetryableTransportError`, and an abort after the send.
 * - The request did not reach the host: latch released, no refresh, and
 *   today's toast. An unkeyed `RetryableTransportError`, a transport failure
 *   carrying a verdict, an unmarked host error, an abort before the send,
 *   which stays silent, and a session its caller closed before the request
 *   left. That last one shares the class of an unattested drop; the never-sent
 *   mark is what puts it on this side, so its toast is the pre-send line
 *   under `host-transport-notice`.
 *
 * THE BARRIER is the mutation cache. `onMutate` arms the latch before the
 * request goes out, so "still armed" is true until `onError` has run —
 * `status === "error"` is set after that. A toast is not the barrier: a
 * pre-send abort is silent, and a request that may have reached the host
 * toasts info rather than error.
 */
describe("update dispatch onError — mayHaveReachedHost decides the latch and the toast", () => {
  const WATCHING_TOAST =
    "Couldn't confirm the update started on host-a. Watching for progress.";
  const UNKNOWN_OUTCOME_NOTICE =
    "No reply came back from the Traycer host, so this may or may not have gone through.";
  const PRE_SEND_TOAST =
    "That didn't go through — the Traycer host never received it.";
  const START_FAILED_TOAST = "Couldn't start the update.";
  const TERMINAL_VERDICT_TOAST = "Host access was revoked";
  const SIGN_IN_AGAIN_TOAST = "Please sign in again.";
  const HOST_STATUS_KEY = hostQueryKeys.methodScope("host-a", "host.status");

  function latch(): number | null {
    return (
      useHostServiceWriteLatchStore.getState().byHost["host-a"]
        ?.updateInstallAcceptedAt ?? null
    );
  }

  function overviewStatus(input: {
    readonly hostVersion: string;
    readonly busy: boolean;
    readonly busySessionCount: number;
    readonly updateOperation: HostStatusUpdateOperationV2 | null;
  }) {
    return {
      ready: true,
      hostVersion: input.hostVersion,
      protocolVersion: { major: 1, minor: 3 },
      busy: input.busy,
      busySessionCount: input.busySessionCount,
      updateProgress: null,
      busyBreakdown: null,
      updateOperation: input.updateOperation,
      updateTransaction:
        input.updateOperation === null
          ? null
          : {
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
    };
  }

  type UpdateCall = {
    readonly method:
      | "host.update.install"
      | "host.update.activate"
      | "host.update.continue";
    readonly negotiated: readonly string[];
    readonly hostVersion: string;
    readonly installation: HostGetInstallationInfoResponseV11 | undefined;
    readonly busy: boolean;
    readonly busySessionCount: number;
    readonly updateOperation: HostStatusUpdateOperationV2 | null;
    readonly checkVersion: string;
    readonly armUi: () => Promise<void>;
    readonly commit: () => void;
  };

  const UPDATE_CALLS: readonly UpdateCall[] = [
    {
      method: "host.update.install",
      negotiated: METHODS_WITHOUT_BOUND,
      hostVersion: "1.2.0",
      installation: managedInstallation(installRecord("1.2.0"), null),
      busy: false,
      busySessionCount: 0,
      updateOperation: null,
      checkVersion: "1.3.0",
      armUi: async () => {
        await selectHostOverviewTab("updates");
        await screen.findByRole("button", { name: "Update now" });
      },
      commit: () => {
        fireEvent.click(screen.getByRole("button", { name: "Update now" }));
      },
    },
    {
      method: "host.update.activate",
      negotiated: METHODS_WITH_BOUND,
      hostVersion: "1.5.0",
      installation: undefined,
      busy: false,
      busySessionCount: 2,
      updateOperation: attempt({
        phase: "waiting-to-activate",
        execution: "parked",
        busySessionCount: 2,
      }),
      checkVersion: "1.6.0",
      armUi: async () => {
        fireEvent.click(
          await screen.findByTestId("host-overview-operation-restart"),
        );
        await screen.findByTestId("host-busy-force-defer-dialog");
      },
      commit: () => {
        fireEvent.click(screen.getByTestId("host-busy-force"));
      },
    },
    {
      method: "host.update.continue",
      negotiated: METHODS_WITH_BOUND,
      hostVersion: "1.5.0",
      installation: { status: "unmanaged" as const },
      busy: true,
      busySessionCount: 2,
      updateOperation: attempt({
        phase: "waiting-for-work",
        execution: "parked",
        targetVersion: "1.6.0",
        busySessionCount: 2,
      }),
      checkVersion: "1.6.0",
      armUi: async () => {
        fireEvent.click(
          await screen.findByTestId("host-overview-operation-force-update"),
        );
        await screen.findByTestId("host-busy-force-defer-dialog");
      },
      commit: () => {
        fireEvent.click(screen.getByTestId("host-busy-force"));
      },
    },
  ];

  function failingHandler(
    method: UpdateCall["method"],
    error: HostRpcError,
  ): {
    readonly "host.update.install"?: () => never;
    readonly "host.update.activate"?: () => never;
    readonly "host.update.continue"?: () => never;
  } {
    const fail = (): never => {
      throw error;
    };
    if (method === "host.update.install") {
      return { "host.update.install": fail };
    }
    if (method === "host.update.activate") {
      return { "host.update.activate": fail };
    }
    return { "host.update.continue": fail };
  }

  function unknownOutcomeError(method: string): HostTransportFailureError {
    return new HostTransportFailureError({
      code: "RPC_ERROR",
      message: "socket closed before the response arrived",
      requestId: "req-1",
      method,
      fatalDetails: null,
    });
  }

  function preSendError(method: string): RetryableTransportError {
    return new RetryableTransportError({
      code: "RPC_ERROR",
      message: "Remote session is not ready",
      requestId: "req-1",
      method,
      fatalDetails: null,
      replaySafetyFromKey: false,
    });
  }

  function terminalVerdictError(method: string): HostTransportFailureError {
    // `hostErrorToastMessage` uses `fatalDetails.reason` for this shape, so
    // no fatal code yields the "Couldn't start the update." fallback while
    // the reason is non-empty. Assert the copy it really shows.
    return new HostTransportFailureError({
      code: "RPC_ERROR",
      message: "Remote session is closed",
      requestId: "req-1",
      method,
      fatalDetails: {
        code: "UNAUTHORIZED",
        reason: TERMINAL_VERDICT_TOAST,
        incompatibleMethods: null,
        upgradeGuidance: null,
      },
    });
  }

  function ordinaryHostError(method: string): HostRpcError {
    return new HostRpcError({
      code: "RPC_ERROR",
      message: "host refused the request",
      requestId: "req-1",
      method,
      fatalDetails: null,
    });
  }

  /** Caller `close()` with the request pending. Marked; `fatalDetails` null. */
  function sessionClosedPending(method: string): HostRpcError {
    const error = new HostRpcError({
      code: "RPC_ERROR",
      message: "Remote session closed",
      requestId: "session-close",
      method,
      fatalDetails: null,
    });
    markMayHaveReachedHost(error);
    return error;
  }

  /**
   * Session went fatal with the request pending. `code` is the fatal's own
   * `UNAUTHORIZED`, so a failure toast would be the sign-in line.
   */
  function sessionFatalPending(method: string): HostRpcError {
    const error = new HostRpcError({
      code: "UNAUTHORIZED",
      message: TERMINAL_VERDICT_TOAST,
      requestId: "session-fatal",
      method,
      fatalDetails: {
        code: "UNAUTHORIZED",
        reason: TERMINAL_VERDICT_TOAST,
        incompatibleMethods: null,
        upgradeGuidance: null,
      },
    });
    markMayHaveReachedHost(error);
    return error;
  }

  /** A keyed request dropped after it was sent. */
  function keyedSentError(method: string): RetryableTransportError {
    return new RetryableTransportError({
      code: "RPC_ERROR",
      message: "Remote session dropped before the response arrived",
      requestId: "req-1",
      method,
      fatalDetails: null,
      replaySafetyFromKey: true,
    });
  }

  function dispatchedAbort(method: string): HostRequestAbortedError {
    return new HostRequestAbortedError({
      message: "authority replaced after send",
      requestId: "req-abort-dispatched",
      method,
      mayHaveDispatched: true,
    });
  }

  /**
   * Caller `close()` before the request left. Same class and fields as an
   * unattested drop; the never-sent mark is what says it did not leave.
   */
  function closedBeforeSend(method: string): HostTransportFailureError {
    const error = new HostTransportFailureError({
      code: "RPC_ERROR",
      message: "Remote session is closed",
      requestId: "req-1",
      method,
      fatalDetails: null,
    });
    markNeverSent(error);
    return error;
  }

  function preSendAbort(method: string): HostRequestAbortedError {
    return new HostRequestAbortedError({
      message: "authority replaced before send",
      requestId: "req-abort-presend",
      method,
      mayHaveDispatched: false,
    });
  }

  function raisedToastMessages(): readonly string[] {
    const from = (calls: readonly unknown[][]): string[] =>
      calls
        .map((entry) => entry[0])
        .filter((message): message is string => typeof message === "string");
    return [
      ...from(vi.mocked(toast).mock.calls),
      ...from(vi.mocked(toast.info).mock.calls),
      ...from(vi.mocked(toast.error).mock.calls),
      ...from(vi.mocked(reportableErrorToast).mock.calls),
    ];
  }

  function queryKeyOfInvalidation(
    args: readonly unknown[],
  ): readonly unknown[] | null {
    const filters = args[0];
    if (typeof filters !== "object" || filters === null) return null;
    if (!("queryKey" in filters)) return null;
    const queryKey = Reflect.get(filters, "queryKey");
    return Array.isArray(queryKey) ? queryKey : null;
  }

  function invalidatedHostStatus(
    spy: { readonly mock: { readonly calls: readonly unknown[][] } },
    from: number,
  ): boolean {
    return spy.mock.calls.slice(from).some((args) => {
      const queryKey = queryKeyOfInvalidation(args);
      if (queryKey === null) return false;
      return HOST_STATUS_KEY.every((part, index) => queryKey[index] === part);
    });
  }

  async function dispatchAndSettle(
    call: UpdateCall,
    error: HostRpcError,
  ): Promise<{
    readonly settledError: unknown;
    readonly hostStatusInvalidatedAfterDispatch: boolean;
    readonly statusCalls: () => number;
    readonly statusCallsBeforeDispatch: number;
  }> {
    const status = { count: 0 };
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: call.hostVersion,
      ...(call.installation === undefined
        ? {}
        : { installation: call.installation }),
      overrideHandlers: {
        "host.status": () => {
          status.count += 1;
          return overviewStatus({
            hostVersion: call.hostVersion,
            busy: call.busy,
            busySessionCount: call.busySessionCount,
            updateOperation: call.updateOperation,
          });
        },
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: false,
          includePreReleasesSource: "stable-default" as const,
          manifest: updateCheckManifest(call.checkVersion),
        }),
        ...failingHandler(call.method, error),
      },
    });
    record("host-a", call.negotiated);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    const panel = renderPanel();
    const invalidateSpy = vi.spyOn(panel.queryClient, "invalidateQueries");
    await call.armUi();
    const statusCallsBeforeDispatch = status.count;
    const invalidationsBefore = invalidateSpy.mock.calls.length;
    call.commit();

    // THE BARRIER. `onMutate` arms the latch before the request goes out, so
    // latch/toast assertions only count after the hook-level `onError` has
    // run. All three update dispatches share this mutation key.
    await waitFor(() => {
      expect(
        panel.queryClient
          .getMutationCache()
          .getAll()
          .some(
            (mutation) =>
              mutation.options.mutationKey?.[0] === "host.update.install" &&
              mutation.state.status === "error",
          ),
      ).toBe(true);
    });
    const settled = panel.queryClient
      .getMutationCache()
      .getAll()
      .find(
        (mutation) =>
          mutation.options.mutationKey?.[0] === "host.update.install" &&
          mutation.state.status === "error",
      );
    return {
      settledError: settled?.state.error,
      hostStatusInvalidatedAfterDispatch: invalidatedHostStatus(
        invalidateSpy,
        invalidationsBefore,
      ),
      statusCalls: () => status.count,
      statusCallsBeforeDispatch,
    };
  }

  function expectDeliveredClass(settled: unknown, thrown: HostRpcError): void {
    // The mock restamps `HostTransportFailureError` / `RetryableTransportError`
    // / `HostRpcError` into a new instance of the same class (fields kept).
    // The reached-host mark is copied onto it. A cause that reads as not
    // reached only because of the never-sent mark is marked never-sent again,
    // since the new object would otherwise read as an unattested drop.
    // `HostRequestAbortedError` is thrown unchanged.
    expect(settled).toBeInstanceOf(thrown.constructor);
    if (settled instanceof HostRpcError) {
      expect(settled.code).toBe(thrown.code);
      expect(settled.message).toBe(thrown.message);
      expect(settled.fatalDetails).toEqual(thrown.fatalDetails);
    }
    if (thrown instanceof RetryableTransportError) {
      expect(settled).toBeInstanceOf(RetryableTransportError);
      expect(
        settled instanceof RetryableTransportError &&
          settled.replaySafetyFromKey === thrown.replaySafetyFromKey,
      ).toBe(true);
    }
    if (thrown instanceof HostRequestAbortedError) {
      expect(settled).toBe(thrown);
    }
  }

  async function expectUnknownDispatch(call: UpdateCall, thrown: HostRpcError) {
    const result = await dispatchAndSettle(call, thrown);
    expectDeliveredClass(result.settledError, thrown);
    // The settled error, after the mock's restamp, still reads as reached.
    expect(mayHaveReachedHost(result.settledError)).toBe(true);
    expect(latch()).not.toBeNull();
    expect(toast.info).toHaveBeenCalledWith(WATCHING_TOAST);
    expect(raisedToastMessages()).not.toContain(START_FAILED_TOAST);
    expect(raisedToastMessages()).not.toContain(UNKNOWN_OUTCOME_NOTICE);
    expect(raisedToastMessages()).not.toContain(TERMINAL_VERDICT_TOAST);
    expect(raisedToastMessages()).not.toContain(SIGN_IN_AGAIN_TOAST);
    expect(raisedToastMessages()).not.toContain(PRE_SEND_TOAST);
    expect(vi.mocked(reportableErrorToast).mock.calls).toEqual([]);
    expect(vi.mocked(toast.error).mock.calls).toEqual([]);
    expect(result.hostStatusInvalidatedAfterDispatch).toBe(true);
    await waitFor(() => {
      expect(result.statusCalls()).toBeGreaterThan(
        result.statusCallsBeforeDispatch,
      );
    });
  }

  for (const call of UPDATE_CALLS) {
    it(`${call.method} — unknown outcome: watching toast, latch armed, host.status re-read`, async () => {
      await expectUnknownDispatch(call, unknownOutcomeError(call.method));
    });

    it(`${call.method} — session closed with the request pending: watching toast, latch armed, host.status re-read`, async () => {
      await expectUnknownDispatch(call, sessionClosedPending(call.method));
    });

    it(`${call.method} — session fatal with the request pending: watching toast, latch armed, host.status re-read`, async () => {
      await expectUnknownDispatch(call, sessionFatalPending(call.method));
    });

    it(`${call.method} — keyed retry after send: watching toast, latch armed, host.status re-read`, async () => {
      await expectUnknownDispatch(call, keyedSentError(call.method));
    });

    it(`${call.method} — pre-send RetryableTransportError: latch released, never-received toast`, async () => {
      const thrown = preSendError(call.method);
      const result = await dispatchAndSettle(call, thrown);
      expectDeliveredClass(result.settledError, thrown);
      expect(mayHaveReachedHost(result.settledError)).toBe(false);
      expect(latch()).toBeNull();
      expect(toast).toHaveBeenCalledWith(PRE_SEND_TOAST, {
        id: "host-transport-notice",
      });
      expect(raisedToastMessages()).not.toContain(WATCHING_TOAST);
      expect(raisedToastMessages()).not.toContain(START_FAILED_TOAST);
      expect(result.hostStatusInvalidatedAfterDispatch).toBe(false);
    });

    it(`${call.method} — terminal verdict: latch released, reportable toast`, async () => {
      const thrown = terminalVerdictError(call.method);
      const result = await dispatchAndSettle(call, thrown);
      expectDeliveredClass(result.settledError, thrown);
      expect(mayHaveReachedHost(result.settledError)).toBe(false);
      expect(latch()).toBeNull();
      expect(vi.mocked(reportableErrorToast).mock.calls[0]?.[0]).toBe(
        TERMINAL_VERDICT_TOAST,
      );
      expect(raisedToastMessages()).not.toContain(WATCHING_TOAST);
      expect(raisedToastMessages()).not.toContain(UNKNOWN_OUTCOME_NOTICE);
      expect(result.hostStatusInvalidatedAfterDispatch).toBe(false);
    });

    it(`${call.method} — ordinary host error: latch released, couldn't-start toast`, async () => {
      const thrown = ordinaryHostError(call.method);
      const result = await dispatchAndSettle(call, thrown);
      expectDeliveredClass(result.settledError, thrown);
      expect(mayHaveReachedHost(result.settledError)).toBe(false);
      expect(result.settledError).not.toBeInstanceOf(HostTransportFailureError);
      expect(latch()).toBeNull();
      const expected =
        call.method === "host.update.install"
          ? `${START_FAILED_TOAST} host refused the request`
          : START_FAILED_TOAST;
      expect(vi.mocked(reportableErrorToast).mock.calls[0]?.[0]).toBe(expected);
      expect(raisedToastMessages()).not.toContain(WATCHING_TOAST);
      expect(result.hostStatusInvalidatedAfterDispatch).toBe(false);
    });

    it(`${call.method} — dispatched abort: watching toast, latch armed, host.status re-read`, async () => {
      await expectUnknownDispatch(call, dispatchedAbort(call.method));
    });

    it(`${call.method} — session closed before the request left: latch released, no refresh, never-received toast`, async () => {
      const thrown = closedBeforeSend(call.method);
      const result = await dispatchAndSettle(call, thrown);
      expectDeliveredClass(result.settledError, thrown);
      expect(mayHaveReachedHost(result.settledError)).toBe(false);
      expect(latch()).toBeNull();
      expect(toast).toHaveBeenCalledWith(PRE_SEND_TOAST, {
        id: "host-transport-notice",
      });
      expect(raisedToastMessages()).not.toContain(WATCHING_TOAST);
      expect(raisedToastMessages()).not.toContain(UNKNOWN_OUTCOME_NOTICE);
      expect(result.hostStatusInvalidatedAfterDispatch).toBe(false);
      expect(result.statusCalls()).toBe(result.statusCallsBeforeDispatch);
    });

    it(`${call.method} — pre-send abort: latch released, no refresh, silent`, async () => {
      const thrown = preSendAbort(call.method);
      const result = await dispatchAndSettle(call, thrown);
      expectDeliveredClass(result.settledError, thrown);
      expect(mayHaveReachedHost(result.settledError)).toBe(false);
      expect(latch()).toBeNull();
      expect(result.hostStatusInvalidatedAfterDispatch).toBe(false);
      expect(raisedToastMessages()).toEqual([]);
    });
  }
});

/**
 * Pin (4): the reason vocabularies are PARTITIONED, one partition per wire field.
 *
 * The protocol owns two tuples because the two fields are different layers, and
 * a single list over both would have demanded copy in this arm for reasons that
 * arrive on the other one. Each partition below is over ITS OWN field's tuple.
 *
 * ## Two buckets, exhaustive, and why there is no third
 *
 * Every member is either RENDERED (its own sentence) or DIAGNOSTIC-ONLY (the
 * generic sentence, naming the raw reason). A member in neither is a failure:
 * that is the whole point — a reason added upstream reddens here and forces a
 * DECISION, rather than silently reaching a user as a raw string.
 *
 * An arm per reason was considered and would be a regression. For several of
 * these the raw string IS the content — `record-fail-closed` is minted when the
 * attempt record cannot be decoded at all, so copy written over it would
 * replace the one fact a support thread needs with a paraphrase carrying less
 * information (ea8ce20c's argument, and the reason the escape hatch is a
 * requirement rather than a concession). So the diagnostic bucket carries a
 * per-entry justification and the pin checks placement, not coverage.
 *
 * ## The fallback is mandatory, not incidental
 *
 * `dispatch-indeterminate.reason` is an OPEN field: `refusedAckReason` mints
 * `refused-<any CLI error code>` and the host echoes it verbatim, so the tuple
 * enumerates only the reasons minted BY NAME. A `default`-less switch over it
 * would certify a falsehood. The generated-refusal row below is the pin on
 * that, and deleting the generic arm reddens it.
 */
describe("HostOverviewPanel — reason vocabularies are partitioned per wire field (pin 4)", () => {
  const genericIndeterminate = (reason: string): string =>
    `Couldn't confirm the update started on host-a: ${reason}. Watching for progress.`;

  /** Members of the indeterminate tuple this page gives their own sentence. */
  const RENDERED_INDETERMINATE: ReadonlySet<string> = new Set([
    "refused-attempt-gone",
    "refused-attempt-moved",
    "refused-unverifiable",
    "recovered-complete",
    "recovered-failed",
  ]);

  /**
   * Members deliberately left to the diagnostic sentence, each with the reason
   * that decision is right for THAT member. Cite the producer, so the next
   * reader can check the justification against the code that mints it.
   */
  const DIAGNOSTIC_ONLY_INDETERMINATE: ReadonlyMap<string, string> = new Map([
    [
      "externally-managed",
      "The page already reports this condition through the STICKY `externally-managed` degrade, which persists while a toast does not. A sentence here would be a second, weaker narration of a state the page is already showing.",
    ],
    [
      "record-fail-closed",
      "Minted when the attempt record cannot be decoded (`update-run.ts:931`), so the raw reason IS the whole content. Copy over it would replace the one fact a support thread needs with a paraphrase that knows less.",
    ],
    [
      "ack-timeout",
      "The host's own bounded wait elapsed with no ACK naming this dispatch. The generic sentence already says the right thing — it could not be confirmed, and it is still being watched — and the token is what distinguishes this from the other two wait outcomes.",
    ],
    [
      "child-exited-before-ack",
      "As `ack-timeout`: a dispatcher wait outcome whose token is the diagnostic. The user's next action is identical for all three, so three sentences would differ only in wording.",
    ],
    [
      "attempt-record-invalid",
      "An ACK was present and unreadable. Same class as `record-fail-closed` — undecodable evidence, where a paraphrase discards the only distinguishing fact.",
    ],
    [
      "refused-unprintable",
      "The host refuses to repeat an ACK reason outside the grammar. Rendering copy for it would be this page inventing a description of a string the HOST declined to pass on.",
    ],
    [
      "unnamed-attempt",
      "A projection said `accepted` for a bound method with no attempt id — an internal inconsistency with no user-facing remedy, where the token is the bug report.",
    ],
  ]);

  /**
   * The `cli-failed` arm's partition, over the CLOSED tuple.
   *
   * Closed, unlike the indeterminate field: all three are host-minted by name,
   * so no fallback row is needed here to be honest — though the arm keeps its
   * generic sentence, because a host newer than this client is still a thing
   * that can happen and the type is not a wire guarantee.
   */
  const RENDERED_CLI_FAILED: ReadonlySet<string> = new Set(["cli-too-old"]);

  const DIAGNOSTIC_ONLY_CLI_FAILED: ReadonlyMap<string, string> = new Map([
    [
      "cli-unavailable",
      "Names the same condition the page already reports through the sticky `cli-unavailable` degrade. The generic sentence — the CLI could not complete the request, plus the token — is the right level for a toast sitting beside a persistent banner that says more.",
    ],
    [
      // Stated as asked rather than defaulted: this is the one member the
      // brief left to me. Copy would replace a distinguishing token with a
      // paraphrase of the sentence already printed above it.
      "spawn-failed",
      "The helper process did not start. The user's remedy is identical to any other CLI failure, so a bespoke sentence would differ from the generic one only in wording — while the raw token is exactly what tells a support thread this was a spawn rather than a run failure.",
    ],
  ]);

  it("(n) every known indeterminate reason is either rendered or reasoned-diagnostic, and the two buckets are exhaustive and disjoint", () => {
    const rendered = [...RENDERED_INDETERMINATE];
    const diagnostic = [...DIAGNOSTIC_ONLY_INDETERMINATE.keys()];

    // Asserted first: a member in NEITHER bucket is the regression this pin
    // exists for — a reason added upstream that reaches a user as a raw string
    // because nobody decided what to do with it.
    const placed = new Set([...rendered, ...diagnostic]);
    expect(
      HOST_UPDATE_KNOWN_INDETERMINATE_DISPATCH_REASONS.filter(
        (reason) => !placed.has(reason),
      ),
    ).toEqual([]);

    // And disjoint: a member in BOTH would make the behavioural rows below
    // contradict each other rather than fail.
    expect(
      rendered.filter((r) => DIAGNOSTIC_ONLY_INDETERMINATE.has(r)),
    ).toEqual([]);
    // Neither bucket may name something the tuple does not: that is how a
    // member RETIRED upstream leaves a dead entry here.
    const known = new Set<string>(
      HOST_UPDATE_KNOWN_INDETERMINATE_DISPATCH_REASONS,
    );
    expect([...placed].filter((r) => !known.has(r))).toEqual([]);
    // Every diagnostic entry states WHY, which is what keeps the bucket from
    // becoming a place to put reasons nobody looked at.
    for (const [reason, why] of DIAGNOSTIC_ONLY_INDETERMINATE) {
      expect(why.length, `${reason} needs a stated reason`).toBeGreaterThan(40);
    }
  });

  it("(n2) every cli-failed reason is placed, and those buckets are exhaustive and disjoint too", () => {
    const placed = new Set([
      ...RENDERED_CLI_FAILED,
      ...DIAGNOSTIC_ONLY_CLI_FAILED.keys(),
    ]);
    expect(
      HOST_UPDATE_CLI_FAILED_REASONS.filter((reason) => !placed.has(reason)),
    ).toEqual([]);
    expect(
      [...RENDERED_CLI_FAILED].filter((r) => DIAGNOSTIC_ONLY_CLI_FAILED.has(r)),
    ).toEqual([]);
    const known = new Set<string>(HOST_UPDATE_CLI_FAILED_REASONS);
    expect([...placed].filter((r) => !known.has(r))).toEqual([]);
    for (const [reason, why] of DIAGNOSTIC_ONLY_CLI_FAILED) {
      expect(why.length, `${reason} needs a stated reason`).toBeGreaterThan(40);
    }
  });

  it("(n3) the two tuples share no member, so each arm's partition is over its own field", () => {
    const cliFailed = new Set<string>(HOST_UPDATE_CLI_FAILED_REASONS);
    // If these ever overlap, "pick the tuple by the arm" stops being a rule and
    // a reason could be rendered on one arm and diagnostic on the other.
    expect(
      HOST_UPDATE_KNOWN_INDETERMINATE_DISPATCH_REASONS.filter((reason) =>
        cliFailed.has(reason),
      ),
    ).toEqual([]);
  });

  it("(n4) each bucket behaves as its placement claims, and an OPEN-field reason falls to the generic sentence", async () => {
    const rows: ReadonlyArray<{
      readonly reason: string;
      readonly generic: boolean;
    }> = [
      ...[...RENDERED_INDETERMINATE].map((reason) => ({
        reason,
        generic: false,
      })),
      ...[...DIAGNOSTIC_ONLY_INDETERMINATE.keys()].map((reason) => ({
        reason,
        generic: true,
      })),
      // The OPEN half of the field. `refused-e-*` is generated from a CLI error
      // code and can never be enumerated, so it MUST reach the generic arm
      // carrying its raw string. Deleting that arm reddens this row.
      { reason: "refused-e-something-new", generic: true },
    ];

    for (const row of rows) {
      const fixture = buildOverviewHostFixture({
        hostId: "host-a",
        isLocalMachine: true,
        overrideHandlers: {
          "host.update.check": () => ({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: updateCheckManifest("1.6.0"),
          }),
          "host.update.install": () => ({
            outcome: "dispatch-indeterminate" as const,
            reason: row.reason,
          }),
        },
      });
      record("host-a", METHODS_WITH_BOUND);
      hostBindingMock.current = bindingWith(fixture.client);
      scopeOverrides.current = scopeFrom("host-a", fixture);
      renderPanel();
      await selectHostOverviewTab("updates");

      fireEvent.click(
        await screen.findByRole("button", { name: "Update now" }),
      );
      await waitFor(() => {
        expect(vi.mocked(toast.info).mock.calls.length).toBeGreaterThan(0);
      });
      const message = vi.mocked(toast.info).mock.calls.at(-1)?.[0];
      expect(
        message === genericIndeterminate(row.reason),
        `${row.reason} should ${row.generic ? "" : "NOT "}use the generic sentence`,
      ).toBe(row.generic);

      cleanup();
      resetHostServiceWriteLatchesForTest();
      resetNegotiatedManifests();
      scopeOverrides.current = {};
      hostBindingMock.current = null;
      vi.clearAllMocks();
    }
  });
});

describe("HostOverviewPanel — settings source row", () => {
  it("mounts the settings source row for the host the picker names", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
    });
    record("host-a", METHODS_WITH_BOUND);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    const section = await screen.findByTestId("host-settings-source");
    expect(section.getAttribute("data-host-id")).toBe("host-a");
  });
});

describe("HostOverviewPanel — policy verdict gates Force offers", () => {
  it("withholds staged Force update while a team sandbox route is unknown", async () => {
    const { fixture } = stagedWaitFixture();
    record("host-a", METHODS_WITHOUT_BOUND);
    const directory = bindingWithMutableEntry(
      fixture.client,
      sandboxHostEntry("host-a", { id: "team-a", name: "Alpha" }),
    );
    hostBindingMock.current = directory.binding;
    scopeOverrides.current = scopeFrom("host-a", fixture);
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-1", username: "user" },
    });
    renderPanel();

    await screen.findByTestId("host-overview-operation-card");
    expect(
      screen.queryByTestId("host-overview-operation-force-update"),
    ).toBeNull();
    expect(directory.binding.auth.listSandboxes).toHaveBeenCalled();
  });

  it("withholds the parked continuation Force while a team sandbox route is unknown", async () => {
    const { fixture, continueCalls } = parkedContinuationFixture();
    record("host-a", METHODS_WITH_BOUND);
    const directory = bindingWithMutableEntry(
      fixture.client,
      sandboxHostEntry("host-a", { id: "team-a", name: "Alpha" }),
    );
    hostBindingMock.current = directory.binding;
    scopeOverrides.current = scopeFrom("host-a", fixture);
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-1", username: "user" },
    });
    renderPanel();

    await screen.findByTestId("host-overview-operation-phase");
    expect(
      screen.queryByTestId("host-overview-operation-force-update"),
    ).toBeNull();
    expect(directory.binding.auth.listSandboxes).toHaveBeenCalled();
    expect(continueCalls).toEqual([]);
  });

  it("closes staged Force confirmation when the policy route becomes unknown", async () => {
    const { fixture, installCalls } = stagedWaitFixture();
    const directory = bindingWithMutableEntry(fixture.client, null);
    record("host-a", METHODS_WITHOUT_BOUND);
    hostBindingMock.current = directory.binding;
    scopeOverrides.current = scopeFrom("host-a", fixture);
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-1", username: "user" },
    });
    renderPanel();

    fireEvent.click(
      await screen.findByTestId("host-overview-operation-force-update"),
    );
    await screen.findByTestId("host-busy-force-defer-dialog");
    act(() => {
      directory.setEntry(
        sandboxHostEntry("host-a", { id: "team-a", name: "Alpha" }),
      );
    });

    expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();
    expect(installCalls).toEqual([]);
  });

  it("closes a bound continuation offer when the policy route becomes unknown", async () => {
    const { fixture, continueCalls } = parkedContinuationFixture();
    const directory = bindingWithMutableEntry(fixture.client, null);
    record("host-a", METHODS_WITH_BOUND);
    hostBindingMock.current = directory.binding;
    scopeOverrides.current = scopeFrom("host-a", fixture);
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-1", username: "user" },
    });
    renderPanel();

    fireEvent.click(
      await screen.findByTestId("host-overview-operation-force-update"),
    );
    await screen.findByTestId("host-busy-force-defer-dialog");
    act(() => {
      directory.setEntry(
        sandboxHostEntry("host-a", { id: "team-a", name: "Alpha" }),
      );
    });

    expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();
    expect(continueCalls).toEqual([]);
  });
});
