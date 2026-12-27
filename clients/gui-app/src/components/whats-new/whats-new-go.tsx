import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** The yellow button to what comes next. */
export function WhatsNewGo(props: {
  readonly label: string;
  /** Leads past something that isn't done, so it doesn't ask to be pressed. */
  readonly passes: boolean;
  readonly onGo: () => void;
}): ReactNode {
  return (
    <button
      type="button"
      className={cn("whats-new-go", props.passes && "whats-new-go-past")}
      onClick={(event) => {
        // The second press of a double click isn't meant for the next screen.
        if (event.detail < 2) props.onGo();
      }}
    >
      {props.label}
    </button>
  );
}
