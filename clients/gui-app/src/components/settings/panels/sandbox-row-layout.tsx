import type { ComponentPropsWithRef, MouseEvent, ReactNode, Ref } from "react";
import { useMacRowSetup } from "./mac-setup-context";
import { SandboxRowDot } from "@/components/hosts/sandbox-row-dot";
import { SelectionCheckbox } from "@/components/settings/controls/selection-checkbox";
import type { SandboxRowTick } from "@/components/settings/panels/sandboxes-selection";
import { TruncatedTextWithTooltip } from "@/components/settings/truncated-text-with-tooltip";
import type {
  SandboxRowCost,
  SandboxRowLine,
  SandboxRowPurpose,
  SandboxRowStatus,
} from "@/lib/sandboxes/sandbox-row-lines";
import { cn } from "@/lib/utils";

const TONE: Record<Exclude<SandboxRowLine["tone"], "plain">, string> = {
  warning: "text-warning-foreground",
  destructive: "text-destructive",
};

/**
 * The list's shared grid once the rows fit in two lines: cost sized to its
 * content across the rows with a cap, status a capped share of the row, and
 * the name taking what is left.
 */
export function SandboxRowList(props: {
  readonly children: ReactNode;
}): ReactNode {
  return (
    <ul className="divide-y divide-border/60 @min-[36rem]/sandboxes:grid @min-[36rem]/sandboxes:grid-cols-[auto_minmax(0,1fr)_minmax(0,min(30%,23ch))_fit-content(24%)_auto] @min-[36rem]/sandboxes:gap-x-3.5">
      {props.children}
    </ul>
  );
}

/** A row and what it folds out to, on the same columns. */
export function SandboxRowItem(props: ComponentPropsWithRef<"li">): ReactNode {
  return (
    <li
      {...props}
      className={cn(
        "group/selectable-row grid grid-cols-[auto_minmax(0,1fr)_auto_auto] gap-x-3 first:rounded-t-xl last:rounded-b-xl has-[[aria-checked=true]]:bg-foreground/3 has-[[data-sandbox-row-toggle]]:hover:bg-foreground/5 has-[[data-sandbox-row-toggle][aria-expanded=true]]:bg-foreground/5 has-[[data-sandbox-row-toggle]:focus-visible]:ring-3 has-[[data-sandbox-row-toggle]:focus-visible]:ring-ring/50 has-[[data-sandbox-row-toggle]:focus-visible]:ring-inset @min-[36rem]/sandboxes:col-span-full @min-[36rem]/sandboxes:grid-cols-subgrid @min-[36rem]/sandboxes:gap-x-3.5",
        props.className,
      )}
    />
  );
}

/** What pressing a row does. */
export interface SandboxRowFold {
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly buttonRef: Ref<HTMLButtonElement>;
  /** The id of what it folds out. */
  readonly controls: string;
}

/**
 * Whether a press is the row's own. One in a `data-sandbox-row-control` cell is
 * not, nor one in the menu that cell opened, which reaches the row only
 * through React. Nor is one that ends a selection of the row's text. One on the
 * name ends none: a button's text is not selected by dragging, and an older
 * selection outlasts the press.
 */
function pressesRow({
  target,
  currentTarget,
}: MouseEvent<HTMLElement>): boolean {
  return (
    target instanceof Element &&
    currentTarget.contains(target) &&
    target.closest("[data-sandbox-row-control]") === null &&
    (target.closest("[data-sandbox-row-toggle]") !== null ||
      !textSelectedIn(currentTarget))
  );
}

function textSelectedIn(element: Element): boolean {
  const selection = window.getSelection();
  return (
    selection !== null &&
    !selection.isCollapsed &&
    selection.getRangeAt(0).intersectsNode(element)
  );
}

/**
 * One line of the list on the grid every row shares: its tick box where the
 * list has them, which sandbox, what it is doing and what happens next, what
 * it costs, and its menu. Where the list is narrow, what it is for has a line
 * of its own under the name, and the two status lines become one under that.
 *
 * A row that folds out does so wherever it is pressed. Its name is the button
 * for the keyboard and assistive technology, and its press reaches the row.
 */
