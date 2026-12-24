import { Fragment, useState, type ReactNode } from "react";
import {
  Clock,
  Cpu,
  Info,
  Moon,
  MoreHorizontal,
  Pause,
  Pencil,
  Pin,
  Play,
  Plus,
  RefreshCw,
  SquareTerminal,
  Trash2,
  X,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type {
  SandboxRowMenuGroup,
  SandboxRowMenuItem,
} from "@/lib/sandboxes/sandbox-row-lines";

const ITEM_ICON: Record<SandboxRowMenuItem, LucideIcon> = {
  suspend: Moon,
  "suspend-anyway": Moon,
  resume: Play,
  start: Play,
  stop: Pause,
  keep: Pin,
  retry: RefreshCw,
  "retry-failed": RefreshCw,
  "retry-applying": RefreshCw,
  "repair-setup": RefreshCw,
  "add-credits": Plus,
  "open-tab": Plus,
  "open-terminal": SquareTerminal,
  "choose-another-host": Cpu,
  rename: Pencil,
  "idle-settings": Clock,
  "give-another": Clock,
  details: Info,
  "cancel-wait": X,
  destroy: Trash2,
};

/**
 * Everything one sandbox row offers, behind its "⋯". While something sent
 * from the row is in flight the button stays, dimmed, and opens nothing, so
 * the focus it holds is not lost. With nothing to offer there is no button.
 */
export function SandboxRowMenu(props: {
  readonly name: string;
  /** Heads the menu with the name its actions act on. */
  readonly labelled: boolean;
  readonly busy: boolean;
  readonly groups: readonly SandboxRowMenuGroup[];
  readonly onSelect: (item: SandboxRowMenuItem) => void;
  /** Mounted for as long as the menu is open. */
  readonly openMarker: ReactNode;
}): ReactNode {
  const { busy, groups } = props;
  const [open, setOpen] = useState(false);
  if (open && busy) setOpen(false);
  if (groups.length === 0 && !busy) return null;
  return (
    <DropdownMenu open={open} onOpenChange={(next) => setOpen(next && !busy)}>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={`Actions for ${props.name}`}
          aria-disabled={busy}
          className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
          data-testid="sandbox-row-menu"
        >
          <MoreHorizontal className="size-4" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-max min-w-44"
        data-testid="sandbox-row-menu-content"
      >
        {props.openMarker}
        {props.labelled ? (
          <DropdownMenuLabel className="wrap-anywhere">
            {props.name}
          </DropdownMenuLabel>
        ) : null}
        {groups.map((group, index) => (
          <Fragment key={group[0].item}>
            {index === 0 ? null : <DropdownMenuSeparator />}
            {group.map(({ item, label }) => {
              const Icon = ITEM_ICON[item];
              return (
                <DropdownMenuItem
                  key={item}
                  variant={item === "destroy" ? "destructive" : "default"}
                  data-testid={`sandbox-row-menu-${item}`}
                  onSelect={() => props.onSelect(item)}
                >
                  <Icon className="size-3.5" aria-hidden />
                  {label}
                </DropdownMenuItem>
              );
            })}
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
