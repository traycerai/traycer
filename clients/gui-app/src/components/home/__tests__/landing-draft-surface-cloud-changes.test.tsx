import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import { cloudDraftChanges } from "@/lib/drafts/cloud-draft-changes";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { useServedByCloud } from "@/lib/host/serving-decision";
import { useAuthStore } from "@/stores/auth/auth-store";

vi.mock("@/providers/draft-surface-hooks", () => ({
  useDraftSurfaceId: () => null,
  useDraftSurfaceIncarnation: () => 0,
}));
vi.mock("@/components/layout/tab-surface-activity-hooks", () => ({
  useTabSurfaceActivity: () => ({ focused: true, visible: true }),
}));
vi.mock("@/components/epic-canvas/pane-activation", () => ({
  usePaneActivationFocusIntent: () => ({
    shouldYieldAutoFocus: () => true,
  }),
}));
vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    useRouterState: () => false,
  };
});
vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => false,
}));
vi.mock("@/components/layout/tabs/mobile-strip-form-context", () => ({
  useMobileStripForm: () => null,
}));
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({
    openHistory: vi.fn(),
    openSettings: vi.fn(),
  }),
}));
vi.mock("@/components/home/composer/landing-composer", () => ({
  LandingComposer: () => null,
}));
vi.mock("@/components/home/composer/surface-activity-context", () => ({
  SurfaceActivityProvider: ({ children }: { readonly children: ReactNode }) => (
    <>{children}</>
  ),
}));
vi.mock("@/components/home/host-update-banner", () => ({
  HostUpdateBanner: () => null,
}));
vi.mock("@/components/home/access-check-notice", () => ({
  AccessCheckNotice: () => null,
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

import { LandingDraftSurface } from "@/components/home/landing-draft-surface";

const COMPUTER = {
  hostId: "landing-surface-host",
  kind: "remote",
  teamOwned: false,
  route: "relay",
} as const;
const VIEWER = "viewer";

describe("LandingDraftSurface cloud draft changes stream", () => {
  let queryClient: QueryClient;
  let stream: FakeStreamClient;

  beforeEach(() => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: VIEWER, username: VIEWER },
    });
    queryClient = new QueryClient();
    stream = new FakeStreamClient(true);
    cloudDraftChanges.setStreamClient(stream, VIEWER);
  });

  afterEach(() => {
    cleanup();
    cloudDraftChanges.setStreamClient(null, null);
    queryClient.clear();
    useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  });

  function renderSurface() {
    return render(
      <QueryClientProvider client={queryClient}>
        <LandingDraftSurface />
      </QueryClientProvider>,
    );
  }

  it("opens no changes stream when a computer serves the visible Start page", () => {
    mountTestSelectionAuthority({
      hosts: [COMPUTER],
      readyComputers: [COMPUTER.hostId],
      pool: "ready",
    });
    renderSurface();

    expect(renderHook(() => useServedByCloud()).result.current).toBe(false);
    expect(stream.subscribes).toEqual([]);
  });

  it("holds the changes stream while Traycer cloud serves the visible Start page", () => {
    mountTestSelectionAuthority({
      hosts: [],
      readyComputers: [],
      pool: "ready",
    });
    renderSurface();

    expect(stream.subscribes).toEqual([
      { method: "drafts.subscribeChanges", params: {} },
    ]);
  });
});
