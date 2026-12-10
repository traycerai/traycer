// The launch flash, from the two layers that produce it: the hook that reads
// whether discovery has answered, and the narrator that decides what to say
// about ∅ while it has not.
//
// The failure being pinned: on a shell with no local host - the phone, in
// practice - the authority publishes an empty lease list before anything has
// asked the registry, the narrator reads that as ∅, and "No host is available"
// (with Retry and Report issue) is on screen for the beat between the kernel
// attaching and the first listing landing. On every launch.
//
// The pure derivation lives in `window-narration.test.ts`; what these cases add
// is that the real hook supplies the real flag, and that a surface actually
// renders - or does not - because of it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { SelectionKernelSnapshot } from "@traycer-clients/shared/host-selection/selection-evidence-kernel";
import type { FleetRefreshOutcome } from "@traycer-clients/shared/platform/runner-host";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { HostDirectoryService } from "@/lib/host/host-directory-service";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { WindowHostModalHost } from "@/components/layout/dialogs/window-host-modal-host";
import {
  HostReadinessControllerContext,
  type DefaultHostReadinessPresentation,
  type HostReadinessController,
  type SurfaceReadiness,
} from "@/components/layout/host-readiness-controller-context";
import { useHostDiscoveryConcluded } from "@/hooks/host/use-host-discovery-concluded";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { setMobileApp } from "@/lib/mobile-app";
import { toast } from "sonner";
import { toastFromHostError } from "@/lib/host-error-toast";
import { hostOfFailedCall } from "@/lib/host/refused-host";
import {
  clearHostDoorState,
  useHostDoorStateStore,
} from "@/stores/host/host-door-state-store";
import { isDoorCoverDrawn } from "@/stores/host/drawn-door-cover-store";
import {
  fatalDoorRefusal,
  signInForUnaryTest,
  UNARY_DOOR_HOST_ID,
  unaryDoorHarness,
} from "@/lib/__tests__/fixtures/unary-door-harness";

const toastHarness = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), {
    error: toastHarness.error,
    success: vi.fn(),
  }),
}));

// Narration DETAIL, and mounting its query would put a host round-trip between
// these fixtures and the one thing they are about.
vi.mock("@/hooks/host/use-host-provisioning-progress", () => ({
  useHostProvisioningProgress: () => null,
}));

// The narrator's previous-account read resolves a requester for the window's
// host; one with no active host never reaches a ready state, so that read
// stays idle and these cases see only the discovery wait.
const NEVER_READY_HOST_CLIENT = vi.hoisted(() => ({
  createRequesterForHostId: () => ({
    getActiveHost: () => null,
    getActiveHostId: () => null,
    getRequestContextUserId: () => null,
  }),
}));

/**
 * The binding seam, in the shape the hooks under this tree narrow it to:
 * `binding?.directory`, and the never-ready `hostClient` above.
 *
 * Replacing `useHostBinding` rather than providing a real `HostRuntimeContext`
 * value is what keeps the fixture honest without a cast: a genuine binding
 * carries a messenger and a registry that nothing here touches, and asserting
 * one into existence would be a much larger surface to keep in step than the
 * few methods this actually needs. The hook under test still runs its
 * OWN logic - the subscribe, the re-read, the null-binding arm.
 */
const mocks = vi.hoisted(() => ({
  directory: null as {
    hasConcludedDiscovery(): boolean;
    hasFailedDiscovery(): boolean;
    getLocalHostId(): string | null;
    onChange(listener: () => void): { dispose: () => void };
  } | null,
}));

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostBinding: () =>
      mocks.directory === null
        ? null
        : { directory: mocks.directory, hostClient: NEVER_READY_HOST_CLIENT },
  };
});

const REMOTE_HOST_ID = "remote-host";

/**
 * The directory as this hook uses it: a concluded attempt, and the change
 * stream that announces one.
 *
 * Deliberately NOT the real `HostDirectoryService`. Standing one up needs a
 * fetcher, an auth era and a poll timer, none of which this hook can see - it
 * reads one predicate and one subscription - so a full service would test the
 * service's own commit rules a second time while telling us nothing new about
 * the hook. What the fake must keep honest is the ORDER: `hasConcludedDiscovery()`
 * is re-read on every emit, never cached from the first read. That a FAILED
 * fetch also counts as a conclusion is the service's own rule, pinned against
 * the real service in `host-directory-service.test.ts`.
 */
