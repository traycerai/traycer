import {
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { ChevronDown, Layers } from "lucide-react";
import { useColumnOverlayPlacement } from "@/components/layout/column-edge-context";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  TooltipsOnVisibleFocusContext,
  TooltipWrapper,
} from "@/components/ui/tooltip-wrapper";
import { useRereadEnvironmentListOnFocus } from "@/hooks/environment/use-reread-environment-list-on-focus";
import { useIsTextTruncated } from "@/hooks/ui/use-is-text-truncated";
import { cn } from "@/lib/utils";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import { useTaskListInDrawer } from "./task-list-in-drawer";
import {
  environmentSwitchLabel,
  tickedEnvironmentIds,
  type EnvironmentSwitchLabel,
  type TaskListEnvironmentOption,
} from "./task-list-grouping";
import { useTaskListEnvironments } from "./use-task-list-environments";

/**
 * How the switcher draws. In the list's top row, beside back, forward, the
 * bell and History, it is `icon`, a button like theirs: the layers icon, and
 * how many beside it when some are ticked. On a row of its own and in the
 * phone's drawer it is `boxed`, the outlined control with the icon, the label
 * and a chevron.
 */
export type EnvironmentSwitcherForm = "boxed" | "icon";

/**
 * The icon form's widest box, with a count (`w-10`): one digit or two, so a
 * row that leaves it this much holds it whatever is ticked.
 */
export const ENVIRONMENT_SWITCHER_ICON_MAX_REM = 2.5;

/** What the switcher says for the environments ticked now. */
function useEnvironmentSwitch(): {
  readonly environments: readonly TaskListEnvironmentOption[];
  readonly excluded: readonly string[];
  readonly ticked: ReadonlySet<string>;
  readonly label: EnvironmentSwitchLabel;
} {
  const environments = useTaskListEnvironments();
  const excluded = useSideTabStripStore(
    (state) => state.excludedEnvironmentIds,
  );
  const ticked = useMemo(
    () => tickedEnvironmentIds(environments, excluded),
    [environments, excluded],
  );
  const label = environmentSwitchLabel(environments, ticked);
  return { environments, excluded, ticked, label };
}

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
  readonly form: EnvironmentSwitcherForm;
}): ReactNode {
  const { environments, excluded, ticked, label } = useEnvironmentSwitch();
  useRereadEnvironmentListOnFocus(true);
  const [menuWidth, setMenuWidth] = useState<number | null>(null);
  const [open, setOpen] = useState(false);
  const inDrawer = useTaskListInDrawer();
  const placement = useColumnOverlayPlacement("top");
  // The icon says nothing alone, and a bare count not all: its tooltip says
  // it in full, on hover or a focus that shows. The tooltip is always there
  // and only kept shut, so the button is never re-created as the form changes
  // or the menu opens, and keeps its focus. A form change drops a request
  // made before it.
  const [tooltipOpen, setTooltipOpen] = useState(false);
  const [tooltipForm, setTooltipForm] = useState(props.form);
  if (tooltipForm !== props.form) {
    setTooltipForm(props.form);
    setTooltipOpen(false);
  }
  const tooltipAllowed = props.form === "icon" && !open;
  // Whether the pointer that is down began on the switcher.
  const pressedHere = useRef(false);
  const changeOpen = (next: boolean) => {
    if (next) {
      const row = props.rowRef.current;
      setMenuWidth(row === null ? null : row.getBoundingClientRect().width);
      setTooltipOpen(false);
    }
    setOpen(next);
  };
  const toggle = (environment: TaskListEnvironmentOption, checked: boolean) => {
    if (!checked && ticked.size === 1) return;
    const store = useSideTabStripStore.getState();
    const visibleIds = environments.map((option) => option.id);
    // With every shown one unticked in storage, all show ticked: storage
    // takes what is shown first, so the click changes it.
    for (const option of environments) {
      if (ticked.has(option.id) && excluded.includes(option.id)) {
        store.setEnvironmentTicked(option.id, true, visibleIds);
      }
    }
    store.setEnvironmentTicked(environment.id, checked, visibleIds);
  };
  return (
    <DropdownMenu open={open} onOpenChange={changeOpen}>
      <TooltipsOnVisibleFocusContext.Provider value>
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
          <TooltipWrapper
            label={label.tooltip}
            open={tooltipAllowed ? tooltipOpen : false}
            onOpenChange={(next) => {
              setTooltipOpen(next && tooltipAllowed);
            }}
            side={placement?.side ?? "bottom"}
            sideOffset={undefined}
            align={placement?.align}
          >
            <button
              type="button"
              aria-label={label.ariaLabel}
              data-testid="task-list-environment-switcher"
              data-form={props.form}
              className={cn(
                SWITCHER_FACE_CLASS[props.form],
                "outline-none focus-visible:ring-3 focus-visible:ring-ring/50 [-webkit-app-region:no-drag]",
                // In the drawer a finger presses it: 30px, and a step up in type.
                inDrawer && "h-7.5 text-ui-sm",
              )}
            >
              <SwitcherFace form={props.form} label={label} />
            </button>
          </TooltipWrapper>
        </DropdownMenuTrigger>
      </TooltipsOnVisibleFocusContext.Provider>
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

/**
 * Each form's box. `icon` is the muted 28px button back, forward, the bell and
 * History are, and {@link ENVIRONMENT_SWITCHER_ICON_MAX_REM} wide with a count.
 */
const SWITCHER_FACE_CLASS: Readonly<Record<EnvironmentSwitcherForm, string>> = {
  boxed:
    "flex h-7 min-w-0 items-center gap-1.5 rounded-md border border-border px-2 text-ui-xs hover:bg-foreground/6 data-[state=open]:bg-foreground/8",
  icon: "flex h-7 min-w-7 shrink-0 items-center justify-center gap-0.5 rounded-md text-muted-foreground hover:bg-foreground/5 hover:text-foreground data-[state=open]:bg-foreground/8 data-[state=open]:text-foreground has-data-[switcher-count]:w-10",
};

/** What a form draws inside its box. */
function SwitcherFace(props: {
  readonly form: EnvironmentSwitcherForm;
  readonly label: EnvironmentSwitchLabel;
}): ReactNode {
  const { form, label } = props;
  if (form === "icon") {
    return (
      <>
        <Layers aria-hidden className="size-4 shrink-0" />
        {label.kind === "some" ? (
          <span
            aria-hidden
            data-switcher-count
            className="text-ui-xs tabular-nums"
          >
            {label.text}
          </span>
        ) : null}
      </>
    );
  }
  return (
    <>
      <Layers aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 truncate text-left">{label.text}</span>
      <ChevronDown
        aria-hidden
        className="size-3 shrink-0 text-muted-foreground"
      />
    </>
  );
}
