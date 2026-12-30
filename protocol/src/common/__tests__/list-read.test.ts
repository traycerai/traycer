import { expect, it } from "vitest";
import { isListRead, retryListRead } from "../list-read";

it("rejects a missing separator and a 48-character label outside the caller set", () => {
  expect(isListRead("desktop-fleet")).toBe(false);
  expect(isListRead(`${"a".repeat(42)}:timer`)).toBe(false);
});

it("keeps the caller when retrying a longest valid label", () => {
  const read = "dashboard-sandboxes:invalid-cursor";
  expect(isListRead(read)).toBe(true);
  expect(retryListRead(read)).toBe("dashboard-sandboxes:retry");
});
