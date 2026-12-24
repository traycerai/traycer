// The Overview re-provides a scoped STREAM binding beside its unary one (for
// the Data & migration group), and the real hook reads `useAuthService` -
// which this suite deliberately does not stand up. `null` keeps the panel on
// the ambient stream, the arrangement every assertion below already assumed.
vi.mock("@/components/settings/host-scope/use-scoped-stream-binding", () => ({
  useScopedStreamBinding: () => null,
}));

// Same boundary as the parity/recovery-console suites: mock `useHostScope`
// and `@/lib/host`'s `useHostBinding`.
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
    readonly getLocalEntry: () => { readonly hostId: string } | null;
    readonly getLocalHostId: () => string | null;
    readonly findById: (hostId: string) => HostDirectoryEntry | null;
    // `HostRestartSessions` (mounted inside `RestartHostConfirmDialog` and
    // `HostBusyForceDeferDialog`) calls `useFocusModel()` ->
    // `useConnectableHostIds()` -> `useHostDirectoryList()`, which reads
    // `directory.list()` for its query and subscribes via
    // `directory.onChange()` in an effect the moment either dialog opens.
    // Neither answer matters to this suite; they just need to exist.
    readonly list: () => Promise<readonly []>;
    readonly onChange: (listener: () => void) => {
      readonly dispose: () => void;
    };
  };
}
const hostBindingMock = vi.hoisted((): { current: HostBindingMock | null } => ({
  current: null,
}));
/**
 * What `binding.directory.getLocalEntry()` answers about THIS machine at the
 * instant it is called. The force offer is bound to the host that produced the
 * busy verdict and re-reads this live on the press, so it is the axis that
 * drives the host-changed refusal. `null` is "cannot tell" - deliberately NOT a
 * refusal, since the local entry also goes null while the host is down, which
 * is the state a respawn most legitimately answers.
 */
