import { useState, type ReactNode } from "react";
import {
  slotHeldLine,
  slotReplaceWords,
} from "@traycer-clients/shared/host-client/previous-account-words";
import { RemovesKeeps } from "@/components/removes-keeps";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";

/**
 * The line under a variable row whose save or unset a secret's value refused
 * on this computer: Cancel drops the refusal, Replace… asks, and Replace
 * sends the same write again with `replace: true`. Inline content, as it sits
 * inside the row's note.
 */
export function SlotHeldRowLine(props: {
  readonly name: string;
  readonly secret: string | null;
  readonly disabled: boolean;
  readonly onCancel: () => void;
  readonly onReplace: () => void;
}): ReactNode {
  const [asking, setAsking] = useState(false);
  const words = slotReplaceWords(props.name, props.secret);
  return (
    <span
      role="alert"
      className="flex flex-wrap items-center gap-2"
      data-testid="env-row-slot-held"
    >
      <span className="min-w-0 flex-1">{slotHeldLine(props.secret)}</span>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={props.disabled}
        onClick={props.onCancel}
        data-testid="env-row-slot-held-cancel"
      >
        Cancel
      </Button>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={props.disabled}
        onClick={() => {
          setAsking(true);
        }}
        data-testid="env-row-slot-held-replace"
      >
        Replace…
      </Button>
      <ConfirmDestructiveDialog
        open={asking}
        onOpenChange={setAsking}
        title={words.title}
        description={null}
        cascadeSummary={null}
        actionLabel="Replace"
        isPending={false}
        blockedReason={null}
        onConfirm={() => {
          setAsking(false);
          props.onReplace();
        }}
      >
        <div className="px-5 pb-5">
          <RemovesKeeps removes={words.removes} keeps={words.keeps} />
        </div>
      </ConfirmDestructiveDialog>
    </span>
  );
}
