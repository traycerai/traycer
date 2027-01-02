import { use } from "react";
import { SandboxPlacementContext } from "./sandbox-placement-context";
import {
  environmentLabel,
  type EnvironmentName,
} from "@/components/environments/environment-view";
import { Fragment, useLayoutEffect, type ReactNode, type Ref } from "react";
import {
  Clock,
  Cpu,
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
  WalletCards,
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
  "change-payer": WalletCards,
  "open-tab": Plus,
  "open-terminal": SquareTerminal,
  "choose-another-host": Cpu,
  rename: Pencil,
  "idle-settings": Clock,
  "give-another": Clock,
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
  readonly placement?: {
    readonly home: EnvironmentName;
    readonly onNewElsewhere: (() => void) | null;
  };
  readonly busy: boolean;
  readonly groups: readonly SandboxRowMenuGroup[];
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly triggerRef: Ref<HTMLButtonElement>;
}): ReactNode {
  const { busy, groups, open, onOpenChange, triggerRef } = props;
  const source = use(SandboxPlacementContext);
  const placement =
    props.placement ??
    (source
      ? {
          home: source.home,
          onNewElsewhere: source.open?.bind(null, props.name) ?? null,
        }
      : null);
  const closes = open && (busy || groups.length === 0);
  // For good, so it does not open by itself once there is something to offer.
  useLayoutEffect(() => {
    if (closes) onOpenChange(false);
  }, [closes, onOpenChange]);
  // The row keeps `open` while it is not drawn, and is drawn again later.
  useLayoutEffect(() => () => onOpenChange(false), [onOpenChange]);
  if (groups.length === 0 && !busy) return null;
  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => onOpenChange(next && !busy)}
    >
      <DropdownMenuTrigger asChild>
        <Button
          ref={triggerRef}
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
        {props.labelled ? (
          <DropdownMenuLabel className="wrap-anywhere">
            {props.name}
          </DropdownMenuLabel>
        ) : null}
        {placement ? (
          <>
            <DropdownMenuLabel>
              Belongs to {environmentLabel(placement.home)}
            </DropdownMenuLabel>
            {placement.onNewElsewhere ? (
              <DropdownMenuItem onSelect={placement.onNewElsewhere}>
                <Plus />
                New sandbox in another environment
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuSeparator />
          </>
        ) : null}
        {groups.map((group, index) => (
          <Fragment key={group[0].item}>
            {index === 0 ? null : <DropdownMenuSeparator />}
            {group.map(({ item, label, run }) => {
              const Icon = ITEM_ICON[item];
              return (
                <DropdownMenuItem
                  key={item}
                  variant={item === "destroy" ? "destructive" : "default"}
                  data-testid={`sandbox-row-menu-${item}`}
                  onSelect={() => run()}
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
