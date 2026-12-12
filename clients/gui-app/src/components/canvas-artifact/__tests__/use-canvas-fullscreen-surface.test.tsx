import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  leaseCanvasPage,
  setCanvasPageOpener,
  standInForCanvasPageBox,
} from "@/lib/canvas-page";
import { useCanvasFullscreenSurface } from "../use-canvas-fullscreen-surface";

function surfaceWithHole(): { surface: HTMLDivElement; hole: HTMLDivElement } {
  const surface = document.body.appendChild(document.createElement("div"));
  surface.tabIndex = -1;
  const hole = surface.appendChild(document.createElement("div"));
  return { surface, hole };
}

function mount(surface: HTMLDivElement, onStep: (direction: -1 | 1) => void) {
  return renderHook(
    ({ board }) =>
      useCanvasFullscreenSurface(surface, board, () => undefined, onStep),
    { initialProps: { board: "a" } },
  );
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  setCanvasPageOpener(null);
  document.body.replaceChildren();
  vi.runAllTimers();
  vi.useRealTimers();
});

describe("useCanvasFullscreenSurface in a canvas page", () => {
  it("moves the keyboard from the hidden board's frame to the canvas box, which then steps on an arrow", () => {
    const pageHost = document.body.appendChild(
      document.createElement("iframe"),
    );
    const pageDocument = pageHost.contentDocument;
    if (pageDocument === null) throw new Error("no page document");
    setCanvasPageOpener(() => ({
      document: pageDocument,
      postToFrame: () => undefined,
      setTouchAreas: () => undefined,
      setSharpness: () => undefined,
      close: () => undefined,
    }));
    const lease = leaseCanvasPage();
    const { surface, hole } = surfaceWithHole();
    const box = pageDocument.body.appendChild(
      pageDocument.createElement("div"),
    );
    box.tabIndex = -1;
    const stopStanding = standInForCanvasPageBox(box, hole);
    const boardFrame = box.appendChild(pageDocument.createElement("iframe"));
    const onStep = vi.fn<(direction: -1 | 1) => void>();
    const view = mount(surface, onStep);

    // The person has touched a board, so its frame holds the page's keyboard.
    boardFrame.focus();
    expect(pageDocument.activeElement).toBe(boardFrame);
    view.rerender({ board: "b" });

    expect(pageDocument.activeElement).toBe(box);
    box.dispatchEvent(
      new (pageDocument.defaultView ?? window).KeyboardEvent("keydown", {
        code: "ArrowRight",
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(onStep).toHaveBeenCalledExactlyOnceWith(1);

    view.unmount();
    stopStanding();
    lease?.release();
  });
});

describe("useCanvasFullscreenSurface in the app's own page", () => {
  // No canvas page means nothing extra: a frame left focused by the board
  // just hidden still hands the keyboard to the surface.
  it("moves the keyboard from the hidden board's frame to the surface", () => {
    const { surface } = surfaceWithHole();
    const boardFrame = surface.appendChild(document.createElement("iframe"));
    const onStep = vi.fn<(direction: -1 | 1) => void>();
    const view = mount(surface, onStep);

    boardFrame.focus();
    view.rerender({ board: "b" });

    expect(document.activeElement).toBe(surface);
    surface.dispatchEvent(
      new KeyboardEvent("keydown", { code: "ArrowLeft", bubbles: true }),
    );
    expect(onStep).toHaveBeenCalledExactlyOnceWith(-1);
    view.unmount();
  });
});
