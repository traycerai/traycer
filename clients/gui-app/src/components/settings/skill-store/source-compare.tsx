import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";

/** Upstream update against this copy, or against the upstream version last settled. */
export function SourceCompare(props: {
  readonly sourceChanges: boolean;
  readonly onChange: (sourceChanges: boolean) => void;
}): ReactNode {
  return (
    <div role="group" aria-label="Compare" className="flex gap-2 pb-2">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-pressed={!props.sourceChanges}
        onClick={() => {
          if (props.sourceChanges) props.onChange(false);
        }}
      >
        Against yours
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-pressed={props.sourceChanges}
        onClick={() => {
          if (!props.sourceChanges) props.onChange(true);
        }}
      >
        Their changes
      </Button>
    </div>
  );
}
