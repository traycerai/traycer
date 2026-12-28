import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { guardSettingsLeave } from "@/lib/settings-leave";

export function useDiscardChanges(scope: "review" | "rules" | null) {
  const [pending, setPending] = useState<{
    leave: () => void;
    field: HTMLElement | null;
  } | null>(null);
  const field = useRef<HTMLElement | null>(null);
  function onFocusCapture({ target }: React.FocusEvent<HTMLElement>) {
    if (target instanceof HTMLElement && target.matches("input,textarea"))
      field.current = target;
  }
  const ask = useCallback(
    (leave: () => void) => setPending({ leave, field: field.current }),
    [],
  );
  useLayoutEffect(() => {
    if (scope !== null) return guardSettingsLeave(scope, ask);
  }, [ask, scope]);
  const question = (
    <ConfirmDestructiveDialog
      open={pending !== null}
      returnFocusTo={pending?.field}
      onOpenChange={(open) => {
        if (!open) setPending(null);
      }}
      title="Discard changes?"
      description={null}
      cascadeSummary={null}
      cancelLabel="Keep editing"
      actionLabel="Discard"
      isPending={false}
      blockedReason={null}
      onConfirm={() => {
        setPending(null);
        pending?.leave();
      }}
    />
  );
  return { ask, question, onFocusCapture };
}
