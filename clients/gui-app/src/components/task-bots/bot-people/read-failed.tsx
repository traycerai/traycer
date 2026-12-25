import type { ReactNode } from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";

/** A read that failed, and its Retry. */
export function ReadFailed(props: {
  readonly text: string;
  readonly fetching: boolean;
  readonly onRetry: () => void;
}): ReactNode {
  return (
    <div className="flex flex-wrap items-center gap-2 px-3.5 py-2.5">
      <span role="alert" className="text-ui-xs text-destructive">
        {props.text}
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
