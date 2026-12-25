import { beforeAll, expect, it } from "vitest";

// The phone's engine has none, and only then is the stand-in installed. Each
// test file has its own globals, so nothing is put back.
beforeAll(async () => {
  Reflect.deleteProperty(Intl.DateTimeFormat.prototype, "formatRange");
  await import("../format-range");
});

/** As the work history formats it. */
const days = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

it.each([
  ["2026-12-05", "2026-12-05", "Dec 5"],
  ["2026-12-05", "2026-12-07", "Dec 5 – 7"],
  ["2026-11-30", "2026-12-02", "Nov 30 – Dec 2"],
  ["2026-12-30", "2027-01-02", "Dec 30 – Jan 2"],
])("writes %s to %s as %s", (from, to, shown) => {
  expect(days.formatRange(new Date(from), new Date(to))).toBe(shown);
});
