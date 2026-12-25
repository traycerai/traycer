/**
 * What the landing surface draws for a draft: the start page for a new task
 * (the time-of-day hero, Current tasks under the box and the Customize
 * button, or on a phone View history).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import {
  isOpenLandingDraft,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { DraftSurfaceContext } from "@/providers/draft-surface-context";
import { APPEARANCE } from "@/components/settings/panels/appearance-settings.definitions";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import type { OpenSettingsModalOpts } from "@/stores/tabs/system-overlay-types";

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
  HomeHero: () => <div data-landing-hero data-testid="home-hero" />,
}));

vi.mock("@/components/home/current-tasks-section", () => ({
  CurrentTasksSection: () => <div data-testid="current-tasks-section" />,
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

import { LandingDraftSurface } from "@/components/home/landing-draft-surface";

const PHONE_WIDTH = 390;
const DESKTOP_WIDTH = 1280;

function setViewportWidth(width: number): void {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: width,
  });
  window.dispatchEvent(new Event("resize"));
}

let draftCount = 0;

/** A draft row in the store, marked or not, and its id. */
function makeDraft(intro: "none" | "task"): string {
  // A new id each time: a deleted draft's id is retired, and is not drawn.
  const id = `draft-greeted-${String(++draftCount)}`;
  useLandingDraftStore.getState().createDraftWithId(id, null);
  if (intro !== "none") {
    useLandingDraftStore.getState().setDraftIntro(id, {
      kind: "task",
      badgeColor: null,
      openedAt: 1,
      accountId: null,
      hostId: null,
    });
  }
  return id;
}

beforeEach(() => {
  useLandingDraftStore.setState({
    drafts: [],
    activeDraftId: null,
    pendingLandingDraftId: null,
  });
});

afterEach(() => {
  cleanup();
  setViewportWidth(DESKTOP_WIDTH);
  useAuthStore.getState().setSignedOut();
  useSettingsStore.setState({ showGreeting: true, showRecentHistory: true });
  for (const draft of useLandingDraftStore.getState().drafts) {
    useLandingDraftStore.getState().deleteDraft(draft.id);
  }
});

const PLACEMENT = "[data-composer-placement]";
const CUSTOMIZE = { name: "Customize start page" };

function placementOf(container: HTMLElement): string | null {
  return (
    container
      .querySelector(PLACEMENT)
      ?.getAttribute("data-composer-placement") ?? null
  );
}

function renderIn(draftId: string | null): HTMLElement {
  return render(
    <DraftSurfaceContext.Provider value={draftId}>
      <LandingDraftSurface />
    </DraftSurfaceContext.Provider>,
  ).container;
}

/** The start page: the hero above the box, the task list beneath it. */
function expectStartPage(container: HTMLElement): void {
  expect(screen.getByTestId("home-hero")).toBeTruthy();
  expect(screen.queryByText("New bot")).toBeNull();
  expect(placementOf(container)).toBe("top");
  expect(screen.getByTestId("landing-composer")).toBeTruthy();
}

describe("the landing surface's start page", () => {
  it.each([{ intro: "none" as const }, { intro: "task" as const }])(
    "draws the start page for a draft marked $intro: the hero, Current tasks and Customize",
    ({ intro }) => {
      const container = renderIn(makeDraft(intro));

      expectStartPage(container);
      expect(screen.getByTestId("current-tasks-section")).toBeTruthy();
      expect(screen.getByRole("button", CUSTOMIZE)).toBeTruthy();
      expect(screen.queryByTestId("home-view-history")).toBeNull();
    },
  );

  it("draws the start page for a surface bound to no draft yet", () => {
    expectStartPage(renderIn(null));
  });

  it("draws View history instead of Current tasks, and no Customize, on a phone", () => {
    setViewportWidth(PHONE_WIDTH);

    const container = renderIn(makeDraft("none"));

    expectStartPage(container);
    expect(screen.getByTestId("home-view-history")).toBeTruthy();
    expect(screen.queryByTestId("current-tasks-section")).toBeNull();
    expect(screen.queryByRole("button", CUSTOMIZE)).toBeNull();
  });

  it("hides only the hero when the greeting is off", () => {
    useSettingsStore.setState({ showGreeting: false });

    const container = renderIn(makeDraft("none"));

    expect(placementOf(container)).toBe("top");
    expect(
      screen.getByTestId("home-hero").closest("section")?.className,
    ).toContain("invisible");
    expect(screen.getByTestId("current-tasks-section")).toBeTruthy();
  });

  it("centres the box and draws no task list when the greeting and the list are both off", () => {
    useSettingsStore.setState({
      showGreeting: false,
      showRecentHistory: false,
    });

    const container = renderIn(makeDraft("none"));

    expect(placementOf(container)).toBe("centered");
    expect(screen.queryByTestId("current-tasks-section")).toBeNull();
  });
});

describe("the landing surface's draft marked after it is drawn", () => {
  it("stays on the start page, without remounting the composer, when it is marked as a new task", () => {
    const id = makeDraft("none");
    const container = renderIn(id);
    expectStartPage(container);
    const composer = screen.getByTestId("landing-composer");

    act(() => {
      useLandingDraftStore.getState().setDraftIntro(id, {
        kind: "task",
        badgeColor: null,
        openedAt: 2,
        accountId: null,
        hostId: null,
      });
    });

    expectStartPage(container);
    expect(screen.getByTestId("landing-composer")).toBe(composer);
    expect(isOpenLandingDraft(useLandingDraftStore.getState().drafts[0])).toBe(
      true,
    );
  });
});

describe("Customize start page", () => {
  function publishOpener(openSettings: (opts: OpenSettingsModalOpts) => void) {
    setSystemTabModalApi({
      active: null,
      openSettings,
      openHistory: () => undefined,
      close: () => undefined,
      setSection: () => undefined,
      isOverlayActive: () => false,
    });
  }

  afterEach(() => {
    setSystemTabModalApi(null);
    useSettingsSearchStore.setState({ pendingReveal: null });
  });

  it("opens Customization on the start page's settings", () => {
    const openSettings = vi.fn<(opts: OpenSettingsModalOpts) => void>();
    publishOpener(openSettings);
    renderIn(makeDraft("none"));

    fireEvent.click(screen.getByRole("button", CUSTOMIZE));

    expect(openSettings).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ section: "appearance" }),
    );
    expect(useSettingsSearchStore.getState().pendingReveal).toMatchObject({
      section: "appearance",
      anchor: APPEARANCE.definitions.wallpaper.anchor,
    });
  });

  it("asks for no landing once opening Settings is refused", () => {
    publishOpener((opts) => opts.onRejected?.());
    renderIn(makeDraft("none"));

    fireEvent.click(screen.getByRole("button", CUSTOMIZE));

    expect(useSettingsSearchStore.getState().pendingReveal).toBeNull();
  });
});