const localHostIdMock = vi.hoisted((): { current: string | null } => ({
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
import { toast } from "sonner";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type {
  FreePortAndRestartInput,
  FreePortAndRestartResult,
  HostDoctorReport,
  IHostManagement,
  IRunnerHost,
  QueuedDoctorRepairResult,
} from "@traycer-clients/shared/platform/runner-host";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import {
  resetHostServiceWriteLatchesForTest,
  useHostServiceWriteLatchStore,
} from "@/components/settings/panels/host-service-write-latch-store";
import {
  ConfigurationSourceContext,
  type ConfigurationRole,
} from "@/components/settings/environment/configuration-source";
import { teamConfigSource } from "@/components/settings/panels/__tests__/team-config-source-fixture";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { HostSettingsPanel } from "@/components/settings/panels/host-settings-panel";
import { hostQueryKeys } from "@/lib/query-keys";
import {
  buildOverviewHostFixture,
  buildOverviewManagement,
  openHostOverviewMenu,
  selectHostOverviewTab,
  updateCheckManifest,
  type OverviewHostFixture,
} from "@/components/settings/panels/__tests__/host-overview-test-support";

afterEach(() => {
  resetHostServiceWriteLatchesForTest();
  cleanup();
  resetNegotiatedManifests();
  scopeOverrides.current = {};
  hostBindingMock.current = null;
  localHostIdMock.current = null;
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.error).mockClear();
  vi.mocked(toast.info).mockClear();
  vi.mocked(toast.message).mockClear();
});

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
 * A host binding whose `directory` answers from `localHostIdMock`, so a test
 * can replace this machine's host mid-flow without reassigning the binding
 * (which would hand every consumer a fresh object identity on a path that has
 * nothing to do with the swap).
 */
function bindingWith(hostClient: unknown): HostBindingMock {
  return {
    hostClient,
    directory: {
      findById: () => null,
      getLocalEntry: () =>
        localHostIdMock.current === null
          ? null
          : { hostId: localHostIdMock.current },
      getLocalHostId: () => localHostIdMock.current,
      list: () => Promise.resolve([]),
      onChange: () => ({ dispose: () => undefined }),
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

/**
 * Same in-memory shell as `makeRunnerHost`, but with a CLI bridge attached —
 * `MockRunnerHost` otherwise defaults `hostManagement` to `null`, which is
 * exactly "no bridge" and cannot exercise the Force-restart offer at all.
 */
function makeRunnerHostWithManagement(
  management: IHostManagement | null,
): IRunnerHost {
  return new MockRunnerHost({
    signInUrl: "https://example.invalid/signin",
    authnBaseUrl: "https://example.invalid",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
    hostManagement: management,
  });
}

/**
 * Same shape as `scopeFrom`, but with `isLocalMachine` a caller-supplied axis
 * rather than pinned `true` — the Force-restart offer forks on exactly that
 * flag (bridge respawns THIS machine's process only), so these tests need
 * both a local and a remote host from the same fixture.
 */
function scopeFromWithLocality(
  hostId: string,
  fixture: OverviewHostFixture,
  isLocalMachine: boolean,
): Record<string, unknown> {
  return {
    host: hostScopeOptionFixture({
      hostId,
      isLocalMachine,
      connectable: true,
    }),
    hostId,
    status: "ready",
    client: fixture.client,
  };
}

async function waitForButton(name: string | RegExp): Promise<HTMLElement> {
  return screen.findByRole("button", { name });
}

describe("<HostSettingsPanel /> Overview arm-time capture", () => {
  it("host.restart: a scope move mid-flight does not redirect the request or its retry to the new host", async () => {
    let releaseRestart: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => {
      releaseRestart = resolve;
    });
    // `overrideHandlers` REPLACES the tracked default handler wholesale, so
    // this attempt is counted locally rather than through the fixture's own
    // `restartCalls()` (which would stay 0 forever under an override).
    let armedHostCalls = 0;
    const armedHostTransitionIds: string[] = [];
    const fixtureA = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.restart": async (req) => {
          await gate;
          armedHostCalls += 1;
          armedHostTransitionIds.push(req.transitionId);
          return { outcome: "accepted" as const };
        },
      },
    });
    const fixtureB = buildOverviewHostFixture({
      hostId: "host-b",
      isLocalMachine: true,
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    recordNegotiatedHostMethods("host-b", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixtureA.client);
    scopeOverrides.current = scopeFrom("host-a", fixtureA);

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const runnerHost = makeRunnerHost();
    const makeUi = () => (
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <HostSettingsPanel />
        </RunnerHostProvider>
      </QueryClientProvider>
    );
    const view = render(makeUi());

    await openHostOverviewMenu();
    fireEvent.click(await screen.findByTestId("host-overview-restart"));
    fireEvent.click(
      await screen.findByRole("button", { name: "Restart host" }),
    );

    await waitFor(() => {
      expect(armedHostCalls).toBe(0); // still parked on the gate
    });

    // Move the scope to another host WHILE the restart is still in flight.
    hostBindingMock.current = bindingWith(fixtureB.client);
    scopeOverrides.current = scopeFrom("host-b", fixtureB);
    view.rerender(makeUi());

    await act(async () => {
      releaseRestart?.();
      await gate;
    });

    await waitFor(() => {
      expect(armedHostCalls).toBe(1);
    });
    expect(fixtureB.restartCalls()).toBe(0);
    expect(armedHostTransitionIds[0].length).toBeGreaterThan(0);
  });

  it("host.identity.set: the post-success invalidation targets the ARMED host, not the one the page moved to", async () => {
    let releaseSet: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => {
      releaseSet = resolve;
    });
    const fixtureA = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      effectiveName: "Original Name",
      overrideHandlers: {
        "host.identity.set": async (req) => {
          await gate;
          return {
            systemName: "host-a",
            customName: req.customName,
            effectiveName: req.customName ?? "host-a",
          };
        },
      },
    });
    const fixtureB = buildOverviewHostFixture({
      hostId: "host-b",
      isLocalMachine: true,
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    recordNegotiatedHostMethods("host-b", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixtureA.client);
    scopeOverrides.current = scopeFrom("host-a", fixtureA);

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    const runnerHost = makeRunnerHost();
    const makeUi = () => (
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <HostSettingsPanel />
        </RunnerHostProvider>
      </QueryClientProvider>
    );
    const view = render(makeUi());

    // Wait for `host.identity.get` to resolve — "Edit name" stays disabled
    // (`busy={identity === null}`) until then, so a click before this would
    // be a no-op.
    await screen.findByText("Original Name");
    fireEvent.click(await waitForButton("Edit name"));
    // The name edits IN PLACE now (`useInlineRename`, same hook the tab strips
    // use), so there is no separate editor row and no Save button — the write
    // is what Enter commits.
    const input = await screen.findByTestId("host-overview-name-input");
    fireEvent.change(input, { target: { value: "New Name" } });
    fireEvent.keyDown(input, { key: "Enter" });

    hostBindingMock.current = bindingWith(fixtureB.client);
    scopeOverrides.current = scopeFrom("host-b", fixtureB);
    view.rerender(makeUi());

    await act(async () => {
      releaseSet?.();
      await gate;
    });

    await waitFor(() => {
      expect(invalidateSpy).toHaveBeenCalled();
    });
    const targetedKeys = invalidateSpy.mock.calls.map(
      (call) =>
        (call[0] as { readonly queryKey?: readonly unknown[] }).queryKey,
    );
    const expectedKey = hostQueryKeys.methodScope(
      "host-a",
      "host.identity.get",
    );
    const wrongKey = hostQueryKeys.methodScope("host-b", "host.identity.get");
    expect(
      targetedKeys.some(
        (key) =>
          key !== undefined &&
          JSON.stringify(key) === JSON.stringify(expectedKey),
      ),
    ).toBe(true);
    expect(
      targetedKeys.every(
        (key) =>
          key === undefined || JSON.stringify(key) !== JSON.stringify(wrongKey),
      ),
    ).toBe(true);
  });
});

describe("<HostSettingsPanel /> Overview restart outcomes", () => {
  it("a busy restart with NO force route keeps the window as Host is busy, with Try again and no Force", async () => {
    // `makeRunnerHost()` has no CLI bridge, so there is no respawn to offer
    // and no force decision to offer. The verdict is reported in
    // the same "deliberately not restarted, clears on its own" register a
    // declined respawn uses — never an error — and the sentence must STOP
    // before "Force restart ends them immediately.", which would name a
    // control this host cannot have.
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.restart": () =>
          Promise.resolve({
            outcome: "busy" as const,
            verdict: {
              busySessionCount: 2,
              blockers: null,
              busyBreakdown: null,
            },
          }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    render(
      <QueryClientProvider
        client={
          new QueryClient({
            defaultOptions: { queries: { retry: false, gcTime: 0 } },
          })
        }
      >
        <RunnerHostProvider runnerHost={makeRunnerHost()}>
          <HostSettingsPanel />
        </RunnerHostProvider>
      </QueryClientProvider>,
    );

    await openHostOverviewMenu();
    fireEvent.click(await screen.findByTestId("host-overview-restart"));
    fireEvent.click(
      await screen.findByRole("button", { name: "Restart host" }),
    );

    await screen.findByRole("button", { name: "Try again" });
    const busyWindow = screen.getByTestId("confirm-destructive-dialog");
    expect(busyWindow.textContent).toContain(
      "2 sessions are still keeping this host busy. Nothing was interrupted; try again when the work finishes.",
    );
    expect(busyWindow.textContent).not.toContain("Force restart");
    expect(screen.queryByTestId("host-busy-force")).toBeNull();
    expect(toast.info).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("reuses the armed transitionId when the retry follows an AMBIGUOUS failure", async () => {
    // The complement of the busy case above, and the one the claim contract is
    // actually for: a transport failure says nothing about whether the host
    // granted the shutdown claim. Minting a fresh id for that retry means it
    // cannot adopt a claim the host may already hold - turning the idempotent
    // retry this design exists for into a busy refusal.
    const transitionIds: string[] = [];
    let attempt = 0;
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.restart": (req) => {
          transitionIds.push(req.transitionId);
          attempt += 1;
          if (attempt === 1) {
            return Promise.reject(new Error("relay dropped the ack"));
          }
          return Promise.resolve({ outcome: "accepted" as const });
        },
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    render(
      <QueryClientProvider
        client={
          new QueryClient({
            defaultOptions: { queries: { retry: false, gcTime: 0 } },
          })
        }
      >
        <RunnerHostProvider runnerHost={makeRunnerHost()}>
          <HostSettingsPanel />
        </RunnerHostProvider>
      </QueryClientProvider>,
    );

    await openHostOverviewMenu();
    fireEvent.click(await screen.findByTestId("host-overview-restart"));
    fireEvent.click(
      await screen.findByRole("button", { name: "Restart host" }),
    );
    await waitFor(() => expect(transitionIds).toHaveLength(1));

    // The user tries again after the failure toast.
    await openHostOverviewMenu();
    fireEvent.click(await screen.findByTestId("host-overview-restart"));
    fireEvent.click(
      await screen.findByRole("button", { name: "Restart host" }),
    );
    await waitFor(() => expect(transitionIds).toHaveLength(2));

    expect(transitionIds[1]).toBe(transitionIds[0]);
  });

  it("sends a non-empty transitionId, and a retry after a BUSY verdict sends a fresh one", async () => {
    // Tracked locally, same reason as the arm-time-capture suite:
    // `overrideHandlers` replaces the fixture's own tracked handler.
    const transitionIds: string[] = [];
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.restart": (req) => {
          transitionIds.push(req.transitionId);
          return Promise.resolve({
            outcome: "busy" as const,
            verdict: {
              busySessionCount: 1,
              blockers: null,
              busyBreakdown: null,
            },
          });
        },
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    render(
      <QueryClientProvider
        client={
          new QueryClient({
            defaultOptions: { queries: { retry: false, gcTime: 0 } },
          })
        }
      >
        <RunnerHostProvider runnerHost={makeRunnerHost()}>
          <HostSettingsPanel />
        </RunnerHostProvider>
      </QueryClientProvider>,
    );

    await openHostOverviewMenu();
    fireEvent.click(await screen.findByTestId("host-overview-restart"));
    fireEvent.click(
      await screen.findByRole("button", { name: "Restart host" }),
    );
    await waitFor(() => expect(transitionIds).toHaveLength(1));

    // Busy is a DEFINITIVE answer - the host refused the claim outright - so
    // the retry is a NEW action and must not adopt the spent id.
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));

    await waitFor(() => {
      expect(transitionIds.length).toBe(2);
    });
    expect(transitionIds[0].length).toBeGreaterThan(0);
    expect(transitionIds[1].length).toBeGreaterThan(0);
    expect(transitionIds[0]).not.toBe(transitionIds[1]);
  });
});

