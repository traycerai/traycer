import { moveComputer } from "../../__tests__/computer-move-fixture";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  SnapshotGate,
  SnapshotLoadingProvider,
} from "../snapshot-loading-context";
import { clientFloorRefusal } from "@/components/host/__tests__/client-floor-fixture";
import {
  recordConfirmedSandboxEnd,
  forgetEndedSandboxes,
  useEndedSandboxesStore,
} from "@/stores/sandboxes/listed-sandbox-states-store";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { SnapshotErrorBanner } from "@/components/epic-canvas/snapshots/snapshot-error-banner";
import type { SnapshotFetchError } from "@/stores/epics/open-epic/store";
import { localStoreMutationKeys } from "@/lib/query-keys/local-store-mutation-keys";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { useEndedSandboxHostsStore } from "@/stores/sandboxes/ended-sandbox-hosts-store";

/**
 * The repair surface is rendered OUTSIDE every `<TabHostProvider>`.
 *
 * `LOCAL_STORE_UNAVAILABLE` is a snapshot-load failure, so `TileCanvasBody`
 * returns this banner INSTEAD of `TileCanvasLive` - no tile renderer mounts,
 * and `tile-render.tsx` is the only place that mounts `<TabHostProvider>`.
 * `SnapshotGate` in `snapshot-loading-context.tsx` sits outside it too.
 *
 * So the hook behind the rebind button may not read `useTabHostClient()`:
 * `useTabHostId()` THROWS outside the provider, which took down the one screen
 * whose entire purpose is to offer the recovery. Only the host TRANSPORT is
 * faked below - the hook's own host resolution (`useEpicSessionHostId`, whose
 * context legitimately reads `null` here) runs for real, which is where the
 * crash occurred.
 */

const updates = vi.hoisted(() => ({
  fastClock: false,
  downloadUpdate: vi.fn(),
}));
vi.mock("@/lib/clock/use-server-clock-skew", () => ({
  useServerClockSkew: () =>
    updates.fastClock
      ? { verdict: "skewed", offsetMs: -7 * 60 * 60 * 1000 }
      : { verdict: "unknown", offsetMs: null },
}));
vi.mock("@/hooks/runner/use-desktop-app-updates", () => {
  const snapshot = {
    status: "available",
    latestCompatibilityEpoch: 2,
    installBlockedReason: null,
    allowPrerelease: false,
  };
  const bridge = {
    getSnapshot: () => Promise.resolve(snapshot),
    resolveCompatRecovery: () => Promise.resolve({ route: "manual" }),
    downloadUpdate: updates.downloadUpdate,
  };
  return { useDesktopAppUpdates: () => ({ snapshot, bridge }) };
});

const SESSION_HOST_ID = "host-session";

const mocks = vi.hoisted(() => ({
  requestFreshSnapshot: vi.fn(),
  sessionHostId: "host-session" as string | null,
  isDirectoryLoading: false,
}));

vi.mock("@/lib/epic-selectors", () => ({
  useEpicRequestFreshSnapshot: () => mocks.requestFreshSnapshot,
}));

vi.mock("@/hooks/host/use-host-client-for", () => ({
  useHostClientFor: () => null,
}));

vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({
    data: mocks.isDirectoryLoading ? undefined : [],
    isPending: mocks.isDirectoryLoading,
  }),
}));

vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => mocks.sessionHostId,
}));

afterEach(() => {
  cleanup();
  forgetEndedSandboxes();
  useEndedSandboxHostsStore.setState({ byHostId: {} });
  resetNegotiatedManifests();
  useDesktopDialogStore.getState().setReportIssueAvailable(false);
  updates.fastClock = false;
  updates.downloadUpdate.mockClear();
  mocks.requestFreshSnapshot.mockClear();
  mocks.sessionHostId = SESSION_HOST_ID;
  mocks.isDirectoryLoading = false;
});

const HOST_WITH_REBIND: readonly string[] = [
  "host.status",
  "host.rebindLocalStore",
];
const HOST_WITHOUT_REBIND: readonly string[] = ["host.status"];

const LOCAL_STORE_ERROR: SnapshotFetchError = {
  code: "LOCAL_STORE_UNAVAILABLE",
  message: "The local store refused to open.",
  localStoreRemedy: "Stop the other Traycer host, then rebind.",
  upgradeGuidance: null,
};

const INCOMPATIBLE_ERROR: SnapshotFetchError = {
  code: "INCOMPATIBLE",
  message: "Incompatible methods: epic.status.subscribe",
  upgradeGuidance: { hostShouldUpgrade: true, clientShouldUpgrade: false },
};

const HOST_ACCESS_REVOKED_ERROR: SnapshotFetchError = {
  code: "UNAUTHORIZED",
  message: "This computer couldn't verify your sign-in. Try again.",
  upgradeGuidance: null,
  hostAccessRevoked: true,
};

function renderBanner(): QueryClient {
  return renderBannerForError(LOCAL_STORE_ERROR, HOST_WITH_REBIND);
}

