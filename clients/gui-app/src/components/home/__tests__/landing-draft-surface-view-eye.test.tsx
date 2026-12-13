/**
 * The view eye on the New task and New factory surface: at the right end of
 * the landing composer's footer row, and nowhere else on the page.
 */
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import {
  isOpenLandingDraft,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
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

vi.mock("@/components/task-bots/intro-conversation", () => ({
  NewFactoryHero: () => <div data-testid="intro-draft-hero" />,
}));

vi.mock("@/components/home/composer/landing-composer", () => ({
  LandingComposer: (props: {
    readonly workspaceControls: (disabled: boolean) => ReactNode;
  }) => (
    <div data-testid="landing-composer">
      <ComposerWorkspaceRow
        workspaceControls={props.workspaceControls(false)}
      />
    </div>
  ),
}));

vi.mock(
  "@/components/home/host-workspace-selector/host-workspace-selector",
  () => ({
    HostWorkspaceSelector: () => <span data-testid="picker">picker</span>,
  }),
);

vi.mock("@/components/home/home-hero", () => ({
  HomeHero: () => <div data-testid="home-hero" />,
}));

vi.mock("@/components/home/current-tasks-section", () => ({
  CurrentTasksSection: () => <div data-testid="current-tasks-section" />,
}));

vi.mock("@/components/home/host-update-banner", () => ({
  HostUpdateBanner: () => <div data-testid="update-banner" />,
}));

vi.mock("@/components/home/landing-appearance-wallpaper", () => ({
  LandingAppearanceWallpaper: () => null,
}));

vi.mock("@/components/onboarding/first-task-guide", () => ({
  FirstTaskLandingGuide: () => null,
}));

import { LandingDraftSurface } from "@/components/home/landing-draft-surface";
import { ComposerWorkspaceRow } from "@/components/home/composer/composer-workspace-mode-row";
import { setNewBotsDetailedView } from "@/stores/courier/courier-detailed-view-store";

function setViewportWidth(width: number): void {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: width,
  });
  window.dispatchEvent(new Event("resize"));
}

let draftCount = 0;

function makeDraft(kind: "task" | "factory"): string {
  const id = `draft-eye-${String(++draftCount)}`;
  useLandingDraftStore.getState().createDraftWithId(id, null);
  useLandingDraftStore.getState().setDraftIntro(id, {
    kind,
    environment: {
      id: "personal",
      bucket: "personal",
      ownerId: null,
      hostId: null,
    },
    badgeColor: null,
    openedAt: 1,
    accountId: null,
    hostId: null,
  });
  return id;
}

beforeEach(() => {
  useLandingDraftStore.setState({
    drafts: [],
    activeDraftId: null,
    pendingLandingDraftId: null,
  });
  setNewBotsDetailedView(false);
});

afterEach(() => {
  cleanup();
  setViewportWidth(1280);
  setNewBotsDetailedView(false);
  useSettingsStore.setState({ showGreeting: true, showRecentHistory: true });
  for (const draft of useLandingDraftStore.getState().drafts) {
    useLandingDraftStore.getState().deleteDraft(draft.id);
  }
});

describe("the view eye on the landing surface", () => {
  it.each([
    ["New task", "task", 1280],
    ["New task on a phone", "task", 390],
    ["New factory", "factory", 1280],
  ] as const)(
    "%s: is one eye, in the composer's footer row, after the workspace picker",
    (_name, kind, width) => {
      setViewportWidth(width);
      render(
        <DraftSurfaceContext.Provider value={makeDraft(kind)}>
          <LandingDraftSurface />
        </DraftSurfaceContext.Provider>,
      );

      const eyes = screen.getAllByTestId("courier-detailed-view-toggle");
      expect(eyes).toHaveLength(1);
      const composer = screen.getByTestId("landing-composer");
      expect(composer.contains(eyes[0])).toBe(true);
      expect(
        screen.getByTestId("picker").compareDocumentPosition(eyes[0]) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(eyes[0].className).not.toContain("absolute");
    },
  );

  it("leaves the banner block as it was, with no room kept for a floating eye", () => {
    render(
      <DraftSurfaceContext.Provider value={makeDraft("task")}>
        <LandingDraftSurface />
      </DraftSurfaceContext.Provider>,
    );

    const block = screen.getByTestId("update-banner").parentElement;
    expect(block?.className).not.toContain("pt-11");
    expect(
      block?.parentElement?.contains(
        screen.getAllByTestId("courier-detailed-view-toggle")[0],
      ),
    ).toBe(false);
  });
});
