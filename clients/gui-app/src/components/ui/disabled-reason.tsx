/**
 * Why a control is off, said without taking it from the keyboard: a `disabled`
 * button takes no pointer and no focus, so it cannot show a reason. A control
 * given a `disabledReason` is `aria-disabled` instead: still focusable, inert,
 * with the reason beside it on hover and focus.
 */
import type { MouseEvent, ReactNode } from "react";

/**
 * The control's own part of being off. The click stops on its way down, before
 * the control's handler, a slotted child's own or a link's navigation; a menu
 * then also stays open, as on a `disabled` item.
 */
export function disabledReasonProps(
  reasonId: string,
  describedBy: string | undefined,
): {
  readonly "aria-disabled": true;
  readonly "aria-describedby": string;
  readonly onClickCapture: (event: MouseEvent) => void;
} {
  return {
    "aria-disabled": true,
    "aria-describedby":
      describedBy === undefined ? reasonId : `${describedBy} ${reasonId}`,
    onClickCapture: (event) => {
      event.preventDefault();
      event.stopPropagation();
    },
  };
}

/**
 * The reason in the document, for `aria-describedby`. `aria-hidden` keeps it
 * out of the control's accessible NAME; a node `aria-describedby` points at is
 * still read as the description while hidden. In a menu item a finger, which
 * has no hover, sees it at the end of the row (`inRow`).
 */
export function DisabledReasonText(props: {
  readonly id: string;
  readonly reason: string;
  readonly inRow: boolean;
}): ReactNode {
  return (
    <span
      id={props.id}
      aria-hidden="true"
      className={
        props.inRow
          ? "sr-only pointer-coarse:not-sr-only pointer-coarse:ml-auto pointer-coarse:pl-2 pointer-coarse:text-end pointer-coarse:text-ui-xs"
          : "sr-only"
      }
    >
      {props.reason}
    </span>
  );
}