class FakeDirectory {
  private concluded = false;
  private failed = false;
  private readonly listeners = new Set<() => void>();

  hasConcludedDiscovery(): boolean {
    return this.concluded;
  }

  hasFailedDiscovery(): boolean {
    return this.failed;
  }

  /**
   * `useReactiveLocalHostId` reads the same binding from the same tree, so this
   * fake has to answer it too. Null is the truthful answer for the shell these
   * cases describe: a phone has no local machine.
   */
  getLocalHostId(): string | null {
    return null;
  }

  onChange(listener: () => void): { dispose: () => void } {
    this.listeners.add(listener);
    return {
      dispose: () => {
        this.listeners.delete(listener);
      },
    };
  }

  /**
   * An attempt FINISHED - a committed listing empty or not, or a failed fetch.
   * Both are conclusions, which is the flag's own definition.
   */
  settle(): void {
    this.concluded = true;
    this.failed = false;
    this.emit();
  }

  /**
   * A FAILED fetch: the question was put and did not come back. The registry's
   * contents stay unknown - `hasSettledFleet()` would still be false - but an
   * attempt has concluded, which is the only thing this hook reads. That rule
   * is the service's own and is pinned against the real service in
   * `host-directory-service.test.ts`; modelled here so the chain from a failed
   * conclusion to a rendered card can be exercised end to end.
   */
  concludeByFailedFetch(): void {
    this.concluded = true;
    this.failed = true;
    this.emit();
  }

  /** A `signed-out` outcome, or the foreign-identity drop: the answer is withdrawn. */
  withdraw(): void {
    this.concluded = false;
    this.failed = false;
    this.emit();
  }

  /**
   * An emit that changes NOTHING about settlement - the 60s poll landing on a
   * byte-identical fleet. The hook must survive it, and must not read it as an
   * answer.
   */
  emit(): void {
    for (const listener of Array.from(this.listeners)) listener();
  }
}

const EMPTY_PRESENTATION: DefaultHostReadinessPresentation = {
  targetKind: "remote",
  localBootIntent: false,
  localHostState: "unknown",
  stage: "loading",
  progress: null,
  lastProgress: null,
  provisioningError: null,
  ensureFailure: null,
  provisioning: false,
  removed: false,
  hostBusy: false,
  canManageHost: false,
  retryProvisioning: () => undefined,
  forceProvisioning: () => undefined,
  reinstall: () => undefined,
  configureShell: () => undefined,
  refreshDirectory: () => undefined,
  openSettings: () => undefined,
  compatibility: {
    status: "compatible",
    degraded: false,
    unreachable: false,
    hostStatus: null,
  },
};

/**
 * A LAUNCH: the gate is blocking on a narrator-owned kind, so it draws no card
 * of its own and the words are the narrator's. Modelling this as `ready` would
 * put these cases against the post-latch dialog instead of the launch card.
 */
const GATE_BLOCKING: SurfaceReadiness = { kind: "loading-host" };

const LAUNCH_CONTROLLER: HostReadinessController = {
  readinessFor: () => GATE_BLOCKING,
  defaultHostPresentation: EMPTY_PRESENTATION,
  hasBeenDefaultHostReady: false,
  startPageAwaitingHost: false,
};

const READY_CONTROLLER: HostReadinessController = {
  readinessFor: () => ({ kind: "ready" }),
  defaultHostPresentation: EMPTY_PRESENTATION,
  hasBeenDefaultHostReady: true,
  startPageAwaitingHost: false,
};

function applySnapshot(overrides: Partial<SelectionKernelSnapshot>): void {
  const snapshot: SelectionKernelSnapshot = {
    attached: true,
    preferredHostId: null,
    targetHostId: null,
    effectiveHostId: null,
    servingPeer: null,
    noPeerPresentation: null,
    leases: [],
    selectionRevision: 1,
    ...overrides,
  };
  act(() => {
    useSelectionAuthorityStore.getState().applyKernelSnapshot(snapshot);
  });
}

function makeShell(): MockRunnerHost {
  return new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "http://localhost:5005",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    // The phone: nothing local to be "starting", which is what sends ∅ down
    // the `no-usable-host` arm instead of the cold-start grace, and therefore
    // what made the unanswered launch narrate a failure.
    hasLocalHost: false,
    traycerCli: null,
  });
}

