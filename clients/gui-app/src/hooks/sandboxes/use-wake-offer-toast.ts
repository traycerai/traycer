import { useEffect, useId } from "react";
import { toast } from "sonner";
import type { SandboxWakeGuard } from "@/hooks/sandboxes/use-sandbox-wake-guard";

/**
 * Says what a press brought up where the control has no room beside it. It
 * stays until a press answers it: closed, the next press asks again.
 */
export function useWakeOfferToast(guard: SandboxWakeGuard): void {
  const id = useId();
  const { offer, dismiss } = guard;
  const cost = offer === null ? null : offer.cost;
  const next = offer === null ? null : offer.next;
  useEffect(() => {
    if (cost === null) return;
    let open = true;
    toast.info(cost, {
      id,
      description: next,
      duration: Infinity,
      onDismiss: () => {
        if (open) dismiss();
      },
    });
    return () => {
      open = false;
      toast.dismiss(id);
    };
  }, [cost, dismiss, id, next]);
}
