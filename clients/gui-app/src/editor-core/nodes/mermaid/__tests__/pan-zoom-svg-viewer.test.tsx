import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { PanZoomSvgViewer } from "../pan-zoom-svg-viewer";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("PanZoomSvgViewer fit after resize", () => {
  it("fits to the current container dimensions without remounting", () => {
    vi.useFakeTimers();
    let currentWidth = 800;
    let currentHeight = 600;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        return this.getAttribute("aria-label") === "Diagram"
          ? new DOMRect(0, 0, currentWidth, currentHeight)
          : new DOMRect(0, 0, 0, 0);
      },
    );
    render(
      <TooltipProvider>
        <PanZoomSvgViewer
          svg='<svg viewBox="0 0 1000 800"></svg>'
          source="sanitized"
          ariaLabel="Diagram"
          className={undefined}
        />
      </TooltipProvider>,
    );

    const zoom = screen.getByRole<HTMLInputElement>("textbox", {
      name: "Zoom level",
    });
    expect(zoom.value).toBe("67%");
    fireEvent.click(screen.getByRole("button", { name: "Actual size" }));
    act(() => {
      vi.advanceTimersByTime(250);
    });
    expect(zoom.value).toBe("100%");

    currentWidth = 400;
    currentHeight = 304;
    fireEvent.click(screen.getByRole("button", { name: "Fit to screen" }));
    act(() => {
      vi.advanceTimersByTime(250);
    });

    expect(zoom.value).toBe("30%");
  });
});