describe("<HostSettingsPanel /> Overview restart outcomes — Force restart", () => {
  // The busy verdict's ONLY affordance is `RestartHostConfirmDialog`, the same
  // window the menu/tray restart flow shows for the same answer. The amber
  // band that used to carry an inline, one-press Force restart is deleted: the
  // identical verdict must not be more destructive answered from Settings than
  // from the Help menu.
  it("a busy restart on a REMOTE host offers no Force restart, even with a management bridge present", async () => {
    // The forking rule is `isLocalMachine`, not "is a bridge available" — a
    // remote host's process cannot be respawned by THIS machine's bridge, so
    // the offer must stay withheld even when `hostManagement` answers.
    const fixture = buildOverviewHostFixture({
      hostId: "host-remote",
      isLocalMachine: false,
      overrideHandlers: {
        "host.restart": () =>
          Promise.resolve({
            outcome: "busy" as const,
            verdict: {
              busySessionCount: 2,
              blockers: null,
              busyBreakdown: null,
            },
          }),
      },
    });
    recordNegotiatedHostMethods("host-remote", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFromWithLocality(
      "host-remote",
      fixture,
      false,
    );
    const management = buildOverviewManagement({});
    render(
      <QueryClientProvider
        client={
          new QueryClient({
            defaultOptions: { queries: { retry: false, gcTime: 0 } },
          })
        }
      >
        <RunnerHostProvider
          runnerHost={makeRunnerHostWithManagement(management)}
        >
          <HostSettingsPanel />
        </RunnerHostProvider>
      </QueryClientProvider>,
    );

    await openHostOverviewMenu();
    fireEvent.click(await screen.findByTestId("host-overview-restart"));
    fireEvent.click(
      await screen.findByRole("button", { name: "Restart host" }),
    );

    await screen.findByRole("button", { name: "Try again" });
    expect(
      screen.getByTestId("confirm-destructive-dialog").textContent,
    ).toContain("Host is busy");
    expect(toast.info).not.toHaveBeenCalled();
    expect(screen.queryByTestId("host-busy-force")).toBeNull();
    // Absence pinned by ACCESSIBLE ROLE, not the testid — a
    // future markup change that drops the testid but leaves a real "Force
    // restart" button behind must still fail this.
    expect(screen.queryByRole("button", { name: "Force restart" })).toBeNull();
  });

  it("closes a busy window with no force route once the host stops being usable", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: false,
      overrideHandlers: {
        "host.restart": () =>
          Promise.resolve({
            outcome: "busy" as const,
            verdict: {
              busySessionCount: 1,
              blockers: null,
              busyBreakdown: null,
            },
          }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const makeUi = () => (
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={makeRunnerHost()}>
          <HostSettingsPanel />
        </RunnerHostProvider>
      </QueryClientProvider>
    );
    const view = render(makeUi());
    await openHostOverviewMenu();
    fireEvent.click(await screen.findByTestId("host-overview-restart"));
    fireEvent.click(
      await screen.findByRole("button", { name: "Restart host" }),
    );
    await screen.findByRole("button", { name: "Try again" });

    scopeOverrides.current = {
      ...scopeFrom("host-a", fixture),
      status: "unreachable",
    };
    view.rerender(makeUi());

    await waitFor(() => {
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    });
  });

  it("a busy restart on a LOCAL host with no CLI bridge offers no Force restart either", async () => {
    // The parity half of the case above: local alone is not enough. Pins that
    // the no-bridge fixture (`makeRunnerHost`, `hostManagement: null`) stays
    // equivalent for local and remote — neither offers Force.
    const fixture = buildOverviewHostFixture({
      hostId: "host-local",
      isLocalMachine: true,
      overrideHandlers: {
        "host.restart": () =>
          Promise.resolve({
            outcome: "busy" as const,
            verdict: {
              busySessionCount: 3,
              blockers: null,
              busyBreakdown: null,
            },
          }),
      },
    });
    recordNegotiatedHostMethods("host-local", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFromWithLocality("host-local", fixture, true);
    render(
      <QueryClientProvider
        client={
          new QueryClient({
            defaultOptions: { queries: { retry: false, gcTime: 0 } },
          })
        }
      >
        <RunnerHostProvider runnerHost={makeRunnerHostWithManagement(null)}>
          <HostSettingsPanel />
        </RunnerHostProvider>
      </QueryClientProvider>,
    );

    await openHostOverviewMenu();
    fireEvent.click(await screen.findByTestId("host-overview-restart"));
    fireEvent.click(
      await screen.findByRole("button", { name: "Restart host" }),
    );

    await screen.findByRole("button", { name: "Try again" });
    expect(
      screen.getByTestId("confirm-destructive-dialog").textContent,
    ).toContain("Host is busy");
    expect(toast.info).not.toHaveBeenCalled();
    expect(screen.queryByTestId("host-busy-force")).toBeNull();
    // Absence pinned by ACCESSIBLE ROLE, not the testid — a
    // future markup change that drops the testid but leaves a real "Force
    // restart" button behind must still fail this.
    expect(screen.queryByRole("button", { name: "Force restart" })).toBeNull();
  });

  it("a LOCAL host with a CLI bridge puts the verdict in the restart window, and Force respawns", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-local",
      isLocalMachine: true,
      overrideHandlers: {
        "host.restart": () =>
          Promise.resolve({
            outcome: "busy" as const,
            verdict: {
              busySessionCount: 2,
              blockers: null,
              busyBreakdown: null,
            },
          }),
      },
    });
    recordNegotiatedHostMethods("host-local", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    // The machine's host IS the one this page is scoped to, so the press-time
    // freshness check matches and dispatches. Asserted on the positive arm
    // rather than left at "cannot tell", so this test proves the guard lets a
    // legitimate force through instead of passing because it never ran.
    localHostIdMock.current = "host-local";
    scopeOverrides.current = scopeFromWithLocality("host-local", fixture, true);
    const restartHostIfIdle = vi.fn(() =>
      Promise.resolve({ kind: "restarted" as const }),
    );
    const management = buildOverviewManagement({ restartHostIfIdle });
    render(
      <QueryClientProvider
        client={
          new QueryClient({
            defaultOptions: { queries: { retry: false, gcTime: 0 } },
          })
        }
      >
        <RunnerHostProvider
          runnerHost={makeRunnerHostWithManagement(management)}
        >
          <HostSettingsPanel />
        </RunnerHostProvider>
      </QueryClientProvider>,
    );

    await openHostOverviewMenu();
    fireEvent.click(await screen.findByTestId("host-overview-restart"));
    fireEvent.click(
      await screen.findByRole("button", { name: "Restart host" }),
    );

    await screen.findByTestId("host-busy-force");
    const busyDialog = screen.getByTestId("confirm-destructive-dialog");
    // The count the force is sized from is stated where the decision is made,
    // in the same words the Help-menu flow uses for the same verdict.
    expect(busyDialog.textContent).toContain(
      "2 sessions are still keeping this host busy. Nothing was interrupted; try again when the work finishes. Force restart ends it immediately.",
    );
    // Nothing has been killed yet: reaching the dialog is not consenting to it.
    expect(restartHostIfIdle).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("host-busy-force"), { detail: 1 });

    await waitFor(() => {
      expect(restartHostIfIdle).toHaveBeenCalledWith({
        expectedHostId: "host-local",
      });
    });
    expect(management.restartHost).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    });
    // Wording unified across every restart surface (`host-restart-toast.ts`) -
    // the host name doesn't earn its place here since the surface the click
    // came from already names it.
    expect(toast.success).toHaveBeenCalledWith("Host restart requested");
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("refuses the force when this machine's host was replaced under the open offer", async () => {
    // `restartHost()` is NOT host-scoped: it respawns whichever host is local
    // at the moment it runs. So an offer that outlives a local host identity
    // change states A's session count over a button that kills B - whose claim
    // was never asked and whose sessions were never counted.
    //
    // The swap is deliberately made INVISIBLE to the render here: the page is
    // still scoped to the host that produced the verdict and still reads
    // `isLocalMachine: true`, so every render-derived value agrees the offer is
    // fine. Only the live directory answer has moved. That is the stale-vs-
    // stale window a committed-render check sails straight through, and it is
    // why the press re-reads rather than trusting what it rendered with.
    const fixture = buildOverviewHostFixture({
      hostId: "host-local",
      isLocalMachine: true,
      overrideHandlers: {
        "host.restart": () =>
          Promise.resolve({
            outcome: "busy" as const,
            verdict: {
              busySessionCount: 3,
              blockers: null,
              busyBreakdown: null,
            },
          }),
      },
    });
    recordNegotiatedHostMethods("host-local", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    localHostIdMock.current = "host-local";
    scopeOverrides.current = scopeFromWithLocality("host-local", fixture, true);
    const restartHostIfIdle = vi.fn(() =>
      Promise.resolve({ kind: "restarted" as const }),
    );
    const management = buildOverviewManagement({ restartHostIfIdle });
    render(
      <QueryClientProvider
        client={
          new QueryClient({
            defaultOptions: { queries: { retry: false, gcTime: 0 } },
          })
        }
      >
        <RunnerHostProvider
          runnerHost={makeRunnerHostWithManagement(management)}
        >
          <HostSettingsPanel />
        </RunnerHostProvider>
      </QueryClientProvider>,
    );

    await openHostOverviewMenu();
    fireEvent.click(await screen.findByTestId("host-overview-restart"));
    fireEvent.click(
      await screen.findByRole("button", { name: "Restart host" }),
    );
    await screen.findByTestId("host-busy-force");

    localHostIdMock.current = "host-replacement";
    fireEvent.click(screen.getByTestId("host-busy-force"), { detail: 1 });

    await waitFor(() => {
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    });
    // The whole point: nothing was killed. Not the old host, and above all not
    // the new one, which this page never asked and never counted.
    expect(restartHostIfIdle).not.toHaveBeenCalled();
    expect(toast.info).toHaveBeenCalledWith("Host changed", {
      description:
        "This computer's host was replaced while this dialog was open, so " +
        "nothing was stopped. Restart again to check the new host.",
    });
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("closes the offer when the page's host stops being this machine's", async () => {
    // The render-phase half of the same rule. `isLocalMachine` going false is
    // the route itself disappearing - there is no longer a bridge that could
    // kill this host - so an offer left answerable would be a Force button with
    // nothing legitimate behind it. It is dropped without a toast: no decision
    // was made and nothing was attempted, so there is nothing to report.
    const fixture = buildOverviewHostFixture({
      hostId: "host-local",
      isLocalMachine: true,
      overrideHandlers: {
        "host.restart": () =>
          Promise.resolve({
            outcome: "busy" as const,
            verdict: {
              busySessionCount: 1,
              blockers: null,
              busyBreakdown: null,
            },
          }),
      },
    });
    recordNegotiatedHostMethods("host-local", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    localHostIdMock.current = "host-local";
    scopeOverrides.current = scopeFromWithLocality("host-local", fixture, true);
    const restartHostIfIdle = vi.fn(() =>
      Promise.resolve({ kind: "restarted" as const }),
    );
    const management = buildOverviewManagement({ restartHostIfIdle });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const makeUi = () => (
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider
          runnerHost={makeRunnerHostWithManagement(management)}
        >
          <HostSettingsPanel />
        </RunnerHostProvider>
      </QueryClientProvider>
    );
    const view = render(makeUi());

    await openHostOverviewMenu();
    fireEvent.click(await screen.findByTestId("host-overview-restart"));
    fireEvent.click(
      await screen.findByRole("button", { name: "Restart host" }),
    );
    await screen.findByTestId("host-busy-force");

    scopeOverrides.current = scopeFromWithLocality(
      "host-local",
      fixture,
      false,
    );
    view.rerender(makeUi());

    await waitFor(() => {
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    });
    expect(restartHostIfIdle).not.toHaveBeenCalled();
  });

  it("Try again re-asks the host in the same window, and Cancel closes it without respawning", async () => {
    // The destructive choice must be declinable, and the retry re-asks a host
    // that may have drained since rather than replaying a stale verdict.
    let attempt = 0;
    const fixture = buildOverviewHostFixture({
      hostId: "host-local",
      isLocalMachine: true,
      overrideHandlers: {
        "host.restart": () => {
          attempt += 1;
          return Promise.resolve({
            outcome: "busy" as const,
            verdict: {
              busySessionCount: attempt,
              blockers: null,
              busyBreakdown: null,
            },
          });
        },
      },
    });
    recordNegotiatedHostMethods("host-local", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFromWithLocality("host-local", fixture, true);
    const restartHostIfIdle = vi.fn(() =>
      Promise.resolve({ kind: "restarted" as const }),
    );
    const management = buildOverviewManagement({ restartHostIfIdle });
    render(
      <QueryClientProvider
        client={
          new QueryClient({
            defaultOptions: { queries: { retry: false, gcTime: 0 } },
          })
        }
      >
        <RunnerHostProvider
          runnerHost={makeRunnerHostWithManagement(management)}
        >
          <HostSettingsPanel />
        </RunnerHostProvider>
      </QueryClientProvider>,
    );

    await openHostOverviewMenu();
    fireEvent.click(await screen.findByTestId("host-overview-restart"));
    fireEvent.click(
      await screen.findByRole("button", { name: "Restart host" }),
    );
    await screen.findByTestId("host-busy-force");

    // The second ask carries the SECOND verdict, so the window is describing
    // the host as it is now.
    const busyWindow = screen.getByTestId("confirm-destructive-dialog");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => {
      expect(busyWindow.textContent).toContain(
        "2 sessions are still keeping this host busy",
      );
    });

    fireEvent.click(screen.getByTestId("confirm-cancel"));
    await waitFor(() => {
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    });
    expect(restartHostIfIdle).not.toHaveBeenCalled();
  });

  it("an accepted Try again closes the window without respawning", async () => {
    let attempt = 0;
    const fixture = buildOverviewHostFixture({
      hostId: "host-local",
      isLocalMachine: true,
      overrideHandlers: {
        "host.restart": () => {
          attempt += 1;
          return Promise.resolve(
            attempt === 1
              ? {
                  outcome: "busy" as const,
                  verdict: {
                    busySessionCount: 1,
                    blockers: null,
                    busyBreakdown: null,
                  },
                }
              : { outcome: "accepted" as const },
          );
        },
      },
    });
    recordNegotiatedHostMethods("host-local", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFromWithLocality("host-local", fixture, true);
    const restartHostIfIdle = vi.fn(() =>
      Promise.resolve({ kind: "restarted" as const }),
    );
    const management = buildOverviewManagement({ restartHostIfIdle });
    render(
      <QueryClientProvider
        client={
          new QueryClient({
            defaultOptions: { queries: { retry: false, gcTime: 0 } },
          })
        }
      >
        <RunnerHostProvider
          runnerHost={makeRunnerHostWithManagement(management)}
        >
          <HostSettingsPanel />
        </RunnerHostProvider>
      </QueryClientProvider>,
    );

    await openHostOverviewMenu();
    fireEvent.click(await screen.findByTestId("host-overview-restart"));
    fireEvent.click(
      await screen.findByRole("button", { name: "Restart host" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));

    await waitFor(() => {
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    });
    expect(attempt).toBe(2);
    expect(restartHostIfIdle).not.toHaveBeenCalled();
  });

  it("a declined force restart closes the offer and shows an informational toast, not an error", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-local",
      isLocalMachine: true,
      overrideHandlers: {
        "host.restart": () =>
          Promise.resolve({
            outcome: "busy" as const,
            verdict: {
              busySessionCount: 4,
              blockers: null,
              busyBreakdown: null,
            },
          }),
      },
    });
    recordNegotiatedHostMethods("host-local", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFromWithLocality("host-local", fixture, true);
    const restartHostIfIdle = vi.fn(() =>
      Promise.resolve({
        kind: "declined" as const,
        message: "Another Traycer process holds the management lock.",
      }),
    );
    const management = buildOverviewManagement({ restartHostIfIdle });
    render(
      <QueryClientProvider
        client={
          new QueryClient({
            defaultOptions: { queries: { retry: false, gcTime: 0 } },
          })
        }
      >
        <RunnerHostProvider
          runnerHost={makeRunnerHostWithManagement(management)}
        >
          <HostSettingsPanel />
        </RunnerHostProvider>
      </QueryClientProvider>,
    );

    await openHostOverviewMenu();
    fireEvent.click(await screen.findByTestId("host-overview-restart"));
    fireEvent.click(
      await screen.findByRole("button", { name: "Restart host" }),
    );
    await screen.findByTestId("host-busy-force");

    fireEvent.click(screen.getByTestId("host-busy-force"), { detail: 1 });

    await waitFor(() => {
      expect(restartHostIfIdle).toHaveBeenCalledWith({
        expectedHostId: "host-local",
      });
    });
    expect(management.restartHost).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(toast.info).toHaveBeenCalledWith(
        "Host not restarted",
        expect.objectContaining({
          description: "Another Traycer process holds the management lock.",
        }),
      );
    });
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    // Declined performed nothing, but it ANSWERED - re-offering a decision the
    // user already made would put the same modal back up over its own toast.
    await waitFor(() => {
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    });
  });

  it("a scope move mid-flight still reports the restart, surviving the closure remount", async () => {
    // Mirrors the `host.restart` arm-time-capture test above, for the
    // page-remount half of the force-restart scoping fix: `HostSettingsPanel`
    // keys `HostSettingsPanelInner` by `scopeId`, so a host swap unmounts the
    // whole subtree the armed `forceRestart` mutation lives in. Its `onSuccess`
    // closure is frozen at the OLD render, so this proves the toast still
    // fires after that remount rather than the closure silently losing its
    // callback. `variables.hostId` (captured per the host-swap rule in
    // `host-overview-panel.tsx`) still gates `setRestartBusyCount` correctly
    // - the sibling "Force restart armed on host A..." test below covers
    // that half - but the toast copy itself no longer carries a host name to
    // assert against (unified across every restart surface by
    // `host-restart-toast.ts`, an already-landed, unrelated audit fix), so
    // this can no longer verify attribution BY NAME, only that the report
    // survives.
    let releaseForceRestart: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => {
      releaseForceRestart = resolve;
    });
    const restartHostIfIdle = vi.fn(async () => {
      await gate;
      return { kind: "restarted" as const };
    });
    const management = buildOverviewManagement({ restartHostIfIdle });
    const runnerHost = makeRunnerHostWithManagement(management);

    const fixtureA = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      effectiveName: "Host A Display",
      overrideHandlers: {
        "host.restart": () =>
          Promise.resolve({
            outcome: "busy" as const,
            verdict: {
              busySessionCount: 1,
              blockers: null,
              busyBreakdown: null,
            },
          }),
      },
    });
    const fixtureB = buildOverviewHostFixture({
      hostId: "host-b",
      isLocalMachine: true,
      effectiveName: "Host B Display",
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    recordNegotiatedHostMethods("host-b", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixtureA.client);
    scopeOverrides.current = scopeFromWithLocality("host-a", fixtureA, true);

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const makeUi = () => (
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <HostSettingsPanel />
        </RunnerHostProvider>
      </QueryClientProvider>
    );
    const view = render(makeUi());

    // Wait for the identity read so the captured `hostName` is deterministic
    // rather than a transient scope-row fallback.
    await screen.findByText("Host A Display");

    await openHostOverviewMenu();
    fireEvent.click(await screen.findByTestId("host-overview-restart"));
    fireEvent.click(
      await screen.findByRole("button", { name: "Restart host" }),
    );
    await screen.findByTestId("host-busy-force");

    fireEvent.click(screen.getByTestId("host-busy-force"), { detail: 1 });
    await waitFor(() => {
      expect(restartHostIfIdle).toHaveBeenCalledTimes(1);
    });
    expect(management.restartHost).not.toHaveBeenCalled();

    // Move the scope to another host WHILE the force restart is still
    // killing and relaunching the local bridge process.
    hostBindingMock.current = bindingWith(fixtureB.client);
    scopeOverrides.current = scopeFromWithLocality("host-b", fixtureB, true);
    view.rerender(makeUi());
    await screen.findByText("Host B Display");

    await act(async () => {
      releaseForceRestart?.();
      await gate;
    });

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith("Host restart requested");
    });
    expect(toast.success).toHaveBeenCalledTimes(1);
    expect(restartHostIfIdle).toHaveBeenCalledTimes(1);
  });

  it("Force restart armed on host A stays counted after a remount to host B, locking B's lifecycle writes until it settles", async () => {
    // The regression: `forceRestart.isPending` is the LOCAL
    // `useMutation` observer's flag, and that observer dies with the
    // scope-keyed remount (`HostSettingsPanel` keys `HostSettingsPanelInner`
    // by `scopeId`). A swap away mid-flight used to mount a FRESH observer
    // that starts idle, so the page-wide gate read `false` and reopened every
    // lifecycle write it exists to hold shut — on host B's brand-new page,
    // not even the host the bridge respawn is running against.
    // `forceRestartInFlight` (`useIsMutating` against the shared
    // `runnerMutationKeys.hostRestart()` key) is CACHE-derived, so it must
    // stay `true` on host B's fresh mount for as long as the mutation the
    // stale host-A instance armed is still settling, and drop back to
    // `false` once it does.
    let releaseForceRestart: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => {
      releaseForceRestart = resolve;
    });
    const restartHostIfIdle = vi.fn(async () => {
      await gate;
      return { kind: "restarted" as const };
    });
    const management = buildOverviewManagement({ restartHostIfIdle });
    const runnerHost = makeRunnerHostWithManagement(management);

    const fixtureA = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      effectiveName: "Host A Display",
      overrideHandlers: {
        "host.restart": () =>
          Promise.resolve({
            outcome: "busy" as const,
            verdict: {
              busySessionCount: 1,
              blockers: null,
              busyBreakdown: null,
            },
          }),
      },
    });
    const fixtureB = buildOverviewHostFixture({
      hostId: "host-b",
      isLocalMachine: true,
      effectiveName: "Host B Display",
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    recordNegotiatedHostMethods("host-b", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixtureA.client);
    scopeOverrides.current = scopeFromWithLocality("host-a", fixtureA, true);

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const makeUi = () => (
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <HostSettingsPanel />
        </RunnerHostProvider>
      </QueryClientProvider>
    );
    const view = render(makeUi());

    await screen.findByText("Host A Display");
    await openHostOverviewMenu();
    fireEvent.click(await screen.findByTestId("host-overview-restart"));
    fireEvent.click(
      await screen.findByRole("button", { name: "Restart host" }),
    );
    await screen.findByTestId("host-busy-force");

    fireEvent.click(screen.getByTestId("host-busy-force"), { detail: 1 });
    await waitFor(() => {
      expect(restartHostIfIdle).toHaveBeenCalledTimes(1);
    });
    expect(management.restartHost).not.toHaveBeenCalled();

    // Move the scope to host B WHILE the force restart is still killing and
    // relaunching the local bridge process.
    hostBindingMock.current = bindingWith(fixtureB.client);
    scopeOverrides.current = scopeFromWithLocality("host-b", fixtureB, true);
    view.rerender(makeUi());

    // Wait for host B's identity to load so the lock asserted below is
    // attributable to `locked` (the page-wide gate) rather than to
    // `!loaded`, which disables the pencil regardless of the gate.
    await screen.findByText("Host B Display");
    await waitFor(() => {
      expect(
        screen.getByTestId("host-overview-edit-name").hasAttribute("disabled"),
      ).toBe(true);
    });

    await act(async () => {
      releaseForceRestart?.();
      await gate;
    });

    await waitFor(() => {
      expect(
        screen.getByTestId("host-overview-edit-name").hasAttribute("disabled"),
      ).toBe(false);
    });
  });

  it("a PAGE-WIDE write arming under the open offer closes it, so Force cannot recycle the host beside another lifecycle write", async () => {
    // Carried over from the deleted busy band: its buttons gated
    // only each OTHER, so Force stayed clickable while a rename, an update
    // install or a service write was running - any of which a forced bridge
    // respawn would then race. `pageGatePending` closed that on the band; the
    // modal inherits the rule as a CLOSE rather than a disable, because
    // disabling a modal's only two buttons traps the user in it.
    //
    // The lever is the update-install accepted latch, armed through the real
    // store: it is the page-wide write that can arm with NO interaction, which
    // is the only kind that can reach a page behind an open modal. A disable
    // test cannot be written for the others - Radix takes the page's pointer
    // events, so nothing on it is clickable to start one.
    const fixture = buildOverviewHostFixture({
      hostId: "host-local",
      isLocalMachine: true,
      effectiveName: "Host Local Display",
      overrideHandlers: {
        "host.restart": () =>
          Promise.resolve({
            outcome: "busy" as const,
            verdict: {
              busySessionCount: 2,
              blockers: null,
              busyBreakdown: null,
            },
          }),
      },
    });
    recordNegotiatedHostMethods("host-local", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFromWithLocality("host-local", fixture, true);
    const restartHostIfIdle = vi.fn(() =>
      Promise.resolve({ kind: "restarted" as const }),
    );
    const management = buildOverviewManagement({ restartHostIfIdle });
    render(
      <QueryClientProvider
        client={
          new QueryClient({
            defaultOptions: { queries: { retry: false, gcTime: 0 } },
          })
        }
      >
        <RunnerHostProvider
          runnerHost={makeRunnerHostWithManagement(management)}
        >
          <HostSettingsPanel />
        </RunnerHostProvider>
      </QueryClientProvider>,
    );

    await screen.findByText("Host Local Display");
    await openHostOverviewMenu();
    fireEvent.click(await screen.findByTestId("host-overview-restart"));
    fireEvent.click(
      await screen.findByRole("button", { name: "Restart host" }),
    );
    // OPEN before the unrelated write - so the close below is caused by that
    // write, not by a fixture that never let the offer appear.
    await screen.findByTestId("host-busy-force");

    act(() => {
      useHostServiceWriteLatchStore
        .getState()
        .armUpdateInstallAccepted("host-local");
    });

    await waitFor(() => {
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    });
    expect(restartHostIfIdle).not.toHaveBeenCalled();
  });
});

