import { describe, expect, it } from "vitest";
import { TouchFingers } from "../touch-fingers";

/** `y` counts up from where the finger landed. */
interface Gone {
  readonly x: number;
  readonly y: number;
}

/** Two fingers 100 px apart on an embedded page the window draws at its size. */
function landedPair(firstWentAlone: Gone) {
  const fingers = new TouchFingers();
  const first = ({ x, y }: Gone) => ({ id: 0, x: 80 + x, y: 300 - y });
  const second = ({ x, y }: Gone) => ({ id: 1, x: 180 + x, y: 300 - y });
  fingers.first("embed");
  fingers.drawnAt(1);
  fingers.take("touchStart", [first({ x: 0, y: 0 })]);
  fingers.take("touchMove", [first(firstWentAlone)]);
  fingers.take("touchStart", [first(firstWentAlone), second({ x: 0, y: 0 })]);
  return {
    passesSlop: (a: Gone, b: Gone) => fingers.passesSlop([first(a), second(b)]),
  };
}

describe("where two fingers pass Chromium's slop in a move", () => {
  it.each([
    {
      what: "both go up from their landings",
      alone: { x: 0, y: 0 },
      first: { x: 0, y: 40 },
      second: { x: 0, y: 40 },
      passing: { share: 18.0625 / 40, leader: 0 },
    },
    {
      what: "the first one comes back up from below its landing",
      alone: { x: 0, y: -10 },
      first: { x: 0, y: 40 },
      second: { x: 0, y: 50 },
      passing: { share: 28.0625 / 50, leader: 0 },
    },
    {
      what: "they go aslant, and neither is that far up yet",
      alone: { x: 0, y: 0 },
      first: { x: 3, y: 3 },
      second: { x: 17, y: 17 },
      passing: { share: 1, leader: null },
    },
    {
      what: "the first one turns aside just short of it",
      alone: { x: 0, y: 17.5 },
      first: { x: 32, y: 17.4 },
      second: { x: 11, y: 17.3 },
      passing: { share: 1, leader: null },
    },
  ])("in a move where $what", ({ alone, first, second, passing }) => {
    expect(landedPair(alone).passesSlop(first, second)).toEqual({
      share: expect.closeTo(passing.share, 9),
      leader: passing.leader,
    });
  });
});
