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
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { useSettingsStore } from "@/stores/settings/settings-store";
import type { ThemePreset } from "@/lib/theme-presets";
import { useTerminalTheme } from "@/lib/terminal-theme";
import { ResolvedThemeContext } from "@/providers/use-resolved-theme";
import { WorktreeFolderList } from "@/components/worktree/worktree-folder-list";
import type { WorktreeBindingSelectorRowV12 } from "@traycer/protocol/host";
import { setPhoneLayoutOnly } from "@/lib/mobile-app";
import "@/lib/theme-applier";
import "@/index.css";

function setPreset(preset: ThemePreset, mode: "light" | "dark"): void {
  useSettingsStore.getState().setThemePreset(preset);
  useSettingsStore.getState().setTheme(mode);
}
Object.assign(window, { __setRaisedPreset: setPreset });
if (new URLSearchParams(window.location.search).get("phone") === "1") {
  setPhoneLayoutOnly(true);
  document.documentElement.classList.add("traycer-phone-layout-only");
}
setPreset("traycer-green", "dark");
const root = document.getElementById("root");
if (root === null) throw new Error("Missing fixture root");
const terminalFolder: WorktreeBindingSelectorRowV12 = {
  hostId: "host-1",
  runningDir: "/work/traycer",
  workspacePath: "/work/traycer",
  worktreePath: "/work/traycer",
  mode: "worktree",
  isGitRepo: true,
  repoIdentifier: { owner: "traycer", repo: "traycer" },
  branch: "main",
  isPrimary: true,
  isImported: false,
  setupState: "not_required",
  disabledReason: null,
  sources: [],
  isGitResolvePending: false,
};

export function TerminalThemeProbe() {
  const theme = useTerminalTheme();
  return (
    <output
      hidden
      data-terminal-theme-probe=""
      data-preset={document.documentElement.dataset.theme}
      data-mode={
        document.documentElement.classList.contains("dark") ? "dark" : "light"
      }
      data-background={theme.background}
      data-selection-background={theme.selectionBackground}
      data-selection-foreground={theme.selectionForeground}
    />
  );
}

createRoot(root).render(
  <TooltipProvider>
    <ResolvedThemeContext
      value={{ resolvedTheme: "dark", themePreset: "traycer-green" }}
    >
      <TerminalThemeProbe />
    </ResolvedThemeContext>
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
            <DropdownMenuItem disabled>Unavailable</DropdownMenuItem>
            <DropdownMenuItem disabledReason="Open the task first">
              Rename fixture
            </DropdownMenuItem>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>More options</DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                <DropdownMenuItem>Nested option</DropdownMenuItem>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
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
        <DropdownMenu>
          <DropdownMenuTrigger>Touch actions</DropdownMenuTrigger>
          <DropdownMenuContent appearance="touch-menu">
            <DropdownMenuItem>Touch option</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <button type="button">Context actions</button>
          </ContextMenuTrigger>
          <ContextMenuContent>
            <ContextMenuItem>Open</ContextMenuItem>
            <ContextMenuItem>Rename</ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
        <div
          data-hidden-tabs-picker=""
          data-slot="popover-content"
          className="bg-raised-surface p-2"
        >
          <Command
            variant="embedded"
            selection="flat"
            label="Search hidden tabs"
          >
            <CommandInput
              placeholder="Search hidden tabs…"
              aria-label="Search hidden tabs"
            />
            <CommandList>
              <CommandGroup>
                <CommandItem value="one">
                  <span>One</span>
                  <span data-picker-detail="" className="text-muted-foreground">
                    Detail
                  </span>
                </CommandItem>
              </CommandGroup>
            </CommandList>
          </Command>
          <button type="button" data-labels-panel-row="" data-active="">
            Carrier QA
          </button>
          <Input aria-label="Search fixture labels" data-labels-panel-row="" />
        </div>
        <div
          data-slot="popover-content"
          data-testid="new-terminal-picker-scroller"
          className="w-72 rounded-md border"
        >
          <WorktreeFolderList
            rows={[
              terminalFolder,
              {
                ...terminalFolder,
                runningDir: "/work/checking",
                branch: "checking",
              },
            ]}
            selectedRow={terminalFolder}
            secondaryLabel={(row) => row.runningDir}
            rowBadge={(row) =>
              row.branch === "checking"
                ? {
                    label: "checking",
                    pending: true,
                    disabled: true,
                    tone: "neutral",
                    detail: "Checking folder",
                  }
                : null
            }
            onSelect={() => undefined}
            autoFocusSearch={false}
            emptyMessage="No folders"
          />
        </div>
        <div className="bg-sidebar">
          <div data-task-list-row="fixture" data-card-open="true">
            Task preview
          </div>
        </div>
      </DialogContent>
    </Dialog>
  </TooltipProvider>,
);
