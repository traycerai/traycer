import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeliverableResizeObserver } from "@/__tests__/deliverable-resize-observer";
import { NewBotsDetailedViewToggle } from "@/components/courier/courier-detailed-view-toggle";
import { ViewEyeSlot } from "@/components/courier/view-eye-slot";
import {
  setNewBotsDetailedView,
  useNewBotsDetailedView,
} from "@/stores/courier/courier-detailed-view-store";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";

/**
 * The view eye's own behaviour, the same control in a chat's footer row and in
 * the New task row: an icon at rest, its words only while the pointer is over
 * it or it has keyboard focus — expanded in place when its slot has room (or
 * outside any slot), or in a tooltip when the slot does not.
 */

const propertyRestores: Array<() => void> = [];

function stubElementProp(
  element: HTMLElement,
  prop: "clientWidth" | "offsetWidth" | "scrollWidth",
  value: number,
): void {
  const previous = Object.getOwnPropertyDescriptor(element, prop);
  Object.defineProperty(element, prop, {
    configurable: true,
    get: () => value,
  });
  propertyRestores.push(() => {
    if (previous === undefined) {
      Reflect.deleteProperty(element, prop);
    } else {
      Object.defineProperty(element, prop, previous);
    }
  });
}

function restoreElementProps(): void {
  while (propertyRestores.length > 0) {
    const restore = propertyRestores.pop();
    restore?.();
  }
}

beforeEach(() => {
  setNewBotsDetailedView(false);
});

afterEach(() => {
  cleanup();
  restoreElementProps();
  DeliverableResizeObserver.instances.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setNewBotsDetailedView(false);
  useThemeLibraryStore.setState({ panelAnimations: true });
});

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

function words(): HTMLElement {
  return screen.getByTestId("courier-detailed-view-words");
}

function isOpen(): boolean {
  return (
    eye().getAttribute("data-open") === "true" &&
    words().className.includes("grid-cols-[1fr]")
  );
}

/** Answers `:focus-visible` as a browser does after a key press, or a click. */
function focusIsVisible(visible: boolean): void {
  const matches: unknown = Reflect.get(Element.prototype, "matches");
  if (typeof matches !== "function") throw new Error("no Element.matches");
  vi.spyOn(Element.prototype, "matches").mockImplementation(function (
    this: Element,
    selector: string,
  ) {
    if (selector === ":focus-visible") return visible;
    return Reflect.apply(matches, this, [selector]) === true;
  });
}

function mountInSlot(dims: {
  readonly slotWidth: number;
  readonly eyeWidth: number;
  readonly wordsOpenWidth: number;
  readonly wordsFullWidth: number;
}): HTMLElement {
  vi.stubGlobal("ResizeObserver", DeliverableResizeObserver);
  render(
    <ViewEyeSlot>
      <NewBotsDetailedViewToggle />
    </ViewEyeSlot>,
  );
  const button = eye();
  const opening = words();
  const slot = button.parentElement?.parentElement;
  if (slot === null || slot === undefined) {
    throw new Error("no ViewEyeSlot element");
  }
  stubElementProp(slot, "clientWidth", dims.slotWidth);
  stubElementProp(button, "offsetWidth", dims.eyeWidth);
  stubElementProp(opening, "offsetWidth", dims.wordsOpenWidth);
  stubElementProp(opening, "scrollWidth", dims.wordsFullWidth);
  act(() => {
    DeliverableResizeObserver.deliver();
  });
  return button;
}

