import type { ReactNode } from "react";
import type { SandboxWakeGuard } from "@/hooks/sandboxes/use-sandbox-wake-guard";
import { SendPressContext } from "@/hooks/sandboxes/send-press-context";

/** The box whose Send may wake a sandbox, so its press is known from its start. */
export function SandboxSendBox(props: {
  readonly guard: Pick<SandboxWakeGuard, "boxPresses" | "takePress">;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <SendPressContext value={props.guard.takePress}>
      <div className="contents" {...props.guard.boxPresses}>
        {props.children}
      </div>
    </SendPressContext>
  );
}
