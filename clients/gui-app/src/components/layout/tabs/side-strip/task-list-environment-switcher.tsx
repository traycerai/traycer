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
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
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
 * How the switcher draws. `boxed` is the outlined control with the layers
 * icon, on a row of its own and in the phone's drawer. In the list's top row,
 * beside back, forward, the bell and History, it is `text`, a quiet label and
 * a chevron, where that fits, and otherwise `icon`, a button like theirs:
 * the layers icon, and how many beside it when some are ticked.
 */
export type EnvironmentSwitcherForm = "boxed" | "text" | "icon";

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
  const { ref: labelRef, isTruncated } = useIsTextTruncated<HTMLSpanElement>(
    label.text,
  );
  // Whether the pointer that is down began on the switcher.
  const pressedHere = useRef(false);
  const changeOpen = (next: boolean) => {
    if (next) {
      const row = props.rowRef.current;
      setMenuWidth(row === null ? null : row.getBoundingClientRect().width);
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
  // The icon says nothing alone, and a bare count or a cut name not all: the
  // tooltip says it in full. "All" or a whole name needs none. The tooltip is
  // always there and only kept shut, so the button is never re-created as the
  // form changes or the menu opens, and keeps its focus.
  const [tooltipOpen, setTooltipOpen] = useState(false);
  const tooltipWanted =
    !open && (props.form === "icon" || label.kind === "some" || isTruncated);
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
        <TooltipWrapper
          label={label.tooltip}
          open={tooltipWanted ? tooltipOpen : false}
          onOpenChange={setTooltipOpen}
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
            <SwitcherFace form={props.form} label={label} labelRef={labelRef} />
          </button>
        </TooltipWrapper>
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

/**
 * Each form's box. `text` and `icon` are the muted 28px buttons back, forward,
 * the bell and History are; `icon` with a count is 40px whether it holds one
 * digit or two, so the title band's floor holds it at any count below 100.
 */
const SWITCHER_FACE_CLASS: Readonly<Record<EnvironmentSwitcherForm, string>> = {
  boxed:
    "flex h-7 min-w-0 items-center gap-1.5 rounded-md border border-border px-2 text-ui-xs hover:bg-foreground/6 data-[state=open]:bg-foreground/8",
  text: "flex h-7 min-w-0 shrink-0 items-center gap-1 rounded-md px-2 text-ui-xs text-muted-foreground hover:bg-foreground/5 hover:text-foreground data-[state=open]:bg-foreground/8 data-[state=open]:text-foreground",
  icon: "flex h-7 min-w-7 shrink-0 items-center justify-center gap-0.5 rounded-md text-muted-foreground hover:bg-foreground/5 hover:text-foreground data-[state=open]:bg-foreground/8 data-[state=open]:text-foreground has-data-[switcher-count]:w-10",
};

/** What a form draws inside its box. */
function SwitcherFace(props: {
  readonly form: EnvironmentSwitcherForm;
  readonly label: EnvironmentSwitchLabel;
  readonly labelRef: ((element: HTMLSpanElement | null) => void) | null;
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
      {form === "boxed" ? (
        <Layers
          aria-hidden
          className="size-3.5 shrink-0 text-muted-foreground"
        />
      ) : null}
      <span
        ref={props.labelRef ?? undefined}
        className={cn(
          "min-w-0 truncate text-left",
          // In the top row a long name gives way before the row's buttons do.
          form === "text" && "max-w-32",
        )}
      >
        {label.text}
      </span>
      <ChevronDown
        aria-hidden
        className={cn(
          "size-3 shrink-0",
          form === "boxed" && "text-muted-foreground",
        )}
      />
    </>
  );
}

/**
 * The switcher's `text` and `icon` forms as they would draw now, unseen and
 * in a box of no size, for the row that measures which of them fits. It takes
 * no room, no pointer and no focus, and is not read out.
 */
export function TaskListEnvironmentSwitcherSizer({
  bindSizer,
}: {
  readonly bindSizer: (element: HTMLDivElement | null) => void;
}): ReactNode {
  const { label } = useEnvironmentSwitch();
  return (
    <div
      aria-hidden
      className="pointer-events-none invisible absolute size-0 overflow-hidden"
    >
      <div ref={bindSizer} className="flex w-max items-center">
        {SIZED_FORMS.map((form) => (
          <div
            key={form}
            data-sized-form={form}
            className={SWITCHER_FACE_CLASS[form]}
          >
            <SwitcherFace form={form} label={label} labelRef={null} />
          </div>
        ))}
      </div>
    </div>
  );
}

const SIZED_FORMS: ReadonlyArray<Exclude<EnvironmentSwitcherForm, "boxed">> = [
  "text",
  "icon",
];
