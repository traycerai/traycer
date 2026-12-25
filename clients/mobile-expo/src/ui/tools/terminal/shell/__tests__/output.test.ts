import { expect, it, vi } from "vitest";
import { lineTime, markedText } from "../output";

vi.mock("react-native", () => ({
  AppState: { addEventListener: vi.fn() },
}));

const mark = (start: number, end: number) => ({ start, end, active: false });

it("cuts a line into plain and found pieces without losing text", () => {
  const first = mark(0, 2);
  const second = mark(2, 3);
  const last = mark(5, 7);
  expect(markedText("abcdefg", [first, second, last])).toEqual([
    { text: "ab", mark: first },
    { text: "c", mark: second },
    { text: "de", mark: null },
    { text: "fg", mark: last },
  ]);
  const middle = mark(1, 2);
  expect(markedText("abc", [middle])).toEqual([
    { text: "a", mark: null },
    { text: "b", mark: middle },
    { text: "c", mark: null },
  ]);
  expect(markedText("abc", [])).toEqual([{ text: "abc", mark: null }]);
});

it("writes a line's time as 24-hour local time", () => {
  expect(lineTime(new Date(2026, 0, 2, 3, 4, 5).getTime())).toBe("03:04:05");
  expect(lineTime(new Date(2026, 0, 2, 23, 0, 0).getTime())).toBe("23:00:00");
  expect(lineTime(null)).toBe("--:--:--");
});
