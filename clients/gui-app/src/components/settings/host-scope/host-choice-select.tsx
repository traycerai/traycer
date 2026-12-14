import { useId, useRef, type ReactNode } from "react";
import { preserveWhenNestedOverlay } from "@/components/home/host-workspace-selector/preserve-when-nested-overlay";
import { Popover, PopoverContent } from "@/components/ui/popover";
import { SelectTrigger } from "@/components/ui/select";
import { HOST_SWITCHER_LIST_ATTRIBUTE } from "./host-switcher-portal";

/** A select-sized host control whose popover can contain search and Browse. */
export function HostChoiceSelect(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly label: string | null;
  readonly ariaLabel: string;
  readonly className: string;
  readonly testId?: string;
  readonly children: ReactNode;
}): ReactNode {
  const contentRef = useRef<HTMLDivElement>(null);
  const contentId = useId();
  return (
    <Popover open={props.open} onOpenChange={props.onOpenChange}>
      <SelectTrigger
        popup="dialog"
        size="sm"
        className={props.className}
        role="combobox"
        aria-controls={props.open ? contentId : undefined}
        aria-expanded={props.open}
        data-placeholder={props.label === null ? "" : undefined}
        aria-label={props.ariaLabel}
        data-testid={props.testId}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          props.onOpenChange(true);
        }}
      >
        <span data-slot="select-value">{props.label ?? props.ariaLabel}</span>
      </SelectTrigger>
      <PopoverContent
        id={contentId}
        ref={contentRef}
        align="start"
        layout="panel"
        className="w-[min(90vw,20rem)]"
        aria-label={props.ariaLabel}
        {...{ [HOST_SWITCHER_LIST_ATTRIBUTE]: "true" }}
        onInteractOutside={(event) =>
          preserveWhenNestedOverlay(event, contentRef.current)
        }
      >
        {props.open ? props.children : null}
      </PopoverContent>
    </Popover>
  );
}
