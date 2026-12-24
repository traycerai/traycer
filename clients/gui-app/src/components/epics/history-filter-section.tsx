import type { ReactNode } from "react";
import { Check, Minus } from "lucide-react";
import { LIST_ROW_HOVER_CLASS } from "@/components/ui/list-row";
import { MiddleTruncatedText } from "@/components/ui/middle-truncated-text";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { cn } from "@/lib/utils";

export function FilterSection(props: {
  readonly label: string;
  readonly trailing: ReactNode;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <section className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2 px-1">
        <p className="text-ui-xs font-medium text-muted-foreground">
          {props.label}
        </p>
        {props.trailing}
      </div>
      <div className="flex flex-col gap-0.5">{props.children}</div>
    </section>
  );
}

export function FilterOption(props: {
  readonly label: string;
  /** A path gives up its middle first: its ends tell it apart. */
  readonly truncateLabel: "end" | "middle";
  /** What the label leaves out, on hover; `undefined` when it says it all. */
  readonly fullLabel: string | undefined;
  readonly count: number | undefined;
  readonly leadingIcon: ReactNode | undefined;
  readonly trailing: ReactNode | undefined;
  /** "mixed" where only some of what the option stands for is ticked. */
  readonly checked: boolean | "mixed";
  readonly disabled: boolean | undefined;
  readonly onToggle: () => void;
}): ReactNode {
  const disabled = props.disabled === true;
  const ticked = props.checked !== false;
  const Tick = props.checked === "mixed" ? Minus : Check;
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={props.checked}
      disabled={disabled}
      className={cn(
        "flex w-full min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-left text-ui-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
        LIST_ROW_HOVER_CLASS,
        disabled && "cursor-not-allowed opacity-50 hover:bg-transparent",
      )}
      onClick={props.onToggle}
    >
      <span
        aria-hidden="true"
        className={cn(
          "flex size-4 shrink-0 items-center justify-center rounded-sm border border-control-border text-primary-foreground",
          ticked && "border-primary bg-primary",
        )}
      >
        {ticked ? <Tick className="size-3" /> : null}
      </span>
      {props.leadingIcon ?? null}
      <TooltipWrapper
        label={props.fullLabel}
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        <span className="min-w-0 flex-1">
          {props.truncateLabel === "middle" ? (
            <MiddleTruncatedText
              text={props.label}
              className={undefined}
              data-testid={undefined}
            />
          ) : (
            <span className="block truncate">{props.label}</span>
          )}
        </span>
      </TooltipWrapper>
      {props.trailing ?? null}
      {props.count === undefined ? null : (
        <span className="shrink-0 text-ui-xs text-muted-foreground">
          {props.count}
        </span>
      )}
    </button>
  );
}
