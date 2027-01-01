/**
 * `SideStripFoot`: the account row's name, host line (just the host
 * label - no running-agent count), health dot and its delayed-messages note,
 * collapsed avatar-only state,
 * and the signed-out fallback. Mounted through the real `SideTabStrip` so
 * `ColumnEdgeContext` and the real auth/agent-activity/selection-authority
 * stores are exactly what production reads.
 */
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
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { POOL_HOST_LABEL } from "@traycer-clients/shared/host-client/host-directory";
import type { IHostMessenger } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  MobileStripFormContext,
  type MobileStripForm,
} from "@/components/layout/tabs/mobile-strip-form-context";
import { SideTabStrip } from "@/components/layout/tabs/side-strip/side-tab-strip";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  hostRpcRegistry,
  HostRuntimeProvider,
  type HostRpcRegistry,
} from "@/lib/host";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import { installTabSyncCoordinator } from "@/lib/tab-sync/tab-sync-coordinator";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { WindowsBridgeContext } from "@/providers/windows-bridge-context";
import type { HostLeaseSnapshot } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import {
  __resetAgentActivityStoreForTests,
  __setHostAgentActivityHealthForTests,
  __setHostAgentActivityStateForTests,
} from "@/stores/agent-activity-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  clearHostDoorState,
  noteHostDoorState,
} from "@/stores/host/host-door-state-store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import { useTitleBarDragStore } from "@/stores/layout/title-bar-drag-store";
import { __resetAppLocalNotificationsStoreForTests } from "@/stores/notifications/app-local-notifications-store";
import { __resetHostNotificationsStoreForTests } from "@/stores/notifications/host-notifications-store";
import { useNotificationsPopoverStore } from "@/stores/notifications/notifications-popover-store";
import { useTabsStore } from "@/stores/tabs/store";
import { useVoiceSessionStore } from "@/stores/voice/voice-session-store";

type HostDirectoryLookup = {
  readonly findById: (hostId: string) => typeof mockLocalHostEntry | null;
};

const directoryRef = vi.hoisted((): { value: HostDirectoryLookup | null } => ({
  value: null,
}));

vi.mock("@/hooks/host/use-host-directory-entry", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/host/use-host-directory-entry")
    >();
  return {
    ...actual,
    useHostDirectoryEntry: (hostId: string | null) => {
      if (
        hostId === null ||
        hostId.length === 0 ||
        directoryRef.value === null
      ) {
        return null;
      }
      return directoryRef.value.findById(hostId);
    },
  };
});

// `useEffectiveHostId` / `useHostLease` read the selection-authority store,
// which `HostRuntimeProvider`'s real bridge also writes to (it publishes its
// own, empty kernel snapshot for this suite's host-less `MockRunnerHost` -
// clobbering a value seeded straight into the store). Mocking the two read
// hooks instead keeps the seed stable regardless of the bridge's own writes.
const messagingRef = vi.hoisted(
  (): {
    value: {
      state: "ok" | "paused";
      pausedSince: number | null;
      nextRetryAt: number | null;
      cause: string | null;
    } | null;
  } => ({ value: null }),
);
const effectiveHostRef = vi.hoisted((): { value: string | null } => ({
  value: null,
}));
const leaseRef = vi.hoisted((): { value: HostLeaseSnapshot | null } => ({
  value: null,
}));

// The paused / ok reading is the polled `host.status` this hook reduces
// (pinned in its own test); the strip only decides what to show for it.
vi.mock("@/hooks/host/use-host-cross-host-messaging", () => ({
  useHostCrossHostMessaging: () => messagingRef.value,
}));
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => effectiveHostRef.value,
  useDerivedEffectiveHostId: () => effectiveHostRef.value,
}));
vi.mock("@/hooks/host/use-host-lease", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/host/use-host-lease")>();
  return {
    ...actual,
    useHostLease: () => leaseRef.value,
  };
});

vi.mock("@/components/layout/header/app-update-button", () => ({
  AppUpdateHeaderButton: () => null,
}));

installTabSyncCoordinator({ readyPromise: Promise.resolve() });

