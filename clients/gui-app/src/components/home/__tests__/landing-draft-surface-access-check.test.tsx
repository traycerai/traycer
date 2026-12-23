import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { LandingDraftSurface } from "@/components/home/landing-draft-surface";
import {
  markBrowserGuestTile,
  unmarkBrowserGuestTile,
} from "@/lib/browser-view/guest/persistent-browser-guest-host";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  clearHostDoorState,
  noteHostDoorState,
  useHostDoorStateStore,
} from "@/stores/host/host-door-state-store";
import { createForwardingGuestCatcher } from "./presented-browser-guest-catcher";

const landingFocusMocks = vi.hoisted(() => ({
  systemModalOpen: false,
  shouldYieldAutoFocus: true,
}));

vi.mock("@/providers/draft-surface-hooks", () => ({
  useDraftSurfaceId: () => null,
  useDraftSurfaceIncarnation: () => 0,
}));
vi.mock("@/components/layout/tab-surface-activity-hooks", () => ({
  useTabSurfaceActivity: () => ({ focused: true, visible: false }),
}));
vi.mock("@/components/epic-canvas/pane-activation", () => ({
  usePaneActivationFocusIntent: () => ({
    shouldYieldAutoFocus: () => landingFocusMocks.shouldYieldAutoFocus,
  }),
}));
vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    useRouterState: () => landingFocusMocks.systemModalOpen,
  };
});
vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => false,
}));
vi.mock("@/components/layout/tabs/mobile-strip-form-context", () => ({
  useMobileStripForm: () => null,
  useSideStripDrawnCollapsed: () => true,
}));
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({
    openHistory: vi.fn(),
    openSettings: vi.fn(),
  }),
}));
vi.mock("@/components/home/composer/landing-composer", () => ({
  LandingComposer: () => <div data-testid="landing-composer-fixture" />,
}));
vi.mock("@/components/home/composer/surface-activity-context", () => ({
  SurfaceActivityProvider: ({ children }: { children: ReactNode }) => (
    <>{children}</>
  ),
}));
vi.mock("@/components/home/host-update-banner", () => ({
  HostUpdateBanner: () => <div data-testid="host-update-banner-fixture" />,
}));
vi.mock("@/components/home/home-hero", () => ({ HomeHero: () => null }));
vi.mock("@/components/home/current-tasks-section", () => ({
  CurrentTasksSection: () => null,
}));
vi.mock("@/components/home/landing-appearance-wallpaper", () => ({
  LandingAppearanceWallpaper: () => null,
}));
vi.mock("@/components/home/visible-draft-image-prefetch", () => ({
  LandingVisibleDraftImagePrefetch: () => null,
}));
vi.mock("@/components/onboarding/first-task-guide", () => ({
  FirstTaskLandingGuide: () => null,
}));
vi.mock("@/components/layout/shell/mobile-drawer-history-gate", () => ({
  MobileDrawerTaskPaintReporter: () => null,
}));

const HOST_ID = "landing-surface-host";

function selectWindowHost(): void {
  act(() => {
    useSelectionAuthorityStore.getState().applyKernelSnapshot({
      attached: true,
      targetHostId: HOST_ID,
      effectiveHostId: HOST_ID,
      servingPeer: { kind: "computer", hostId: HOST_ID },
      noPeerPresentation: null,
      leases: [{ hostId: HOST_ID, status: "ready", dead: null }],
      selectionRevision: 1,
    });
    noteHostDoorState({
      hostId: HOST_ID,
      kind: "access-check-delayed",
      detail: null,
    });
  });
}

const GUEST_REGISTRATION_ID = "landing-focus-guest";

function LandingGuestFocusHarness(): ReactNode {
  const guestHostRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const surface = document.querySelector(
      '[data-testid="landing-draft-surface"]',
    );
    const guestHost = guestHostRef.current;
    if (!(surface instanceof HTMLElement) || guestHost === null) return;

    const tile = document.createElement("div");
    markBrowserGuestTile(tile, GUEST_REGISTRATION_ID);
    surface.appendChild(tile);

    guestHost.setAttribute(
      "data-browser-guest-registration",
      GUEST_REGISTRATION_ID,
    );
    guestHost.setAttribute("data-browser-guest-state", "presented");
    const webview = document.createElement("webview");
    webview.tabIndex = 0;
    // Native guests send focus without focusin; keep jsdom's synthetic bubble out of the document.
    webview.addEventListener("focusin", (event) => event.stopPropagation());
    guestHost.appendChild(webview);
    const catcher = createForwardingGuestCatcher(webview);
    catcher.dataset.testid = "guest-key-catcher";
    guestHost.appendChild(catcher);

    return () => {
      unmarkBrowserGuestTile(tile, GUEST_REGISTRATION_ID);
      tile.remove();
      webview.remove();
    };
  }, []);

  return (
    <>
      <LandingDraftSurface />
      <div ref={guestHostRef} />
      <button type="button" data-testid="system-modal-focus-target">
        Modal focus target
      </button>
    </>
  );
}

afterEach(() => {
  cleanup();
  landingFocusMocks.systemModalOpen = false;
  landingFocusMocks.shouldYieldAutoFocus = true;
  useSelectionAuthorityStore.getState().reset();
  useHostDoorStateStore.setState({ byHost: new Map() });
});

describe("LandingDraftSurface access-check notice", () => {
  it("mounts board C2's quiet line in the real landing surface and clears it", () => {
    selectWindowHost();
    render(<LandingDraftSurface />);

    const surface = screen.getByTestId("landing-draft-surface");
    const banner = within(surface).getByTestId("host-update-banner-fixture");
    const notice = within(surface).getByTestId("access-check-notice");
    expect(notice.textContent).toBe(
      "Access checks are delayed. You can keep working.",
    );
    expect(
      banner.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeGreaterThan(0);
    expect(within(notice).queryByRole("button")).toBeNull();

    act(() => {
      clearHostDoorState(HOST_ID);
    });
    expect(within(surface).queryByTestId("access-check-notice")).toBeNull();
  });
});

describe("LandingDraftSurface focus after Settings or History", () => {
  it("returns focus from the guest key catcher to its presented browser page after the system modal closes", () => {
    landingFocusMocks.shouldYieldAutoFocus = false;
    const view = render(<LandingGuestFocusHarness />);
    const surface = screen.getByTestId("landing-draft-surface");
    const webview = document.querySelector("webview");
    if (!(webview instanceof HTMLElement)) {
      throw new Error("expected landing guest webview");
    }

    const catcher = screen.getByTestId("guest-key-catcher");
    HTMLElement.prototype.focus.call(catcher);
    expect(document.activeElement).toBe(catcher);

    landingFocusMocks.systemModalOpen = true;
    view.rerender(<LandingGuestFocusHarness />);
    screen.getByTestId("system-modal-focus-target").focus();

    landingFocusMocks.systemModalOpen = false;
    view.rerender(<LandingGuestFocusHarness />);

    expect(surface.contains(webview)).toBe(false);
    expect(document.activeElement).toBe(webview);
  });
});
