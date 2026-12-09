/**
 * What the landing surface greets a draft with: the bot's greeting, always.
 * The start page it replaced (a time-of-day greeting, the Current tasks list,
 * the phone's View history and Customize start page buttons) is not drawn.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import {
  isOpenLandingDraft,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { DraftSurfaceContext } from "@/providers/draft-surface-context";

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

function renderSurface(draftId: string): void {
  render(
    <DraftSurfaceContext.Provider value={draftId}>
      <LandingDraftSurface />
    </DraftSurfaceContext.Provider>,
  );
}

let draftCount = 0;

/** A draft row in the store, marked or not, and its id. */
function makeDraft(intro: "none" | "task" | "factory"): string {
  // A new id each time: a deleted draft's id is retired, and is not drawn.
  const id = `draft-greeted-${String(++draftCount)}`;
  useLandingDraftStore.getState().createDraftWithId(id, null);
  if (intro !== "none") {
    useLandingDraftStore.getState().setDraftIntro(id, {
      kind: intro,
      environment: {
        id: "personal",
        bucket: "personal",
        ownerId: null,
        hostId: null,
      },
      badgeColor: intro === "factory" ? "green" : null,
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
  for (const draft of useLandingDraftStore.getState().drafts) {
    useLandingDraftStore.getState().deleteDraft(draft.id);
  }
});

describe("the landing surface's greeting", () => {
  it("greets a draft no control marked as a new task, by the bot", () => {
    const id = makeDraft("none");

    renderSurface(id);

    const hero = screen.getByTestId("intro-draft-hero");
    expect(hero.textContent).toContain("New bot");
    expect(hero.textContent).not.toContain("New factory");
  });

  it("greets a draft marked as a new task the same way", () => {
    const id = makeDraft("task");

    renderSurface(id);

    expect(screen.getByTestId("intro-draft-hero").textContent).toContain(
      "New bot",
    );
  });

  it("greets a draft marked as a factory with the factory's greeting", () => {
    const id = makeDraft("factory");

    renderSurface(id);

    const hero = screen.getByTestId("intro-draft-hero");
    expect(hero.textContent).toContain("New factory");
  });

  it("greets a surface bound to no draft yet as a new task", () => {
    render(
      <DraftSurfaceContext.Provider value={null}>
        <LandingDraftSurface />
      </DraftSurfaceContext.Provider>,
    );

    expect(screen.getByTestId("intro-draft-hero").textContent).toContain(
      "New bot",
    );
  });

  it.each([
    { label: "desktop", width: DESKTOP_WIDTH },
    { label: "phone", width: PHONE_WIDTH },
  ])("draws none of the old start page on $label widths", ({ width }) => {
    setViewportWidth(width);
    const id = makeDraft("none");

    renderSurface(id);

    expect(screen.queryByText(/good (morning|afternoon|evening)/i)).toBeNull();
    expect(screen.queryByText(/where shall we start/i)).toBeNull();
    expect(screen.queryByTestId("current-tasks-section")).toBeNull();
    expect(screen.queryByText("Current tasks")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /customize start page/i }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /view history/i })).toBeNull();
    expect(screen.getByTestId("intro-draft-hero")).toBeTruthy();
  });

  it("changes to the factory greeting when the draft is marked as a factory after it is drawn", () => {
    const id = makeDraft("none");
    renderSurface(id);
    expect(screen.getByTestId("intro-draft-hero").textContent).toContain(
      "New bot",
    );

    act(() => {
      useLandingDraftStore.getState().setDraftIntro(id, {
        kind: "factory",
        environment: {
          id: "personal",
          bucket: "personal",
          ownerId: null,
          hostId: null,
        },
        badgeColor: "green",
        openedAt: 2,
        accountId: null,
        hostId: null,
      });
    });

    expect(screen.getByTestId("intro-draft-hero").textContent).toContain(
      "New factory",
    );
    expect(isOpenLandingDraft(useLandingDraftStore.getState().drafts[0])).toBe(
      true,
    );
  });
});
