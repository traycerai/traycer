import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { AppColumnFrame } from "@/components/layout/app-column-frame";
import type { ThemePreset } from "@/lib/theme-presets";
import { useSettingsStore } from "@/stores/settings/settings-store";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * The real desktop `AppColumnFrame` beside a task area in `task-ground-scope`,
 * for the one claim only a real cascade answers: what colour each surface
 * paints under a theme (`md:bg-shell-ground` vs `bg-canvas`).
 */
declare global {
  interface Window {
    __shellGroundProbe?: {
      readonly setTheme: (mode: "light" | "dark", preset: ThemePreset) => void;
    };
  }
}

window.__shellGroundProbe = {
  setTheme: (mode, preset) => {
    useSettingsStore.getState().setTheme(mode);
    useSettingsStore.getState().setThemePreset(preset);
  },
};

export function Fixture(): ReactNode {
  return (
    <AppColumnFrame
      placement="top"
      titleBand="header"
      columnRef={() => undefined}
      header={null}
      strip={null}
      banners={null}
      surface={
        // Inset, so a picture shows the column's ground around the task.
        <div className="size-full p-6">
          <div
            data-testid="fixture-task-area"
            className="task-ground-scope canvas-token-scope size-full rounded-lg bg-canvas"
          />
        </div>
      }
      mainTail={null}
      tail={null}
    />
  );
}

const container = document.getElementById("root");
if (container !== null) createRoot(container).render(<Fixture />);
