import type { ReactNode } from "react";
import { SandboxWakeOffer } from "@/components/sandboxes/sandbox-wake-offer";
import { Button } from "@/components/ui/button";
import type { SandboxWakeGuard } from "@/hooks/sandboxes/use-sandbox-wake-guard";
import { RETRY } from "@/lib/sandboxes/sandbox-strings";

/** Retry among a failure's links, with what a wake costs on a line under them. */
export function SandboxRetryButton(props: {
  readonly busy: boolean;
  /** `null` for a Retry that wakes nothing. */
  readonly wakeGuard: SandboxWakeGuard | null;
  readonly onRetry: () => void;
}): ReactNode {
  const { wakeGuard } = props;
  return (
    <>
      <Button
        type="button"
        variant="link"
        size="inline-xs"
        disabled={props.busy}
        {...wakeGuard?.presses}
        onClick={() => {
          if (wakeGuard === null || wakeGuard.admits()) props.onRetry();
        }}
      >
        {RETRY}
      </Button>
      {wakeGuard === null || wakeGuard.offer === null ? null : (
        <div className="order-last basis-full">
          <SandboxWakeOffer offer={wakeGuard.offer} />
        </div>
      )}
    </>
  );
}
