import {
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import { ChevronDown, Layers } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useRereadEnvironmentListOnFocus } from "@/hooks/environment/use-reread-environment-list-on-focus";
import { useIsTextTruncated } from "@/hooks/ui/use-is-text-truncated";
import { cn } from "@/lib/utils";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import { useTaskListInDrawer } from "./task-list-in-drawer";
import {
  environmentSwitchLabel,
  taskListEnvironments,
  tickedEnvironmentIds,
  type TaskListEnvironmentOption,
} from "./task-list-grouping";

/** Stable while the directory has not answered, so the memo below holds. */
const EMPTY_DIRECTORY: readonly EnvironmentDescriptorV11[] = [];

/**
 * The environments whose tasks the list shows. Any number can be ticked, but
 * at least one stays: the last one ticked ignores its click. The menu stays
 * open across ticks: each one is a filter, not a destination.
 *
 * The menu spans `rowRef`, the row of list controls the switcher leads, so it
 * covers the strip's width rather than the trigger's.
 */
export function TaskListEnvironmentSwitcher(props: {
  readonly rowRef: RefObject<HTMLDivElement | null>;
}): ReactNode {
  const query = useEnvironmentListQuery(true);
  useRereadEnvironmentListOnFocus(true);
  const excluded = useSideTabStripStore(
    (state) => state.excludedEnvironmentIds,
  );
  const directory = query.data?.environments ?? EMPTY_DIRECTORY;
  const environments = useMemo(
    () => taskListEnvironments(directory),
    [directory],
  );
  const ticked = useMemo(
    () => tickedEnvironmentIds(environments, excluded),
    [environments, excluded],
  );
  const [menuWidth, setMenuWidth] = useState<number | null>(null);
  const [open, setOpen] = useState(false);
  const inDrawer = useTaskListInDrawer();
  // Whether the pointer that is down began on the switcher.
  const pressedHere = useRef(false);
  const changeOpen = (next: boolean) => {
    if (next) {
      const row = props.rowRef.current;
      setMenuWidth(row === null ? null : row.getBoundingClientRect().width);
    }
    setOpen(next);
  };
  const label = environmentSwitchLabel(environments, ticked);
  const toggle = (environment: TaskListEnvironmentOption, checked: boolean) => {
    if (!checked && ticked.size === 1) return;
    const store = useSideTabStripStore.getState();
    // With every shown one unticked in storage, all show ticked: storage
    // takes what is shown first, so the click changes it.
    for (const option of environments) {
      if (ticked.has(option.id) && excluded.includes(option.id)) {
        store.setEnvironmentTicked(option.id, true);
      }
    }
    store.setEnvironmentTicked(environment.id, checked);
  };
  return (
    <DropdownMenu open={open} onOpenChange={changeOpen}>
      <DropdownMenuTrigger
        asChild
        // In the phone's drawer the menu opens only on a click whose press
        // began on the switcher. The touch that opened the drawer began on the
        // menu button, and a touch's pointer events stay with the element it
        // began on, so the mouse events that follow it, which can land here
        // once the drawer is in, carry no press from here and open nothing,
        // whatever their timing. A key's or a screen reader's click carries no
        // press at all (`detail` 0) and opens it; Radix opens it on keys too.
        onPointerDown={
          inDrawer
            ? (event) => {
                event.preventDefault();
                pressedHere.current = true;
              }
            : undefined
        }
        onPointerCancel={
          inDrawer
            ? () => {
                pressedHere.current = false;
              }
            : undefined
        }
        onClick={
          inDrawer
            ? (event) => {
                const fromPress = pressedHere.current;
                pressedHere.current = false;
                if (!fromPress && event.detail !== 0) return;
                changeOpen(!open);
              }
            : undefined
        }
      >
        <button
          type="button"
          aria-label={`Environments: ${label}`}
          data-testid="task-list-environment-switcher"
          className={cn(
            "flex h-7 min-w-0 items-center gap-1.5 rounded-md border border-border px-2 text-ui-xs outline-none hover:bg-foreground/6 focus-visible:ring-3 focus-visible:ring-ring/50 data-[state=open]:bg-foreground/8 [-webkit-app-region:no-drag]",
            // The board's drawer switcher (`phone.css`): 30px, a step up in type.
            inDrawer && "h-7.5 text-ui-sm",
          )}
        >
          <Layers
            aria-hidden
            className="size-3.5 shrink-0 text-muted-foreground"
          />
          <span className="min-w-0 truncate text-left">{label}</span>
          <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="w-56"
        style={menuWidth === null ? undefined : { width: menuWidth }}
      >
        <DropdownMenuLabel>Environments</DropdownMenuLabel>
        {environments.map((environment) => (
          <EnvironmentOption
            key={environment.id}
            environment={environment}
            checked={ticked.has(environment.id)}
            onCheckedChange={(checked) => {
              toggle(environment, checked);
            }}
          />
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function EnvironmentOption(props: {
  readonly environment: TaskListEnvironmentOption;
  readonly checked: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
}): ReactNode {
  const { environment } = props;
  const { ref, isTruncated } = useIsTextTruncated<HTMLSpanElement>(
    environment.label,
  );
  return (
    <DropdownMenuCheckboxItem
      indicator="box"
      checked={props.checked}
      onCheckedChange={props.onCheckedChange}
      onSelect={(event) => {
        event.preventDefault();
      }}
    >
      <TooltipWrapper
        label={isTruncated ? environment.label : null}
        side="right"
        sideOffset={undefined}
        align={undefined}
      >
        <span ref={ref} className="min-w-0 flex-1 truncate">
          {environment.label}
        </span>
      </TooltipWrapper>
    </DropdownMenuCheckboxItem>
  );
}
