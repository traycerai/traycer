/**
 * A write whose call to main rejects was never applied, so the window shows
 * main's record again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DesktopStateTestMain } from "./desktop-state-test-bridge";

const mains: DesktopStateTestMain[] = [];

describe("a rejected preference write", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const main of mains.splice(0)) await main.close();
  });

  it("puts the window back on main's record, which a reopen also shows", async () => {
    const main = await DesktopStateTestMain.create();
    mains.push(main);
    vi.resetModules();
    const storage = await import("@/lib/persist/preference-storage");
    await storage.openDesktopPreferences(main.bridge);
    const settings = await import("@/stores/settings/settings-store");
    const store = settings.useSettingsStore;
    await store.persist.rehydrate();
    const rejected = vi
      .spyOn(main.bridge, "setItem")
      .mockRejectedValueOnce(new Error("the call to main failed"));

    const restored = Promise.withResolvers<void>();
    const stopWatching = store.subscribe((state) => {
      if (state.pointerCursors) restored.resolve();
    });
    store.getState().setPointerCursors(false);
    expect(store.getState().pointerCursors).toBe(false);
    await restored.promise;
    stopWatching();
    expect(rejected).toHaveBeenCalledOnce();
    expect(store.getState().pointerCursors).toBe(true);
    vi.resetModules();
    const reopened = await import("@/lib/persist/preference-storage");
    await reopened.openDesktopPreferences(main.openWindow("window-2"));
    const fresh = await import("@/stores/settings/settings-store");
    await fresh.useSettingsStore.persist.rehydrate();
    expect(fresh.useSettingsStore.getState().pointerCursors).toBe(true);
  });
});