describe("the view eye", () => {
  it("is the icon alone at rest, and the words are hidden from assistive tech", () => {
    mount();

    expect(isOpen()).toBe(false);
    expect(words().className).toContain("grid-cols-[0fr]");
    expect(words().getAttribute("aria-hidden")).toBe("true");
    expect(eye().querySelector("svg")).not.toBeNull();
  });

  it("opens while the pointer is over it and closes when the pointer leaves", () => {
    mount();

    fireEvent.pointerEnter(eye(), { pointerType: "mouse" });
    expect(isOpen()).toBe(true);
    expect(screen.queryByRole("tooltip")).toBeNull();

    fireEvent.pointerLeave(eye(), { pointerType: "mouse" });
    expect(isOpen()).toBe(false);
  });

  it("does not open or show a tooltip for a finger's touch", () => {
    mount();

    fireEvent.pointerEnter(eye(), { pointerType: "touch" });

    expect(isOpen()).toBe(false);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("opens with visible keyboard focus and closes when the focus leaves", () => {
    mount();
    focusIsVisible(true);

    act(() => {
      eye().focus();
    });
    expect(isOpen()).toBe(true);
    expect(screen.queryByRole("tooltip")).toBeNull();

    act(() => {
      eye().blur();
    });
    expect(isOpen()).toBe(false);
  });

  it.each([" ", "Enter"])(
    "opens when %j is pressed on an eye the mouse focused, where no new focus event comes",
    (key) => {
      mount();
      focusIsVisible(false);
      act(() => {
        eye().focus();
      });
      expect(isOpen()).toBe(false);

      fireEvent.keyDown(eye(), { key });

      expect(isOpen()).toBe(true);
    },
  );

  it("does not open for focus that is not visible, as after a mouse press", () => {
    mount();
    focusIsVisible(false);

    act(() => {
      eye().focus();
    });

    expect(isOpen()).toBe(false);
  });

  it("names the view the person is in, and its accessible name the action", () => {
    mount();
    expect(words().textContent).toBe("Focused view");
    expect(eye().getAttribute("aria-label")).toBe("Detailed view");
    expect(eye().getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(eye());

    expect(words().textContent).toBe("Detailed view");
    expect(eye().getAttribute("aria-label")).toBe("Leave detailed view");
    expect(eye().getAttribute("aria-pressed")).toBe("true");
  });

  it("stays closed at once after a click when the pointer is gone, with no timer", () => {
    mount();

    fireEvent.click(eye());

    expect(screen.getByTestId("default").textContent).toBe("detailed");
    expect(isOpen()).toBe(false);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("shows the new view's words after a click while the pointer stays over it, and closes when it leaves", () => {
    mount();
    fireEvent.pointerEnter(eye(), { pointerType: "mouse" });
    expect(isOpen()).toBe(true);
    expect(words().textContent).toBe("Focused view");

    fireEvent.click(eye());

    expect(isOpen()).toBe(true);
    expect(words().textContent).toBe("Detailed view");

    fireEvent.pointerLeave(eye(), { pointerType: "mouse" });
    expect(isOpen()).toBe(false);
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
    fireEvent.pointerEnter(eye(), { pointerType: "mouse" });
    expect(isOpen()).toBe(true);
  });
});

describe("the view eye inside a ViewEyeSlot", () => {
  it("opens in place and shows no tooltip when the slot has room", () => {
    mountInSlot({
      slotWidth: 200,
      eyeWidth: 24,
      wordsOpenWidth: 0,
      wordsFullWidth: 90,
    });

    fireEvent.pointerEnter(eye(), { pointerType: "mouse" });
    expect(isOpen()).toBe(true);
    expect(screen.queryByRole("tooltip")).toBeNull();

    fireEvent.pointerLeave(eye(), { pointerType: "mouse" });
    expect(isOpen()).toBe(false);
  });

  it("shows a tooltip with the words and stays closed when the slot has no room", () => {
    mountInSlot({
      slotWidth: 80,
      eyeWidth: 24,
      wordsOpenWidth: 0,
      wordsFullWidth: 90,
    });

    fireEvent.pointerEnter(eye(), { pointerType: "mouse" });
    expect(isOpen()).toBe(false);
    expect(screen.getByRole("tooltip").textContent).toBe("Focused view");

    fireEvent.click(eye());
    expect(isOpen()).toBe(false);
    expect(screen.getByRole("tooltip").textContent).toBe("Detailed view");

    fireEvent.pointerLeave(eye(), { pointerType: "mouse" });
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("behaves like hover on keyboard focus in a narrow slot", () => {
    mountInSlot({
      slotWidth: 80,
      eyeWidth: 24,
      wordsOpenWidth: 0,
      wordsFullWidth: 90,
    });
    focusIsVisible(true);

    act(() => {
      eye().focus();
    });
    expect(isOpen()).toBe(false);
    expect(screen.getByRole("tooltip").textContent).toBe("Focused view");

    act(() => {
      eye().blur();
    });
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("shows neither words nor tooltip on touch in a narrow slot", () => {
    mountInSlot({
      slotWidth: 80,
      eyeWidth: 24,
      wordsOpenWidth: 0,
      wordsFullWidth: 90,
    });

    fireEvent.pointerEnter(eye(), { pointerType: "touch" });
    expect(isOpen()).toBe(false);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });
});

describe("the view eye on a phone, with no hover", () => {
  it("shows the icon, and a tap switches the view without opening the words or showing a tooltip", () => {
    mount();
    focusIsVisible(false);
    expect(isOpen()).toBe(false);

    fireEvent.pointerEnter(eye(), { pointerType: "touch" });
    act(() => {
      eye().focus();
    });
    fireEvent.click(eye());

    expect(screen.getByTestId("default").textContent).toBe("detailed");
    expect(isOpen()).toBe(false);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });
});
