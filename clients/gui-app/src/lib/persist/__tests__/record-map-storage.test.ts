import { afterEach, describe, expect, it, vi } from "vitest";
import { createRecordMapStorage } from "@/lib/persist/record-map-storage";
import { recordMapStorageKey } from "@/lib/persist/keys";

const NAME = "record-map-test";

function snapshot(records: Record<string, unknown>): string {
  return JSON.stringify({ state: { bySurface: records }, version: 1 });
}

afterEach(() => {
  localStorage.clear();
});

describe("a record map write that fails part way", () => {
  it("rolls back a record it had already replaced", () => {
    const storage = createRecordMapStorage("bySurface");
    const before = { a: { key: "a-1" }, b: { key: "b-1" } };
    storage.setItem(NAME, snapshot(before));
    const real = localStorage.setItem.bind(localStorage);
    const full = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation((key, value) => {
        if (key === recordMapStorageKey(NAME, "b"))
          throw new DOMException("full", "QuotaExceededError");
        real(key, value);
      });
    try {
      expect(() =>
        storage.setItem(
          NAME,
          snapshot({ a: { key: "a-2" }, b: { key: "b-2" } }),
        ),
      ).toThrow();
    } finally {
      full.mockRestore();
    }

    storage.setItem(NAME, snapshot(before));

    expect(JSON.parse(storage.getItem(NAME) ?? "null")).toMatchObject({
      state: { bySurface: before },
    });
  });
});
