import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ImageGeneration } from "@/components/chat/segments/image-generation/image-generation";

const getContext = Object.getOwnPropertyDescriptor(
  HTMLCanvasElement.prototype,
  "getContext",
);

afterEach(() => {
  cleanup();
  if (getContext !== undefined) {
    Object.defineProperty(
      HTMLCanvasElement.prototype,
      "getContext",
      getContext,
    );
  }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/**
 * jsdom draws nothing and has no layout: a canvas that counts the dots on it,
 * emptied by a new size as a real one is, and both observers, told by hand.
 */
function fakeCanvasAndObservers(): {
  readonly dots: () => number;
  readonly leavesScreen: () => void;
  readonly getsNewSize: () => void;
} {
  let dots = 0;
  const empty = (): void => {
    dots = 0;
  };
  vi.spyOn(HTMLCanvasElement.prototype, "width", "set").mockImplementation(
    empty,
  );
  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value: () => ({
      clearRect: empty,
      setTransform: () => undefined,
      beginPath: () => undefined,
      arc: () => {
        dots += 1;
      },
      fill: () => undefined,
    }),
  });
  const sizeHeard: Array<() => void> = [];
  const seenHeard: Array<
    (entries: ReadonlyArray<{ readonly isIntersecting: boolean }>) => void
  > = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(heard: () => void) {
        sizeHeard.push(heard);
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(heard: (typeof seenHeard)[number]) {
        seenHeard.push(heard);
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  return {
    dots: () => dots,
    leavesScreen: () =>
      seenHeard.forEach((heard) => heard([{ isIntersecting: false }])),
    getsNewSize: () => sizeHeard.forEach((heard) => heard()),
  };
}

describe("the dots of an image being made", () => {
  it("are there at once in a new size, though nothing is drawn off screen", () => {
    const { dots, leavesScreen, getsNewSize } = fakeCanvasAndObservers();
    render(
      <ImageGeneration
        status="generating"
        prompt="a hill"
        resolution=""
        aspectRatio={1}
        mediaStyle={{ width: "22.5rem" }}
      >
        {null}
      </ImageGeneration>,
    );
    expect(dots()).toBeGreaterThan(0);
    // As in a chat that is hidden and gets a new size with its return.
    leavesScreen();
    getsNewSize();
    expect(dots()).toBeGreaterThan(0);
  });
});
