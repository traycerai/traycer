import { afterEach, describe, expect, it, vi } from "vitest";
import { useSettingsStore } from "@traycer-clients/gui-app/src/stores/settings/settings-store";
import {
  initializeAppearance,
  parseAppearanceMode,
  startAppearanceModeSync,
  type AppearanceMode,
  type RestorablePreferencesRead,
} from "../src/restorable-preferences";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Android appearance", () => {
  it("accepts only the three modes", () => {
    expect(
      ["system", "light", "dark", "DARK", null].map(parseAppearanceMode),
    ).toEqual(["system", "light", "dark", null, null]);
  });
  it("does not write when the native value already matches", async () => {
    const save = vi.fn(async () => {});
    const apply = vi.fn();
    await startAppearanceModeSync({
      plugin: {
        read: async () => ({ appearanceMode: "light" }),
        setAppearanceMode: save,
      },
      current: () => "light",
      apply,
      subscribe: () => {},
    });
    expect(save).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
  });
  it("writes the GUI choice if native appearance is absent", async () => {
    const save = vi.fn(async () => {});
    await startAppearanceModeSync({
      plugin: {
        read: async () => ({ appearanceMode: null }),
        setAppearanceMode: save,
      },
      current: () => "light",
      apply: () => {},
      subscribe: () => {},
    });
    expect(save).toHaveBeenCalledWith({ appearanceMode: "light" });
  });
  it("does not replace an unreadable native preference with the GUI default", async () => {
    const save = vi.fn(async () => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await startAppearanceModeSync({
      plugin: {
        read: async () => {
          throw new Error("unavailable");
        },
        setAppearanceMode: save,
      },
      current: () => "light",
      apply: () => {},
      subscribe: () => {},
    });
    expect(save).not.toHaveBeenCalled();
  });
  it("does not replay an obsolete WebView receipt", async () => {
    localStorage.setItem(
      "traycer:pending-android-appearance",
      JSON.stringify({ mode: "dark", id: "old" }),
    );
    const save = vi.fn(async () => {});
    const apply = vi.fn();
    await initializeAppearance({
      plugin: {
        read: async () => ({ appearanceMode: "light" }),
        setAppearanceMode: save,
      },
      current: () => "dark",
      apply,
      subscribe: () => {},
      timeoutMs: 100,
      waitForRetry: async () => "continue",
    });
    expect(save).not.toHaveBeenCalled();
    expect(apply).toHaveBeenCalledWith("light");
  });
  it("projects confirmed native appearance even if GUI persistence throws", async () => {
    useSettingsStore.getState().setTheme("light");
    const setItem = vi.fn(() => {
      throw new Error("unavailable");
    });
    vi.stubGlobal("localStorage", {
      getItem: () => null,
      setItem,
      removeItem: () => {},
    });
    await initializeAppearance({
      plugin: {
        read: async () => ({ appearanceMode: "dark" }),
        setAppearanceMode: async () => {},
      },
      current: () => useSettingsStore.getState().theme,
      apply: (mode) => useSettingsStore.getState().setTheme(mode),
      subscribe: () => {},
      timeoutMs: 100,
      waitForRetry: async () => {
        throw new Error("unexpected retry");
      },
    });
    expect(useSettingsStore.getState().theme).toBe("dark");
    expect(setItem).toHaveBeenCalled();
  });
  it("continues without touching native appearance when the initial read stalls and ignores its late result", async () => {
    let complete: (result: RestorablePreferencesRead) => void = () => {};
    const read = vi.fn(
      () =>
        new Promise<RestorablePreferencesRead>((resolve) => {
          complete = resolve;
        }),
    );
    const setAppearanceMode = vi.fn(async () => {});
    const apply = vi.fn();
    const subscribe = vi.fn();
    await initializeAppearance({
      plugin: { read, setAppearanceMode },
      current: () => "light",
      apply,
      subscribe,
      timeoutMs: 1,
      waitForRetry: async () => "continue",
    });
    complete({ appearanceMode: "dark" });
    await Promise.resolve();
    expect(apply).not.toHaveBeenCalled();
    expect(subscribe).not.toHaveBeenCalled();
    expect(setAppearanceMode).not.toHaveBeenCalled();
  });
  it("retries a failed native save even when storage is unavailable", async () => {
    let pick: (mode: AppearanceMode) => void = () => {};
    const save = vi
      .fn()
      .mockRejectedValueOnce(new Error("disk"))
      .mockResolvedValue(undefined);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(window, "confirm").mockReturnValue(true);
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("unavailable");
      },
    });
    await startAppearanceModeSync({
      plugin: {
        read: async () => ({ appearanceMode: "light" }),
        setAppearanceMode: save,
      },
      current: () => "light",
      apply: () => {},
      subscribe: (listener) => {
        pick = listener;
      },
    });
    pick("dark");
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(save).toHaveBeenLastCalledWith({ appearanceMode: "dark" });
  });
  it("reports a stalled write and never starts a later write ahead of it", async () => {
    vi.useFakeTimers();
    let pick: (mode: AppearanceMode) => void = () => {};
    let finish: () => void = () => {};
    const save = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      )
      .mockResolvedValue(undefined);
    const alert = vi.spyOn(window, "alert").mockImplementation(() => {});
    await startAppearanceModeSync({
      plugin: {
        read: async () => ({ appearanceMode: "light" }),
        setAppearanceMode: save,
      },
      current: () => "light",
      apply: () => {},
      subscribe: (listener) => {
        pick = listener;
      },
    });
    pick("dark");
    await Promise.resolve();
    pick("system");
    await vi.advanceTimersByTimeAsync(5000);
    expect(alert).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledTimes(1);
    finish();
    await vi.runAllTimersAsync();
    expect(save).toHaveBeenLastCalledWith({ appearanceMode: "system" });
  });
  it("keeps a selection made while native mode is loading", async () => {
    let pick: (mode: AppearanceMode) => void = () => {};
    const apply = vi.fn();
    const save = vi.fn(async () => {});
    await startAppearanceModeSync({
      plugin: {
        read: async () => {
          pick("system");
          return { appearanceMode: "dark" };
        },
        setAppearanceMode: save,
      },
      current: () => "light",
      apply,
      subscribe: (listener) => {
        pick = listener;
      },
    });
    expect(apply).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledWith({ appearanceMode: "system" });
  });
});
