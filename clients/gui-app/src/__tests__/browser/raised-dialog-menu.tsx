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
import {
  Command,
  CommandGroup,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useSettingsStore } from "@/stores/settings/settings-store";
import type { ThemePreset } from "@/lib/theme-presets";
import "@/lib/theme-applier";
import "@/index.css";

function setPreset(preset: ThemePreset, mode: "light" | "dark"): void {
  useSettingsStore.getState().setThemePreset(preset);
  useSettingsStore.getState().setTheme(mode);
}
Object.assign(window, { __setRaisedPreset: setPreset });
setPreset("traycer-green", "dark");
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
        <DropdownMenu>
          <DropdownMenuTrigger>Account actions</DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem>
              <span>Settings</span>
            </DropdownMenuItem>
            <DropdownMenuItem variant="destructive">Sign out</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Popover>
          <PopoverTrigger>Font</PopoverTrigger>
          <PopoverContent layout="bare">
            <Command label="Fonts" variant="embedded">
              <CommandList>
                <CommandGroup heading="Installed">
                  <CommandItem value="mono">Mono</CommandItem>
                </CommandGroup>
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>
      </DialogContent>
    </Dialog>
  </TooltipProvider>,
);
