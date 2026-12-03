/**
 * The "Host update needed" toast: a task has a document on the revision chain,
 * the window is on the server pool, and the person's computer runs a version
 * whose document stream is too old for it. The toast says so once, with the
 * card's own words, and its button opens that computer's update page.
 *
 * The task's shell is the real `EpicShell`, over the real controller, registry,
 * stores and workers; only the servers' frames are scripted
 * (`test-support/successor-body-rig.ts`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { EpicShell } from "@/components/epic-canvas/epic-shell";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { EpicSessionProvider } from "@/providers/epic-session-provider";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { __resetEpicSessionControllerForTests } from "@/lib/registries/epic-session-controller";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import {
  defaultTestEpicSessionEnvironment,
  installTestEpicSessionEnvironment,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import { assertTestFixture } from "@/lib/registries/test-support/epic-session-pool-test-support";
import {
  bodyDoc,
  COMPUTER_HOST_ID,
  openProofScenario,
  type ProofHost,
  type ProofScenario,
} from "@/lib/registries/test-support/successor-body-rig";
import { __resetEpicParkingForTests } from "@/lib/epics/epic-parking";
import { resetFakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityPlaneAnsweringForTests,
} from "@/stores/agent-activity-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";
import { setDesktopEpicOwnershipBridge } from "@/lib/windows/desktop-epic-ownership";

const SEED = "published words";
const TOAST_TITLE = "Host update needed";
const TOAST_BUTTON = "Update now";
const OLD_VERSION = "1.5.4";
const NEWER_OLD_VERSION = "1.5.5";

const seams = vi.hoisted(() => ({
  rows: new Map<string, unknown>(),
  rowListeners: new Set<() => void>(),
  carriedHostIds: [] as string[],
  openedSettings: [] as unknown[],
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => () => Promise.resolve(),
}));

const hostClient = vi.hoisted(() => ({
  createRequesterForHostId: (_hostId: string | null) => hostClient,
  getActiveHostId: () => "host-test",
  getActiveHost: () => null,
  getRequestContextUserId: (): string | null => "synthetic-user",
  getRequestContext: () => null,
  onChange: () => () => undefined,
  onBearerRotated: (_listener: () => void) => () => undefined,
  onCloudVerdictChanged: (_listener: () => void) => () => undefined,
  notifyHostAvailabilityRecovered: (_hostId: string, _kind: string) =>
    undefined,
  request: () => Promise.resolve({ tasks: [], hasMore: false }),
}));

const directory = vi.hoisted(() => ({
  findById: (hostId: string): unknown => seams.rows.get(hostId) ?? null,
  getLocalEntry: (): null => null,
  onChange: (listener: () => void) => {
    seams.rowListeners.add(listener);
    return {
      dispose: () => {
        seams.rowListeners.delete(listener);
      },
    };
  },
  hasConcludedDiscovery: () => true,
  hasFailedDiscovery: () => false,
  getLocalHostId: (): string | null => null,
}));

vi.mock("@/lib/host", () => ({
  useHostClient: () => hostClient,
  useHostRuntimeClient: () => hostClient,
  useOptionalHostClient: () => hostClient,
  useHostBinding: () => ({ hostClient, directory }),
  useHostDirectory: () => directory,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" }),
  }),
}));

vi.mock(
  "@/components/settings/host-scope/carry-viewed-host-into-settings",
  () => ({
    carryViewedHostIntoSettingsScope: (hostId: string) => {
      seams.carriedHostIds.push(hostId);
    },
  }),
);
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({
    openSettings: (target: unknown) => {
      seams.openedSettings.push(target);
    },
  }),
}));

vi.mock("@/components/epic-canvas/chat-stream-prewarm", () => ({
  ChatStreamPrewarm: () => null,
}));
vi.mock("@/hooks/epic/use-epic-title-mutation", () => ({
  useEpicUpdateTitle: () => ({
    mutate: vi.fn(),
    mutateAsync: vi.fn(),
    isPending: false,
    isError: false,
    error: null,
    reset: vi.fn(),
    data: undefined,
    variables: undefined,
  }),
}));
vi.mock("@/components/epic-canvas/panels/epic-connection-toasts", () => ({
  EpicConnectionToasts: () => null,
}));
vi.mock("@/components/epic-canvas/panels/epic-connection-pill", () => ({
  EpicConnectionPill: () => null,
}));
vi.mock("@/hooks/agent/use-agent-activity-presence-degraded", () => ({
  useAgentActivityPresenceDegraded: () => null,
}));
vi.mock("@/components/epic-canvas/canvas/tile-canvas", () => ({
  TileCanvas: () => <div data-testid="tile-canvas-stub" />,
}));
vi.mock("@/providers/resources-stream-mount", () => ({
  EpicResourcesFallbackMount: () => null,
}));
vi.mock("@/providers/use-runner-host", async () => {
  const { MockRunnerHost } =
    await import("@traycer-clients/shared/host-client/mock/mock-runner-host");
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "http://localhost:5005",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: null,
  });
  return {
    useRunnerHost: () => runnerHost,
    useRunnerHostOrNull: () => runnerHost,
  };
});

function remoteRow(
  hostId: string,
  appVersion: string | null,
): RemoteHostDirectoryEntry {
  return {
    hostId,
    label: hostId,
    kind: "remote",
    websocketUrl: "wss://relay.test/attach",
    version: "1.0.0",
    transportDialability: "dialable",
    publicKey: `pubkey-${hostId}`,
    owner: null,
    relayFuseGrace: false,
    sandbox: null,
    remoteStatus: {
      connectivity: "connectable",
      viewerReachability: "ok",
      clientCloud: "ok",
      updateState: "current",
      appVersion,
      lastSeenAt: null,
    },
  };
}

/** The computer's entry in the host directory now says `appVersion`. */
function publishRow(hostId: string, appVersion: string | null): void {
  seams.rows.set(hostId, remoteRow(hostId, appVersion));
  act(() => {
    for (const listener of [...seams.rowListeners]) listener();
  });
}

