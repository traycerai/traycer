import type { ReactNode, Ref, RefCallback } from "react";
import { Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { cn } from "@/lib/utils";

const PLACEMENT = {
  /**
   * Over the foot of a list that scrolls in a box of its own, out of flow, so
   * no row moves as it comes and goes.
   */
  floating: "absolute inset-x-8 bottom-4 px-5 py-3",
  /**
   * After the rows of a list in the page's own scroll, kept in view while the
   * list is. Its room is below the last row, so none is ever under it at rest.
   */
  sticky: "sticky bottom-safe-bottom-gutter mx-4 mt-3 mb-4 py-2 pr-2 pl-4",
};

/** Says how many rows of a list are ticked, and holds what can be done with them. Drawn only while something is ticked. */
export function SelectionBar(props: {
  readonly placement: keyof typeof PLACEMENT;
  /** For a list that keeps its foot clear of a floating bar. */
  readonly barRef: Ref<HTMLDivElement>;
  /** Which list's bar it is, before each of its test ids. */
  readonly testIdPrefix: string;
  readonly count: number;
  readonly children: ReactNode;
}): ReactNode {
  const { placement, barRef, testIdPrefix, count, children } = props;
  return (
    <div
      ref={barRef}
      role="group"
      aria-label="Selected"
      className={cn(
        "@container/selection-bar z-30 flex flex-wrap items-center gap-3 rounded-lg border border-border/80 bg-popover shadow-2xl ring-1 ring-foreground/10",
        PLACEMENT[placement],
      )}
      data-testid={`${testIdPrefix}-selection-action-bar`}
    >
      <span className="text-ui-sm font-medium text-foreground">
        {count} selected
      </span>
      {children}
    </div>
  );
}

/** Its word goes where the bar is narrow. */
export function ClearSelectionButton(props: {
  readonly testIdPrefix: string;
  readonly onClear: () => void;
}): ReactNode {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      onClick={props.onClear}
      data-testid={`${props.testIdPrefix}-clear-selection-inline`}
    >
      <X className="size-4" />
      <span className="sr-only @min-[28rem]/selection-bar:not-sr-only">
        Clear
      </span>
    </Button>
  );
}

/** The bar of a list whose ticked rows have one thing done to them. The words that repeat the list's own go where it is narrow. */
export function SelectionActionBar(props: {
  readonly placement: keyof typeof PLACEMENT;
  readonly barRef: RefCallback<HTMLDivElement> | null;
  readonly testIdPrefix: string;
  readonly count: number;
  readonly verb: string;
  /** What is ticked: one of them, and several. */
  readonly nouns: { readonly one: string; readonly many: string };
  /** Why the action cannot run now; `null` where it can. */
  readonly blockedReason: string | null;
  readonly onAction: () => void;
  readonly onClear: () => void;
}): ReactNode {
  const { testIdPrefix, count, verb, blockedReason } = props;
  const noun = count === 1 ? props.nouns.one : props.nouns.many;
  const action = (
    <Button
      type="button"
      variant="destructive"
      size="sm"
      disabled={blockedReason !== null}
      onClick={props.onAction}
      aria-label={`${verb} ${count} selected ${noun}`}
      data-testid={`${testIdPrefix}-list-delete-selected`}
      className="shrink-0 whitespace-nowrap"
    >
      <Trash2 className="size-4" />
      {verb} {count}
      <span className="hidden @min-[28rem]/selection-bar:inline">{noun}</span>
    </Button>
  );
  return (
    <SelectionBar
      placement={props.placement}
      barRef={props.barRef}
      testIdPrefix={testIdPrefix}
      count={count}
    >
      {blockedReason === null ? null : (
        <span
          className="text-ui-xs text-muted-foreground"
          data-testid={`${testIdPrefix}-selection-checking-notice`}
        >
          {blockedReason}
        </span>
      )}
      <div className="ml-auto flex items-center gap-1">
        <ClearSelectionButton
          testIdPrefix={testIdPrefix}
          onClear={props.onClear}
        />
        {blockedReason === null ? (
          action
        ) : (
          <TooltipWrapper
            label={blockedReason}
            side="top"
            sideOffset={undefined}
            align="end"
          >
            <span className="inline-flex shrink-0">{action}</span>
          </TooltipWrapper>
        )}
      </div>
    </SelectionBar>
  );
}
