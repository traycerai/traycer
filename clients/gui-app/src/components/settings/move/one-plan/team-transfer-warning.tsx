import type { ReactNode } from "react";
import { TEAM_TRANSFER_DISCLOSURE } from "@traycer/protocol/host/environment/team-transfer-disclosure";

export function TeamTransferWarning(props: {
  readonly teamName: string;
}): ReactNode {
  return (
    <section
      data-testid="one-plan-move-team-warning"
      className="rounded-md border border-warning/30 bg-warning/10 p-3 text-ui-sm"
    >
      <h3 className="font-medium">What {props.teamName} can access</h3>
      <ul className="mt-2 list-disc space-y-2 pl-4">
        {TEAM_TRANSFER_DISCLOSURE.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </section>
  );
}
