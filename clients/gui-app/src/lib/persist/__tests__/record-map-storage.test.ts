import { describe, expect, it, vi } from "vitest";
import { recordMapStorageKey } from "@/lib/persist/keys";
import { createRecordMapStorage } from "@/lib/persist/record-map-storage";

describe("createRecordMapStorage", () => {
  it("makes a record again on the next identical save when storage dropped it", () => {
    const name = "traycer-gui-app:record-map-dropped-write";
    const key = recordMapStorageKey(name, "record-1");
    const storage = createRecordMapStorage("sends", () => true);
    const value = JSON.stringify({
      state: { sends: { "record-1": { id: "record-1" } } },
      version: 1,
    });
    const write = localStorage.setItem.bind(localStorage);
    const drop = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementationOnce(() => undefined);
    drop.mockImplementation((itemKey: string, itemValue: string): void => {
      write(itemKey, itemValue);
    });

    storage.setItem(name, value);
    expect(localStorage.getItem(key)).toBeNull();

    storage.setItem(name, value);
    expect(localStorage.getItem(key)).toBe(JSON.stringify({ id: "record-1" }));
  });
});
