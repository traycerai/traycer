/**
 * The landing surface's binding to its draft. Row heights and the editor cap
 * are layout, measured in `browser-tests/landing-draft-surface-cap.spec.ts`.
 */
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";

import type {
  LandingDraftRetirementSnapshot,
  LandingSendsRequest,
  LandingSendsResponse,
} from "@traycer-clients/shared/landing-send-operations";
import { installDesktopLandingSends } from "@/lib/persist/landing-sends-port";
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
  IntroDraftHero: () => <div data-testid="intro-draft-hero" />,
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

afterEach(() => {
  cleanup();
});

it("rebinds the mounted landing composer on retirement readiness without per-draft IPC", () => {
  const listeners = new Set<
    (snapshot: LandingDraftRetirementSnapshot) => void
  >();
  const call = vi.fn((request: LandingSendsRequest): LandingSendsResponse => {
    if (request.kind === "retirement-view")
      return {
        kind: "retirement-view",
        snapshot: { revision: 1, retiredIds: [] },
      };
    if (request.kind === "allocate-draft")
      return {
        kind: "draft-allocated",
        draftId: "fixture-fresh",
        heldRevision: null,
      };
    return { kind: "unavailable", reason: "unexpected query" };
  });
  installDesktopLandingSends({
    call,
    onChange: () => ({ dispose: () => undefined }),
    onRetirementsChange: (listener) => {
      listeners.add(listener);
      return {
        dispose: () => {
          listeners.delete(listener);
        },
      };
    },
  });
  const publish = (snapshot: LandingDraftRetirementSnapshot): void => {
    act(() => {
      for (const listener of listeners) listener(snapshot);
    });
  };
  render(
    <DraftSurfaceContext.Provider value="saved">
      <LandingDraftSurface />
    </DraftSurfaceContext.Provider>,
  );
  const shown = () => screen.getByTestId("landing-composer").textContent;
  expect(shown()).toBe("saved");
  publish({ revision: 2, retiredIds: null });
  expect(shown()).toBe("");
  publish({ revision: 3, retiredIds: [] });
  expect(shown()).toBe("saved");
  publish({ revision: 4, retiredIds: ["saved"] });
  expect(shown()).toBe("");
  expect(
    call.mock.calls.some(([request]) => request.kind === "check-draft"),
  ).toBe(false);
});
