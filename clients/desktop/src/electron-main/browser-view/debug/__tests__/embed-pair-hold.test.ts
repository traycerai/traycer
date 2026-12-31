import { describe, expect, it } from "vitest";
import type {
  DesktopTouchEventType,
  DesktopTouchPoint,
} from "../desktop-touch-frames";
import { EmbedPairHold, type EmbedPairState } from "../embed-pair-hold";

const at = (id: number, x: number, y: number): DesktopTouchPoint => ({
  id,
  x,
  y,
});

/** Two fingers 100 px apart, their middle at (150, 100). */
const A = at(0, 100, 100);
const B = at(1, 200, 100);

/** A gesture whose two fingers have landed at `A` and `B`. */
function landed(state: EmbedPairState): EmbedPairHold {
  const hold = new EmbedPairHold();
  hold.begin();
  expect(hold.tell("touchStart", [A], state)).toEqual([A]);
  expect(hold.tell("touchStart", [B], state)).toEqual([B]);
  return hold;
}

const move = (
  hold: EmbedPairHold,
  state: EmbedPairState,
  ...points: DesktopTouchPoint[]
): readonly DesktopTouchPoint[] => hold.tell("touchMove", points, state);

/** The first finger 10 px away from the second, which shifts both by (-5, 0). */
function parted(): EmbedPairHold {
  const hold = landed("open");
  expect(move(hold, "open", at(0, 90, 100), B)).toEqual([
    at(0, 95, 100),
    at(1, 205, 100),
  ]);
  return hold;
}

