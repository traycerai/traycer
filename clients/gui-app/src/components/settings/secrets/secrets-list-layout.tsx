import {
  useEffect,
  useRef,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { ChevronRight, TriangleAlert } from "lucide-react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/*
 * The environment form's one list. The list owns the columns and every row is
 * a subgrid of it, so the chevron, name, detail, state, date and menu sit on
 * the same lines in every row whatever the names' lengths. The edge tracks
 * carry the row's own padding, which a subgrid takes out of them. On a phone
 * the date and the menu stay on the name's line and the rest drops under it.
 */
const LIST_COLUMNS =
  "grid-cols-[calc(1rem+(--spacing(3)))_minmax(0,1fr)_max-content_calc(2rem+(--spacing(1)))] gap-x-2.5 sm:grid-cols-[calc(1rem+(--spacing(4)))_minmax(0,max-content)_minmax(0,1fr)_auto_max-content_calc(2rem+(--spacing(2)))] sm:gap-x-3";

const LIST_FRAME = cn(
  "grid w-full divide-y divide-border/75 overflow-hidden rounded-lg border border-border",
  LIST_COLUMNS,
);

const LIST_ROW =
  "col-span-full grid grid-cols-subgrid items-center pr-1 pl-3 sm:pr-2 sm:pl-4";

const FOCUSABLE =
  "button:not(:disabled), input:not(:disabled), [tabindex]:not([tabindex='-1'])";

function takesFocus(element: Element | null): element is HTMLElement {
  return (
    element instanceof HTMLElement &&
    element.isConnected &&
    !element.matches(":disabled")
  );
}

/** A panel's own focus control, else its first control that takes focus. */
function panelFocus(panel: Element): HTMLElement | null {
  const marked = panel.querySelector("[data-row-panel-focus]");
  if (takesFocus(marked)) return marked;
  const first = panel.querySelector(FOCUSABLE);
  return takesFocus(first) ? first : null;
}

/** The control last focused in the list, with the panel and row it sits in. */
interface HeldFocus {
  readonly control: Element;
  readonly panel: Element | null;
  readonly row: Element | null;
}

/** The open panel's focus, else the row's "⋯", else Add secret, else the list. */
function focusTarget(
  held: HeldFocus,
  add: HTMLElement | null,
  frame: HTMLElement,
): HTMLElement {
  const menu = held.row?.isConnected
    ? held.row.querySelector("[data-row-menu]")
    : null;
  return (
    (held.panel?.isConnected ? panelFocus(held.panel) : null) ??
    (takesFocus(menu) ? menu : null) ??
    (takesFocus(add) ? add : null) ??
    frame
  );
}

/**
 * Focus has one rule on the list. When the control holding it goes away or
 * stops taking it (a form closes, a row leaves, a button is replaced or
 * disabled), it moves to the panel it was in while that panel is still open,
 * else to its row's "⋯" while the row is still there, else to Add secret,
 * else to the list itself. Focus the person moved elsewhere stays there.
 */
function useListFocusKeeper(
  list: RefObject<HTMLUListElement | null>,
  addSecret: RefObject<HTMLElement | null> | null,
): void {
  useEffect(() => {
    const frame = list.current;
    if (frame === null) return;
    let held: HeldFocus | null = null;
    const onFocusIn = (event: FocusEvent): void => {
      const control = event.target;
      if (!(control instanceof Element)) return;
      held = {
        control,
        panel: control.closest("[data-row-panel]"),
        row: control.closest("li"),
      };
    };
    const onFocusOut = (event: FocusEvent): void => {
      const next = event.relatedTarget;
      if (next instanceof Node && !frame.contains(next)) held = null;
    };
    const restore = (): void => {
      if (held === null) return;
      const active = document.activeElement;
      const left = active !== null && active !== document.body;
      if (left && active !== held.control) return;
      if (takesFocus(held.control)) {
        // The person put focus nowhere; a later change is not theirs to undo.
        if (!left) held = null;
        return;
      }
      focusTarget(held, addSecret?.current ?? null, frame).focus({
        preventScroll: true,
      });
    };
    const observer = new MutationObserver(restore);
    observer.observe(frame, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["disabled"],
    });
    frame.addEventListener("focusin", onFocusIn);
    frame.addEventListener("focusout", onFocusOut);
    return () => {
      observer.disconnect();
      frame.removeEventListener("focusin", onFocusIn);
      frame.removeEventListener("focusout", onFocusOut);
    };
  }, [list, addSecret]);
}

