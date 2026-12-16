import { describe, expect, it } from "vitest";
import { EPIC_INDEX_MAX_READ_MARKS } from "@traycer/protocol/host/epic/index-subscribe";
import {
  compareEpicIndexActivity,
  epicIndexDeviceReadMarksFromWire,
  epicIndexReadMarksForWire,
  evictEpicIndexReadMarks,
  isEpicIndexActivityUnread,
  issueEpicIndexWatermark,
  recordEpicIndexReadMark,
  type EpicIndexDeviceReadMarks,
} from "../epic-index-read-marks";

const HELD: EpicIndexDeviceReadMarks = {
  history: "h1",
  watermark: "100",
  marks: { a: "150", b: "300" },
};

describe("epic index read marks", () => {
  describe("compare", () => {
    it("orders by length first, then by code unit", () => {
      expect(compareEpicIndexActivity("9", "10")).toBe(-1);
      expect(compareEpicIndexActivity("100", "99")).toBe(1);
      expect(compareEpicIndexActivity("123", "124")).toBe(-1);
      expect(compareEpicIndexActivity("7", "7")).toBe(0);
    });
  });

  describe("unread", () => {
    it("reads unread only above the watermark and the artifact's own mark", () => {
      expect(isEpicIndexActivityUnread("101", "100", null)).toBe(true);
      expect(isEpicIndexActivityUnread("100", "100", null)).toBe(false);
      expect(isEpicIndexActivityUnread("150", "100", "150")).toBe(false);
      expect(isEpicIndexActivityUnread("151", "100", "150")).toBe(true);
      expect(isEpicIndexActivityUnread(null, "0", null)).toBe(false);
    });
  });

  describe("issue", () => {
    it("replaces what is held for another history, marks included", () => {
      expect(issueEpicIndexWatermark(HELD, "h2", "10")).toEqual({
        history: "h2",
        watermark: "10",
        marks: {},
      });
    });

    it("replaces nothing held with the issued watermark", () => {
      expect(issueEpicIndexWatermark(null, "h1", "10")).toEqual({
        history: "h1",
        watermark: "10",
        marks: {},
      });
    });

    it("raises the watermark of the same history and drops the marks at or below it", () => {
      expect(issueEpicIndexWatermark(HELD, "h1", "150")).toEqual({
        history: "h1",
        watermark: "150",
        marks: { b: "300" },
      });
    });

    it("never lowers the watermark of the same history", () => {
      expect(issueEpicIndexWatermark(HELD, "h1", "50")).toEqual(HELD);
    });
  });

  describe("record", () => {
    it("records a read above the watermark", () => {
      expect(recordEpicIndexReadMark(HELD, "h1", "c", "120")).toEqual({
        ...HELD,
        marks: { ...HELD.marks, c: "120" },
      });
    });

    it("raises an artifact's own mark", () => {
      expect(recordEpicIndexReadMark(HELD, "h1", "a", "151")?.marks.a).toBe(
        "151",
      );
    });

    it.each([
      ["nothing held", null, "h1", "c", "120"],
      ["another history", HELD, "h2", "c", "120"],
      ["an activity at the watermark", HELD, "h1", "c", "100"],
      ["an activity below the watermark", HELD, "h1", "c", "99"],
      ["an activity below the artifact's mark", HELD, "h1", "b", "299"],
      ["an activity equal to the artifact's mark", HELD, "h1", "b", "300"],
    ] as const)("changes nothing for %s", (_label, held, history, id, at) => {
      expect(recordEpicIndexReadMark(held, history, id, at)).toBeNull();
    });
  });

  describe("eviction", () => {
    it("keeps the highest activity and breaks ties by dropping the lowest id first", () => {
      const evicted = evictEpicIndexReadMarks(
        { a: "5", b: "5", c: "5", d: "9", e: "10" },
        3,
      );
      expect(Object.keys(evicted).sort()).toEqual(["c", "d", "e"]);
    });

    it("leaves a set within the budget untouched", () => {
      const marks = { a: "1", b: "2" };
      expect(evictEpicIndexReadMarks(marks, 2)).toBe(marks);
    });

    it("holds at most the budget when a mark is recorded at the limit, and never marks the unread one read", () => {
      const marks = Object.fromEntries(
        Array.from({ length: EPIC_INDEX_MAX_READ_MARKS }, (_, index) => [
          `m${String(index).padStart(5, "0")}`,
          String(1_000 + index),
        ]),
      );
      const held = { history: "h1", watermark: "0", marks };

      const next = recordEpicIndexReadMark(held, "h1", "fresh", "999999");

      expect(Object.keys(next?.marks ?? {})).toHaveLength(
        EPIC_INDEX_MAX_READ_MARKS,
      );
      expect(next?.marks.fresh).toBe("999999");
      expect(next?.marks.m00000).toBeUndefined();
      expect(next?.marks.m00001).toBe("1001");
    });

    it("records nothing when the new mark is itself the lowest and would be evicted", () => {
      const marks = Object.fromEntries(
        Array.from({ length: EPIC_INDEX_MAX_READ_MARKS }, (_, index) => [
          `m${index}`,
          String(1_000 + index),
        ]),
      );

      expect(
        recordEpicIndexReadMark(
          { history: "h1", watermark: "0", marks },
          "h1",
          "low",
          "500",
        ),
      ).toBeNull();
    });
  });

  describe("wire", () => {
    it("sends only marks above the watermark, by artifact id", () => {
      expect(
        epicIndexReadMarksForWire({
          history: "h1",
          watermark: "100",
          marks: { z: "200", a: "150", old: "90" },
        }),
      ).toEqual({
        history: "h1",
        watermark: "100",
        marks: [
          { artifactId: "a", activity: "150" },
          { artifactId: "z", activity: "200" },
        ],
      });
    });

    it("reads the higher of two marks for one artifact and drops those at or below the watermark", () => {
      expect(
        epicIndexDeviceReadMarksFromWire({
          history: "h1",
          watermark: "100",
          marks: [
            { artifactId: "a", activity: "120" },
            { artifactId: "a", activity: "130" },
            { artifactId: "b", activity: "100" },
          ],
        }),
      ).toEqual({ history: "h1", watermark: "100", marks: { a: "130" } });
    });

    it("keeps the mark of an artifact whose id is __proto__ across the wire", () => {
      const held = {
        history: "h1",
        watermark: "100",
        marks: Object.fromEntries([["__proto__", "150"]]),
      };

      const wire = epicIndexReadMarksForWire(held);
      const back = epicIndexDeviceReadMarksFromWire(wire);

      expect(wire.marks).toEqual([
        { artifactId: "__proto__", activity: "150" },
      ]);
      expect(Object.entries(back.marks)).toEqual([["__proto__", "150"]]);
    });
  });
});
