import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { draftTabModule } from "@/stores/tabs/kinds/draft";
import type { HeaderTab } from "@/stores/tabs/types";

// The task surface's code, loaded when the test says.
const epicSurfaceLoad = vi.hoisted(() => ({
  release: null as (() => void) | null,
}));
vi.mock("@/stores/tabs/kinds/epic", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/stores/tabs/kinds/epic")>();
  return {
    ...actual,
    preloadEpicSurface: () =>
      new Promise<void>((resolve) => {
        epicSurfaceLoad.release = resolve;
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

  it("draws nothing until the task surface's code is loaded too, then draws", async () => {
    render(draftTabModule.descriptor.surface.render(DRAFT_TAB));
    await vi.waitFor(() => {
      expect(epicSurfaceLoad.release).not.toBeNull();
    });
    expect(screen.queryByTestId("draft-surface")).toBeNull();

    await act(async () => {
      epicSurfaceLoad.release?.();
      await Promise.resolve();
    });

    expect(await screen.findByTestId("draft-surface")).toBeTruthy();
  });
});