const POOL: ProofHost = { hostId: POOL_HOST_ID, minor: 5 };
const OLD_COMPUTER: ProofHost = { hostId: COMPUTER_HOST_ID, minor: 1 };
const NEW_COMPUTER: ProofHost = { hostId: COMPUTER_HOST_ID, minor: 5 };

describe("the Host update needed toast for a computer too old for a document on the chain", () => {
  let previousWorkerFactory: (() => RuntimeWorkerLike) | null = null;
  let ordinal = 0;

  beforeEach(() => {
    window.localStorage.clear();
    seams.rows.clear();
    seams.rowListeners.clear();
    seams.carriedHostIds.length = 0;
    seams.openedSettings.length = 0;
    __resetEpicSessionControllerForTests();
    __getOpenEpicRegistryForTests().disposeAll();
    __resetEpicParkingForTests();
    __setAgentActivityPlaneAnsweringForTests();
    resetFakeDurableStreamTransports();
    installTestEpicSessionEnvironment(defaultTestEpicSessionEnvironment());
    previousWorkerFactory = getEpicRuntimeWorkerFactoryOverride();
  });

  afterEach(() => {
    toast.dismiss();
    cleanup();
    __getOpenEpicRegistryForTests().disposeAll();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    __resetEpicParkingForTests();
    __resetAgentActivityStoreForTests();
    useSelectionAuthorityStore.getState().reset();
    __setEpicRuntimeWorkerFactoryForTests(previousWorkerFactory);
    setDesktopEpicOwnershipBridge(null);
    useAuthStore.setState({
      status: "signed-out",
      profile: null,
      contextMetadata: null,
    });
    vi.restoreAllMocks();
  });

  interface Window {
    readonly scenario: ProofScenario;
    readonly name: string;
    /** The tab is looked at from now on. */
    readonly lookAtIt: () => void;
  }

  /**
   * A task that was opened on the computer, and is on the pool now with a
   * document on the chain; `later` are the computers it meets after that, the
   * first of them the one it began on. Its shell is shown.
   */
  async function openWindow(
    label: string,
    options: {
      readonly later: readonly ProofHost[];
      readonly active: boolean;
      readonly poolSeedPosition: number | undefined;
    },
  ): Promise<Window> {
    ordinal += 1;
    const name = `${label}-${String(ordinal)}`;
    const original = options.later.at(0);
    assertTestFixture(original, "expected the computer the task began on");
    const scenario = await openProofScenario({
      name,
      hosts: [original, POOL, ...options.later],
      seed: [SEED],
      seedPosition: undefined,
      openedByApp: new Map(),
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const tree = (active: boolean) => (
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <EpicSessionProvider epicId={`epic-${name}`} tabId={`tab-${name}`}>
            <EpicShell
              epicId={`epic-${name}`}
              tabId={`tab-${name}`}
              active={active}
            />
          </EpicSessionProvider>
          <Toaster />
        </TooltipProvider>
      </QueryClientProvider>
    );
    const view = render(tree(options.active));
    await scenario.settle();
    // The computer goes away and the pool serves the document, now on the chain.
    await scenario.moveToNext({
      seed: bodyDoc(scenario.artifactId, [SEED], 7001),
      seedPosition: options.poolSeedPosition,
    });
    await scenario.settle();
    expect(scenario.shownBy(), "the pool serves").toBe(POOL_HOST_ID);
    return {
      scenario,
      name,
      lookAtIt: () => {
        view.rerender(tree(true));
      },
    };
  }

  let seedClient = 7100;
  /** The computer's session opens with a copy of its own. */
  const computerSeed = (window: Window) =>
    bodyDoc(window.scenario.artifactId, ["old room words"], (seedClient += 1));

  /** The window returns to the computer by itself. */
  async function returns(window: Window): Promise<void> {
    await window.scenario.moveToNext({
      seed: computerSeed(window),
      seedPosition: undefined,
    });
    await window.scenario.settle();
  }

  /** The person asks for the computer. */
  async function asksForComputer(window: Window): Promise<void> {
    await window.scenario.moveToNext({
      seed: computerSeed(window),
      seedPosition: undefined,
      explicit: true,
    });
    await window.scenario.settle();
  }

  const toasts = (): HTMLElement[] => screen.queryAllByText(TOAST_TITLE);

  /** The person dismisses what is shown. */
  async function dismissToasts(): Promise<void> {
    act(() => {
      toast.dismiss();
    });
    await waitFor(() => expect(toasts()).toHaveLength(0));
  }

  async function expectOneToast(): Promise<HTMLElement> {
    const title = await screen.findByText(TOAST_TITLE);
    expect(toasts()).toHaveLength(1);
    return title;
  }

  /** What `Update now` of the toast opens. */
  function expectButtonOpensUpdates(title: HTMLElement): void {
    const surface = title.closest("[data-sonner-toast]");
    expect(surface).not.toBeNull();
    if (surface === null || !(surface instanceof HTMLElement)) return;
    fireEvent.click(within(surface).getByRole("button", { name: TOAST_BUTTON }));
    expect(seams.carriedHostIds).toEqual([COMPUTER_HOST_ID]);
    expect(seams.openedSettings).toEqual([
      {
        section: "host",
        resetToGeneral: false,
        tab: "updates",
        draft: null,
        hostId: null,
      },
    ]);
  }

  describe("yes", () => {
    it("the automatic return is kept on the pool by a computer too old for the document: one toast, and its button opens Settings, Host, Updates for that computer", async () => {
      publishRow(COMPUTER_HOST_ID, OLD_VERSION);
      const window = await openWindow("auto", {
        later: [OLD_COMPUTER],
        active: true,
        poolSeedPosition: 10,
      });

      await returns(window);

      expect(window.scenario.shownBy(), "the window stays").toBe(POOL_HOST_ID);
      expectButtonOpensUpdates(await expectOneToast());
    });

    it("a move the person asked for is kept on the pool by the same computer: the window is on the pool's document and the toast shows", async () => {
      publishRow(COMPUTER_HOST_ID, OLD_VERSION);
      const window = await openWindow("asked", {
        later: [OLD_COMPUTER],
        active: true,
        poolSeedPosition: 10,
      });

      await asksForComputer(window);

      expect(window.scenario.shownBy()).toBe(POOL_HOST_ID);
      expect(window.scenario.shown()).toEqual([SEED]);
      expectButtonOpensUpdates(await expectOneToast());
    });

    it("a document on the chain that is not open counts too", async () => {
      publishRow(COMPUTER_HOST_ID, OLD_VERSION);
      const window = await openWindow("closed", {
        later: [OLD_COMPUTER],
        active: true,
        poolSeedPosition: 10,
      });
      window.scenario.closeTile();
      await window.scenario.settle();

      await returns(window);

      await expectOneToast();
    });
  });

  describe("once", () => {
    it("the computer drops and returns five times: one toast", async () => {
      publishRow(COMPUTER_HOST_ID, OLD_VERSION);
      const window = await openWindow("five", {
        later: Array.from({ length: 5 }, () => OLD_COMPUTER),
        active: true,
        poolSeedPosition: 10,
      });
      await returns(window);
      await expectOneToast();
      await dismissToasts();

      for (let again = 0; again < 4; again += 1) {
        await returns(window);
      }

      expect(toasts(), "the person was told once").toHaveLength(0);
    });

    it("the person asks twice: one toast", async () => {
      publishRow(COMPUTER_HOST_ID, OLD_VERSION);
      const window = await openWindow("twice", {
        later: [OLD_COMPUTER, OLD_COMPUTER],
        active: true,
        poolSeedPosition: 10,
      });
      await asksForComputer(window);
      await expectOneToast();
      await dismissToasts();

      await asksForComputer(window);

      expect(toasts()).toHaveLength(0);
    });

    it("the computer's version changes and is still too old: one more toast", async () => {
      publishRow(COMPUTER_HOST_ID, OLD_VERSION);
      const window = await openWindow("version", {
        later: [OLD_COMPUTER, OLD_COMPUTER],
        active: true,
        poolSeedPosition: 10,
      });
      await returns(window);
      await expectOneToast();
      await dismissToasts();

      publishRow(COMPUTER_HOST_ID, NEWER_OLD_VERSION);
      await returns(window);

      await expectOneToast();
    });

    it("a computer whose entry has no version: one toast", async () => {
      publishRow(COMPUTER_HOST_ID, null);
      const window = await openWindow("unversioned", {
        later: [OLD_COMPUTER, OLD_COMPUTER],
        active: true,
        poolSeedPosition: 10,
      });
      await returns(window);
      await expectOneToast();
      await dismissToasts();

      await returns(window);

      expect(toasts()).toHaveLength(0);
    });

    it("the entry gets a new version while the computer is disconnected, and it comes back with a stream that is new enough: no second toast", async () => {
      publishRow(COMPUTER_HOST_ID, OLD_VERSION);
      const window = await openWindow("updated-away", {
        later: [OLD_COMPUTER, NEW_COMPUTER],
        active: true,
        poolSeedPosition: 10,
      });
      await returns(window);
      await expectOneToast();
      await dismissToasts();

      publishRow(COMPUTER_HOST_ID, "2.0.0");
      await returns(window);

      expect(window.scenario.shownBy(), "the window moved").toBe(
        COMPUTER_HOST_ID,
      );
      expect(toasts()).toHaveLength(0);
    });

    it("a task in a tab that is not looked at shows nothing until it is looked at", async () => {
      publishRow(COMPUTER_HOST_ID, OLD_VERSION);
      const window = await openWindow("unseen", {
        later: [OLD_COMPUTER],
        active: false,
        poolSeedPosition: 10,
      });

      await returns(window);

      expect(window.scenario.shownBy()).toBe(POOL_HOST_ID);
      expect(toasts(), "not looked at").toHaveLength(0);

      window.lookAtIt();
      await expectOneToast();
    });
  });

  describe("guards: no toast", () => {
    it("a task with only room documents: the old computer takes the window as before", async () => {
      publishRow(COMPUTER_HOST_ID, OLD_VERSION);
      const window = await openWindow("room-only", {
        later: [OLD_COMPUTER],
        active: true,
        poolSeedPosition: undefined,
      });

      await returns(window);

      expect(window.scenario.shownBy()).toBe(COMPUTER_HOST_ID);
      expect(toasts()).toHaveLength(0);
    });

    it("a computer that is new enough: the window moves", async () => {
      publishRow(COMPUTER_HOST_ID, "2.0.0");
      const window = await openWindow("new-enough", {
        later: [NEW_COMPUTER],
        active: true,
        poolSeedPosition: 10,
      });

      await returns(window);

      expect(window.scenario.shownBy()).toBe(COMPUTER_HOST_ID);
      expect(toasts()).toHaveLength(0);
    });

    it.each([
      { title: "automatic", explicit: false },
      { title: "asked for", explicit: true },
    ])(
      "a move that is only waiting for the pool's answer ($title): no toast",
      async ({ explicit }) => {
        publishRow(COMPUTER_HOST_ID, "2.0.0");
        const window = await openWindow(`waiting-${String(explicit)}`, {
          later: [NEW_COMPUTER],
          active: true,
          poolSeedPosition: 10,
        });
        window.scenario.first.answers = false;
        window.scenario.type("vb");
        await window.scenario.settle();

        if (explicit) await asksForComputer(window);
        else await returns(window);

        expect(window.scenario.shownBy(), "still waiting").toBe(POOL_HOST_ID);
        expect(toasts()).toHaveLength(0);
      },
    );

    it("the pool stops serving, so the window has to move to the old computer: no toast", async () => {
      publishRow(COMPUTER_HOST_ID, OLD_VERSION);
      const window = await openWindow("pool-stops", {
        later: [OLD_COMPUTER],
        active: true,
        poolSeedPosition: 10,
      });
      window.scenario.lose(window.scenario.first);
      window.scenario.fail(window.scenario.first);
      await window.scenario.settle();

      await returns(window);

      expect(window.scenario.shownBy()).toBe(COMPUTER_HOST_ID);
      expect(toasts()).toHaveLength(0);
    });
  });
});