export function SecretsListFrame(props: {
  readonly label: string;
  readonly testId: string;
  /** Where focus goes when its row is gone; null where there is none. */
  readonly addSecret: RefObject<HTMLElement | null> | null;
  readonly children: ReactNode;
}): ReactNode {
  const list = useRef<HTMLUListElement | null>(null);
  useListFocusKeeper(list, props.addSecret);
  return (
    <ul
      ref={list}
      tabIndex={-1}
      className={cn(LIST_FRAME, "outline-none")}
      aria-label={props.label}
      data-testid={props.testId}
    >
      {props.children}
    </ul>
  );
}

/** One row of the list; `tinted` while it is opened or holds a panel. */
export function SecretsListRow(props: {
  readonly tinted: boolean;
  readonly className: string | undefined;
  readonly attributes: Readonly<Record<`data-${string}`, string>>;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <li
      className={cn(
        LIST_ROW,
        props.tinted && "bg-foreground/4",
        props.className,
      )}
      {...props.attributes}
    >
      {props.children}
    </li>
  );
}

/**
 * The chevron and the name: one button over the first two columns. It cannot
 * be a subgrid, so its gap restates the list's column gap.
 */
export function SecretsListRowOpener(props: {
  readonly name: string;
  /** The name in the app's code face; a removed-keys summary is words. */
  readonly code: boolean;
  readonly muted: boolean;
  readonly expanded: boolean;
  readonly disabled: boolean;
  readonly ariaLabel: string | undefined;
  readonly testId: string;
  readonly onToggle: () => void;
}): ReactNode {
  return (
    <button
      type="button"
      className="col-[1/3] row-start-1 flex min-h-11 min-w-0 items-center gap-2.5 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-default sm:gap-3"
      aria-expanded={props.expanded}
      aria-label={props.ariaLabel}
      disabled={props.disabled}
      onClick={props.onToggle}
      data-testid={props.testId}
    >
      <ChevronRight
        className={cn(
          "size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none",
          props.expanded && "rotate-90",
          props.disabled && "opacity-55",
        )}
        aria-hidden
      />
      <span
        className={cn(
          "min-w-0 truncate",
          props.code ? "font-mono text-ui-sm" : "text-ui-sm",
          props.muted ? "text-muted-foreground" : "text-foreground",
          props.disabled && "opacity-55",
        )}
      >
        {props.name}
      </span>
    </button>
  );
}

/**
 * A form's Save or Remove, with dots while its write is pending. Pending, it
 * keeps the focus it was pressed with: inert by `aria-disabled`, never
 * `disabled`, and its press is ignored by the form's own pending guard.
 */
export function SecretsFormSubmit(props: {
  readonly type: "submit" | "button";
  readonly variant: "default" | "destructive";
  readonly pending: boolean;
  /** It can be pressed, while nothing is pending. */
  readonly ready: boolean;
  readonly onClick: (() => void) | undefined;
  readonly onKeyDown:
    | ((event: KeyboardEvent<HTMLButtonElement>) => void)
    | undefined;
  readonly testId: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <Button
      type={props.type}
      variant={props.variant}
      size="sm"
      disabled={!props.pending && !props.ready}
      aria-disabled={props.pending || undefined}
      className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
      onClick={props.onClick}
      onKeyDown={props.onKeyDown}
      data-testid={props.testId}
    >
      {props.children}
      {props.pending ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
          tone="muted"
        />
      ) : null}
    </Button>
  );
}

