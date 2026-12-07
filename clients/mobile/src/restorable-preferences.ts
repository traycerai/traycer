import { registerPlugin } from "@capacitor/core";

/**
 * The GUI's `theme` setting: the one preference Android's backup and device
 * transfer carry (`RestorablePreferences.java`, which admits these same three
 * values and nothing else).
 */
export type AppearanceMode = "system" | "light" | "dark";

const APPEARANCE_MODES: readonly AppearanceMode[] = ["system", "light", "dark"];

export function parseAppearanceMode(value: unknown): AppearanceMode | null {
  return APPEARANCE_MODES.find((mode) => mode === value) ?? null;
}

export interface RestorablePreferencesRead {
  readonly appearanceMode: string | null;
}

export interface RestorablePreferencesPluginSlice {
  read(): Promise<RestorablePreferencesRead>;
  setAppearanceMode(options: {
    readonly appearanceMode: AppearanceMode;
  }): Promise<void>;
}

export const RestorablePreferences =
  registerPlugin<RestorablePreferencesPluginSlice>("RestorablePreferences");

const PENDING_APPEARANCE_KEY = "traycer:pending-android-appearance";

interface AppearanceReceipt {
  readonly mode: AppearanceMode;
  readonly id: string;
}

function parseReceipt(raw: string): AppearanceReceipt | null {
  try {
    const value: unknown = JSON.parse(raw);
    if (
      typeof value !== "object" ||
      value === null ||
      !("mode" in value) ||
      !("id" in value)
    )
      return null;
    const mode = parseAppearanceMode(value.mode);
    return mode !== null && typeof value.id === "string" && value.id.length > 0
      ? { mode, id: value.id }
      : null;
  } catch {
    return null;
  }
}

/** Ask before applying a receipt that may be older than the native value. */
export async function reconcilePendingAppearance(
  plugin: RestorablePreferencesPluginSlice,
  getStorage: () => Storage,
  native: RestorablePreferencesRead,
): Promise<RestorablePreferencesRead> {
  let storage: Storage;
  let raw: string | null;
  try {
    storage = getStorage();
    raw = storage.getItem(PENDING_APPEARANCE_KEY);
  } catch {
    return native;
  }
  if (raw === null) return native;
  const receipt = parseReceipt(raw);
  let result = native;
  if (
    receipt !== null &&
    receipt.mode !== native.appearanceMode &&
    window.confirm(`Apply your unsaved ${receipt.mode} appearance choice?`)
  ) {
    await plugin.setAppearanceMode({ appearanceMode: receipt.mode });
    result = { appearanceMode: receipt.mode };
  }
  try {
    if (storage.getItem(PENDING_APPEARANCE_KEY) === raw)
      storage.removeItem(PENDING_APPEARANCE_KEY);
  } catch {
    // Native remains authoritative if receipt cleanup is unavailable.
  }
  return result;
}

export interface AppearanceModeSyncDeps {
  readonly plugin: RestorablePreferencesPluginSlice;
  readonly current: () => AppearanceMode;
  readonly apply: (mode: AppearanceMode) => void;
  /** Calls `listener` with each new mode. */
  readonly subscribe: (listener: (mode: AppearanceMode) => void) => void;
}

export interface AppearanceBootstrapDeps extends AppearanceModeSyncDeps {
  readonly storage: () => Storage;
  readonly waitForRetry: () => Promise<void>;
  readonly timeoutMs: number;
}

/** Complete the initial read and any owed write before a product view can mount. */
export async function initializeAppearance(
  deps: AppearanceBootstrapDeps,
): Promise<void> {
  let firstRead: RestorablePreferencesRead;
  let inFlight: Promise<RestorablePreferencesRead> | null = null;
  while (true) {
    try {
      if (inFlight === null) {
        inFlight = (async () => {
          const native = await deps.plugin.read();
          if (
            native.appearanceMode !== null &&
            parseAppearanceMode(native.appearanceMode) === null
          )
            throw new Error("invalid appearance mode");
          return reconcilePendingAppearance(deps.plugin, deps.storage, native);
        })();
        void inFlight.catch(() => {
          inFlight = null;
        });
      }
      firstRead = await Promise.race([
        inFlight,
        new Promise<never>((_resolve, reject) => {
          window.setTimeout(
            () => reject(new Error("appearance read timed out")),
            deps.timeoutMs,
          );
        }),
      ]);
      const mode = parseAppearanceMode(firstRead.appearanceMode);
      if (firstRead.appearanceMode !== null && mode === null)
        throw new Error("invalid appearance mode");
      if (mode !== null) {
        try {
          deps.apply(mode);
        } catch (error: unknown) {
          if (deps.current() !== mode) throw error;
        }
      }
      break;
    } catch {
      await deps.waitForRetry();
    }
  }
  await startAppearanceModeSync({
    ...deps,
    plugin: {
      read: () => Promise.resolve(firstRead),
      setAppearanceMode: (options) => deps.plugin.setAppearanceMode(options),
    },
  });
}

/**
 * Keeps the GUI's appearance mode and the native copy one value. The native
 * copy is written on every change and committed before the write resolves, so
 * it is the last choice even when the web view's own storage lost it: a start
 * applies it to the GUI. That is also how a restore, a device transfer or a
 * reset (`InstallationContinuity.java`) brings the mode back. With no native
 * copy yet (an installation from before it), the GUI's mode is written.
 * A choice the person makes while the copy is read wins over the copy.
 */
export async function startAppearanceModeSync(
  deps: AppearanceModeSyncDeps,
): Promise<void> {
  let changed = false;
  let writes: Promise<void> = Promise.resolve();
  let latest = 0;
  const write = (mode: AppearanceMode): void => {
    const sequence = ++latest;
    let receipt: string | null = null;
    let supersededReceiptCleared = true;
    try {
      const random = new Uint32Array(4);
      crypto.getRandomValues(random);
      receipt = JSON.stringify({ mode, id: Array.from(random).join("-") });
      localStorage.setItem(PENDING_APPEARANCE_KEY, receipt);
    } catch {
      receipt = null;
      // A stale receipt must not replay over a later successful native save.
      try {
        localStorage.removeItem(PENDING_APPEARANCE_KEY);
      } catch {
        supersededReceiptCleared = false;
      }
    }
    const savedReceipt = receipt;
    writes = writes.then(async () => {
      try {
        if (!supersededReceiptCleared)
          throw new Error("could not clear previous appearance choice");
        await deps.plugin.setAppearanceMode({ appearanceMode: mode });
        if (
          savedReceipt !== null &&
          localStorage.getItem(PENDING_APPEARANCE_KEY) === savedReceipt
        ) {
          localStorage.removeItem(PENDING_APPEARANCE_KEY);
        }
      } catch (error: unknown) {
        console.warn("[mobile] appearance mode not saved", error);
        if (
          savedReceipt === null &&
          sequence === latest &&
          window.confirm("Couldn't save your appearance setting. Try again?")
        )
          write(mode);
      }
    });
  };
  deps.subscribe((mode) => {
    changed = true;
    write(mode);
  });
  let stored: RestorablePreferencesRead;
  try {
    stored = await deps.plugin.read();
  } catch (error: unknown) {
    // No write either: it would replace a stored mode with the GUI's default.
    console.warn("[mobile] restorable preferences unreadable", error);
    return;
  }
  if (changed) return;
  const mode = parseAppearanceMode(stored.appearanceMode);
  if (mode === null) write(deps.current());
  else if (mode !== deps.current()) deps.apply(mode);
}
