import { expect, it } from "vitest";
import { credits, spendProgress } from "../spend-credits";

it("preserves the last millionth above Number.MAX_SAFE_INTEGER", () => {
  expect(credits("9007199254740993")).toBe("9007199254.740993");
  expect(
    spendProgress("79999999999999999", "100000000000000000"),
  ).toMatchObject({
    warned: false,
    percent: 79,
  });
  expect(spendProgress("80000000000000000", "100000000000000000")).toEqual({
    warned: true,
    reached: false,
    percent: 80,
    left: "20000000000",
    over: null,
  });
});

it("distinguishes an unlimited month, a zero ceiling and an overshoot", () => {
  expect(spendProgress("0", null)).toBeNull();
  expect(spendProgress("0", "0")).toMatchObject({
    reached: true,
    percent: 100,
    over: null,
  });
  expect(spendProgress("1000001", "1000000")).toMatchObject({
    reached: true,
    percent: 100,
    over: "0.000001",
  });
});
