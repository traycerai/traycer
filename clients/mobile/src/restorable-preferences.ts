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

export interface AppearanceModeSyncDeps {
  readonly plugin: RestorablePreferencesPluginSlice;
  readonly current: () => AppearanceMode;
  readonly apply: (mode: AppearanceMode) => void;
  /** Calls `listener` with each new mode. */
  readonly subscribe: (listener: (mode: AppearanceMode) => void) => void;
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
  const write = (mode: AppearanceMode): void => {
    deps.plugin
      .setAppearanceMode({ appearanceMode: mode })
      .catch((error: unknown) => {
        console.warn("[mobile] appearance mode not saved", error);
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
