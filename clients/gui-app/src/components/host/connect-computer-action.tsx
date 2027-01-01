import { useRelayBlocked } from "@/stores/host/relay-link";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { useOpenConnectComputer } from "@/hooks/host/use-open-connect-computer";

/**
 * "Connect a computer": opens Add a computer over Settings. It stands where
 * Traycer cloud cannot do what was asked - the message box with no computer
 * to run on, a task's terminals, a computer's own Settings section - and
 * carries no sentence of its own.
 */
export function ConnectComputerAction(props: {
  /**
   * Runs first; `false` leaves the dialog closed (the composer releases a
   * caller-named placement only when the gesture can act).
   */
  readonly beforeOpen: (() => boolean) | null;
  readonly size: "default" | "sm";
}): ReactNode {
  const openConnectComputer = useOpenConnectComputer();
  if (useRelayBlocked()) return null;
  return (
    <Button
      type="button"
      variant="outline"
      size={props.size}
      onClick={() => {
        if (props.beforeOpen?.() === false) return;
        openConnectComputer();
      }}
    >
      Connect a computer
    </Button>
  );
}
