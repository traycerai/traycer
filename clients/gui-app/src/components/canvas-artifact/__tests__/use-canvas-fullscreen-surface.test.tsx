import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ArtifactExpansionContext,
  type ArtifactExpansionControls,
} from "@/components/artifacts/artifact-expanded-context";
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

describe("useCanvasFullscreenSurface taking Escape while collapsed", () => {
  function mountClosing(
    surface: HTMLDivElement,
    onClose: () => void,
    expanded: boolean,
  ) {
    const expansion: ArtifactExpansionControls = {
      expanded,
      expand: () => true,
      collapse: () => undefined,
      registerEscape: () => () => undefined,
    };
    return renderHook(
      () => useCanvasFullscreenSurface(surface, "a", onClose, () => undefined),
      {
        wrapper: ({ children }: { children: ReactNode }) => (
          <ArtifactExpansionContext.Provider value={expansion}>
            {children}
          </ArtifactExpansionContext.Provider>
        ),
      },
    );
  }

  function pressEscape(target: EventTarget): void {
    target.dispatchEvent(
      new KeyboardEvent("keydown", {
        code: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
  }

  /**
   * Radix's dismissable layers - a tooltip as much as a menu - listen for
   * Escape in the document's capture phase and consume it. Only the layers
   * that really own Escape may keep it from the surface, so a test opens one
   * of those, or a tooltip, and sees which of them the surface still hears.
   */
  function consumeEscape(event: KeyboardEvent): void {
    event.preventDefault();
  }

  function openLayerConsumingEscape(): void {
    document.addEventListener("keydown", consumeEscape, true);
  }

  afterEach(() => {
    document.removeEventListener("keydown", consumeEscape, true);
  });

  it("leaves full view on the first press although a tooltip would have taken it", () => {
    const { surface } = surfaceWithHole();
    const onClose = vi.fn<() => void>();
    openLayerConsumingEscape();
    const view = mountClosing(surface, onClose, false);

    pressEscape(surface);

    expect(onClose).toHaveBeenCalledExactlyOnceWith();
    view.unmount();
  });

  it("leaves it to the raised surface, which owns Escape ahead of a tooltip, while expanded", () => {
    const { surface } = surfaceWithHole();
    const onClose = vi.fn<() => void>();
    openLayerConsumingEscape();
    const view = mountClosing(surface, onClose, true);

    pressEscape(surface);

    expect(onClose).not.toHaveBeenCalled();
    view.unmount();
  });

  it("ignores an Escape aimed at something else on the page", () => {
    const { surface } = surfaceWithHole();
    const elsewhere = document.body.appendChild(document.createElement("div"));
    const onClose = vi.fn<() => void>();
    const view = mountClosing(surface, onClose, false);

    pressEscape(elsewhere);

    expect(onClose).not.toHaveBeenCalled();
    view.unmount();
  });

  it.each([
    {
      layer: "an open menu",
      open: (): void => {
        const menu = document.body.appendChild(document.createElement("div"));
        menu.dataset.slot = "dropdown-menu-content";
        menu.dataset.state = "open";
      },
    },
    {
      layer: "the comment draft",
      open: (surface: HTMLDivElement): void => {
        const draft = surface.appendChild(document.createElement("div"));
        draft.dataset.slot = "anchored-draft-popover";
      },
    },
    {
      layer: "a dialog inside the surface",
      open: (surface: HTMLDivElement): void => {
        const dialog = surface.appendChild(document.createElement("dialog"));
        dialog.setAttribute("open", "");
      },
    },
  ])("leaves Escape to $layer", ({ open }) => {
    const { surface } = surfaceWithHole();
    open(surface);
    openLayerConsumingEscape();
    const onClose = vi.fn<() => void>();
    const view = mountClosing(surface, onClose, false);

    pressEscape(surface);

    expect(onClose).not.toHaveBeenCalled();
    view.unmount();
  });

  it("is not held by a comment draft mounted outside the surface, as in a background pane", () => {
    const { surface } = surfaceWithHole();
    const backgroundDraft = document.body.appendChild(
      document.createElement("div"),
    );
    backgroundDraft.dataset.slot = "anchored-draft-popover";
    openLayerConsumingEscape();
    const onClose = vi.fn<() => void>();
    const view = mountClosing(surface, onClose, false);

    pressEscape(surface);

    expect(onClose).toHaveBeenCalledExactlyOnceWith();
    view.unmount();
  });

  it("takes an Escape that names its key and carries no code", () => {
    const { surface } = surfaceWithHole();
    openLayerConsumingEscape();
    const onClose = vi.fn<() => void>();
    const view = mountClosing(surface, onClose, false);

    surface.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );

    expect(onClose).toHaveBeenCalledExactlyOnceWith();
    view.unmount();
  });

  it("is not held by a menu that is already closing", () => {
    const { surface } = surfaceWithHole();
    const closing = document.body.appendChild(document.createElement("div"));
    closing.dataset.slot = "dropdown-menu-content";
    closing.dataset.state = "closed";
    openLayerConsumingEscape();
    const onClose = vi.fn<() => void>();
    const view = mountClosing(surface, onClose, false);

    pressEscape(surface);

    expect(onClose).toHaveBeenCalledExactlyOnceWith();
    view.unmount();
  });
});