describe("<HostSettingsPanel /> Overview update-install degrade", () => {
  it("an externally-managed install outcome retires the whole update region", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.5.0",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: updateCheckManifest("1.6.0"),
          }),
        "host.update.install": () =>
          Promise.resolve({ outcome: "externally-managed" as const }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    render(
      <QueryClientProvider
        client={
          new QueryClient({
            defaultOptions: { queries: { retry: false, gcTime: 0 } },
          })
        }
      >
        <RunnerHostProvider runnerHost={makeRunnerHost()}>
          <HostSettingsPanel />
        </RunnerHostProvider>
      </QueryClientProvider>,
    );
    await selectHostOverviewTab("updates");

    fireEvent.click(await waitForButton("Check now"));
    fireEvent.click(await waitForButton(/^Install \d/));

    // The whole REGION retires, not just the install button. This test used to
    // assert a disabled install button beside a live "Check now", which is the
    // shape called out: `externally-managed` means the cloud pin
    // governs updates for this host, so leaving a check control behind keeps
    // offering the one action the host has just said leads nowhere.
    expect(
      await screen.findByTestId("host-overview-updates-degraded"),
    ).toBeTruthy();
    await waitFor(() => {
      expect(screen.queryByTestId("host-overview-update-check")).toBeNull();
    });
    expect(screen.queryByTestId("host-overview-version-picker")).toBeNull();
  });
});

