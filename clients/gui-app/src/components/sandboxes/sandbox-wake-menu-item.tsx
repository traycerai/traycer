import type { ReactNode } from "react";
import { SandboxWakeOffer } from "@/components/sandboxes/sandbox-wake-offer";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import type { SandboxWakeGuard } from "@/hooks/sandboxes/use-sandbox-wake-guard";

/** A menu's wake. The menu stays open to show what a press brought up. */
export function SandboxWakeMenuItem(props: {
  readonly guard: SandboxWakeGuard;
  readonly disabled: boolean;
  readonly testId: string | undefined;
  readonly onWake: () => void;
  readonly children: ReactNode;
}): ReactNode {
  const { guard } = props;
  return (
    <DropdownMenuItem
      disabled={props.disabled}
      data-testid={props.testId}
      {...guard.presses}
      onSelect={(event) => {
        if (guard.admits()) props.onWake();
        else event.preventDefault();
      }}
    >
      <span className="flex min-w-0 flex-col">
        <span>{props.children}</span>
        <SandboxWakeOffer offer={guard.offer} />
      </span>
    </DropdownMenuItem>
  );
}
