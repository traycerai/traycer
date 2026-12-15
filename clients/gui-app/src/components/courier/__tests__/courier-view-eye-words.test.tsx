import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeliverableResizeObserver } from "@/__tests__/deliverable-resize-observer";
import {
  restoreElementSizeProps,
  stubElementRectWidth,
  stubElementSizeProp,
} from "@/__tests__/stub-element-size";
import { NewBotsDetailedViewToggle } from "@/components/courier/courier-detailed-view-toggle";
import { ViewEyeSlot } from "@/components/courier/view-eye-slot";
import {
  setNewBotsDetailedView,
  useNewBotsDetailedView,
} from "@/stores/courier/courier-detailed-view-store";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";

/**
 * The view eye's own behaviour, the same control floating over a chat's
 * conversation and in the New task row: when its slot has room (or outside any
 * slot) it renders its inline words opened by hover/focus-visible styles alone
 * and keeps the tooltip shut; when its slot does not have room it omits the
 * words and uses the standard tooltip. On a touch screen a tap shows the new
 * view's words (or tooltip in a narrow slot) for two seconds.
 */

beforeEach(() => {
  setNewBotsDetailedView(false);
});

afterEach(() => {
  cleanup();
  restoreElementSizeProps();
  DeliverableResizeObserver.instances.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  setNewBotsDetailedView(false);
  useThemeLibraryStore.setState({ panelAnimations: true });
});

function tap(element: HTMLElement): void {
  fireEvent.pointerDown(element, { pointerType: "touch" });
  fireEvent.click(element, { detail: 1 });
}

function Default(): string {
  return useNewBotsDetailedView() ? "detailed" : "focused";
}

function mount(): HTMLElement {
  render(
    <>
      <NewBotsDetailedViewToggle />
      <span data-testid="default">
        <Default />
      </span>
    </>,
  );
  return eye();
}

function eye(): HTMLElement {
  return screen.getByTestId("courier-detailed-view-toggle");
}

function queryWords(): HTMLElement | null {
  return screen.queryByTestId("courier-detailed-view-words");
}

function words(): HTMLElement {
  return screen.getByTestId("courier-detailed-view-words");
}

function mountInSlot(slotWidth: number): {
  readonly slot: HTMLElement;
  readonly button: HTMLElement;
} {
  vi.stubGlobal("ResizeObserver", DeliverableResizeObserver);
  render(
    <ViewEyeSlot>
      <NewBotsDetailedViewToggle />
    </ViewEyeSlot>,
  );
  const button = eye();
  const slot = button.parentElement?.parentElement;
  if (slot === null || slot === undefined) {
    throw new Error("no ViewEyeSlot element");
  }
  slot.style.fontSize = "14px";
  stubElementSizeProp(slot, "clientWidth", slotWidth);
  stubElementRectWidth(slot, slotWidth);
  act(() => {
    DeliverableResizeObserver.deliver();
  });
  return { slot, button };
}

