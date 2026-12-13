/**
 * The controls that stage something on a draft before it opens (Settings'
 * Sandboxes New task, a sandbox row's action, open on landing, the automation
 * terminal) or open it in a tab group (New tab in group) all activate
 * `openNewEpicIntent()`. That is the plain new draft: no new-task marker. The
 * surface opens it as a new task: the start page, with no bot greeting.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type {
  NavigateOptions,
  UseNavigateResult,
} from "@tanstack/react-router";
import { openNewEpicIntent } from "@/lib/commands/actions/new-epic";
import {
  __resetTabNavigationControllerForTesting,
  activateTabIntent,
} from "@/lib/tab-navigation";
import {
  __resetTabSyncCoordinatorForTesting,
  installTabSyncCoordinator,
} from "@/lib/tab-sync/tab-sync-coordinator";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  isOpenLandingDraft,
  useActiveLandingDraftShell,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { useTabsStore } from "@/stores/tabs/store";
import { DraftSurfaceProvider } from "@/providers/draft-surface-provider";
import { LandingDraftSurface } from "@/components/home/landing-draft-surface";

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    useRouterState: ({
      select,
    }: {
      select: (state: {
        location: { search: Record<string, unknown> };
      }) => unknown;
    }) => select({ location: { search: {} } }),
  };
});

vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({
    openSettings: () => undefined,
    openHistory: () => undefined,
    close: () => undefined,
    setSection: () => undefined,
  }),
}));

vi.mock("@/components/home/composer/landing-composer", () => ({
  LandingComposer: ({ draftId }: { draftId: string | null }) => (
    <div data-testid="landing-composer">{draftId}</div>
  ),
}));

vi.mock("@/components/home/home-hero", () => ({
  HomeHero: () => <div data-testid="home-hero" />,
}));

vi.mock("@/components/home/current-tasks-section", () => ({
  CurrentTasksSection: () => null,
}));

vi.mock("@/components/home/host-update-banner", () => ({
  HostUpdateBanner: () => null,
}));

vi.mock("@/components/home/landing-appearance-wallpaper", () => ({
  LandingAppearanceWallpaper: () => null,
}));

vi.mock("@/components/onboarding/first-task-guide", () => ({
  FirstTaskLandingGuide: () => null,
}));

function resetStores(): void {
  useTabsStore.setState({
    version: 2,
    items: [],
    activeItemId: null,
    stripOrder: [],
    systemTabs: { history: null, settings: null },
  });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useLandingDraftStore.setState({
    drafts: [],
    activeDraftId: null,
    pendingLandingDraftId: null,
  });
  __resetTabSyncCoordinatorForTesting();
  __resetTabNavigationControllerForTesting();
}

function makeNavigate(): UseNavigateResult<string> {
  return ((_options: NavigateOptions) =>
    new Promise<void>(() => undefined)) as UseNavigateResult<string>;
}

function BoundLandingSurface() {
  const { draftId } = useActiveLandingDraftShell();
  return (
    <DraftSurfaceProvider draftId={draftId}>
      <LandingDraftSurface />
    </DraftSurfaceProvider>
  );
}

beforeEach(async () => {
  resetStores();
  installTabSyncCoordinator({ readyPromise: Promise.resolve() });
  await Promise.resolve();
  await Promise.resolve();
});

afterEach(() => {
  cleanup();
  resetStores();
});

describe("a draft opened through openNewEpicIntent", () => {
  it("is a plain new draft, with no marker as a new task or factory", () => {
    activateTabIntent(makeNavigate(), openNewEpicIntent(), undefined);

    const open = useLandingDraftStore
      .getState()
      .drafts.filter(isOpenLandingDraft);
    expect(open).toHaveLength(1);
    expect(open[0].intro).toBeUndefined();
  });

  it("opens on the start page, with no bot greeting", () => {
    activateTabIntent(makeNavigate(), openNewEpicIntent(), undefined);

    const { container } = render(<BoundLandingSurface />);

    expect(screen.getByTestId("home-hero")).toBeTruthy();
    expect(screen.queryByTestId("intro-draft-hero")).toBeNull();
    expect(
      container.querySelector('[data-composer-placement="top"]'),
    ).not.toBeNull();
  });

  it("opens in a tab group the same way", () => {
    activateTabIntent(
      makeNavigate(),
      { ...openNewEpicIntent(), groupId: "group-1" },
      undefined,
    );

    const open = useLandingDraftStore
      .getState()
      .drafts.filter(isOpenLandingDraft);
    expect(open).toHaveLength(1);
    expect(open[0].intro).toBeUndefined();
  });
});