describe("<HostSettingsPanel /> Overview OS service externally-managed outcome", () => {
  // The OUTCOME axis, distinct from `ok` + `state: "externally-managed"`: the
  // host refused to consult the CLI because an external supervisor owns its
  // service lifecycle, so there is no label or manifest line to show and both
  // verbs are withheld rather than offered-and-refused.
  it("withholds both service verbs and names the external supervisor", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.service.status": () =>
          Promise.resolve({ outcome: "externally-managed" as const }),
      },
    });
    // The service methods too: a host that has not negotiated them has no
    // service section at all, which would make every absence below vacuous.
    recordNegotiatedHostMethods("host-a", [
      ...ALL_OVERVIEW_METHODS,
      "host.service.status",
      "host.service.register",
      "host.service.deregister",
    ]);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    render(
      <QueryClientProvider
        client={
          new QueryClient({
            defaultOptions: { queries: { retry: false, gcTime: 0 } },
          })
        }
      >
        <RunnerHostProvider runnerHost={makeRunnerHost()}>
          <HostSettingsPanel />
        </RunnerHostProvider>
      </QueryClientProvider>,
    );

    await selectHostOverviewTab("installation");
    const description = await screen.findByTestId(
      "host-overview-service-description",
    );
    await waitFor(() => {
      expect(description.textContent).toContain(
        "managed by an external supervisor",
      );
    });
    expect(screen.queryByRole("button", { name: "Re-register" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Deregister" })).toBeNull();
    expect(screen.queryByTestId("host-overview-service-manifest")).toBeNull();
  });
});

