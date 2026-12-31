import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";

/**
 * The arrow beside a changed setting's name that puts it back: every Settings
 * and layout-form row, group header and preset draws this one.
 */
export function RevertButton(props: {
  readonly onRevert: () => void;
  readonly label: string;
}): ReactNode {
  return (
    <TooltipWrapper
      label={props.label}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={props.label}
        onClick={(event) => {
          const kept = keepFocusInRow(event.currentTarget);
          // Drawn at once, so the choice the revert made can be read.
          flushSync(props.onRevert);
          focusChosenOption(kept);
        }}
      >
        <RotateCcw />
      </Button>
    </TooltipWrapper>
  );
}

/**
 * The ↺ leaves with the change it puts back, and a focused button that
 * unmounts drops focus to the page: a keyboard user pressing Enter on it
 * landed nowhere. Focus moves first to another control of the same row, which
 * survives the revert. A header, or a row that is off, has no such control:
 * its name (`data-revert-name`) takes the focus.
 */
function keepFocusInRow(button: HTMLElement): HTMLElement | null {
  const row = button.closest(
    "[data-sortable-id], [data-layout-form-row], [data-settings-row], [data-order-header], [data-region-section]",
  );
  if (row === null) return null;
  const control = [
    ...row.querySelectorAll<HTMLElement>(
      "button:not(:disabled), input:not(:disabled), [tabindex='0']",
    ),
  ].find(
    (node) => node !== button && !node.closest("[inert], fieldset:disabled"),
  );
  const kept = control ?? row.querySelector<HTMLElement>("[data-revert-name]");
  kept?.focus();
  return kept;
}

/** Among options, focus belongs on the one now chosen, not on the first. */
function focusChosenOption(kept: HTMLElement | null): void {
  const group = kept?.closest("[role='radiogroup']") ?? kept?.parentElement;
  group
    ?.querySelector<HTMLElement>(
      "[role='radio'][aria-checked='true'], [aria-pressed='true']",
    )
    ?.focus();
}
