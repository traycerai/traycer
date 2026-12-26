import { CircleAlert } from "lucide-react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { cn } from "@/lib/utils";

/** A read or a save that didn't go through. */
export function FailedLine(props: {
  readonly text: string;
  readonly className: string | undefined;
}) {
  return (
    <p
      role="alert"
      className={cn(
        "flex min-w-0 items-center gap-1.5 text-ui-sm text-destructive",
        props.className,
      )}
    >
      <CircleAlert aria-hidden className="size-3.5 shrink-0" />
      {props.text}
    </p>
  );
}

/** A read that is under way. */
export function LoadingLine(props: {
  readonly text: string;
  readonly className: string | undefined;
}) {
  return (
    <p
      role="status"
      className={cn(
        "flex min-w-0 items-center gap-2 text-ui-sm text-muted-foreground",
        props.className,
      )}
    >
      <AgentSpinningDots
        className={undefined}
        testId={undefined}
        variant={undefined}
        tone="muted"
      />
      {props.text}
    </p>
  );
}