describe("<HostSettingsPanel /> Overview doctor structured failure", () => {
  it("cli-unavailable renders the structured Doctor message, not an error toast", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.doctor": () =>
          Promise.resolve({ status: "cli-unavailable" as const }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    render(
      <QueryClientProvider
        client={
          new QueryClient({
            defaultOptions: { queries: { retry: false, gcTime: 0 } },
          })
        }
      >
        <RunnerHostProvider runnerHost={makeRunnerHost()}>
          <HostSettingsPanel />
        </RunnerHostProvider>
      </QueryClientProvider>,
    );

    await openHostOverviewMenu();
    fireEvent.click(screen.getByTestId("host-overview-run-doctor"));
    const message = await screen.findByTestId("host-doctor-message");
    expect(message.textContent).toContain("no Traycer CLI installed");
    expect(toast.error).not.toHaveBeenCalled();
  });
});

describe("<HostSettingsPanel /> Overview per-button capability degrade", () => {
  it("degrades ONLY host.restart when the manifest omits it, and does NOT degrade on a null tri-state", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
    });
    // Handshaked WITHOUT host.restart, but WITH host.doctor and everything else.
    recordNegotiatedHostMethods(
      "host-a",
      ALL_OVERVIEW_METHODS.filter((m) => m !== "host.restart"),
    );
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    render(
      <QueryClientProvider
        client={
          new QueryClient({
            defaultOptions: { queries: { retry: false, gcTime: 0 } },
          })
        }
      >
        <RunnerHostProvider runnerHost={makeRunnerHost()}>
          <HostSettingsPanel />
        </RunnerHostProvider>
      </QueryClientProvider>,
    );

    await openHostOverviewMenu();
    const restart = await screen.findByTestId("host-overview-restart");
    await waitFor(() => {
      expect(restart.getAttribute("data-degraded")).toBe("unsupported");
    });
    // `aria-disabled`, not the `disabled` ATTRIBUTE. These are Radix
    // `DropdownMenuItem`s — divs with `role="menuitem"` — so `hasAttribute
    // ("disabled")` is false for every one of them, enabled or not, and the
    // assertion it replaces could never have failed.
    expect(restart.getAttribute("aria-disabled")).toBe("true");

    const doctor = screen.getByTestId("host-overview-run-doctor");
    expect(doctor.getAttribute("data-degraded")).toBeNull();
    expect(doctor.getAttribute("aria-disabled")).not.toBe("true");
  });

  it("does NOT degrade any button when NO manifest has been recorded yet (null tri-state)", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
    });
    // No `recordNegotiatedHostMethods` call at all for this host id: "not
    // dialled yet", the tri-state's null — must never read as "absent".
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    render(
      <QueryClientProvider
        client={
          new QueryClient({
            defaultOptions: { queries: { retry: false, gcTime: 0 } },
          })
        }
      >
        <RunnerHostProvider runnerHost={makeRunnerHost()}>
          <HostSettingsPanel />
        </RunnerHostProvider>
      </QueryClientProvider>,
    );

    await openHostOverviewMenu();
    const restart = await screen.findByTestId("host-overview-restart");
    const doctor = screen.getByTestId("host-overview-run-doctor");
    expect(restart.getAttribute("data-degraded")).toBeNull();
    expect(restart.getAttribute("aria-disabled")).not.toBe("true");
    expect(doctor.getAttribute("data-degraded")).toBeNull();
    expect(doctor.getAttribute("aria-disabled")).not.toBe("true");
  });
});

