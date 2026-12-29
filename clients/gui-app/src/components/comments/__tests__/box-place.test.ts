import { describe, expect, it } from "vitest";
import {
  isSeen,
  placeBeside,
  sideWithRoom,
  turnToward,
  type BoxSide,
} from "@/components/comments/box-place";

// The room runs from 100 to 700 across and from 50 to 450 down. With the 8px
// kept on both sides of it, a box 80 high needs 96 to fit beside a spot.
const ROOM = { x: 100, y: 50, width: 600, height: 400 };
const BOX = { width: 120, height: 80 };
const SPOT = { x: 200, y: 150, width: 40, height: 20 };

describe("sideWithRoom", () => {
  it.each([
    {
      when: "the box fits below, though there is more room above",
      spot: { y: 334, height: 20 },
      side: "below",
    },
    {
      when: "it is a pixel short below and there is more room above",
      spot: { y: 335, height: 20 },
      side: "above",
    },
    {
      when: "it fits on neither side and there is more below",
      spot: { y: 100, height: 270 },
      side: "below",
    },
    {
      when: "it fits on neither side and there is more above",
      spot: { y: 130, height: 270 },
      side: "above",
    },
  ])("opens $side when $when", ({ spot, side }) => {
    expect(sideWithRoom({ ...SPOT, ...spot }, BOX, ROOM)).toBe(side);
  });
});

// Of the room taken as a pane: it runs from 100 to 700 and from 50 to 450.
describe("isSeen", () => {
  it.each([
    { where: "inside it", subject: {}, seen: true },
    { where: "partly inside it", subject: { x: 90 }, seen: true },
    { where: "ending on its left edge", subject: { x: 60 }, seen: false },
    { where: "past its right edge", subject: { x: 700 }, seen: false },
    { where: "ending on its top edge", subject: { y: 30 }, seen: false },
    { where: "past its bottom edge", subject: { y: 450 }, seen: false },
    {
      where: "a place with no size, on its first pixel",
      subject: { x: 100, y: 50, width: 0, height: 0 },
      seen: true,
    },
    {
      where: "a place with no size, just past it",
      subject: { x: 99, width: 0, height: 0 },
      seen: false,
    },
  ])("is $seen for a subject $where", ({ subject, seen }) => {
    expect(isSeen({ ...SPOT, ...subject }, ROOM)).toBe(seen);
  });
});

describe("turnToward", () => {
  // Centre to centre: `from` is wide and low, and each target is shaped unlike it.
  const from = { x: 0, y: 0, width: 100, height: 20 };

  it.each([
    { way: "up", to: { x: 40, y: -200, width: 20, height: 20 }, turn: 0 },
    {
      way: "to the right",
      to: { x: 200, y: 0, width: 40, height: 20 },
      turn: 90,
    },
    { way: "down", to: { x: 50, y: 100, width: 0, height: 0 }, turn: 180 },
    {
      way: "to the left",
      to: { x: -100, y: 10, width: 0, height: 0 },
      turn: -90,
    },
  ])("turns $turn degrees for what is $way", ({ to, turn }) => {
    expect(turnToward(from, to)).toBeCloseTo(turn);
  });
});

describe("placeBeside", () => {
  it.each([
    { side: "below", y: 178 },
    { side: "above", y: 62 },
  ] as const)("stands $side the spot, its left edge on it", ({ side, y }) => {
    expect(placeBeside(SPOT, side, BOX, ROOM)).toEqual({ x: 200, y });
  });

  it.each([
    { edge: "left", away: { x: -300 }, side: "below", at: { x: 108, y: 178 } },
    { edge: "right", away: { x: 900 }, side: "below", at: { x: 572, y: 178 } },
    { edge: "top", away: { y: -300 }, side: "below", at: { x: 200, y: 58 } },
    { edge: "bottom", away: { y: 900 }, side: "below", at: { x: 200, y: 362 } },
    { edge: "top", away: { y: -300 }, side: "above", at: { x: 200, y: 58 } },
    { edge: "bottom", away: { y: 900 }, side: "above", at: { x: 200, y: 362 } },
  ] as const)(
    "rests 8px inside the $edge edge for a spot past it, on the $side side",
    ({ away, side, at }) => {
      expect(placeBeside({ ...SPOT, ...away }, side, BOX, ROOM)).toEqual(at);
    },
  );

  it.each([
    { axis: "x", side: "below" },
    { axis: "y", side: "below" },
    { axis: "y", side: "above" },
  ] as const)(
    "goes to an edge and comes back along $axis, $side the spot, no further at a step than the spot",
    ({ axis, side }: { axis: "x" | "y"; side: BoxSide }) => {
      // Out past one end of the room, across to past the other, and back.
      const out = Array.from({ length: 101 }, (_, step) => -step * 7);
      const across = Array.from({ length: 201 }, (_, step) => -700 + step * 7);
      const back = Array.from({ length: 101 }, (_, step) => 700 - step * 7);
      const shifts = [...out, ...across, ...back];
      const places = shifts.map((shift) =>
        placeBeside({ ...SPOT, [axis]: SPOT[axis] + shift }, side, BOX, ROOM),
      );

      const jumps = shifts.slice(1).filter((shift, index) => {
        const moved = places[index + 1][axis] - places[index][axis];
        return Math.abs(moved) > Math.abs(shift - shifts[index]);
      });

      expect(jumps).toEqual([]);
      expect(places.at(-1)).toEqual(places[0]);
    },
  );
});
