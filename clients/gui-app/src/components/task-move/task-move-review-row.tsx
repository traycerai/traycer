import { useId } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { RadioGroupItem } from "@/components/ui/radio-group";
import { cn } from "@/lib/utils";
import { ChevronRight, RefreshCw, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";

export function ReviewRow(props: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly summary: ReactNode;
  readonly children: ReactNode;
  readonly open?: boolean;
  readonly defaultOpen?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
}): ReactNode {
  return (
    <Collapsible
      open={props.open}
      defaultOpen={props.defaultOpen}
      onOpenChange={props.onOpenChange}
    >
      <CollapsibleTrigger
        className="group w-full text-left"
        onClick={(event) => event.currentTarget.focus({ preventScroll: true })}
      >
        <span className="grid grid-cols-[1.125rem_minmax(0,1fr)_1rem] items-center gap-x-2.5 gap-y-0.5 px-3.5 py-2.25 hover:bg-foreground/3 group-focus-visible:ring-2 group-focus-visible:ring-ring group-focus-visible:ring-inset @min-[31rem]:grid-cols-[1.125rem_8.5rem_minmax(0,1fr)_1rem] [&>svg]:size-4">
          {props.icon}
          <span className="font-semibold">{props.title}</span>
          <span className="min-w-0 @max-[31rem]:col-start-2 @max-[31rem]:row-start-2">
            {props.summary}
          </span>
          <ChevronRight
            aria-hidden
            className="text-muted-foreground group-data-[state=open]:rotate-90 @max-[31rem]:col-start-3 @max-[31rem]:row-start-1"
          />
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="space-y-2.5 pr-3.5 pb-3.5 pl-10.5">
          {props.children}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

export function WarningLine({
  children,
}: {
  readonly children: ReactNode;
}): ReactNode {
  return (
    <span className="mt-0.75 flex items-start gap-1.5 text-[0.8125rem] leading-4.5 text-warning-foreground">
      <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      <span>{children}</span>
    </span>
  );
}

export interface RecheckProps {
  readonly rechecking: boolean;
  readonly locked: boolean;
  readonly onCheckAgain: () => void;
}

export function CheckAgain({
  rechecking,
  locked,
  onCheckAgain,
}: RecheckProps): ReactNode {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={locked}
      aria-disabled={locked || rechecking}
      aria-busy={rechecking}
      onClick={rechecking ? undefined : onCheckAgain}
    >
      {rechecking ? (
        <AgentSpinningDots
          className={undefined}
          testId="move-rechecking"
          variant={undefined}
        />
      ) : (
        <RefreshCw aria-hidden className="size-3.5" />
      )}
      Check again
    </Button>
  );
}

export function LabelledControl(props: {
  readonly label: string;
  readonly sub: ReactNode;
  readonly testId: string | undefined;
  readonly control:
    | {
        readonly kind: "checkbox";
        readonly checked: boolean;
        readonly disabled: boolean;
        readonly onToggle: () => void;
      }
    | {
        readonly kind: "radio";
        readonly value: string;
        readonly disabled: boolean;
      };
}): ReactNode {
  const id = useId();
  const { control } = props;
  return (
    <div className="flex gap-2.5" data-testid={props.testId}>
      {control.kind === "checkbox" ? (
        <Checkbox
          id={id}
          checked={control.checked}
          disabled={control.disabled}
          onCheckedChange={control.onToggle}
          className="mt-0.5"
        />
      ) : (
        <RadioGroupItem
          id={id}
          value={control.value}
          disabled={control.disabled}
          className="mt-0.5"
        />
      )}
      <label htmlFor={id} className={cn(control.disabled && "opacity-60")}>
        <span className="block font-semibold">{props.label}</span>
        {props.sub === null ? null : (
          <span className="block text-ui-xs text-muted-foreground">
            {props.sub}
          </span>
        )}
      </label>
    </div>
  );
}
