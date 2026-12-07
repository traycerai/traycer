import { registerPlugin } from "@capacitor/core";

export type AppearanceMode = "system" | "light" | "dark";
const MODES: readonly AppearanceMode[] = ["system", "light", "dark"];
export function parseAppearanceMode(value: unknown): AppearanceMode | null {
  return MODES.find((mode) => mode === value) ?? null;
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

export interface AppearanceModeSyncDeps {
  readonly plugin: RestorablePreferencesPluginSlice;
  readonly current: () => AppearanceMode;
  readonly apply: (mode: AppearanceMode) => void;
  readonly subscribe: (listener: (mode: AppearanceMode) => void) => void;
}
export interface AppearanceBootstrapDeps extends AppearanceModeSyncDeps {
  readonly waitForRetry: () => Promise<"retry" | "continue">;
  readonly timeoutMs: number;
}

/** Apply a confirmed native preference before the first product view. */
export async function initializeAppearance(
  deps: AppearanceBootstrapDeps,
): Promise<void> {
  let inFlight: Promise<RestorablePreferencesRead> | null = null;
  while (true) {
    try {
      if (inFlight === null) {
        inFlight = deps.plugin.read();
        void inFlight.catch(() => {
          inFlight = null;
        });
      }
      const result = await Promise.race([
        inFlight,
        new Promise<never>((_resolve, reject) => {
          window.setTimeout(
            () => reject(new Error("appearance read timed out")),
            deps.timeoutMs,
          );
        }),
      ]);
      const mode = parseAppearanceMode(result.appearanceMode);
      if (result.appearanceMode !== null && mode === null)
        throw new Error("invalid appearance mode");
      if (mode !== null) {
        try {
          deps.apply(mode);
        } catch (error: unknown) {
          if (deps.current() !== mode) throw error;
        }
      }
      await startAppearanceModeSync({
        ...deps,
        plugin: {
          read: () => Promise.resolve(result),
          setAppearanceMode: (options) =>
            deps.plugin.setAppearanceMode(options),
        },
      });
      return;
    } catch {
      // Continuing intentionally leaves native appearance untouched for this session.
      if ((await deps.waitForRetry()) === "continue") return;
    }
  }
}

/** Serial writes prevent an older native operation from overwriting a newer pick. */
export async function startAppearanceModeSync(
  deps: AppearanceModeSyncDeps,
): Promise<void> {
  let changed = false;
  let writes: Promise<void> = Promise.resolve();
  let latest = 0;
  const write = (mode: AppearanceMode): void => {
    const sequence = ++latest;
    const timer = window.setTimeout(() => {
      if (sequence === latest)
        window.alert(
          "Your appearance setting is still saving. If it does not finish, force stop Traycer in Android Settings, then reopen it.",
        );
    }, 5000);
    writes = writes.then(async () => {
      try {
        await deps.plugin.setAppearanceMode({ appearanceMode: mode });
      } catch (error: unknown) {
        console.warn("[mobile] appearance mode not saved", error);
        if (
          sequence === latest &&
          window.confirm("Couldn't save your appearance setting. Try again?")
        )
          write(mode);
      } finally {
        window.clearTimeout(timer);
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
    console.warn("[mobile] restorable preferences unreadable", error);
    return;
  }
  if (changed) return;
  const mode = parseAppearanceMode(stored.appearanceMode);
  if (mode === null) write(deps.current());
  else if (mode !== deps.current()) deps.apply(mode);
}
