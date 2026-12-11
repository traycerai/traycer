/**
 * The GUI's appearance mode and Android's backed-up copy of it, kept one value.
 * The settings store is a small stand-in that tells its subscribers about every
 * pick, including one the sync itself applies.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  parseAppearanceMode,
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
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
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

    expect(sync.written).toEqual(["dark"]);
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
