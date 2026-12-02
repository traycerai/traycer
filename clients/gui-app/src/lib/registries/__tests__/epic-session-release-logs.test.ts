/**
 * The release lines a stuck task view is diagnosed from: every way the
 * controller loses an epic's session while its tab stays open says which arm
 * took it and why, keyed by the epic id alone.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import {
  __getOpenEpicRegistryForTests,
  disposeAllOpenEpicSessions,
} from "@/lib/registries/epic-session-registry";
import {
  defaultTestEpicSessionEnvironment,
  installTestEpicSessionEnvironment,
  openTestEpicTab,
  setTestEffectiveHost,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import { __resetEpicParkingForTests } from "@/lib/epics/epic-parking";
import { setEpicSurfaceVisibility } from "@/lib/browser-view/tiles/surface-host-opened-tab";
import { PARK_HIDDEN_EPIC_AFTER_MS } from "@/stores/replica-memory/retention-profile";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityPlaneAnsweringForTests,
} from "@/stores/agent-activity-store";
import { resetFakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { appLogger } from "@/lib/logger";

const REGISTRY_RELEASE = "[epic-session] registry released the session";

function signIn(userId: string): void {
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId, userName: userId, email: userId },
    contextMetadata: { userId, username: userId },
  });
}

/** A session whose surface came and went: warm, demand-free, still open. */
function openWarmSession(epicId: string, tabId: string): void {
  openTestEpicTab(tabId, epicId, "Named");
  setEpicSurfaceVisibility(epicId, tabId, true);
  const detach = getEpicSessionController().attachSurface(epicId, tabId);
  setEpicSurfaceVisibility(epicId, tabId, false);
  detach();
  expect(__getOpenEpicRegistryForTests().peek(epicId)).not.toBeNull();
}

describe("epic session release lines", () => {
  beforeEach(() => {
    __getOpenEpicRegistryForTests().disposeAll();
    __resetEpicParkingForTests();
    __setAgentActivityPlaneAnsweringForTests();
    resetFakeDurableStreamTransports();
    installTestEpicSessionEnvironment(defaultTestEpicSessionEnvironment());
    setTestEffectiveHost("host-a", true);
    signIn("alice@example.com");
  });

  afterEach(() => {
    __getOpenEpicRegistryForTests().disposeAll();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    __resetEpicParkingForTests();
    __resetAgentActivityStoreForTests();
    useSelectionAuthorityStore.getState().reset();
    useAuthStore.setState({
      status: "signed-out",
      profile: null,
      contextMetadata: null,
    });
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("a park names the hidden duration, and the controller names park as the registry's cause", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const info = vi.spyOn(appLogger, "info");
    openWarmSession("epic-log-park", "tab-log-park");

    await vi.advanceTimersByTimeAsync(PARK_HIDDEN_EPIC_AFTER_MS);

    expect(__getOpenEpicRegistryForTests().peek("epic-log-park")).toBeNull();
    const parked = info.mock.calls.find(
      ([message]) => message === "[epic-parking] parked a hidden epic",
    );
    expect(parked?.[1]).toMatchObject({ epicId: "epic-log-park" });
    expect(parked?.[1].hiddenForMs).toBeGreaterThanOrEqual(
      PARK_HIDDEN_EPIC_AFTER_MS,
    );
    expect(info).toHaveBeenCalledWith(REGISTRY_RELEASE, {
      epicId: "epic-log-park",
      cause: "park",
    });
  });

  it("a cap prune of a warm session names warm-overflow", () => {
    const info = vi.spyOn(appLogger, "info");
    openWarmSession("epic-log-prune", "tab-log-prune");
    const controller = getEpicSessionController();

    // Five attached epics fill the cap; the warm one is the only candidate.
    for (let i = 0; i < 5; i += 1) {
      openTestEpicTab(
        `tab-log-prune-${i}`,
        `epic-log-prune-${i}`,
        `Other ${i}`,
      );
      controller.attachSurface(`epic-log-prune-${i}`, `tab-log-prune-${i}`);
    }

    expect(__getOpenEpicRegistryForTests().peek("epic-log-prune")).toBeNull();
    expect(info).toHaveBeenCalledWith(REGISTRY_RELEASE, {
      epicId: "epic-log-prune",
      cause: "warm-overflow",
    });
  });

  it("sign-out names dispose-all", () => {
    const info = vi.spyOn(appLogger, "info");
    openTestEpicTab("tab-log-signout", "epic-log-signout", "Named");
    getEpicSessionController().attachSurface(
      "epic-log-signout",
      "tab-log-signout",
    );

    disposeAllOpenEpicSessions();

    expect(info).toHaveBeenCalledWith(REGISTRY_RELEASE, {
      epicId: "epic-log-signout",
      cause: "dispose-all",
    });
  });

  it("a different signed-in user names the identity discard, not a registry release", () => {
    const info = vi.spyOn(appLogger, "info");
    openTestEpicTab("tab-log-user", "epic-log-user", "Named");
    getEpicSessionController().attachSurface("epic-log-user", "tab-log-user");

    signIn("bob@example.com");

    expect(info).toHaveBeenCalledWith(
      "[epic-session] session discarded for an identity change",
      { epicId: "epic-log-user", cause: "user-changed" },
    );
    expect(
      info.mock.calls.some(([message]) => message === REGISTRY_RELEASE),
    ).toBe(false);
  });
});
