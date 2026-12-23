import type { HostSandboxState } from "@traycer/protocol/host/host-status";
import type { ReactNode } from "react";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { sandboxSessionNotice } from "@/components/hosts/sandbox-card-model";

export function SandboxSessionNotice(props: {
  readonly summary: SandboxSummary;
  readonly state: HostSandboxState | null;
  readonly filesOutcomeStated: boolean;
  /** The caller's minute clock, so a list's rows add no reader of it. */
  readonly now: number;
  readonly testId: string;
}): ReactNode {
  const line = sandboxSessionNotice(
    props.summary,
    props.state,
    props.now,
    props.filesOutcomeStated,
  );
  return line === null ? null : (
    <p
      className="text-ui-xs text-warning-foreground"
      data-testid={props.testId}
    >
      {line}
    </p>
  );
}
