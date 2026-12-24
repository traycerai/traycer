import type { ReactNode } from "react";
import { Minus, Undo2, X } from "lucide-react";
import { OutcomeLine } from "@/components/chat/segments/request-shell";

const looks = {
  discarded: { icon: X, tone: "muted" },
  replaced: { icon: Undo2, tone: "muted" },
  /** An account service that does not say what became of it. */
  closed: { icon: Minus, tone: "muted" },
} as const;

/** A version past deciding, as one line that opens to `details` where it has any. */
export function SandboxSetupSettledLine(props: {
  readonly look: keyof typeof looks;
  readonly verdict: string;
  readonly subject: string;
  readonly details: ReactNode;
  readonly action: ReactNode;
  /** What became of the last press on `action`, under the line. */
  readonly notice: ReactNode;
}) {
  return (
    <OutcomeLine
      {...looks[props.look]}
      verdict={props.verdict}
      verdictKind="words"
      subject={props.subject}
      subjectFit="wrap-narrow"
      mono={false}
      at={null}
      details={props.details}
      // A long chat can hold many of them.
      detailsMount="when-opened"
      action={props.action}
      notice={props.notice}
      initiallyOpen={false}
      findUnitId={null}
    />
  );
}
