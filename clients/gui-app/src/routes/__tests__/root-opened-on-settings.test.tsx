/**
 * A window whose first address shows Settings, its own page or, on the
 * website, the overlay over another page, opens with neither the first-run
 * setup nor the What's new tour, and records neither as done. The router is
 * `createAppRouter`'s, under the real root component.
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterContextProvider } from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeRunnerHost } from "../../../__tests__/create-fake-runner-host";
import { createAppRouter } from "@/router";
import { setMobileApp } from "@/lib/mobile-app";
import { RootComponent } from "@/routes/root-route-components";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useOnboardingStore } from "@/stores/onboarding/onboarding-store";
import { useWhatsNewProgressStore } from "@/stores/onboarding/whats-new-progress-store";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import { useFeatureAnnouncementsStore } from "@/stores/settings/feature-announcements-store";

vi.mock("@/components/layout/bridges/menu-command-listener", () => ({
  MenuCommandListener: () => null,
}));
vi.mock("@/components/layout/bridges/host-tray-command-listener", () => ({
  HostTrayCommandListener: () => null,
}));
vi.mock("@/components/layout/bridges/notification-emission-controller", () => ({
  NotificationEmissionController: () => null,
}));
vi.mock("@/components/layout/bridges/tab-navigation-route-bridge", () => ({
  TabNavigationRouteBridge: () => null,
}));
vi.mock("@/components/layout/dialogs/window-host-modal-host", () => ({
  WindowHostModalHost: () => null,
}));
vi.mock("@/components/layout/host-ready-gate", () => ({
  HostReadyGate: () => null,
}));
// The root mounts this only for a window that shows the app itself, and
// outside the readiness gate, so it marks that the window is not standalone.
vi.mock("@/components/settings/move/one-plan/one-plan-move-dialog", () => ({
  OnePlanMoveDialog: () => <div data-testid="app-is-drawn" />,
}));

const FINISHED_AT = 1_700_000_000_000;

const OVERLAY_OVER_DRAFT =
  "/draft/6f9619ff-8b86-4d11-b42d-00cf4fc964ff?settingsOverlay=true";

/** A website reload: the router reads the browser's own address. */
function openReloadedWindow(address: string) {
  window.history.replaceState(null, "", address);
  return openWindow(null);
}

function openWindow(firstAddress: string | null) {
  const runnerHost = createFakeRunnerHost({ hostLifecycle: null });
  const reported = vi.spyOn(runnerHost, "reportVisibleScreen");
  const router = createAppRouter(firstAddress, null);
  render(
    <RunnerHostProvider runnerHost={runnerHost}>
      <QueryClientProvider client={new QueryClient()}>
        <RouterContextProvider router={router}>
          <RootComponent />
        </RouterContextProvider>
      </QueryClientProvider>
    </RunnerHostProvider>,
  );
  return {
    /** What the window last told the shell it shows. */
    screenKind: () => reported.mock.calls.at(-1)?.[0].kind,
    // The location the root reads moves as the load starts. The load itself
    // ends only once a `RouterProvider` has drawn it, which none does here.
    goTo: (path: string): void => {
      act(() => {
        router.history.push(path);
        void router.load();
      });
      expect(router.state.location.pathname).toBe(path);
    },
  };
}

function signIn(): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "user-1", userName: "User One", email: "user@example.com" },
      { userId: "user-1", username: "User One" },
      [],
    );
}

function expectNothingRecorded(): void {
  expect(useFeatureAnnouncementsStore.getState().consumed).toEqual({});
  expect(useWhatsNewProgressStore.getState().progress).toEqual(
    useWhatsNewProgressStore.getInitialState().progress,
  );
}

beforeEach(() => {
  window.localStorage.clear();
  useWhatsNewStore.setState(useWhatsNewStore.getInitialState());
  useWhatsNewProgressStore.setState(useWhatsNewProgressStore.getInitialState());
  useFeatureAnnouncementsStore.setState({ consumed: {}, claimants: {} });
  useOnboardingStore.getState().reset();
  signIn();
});

