import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";

/** The type filter over a list of hosts: one choice, on one line at any width. */
export function HostTypeChips<T extends string>(props: {
  readonly types: readonly T[];
  readonly labels: Readonly<Record<T, string>>;
  readonly value: T;
  readonly onChange: (type: T) => void;
}): ReactNode {
  return (
    // A chip that does not fit scrolls into view.
    <div
      role="group"
      aria-label="Filter by type"
      className="flex max-w-full gap-0.5 overflow-x-auto overscroll-contain [scrollbar-width:none]"
    >
      {props.types.map((type) => (
        <Button
          key={type}
          type="button"
          size="segment"
          variant="ghost"
          className="shrink-0"
          aria-pressed={props.value === type}
          onClick={(event) => {
            event.currentTarget.scrollIntoView({
              block: "nearest",
              inline: "nearest",
            });
            props.onChange(type);
          }}
        >
          {props.labels[type]}
        </Button>
      ))}
    </div>
  );
}
