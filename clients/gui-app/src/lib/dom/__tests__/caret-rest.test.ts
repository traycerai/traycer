import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  CARET_REST_DELAY_MS,
  CARET_RESTING_ATTRIBUTE,
  installCaretRest,
} from "@/lib/dom/caret-rest";

const MINUTE = 60_000;

beforeEach(() => {
  // Not `setImmediate`: jsdom queues its own `selectionchange` with it, and it would be counted.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
});

afterEach(() => {
  document.body.replaceChildren();
  vi.useRealTimers();
});

function installed(): void {
  onTestFinished(installCaretRest());
}

function textBox(): HTMLTextAreaElement {
  const box = document.createElement("textarea");
  document.body.append(box);
  return box;
}

function resting(): boolean {
  return document.documentElement.hasAttribute(CARET_RESTING_ATTRIBUTE);
}

describe("installCaretRest", () => {
  it("rests the caret once its box was left untouched for five minutes", () => {
    installed();
    textBox().focus();

    vi.advanceTimersByTime(CARET_REST_DELAY_MS - 1);
    expect(resting()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(resting()).toBe(true);
  });

  it.each([
    ["a key", () => new KeyboardEvent("keydown", { key: "Shift" })],
    ["a press", () => new MouseEvent("pointerdown")],
    ["text without a key", () => new Event("input")],
    ["a moved caret", () => new Event("selectionchange")],
  ])("brings the blink back at %s", (_name, touch) => {
    installed();
    textBox().focus();
    vi.advanceTimersByTime(CARET_REST_DELAY_MS);
    expect(resting()).toBe(true);

    document.dispatchEvent(touch());
    expect(resting()).toBe(false);
    vi.advanceTimersByTime(CARET_REST_DELAY_MS);
    expect(resting()).toBe(true);
  });

  it("brings the blink back when another box takes the focus", () => {
    installed();
    const second = textBox();
    textBox().focus();
    vi.advanceTimersByTime(CARET_REST_DELAY_MS);
    expect(resting()).toBe(true);

    second.focus();
    expect(resting()).toBe(false);
  });

  it("sees a touch whose event a handler stopped", () => {
    installed();
    const box = textBox();
    box.addEventListener("keydown", (event) => {
      event.stopImmediatePropagation();
    });
    box.focus();
    vi.advanceTimersByTime(CARET_REST_DELAY_MS);

    box.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
    expect(resting()).toBe(false);
  });

  it("counts from the last touch, with one timer for all of them", () => {
    installed();
    textBox().focus();
    for (let minute = 0; minute < 4; minute += 1) {
      vi.advanceTimersByTime(MINUTE);
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
      expect(vi.getTimerCount()).toBe(1);
    }

    vi.advanceTimersByTime(CARET_REST_DELAY_MS - 1);
    expect(resting()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(resting()).toBe(true);
  });

  it("keeps no timer without a focused text box, and none while resting", () => {
    installed();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
    expect(vi.getTimerCount()).toBe(0);

    const box = textBox();
    box.focus();
    expect(vi.getTimerCount()).toBe(1);
    box.blur();
    vi.advanceTimersByTime(CARET_REST_DELAY_MS);
    expect(resting()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);

    box.focus();
    vi.advanceTimersByTime(CARET_REST_DELAY_MS);
    expect(resting()).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("leaves nothing behind when it is removed", () => {
    const remove = installCaretRest();
    const box = textBox();
    box.focus();
    vi.advanceTimersByTime(CARET_REST_DELAY_MS);

    remove();
    expect(resting()).toBe(false);
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
    expect(vi.getTimerCount()).toBe(0);
  });
});