function renderNarrator(
  runnerHost: MockRunnerHost,
  refreshDirectory: () => void,
  base: HostReadinessController,
): void {
  const controller: HostReadinessController = {
    ...base,
    defaultHostPresentation: {
      ...base.defaultHostPresentation,
      refreshDirectory,
    },
  };
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <HostReadinessControllerContext.Provider value={controller}>
          <WindowHostModalHost bypassed={false} />
        </HostReadinessControllerContext.Provider>
      </RunnerHostProvider>
    </QueryClientProvider>,
  );
}

function narratorSurface(): HTMLElement | null {
  return (
    screen.queryByTestId("window-host-modal") ??
    screen.queryByTestId("window-host-startup-card")
  );
}

beforeEach(() => {
  mocks.directory = new FakeDirectory();
  setMobileApp(true);
  useAuthStore.setState({ status: "signed-in" });
  clearHostDoorState(UNARY_DOOR_HOST_ID);
  clearHostDoorState("window-host-a");
  clearHostDoorState("window-host-b");
  vi.mocked(toast.error).mockClear();
});

afterEach(() => {
  cleanup();
  mocks.directory = null;
  useSelectionAuthorityStore.getState().reset();
  useAuthStore.setState({ status: "signed-out" });
  setMobileApp(false);
  clearHostDoorState(UNARY_DOOR_HOST_ID);
  clearHostDoorState("window-host-a");
  clearHostDoorState("window-host-b");
  vi.mocked(toast.error).mockClear();
});

/** The fixture's own directory, as the hook under test will see it. */
function directoryUnderTest(): FakeDirectory {
  const directory = mocks.directory;
  if (!(directory instanceof FakeDirectory)) {
    throw new Error("the fixture's directory was not installed");
  }
  return directory;
}

describe("useHostDiscoveryConcluded", () => {
  it("is false with no binding - an absent directory is not an answer", () => {
    mocks.directory = null;
    const { result } = renderHook(() => useHostDiscoveryConcluded());
    expect(result.current).toBe(false);
  });

  it("re-reads the flag on every directory emit, not once at subscribe time", async () => {
    const directory = directoryUnderTest();
    const { result } = renderHook(() => useHostDiscoveryConcluded());
    expect(result.current).toBe(false);

    // An emit that changes nothing about settlement - the poll tick. Reading
    // the flag here is what a rows-keyed derivation would skip.
    act(() => {
      directory.emit();
    });
    expect(result.current).toBe(false);

    act(() => {
      directory.settle();
    });
    await waitFor(() => {
      expect(result.current).toBe(true);
    });

    // WITHDRAWN, which is the half that makes this not a latch: a `signed-out`
    // outcome un-observes the listing, and the wait has to re-arm with it.
    act(() => {
      directory.withdraw();
    });
    await waitFor(() => {
      expect(result.current).toBe(false);
    });
  });
});

