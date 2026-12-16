import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { draftTabModule } from "@/stores/tabs/kinds/draft";
import { preloadEpicSurface } from "@/stores/tabs/kinds/epic";
import type { HeaderTab } from "@/stores/tabs/types";

// The task surface's code, which stays unloaded or fails to load.
const epicSurfaceLoad = vi.hoisted(() => ({
  settle: null as ((failed: boolean) => void) | null,
}));
vi.mock("@/stores/tabs/kinds/epic", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/stores/tabs/kinds/epic")>();
  return {
    ...actual,
    preloadEpicSurface: () =>
      new Promise<void>((resolve, reject) => {
        epicSurfaceLoad.settle = (failed) => {
          if (failed) reject(new Error("chunk missing"));
          else resolve();
        };
      }),
  };
});
vi.mock("@/components/home/landing-draft-surface", () => ({
  LandingDraftSurface: () => <div data-testid="draft-surface" />,
}));
vi.mock("@/providers/draft-surface-provider", () => ({
  DraftSurfaceProvider: (props: { readonly children: React.ReactNode }) =>
    props.children,
}));

const DRAFT_TAB: HeaderTab = {
  kind: "draft",
  id: "draft-a",
  route: "/draft/draft-a",
  name: "New task",
  icon: null,
  canDuplicate: false,
  canOpenInNewWindow: true,
  appearance: null,
};

describe("a Start Page's surface", () => {
  afterEach(() => {
    cleanup();
  });

  it("draws while the task surface's code is still loading", async () => {
    render(draftTabModule.descriptor.surface.render(DRAFT_TAB));

    expect(await screen.findByTestId("draft-surface")).toBeTruthy();
  });

  it("draws and stays drawn when the task surface's code fails to load", async () => {
    render(draftTabModule.descriptor.surface.render(DRAFT_TAB));
    expect(await screen.findByTestId("draft-surface")).toBeTruthy();

    await act(async () => {
      const load = preloadEpicSurface();
      epicSurfaceLoad.settle?.(true);
      await load.catch(() => undefined);
    });

    expect(screen.getByTestId("draft-surface")).toBeTruthy();
  });
});
