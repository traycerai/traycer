import { useState, type ReactNode } from "react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";

/**
 * A menu entry that acts on its second press, and says so on the first. The
 * state is the menu content's own, so closing the menu forgets the first.
 */
export function ConfirmMenuItem(props: {
  readonly label: string;
  readonly confirmLabel: string;
  readonly testId: string;
  readonly onConfirm: () => void;
}): ReactNode {
  const { confirmLabel, label, onConfirm, testId } = props;
  const [armed, setArmed] = useState(false);
  return (
    <>
      <DropdownMenuItem
        variant={armed ? "destructive" : "default"}
        data-testid={testId}
        // A double click and a held key are one press.
        onClick={(event) => {
          if (event.detail > 1) event.preventDefault();
        }}
        onKeyDown={(event) => {
          if (event.repeat) event.preventDefault();
        }}
        onBlur={() => setArmed(false)}
        onSelect={(event) => {
          if (armed) {
            onConfirm();
            return;
          }
          event.preventDefault();
          setArmed(true);
        }}
      >
        {armed ? confirmLabel : label}
      </DropdownMenuItem>
      <span role="status" className="sr-only">
        {armed ? confirmLabel : ""}
      </span>
    </>
  );
}