function createRunnerHost(): MockRunnerHost {
  return new MockRunnerHost({
    signInUrl: "https://example.com",
    authnBaseUrl: "https://auth.example.com",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
}

function makeMessengerFactory(): (args: {
  registry: HostRpcRegistry;
}) => IHostMessenger<HostRpcRegistry> {
  return (args) =>
    new MockHostMessenger<HostRpcRegistry>({
      registry: args.registry,
      requestId: () => "req-1",
      handlers: {
        "host.status": () =>
          Promise.resolve({
            ready: true,
            hostVersion: "1.2.3",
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
          }),
      },
    });
}

/** The phone shell's form around the strip; `null` is every other window. */
let stripForm: MobileStripForm | null = null;

function renderStrip(): void {
  const runnerHost = createRunnerHost();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <HostRuntimeProvider
            registry={hostRpcRegistry}
            messengerFactory={makeMessengerFactory()}
            invalidator={null}
            requestId={null}
            remoteFetcher={() =>
              Promise.resolve({ kind: "hosts", entries: [] })
            }
            fallback={<div data-testid="runtime-fallback">…</div>}
          >
            <TooltipProvider>
              <WindowsBridgeContext.Provider
                value={{ bridge: null, hasHydrated: true }}
              >
                <MobileStripFormContext.Provider value={stripForm}>
                  <SideTabStrip edge="left" ownsTitleBar={false} />
                </MobileStripFormContext.Provider>
              </WindowsBridgeContext.Provider>
            </TooltipProvider>
          </HostRuntimeProvider>
        </RunnerHostProvider>
      </QueryClientProvider>
    ),
  });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => null,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(<RouterProvider router={router} />);
}

function resetSharedState(): void {
  stripForm = null;
  useVoiceSessionStore.setState(useVoiceSessionStore.getInitialState(), true);
  messagingRef.value = null;
  useSelectionAuthorityStore.getState().reset();
  __resetTabNavigationControllerForTesting();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useSideTabStripStore.setState({ widthPx: 240, collapsed: false });
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
  useTitleBarDragStore.setState({ suppressors: new Set() });
  useNotificationsPopoverStore.getState().setOpen(false);
  __resetHostNotificationsStoreForTests();
  __resetAppLocalNotificationsStoreForTests();
  __resetAgentActivityStoreForTests();
  effectiveHostRef.value = null;
  clearHostDoorState("host-a");
  leaseRef.value = null;
  directoryRef.value = null;
  window.localStorage.clear();
}

function signIn(): void {
  useAuthStore.getState().setSignedIn(
    {
      userId: "test-user",
      userName: "Ada Lovelace",
      email: "ada@example.com",
    },
    { userId: "test-user", username: "Ada Lovelace" },
    [],
  );
}

/** Registers `hostId` as findable with `label`, and makes it the effective
 * host with the given lease status. */
function seedHost(
  hostId: string,
  label: string,
  status: "ready" | "connecting" | "degraded" | "restarting-expected" | "dead",
): void {
  directoryRef.value = {
    findById: (id) =>
      id === hostId ? { ...mockLocalHostEntry, hostId, label } : null,
  };
  effectiveHostRef.value = hostId;
  leaseRef.value =
    status === "dead"
      ? { hostId, status: "dead", dead: { reason: "offline" } }
      : { hostId, status, dead: null };
}

/** The controller's write for a press: a call dialing. */
function dialCall(): void {
  useVoiceSessionStore
    .getState()
    .sessionConnecting(
      { epicId: "epic-1", chatId: "chat-1", hostId: "host-a" },
      "CI bot",
    );
}