export function SandboxRowLayout(props: {
  readonly name: string;
  readonly purpose: SandboxRowPurpose;
  readonly status: SandboxRowStatus;
  readonly cost: SandboxRowCost;
  readonly menu: ReactNode;
  /** `null` for a row with nothing to fold out. */
  readonly fold: SandboxRowFold | null;
  readonly tick: SandboxRowTick;
  readonly onTick: () => void;
}): ReactNode {
  const { status, cost, fold, tick } = props;
  const name = (
    <TruncatedTextWithTooltip text={props.name} className="block truncate" />
  );
  return (
    <div
      role="presentation"
      className={cn(
        "col-span-full grid grid-cols-subgrid items-center gap-y-0.5 py-2.5 pr-1.5 pl-3.5 @min-[36rem]/sandboxes:min-h-15 @min-[36rem]/sandboxes:pr-2.5 @min-[36rem]/sandboxes:pl-4",
        fold !== null && "cursor-pointer",
      )}
      onClick={(event) => {
        if (fold !== null && pressesRow(event)) fold.onToggle();
      }}
    >
      <div className="-col-start-5 row-start-1 flex items-center gap-x-3 @min-[36rem]/sandboxes:-col-start-6 @min-[36rem]/sandboxes:gap-x-3.5">
        {tick === "none" ? null : (
          <div className="size-4">
            {tick === "empty" ? null : (
              <SelectionCheckbox
                label={`Select ${props.name}`}
                description={null}
                testId="sandboxes-row-select"
                checked={tick === "on"}
                canSelect
                atRest="faint"
                onToggle={props.onTick}
              />
            )}
          </div>
        )}
        <RowDot dot={status.dot} />
      </div>
      <div className="contents @min-[36rem]/sandboxes:-col-start-5 @min-[36rem]/sandboxes:row-start-1 @min-[36rem]/sandboxes:block @min-[36rem]/sandboxes:min-w-0">
        <p
          className="-col-start-4 row-start-1 min-w-0 text-ui-sm font-medium text-foreground"
          data-testid="sandboxes-row-name"
        >
          {fold === null ? (
            name
          ) : (
            <RowToggle
              open={fold.open}
              controls={fold.controls}
              buttonRef={fold.buttonRef}
            >
              {name}
            </RowToggle>
          )}
        </p>
        <RowPurpose {...props.purpose} />
      </div>
      <RowStatus status={status} />
      <p
        className={cn(
          "-col-start-3 row-start-1 min-w-0 truncate text-right text-ui-sm tabular-nums",
          !cost.hourly && "text-muted-foreground",
        )}
        data-testid="sandboxes-row-cost"
      >
        {cost.figure}
        {cost.hourly ? (
          <span className="text-muted-foreground"> /h</span>
        ) : null}
      </p>
      <div
        data-sandbox-row-control=""
        className="-col-start-2 row-start-1 -my-1 size-7 @min-[36rem]/sandboxes:my-0"
      >
        {props.menu}
      </div>
    </div>
  );
}

function RowToggle(props: {
  readonly open: boolean;
  readonly controls: string;
  readonly buttonRef: Ref<HTMLButtonElement>;
  readonly children: ReactNode;
}): ReactNode {
  const { open, controls, buttonRef, children } = props;
  return (
    <button
      ref={buttonRef}
      type="button"
      data-sandbox-row-toggle=""
      aria-expanded={open}
      aria-controls={open ? controls : undefined}
      className="block max-w-full text-left outline-none"
    >
      {children}
    </button>
  );
}

function toneClass(line: SandboxRowLine): string | null {
  return line.tone === "plain" ? null : TONE[line.tone];
}

function RowPurpose(props: SandboxRowPurpose): ReactNode {
  const { starter, purpose } = props;
  if (starter === null && purpose === null) return null;
  return (
    <p
      className="-col-start-4 -col-end-1 row-start-2 flex min-w-0 text-ui-xs text-muted-foreground"
      data-testid="sandboxes-row-purpose"
    >
      {starter === null ? null : (
        <TruncatedTextWithTooltip
          text={starter}
          className="min-w-0 truncate font-medium text-foreground"
        />
      )}
      {starter === null || purpose === null ? null : (
        <span className="shrink-0 whitespace-pre"> · </span>
      )}
      {purpose === null ? null : (
        // Gives way first, so who started it stays readable.
        <TruncatedTextWithTooltip
          text={purpose}
          className="min-w-0 flex-1 truncate"
        />
      )}
    </p>
  );
}

function RowDot({ dot }: Pick<SandboxRowStatus, "dot">) {
  const mac = useMacRowSetup();
  if (dot === "awake" && mac?.status) {
    return <SandboxRowDot dot={mac.failed ? "warning" : "moving"} />;
  }
  return <SandboxRowDot dot={dot} />;
}

function RowStatus({ status }: { readonly status: SandboxRowStatus }) {
  const mac = useMacRowSetup();
  const macStatus = status.dot === "awake" ? mac?.status : null;
  return (
    <div
      // A new element for each announcement: a live region that only gains
      // its role with its text is not read out.
      key={status.role}
      role={status.role ?? undefined}
      className={cn(
        "-col-start-4 -col-end-1 row-start-3 flex min-w-0 gap-x-1.5 @min-[36rem]/sandboxes:-col-end-3 @min-[36rem]/sandboxes:row-start-1 @min-[36rem]/sandboxes:block",
        macStatus && "flex-wrap",
      )}
    >
      <p
        className={cn(
          "max-w-full shrink-0 text-ui-xs text-foreground @min-[36rem]/sandboxes:text-ui-sm",
          toneClass(status.state),
          macStatus && mac?.failed && "text-destructive",
        )}
        data-testid="sandboxes-row-state"
      >
        <TruncatedTextWithTooltip
          text={macStatus ?? status.state.text}
          className="block truncate"
        />
      </p>
      {status.next === null ? null : (
        <p
          className={cn(
            "flex min-w-0 text-ui-xs text-muted-foreground before:mr-1.5 before:content-['·'] @min-[36rem]/sandboxes:before:content-none",
            toneClass(status.next),
            macStatus && "basis-full before:content-none",
          )}
          data-testid="sandboxes-row-next"
        >
          <TruncatedTextWithTooltip
            text={status.next.text}
            className="min-w-0 truncate"
          />
        </p>
      )}
      {mac?.actions}
    </div>
  );
}
