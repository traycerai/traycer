import "../../../../../__tests__/test-browser-apis";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RowsNearScreen } from "../rows-near-screen";

/** What the observer of one block of rows tells it: whether it is near, and its size. */
type Tell = (near: boolean, width: number, height: number) => void;

let blocks: Tell[] = [];

class ObserverStandIn implements IntersectionObserver {
  readonly root = null;
  readonly rootMargin = "";
  readonly scrollMargin = "";
  readonly thresholds = [];

  constructor(private readonly callback: IntersectionObserverCallback) {}

  observe(): void {
    blocks.push((near, width, height) => {
      this.callback(
        [
          {
            isIntersecting: near,
            boundingClientRect: new DOMRect(0, 0, width, height),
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

/** The table's second block of rows: its box, the names in it, and how to tell it where it is. */
function secondBlock(container: HTMLElement) {
  const box = container.children[1];
  if (!(box instanceof HTMLElement)) throw new Error("no second block");
  const names = [...box.children].map((row) => row.textContent);
  return {
    box,
    names,
    tell: (near: boolean, width: number, height: number) =>
      act(() => blocks[1](near, width, height)),
  };
}

describe("a long table's rows", () => {
  it("are all drawn near the top, and a block told it is away empties, keeping its height, until it is near again", () => {
    const { container } = render(
      <RowsNearScreen always={-1} rows={rowsNamed(SKILLS)} />,
    );
    expect(drawn()).toHaveLength(SKILLS.length);
    const { box, names, tell } = secondBlock(container);

    tell(false, 800, 2500);

    expect(drawn().map((row) => row.textContent)).toEqual(
      SKILLS.filter((name) => !names.includes(name)),
    );
    expect(box.style.height).toBe("2500px");

    tell(true, 800, 2500);

    expect(drawn()).toHaveLength(SKILLS.length);
    expect(box.style.height).toBe("");
  });

  it("stand in blocks of 15 to 40", () => {
    const { container } = render(
      <RowsNearScreen always={-1} rows={rowsNamed(SKILLS)} />,
    );

    const sizes = [...container.children].map((box) => box.childElementCount);
    // The last block has what is left.
    for (const size of sizes.slice(0, -1)) {
      expect(size).toBeGreaterThanOrEqual(15);
      expect(size).toBeLessThanOrEqual(40);
    }
  });

  it("stay the same elements when others come in above them, so that neither the keyboard nor the reader loses the place", () => {
    const { rerender } = render(
      <RowsNearScreen always={-1} rows={rowsNamed(SKILLS)} />,
    );
    const last = screen.getByRole("button", { name: "skill-119" });
    const reading = screen.getByRole("button", { name: "skill-60" });
    act(() => reading.focus());

    rerender(
      <RowsNearScreen
        always={-1}
        rows={rowsNamed(["new-a", "new-b", "new-c", ...SKILLS])}
      />,
    );

    expect(screen.getByRole("button", { name: "skill-60" })).toBe(reading);
    expect(document.activeElement).toBe(reading);
    expect(screen.getByRole("button", { name: "skill-119" })).toBe(last);
  });

  it("take the height of the rows drawn first at the list's width, where they were never drawn", () => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
      function (this: Element) {
        // Only the first block is near when the list opens.
        return new DOMRect(0, this.previousElementSibling === null ? 0 : 5000);
      },
    );
    const { container } = render(
      <RowsNearScreen always={-1} rows={rowsNamed(SKILLS)} />,
    );
    const first = container.children[0].childElementCount;
    const second = container.children[1];
    if (!(second instanceof HTMLElement)) throw new Error("no second block");
    const before = parseFloat(second.style.height);

    act(() => blocks[0](true, 400, first * 65));

    // 46 px is what a row is taken to measure until one was drawn.
    expect(parseFloat(second.style.height)).toBe((before / 46) * 65);
  });

  it("stay while their tab is not in front, when a block has no size to be far away with", () => {
    const { container } = render(
      <RowsNearScreen always={-1} rows={rowsNamed(SKILLS)} />,
    );

    secondBlock(container).tell(false, 0, 0);

    expect(drawn()).toHaveLength(SKILLS.length);
  });

  it("stay while one of them holds the focus, so that the keyboard still scrolls", () => {
    const { container } = render(
      <RowsNearScreen always={-1} rows={rowsNamed(SKILLS)} />,
    );
    const { names, tell } = secondBlock(container);
    const focused = screen.getByRole("button", { name: names[3] ?? "" });
    act(() => focused.focus());

    tell(false, 800, 1300);
    expect(drawn()).toHaveLength(SKILLS.length);

    act(() => focused.blur());
    tell(false, 800, 1300);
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

    tell(false, 800, 1300);

    expect(drawn()).toHaveLength(SKILLS.length);
  });
});
