import { describe, expect, it } from "vitest";
import {
  readAheadPageRows,
  readerMovement,
  withReplyTime,
  type ReaderPosition,
  type ReplyTime,
} from "../read-ahead";

function at(time: number, start: number, end: number): ReaderPosition {
  return { at: time, start, end };
}

describe("the rows a reader moved over the last reply time", () => {
  it("is the end delta when the window moved forward", () => {
    const positions = [at(0, 0, 30), at(400, 50, 80), at(900, 120, 160)];

    // Reply time 500 at now 900: the base is the position at 400.
    expect(readerMovement(positions, 900, 500).rows).toBe(160 - 80);
  });

  it("is the start delta, negative, when the window moved back", () => {
    const positions = [at(0, 500, 530), at(400, 450, 480), at(900, 380, 410)];

    expect(readerMovement(positions, 900, 500).rows).toBe(380 - 450);
  });

  it("is zero at rest, and for no positions", () => {
    expect(
      readerMovement([at(0, 40, 70), at(900, 40, 70)], 900, 500).rows,
    ).toBe(0);
    expect(readerMovement([], 900, 500)).toEqual({ rows: 0, kept: [] });
  });

  it("takes the base at the latest position at or before now minus the reply time", () => {
    const positions = [at(0, 0, 30), at(400, 100, 130), at(500, 200, 230)];

    // A position exactly `replyMs` ago is the base: 400 is 500 before 900, and
    // 500 is 400 before it.
    expect(readerMovement(positions, 900, 500).rows).toBe(230 - 130);
    expect(readerMovement(positions, 900, 400).rows).toBe(230 - 230);
  });

  it("uses the oldest position when the reader was not watched that long", () => {
    const positions = [at(800, 10, 40), at(900, 70, 100)];

    expect(readerMovement(positions, 900, 5_000).rows).toBe(100 - 40);
  });

  it("measures nothing, and keeps only the latest position, while no reply time is known", () => {
    const positions = [at(0, 0, 10), at(300, 5, 15), at(900, 14, 24)];

    expect(readerMovement(positions, 900, null)).toEqual({
      rows: 0,
      kept: [at(900, 14, 24)],
    });
  });
});

describe("the positions still needed to measure the next movement", () => {
  const positions = [
    at(0, 0, 10),
    at(300, 5, 15),
    at(600, 9, 19),
    at(900, 14, 24),
  ];

  it("keeps the latest one before the cut and everything after it", () => {
    expect(readerMovement(positions, 900, 500).kept).toEqual([
      at(300, 5, 15),
      at(600, 9, 19),
      at(900, 14, 24),
    ]);
  });

  it("keeps all of them when the first is the one before the cut", () => {
    expect(readerMovement(positions, 900, 5_000).kept).toBe(positions);
  });
});

describe("the page that holds a lead", () => {
  it("is the smallest whole number of units holding the lead, at least one", () => {
    expect(readAheadPageRows(0, 100, 200)).toBe(100);
    expect(readAheadPageRows(1, 100, 200)).toBe(100);
    expect(readAheadPageRows(100, 100, 200)).toBe(100);
    expect(readAheadPageRows(101, 100, 200)).toBe(200);
    expect(readAheadPageRows(-150, 100, 200)).toBe(200);
  });

  it("stops at the most whole units within the cap", () => {
    expect(readAheadPageRows(5_000, 100, 200)).toBe(200);
    expect(readAheadPageRows(5_000, 100, 250)).toBe(200);
    expect(readAheadPageRows(5_000, 100, 90)).toBe(100);
  });
});

describe("the reply time", () => {
  it("is seeded by the first reply, extension or not", () => {
    expect(withReplyTime(null, 80, false)).toEqual({
      ms: 80,
      extension: false,
    });
    expect(withReplyTime(null, 80, true)).toEqual({ ms: 80, extension: true });
  });

  it("is replaced by the first extension reply, even a shorter one", () => {
    const seed = withReplyTime(null, 300, false);

    expect(withReplyTime(seed, 50, true)).toEqual({ ms: 50, extension: true });
  });

  it("is the longest extension reply once one exists", () => {
    let time: ReplyTime = withReplyTime(null, 300, false);
    time = withReplyTime(time, 50, true);
    time = withReplyTime(time, 120, true);
    time = withReplyTime(time, 70, true);

    expect(time).toEqual({ ms: 120, extension: true });
  });

  it("is never touched by a reply that is not an extension", () => {
    const seed = withReplyTime(null, 40, false);
    expect(withReplyTime(seed, 900, false)).toBe(seed);

    const measured = withReplyTime(seed, 60, true);
    expect(withReplyTime(measured, 900, false)).toBe(measured);
  });
});
