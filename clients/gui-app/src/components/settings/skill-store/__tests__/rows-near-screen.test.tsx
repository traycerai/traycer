import "../../../../../__tests__/test-browser-apis";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeliverableResizeObserver } from "@/__tests__/deliverable-resize-observer";
import { RowsNearScreen } from "../rows-near-screen";

const ROW_PX = 50;
const PANE_PX = 500;
const SKILLS = Array.from({ length: 200 }, (_, index) => `skill-${index}`);

let scrolled = 0;
let width = 800;
/** The empty spaces' observers, as the browser calls them. */
let spaces = new Set<() => void>();

class SpaceObserver implements IntersectionObserver {
  readonly root = null;
  readonly rootMargin = "";
  readonly scrollMargin = "";
  readonly thresholds = [];
  private readonly tell: () => void;

  constructor(callback: IntersectionObserverCallback) {
    this.tell = () => callback([], this);
  }

  observe(): void {
    spaces.add(this.tell);
  }

  disconnect(): void {
    spaces.delete(this.tell);
  }

  unobserve(): void {}
  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }
}

/** A pane of ten rows over a list that starts at its top. */
function boxOnPage(this: Element): DOMRect {
  if (this.matches("[data-settings-panel-pane]"))
    return new DOMRect(0, 0, width, PANE_PX);
  if (this.matches("button")) return new DOMRect(0, 0, width, ROW_PX);
  return new DOMRect(0, -scrolled, width, 0);
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["requestAnimationFrame", "cancelAnimationFrame"],
  });
  scrolled = 0;
  width = 800;
  spaces = new Set();
  vi.stubGlobal("IntersectionObserver", SpaceObserver);
  vi.stubGlobal("ResizeObserver", DeliverableResizeObserver);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    boxOnPage,
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function table(names: readonly string[], always: number) {
  return (
    <div data-settings-panel-pane="">
      <div role="table">
        <RowsNearScreen
          always={always}
          rows={names.map((name) => (
            <button key={name} type="button">
              {name}
            </button>
          ))}
        />
      </div>
    </div>
  );
}

/** The two frames in which the browser holds the reader's place. */
function letThePlaceBeHeld(): void {
  act(() => {
    vi.advanceTimersToNextFrame();
    vi.advanceTimersToNextFrame();
  });
}

function scrollTo(row: number): void {
  letThePlaceBeHeld();
  scrolled = row * ROW_PX;
  act(() => [...spaces].forEach((tell) => tell()));
}

function names(): readonly string[] {
  return screen.queryAllByRole("button").map((row) => row.textContent);
}

/** Every row and space of the list, from the top down: a name, or the space's height. */
function onPage(container: HTMLElement): readonly string[] {
  const list = container.querySelector("[role=table] > div");
  return [...(list?.children ?? [])].map((child) =>
    child instanceof HTMLElement && child.matches("div")
      ? child.style.height
      : child.textContent,
  );
}

describe("a long table's rows", () => {
  it("are drawn near the screen, with a space as high as the others above and below", () => {
    const { container } = render(table(SKILLS, -1));
    expect(names().at(0)).toBe("skill-0");
    expect(names().length).toBeLessThan(60);

    scrollTo(100);

    const page = onPage(container);
    expect(page.at(0)).toBe(`${80 * ROW_PX}px`);
    expect(page.slice(1, -1)).toEqual(SKILLS.slice(80, 130));
    expect(page.at(-1)).toBe(`${70 * ROW_PX}px`);
  });

  it("stay the same elements, the keyboard's among them, as others come in above and go below", () => {
    const { rerender } = render(table(SKILLS, -1));
    scrollTo(100);
    const before = screen.getAllByRole("button");
    act(() => before[20].focus());

    rerender(table(["new-a", "new-b", "new-c", ...SKILLS.slice(0, 196)], -1));

    const after = new Set(screen.getAllByRole("button"));
    expect(before.filter((row) => !after.has(row))).toEqual([]);
    expect(document.activeElement).toBe(before[20]);
  });

  it("go on as the same element, with the keyboard, when one moves to the top while the table's top is in view", () => {
    const { rerender } = render(table(SKILLS, -1));
    letThePlaceBeHeld();
    const row = screen.getByRole("button", { name: "skill-5" });
    act(() => row.focus());

    rerender(
      table(["skill-5", ...SKILLS.filter((name) => name !== "skill-5")], -1),
    );
    letThePlaceBeHeld();

    expect(names().slice(0, 3)).toEqual(["skill-5", "skill-0", "skill-1"]);
    expect(document.activeElement).toBe(row);
  });

  it("leave one behind that moves to the top while the reader is further down, also the keyboard's", () => {
    const { rerender } = render(table(SKILLS, -1));
    scrollTo(100);
    const before = screen.getAllByRole("button");
    const row = screen.getByRole("button", { name: "skill-103" });
    act(() => row.focus());

    rerender(
      table(
        ["skill-103", ...SKILLS.filter((name) => name !== "skill-103")],
        -1,
      ),
    );

    const after = new Set(screen.getAllByRole("button"));
    expect(before.filter((other) => !after.has(other))).toEqual([row]);
  });

  it("do not pile up while the list is scrolled and only its size is told of", () => {
    render(table(SKILLS, -1));
    letThePlaceBeHeld();

    for (let row = 10; row <= 150; row += 10) {
      scrolled = row * ROW_PX;
      width += 1;
      act(() => DeliverableResizeObserver.deliver());
    }

    expect(names()).toEqual(SKILLS.slice(130, 180));
  });

  it("stand between two spaces when the keyboard's is far from the screen", () => {
    const { container } = render(table(SKILLS, -1));
    act(() => screen.getByRole("button", { name: "skill-3" }).focus());

    scrollTo(100);

    expect(onPage(container).slice(0, 6)).toEqual([
      `${2 * ROW_PX}px`,
      "skill-2",
      "skill-3",
      "skill-4",
      `${75 * ROW_PX}px`,
      "skill-80",
    ]);
  });

  it("include the one after the keyboard's before the observer answers, so that Tab passes none over", () => {
    render(table(SKILLS, -1));
    letThePlaceBeHeld();
    const last = names().length - 1;

    act(() => screen.getByRole("button", { name: `skill-${last}` }).focus());

    expect(names()).toContain(`skill-${last + 1}`);
  });

  it("include one that must be drawn, as a row just added is", () => {
    render(table(SKILLS, 150));

    expect(names()).toContain("skill-150");
    expect(names()).not.toContain("skill-149");
  });

  it("are measured again when the page changes its width, with nothing scrolled", () => {
    const { container } = render(table(SKILLS, -1));
    const drawn = names().length;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
      function (this: Element) {
        return this.matches("button")
          ? new DOMRect(0, 0, 400, 80)
          : boxOnPage.call(this);
      },
    );
    width = 400;

    act(() => DeliverableResizeObserver.deliver());

    expect(onPage(container).at(-1)).toBe(`${(200 - drawn) * 80}px`);
  });

  it("stay while their tab is not in front, when nothing is near or far", () => {
    render(table(SKILLS, -1));
    const before = names();
    width = 0;

    scrollTo(100);

    expect(names()).toEqual(before);
  });
});