describe("SideStripFoot", () => {
  beforeEach(() => {
    resetSharedState();
    signIn();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    useAuthStore.getState().setSignedOut();
    resetSharedState();
  });

  it("shows the signed-in name and the host label", async () => {
    seedHost("host-a", "Ada's Mac", "ready");
    renderStrip();
    await screen.findByTestId("side-tab-strip");
    act(() => {
      mountTestSelectionAuthority({
        hosts: [
          {
            hostId: "host-a",
            kind: "remote",
            teamOwned: false,
            route: "relay" as const,
          },
        ],
        readyComputers: ["host-a"],
      });
    });

    const trigger = screen.getByTestId("user-menu-trigger");
    expect(trigger.textContent).toContain("Ada Lovelace");
    expect(screen.getByTestId("side-strip-host-line").textContent).toBe(
      "Ada's Mac",
    );
    expect(
      screen.getByTestId("side-strip-host-health").getAttribute("data-health"),
    ).toBe("ready");
  });

  it("keeps the pool label out of the real side strip while the pool serves", async () => {
    renderStrip();
    await screen.findByTestId("side-tab-strip");
    act(() => {
      mountTestSelectionAuthority({ hosts: [] });
    });

    expect(screen.queryByText(POOL_HOST_LABEL, { exact: true })).toBeNull();
    expect(screen.queryByTestId("side-strip-host-line")).toBeNull();
    expect(
      screen.getByTestId("side-strip-host-health").getAttribute("data-health"),
    ).toBe("unknown");
  });

  it.each([false, true])(
    "hides a connecting computer while the pool serves (collapsed: %s)",
    async (collapsed) => {
      // Removing the serving-pool early return restores the computer label
      // and its pending health image, failing both strip states.
      seedHost("host-a", "Ada's Mac", "connecting");
      useSideTabStripStore.setState({ collapsed });
      renderStrip();
      const strip = await screen.findByTestId("side-tab-strip");
      expect(strip.getAttribute("data-collapsed")).toBe(String(collapsed));
      act(() => {
        mountTestSelectionAuthority({
          hosts: [
            {
              hostId: "host-a",
              kind: "remote",
              teamOwned: false,
              route: "relay" as const,
            },
          ],
        });
      });

      // Removing only the label must not leave a separately announced
      // “Host connecting” health indicator behind.
      expect(screen.queryByTestId("side-strip-host-line")).toBeNull();
      expect(
        screen
          .getByTestId("side-strip-host-health")
          .getAttribute("data-health"),
      ).toBe("unknown");
      expect(screen.queryByRole("img", { name: "Host connecting" })).toBeNull();
      expect(screen.queryByText(POOL_HOST_LABEL, { exact: true })).toBeNull();
    },
  );

  it("shows only the host label, never a running-agent count, even with agents active", async () => {
    seedHost("host-a", "Ada's Mac", "ready");
    __setHostAgentActivityStateForTests(
      "host-a",
      {
        "epic-1": { working: ["agent-1"], turn: [] },
        "epic-2": { working: ["agent-2"], turn: [] },
      },
      "cloud",
      "connected",
    );
    __setHostAgentActivityHealthForTests("host-a", {
      connectionStatus: "open",
    });
    renderStrip();
    await screen.findByTestId("side-tab-strip");

    expect(screen.getByTestId("side-strip-host-line").textContent).toBe(
      "Ada's Mac",
    );
    const trigger = screen.getByTestId("user-menu-trigger");
    expect(trigger.textContent).not.toMatch(/running/i);
  });

  /** The dot as a person reads it: its name, its fill and its health. */
  function healthDot(): {
    readonly label: string | null;
    readonly health: string | null;
    readonly destructive: boolean;
  } {
    const dot = screen.getByTestId("side-strip-host-health");
    return {
      label: dot.getAttribute("aria-label"),
      health: dot.getAttribute("data-health"),
      destructive: dot.classList.contains("bg-destructive"),
    };
  }

  const CONNECTING_DOT = {
    label: "Host connecting",
    health: "pending",
    destructive: false,
  } as const;

  it("reads Host unavailable over a connecting lease while nobody is signed in on the host, and Host connecting once that clears", async () => {
    seedHost("host-a", "Ada's Mac", "connecting");
    renderStrip();
    await screen.findByTestId("side-tab-strip");
    expect(healthDot()).toEqual(CONNECTING_DOT);

    act(() => {
      noteHostDoorState({
        hostId: "host-a",
        kind: "nobody-signed-in",
        detail: null,
      });
    });

    expect(healthDot()).toEqual({
      label: "Host unavailable",
      health: "down",
      destructive: true,
    });

    act(() => {
      clearHostDoorState("host-a");
    });

    expect(healthDot()).toEqual(CONNECTING_DOT);
  });

  // `keys-unavailable` offers a retry; `host-claimed` refuses for good.
  it.each(["keys-unavailable", "host-claimed"] as const)(
    "keeps reading Host connecting over a connecting lease while the host's door state is %s",
    async (kind) => {
      seedHost("host-a", "Ada's Mac", "connecting");
      renderStrip();
      await screen.findByTestId("side-tab-strip");

      act(() => {
        noteHostDoorState({ hostId: "host-a", kind, detail: null });
      });

      expect(healthDot()).toEqual(CONNECTING_DOT);
    },
  );

  it.each([
    ["ready", "ready"],
    ["connecting", "pending"],
    ["degraded", "pending"],
    ["restarting-expected", "pending"],
    ["dead", "down"],
  ] as const)(
    "reads the %s lease as the %s health dot",
    async (status, health) => {
      seedHost("host-a", "Ada's Mac", status);
      renderStrip();
      await screen.findByTestId("side-tab-strip");

      expect(
        screen
          .getByTestId("side-strip-host-health")
          .getAttribute("data-health"),
      ).toBe(health);
    },
  );

  it("names the network even for a blocked 1.x computer", async () => {
    seedHost("host-a", "Old Mac", "dead");
    const base = remoteEntry("host-a", null);
    directoryRef.value = {
      findById: () => ({
        ...base,
        remoteStatus: { ...base.remoteStatus, appVersion: "1.5.4" },
      }),
    };
    leaseRef.value = {
      hostId: "host-a",
      status: "dead",
      dead: { reason: "offline", relayReached: false },
    };
    renderStrip();
    expect(
      (await screen.findByTestId("side-strip-host-health")).getAttribute(
        "aria-label",
      ),
    ).toBe("Unreachable from this network");
  });

  it("names a remote 1.x computer before the lease can connect", async () => {
    seedHost("host-a", "Old Mac", "connecting");
    const base = remoteEntry("host-a", null);
    directoryRef.value = {
      findById: () => ({
        ...base,
        remoteStatus: { ...base.remoteStatus, appVersion: "1.5.4" },
      }),
    };
    renderStrip();
    const dot = await screen.findByTestId("side-strip-host-health");
    expect(dot.getAttribute("aria-label")).toBe("Update required");
    expect(dot.classList.contains("bg-success")).toBe(false);
  });

  it.each(["connecting", "restarting-expected"] as const)(
    "keeps the local 1.x host %s while Traycer replaces it",
    async (status) => {
      seedHost("host-a", "Old Mac", status);
      directoryRef.value = {
        findById: () => ({
          ...mockLocalHostEntry,
          hostId: "host-a",
          version: "1.5.4",
        }),
      };
      renderStrip();
      const dot = await screen.findByTestId("side-strip-host-health");
      expect(dot.getAttribute("aria-label")).toBe("Host connecting");
    },
  );

  const PAUSED = {
    state: "paused",
    pausedSince: 1_700_000_000_000,
    nextRetryAt: 1_700_000_060_000,
    cause: "breaker-open",
  } as const;

  const DELAYED_NOTE =
    "Messages to and from agents on your other computers are delayed.";

  it.each([
    ["long ago", PAUSED],
    ["at an unreported time", { ...PAUSED, pausedSince: null }],
  ] as const)(
    "reads a ready lease whose cross-host messages paused %s as degraded, keeping the host name and saying why on the account row",
    async (_label, messaging) => {
      messagingRef.value = messaging;
      seedHost("host-a", "Ada's Mac", "ready");
      renderStrip();
      await screen.findByTestId("side-tab-strip");

      expect(healthDot()).toEqual({
        label: `Host connected. ${DELAYED_NOTE}`,
        health: "degraded",
        destructive: false,
      });
      expect(screen.getByTestId("side-strip-host-line").textContent).toBe(
        "Ada's Mac",
      );

      fireEvent.focus(screen.getByTestId("user-menu-trigger"));
      expect(screen.getByRole("tooltip").textContent).toBe(DELAYED_NOTE);
    },
  );

  it("stays ready until a pause has lasted two minutes, then swaps the tooltip without remounting the account row", async () => {
    vi.useFakeTimers();
    messagingRef.value = { ...PAUSED, pausedSince: Date.now() - 60_000 };
    seedHost("host-a", "Ada's Mac", "ready");
    renderStrip();
    await act(() => vi.advanceTimersByTimeAsync(0));

    await act(() => vi.advanceTimersByTimeAsync(59_999));
    expect(healthDot().health).toBe("ready");
    const trigger = screen.getByTestId("user-menu-trigger");
    act(() => {
      trigger.focus();
    });
    expect(screen.getByRole("tooltip").textContent).toBe("Ada Lovelace");

    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(healthDot().health).toBe("degraded");
    expect(screen.getByTestId("user-menu-trigger")).toBe(trigger);
    expect(document.activeElement).toBe(trigger);
    expect(screen.getByRole("tooltip").textContent).toBe(DELAYED_NOTE);
  });

  it.each([
    ["ok", { state: "ok", pausedSince: null, nextRetryAt: null, cause: null }],
    ["an unreported (null)", null],
  ] as const)(
    "reads a ready lease with %s cross-host messaging as ready",
    async (_label, messaging) => {
      messagingRef.value = messaging;
      seedHost("host-a", "Ada's Mac", "ready");
      renderStrip();
      await screen.findByTestId("side-tab-strip");

      expect(
        screen
          .getByTestId("side-strip-host-health")
          .getAttribute("data-health"),
      ).toBe("ready");
      expect(screen.getByTestId("side-strip-host-line").textContent).toBe(
        "Ada's Mac",
      );
    },
  );

  it.each(["connecting", "degraded"] as const)(
    "keeps a %s lease pending even when cross-host messages are paused",
    async (status) => {
      messagingRef.value = PAUSED;
      seedHost("host-a", "Ada's Mac", status);
      renderStrip();
      await screen.findByTestId("side-tab-strip");

      expect(
        screen
          .getByTestId("side-strip-host-health")
          .getAttribute("data-health"),
      ).toBe("pending");
      expect(screen.getByRole("img", { name: "Host connecting" })).toBeTruthy();
      expect(screen.getByTestId("side-strip-host-line").textContent).toBe(
        "Ada's Mac",
      );
    },
  );

  it("reads 'unknown' health with no lease at all", async () => {
    renderStrip();
    await screen.findByTestId("side-tab-strip");

    expect(
      screen.getByTestId("side-strip-host-health").getAttribute("data-health"),
    ).toBe("unknown");
    expect(screen.queryByTestId("side-strip-host-line")).toBeNull();
  });

  it("collapsed: shows the avatar tile alone, keeping the health dot", async () => {
    seedHost("host-a", "Ada's Mac", "ready");
    useSideTabStripStore.setState({ collapsed: true });
    renderStrip();
    await screen.findByTestId("side-tab-strip");

    const trigger = screen.getByTestId("user-menu-trigger");
    expect(trigger.getAttribute("aria-label")).toBe("Open user menu");
    // Only the avatar fallback's initials remain - no name, no host line.
    expect(trigger.textContent).toBe("AL");
    expect(
      screen.getByTestId("side-strip-host-health").getAttribute("data-health"),
    ).toBe("ready");
  });

  it("signed out: shows the sign-in affordance instead of the account row", async () => {
    useAuthStore.getState().setSignedOut();
    renderStrip();
    await screen.findByTestId("side-tab-strip");

    expect(screen.queryByTestId("user-menu-trigger")).toBeNull();
    expect(screen.getByTestId("signin-controls")).toBeTruthy();
  });

  it("collapsed and signed out: a Sign in tile starts the sign-in and shows its controls beside the rail", async () => {
    useAuthStore.getState().setSignedOut();
    useSideTabStripStore.setState({ collapsed: true });
    renderStrip();
    await screen.findByTestId("side-tab-strip");
    expect(screen.queryByTestId("signin-controls")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByTestId("signin-controls")).toBeTruthy();
    await waitFor(() =>
      expect(useAuthStore.getState().status).toBe("signing-in"),
    );
  });

  it("opens the real user menu from the account row's custom trigger", async () => {
    seedHost("host-a", "Ada's Mac", "ready");
    renderStrip();
    await screen.findByTestId("side-tab-strip");

    const trigger = screen.getByTestId("user-menu-trigger");
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    const identity = await screen.findByTestId("user-menu-identity");
    expect(identity.textContent).toContain("Ada Lovelace");
  });

  it.each([
    { collapsed: false, place: "strip" },
    { collapsed: true, place: "rail" },
  ])(
    "draws the running call in its foot (collapsed: $collapsed)",
    async ({ collapsed, place }) => {
      useSideTabStripStore.setState({ collapsed });
      dialCall();
      renderStrip();

      const control = await screen.findByTestId("header-call-control");

      expect(control.dataset.place).toBe(place);
      expect(screen.getByTestId("side-tab-strip").contains(control)).toBe(true);
    },
  );

  it("draws no call in the phone shell, whose header draws it", async () => {
    stripForm = "expanded";
    dialCall();
    renderStrip();
    await screen.findByTestId("side-tab-strip");

    expect(screen.queryByTestId("header-call-control")).toBeNull();
  });

  it("draws the readings region on desktop and none in the phone shell, whose header keeps the readings, with the account row in both", async () => {
    seedHost("host-a", "Ada's Mac", "ready");
    renderStrip();
    await screen.findByTestId("side-tab-strip");
    expect(screen.getByTestId("side-strip-readings")).not.toBeNull();
    cleanup();

    stripForm = "expanded";
    renderStrip();
    await screen.findByTestId("side-tab-strip");

    expect(screen.queryByTestId("side-strip-readings")).toBeNull();
    expect(screen.getByTestId("user-menu-trigger").textContent).toContain(
      "Ada Lovelace",
    );
  });
});
