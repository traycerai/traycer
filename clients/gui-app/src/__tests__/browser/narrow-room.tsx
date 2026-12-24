import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { ArrowLeft } from "lucide-react";
import {
  Command,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { InputGroupButton } from "@/components/ui/input-group";
import { TooltipProvider } from "@/components/ui/tooltip";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * The REAL menu and command field with little room: a menu in a window
 * narrower than its minimum, a submenu with less beside its parent than its
 * rows want, and a field with a Back button in the narrowest terminal dock
 * or split (`?back=<px>&hint=<words>`). `browser-tests/narrow-room.spec.ts` measures them.
 */

const LONG = "A worktree with a name that is longer than the room beside it";

export function BackField(props: {
  readonly width: number;
  readonly hint: string;
}): ReactNode {
  return (
    <div style={{ width: props.width }}>
      <Command variant="embedded" label="Search folders">
        <CommandInput
          aria-label="Search folders"
          placeholder={props.hint}
          leading={
            <InputGroupButton size="icon-xs" aria-label="Back">
              <ArrowLeft />
            </InputGroupButton>
          }
        />
        <CommandList>
          <CommandItem value="one">one</CommandItem>
        </CommandList>
      </Command>
    </div>
  );
}

export function Menu(): ReactNode {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger>Open</DropdownMenuTrigger>
      <DropdownMenuContent
        appearance={
          new URLSearchParams(window.location.search).has("touch")
            ? "touch-menu"
            : "default"
        }
      >
        <DropdownMenuItem>{LONG}</DropdownMenuItem>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>Move to</DropdownMenuSubTrigger>
          <DropdownMenuSubContent data-testid="submenu">
            <DropdownMenuItem>{LONG}</DropdownMenuItem>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const root = document.getElementById("root");
if (root === null) throw new Error("missing #root");
const query = new URLSearchParams(window.location.search);
const back = query.get("back");
createRoot(root).render(
  <TooltipProvider>
    {back === null ? (
      <div className={query.has("end") ? "flex justify-end" : undefined}>
        <Menu />
      </div>
    ) : (
      <BackField
        width={Number(back)}
        hint={query.get("hint") ?? "Search folders"}
      />
    )}
  </TooltipProvider>,
);
