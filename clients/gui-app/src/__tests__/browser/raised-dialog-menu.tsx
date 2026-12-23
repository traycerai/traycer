import { createRoot } from "react-dom/client";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useSettingsStore } from "@/stores/settings/settings-store";
import type { ThemePreset } from "@/lib/theme-presets";
import "@/lib/theme-applier";
import "@/index.css";

function setPreset(preset: ThemePreset): void {
  useSettingsStore.getState().setThemePreset(preset);
  useSettingsStore.getState().setTheme("dark");
}
Object.assign(window, { __setRaisedPreset: setPreset });
setPreset("traycer-green");
const root = document.getElementById("root");
if (root === null) throw new Error("Missing fixture root");
createRoot(root).render(
  <TooltipProvider>
    <Dialog open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Notification settings</DialogTitle>
          <DialogDescription>Choose a notification level.</DialogDescription>
        </DialogHeader>
        <Select defaultValue="automatic">
          <SelectTrigger aria-label="Notification level">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="automatic">Automatic</SelectItem>
            <SelectItem value="watch">Watch</SelectItem>
            <SelectItem value="mute">Mute</SelectItem>
          </SelectContent>
        </Select>
      </DialogContent>
    </Dialog>
  </TooltipProvider>,
);
