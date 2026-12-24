import type { ReactNode } from "react";
import { Check, Minus } from "lucide-react";
import { OutcomeLine } from "@/components/chat/segments/request-shell";
import type { SandboxSetupRepository } from "./sandbox-setup-account";
import { sandboxSetupRepositoryWords } from "./sandbox-setup-card-model";

const outcomes = {
  saved: { verdict: "Setup saved", icon: Check, tone: "success" },
  discarded: { verdict: "Setup discarded", icon: Minus, tone: "muted" },
  replaced: { verdict: "Setup replaced", icon: Minus, tone: "muted" },
} as const;

/** A decided proposal, as one line that opens to `details` where it has any. */
export function SandboxSetupSettledLine(props: {
  readonly outcome: keyof typeof outcomes;
  readonly repositories: readonly SandboxSetupRepository[];
  readonly details: ReactNode;
}) {
  return (
    <OutcomeLine
      {...outcomes[props.outcome]}
      verdictKind="words"
      subject={sandboxSetupRepositoryWords(props.repositories, [])}
      mono={false}
      at={null}
      details={props.details}
      notice={null}
      initiallyOpen={false}
      findUnitId={null}
    />
  );
}