describe("<HostSettingsPanel /> Overview permission demotion", () => {
  it("drops an active rename draft on editor-to-viewer demotion and does not reopen it when access returns", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-local",
      isLocalMachine: true,
      customName: "Studio",
      effectiveName: "Studio",
    });
    recordNegotiatedHostMethods("host-local", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    localHostIdMock.current = "host-local";
    scopeOverrides.current = scopeFromWithLocality("host-local", fixture, true);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const runnerHost = makeRunnerHostWithManagement(
      buildOverviewManagement({}),
    );
    const tree = (role: ConfigurationRole) => (
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <ConfigurationSourceContext.Provider value={teamConfigSource(role)}>
            <HostSettingsPanel />
          </ConfigurationSourceContext.Provider>
        </RunnerHostProvider>
      </QueryClientProvider>
    );

    const view = render(tree("editor"));
    await screen.findByText("Studio");
    fireEvent.click(screen.getByRole("button", { name: "Edit name" }));
    const input = await screen.findByTestId<HTMLInputElement>(
      "host-overview-name-input",
    );
    fireEvent.change(input, { target: { value: "Unsubmitted draft" } });

    view.rerender(tree("viewer"));
    await waitFor(() => {
      expect(screen.queryByTestId("host-overview-name-input")).toBeNull();
    });
    expect(fixture.identitySetCalls()).toBe(0);

    view.rerender(tree("editor"));
    expect(screen.queryByTestId("host-overview-name-input")).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "Edit name" }));
    expect(await screen.findByDisplayValue("Studio")).toBeTruthy();
    expect(fixture.identitySetCalls()).toBe(0);
  });

  it("closes an open cooperative restart confirm on editor -> viewer demotion and keeps Run diagnostics enabled", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-local",
      isLocalMachine: true,
    });
    recordNegotiatedHostMethods("host-local", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    localHostIdMock.current = "host-local";
    scopeOverrides.current = scopeFromWithLocality("host-local", fixture, true);
    const restartHostIfIdle = vi.fn(() =>
      Promise.resolve({ kind: "restarted" as const }),
    );
    const management = buildOverviewManagement({ restartHostIfIdle });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const runnerHost = makeRunnerHostWithManagement(management);
    const tree = (role: ConfigurationRole) => (
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <ConfigurationSourceContext.Provider value={teamConfigSource(role)}>
            <HostSettingsPanel />
          </ConfigurationSourceContext.Provider>
        </RunnerHostProvider>
      </QueryClientProvider>
    );

    const view = render(tree("editor"));
    await openHostOverviewMenu();
    fireEvent.click(await screen.findByTestId("host-overview-restart"));
    expect(
      await screen.findByRole("button", { name: "Restart host" }),
    ).toBeTruthy();

    view.rerender(tree("viewer"));
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Restart host" })).toBeNull();
    });
    expect(fixture.restartCalls()).toBe(0);
    expect(restartHostIfIdle).not.toHaveBeenCalled();

    // Viewer cannot restart from the header menu, but can still run Doctor.
    await openHostOverviewMenu();
    expect(
      screen.getByTestId("host-overview-restart").getAttribute("aria-disabled"),
    ).toBe("true");
    expect(
      screen
        .getByTestId("host-overview-run-doctor")
        .getAttribute("aria-disabled"),
    ).not.toBe("true");
  });

  it("closes an open bridge fallback restart confirm on editor -> viewer demotion without respawning", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-local",
      isLocalMachine: true,
    });
    recordNegotiatedHostMethods(
      "host-local",
      ALL_OVERVIEW_METHODS.filter((method) => method !== "host.restart"),
    );
    hostBindingMock.current = bindingWith(fixture.client);
    localHostIdMock.current = "host-local";
    scopeOverrides.current = scopeFromWithLocality("host-local", fixture, true);
    const restartHostIfIdle = vi.fn(() =>
      Promise.resolve({ kind: "restarted" as const }),
    );
    const management = buildOverviewManagement({ restartHostIfIdle });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const runnerHost = makeRunnerHostWithManagement(management);
    const tree = (role: ConfigurationRole) => (
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <ConfigurationSourceContext.Provider value={teamConfigSource(role)}>
            <HostSettingsPanel />
          </ConfigurationSourceContext.Provider>
        </RunnerHostProvider>
      </QueryClientProvider>
    );

    const view = render(tree("editor"));
    await openHostOverviewMenu();
    fireEvent.click(await screen.findByTestId("host-overview-restart"));
    expect(
      await screen.findByRole("button", { name: "Restart host" }),
    ).toBeTruthy();

    view.rerender(tree("viewer"));
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Restart host" })).toBeNull();
    });
    expect(fixture.restartCalls()).toBe(0);
    expect(restartHostIfIdle).not.toHaveBeenCalled();
  });

  it("closes an open busy Force-restart offer on editor -> viewer demotion without respawning", async () => {
    let restartCalls = 0;
    const fixture = buildOverviewHostFixture({
      hostId: "host-local",
      isLocalMachine: true,
      overrideHandlers: {
        "host.restart": () => {
          restartCalls += 1;
          return Promise.resolve({
            outcome: "busy" as const,
            verdict: {
              busySessionCount: 2,
              blockers: null,
              busyBreakdown: null,
            },
          });
        },
      },
    });
    recordNegotiatedHostMethods("host-local", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    localHostIdMock.current = "host-local";
    scopeOverrides.current = scopeFromWithLocality("host-local", fixture, true);
    const restartHostIfIdle = vi.fn(() =>
      Promise.resolve({ kind: "restarted" as const }),
    );
    const management = buildOverviewManagement({ restartHostIfIdle });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const runnerHost = makeRunnerHostWithManagement(management);
    const tree = (role: ConfigurationRole) => (
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <ConfigurationSourceContext.Provider value={teamConfigSource(role)}>
            <HostSettingsPanel />
          </ConfigurationSourceContext.Provider>
        </RunnerHostProvider>
      </QueryClientProvider>
    );

    const view = render(tree("editor"));
    await openHostOverviewMenu();
    fireEvent.click(await screen.findByTestId("host-overview-restart"));
    fireEvent.click(
      await screen.findByRole("button", { name: "Restart host" }),
    );
    expect(await screen.findByTestId("host-busy-force")).toBeTruthy();

    view.rerender(tree("viewer"));
    await waitFor(() => {
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    });
    expect(restartCalls).toBe(1);
    expect(restartHostIfIdle).not.toHaveBeenCalled();
  });

  it("keeps a pending restart settling on demotion and suppresses a late busy Force offer", async () => {
    let restartCalls = 0;
    const gate = Promise.withResolvers<{
      readonly outcome: "busy";
      readonly verdict: {
        readonly busySessionCount: number;
        readonly blockers: null;
        readonly busyBreakdown: null;
      };
    }>();
    const fixture = buildOverviewHostFixture({
      hostId: "host-local",
      isLocalMachine: true,
      overrideHandlers: {
        "host.restart": () => {
          restartCalls += 1;
          return gate.promise;
        },
      },
    });
    recordNegotiatedHostMethods("host-local", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    localHostIdMock.current = "host-local";
    scopeOverrides.current = scopeFromWithLocality("host-local", fixture, true);
    const restartHostIfIdle = vi.fn(() =>
      Promise.resolve({ kind: "restarted" as const }),
    );
    const management = buildOverviewManagement({ restartHostIfIdle });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const runnerHost = makeRunnerHostWithManagement(management);
    const tree = (role: ConfigurationRole) => (
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <ConfigurationSourceContext.Provider value={teamConfigSource(role)}>
            <HostSettingsPanel />
          </ConfigurationSourceContext.Provider>
        </RunnerHostProvider>
      </QueryClientProvider>
    );

    const view = render(tree("editor"));
    await openHostOverviewMenu();
    fireEvent.click(await screen.findByTestId("host-overview-restart"));
    fireEvent.click(
      await screen.findByRole("button", { name: "Restart host" }),
    );
    await waitFor(() => {
      expect(restartCalls).toBe(1);
    });

    // Demote while the cooperative restart is in flight: own dispatch stays pending.
    view.rerender(tree("viewer"));
    expect(screen.getByRole("button", { name: "Restart host" })).toBeTruthy();

    await act(async () => {
      gate.resolve({
        outcome: "busy",
        verdict: {
          busySessionCount: 1,
          blockers: null,
          busyBreakdown: null,
        },
      });
      await gate.promise;
    });

    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Restart host" })).toBeNull();
    });
    expect(screen.queryByTestId("host-busy-force")).toBeNull();
    const infoCalls = vi.mocked(toast.info).mock.calls;
    expect(infoCalls).toHaveLength(1);
    expect(infoCalls[0][0]).toBe("Host not restarted");
    const description = infoCalls[0][1]?.description;
    expect(typeof description).toBe("string");
    if (typeof description === "string") {
      expect(description).not.toContain("Force restart");
    }
    expect(restartCalls).toBe(1);
    expect(restartHostIfIdle).not.toHaveBeenCalled();
  });

  it.each(["rpc", "bridge"] as const)(
    "disables Doctor's %s restart action on editor -> viewer demotion and sends no new restart",
    async (route) => {
      const fixture = buildOverviewHostFixture({
        hostId: "host-local",
        isLocalMachine: true,
        overrideHandlers: {
          "host.doctor": () =>
            Promise.resolve({
              status: "ok" as const,
              triviallyGreenIssueCodes: [],
              issues: [
                {
                  code: "HOST_STALE",
                  severity: "warning" as const,
                  title: "Host needs restart",
                  message: "Restart this host to apply changes.",
                  fixAction: "host-restart" as const,
                  terminalCommand: null,
                  details: null,
                },
              ],
            }),
        },
      });
      recordNegotiatedHostMethods(
        "host-local",
        route === "rpc"
          ? ALL_OVERVIEW_METHODS
          : ALL_OVERVIEW_METHODS.filter((method) => method !== "host.restart"),
      );
      hostBindingMock.current = bindingWith(fixture.client);
      localHostIdMock.current = "host-local";
      scopeOverrides.current = scopeFromWithLocality(
        "host-local",
        fixture,
        true,
      );
      const restartHostIfIdle = vi.fn(() =>
        Promise.resolve({ kind: "restarted" as const }),
      );
      const management = buildOverviewManagement({ restartHostIfIdle });
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      const runnerHost = makeRunnerHostWithManagement(management);
      const tree = (role: ConfigurationRole) => (
        <QueryClientProvider client={queryClient}>
          <RunnerHostProvider runnerHost={runnerHost}>
            <ConfigurationSourceContext.Provider value={teamConfigSource(role)}>
              <HostSettingsPanel />
            </ConfigurationSourceContext.Provider>
          </RunnerHostProvider>
        </QueryClientProvider>
      );

      const view = render(tree("editor"));
      await openHostOverviewMenu();
      fireEvent.click(screen.getByTestId("host-overview-run-doctor"));
      const fixButton = await screen.findByTestId("host-doctor-fix-HOST_STALE");
      expect(fixButton.hasAttribute("disabled")).toBe(false);

      view.rerender(tree("viewer"));
      await waitFor(() => {
        expect(
          screen
            .getByTestId("host-doctor-fix-HOST_STALE")
            .hasAttribute("disabled"),
        ).toBe(true);
      });
      fireEvent.click(screen.getByTestId("host-doctor-fix-HOST_STALE"));
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(fixture.restartCalls()).toBe(0);
      expect(restartHostIfIdle).not.toHaveBeenCalled();
    },
  );

  it("closes an open bridge Doctor Free port and restart prompt and disables bridge repairs on editor -> viewer demotion", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-local",
      isLocalMachine: true,
    });
    hostBindingMock.current = bindingWith(fixture.client);
    localHostIdMock.current = "host-local";
    scopeOverrides.current = {
      host: hostScopeOptionFixture({
        hostId: "host-local",
        isLocalMachine: true,
        connectable: false,
      }),
      hostId: "host-local",
      status: "unreachable",
      client: null,
    };
    const runDoctor = vi.fn(() =>
      Promise.resolve<HostDoctorReport>({
        ranAt: "2026-12-19T12:00:00.000Z",
        issues: [
          {
            code: "PORT_CONFLICT",
            severity: "error" as const,
            title: "Port 4123 in use",
            message: "Another process is holding port 4123.",
            fixAction: "host-free-port-and-restart" as const,
            terminalCommand: null,
            details: {
              port: 4123,
              conflictingPid: 999,
              conflictingProcess: "node",
            },
          },
          {
            code: "HOST_DOWN",
            severity: "warning" as const,
            title: "Host not running",
            message: "Start the host to reconnect.",
            fixAction: "host-restart" as const,
            terminalCommand: null,
            details: null,
          },
        ],
      }),
    );
    const runDoctorRepairQueued = vi.fn(() =>
      Promise.resolve<QueuedDoctorRepairResult>({ kind: "applied" }),
    );
    const freePortAndRestart = vi.fn(
      (input: FreePortAndRestartInput & { readonly expectedHostId: string }) =>
        Promise.resolve<FreePortAndRestartResult>({
          kind: "applied",
          port: input.port,
          pid: input.pid,
          processName: input.processName,
        }),
    );
    const management = buildOverviewManagement({
      runDoctor,
      runDoctorRepairQueued,
      freePortAndRestart,
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const runnerHost = makeRunnerHostWithManagement(management);
    const tree = (role: ConfigurationRole) => (
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <ConfigurationSourceContext.Provider value={teamConfigSource(role)}>
            <HostSettingsPanel />
          </ConfigurationSourceContext.Provider>
        </RunnerHostProvider>
      </QueryClientProvider>
    );

    const view = render(tree("editor"));
    fireEvent.click(await screen.findByTestId("host-overview-recovery-doctor"));
    const freePortBtn = await screen.findByRole("button", {
      name: "Free port and restart",
    });
    expect(freePortBtn.hasAttribute("disabled")).toBe(false);
    fireEvent.click(freePortBtn);
    expect(
      await screen.findByTestId("confirm-destructive-dialog"),
    ).toBeTruthy();

    view.rerender(tree("viewer"));
    await waitFor(() => {
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    });
    const viewerFreePort = screen.getByRole("button", {
      name: "Free port and restart",
    });
    const viewerRestart = screen.getByRole("button", {
      name: "Restart host",
    });
    expect(viewerFreePort.hasAttribute("disabled")).toBe(true);
    expect(viewerRestart.hasAttribute("disabled")).toBe(true);
    fireEvent.click(viewerFreePort);
    fireEvent.click(viewerRestart);
    expect(freePortAndRestart).not.toHaveBeenCalled();
    expect(runDoctorRepairQueued).not.toHaveBeenCalled();
  });

  it("lets an already-dispatched bridge Doctor Free port and restart settle normally after editor -> viewer demotion", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-local",
      isLocalMachine: true,
    });
    hostBindingMock.current = bindingWith(fixture.client);
    localHostIdMock.current = "host-local";
    scopeOverrides.current = {
      host: hostScopeOptionFixture({
        hostId: "host-local",
        isLocalMachine: true,
        connectable: false,
      }),
      hostId: "host-local",
      status: "unreachable",
      client: null,
    };
    const gate = Promise.withResolvers<FreePortAndRestartResult>();
    const runDoctor = vi.fn(() =>
      Promise.resolve<HostDoctorReport>({
        ranAt: "2026-12-19T12:00:00.000Z",
        issues: [
          {
            code: "PORT_CONFLICT",
            severity: "error" as const,
            title: "Port 4123 in use",
            message: "Another process is holding port 4123.",
            fixAction: "host-free-port-and-restart" as const,
            terminalCommand: null,
            details: {
              port: 4123,
              conflictingPid: 999,
              conflictingProcess: "node",
            },
          },
        ],
      }),
    );
    const freePortAndRestart = vi.fn(
      (_input: FreePortAndRestartInput & { readonly expectedHostId: string }) =>
        gate.promise,
    );
    const management = buildOverviewManagement({
      runDoctor,
      freePortAndRestart,
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const runnerHost = makeRunnerHostWithManagement(management);
    const tree = (role: ConfigurationRole) => (
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <ConfigurationSourceContext.Provider value={teamConfigSource(role)}>
            <HostSettingsPanel />
          </ConfigurationSourceContext.Provider>
        </RunnerHostProvider>
      </QueryClientProvider>
    );

    const view = render(tree("editor"));
    fireEvent.click(await screen.findByTestId("host-overview-recovery-doctor"));
    fireEvent.click(
      await screen.findByRole("button", { name: "Free port and restart" }),
    );
    const confirmButton = await screen.findByTestId("confirm-action");
    fireEvent.click(confirmButton);
    await waitFor(() => {
      expect(freePortAndRestart).toHaveBeenCalledTimes(1);
    });

    // Demote while the free-port repair is in flight: dialog stays open until settlement.
    view.rerender(tree("viewer"));
    expect(screen.getByTestId("confirm-destructive-dialog")).toBeTruthy();

    await act(async () => {
      gate.resolve({
        kind: "applied",
        port: 4123,
        pid: 999,
        processName: "node",
      });
      await gate.promise;
    });
    await waitFor(() => {
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    });
    expect(toast.success).toHaveBeenCalledWith("Restarted with port freed");
    expect(freePortAndRestart).toHaveBeenCalledTimes(1);
  });
});