function renderBannerForError(
  error: SnapshotFetchError,
  sessionHostMethods: readonly string[],
): QueryClient {
  useDesktopDialogStore.getState().setReportIssueAvailable(true);
  if (mocks.sessionHostId !== null) {
    recordNegotiatedHostMethods(mocks.sessionHostId, sessionHostMethods);
  }
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <SnapshotErrorBanner error={error} className={undefined} />
    </QueryClientProvider>,
  );
  return queryClient;
}

describe("SnapshotErrorBanner", () => {
  it("keeps the skeleton for a moving computer whose task never loaded", () => {
    const previous = useAuthStore.getState().contextMetadata;
    useAuthStore.setState({
      contextMetadata: { userId: "viewer", username: "Viewer" },
    });
    try {
      moveComputer(SESSION_HOST_ID, "viewer", "personal");
      render(
        <SnapshotLoadingProvider
          value={{ snapshotLoaded: false, snapshotFetchError: null }}
        >
          <SnapshotGate skeleton="Loading…">Last panel</SnapshotGate>
        </SnapshotLoadingProvider>,
      );
      expect(screen.getByText("Loading…")).toBeTruthy();
      expect(screen.queryByText("Last panel")).toBeNull();
    } finally {
      cleanup();
      useAuthStore.setState({ contextMetadata: previous });
    }
  });

  it("keeps the last sidebar during the move and leaves an unanswered return to the canvas", () => {
    const previous = useAuthStore.getState().contextMetadata;
    useAuthStore.setState({
      contextMetadata: { userId: "viewer", username: "Viewer" },
    });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const task = (error: SnapshotFetchError | null) => (
      <QueryClientProvider client={client}>
        <SnapshotLoadingProvider
          value={{ snapshotLoaded: error === null, snapshotFetchError: error }}
        >
          <SnapshotGate skeleton="Loading…">Last panel</SnapshotGate>
        </SnapshotLoadingProvider>
      </QueryClientProvider>
    );
    try {
      vi.useFakeTimers();
      const view = render(task(null));
      const finish = moveComputer(SESSION_HOST_ID, "viewer", "team");
      const denial: SnapshotFetchError = {
        code: "EPIC_ACCESS_DENIED",
        message: "Task context is unavailable or not authorized",
        upgradeGuidance: null,
      };
      view.rerender(task(denial));
      expect(screen.queryByText("Failed to load task")).toBeNull();
      expect(screen.getByText("Last panel")).toBeTruthy();
      finish();
      expect(screen.getByText("Last panel")).toBeTruthy();
      act(() => {
        vi.advanceTimersByTime(60_000);
      });
      expect(screen.queryByText("Last panel")).toBeNull();
      expect(screen.queryByText(denial.message)).toBeNull();
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
      view.rerender(task(null));
      view.rerender(task(LOCAL_STORE_ERROR));
      expect(screen.getByText("Failed to load task")).toBeTruthy();
    } finally {
      vi.useRealTimers();
      cleanup();
      useAuthStore.setState({ contextMetadata: previous });
      client.clear();
    }
  });

  it("shows the sandbox-destroyed line when revoked access belongs to a confirmed ended task host", () => {
    useEndedSandboxesStore.setState({ hostIds: new Set([SESSION_HOST_ID]) });

    renderBannerForError(HOST_ACCESS_REVOKED_ERROR, []);
    expect(screen.getByRole("status").textContent).toContain(
      "This sandbox was destroyed.",
    );
    expect(screen.queryByText("Failed to load task")).toBeNull();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("shows the ended sandbox line for a revoked session whose host is confirmed ended", () => {
    recordConfirmedSandboxEnd(SESSION_HOST_ID, {
      name: "task-sandbox",
      at: 1_798_430_460_000,
      actor: { userId: "member-1", displayName: "Priya" },
    });

    renderBannerForError(HOST_ACCESS_REVOKED_ERROR, []);

    expect(screen.getByRole("status").textContent).toContain(
      "task-sandbox was destroyed by Priya",
    );
    expect(screen.queryByText("Failed to load task")).toBeNull();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("keeps the failure banner when revoked access has no confirmed ended-host record", () => {
    renderBannerForError(HOST_ACCESS_REVOKED_ERROR, []);

    expect(screen.getByText("Failed to load task")).toBeTruthy();
    expect(screen.getByText(HOST_ACCESS_REVOKED_ERROR.message)).toBeTruthy();
    expect(screen.queryByTestId("chat-sandbox-destroyed")).toBeNull();
  });

  it("keeps a genuine unauthorized failure even when the session host is ended", () => {
    recordConfirmedSandboxEnd(SESSION_HOST_ID, {
      name: "task-sandbox",
      at: 1_798_430_460_000,
      actor: { userId: "member-1", displayName: "Priya" },
    });
    const authFailure: SnapshotFetchError = {
      code: "UNAUTHORIZED",
      message: "This computer couldn't verify your sign-in. Try again.",
      upgradeGuidance: null,
    };

    renderBannerForError(authFailure, []);

    expect(screen.getByText("Failed to load task")).toBeTruthy();
    expect(screen.getByText(authFailure.message)).toBeTruthy();
    expect(screen.queryByTestId("chat-sandbox-destroyed")).toBeNull();
  });

  it("keeps the generic failure copy for an incompatible pool session", () => {
    mocks.sessionHostId = POOL_HOST_ID;
    renderBannerForError(INCOMPATIBLE_ERROR, []);

    expect(screen.getByText("Failed to load task")).toBeTruthy();
    expect(screen.getByText(INCOMPATIBLE_ERROR.message)).toBeTruthy();
    expect(screen.getByTestId("snapshot-error-retry")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Report issue" })).toBeTruthy();
  });

  it("keeps the host-update diagnosis for an incompatible computer session", () => {
    renderBannerForError(INCOMPATIBLE_ERROR, []);

    expect(screen.getByText("Host update needed")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Download update" }),
    ).toBeNull();
    expect(screen.getByText(INCOMPATIBLE_ERROR.message)).toBeTruthy();
    expect(screen.getByTestId("snapshot-error-retry")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Report issue" })).toBeTruthy();
  });

  it("withholds a cached update below the refusing host's floor and offers a manual download", () => {
    const refusal = clientFloorRefusal();
    renderBannerForError({ ...refusal, message: refusal.reason }, []);

    expect(screen.getByText("Your app is too old")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Get the latest Traycer" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Download update" }),
    ).toBeNull();
  });

  it("downloads the available update for client guidance without a floor", async () => {
    const { code, reason, upgradeGuidance } = clientFloorRefusal();
    renderBannerForError({ code, message: reason, upgradeGuidance }, []);

    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Download update" }));
    expect(updates.downloadUpdate).toHaveBeenCalledOnce();
  });

  it("keeps the fast-clock diagnosis ahead of the client update action", () => {
    updates.fastClock = true;
    const refusal = clientFloorRefusal();
    renderBannerForError({ ...refusal, message: refusal.reason }, []);
    expect(screen.getByText("System clock is incorrect")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Get the latest Traycer" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Download update" }),
    ).toBeNull();
  });

  it("renders the rebind action with no tab-host context", () => {
    renderBanner();
    expect(screen.getByTestId("local-store-rebind")).toBeTruthy();
    expect(screen.getByTestId("local-store-refusal-remedy").textContent).toBe(
      LOCAL_STORE_ERROR.localStoreRemedy,
    );
  });

  it("opens the destructive confirmation from the rebind action", async () => {
    const user = userEvent.setup();
    renderBanner();
    await user.click(screen.getByTestId("local-store-rebind"));
    expect(
      screen.getByRole("button", { name: "I’ve stopped the other host" }),
    ).toBeTruthy();
  });

  it("keeps rebind available when the host supplied no remedy", async () => {
    const user = userEvent.setup();
    renderBannerForError(
      {
        ...LOCAL_STORE_ERROR,
        localStoreRemedy: undefined,
      },
      HOST_WITH_REBIND,
    );

    expect(screen.queryByTestId("local-store-refusal-remedy")).toBeNull();
    expect(
      screen.getByTestId<HTMLButtonElement>("local-store-rebind").disabled,
    ).toBe(false);
    await user.click(screen.getByTestId("local-store-rebind"));
    expect(screen.getByTestId("confirm-destructive-dialog")).toBeTruthy();
  });

  it("withholds the rebind action from a session host that does not advertise host.rebindLocalStore", () => {
    // The error still arrives - `LOCAL_STORE_UNAVAILABLE` rides
    // `epic.subscribe` - but the repair RPC is an independently negotiated
    // optional unary. RED before the fix: the button rendered and confirming
    // dispatched an unsupported RPC, leaving only an error toast.
    renderBannerForError(LOCAL_STORE_ERROR, HOST_WITHOUT_REBIND);

    expect(screen.queryByTestId("local-store-rebind")).toBeNull();
    // The remedy text is still the host's, and still shown.
    expect(screen.getByTestId("local-store-refusal-remedy").textContent).toBe(
      LOCAL_STORE_ERROR.localStoreRemedy,
    );
  });

  it("waits for the session host directory entry before confirming", async () => {
    const user = userEvent.setup();
    mocks.sessionHostId = "host-pending";
    mocks.isDirectoryLoading = true;
    const queryClient = renderBanner();

    await user.click(screen.getByTestId("local-store-rebind"));
    const confirm = screen.getByRole<HTMLButtonElement>("button", {
      name: "I’ve stopped the other host",
    });
    expect(confirm.disabled).toBe(false);
    expect(confirm.getAttribute("aria-disabled")).toBe("true");
    await user.click(confirm);
    expect(
      queryClient.getMutationCache().findAll({
        mutationKey: localStoreMutationKeys.rebind(),
      }),
    ).toHaveLength(0);
  });
});
