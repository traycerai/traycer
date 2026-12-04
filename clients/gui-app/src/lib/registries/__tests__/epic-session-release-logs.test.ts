/**
 * The release lines a stuck task view is diagnosed from: every way the
 * controller loses an epic's session while its tab stays open says which arm
 * took it and why, keyed by the epic id alone.
 */
import { createElement } from "react";
import { act, cleanup, render } from "@testing-library/react";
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
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import { __resetEpicParkingForTests } from "@/lib/epics/epic-parking";
import {
  __resetEpicDraftGuardForTests,
  setEpicDraftHeld,
} from "@/lib/epics/epic-draft-guard";
import { EpicSessionLifecycleBridge } from "@/providers/auth-lifecycle-bridge";
import { setEpicSurfaceVisibility } from "@/lib/browser-view/tiles/surface-host-opened-tab";
import { PARK_HIDDEN_EPIC_AFTER_MS } from "@/stores/replica-memory/retention-profile";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityPlaneAnsweringForTests,
} from "@/stores/agent-activity-store";
import { resetFakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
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
    mountTestSelectionAuthority({
      hosts: [
        { hostId: "host-a", kind: "remote", teamOwned: false, route: "relay" },
      ],
      savedPick: "host-a",
      readyComputers: ["host-a"],
      pool: "disabled",
    });
    signIn("alice@example.com");
  });

  afterEach(() => {
    cleanup();
    __resetEpicDraftGuardForTests();
    __getOpenEpicRegistryForTests().disposeAll();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    __resetEpicParkingForTests();
    __resetAgentActivityStoreForTests();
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

  it("a park deferred past a backward clock step still names the time spent hidden", async () => {
    vi.useFakeTimers();
    const info = vi.spyOn(appLogger, "info");
    openWarmSession("epic-log-clock", "tab-log-clock");
    setEpicDraftHeld("epic-log-clock", "draft-log-clock", true);
    await vi.advanceTimersByTimeAsync(PARK_HIDDEN_EPIC_AFTER_MS);
    expect(
      __getOpenEpicRegistryForTests().peek("epic-log-clock"),
    ).not.toBeNull();

    vi.setSystemTime(Date.now() - 60 * 60_000);
    await vi.advanceTimersByTimeAsync(60_000);
    setEpicDraftHeld("epic-log-clock", "draft-log-clock", false);

    expect(info).toHaveBeenCalledWith("[epic-parking] parked a hidden epic", {
      epicId: "epic-log-clock",
      hiddenForMs: PARK_HIDDEN_EPIC_AFTER_MS + 60_000,
    });
  });

  it("a cap prune of a warm session names prune", () => {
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
      cause: "prune",
    });
  });

  it("sign-out names sign-out", () => {
    const info = vi.spyOn(appLogger, "info");
    openTestEpicTab("tab-log-signout", "epic-log-signout", "Named");
    getEpicSessionController().attachSurface(
      "epic-log-signout",
      "tab-log-signout",
    );

    disposeAllOpenEpicSessions();

    expect(info).toHaveBeenCalledWith(REGISTRY_RELEASE, {
      epicId: "epic-log-signout",
      cause: "sign-out",
    });
  });

  it("an account switch that clears a warm session names the user change", () => {
    const info = vi.spyOn(appLogger, "info");
    render(createElement(EpicSessionLifecycleBridge, { children: null }));
    openWarmSession("epic-log-switch", "tab-log-switch");

    act(() => signIn("bob@example.com"));

    expect(__getOpenEpicRegistryForTests().peek("epic-log-switch")).toBeNull();
    expect(info).toHaveBeenCalledWith(REGISTRY_RELEASE, {
      epicId: "epic-log-switch",
      cause: "user-changed",
    });
  });

  it("a different signed-in user names the identity discard", () => {
    const info = vi.spyOn(appLogger, "info");
    openTestEpicTab("tab-log-user", "epic-log-user", "Named");
    getEpicSessionController().attachSurface("epic-log-user", "tab-log-user");

    signIn("bob@example.com");

    expect(info).toHaveBeenCalledWith(
      "[epic-session] session discarded for an identity change",
      { epicId: "epic-log-user", cause: "user-changed" },
    );
  });
});
