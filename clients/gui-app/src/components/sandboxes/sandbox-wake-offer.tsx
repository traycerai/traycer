import type { ReactNode } from "react";
import type { SandboxWakeCost } from "@/lib/sandboxes/sandbox-wake-cost";

/** What a wake costs, beside the control whose press only brought it up. */
export function SandboxWakeOffer(props: {
  readonly offer: SandboxWakeCost | null;
}): ReactNode {
  if (props.offer === null) return null;
  return (
    <span
      role="status"
      data-testid="sandbox-wake-offer"
      className="flex min-w-0 flex-col text-ui-xs wrap-anywhere whitespace-normal text-muted-foreground"
    >
      <span>{props.offer.cost}</span>
      <span>{props.offer.next}</span>
    </span>
  );
}
