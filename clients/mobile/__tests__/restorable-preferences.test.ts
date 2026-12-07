/**
 * The GUI's appearance mode and Android's backed-up copy of it, kept one value.
 * The settings store is a small stand-in that tells its subscribers about every
 * pick, including one the sync itself applies.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSettingsStore } from "@traycer-clients/gui-app/src/stores/settings/settings-store";
import {
  initializeAppearance,
  parseAppearanceMode,
  reconcilePendingAppearance,
  startAppearanceModeSync,
  type AppearanceMode,
  type RestorablePreferencesRead,
} from "../src/restorable-preferences";

describe("parseAppearanceMode", () => {
  it("admits the three listed modes and nothing else", () => {
    expect(["system", "light", "dark"].map(parseAppearanceMode)).toEqual([
      "system",
      "light",
      "dark",
    ]);
    expect(["DARK", 1, undefined].map(parseAppearanceMode)).toEqual([
      null,
      null,
      null,
    ]);
  });
});

type Pick = (mode: AppearanceMode) => void;

describe("startAppearanceModeSync", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  /** Starts the sync on a GUI set to Light. */
  const start = async (
    read: (pick: Pick) => Promise<RestorablePreferencesRead>,
    save: () => Promise<void>,
  ): Promise<{
    readonly current: () => AppearanceMode;
    readonly pick: Pick;
    readonly written: AppearanceMode[];
  }> => {
    let theme: AppearanceMode = "light";
    const listeners: Pick[] = [];
    const pick: Pick = (mode) => {
      theme = mode;
      for (const listener of listeners) listener(mode);
    };
    const written: AppearanceMode[] = [];
    await startAppearanceModeSync({
      plugin: {
        read: () => read(pick),
        setAppearanceMode: ({ appearanceMode }) => {
          written.push(appearanceMode);
          return save();
        },
      },
      current: () => theme,
      apply: pick,
      subscribe: (listener) => {
        listeners.push(listener);
      },
    });
    return { current: () => theme, pick, written };
  };

  const saved = (): Promise<void> => Promise.resolve();

  const stored =
    (appearanceMode: string | null) => (): Promise<RestorablePreferencesRead> =>
      Promise.resolve({ appearanceMode });

  it("applies a stored mode that differs from the GUI's", async () => {
    const sync = await start(stored("dark"), saved);

    expect(sync.current()).toBe("dark");
    expect(sync.written).toEqual(["dark"]);
  });

  it("neither applies nor writes a stored mode the GUI already has", async () => {
    const sync = await start(stored("light"), saved);

    expect(sync.written).toEqual([]);
  });

  it("writes the GUI's mode when none is stored", async () => {
    const sync = await start(stored(null), saved);

    expect(sync.written).toEqual(["light"]);
  });

  it("writes nothing when the read fails, and still saves a later pick", async () => {
    const sync = await start(
      () => Promise.reject(new Error("unreadable")),
      saved,
    );
    expect(sync.written).toEqual([]);

    sync.pick("dark");

    await vi.waitFor(() => expect(sync.written).toEqual(["dark"]));
  });

  it("reconciles a failed selection before the next startup reads the native mode", async () => {
    const sync = await start(stored("light"), () =>
      Promise.reject(new Error("disk")),
    );
    sync.pick("dark");
    await vi.waitFor(() => expect(console.warn).toHaveBeenCalled());
    expect(
      JSON.parse(
        localStorage.getItem("traycer:pending-android-appearance") ?? "null",
      ),
    ).toMatchObject({ mode: "dark" });

    const savedModes: AppearanceMode[] = [];
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await reconcilePendingAppearance(
      {
        read: stored("light"),
        setAppearanceMode: async ({ appearanceMode }) => {
          savedModes.push(appearanceMode);
        },
      },
      () => localStorage,
      { appearanceMode: "light" },
    );
    expect(savedModes).toEqual(["dark"]);
    expect(
      localStorage.getItem("traycer:pending-android-appearance"),
    ).toBeNull();
  });

  it("keeps the last dark receipt when an earlier dark write succeeds and the final write fails", async () => {
    let firstDone: () => void = () => {};
    const first = new Promise<void>((resolve) => {
      firstDone = resolve;
    });
    let calls = 0;
    const sync = await start(stored("light"), () => {
      calls += 1;
      if (calls === 1) return first;
      if (calls === 2) return Promise.resolve();
      return Promise.reject(new Error("final write failed"));
    });
    sync.pick("dark");
    await vi.waitFor(() => expect(calls).toBe(1));
    sync.pick("light");
    sync.pick("dark");
    firstDone();
    await vi.waitFor(() => expect(calls).toBe(3));
    await vi.waitFor(() => expect(console.warn).toHaveBeenCalled());
    expect(
      JSON.parse(
        localStorage.getItem("traycer:pending-android-appearance") ?? "null",
      ),
    ).toMatchObject({ mode: "dark" });
  });

  it("still attempts the native save when pending metadata cannot be written", async () => {
    const sync = await start(stored("light"), saved);
    const spy = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("unavailable");
      });
    sync.pick("dark");
    await vi.waitFor(() => expect(sync.written).toEqual(["dark"]));
    spy.mockRestore();
  });

  it("offers a retry of the current native save if pending metadata is unavailable", async () => {
    let attempts = 0;
    const sync = await start(stored("light"), () => {
      attempts += 1;
      return attempts === 1
        ? Promise.reject(new Error("disk"))
        : Promise.resolve();
    });
    vi.stubGlobal("localStorage", {
      setItem: () => {
        throw new Error("unavailable");
      },
      getItem: () => null,
      removeItem: () => {},
    });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    sync.pick("dark");
    await vi.waitFor(() => expect(attempts).toBe(2));
  });

  it("invalidates an older receipt before saving a newer choice without metadata", async () => {
    let pending: string | null = JSON.stringify({ mode: "dark", id: "old" });
    let nativeMode: AppearanceMode = "dark";
    const sync = await start(stored("light"), async () => {
      expect(pending).toBeNull();
      nativeMode = "light";
    });
    vi.stubGlobal("localStorage", {
      setItem: () => {
        throw new Error("full");
      },
      getItem: () => pending,
      removeItem: () => {
        pending = null;
      },
    });
    sync.pick("light");
    await vi.waitFor(() => expect(nativeMode).toBe("light"));
    await reconcilePendingAppearance(
      {
        read: stored(nativeMode),
        setAppearanceMode: async ({ appearanceMode }) => {
          nativeMode = appearanceMode;
        },
      },
      () => localStorage,
      { appearanceMode: nativeMode },
    );
    expect(nativeMode).toBe("light");
  });

  it("does not save a newer choice when an older receipt cannot be removed", async () => {
    const sync = await start(stored("light"), saved);
    vi.stubGlobal("localStorage", {
      setItem: () => {
        throw new Error("full");
      },
      removeItem: () => {
        throw new Error("unavailable");
      },
    });
    vi.spyOn(window, "confirm").mockReturnValue(false);
    sync.pick("dark");
    await vi.waitFor(() => expect(window.confirm).toHaveBeenCalled());
    expect(sync.written).toEqual([]);
  });

  it.each(["getter", "receipt"])(
    "reads the native mode when optional storage %s throws",
    async (failure) => {
      const read = vi.fn(stored("dark"));
      const apply = vi.fn();
      await initializeAppearance({
        plugin: { read, setAppearanceMode: saved },
        storage: () => {
          if (failure === "getter") throw new Error("storage unavailable");
          return {
            length: 0,
            clear: () => {},
            key: () => null,
            getItem: () => {
              throw new Error("receipt unavailable");
            },
            setItem: () => {},
            removeItem: () => {},
          };
        },
        timeoutMs: 100,
        current: () => "light",
        apply,
        subscribe: () => {},
        waitForRetry: async () => {
          throw new Error("unexpected retry");
        },
      });
      expect(read).toHaveBeenCalledTimes(1);
      expect(apply).toHaveBeenCalledWith("dark");
    },
  );

  it("keeps a confirmed native value when an older receipt reappears after restart", async () => {
    localStorage.setItem(
      "traycer:pending-android-appearance",
      JSON.stringify({ mode: "dark", id: "rolled-back" }),
    );
    const save = vi.fn(saved);
    const apply = vi.fn();
    vi.spyOn(window, "confirm").mockReturnValue(false);
    await initializeAppearance({
      plugin: { read: stored("light"), setAppearanceMode: save },
      storage: () => localStorage,
      timeoutMs: 100,
      current: () => "dark",
      apply,
      subscribe: () => {},
      waitForRetry: async () => {
        throw new Error("unexpected retry");
      },
    });
    expect(save).not.toHaveBeenCalled();
    expect(apply).toHaveBeenCalledWith("light");
  });

  it("projects into the real settings store when GUI persistence throws", async () => {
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
      plugin: { read: stored("dark"), setAppearanceMode: saved },
      storage: () => localStorage,
      timeoutMs: 100,
      current: () => useSettingsStore.getState().theme,
      apply: (mode) => useSettingsStore.getState().setTheme(mode),
      subscribe: () => {},
      waitForRetry: async () => {
        throw new Error("unexpected retry");
      },
    });
    expect(useSettingsStore.getState().theme).toBe("dark");
    expect(setItem).toHaveBeenCalled();
  });

  it("keeps a stalled initial bridge call single-flight and allows a fresh process to recover", async () => {
    const read = vi.fn(() => new Promise<RestorablePreferencesRead>(() => {}));
    const apply = vi.fn();
    let retries = 0;
    const base = {
      plugin: { read, setAppearanceMode: saved },
      storage: () => localStorage,
      timeoutMs: 1,
      current: (): AppearanceMode => "light",
      apply,
      subscribe: (_listener: Pick): void => {},
      waitForRetry: async (): Promise<void> => {
        retries += 1;
        if (retries === 2) throw new Error("force-stop");
      },
    };
    await expect(initializeAppearance(base)).rejects.toThrow("force-stop");
    expect(read).toHaveBeenCalledTimes(1);
    expect(apply).not.toHaveBeenCalled();

    const nextProcessRead = vi.fn(stored("dark"));
    await initializeAppearance({
      ...base,
      plugin: { read: nextProcessRead, setAppearanceMode: saved },
    });
    expect(apply).toHaveBeenCalledWith("dark");
  });

  it("keeps a pick made while the stored mode was being read", async () => {
    const sync = await start((pick) => {
      pick("system");
      return Promise.resolve({ appearanceMode: "dark" });
    }, saved);

    expect(sync.current()).toBe("system");
    expect(sync.written).toEqual(["system"]);
  });

  it("swallows a failed write", async () => {
    const error = new Error("not saved");

    await start(stored(null), () => Promise.reject(error));

    await vi.waitFor(() => {
      expect(console.warn).toHaveBeenCalledWith(
        "[mobile] appearance mode not saved",
        error,
      );
    });
  });
});
