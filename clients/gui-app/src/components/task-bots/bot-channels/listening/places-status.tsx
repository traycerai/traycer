import type { ReactNode } from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";

/** A list of what a bot hears, while it loads or after it failed to. */
export function PlacesStatus(props: {
  readonly failed: boolean;
  readonly fetching: boolean;
  readonly onRetry: () => void;
}): ReactNode {
  if (!props.failed)
    return (
      <AgentSpinningDots
        className="my-3 self-start"
        testId={undefined}
        variant={undefined}
        tone="muted"
      />
    );
  return (
    <div className="flex flex-wrap items-center gap-2 py-2.5">
      <span role="alert" className="text-ui-xs text-destructive">
        Couldn’t load what it hears.
      </span>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        disabled={props.fetching}
        onClick={props.onRetry}
      >
        Retry
        {props.fetching ? (
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant={undefined}
          />
        ) : null}
      </Button>
    </div>
  );
}