describe("EmbedPairHold", () => {
  it.each([
    {
      what: "one is held back and the other leaves, so their middle stands",
      to: [at(0, 90, 100), B],
      told: [at(0, 95, 100), at(1, 205, 100)],
    },
    {
      what: "they close, so their middle stands",
      to: [at(0, 110, 100), B],
      told: [at(0, 105, 100), at(1, 195, 100)],
    },
    {
      what: "they go side by side, which is told as it is",
      to: [at(0, 110, 104), at(1, 210, 104)],
      told: [at(0, 110, 104), at(1, 210, 104)],
    },
    {
      // Parted by 30, the middle gone (15, 20): 15 of its 25 are the parting's.
      what: "their middle goes farther than they part, which is held that far along its way",
      to: [at(0, 100, 120), at(1, 230, 120)],
      told: [at(0, 91, 108), at(1, 221, 108)],
    },
  ])("tells two fingers while open: $what", ({ to, told }) => {
    expect(move(landed("open"), "open", ...to)).toEqual(told);
  });

  it("tells taken fingers where it told them last, whatever one or both do", () => {
    const hold = parted();
    const last = [at(0, 95, 100), at(1, 205, 100)];

    expect(move(hold, "taken", at(0, 40, 130), B)).toEqual(last);
    expect(move(hold, "taken", at(0, 30, 90), at(1, 260, 150))).toEqual(last);
    expect(move(hold, "taken", at(1, 210, 80))).toEqual([last[1]]);
  });

  it("tells taken fingers that mostly scroll their way, without the part by which they parted", () => {
    expect(
      move(landed("taken"), "taken", at(0, 104, 60), at(1, 196, 60)),
    ).toEqual([at(0, 104, 64), at(1, 196, 64)]);
  });

  it.each([
    { what: "stand", parted: 16, told: [A, B] },
    { what: "scroll", parted: 14, told: [at(0, 100, 40), at(1, 200, 40)] },
  ])(
    "lets taken fingers $what that go up 60 px after they parted by $parted",
    ({ parted, told }) => {
      const hold = landed("taken");
      const apart = (y: number) => [
        at(0, 100 - parted / 2, y),
        at(1, 200 + parted / 2, y),
      ];
      expect(move(hold, "taken", ...apart(100))).toEqual([A, B]);

      expect(move(hold, "taken", ...apart(40))).toEqual(told);
    },
  );

  it.each([
    { what: "closed", to: [at(0, 120, 100), at(1, 180, 100)], isPinch: true },
    { what: "parted", to: [at(0, 80, 100), at(1, 220, 100)], isPinch: true },
    {
      what: "went side by side",
      to: [at(0, 100, 40), at(1, 200, 40)],
      isPinch: false,
    },
  ])("tells whether two fingers that $what pinched", ({ to, isPinch }) => {
    const hold = landed("open");
    move(hold, "open", ...to);

    expect(hold.isPinch()).toBe(isPinch);
  });

  it.each<{
    readonly what: string;
    readonly leave: (hold: EmbedPairHold) => void;
  }>([
    {
      what: "one finger is down",
      leave: (hold) => {
        hold.begin();
        hold.tell("touchStart", [A], "open");
        move(hold, "open", at(0, 60, 100));
      },
    },
    { what: "no finger has landed", leave: (hold) => hold.begin() },
    {
      what: "a new gesture begins after a pinch",
      leave: (hold) => {
        move(hold, "open", at(0, 60, 100), B);
        hold.begin();
      },
    },
  ])("tells of no pinch when $what", ({ leave }) => {
    const hold = landed("open");

    leave(hold);

    expect(hold.isPinch()).toBe(false);
  });

  /** Two fingers that Chromium took, closed by 20 px. */
  function closedTaken(): EmbedPairHold {
    const hold = landed("taken");
    move(hold, "taken", at(0, 110, 100), at(1, 190, 100));
    return hold;
  }

  /** 60 px up together, which is farther than `closedTaken` closed. */
  const SWIPED = [at(0, 110, 40), at(1, 190, 40)];

  it.each<{
    readonly what: string;
    readonly state: EmbedPairState;
    readonly isPinch: boolean;
  }>([
    { what: "scroll", state: "open", isPinch: false },
    { what: "still stand", state: "taken", isPinch: true },
  ])(
    "tells whether fingers that closed and then $what are at a pinch",
    ({ state, isPinch }) => {
      const hold = closedTaken();

      move(hold, state, ...SWIPED);

      expect(hold.isPinch()).toBe(isPinch);
    },
  );

  it("tells of the pinch still when the step that would have scrolled was refused", () => {
    const hold = closedTaken();
    move(hold, "taken", ...SWIPED);
    const undo = hold.undo();
    move(hold, "open", ...SWIPED);
    undo();

    expect(hold.isPinch()).toBe(true);
  });

  it("forgets a pinch whose step was refused", () => {
    const hold = landed("taken");
    const undo = hold.undo();
    move(hold, "taken", at(0, 80, 100), at(1, 220, 100));
    undo();

    const up = [at(0, 100, 40), at(1, 200, 40)];
    expect(move(hold, "taken", ...up)).toEqual(up);
  });

  it("keeps the shift of taken fingers once they are left, and tells their way as it is", () => {
    const hold = parted();
    move(hold, "taken", at(0, 70, 100), B);

    expect(move(hold, "left", at(0, 77, 103), at(1, 200, 100))).toEqual([
      at(0, 102, 103),
      at(1, 205, 100),
    ]);
  });

  it("holds taken fingers anew from where they stood once they are open again, without jumping", () => {
    const hold = parted();
    expect(move(hold, "taken", at(0, 50, 100), B)).toEqual([
      at(0, 95, 100),
      at(1, 205, 100),
    ]);

    expect(move(hold, "open", at(0, 60, 100), at(1, 210, 100))).toEqual([
      at(0, 105, 100),
      at(1, 215, 100),
    ]);
    expect(move(hold, "open", at(0, 60, 100), at(1, 230, 100))).toEqual([
      at(0, 95, 100),
      at(1, 225, 100),
    ]);
  });

  it("tells fingers that are left from the start at their true places", () => {
    const hold = landed("left");

    expect(move(hold, "left", at(0, 90, 100), B)).toEqual([at(0, 90, 100), B]);
  });

  it("grows the shift no more once fingers are left, also when they are open again", () => {
    const hold = parted();

    for (const state of ["left", "open"] as const) {
      expect(move(hold, state, at(0, 60, 100), B)).toEqual([
        at(0, 65, 100),
        at(1, 205, 100),
      ]);
    }
  });

  it.each([
    {
      lifted: "first",
      gone: at(0, 90, 100),
      goneTold: at(0, 95, 100),
      stays: B,
      again: 0,
    },
    {
      lifted: "second",
      gone: B,
      goneTold: at(1, 205, 100),
      stays: at(0, 90, 100),
      again: 5,
    },
  ])(
    "tells the $lifted finger's lift and the one that stays at their shifted places, and holds anew from where the next lands",
    ({ gone, goneTold, stays, again }) => {
      const hold = parted();
      // Each finger is told 5 px to the right of where it is.
      const shifted = (y: number) => at(stays.id, stays.x + 5, y);
      const byNumber = (points: readonly DesktopTouchPoint[]) =>
        points.toSorted((one, other) => one.id - other.id);

      expect(hold.tell("touchEnd", [gone], "open")).toEqual([goneTold]);
      expect(move(hold, "open", at(stays.id, stays.x, 110))).toEqual([
        shifted(110),
      ]);
      // A finger lands 100 px below the one that stays.
      const next = at(again, stays.x, 210);
      expect(hold.tell("touchStart", [next], "open")).toEqual([next]);
      // It goes 10 px farther: both are told 5 px against that.
      expect(
        byNumber(
          move(
            hold,
            "open",
            at(stays.id, stays.x, 110),
            at(again, stays.x, 220),
          ),
        ),
      ).toEqual(byNumber([shifted(105), at(again, stays.x, 215)]));
    },
  );

  it("tells a third finger's landing as it is, and grows the two shifts no more", () => {
    const hold = parted();
    const third = at(2, 300, 300);

    expect(hold.tell("touchStart", [third], "open")).toEqual([third]);
    expect(move(hold, "open", at(0, 60, 100), B, at(2, 340, 300))).toEqual([
      at(0, 65, 100),
      at(1, 205, 100),
      at(2, 340, 300),
    ]);
  });

  it("tells a refused move again as it would have the first time", () => {
    const hold = parted();
    const undo = hold.undo();
    move(hold, "open", at(0, 50, 100), B);
    undo();

    expect(move(hold, "taken", at(0, 30, 100), B)).toEqual([
      at(0, 95, 100),
      at(1, 205, 100),
    ]);
  });

  it("tells a taken finger's way from where it was told last, not from a refused move", () => {
    const hold = parted();
    const undo = hold.undo();
    move(hold, "taken", at(0, 60, 100), B);
    undo();

    expect(move(hold, "taken", at(0, 50, 100), B)).toEqual([
      at(0, 95, 100),
      at(1, 205, 100),
    ]);
  });

  it("holds the pair as if a refused second landing had never been", () => {
    const hold = new EmbedPairHold();
    hold.begin();
    hold.tell("touchStart", [A], "open");
    const undo = hold.undo();
    hold.tell("touchStart", [B], "open");
    undo();

    const second = at(2, 300, 100);
    expect(hold.tell("touchStart", [second], "open")).toEqual([second]);
    expect(move(hold, "open", at(0, 90, 100), second)).toEqual([
      at(0, 95, 100),
      at(2, 305, 100),
    ]);
  });

  it.each<{
    readonly what: string;
    readonly end: (hold: EmbedPairHold) => void;
  }>([
    { what: "a new gesture begins", end: (hold) => hold.begin() },
    {
      what: "a cancel",
      end: (hold) => hold.tell("touchCancel", [], "open"),
    },
  ])(
    "tells a move with no new landing at its true place after $what",
    ({ end }) => {
      const hold = parted();

      end(hold);

      const moved = [at(0, 60, 100), at(1, 230, 100)];
      expect(move(hold, "open", ...moved)).toEqual(moved);
    },
  );

  it.each<{
    readonly what: string;
    readonly type: DesktopTouchEventType;
    readonly points: readonly DesktopTouchPoint[];
  }>([
    { what: "lift", type: "touchEnd", points: [at(0, 90, 100)] },
    {
      what: "third finger's landing",
      type: "touchStart",
      points: [at(2, 300, 300)],
    },
  ])("goes on holding two fingers past a refused $what", ({ type, points }) => {
    const hold = parted();
    const undo = hold.undo();
    hold.tell(type, points, "open");
    undo();

    expect(move(hold, "open", at(0, 80, 100), B)).toEqual([
      at(0, 90, 100),
      at(1, 210, 100),
    ]);
  });

  it.each<{
    readonly what: string;
    readonly end: (hold: EmbedPairHold) => void;
  }>([
    { what: "a new gesture begins", end: (hold) => hold.begin() },
    {
      what: "a cancel",
      end: (hold) => hold.tell("touchCancel", [], "open"),
    },
    {
      what: "a lift that names no finger",
      end: (hold) => hold.tell("touchEnd", [], "open"),
    },
  ])("tells the next fingers at their true places after $what", ({ end }) => {
    const hold = parted();

    end(hold);

    const second = at(5, B.x, B.y);
    for (const finger of [A, second])
      expect(hold.tell("touchStart", [finger], "open")).toEqual([finger]);
    expect(move(hold, "open", at(0, 90, 100), second)).toEqual([
      at(0, 95, 100),
      at(5, 205, 100),
    ]);
  });
});