describe("the narrator across the launch, on a shell with no local host", () => {
  it("says nothing about ∅ until discovery answers, then narrates it unchanged", async () => {
    const directory = directoryUnderTest();
    // The launch frame: the kernel has attached, and its lease list is empty
    // because nothing has asked the registry yet.
    applySnapshot({ attached: true, effectiveHostId: null, leases: [] });
    renderNarrator(makeShell(), () => undefined, LAUNCH_CONTROLLER);

    // THE FIX: no failure card over an unanswered fleet.
    await waitFor(() => {
      expect(narratorSurface()).toBeNull();
    });

    // THE CONTROL, and the discriminating half of the pair: the same ∅, the
    // same empty lease list, differing only in that the registry has now
    // answered - and the verdict is today's, unchanged.
    act(() => {
      directory.settle();
    });
    await waitFor(() => {
      expect(screen.getByTestId("window-host-startup-card")).toBeTruthy();
    });
    expect(screen.getByText("No host is available")).toBeTruthy();
  });

  it("a FAILED fetch carries all the way to the card as a host list that could not be loaded, with Retry", async () => {
    // THE WIRING, end to end, which no other case covers. The service's rule
    // (a failed fetch concludes), the hook's re-read on emit, and the arm's
    // reading of that flag each have their own test - but a green chain can
    // still be wired wrong between two green links, so this drives one
    // unreachable-registry launch from the directory through to the rendered
    // surface.
    //
    // It is also the case the whole `concluded`-vs-`settled` distinction exists
    // for: gated on a DELIVERED listing, an unreachable registry would leave
    // this card off screen for the entire outage, and the user with no Retry.
    const directory = directoryUnderTest();
    applySnapshot({ attached: true, effectiveHostId: null, leases: [] });
    renderNarrator(makeShell(), () => undefined, LAUNCH_CONTROLLER);

    await waitFor(() => {
      expect(narratorSurface()).toBeNull();
    });

    act(() => {
      directory.concludeByFailedFetch();
    });

    await waitFor(() => {
      expect(screen.getByTestId("window-host-startup-card")).toBeTruthy();
    });
    expect(screen.getByText("Couldn't load your hosts")).toBeTruthy();
    expect(screen.queryByText("No host is available")).toBeNull();
    // The RECOVERY, not just the words: a failed read owes the user an
    // action, and re-reading the registry is it.
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("does not wait once the authority has named a host, whatever the directory has said", async () => {
    // The fleet answered the AUTHORITY first (on the phone the two are separate
    // reads). A window that has been given a host is not waiting for anything,
    // so the cold-start story is the narrator's to tell.
    applySnapshot({
      attached: true,
      effectiveHostId: REMOTE_HOST_ID,
      targetHostId: REMOTE_HOST_ID,
      leases: [
        {
          hostId: REMOTE_HOST_ID,
          status: "connecting",
          dead: null,
        },
      ],
    });
    renderNarrator(makeShell(), () => undefined, LAUNCH_CONTROLLER);

    await waitFor(() => {
      expect(screen.getByTestId("window-host-startup-card")).toBeTruthy();
    });
    expect(screen.queryByText("No host is available")).toBeNull();
  });
});

describe("door toasts follow the cover this window actually draws", () => {
  const hostA = "window-host-a";
  const hostB = "window-host-b";
  const failureLine = "Couldn't update this task.";

  it("shows B's refusal while this window is served by A", async () => {
    signInForUnaryTest();
    applySnapshot({
      effectiveHostId: hostA,
      targetHostId: hostA,
      leases: [{ hostId: hostA, status: "ready", dead: null }],
    });
    renderNarrator(makeShell(), () => undefined, READY_CONTROLLER);
    await waitFor(() => expect(narratorSurface()).toBeNull());

    const harness = await unaryDoorHarness({
      hostId: hostB,
      refusals: [
        fatalDoorRefusal("UNAUTHORIZED", "not_admitted"),
        fatalDoorRefusal("UNAUTHORIZED", "not_admitted"),
      ],
    });
    const error = await harness.call();

    expect(hostOfFailedCall(error)).toBe(hostB);
    expect(useHostDoorStateStore.getState().byHost.get(hostB)).toMatchObject({
      kind: "not-admitted",
    });
    expect(isDoorCoverDrawn(hostB)).toBe(false);
    toastFromHostError(error, failureLine);
    expect(toast.error).toHaveBeenCalledWith(failureLine, {
      id: "host-error:UNAUTHORIZED:UNAUTHORIZED",
      cancel: null,
    });
  });

  it.each(["ready", "degraded"] as const)(
    "keeps A's refusal quiet while its served lease is %s: not being admitted covers even then",
    async (status) => {
      signInForUnaryTest();
      applySnapshot({
        effectiveHostId: hostA,
        targetHostId: hostA,
        leases: [{ hostId: hostA, status, dead: null }],
      });
      renderNarrator(makeShell(), () => undefined, READY_CONTROLLER);
      await waitFor(() => expect(narratorSurface()).toBeNull());

      const harness = await unaryDoorHarness({
        hostId: hostA,
        refusals: [
          fatalDoorRefusal("UNAUTHORIZED", "not_admitted"),
          fatalDoorRefusal("UNAUTHORIZED", "not_admitted"),
        ],
      });
      const error = await harness.call();

      await waitFor(() => {
        expect(narratorSurface()?.getAttribute("data-variant")).toBe(
          "not-admitted",
        );
        expect(isDoorCoverDrawn(hostA)).toBe(true);
      });
      expect(hostOfFailedCall(error)).toBe(hostA);
      toastFromHostError(error, failureLine);
      expect(toast.error).not.toHaveBeenCalled();
    },
  );

  it("keeps A's refusal quiet while its blocking cover is on screen", async () => {
    signInForUnaryTest();
    applySnapshot({ effectiveHostId: hostA, targetHostId: hostA, leases: [] });
    renderNarrator(makeShell(), () => undefined, READY_CONTROLLER);

    const harness = await unaryDoorHarness({
      hostId: hostA,
      refusals: [
        fatalDoorRefusal("UNAUTHORIZED", "not_admitted"),
        fatalDoorRefusal("UNAUTHORIZED", "not_admitted"),
      ],
    });
    const error = await harness.call();

    await waitFor(() => {
      const card = screen.getByTestId("window-host-startup-card");
      expect(card.getAttribute("data-cause")).toBe("door-state");
      expect(card.getAttribute("data-variant")).toBe("not-admitted");
      expect(isDoorCoverDrawn(hostA)).toBe(true);
    });
    expect(hostOfFailedCall(error)).toBe(hostA);
    expect(useHostDoorStateStore.getState().byHost.get(hostA)).toMatchObject({
      kind: "not-admitted",
    });
    toastFromHostError(error, failureLine);
    expect(toast.error).not.toHaveBeenCalled();
  });
});

/**
 * The same narrator over a REAL `HostDirectoryService`, whose registry read
 * succeeds and names a host while the fleet read the listing triggers does not.
 * The authority holds no lease (∅) because that fleet never reached it.
 */
describe("the narrator when the fleet refresh a listing triggers is unavailable", () => {
  const listedHost: HostDirectoryEntry = {
    hostId: "listed-host-id",
    label: "Listed Host",
    kind: "remote",
    websocketUrl: "wss://relay.traycer.invalid/attach",
    version: "0.0.0-mock",
    transportDialability: "dialable",
  };

  const directories: HostDirectoryService[] = [];

  afterEach(() => {
    for (const directory of directories.splice(0)) directory.dispose();
  });

  async function startedDirectory(
    runnerHost: MockRunnerHost,
  ): Promise<HostDirectoryService> {
    const directory = new HostDirectoryService({
      onRegistryPollTick: null,
      authContextId: null,
      credentialGeneration: null,
      runnerHost,
      localHostIdSeeder: null,
      remoteFetcher: () =>
        Promise.resolve({ kind: "hosts", entries: [listedHost] }),
    });
    directories.push(directory);
    await directory.startSeeded();
    mocks.directory = directory;
    return directory;
  }

  it("narrates a host list that could not be loaded, not an offline fleet", async () => {
    const shell = makeShell();
    vi.spyOn(shell, "refreshHostFleet").mockResolvedValue({
      kind: "unavailable",
    });
    const directory = await startedDirectory(shell);
    applySnapshot({ attached: true, effectiveHostId: null, leases: [] });
    renderNarrator(shell, () => undefined, LAUNCH_CONTROLLER);

    await act(async () => {
      await directory.refresh();
    });

    await waitFor(() => {
      expect(screen.getByText("Couldn't load your hosts")).toBeTruthy();
    });
    expect(screen.queryByText("No host is available")).toBeNull();
  });

  it("Retry re-requests the fleet, and the failure card goes once it publishes", async () => {
    const shell = makeShell();
    const outcomes: FleetRefreshOutcome[] = [];
    const refreshHostFleet = vi
      .spyOn(shell, "refreshHostFleet")
      .mockImplementation(() => {
        if (outcomes.length === 0) {
          outcomes.push({ kind: "unavailable" });
          return Promise.resolve({ kind: "unavailable" });
        }
        // The published fleet reaches the authority, which now has a lease.
        applySnapshot({
          attached: true,
          effectiveHostId: listedHost.hostId,
          targetHostId: listedHost.hostId,
          leases: [{ hostId: listedHost.hostId, status: "ready", dead: null }],
        });
        return Promise.resolve({ kind: "published" });
      });
    const directory = await startedDirectory(shell);
    applySnapshot({ attached: true, effectiveHostId: null, leases: [] });
    renderNarrator(
      shell,
      () => {
        void directory.refresh();
      },
      LAUNCH_CONTROLLER,
    );

    await act(async () => {
      await directory.refresh();
    });
    await waitFor(() => {
      expect(screen.getByText("Couldn't load your hosts")).toBeTruthy();
    });
    expect(refreshHostFleet).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() => {
      expect(refreshHostFleet).toHaveBeenCalledTimes(2);
    });
    await waitFor(() => {
      expect(directory.hasFailedDiscovery()).toBe(false);
    });
    await waitFor(() => {
      expect(screen.queryByText("Couldn't load your hosts")).toBeNull();
    });
    expect(narratorSurface()).toBeNull();
  });
});
