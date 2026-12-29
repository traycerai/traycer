import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CanvasPageError } from "@/lib/sandbox/canvas-bridge";
import { ArtifactExpansion } from "@/components/artifacts/artifact-expansion";
import { TooltipProvider } from "@/components/ui/tooltip";
import { CanvasFullscreen } from "../canvas-fullscreen";
import type { CanvasFrameEvents } from "../canvas-frame";
import { snapshotFromFixture } from "./canvas-fixtures";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const BOARD = { x: 0, y: 0, w: 320, h: 240 };
const snapshot = snapshotFromFixture({
  pages: [{ id: "page-1", name: "Page 1" }],
  boards: { "home.html": { ...BOARD, title: "Home screen" } },
  notes: {},
  order: ["home.html"],
});

const BOOM: CanvasPageError = { message: "boom in the page", stack: null };

function fullscreenHeader(
  path: string,
  errors: Readonly<Record<string, CanvasPageError | null | undefined>>,
  onAddError: CanvasFrameEvents["onAddError"],
): ReactNode {
  const events: CanvasFrameEvents = {
    onBridge: () => undefined,
    onStatus: () => undefined,
    onEditPointer: () => undefined,
    onAddError,
  };
  return (
    <CanvasFullscreen
      path={path}
      snapshot={snapshot}
      errors={errors}
      events={events}
      viewOnly={false}
      sizing="fit"
      onSizing={() => undefined}
      onSelect={() => undefined}
      onClose={() => undefined}
      container={null}
    />
  );
}

function renderFullscreen(
  path: string,
  errors: Readonly<Record<string, CanvasPageError | null | undefined>>,
  onAddError: CanvasFrameEvents["onAddError"],
): void {
  render(
    <TooltipProvider>
      {fullscreenHeader(path, errors, onAddError)}
    </TooltipProvider>,
  );
}

describe("<CanvasFullscreen /> for a board path", () => {
  it("shows the board's title and its error, and hands that error to Add to chat", async () => {
    const onAddError = vi.fn<(path: string, error: CanvasPageError) => void>();
    renderFullscreen("home.html", { "home.html": BOOM }, onAddError);

    expect(
      screen.getByRole("button", { name: "Choose board" }).textContent,
    ).toBe("Home screen");
    expect(screen.getByRole("status").textContent).toBe("boom in the page");
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Add to agent" }));
    expect(onAddError).toHaveBeenCalledWith("home.html", BOOM);
  });

  it("shows no error for a path named like an inherited member, and its path as the title", () => {
    const onAddError = vi.fn<(path: string, error: CanvasPageError) => void>();
    renderFullscreen("constructor", { "home.html": BOOM }, onAddError);

    expect(
      screen.getByRole("button", { name: "Choose board" }).textContent,
    ).toBe("constructor");
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add to agent" })).toBeNull();
  });
});

describe("<CanvasFullscreen /> board menu", () => {
  it("closes when the board shown changes under it", async () => {
    const view = render(
      <TooltipProvider>
        {fullscreenHeader("home.html", {}, undefined)}
      </TooltipProvider>,
    );
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Choose board" }));
    expect(screen.getByRole("menuitem", { name: "Home screen" })).toBeTruthy();

    view.rerender(
      <TooltipProvider>
        {fullscreenHeader("constructor", {}, undefined)}
      </TooltipProvider>,
    );

    expect(screen.queryByRole("menuitem")).toBeNull();
  });
});

describe("<CanvasFullscreen /> and the artifact expansion", () => {
  it("offers Expand in the header until the surface is raised, then leaves Close to the raised surface", async () => {
    render(
      <TooltipProvider>
        <ArtifactExpansion title="Canvas" commentsInline>
          {fullscreenHeader("home.html", {}, undefined)}
        </ArtifactExpansion>
      </TooltipProvider>,
    );

    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Expand" }));

    const raised = screen.getByRole("dialog", { name: "Canvas" });
    expect(within(raised).queryByRole("button", { name: "Expand" })).toBeNull();
    expect(within(raised).getByRole("button", { name: "Close" })).toBeTruthy();
  });

  it("offers no Expand in the mobile layout", () => {
    vi.stubGlobal("innerWidth", 390);
    render(
      <TooltipProvider>
        <ArtifactExpansion title="Canvas" commentsInline>
          {fullscreenHeader("home.html", {}, undefined)}
        </ArtifactExpansion>
      </TooltipProvider>,
    );

    expect(screen.queryByRole("button", { name: "Expand" })).toBeNull();
  });

  it("offers no Expand where nothing can raise the surface", () => {
    renderFullscreen("home.html", {}, undefined);

    expect(screen.queryByRole("button", { name: "Expand" })).toBeNull();
  });
});
