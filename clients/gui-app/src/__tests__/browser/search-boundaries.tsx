import { createRoot } from "react-dom/client";
import { Command, CommandInput } from "@/components/ui/command";
import { InputGroup, InputGroupInput } from "@/components/ui/input-group";
import { useSettingsStore } from "@/stores/settings/settings-store";
import type { ThemePreset } from "@/lib/theme-presets";
import "@/lib/theme-applier";
import "@/index.css";

Object.assign(window, {
  __setSearchTheme: (preset: ThemePreset, mode: "light" | "dark") => {
    useSettingsStore.getState().setThemePreset(preset);
    useSettingsStore.getState().setTheme(mode);
  },
});
const root = document.getElementById("root");
if (root === null) throw new Error("Missing fixture root");
createRoot(root).render(
  <main className="w-[280px] space-y-4 bg-background p-3 text-foreground">
    <InputGroup variant="filter">
      <InputGroupInput aria-label="Panel search" placeholder="Search…" />
    </InputGroup>
    <Command variant="embedded">
      <CommandInput aria-label="Folder search" placeholder="Search…" />
    </Command>
    <div data-slot="popover-content" className="bg-raised-surface p-2">
      <Command variant="embedded">
        <CommandInput aria-label="Raised search" placeholder="Search…" />
      </Command>
    </div>
    <InputGroup>
      <InputGroupInput aria-label="Form field" />
    </InputGroup>
  </main>,
);