describe("the view eye", () => {
  it("renders the icon and CSS-driven words outside a slot, hidden from assistive tech", () => {
    mount();

    expect(words().className).toContain("grid-cols-[0fr]");
    expect(words().className).toContain("group-hover/button:grid-cols-[1fr]");
    expect(words().className).toContain(
      "group-focus-visible/button:grid-cols-[1fr]",
    );
    expect(words().getAttribute("aria-hidden")).toBe("true");
    expect(eye().querySelector("svg")).not.toBeNull();
  });

  it("keeps the tooltip shut outside a slot even when focused", () => {
    mount();

    act(() => {
      eye().focus();
    });

    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("names the view the person is in, and its accessible name the action", () => {
    mount();
    expect(words().textContent).toBe("Focused view");
    expect(eye().getAttribute("aria-label")).toBe("Detailed view");
    expect(eye().getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(eye());

    expect(screen.getByTestId("default").textContent).toBe("detailed");
    expect(words().textContent).toBe("Detailed view");
    expect(eye().getAttribute("aria-label")).toBe("Leave detailed view");
    expect(eye().getAttribute("aria-pressed")).toBe("true");
  });

  it("is the same button across a switch, and keeps the focus on it", () => {
    mount();
    const before = eye();
    act(() => {
      before.focus();
    });

    fireEvent.click(before);

    expect(eye()).toBe(before);
    expect(document.activeElement).toBe(before);
  });

  it("has no transition class while the app's Panel animations are off", () => {
    mount();
    expect(words().className).toContain("transition-");
    cleanup();

    act(() => {
      useThemeLibraryStore.setState({ panelAnimations: false });
    });
    mount();

    expect(words().className).not.toContain("transition");
  });
});

describe("the view eye inside a ViewEyeSlot", () => {
  it("renders the words and keeps the tooltip shut when the slot is roomy", () => {
    const { button } = mountInSlot(200);

    expect(queryWords()).not.toBeNull();
    expect(words().textContent).toBe("Focused view");

    act(() => {
      button.focus();
    });
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("omits the words and shows the tooltip on focus when the slot is narrow", () => {
    const { button } = mountInSlot(100);

    expect(queryWords()).toBeNull();

    act(() => {
      button.focus();
    });
    expect(screen.getByRole("tooltip").textContent).toBe("Focused view");

    fireEvent.click(button);
    expect(button.getAttribute("aria-pressed")).toBe("true");

    act(() => {
      button.blur();
      button.focus();
    });
    expect(screen.getByRole("tooltip").textContent).toBe("Detailed view");

    act(() => {
      button.blur();
    });
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("closes the narrow-slot tooltip on Escape", () => {
    const { button } = mountInSlot(100);

    act(() => {
      button.focus();
    });
    expect(screen.getByRole("tooltip").textContent).toBe("Focused view");

    fireEvent.keyDown(button, { key: "Escape" });
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("drops the words and enables the tooltip when a roomy slot shrinks", () => {
    const { slot, button } = mountInSlot(200);

    expect(queryWords()).not.toBeNull();

    stubElementSizeProp(slot, "clientWidth", 100);
    stubElementRectWidth(slot, 100);
    act(() => {
      DeliverableResizeObserver.deliver();
    });

    expect(queryWords()).toBeNull();
    act(() => {
      button.focus();
    });
    expect(screen.getByRole("tooltip").textContent).toBe("Focused view");
  });
});

describe("the view eye on touch, mouse, and keyboard presses", () => {
  it("shows the new view's words for two seconds on a touch tap (even with a fine primary pointer), and a second tap restarts the timer", () => {
    expect(window.matchMedia("(pointer: coarse)").matches).toBe(false);
    vi.useFakeTimers();
    mount();

    expect(words().classList.contains("grid-cols-[1fr]")).toBe(false);

    tap(eye());
    expect(words().textContent).toBe("Detailed view");
    expect(words().classList.contains("grid-cols-[1fr]")).toBe(true);

    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(words().classList.contains("grid-cols-[1fr]")).toBe(true);

    tap(eye());
    expect(words().textContent).toBe("Focused view");
    expect(words().classList.contains("grid-cols-[1fr]")).toBe(true);

    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(words().classList.contains("grid-cols-[1fr]")).toBe(true);

    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(words().classList.contains("grid-cols-[1fr]")).toBe(false);
    expect(words().classList.contains("grid-cols-[0fr]")).toBe(true);
  });

  it("opens the tooltip for two seconds on a touch tap in a narrow ViewEyeSlot", () => {
    vi.useFakeTimers();
    const { button } = mountInSlot(100);

    expect(queryWords()).toBeNull();
    expect(screen.queryByRole("tooltip")).toBeNull();

    tap(button);
    expect(screen.getByRole("tooltip").textContent).toBe("Detailed view");

    act(() => {
      vi.advanceTimersByTime(1999);
    });
    expect(screen.getByRole("tooltip").textContent).toBe("Detailed view");

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("does not open the words or narrow-slot tooltip on a mouse press", () => {
    mount();

    fireEvent.pointerDown(eye(), { pointerType: "mouse" });
    fireEvent.click(eye(), { detail: 1 });
    expect(words().classList.contains("grid-cols-[1fr]")).toBe(false);
    cleanup();

    const { button } = mountInSlot(100);
    fireEvent.pointerDown(button, { pointerType: "mouse" });
    fireEvent.click(button, { detail: 1 });
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("does not open the words on a keyboard activation (click with detail 0)", () => {
    mount();

    fireEvent.click(eye(), { detail: 0 });
    expect(words().classList.contains("grid-cols-[1fr]")).toBe(false);
  });
});
