import { useEffect, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { toast } from "sonner";
import { Toaster } from "@/components/ui/sonner";
import { THEME_PRESETS, type ThemePreset } from "@/lib/theme-presets";
import {
  useSettingsStore,
  type ThemeMode,
} from "@/stores/settings/settings-store";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";
import "@/index.css";

/**
 * Real-cascade fixture for toast theming under OS/app polarity mismatches.
 *
 * Mounts the production `<Toaster />` without `<ThemeProvider>` so it also
 * exercises standalone mounts: `sonner.tsx` subscribes directly to
 * `theme-applier.ts`, and `sonner.css` overrides Sonner's unlayered
 * `[data-description]` colours with `var(--muted-foreground)`.
 *
 * `browser-tests/toast-theme-contrast.spec.ts` drives OS `prefers-color-scheme`
 * via `page.emulateMedia` and switches Traycer's theme mode, preset, and
 * contrast live through the window probe below.
 */
interface ProbeWindow extends Window {
  __probePresets?: readonly ThemePreset[];
  __probeTheme?: (mode: ThemeMode, preset: ThemePreset) => void;
  __probeContrast?: (contrast: number) => Promise<boolean>;
}

const probeWindow: ProbeWindow = window;
probeWindow.__probePresets = THEME_PRESETS.map((preset) => preset.id);
probeWindow.__probeTheme = (mode, preset) => {
  useSettingsStore.getState().setTheme(mode);
  useSettingsStore.getState().setThemePreset(preset);
};
probeWindow.__probeContrast = (contrast) =>
  useThemeLibraryStore.getState().setAppearancePreference({ contrast });

export function ToastThemeContrastFixture(): ReactElement {
  useEffect(() => {
    toast.info("You're up to date", {
      id: "probe-theme-toast",
      description: "Current version: v1.5.4",
      duration: Infinity,
    });
  }, []);

  return <Toaster />;
}

const container = document.querySelector("#root");
if (container === null) throw new Error("probe root missing");
createRoot(container).render(<ToastThemeContrastFixture />);
