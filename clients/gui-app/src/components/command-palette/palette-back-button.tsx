import type { ReactNode } from "react";
import { ArrowLeftIcon } from "lucide-react";
import { InputGroupButton } from "@/components/ui/input-group";

/**
 * The way out of a palette page, in the search field, so it stays in view as
 * the list scrolls and never takes the first row's place. Backspace on an
 * empty query and Escape do the same.
 */
export function PaletteBackButton(props: {
  readonly onBack: () => void;
}): ReactNode {
  return (
    <InputGroupButton
      size="icon-xs"
      aria-label="Back"
      data-opener-back-button="true"
      data-own-hit-area=""
      onClick={props.onBack}
      onKeyDown={(event) => {
        const { key } = event;
        if (key === "Enter") {
          event.preventDefault();
          event.stopPropagation();
          props.onBack();
        } else if (key === " ") {
          event.stopPropagation();
        }
      }}
    >
      <ArrowLeftIcon />
    </InputGroupButton>
  );
}
