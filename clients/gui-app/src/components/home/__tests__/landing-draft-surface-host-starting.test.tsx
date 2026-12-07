/**
 * The Start page's workspace row browses and prepares folders on its host, so
 * it waits while the host is still starting (`startPageBeforeHost`).
 */
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import {
  HostReadinessControllerContext,
  useHostReadinessController,
} from "@/components/layout/host-readiness-controller-context";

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

vi.mock("@/components/home/home-hero", () => ({
  HomeHero: () => null,
}));

vi.mock("@/components/home/composer/landing-composer", () => ({
  LandingComposer: ({
    workspaceControls,
  }: {
    workspaceControls: (disabled: boolean) => ReactNode;
  }) => <div>{workspaceControls(false)}</div>,
}));

vi.mock(
  "@/components/home/host-workspace-selector/host-workspace-selector",
  () => ({
    HostWorkspaceSelector: ({ disabled }: { disabled: boolean }) => (
      <button type="button" disabled={disabled}>
        Workspace
      </button>
    ),
  }),
);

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

import { LandingDraftSurface } from "@/components/home/landing-draft-surface";

function WindowHostLatches(props: {
  readonly hasBeenDefaultHostReady: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const base = useHostReadinessController();
  return (
    <HostReadinessControllerContext.Provider
      value={{
        ...base,
        openedBeforeHost: true,
        hasBeenDefaultHostReady: props.hasBeenDefaultHostReady,
      }}
    >
      {props.children}
    </HostReadinessControllerContext.Provider>
  );
}

function workspaceButton(): HTMLButtonElement {
  return screen.getByRole<HTMLButtonElement>("button", { name: "Workspace" });
}

afterEach(() => {
  cleanup();
});

describe("LandingDraftSurface workspace row", () => {
  it("is disabled while the Start page waits for its host", () => {
    render(
      <WindowHostLatches hasBeenDefaultHostReady={false}>
        <LandingDraftSurface />
      </WindowHostLatches>,
    );

    expect(workspaceButton().disabled).toBe(true);
  });

  it("is enabled once the host has been ready", () => {
    render(
      <WindowHostLatches hasBeenDefaultHostReady>
        <LandingDraftSurface />
      </WindowHostLatches>,
    );

    expect(workspaceButton().disabled).toBe(false);
  });
});
