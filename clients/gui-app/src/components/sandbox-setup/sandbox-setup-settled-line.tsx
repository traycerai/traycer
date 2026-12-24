import { Minus } from "lucide-react";
import { OutcomeLine } from "@/components/chat/segments/request-shell";
import type { SandboxSetupRepository } from "./sandbox-setup-account";
import { sandboxSetupRepositoryWords } from "./sandbox-setup-card-model";

const outcomes = {
  discarded: { verdict: "Setup discarded", icon: Minus, tone: "muted" },
  replaced: { verdict: "Setup replaced", icon: Minus, tone: "muted" },
} as const;

/** A proposal that was not saved, as one line. */
export function SandboxSetupSettledLine(props: {
  readonly outcome: keyof typeof outcomes;
  readonly repositories: readonly SandboxSetupRepository[];
}) {
  return (
    <OutcomeLine
      {...outcomes[props.outcome]}
      verdictKind="words"
      subject={sandboxSetupRepositoryWords(props.repositories, [])}
      mono={false}
      at={null}
      details={null}
      detailsMount="with-line"
      notice={null}
      initiallyOpen={false}
      findUnitId={null}
    />
  );
}