afterEach(() => {
  cleanup();
  useAuthStore.getState().setSignedOut();
  useOnboardingStore.getState().reset();
  useWhatsNewStore.setState(useWhatsNewStore.getInitialState());
  setMobileApp(false);
  window.history.replaceState(null, "", "/");
});

describe("the first-run setup, still due", () => {
  it.each(["/settings/general", "/settings/credits?account=personal"])(
    "waits for a later start in a window opened on %s, also after leaving Settings",
    (firstAddress) => {
      const opened = openWindow(firstAddress);
      expect(screen.getByTestId("app-is-drawn")).toBeTruthy();
      expect(opened.screenKind()).not.toBe("onboarding");

      opened.goTo("/");

      expect(screen.getByTestId("app-is-drawn")).toBeTruthy();
      expect(opened.screenKind()).not.toBe("onboarding");
      expect(useOnboardingStore.getState().completedAt).toBeNull();
      expectNothingRecorded();
    },
  );

  it("waits for a later start when a reload finds Settings open over a page", () => {
    const opened = openReloadedWindow(OVERLAY_OVER_DRAFT);

    expect(screen.getByTestId("app-is-drawn")).toBeTruthy();
    expect(opened.screenKind()).not.toBe("onboarding");
    expect(useOnboardingStore.getState().completedAt).toBeNull();
    expectNothingRecorded();
  });

  it("shows in a window opened elsewhere, and stays on a later visit to Settings", () => {
    const opened = openWindow("/");
    expect(screen.queryByTestId("app-is-drawn")).toBeNull();
    expect(opened.screenKind()).toBe("onboarding");

    opened.goTo("/settings/general");

    expect(screen.queryByTestId("app-is-drawn")).toBeNull();
    expect(opened.screenKind()).toBe("onboarding");
  });
});

describe("the What's new tour, still owed", () => {
  beforeEach(() => {
    useOnboardingStore.setState({
      completedAt: FINISHED_AT,
      completedInVersion2: true,
    });
  });

  // Signed out, the window never draws the app on Settings, which is what ends
  // the tour for a window that does.
  it("does not come in a window opened on Settings that leaves it before signing in", () => {
    useAuthStore.getState().setSignedOut();
    const opened = openWindow("/settings/general");
    opened.goTo("/");
    expect(screen.queryByTestId("app-is-drawn")).toBeNull();

    act(signIn);

    expect(screen.getByTestId("app-is-drawn")).toBeTruthy();
    expect(useWhatsNewStore.getState().phase).toBe("closed");
    expectNothingRecorded();
  });

  it("does not come when a reload finds Settings open over a page", () => {
    openReloadedWindow(OVERLAY_OVER_DRAFT);

    expect(screen.getByTestId("app-is-drawn")).toBeTruthy();
    expect(useWhatsNewStore.getState().phase).toBe("closed");
    expectNothingRecorded();
  });

  it.each([
    "/draft/6f9619ff-8b86-4d11-b42d-00cf4fc964ff?historyOverlay=true",
    "/settings-old",
  ])("takes the window first when a reload is on %s", (address) => {
    openReloadedWindow(address);

    expect(screen.queryByTestId("app-is-drawn")).toBeNull();
    expect(useWhatsNewStore.getState().phase).toBe("undecided");
  });

  it("takes the window first in an app that restores the Settings overlay", () => {
    setMobileApp(true);
    openWindow(OVERLAY_OVER_DRAFT);

    expect(screen.queryByTestId("app-is-drawn")).toBeNull();
    expect(useWhatsNewStore.getState().phase).toBe("undecided");
  });

  it("takes the window first when it opens elsewhere", () => {
    openWindow("/");

    expect(screen.queryByTestId("app-is-drawn")).toBeNull();
    expect(useWhatsNewStore.getState().phase).toBe("undecided");
  });
});
