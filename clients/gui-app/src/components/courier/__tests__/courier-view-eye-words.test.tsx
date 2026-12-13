import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  NewBotsDetailedViewToggle,
  VIEW_EYE_WORDS_AFTER_SWITCH_MS,
} from "@/components/courier/courier-detailed-view-toggle";
import {
  setNewBotsDetailedView,
  useNewBotsDetailedView,
} from "@/stores/courier/courier-detailed-view-store";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";

/**
 * The view eye's own behaviour, the same control in a chat's footer row and in
 * the New task row: an icon at rest, its words while the pointer is over it, it
 * has keyboard focus, or for two seconds after a press that switched the view.
 */

beforeEach(() => {
  vi.useFakeTimers();
  setNewBotsDetailedView(false);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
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

function pass(ms: number): void {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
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

    fireEvent.pointerLeave(eye(), { pointerType: "mouse" });
    expect(isOpen()).toBe(false);
  });

  it("does not open for a finger's touch", () => {
    mount();

    fireEvent.pointerEnter(eye(), { pointerType: "touch" });

    expect(isOpen()).toBe(false);
  });

  it("opens with visible keyboard focus and closes when the focus leaves", () => {
    mount();
    focusIsVisible(true);

    act(() => {
      eye().focus();
    });
    expect(isOpen()).toBe(true);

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

  it("shows its words for two seconds after a press that switched the view", () => {
    mount();

    fireEvent.click(eye());
    expect(screen.getByTestId("default").textContent).toBe("detailed");
    expect(isOpen()).toBe(true);

    pass(VIEW_EYE_WORDS_AFTER_SWITCH_MS - 1);
    expect(isOpen()).toBe(true);
    pass(1);
    expect(isOpen()).toBe(false);
  });

  it("restarts the two seconds on each press", () => {
    mount();
    fireEvent.click(eye());
    pass(1500);

    fireEvent.click(eye());
    pass(1500);
    expect(isOpen()).toBe(true);

    pass(500);
    expect(isOpen()).toBe(false);
  });

  it("stays open past the two seconds while the pointer is over it, and closes when the pointer leaves", () => {
    mount();
    fireEvent.pointerEnter(eye(), { pointerType: "mouse" });
    fireEvent.click(eye());

    pass(VIEW_EYE_WORDS_AFTER_SWITCH_MS + 1000);
    expect(isOpen()).toBe(true);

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

describe("the view eye on a phone, with no hover", () => {
  it("shows the icon, and a tap switches the view and shows the words for two seconds", () => {
    mount();
    expect(isOpen()).toBe(false);

    fireEvent.pointerEnter(eye(), { pointerType: "touch" });
    fireEvent.click(eye());
    expect(isOpen()).toBe(true);

    pass(VIEW_EYE_WORDS_AFTER_SWITCH_MS);
    expect(isOpen()).toBe(false);
  });
});