/** Quiet words beside the name: a removed key's copies, the removed summary. */
export function SecretsListRowDetail(props: {
  readonly children: ReactNode;
}): ReactNode {
  return (
    <span className="col-[2/-1] row-start-2 -mt-2 min-w-0 pb-2.5 text-ui-xs text-muted-foreground sm:col-[3/4] sm:row-start-1 sm:mt-0 sm:truncate sm:pb-0">
      {props.children}
    </span>
  );
}

/** The state slot beside the date. A screen reader hears the key's name with it. */
export function SecretsListRowState(props: {
  readonly subject: string;
  readonly tone: "muted" | "warning" | "success" | "foreground";
  readonly children: ReactNode;
}): ReactNode {
  return (
    <span
      role="status"
      className={cn(
        "col-[2/-1] row-start-3 -mt-2 inline-flex flex-wrap items-center gap-1.5 justify-self-start pb-2.5 text-ui-xs sm:col-[4/5] sm:row-start-1 sm:mt-0 sm:flex-nowrap sm:justify-self-end sm:pb-0 sm:whitespace-nowrap",
        props.tone === "muted" && "text-muted-foreground",
        props.tone === "warning" && "text-warning-foreground",
        props.tone === "success" && "text-success-foreground",
        props.tone === "foreground" && "text-foreground",
      )}
      data-testid="secret-row-status"
    >
      <span className="sr-only">{`${props.subject}: `}</span>
      {props.children}
    </span>
  );
}

export function SecretsListRowDate(props: {
  readonly children: ReactNode;
}): ReactNode {
  return (
    <span className="col-start-3 row-start-1 min-w-[6ch] justify-self-end text-right text-ui-xs text-muted-foreground tabular-nums whitespace-nowrap sm:col-start-5">
      {props.children}
    </span>
  );
}

export function SecretsListRowMenu(props: {
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div className="col-start-4 row-start-1 flex justify-end sm:col-start-6">
      {props.children}
    </div>
  );
}

/**
 * What opens under the name: a line, or a panel with its buttons bottom
 * right. A panel keeps the focus its own controls lose.
 */
export function SecretsListRowUnder(props: {
  readonly testId: string;
  readonly panel: boolean;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div
      className="col-[2/-1] row-start-4 min-w-0 pr-2 pb-3.5 sm:row-start-2"
      data-row-panel={props.panel ? "" : undefined}
      data-testid={props.testId}
    >
      {props.children}
    </div>
  );
}

/**
 * Why the list could not be read, with Retry: a row of its own list on the
 * environment form, a banner on the released form. Every element stays the
 * same element either way, so a Retry drawn before the page chose its form
 * stays the one being focused or pressed once it has.
 */
export function SecretsListReadFailure(props: {
  readonly inList: boolean;
  readonly text: string;
  readonly onRetry: () => void;
}): ReactNode {
  const { inList } = props;
  return (
    <ul
      role={inList ? undefined : "none"}
      className={inList ? LIST_FRAME : undefined}
      aria-label={inList ? "Saved secrets" : undefined}
      data-testid={inList ? "secrets-page-error-list" : undefined}
    >
      <li
        role={inList ? "alert" : "status"}
        className={
          inList
            ? cn(LIST_ROW, "min-h-13")
            : "flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-ui-sm text-warning-foreground"
        }
        data-testid="secrets-page-error"
      >
        {inList ? (
          <TriangleAlert
            className="col-start-1 size-4 text-warning-foreground"
            aria-hidden
          />
        ) : null}
        <span
          className={
            inList
              ? "col-[2/3] min-w-0 py-2.5 text-ui-sm text-foreground sm:col-[2/5]"
              : "max-w-[72ch] min-w-0"
          }
        >
          {props.text}
        </span>
        <Button
          type="button"
          size="sm"
          variant={inList ? "outline" : "ghost"}
          className={
            inList
              ? "col-[3/-1] mr-2 justify-self-end sm:col-[5/-1]"
              : undefined
          }
          onClick={props.onRetry}
        >
          Retry
        </Button>
      </li>
    </ul>
  );
}
