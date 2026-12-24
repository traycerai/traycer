import "../../../../../__tests__/test-browser-apis";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeliverableResizeObserver } from "@/__tests__/deliverable-resize-observer";
import { RowsNearScreen } from "../rows-near-screen";

/** What the observer of one block of rows tells it: whether it is near, and how wide it is. */
type Tell = (near: boolean, width: number) => void;

let blocks: Tell[] = [];

class ObserverStandIn implements IntersectionObserver {
  readonly root = null;
  readonly rootMargin = "";
  readonly scrollMargin = "";
  readonly thresholds = [];

  constructor(private readonly callback: IntersectionObserverCallback) {}

  observe(): void {
    blocks.push((near, width) => {
      this.callback(
        [
          {
            isIntersecting: near,
            boundingClientRect: new DOMRect(0, 0, width),
          } as IntersectionObserverEntry,
        ],
        this,
      );
    });
  }

  unobserve(): void {}
  disconnect(): void {}
  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }
}

beforeEach(() => {
  blocks = [];
  vi.stubGlobal("IntersectionObserver", ObserverStandIn);
  vi.stubGlobal("ResizeObserver", DeliverableResizeObserver);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function rowsNamed(names: readonly string[]) {
  return names.map((name) => (
    <button key={name} type="button">
      {name}
    </button>
  ));
}

const SKILLS = Array.from({ length: 120 }, (_, index) => `skill-${index}`);

function drawn(): readonly HTMLElement[] {
  return screen.queryAllByRole("button");
}

/** A block's box gets a size of the browser's. */
function resize(box: Element, width: number, height: number): void {
  vi.spyOn(box, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, width, height),
  );
  act(() => DeliverableResizeObserver.deliver());
}

function boxOf(container: HTMLElement, block: number): HTMLElement {
  const box = container.children[block];
  if (!(box instanceof HTMLElement)) throw new Error(`no block ${block}`);
  return box;
}

/** The table's second block of rows: its box, the names in it, and how to tell it where it is. */
function secondBlock(container: HTMLElement) {
  const box = boxOf(container, 1);
  const names = [...box.children].map((row) => row.textContent);
  return {
    box,
    names,
    tell: (near: boolean, width: number) => act(() => blocks[1](near, width)),
  };
}

describe("a long table's rows", () => {
  it("are all drawn near the top, and a block told it is away empties, keeping its height, until it is near again", () => {
    const { container } = render(
      <RowsNearScreen always={-1} rows={rowsNamed(SKILLS)} />,
    );
    expect(drawn()).toHaveLength(SKILLS.length);
    const { box, names, tell } = secondBlock(container);

    resize(box, 800, 2500);
    tell(false, 800);

    expect(drawn().map((row) => row.textContent)).toEqual(
      SKILLS.filter((name) => !names.includes(name)),
    );
    expect(box.style.height).toBe("2500px");

    tell(true, 800);

    expect(drawn()).toHaveLength(SKILLS.length);
    expect(box.style.height).toBe("");
  });

  it("stay the same elements when others come in above them, so that neither the keyboard nor the reader loses the place", () => {
    const { rerender } = render(
      <RowsNearScreen always={-1} rows={rowsNamed(SKILLS)} />,
    );
    const before = drawn();
    act(() => before[60].focus());
    const added = Array.from({ length: 8 }, (_, index) => `new-${index}`);

    rerender(
      <RowsNearScreen always={-1} rows={rowsNamed([...added, ...SKILLS])} />,
    );

    const after = drawn().slice(added.length);
    expect(after).toHaveLength(before.length);
    expect(after.filter((row, index) => row !== before[index])).toEqual([]);
    expect(document.activeElement).toBe(before[60]);
  });

  it("take the height the drawn rows have at the list's width, where they were never drawn", () => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
      function (this: Element) {
        // Only the first block is near when the list opens.
        return new DOMRect(0, this.previousElementSibling === null ? 0 : 5000);
      },
    );
    const { container } = render(
      <RowsNearScreen always={-1} rows={rowsNamed(SKILLS)} />,
    );
    const drawnFirst = boxOf(container, 0);
    const rowsDrawn = drawnFirst.childElementCount;
    const neverDrawn = boxOf(container, 1);

    resize(drawnFirst, 800, rowsDrawn * 50);
    expect(neverDrawn.style.height).toBe(`${25 * 50}px`);

    // Narrower, with nothing scrolled.
    resize(drawnFirst, 400, rowsDrawn * 65);
    expect(neverDrawn.style.height).toBe(`${25 * 65}px`);
  });

  it("stay while their tab is not in front, when a block has no size to be far away with", () => {
    const { container } = render(
      <RowsNearScreen always={-1} rows={rowsNamed(SKILLS)} />,
    );

    secondBlock(container).tell(false, 0);

    expect(drawn()).toHaveLength(SKILLS.length);
  });

  it("stay while one of them holds the focus, so that the keyboard still scrolls", () => {
    const { container } = render(
      <RowsNearScreen always={-1} rows={rowsNamed(SKILLS)} />,
    );
    const { names, tell } = secondBlock(container);
    const focused = screen.getByRole("button", { name: names[3] ?? "" });
    act(() => focused.focus());

    tell(false, 800);
    expect(drawn()).toHaveLength(SKILLS.length);

    act(() => focused.blur());
    tell(false, 800);
    expect(drawn()).toHaveLength(SKILLS.length - names.length);
  });

  it("stay for the block with the row that must be drawn, as a row just added is", () => {
    const { container, rerender } = render(
      <RowsNearScreen always={-1} rows={rowsNamed(SKILLS)} />,
    );
    const { names, tell } = secondBlock(container);
    rerender(
      <RowsNearScreen
        always={SKILLS.indexOf(names[3] ?? "")}
        rows={rowsNamed(SKILLS)}
      />,
    );

    tell(false, 800);

    expect(drawn()).toHaveLength(SKILLS.length);
  });
});
