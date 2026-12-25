import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";

const navigationMock = vi.hoisted(() => ({
  failed: false,
  listener: null as (() => void) | null,
  canStart: false,
  tabHostDrawsPage: false,
  authStatus: "unverified" as "unverified" | "signed-in" | "signed-out",
  activated: false,
  noted: false,
  navigate: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigationMock.navigate,
  useRouterState: (options: {
    readonly select: (state: {
      readonly location: { readonly state: unknown };
    }) => unknown;
  }) => options.select({ location: { state: { __TSR_key: "draft-new" } } }),
}));

vi.mock("@/lib/tab-navigation", () => ({
  tabNavigationController: {
    hasHydrated: () => true,
    activatePendingLandingNewTask: () => {
      navigationMock.activated = true;
      return true;
    },
  },
  subscribeTabNavigationResolutionFailure: (listener: () => void) => {
    navigationMock.listener = listener;
    return () => {
      navigationMock.listener = null;
    };
  },
  tabNavigationResolutionFailed: () => navigationMock.failed,
}));

vi.mock("@/hooks/auth/use-shell-local-plane-admission", () => ({
  useShellLocalPlaneAdmission: () => ({
    admitted: navigationMock.authStatus !== "signed-out",
  }),
  resolveShellLocalPlaneAdmission: (status: string) => ({
    admitted: status !== "signed-out",
  }),
}));
vi.mock("@/providers/windows-bridge-context", () => ({
  useWindowsBridgeHydrated: () => true,
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => null,
}));
vi.mock("@/stores/auth/auth-store", () => ({
  useAuthStore: Object.assign(
    (select: (state: { status: string }) => boolean) =>
      select({ status: navigationMock.authStatus }),
    {
      getState: () => ({
        status: navigationMock.authStatus,
        hostRefusedHeldBearer: false,
      }),
    },
  ),
}));
vi.mock("@/stores/tabs/desktop-tabs-persistence", () => ({
  subscribeDesktopRestoredRoute: () => () => undefined,
  desktopRestoredRouteRevision: () => 0,
  desktopPendingLandingStartAdmission: () =>
    navigationMock.canStart ? 1 : null,
  noteDesktopStartupNavigation: () => {
    navigationMock.noted = true;
  },
}));

vi.mock("@/components/layout/use-tab-host-draws-page", () => ({
  useTabHostDrawsPage: () => navigationMock.tabHostDrawsPage,
}));

vi.mock("@/components/layout/root-landing-page", () => ({
  RootLandingPage: () => <div data-testid="draft-new-fallback" />,
}));

import { DraftNewRoute } from "@/routes/draft-new-route-components";

afterEach(() => {
  cleanup();
  navigationMock.failed = false;
  navigationMock.listener = null;
  navigationMock.canStart = false;
  navigationMock.tabHostDrawsPage = false;
  navigationMock.authStatus = "unverified";
  navigationMock.activated = false;
  navigationMock.noted = false;
});

describe("DraftNewRoute", () => {
  it("renders a passive progress surface while the root bridge resolves the entry", () => {
    const view = render(<DraftNewRoute />);
    expect(view.container.firstElementChild).not.toBeNull();
    expect(view.queryByTestId("draft-new-fallback")).toBeNull();
  });

  it("puts no element over the page the tab host draws", () => {
    navigationMock.tabHostDrawsPage = true;
    const view = render(<DraftNewRoute />);
    expect(view.container.childElementCount).toBe(0);
  });

  it("renders the deterministic fallback after the controller exhausts correction", () => {
    navigationMock.failed = true;
    const view = render(<DraftNewRoute />);
    expect(view.getByTestId("draft-new-fallback")).toBeDefined();
  });

  it.each(["unverified", "signed-in"] as const)(
    "offers an explicit new task while an admitted %s landing restore waits",
    (status) => {
      navigationMock.authStatus = status;
      navigationMock.canStart = true;
      const view = render(<DraftNewRoute />);
      expect(navigationMock.activated).toBe(false);
      fireEvent.click(view.getByRole("button", { name: "New task" }));
      expect(navigationMock.activated).toBe(true);
      expect(navigationMock.noted).toBe(true);
    },
  );

  it("refuses a click after local-plane admission is lost", () => {
    navigationMock.authStatus = "signed-in";
    navigationMock.canStart = true;
    const view = render(<DraftNewRoute />);
    navigationMock.authStatus = "signed-out";
    fireEvent.click(view.getByRole("button", { name: "New task" }));
    expect(navigationMock.activated).toBe(false);
    expect(navigationMock.noted).toBe(false);
  });

  it("refuses a click when the displayed admission has been revoked", () => {
    navigationMock.canStart = true;
    const view = render(<DraftNewRoute />);
    navigationMock.canStart = false;
    fireEvent.click(view.getByRole("button", { name: "New task" }));
    expect(navigationMock.activated).toBe(false);
    expect(navigationMock.noted).toBe(false);
  });
});
