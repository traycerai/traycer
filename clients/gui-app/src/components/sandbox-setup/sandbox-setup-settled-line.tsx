import type { ReactNode } from "react";
import { Clock, Minus, Undo2, X } from "lucide-react";
import { OutcomeLine } from "@/components/chat/segments/request-shell";
import { Button } from "@/components/ui/button";
import { SandboxSetupWorking } from "./sandbox-setup-version-card";

const looks = {
  sent: { icon: Clock, tone: "muted" },
  declined: { icon: X, tone: "muted" },
  discarded: { icon: X, tone: "muted" },
  replaced: { icon: Undo2, tone: "muted" },
  /** An account service that does not say what became of it. */
  closed: { icon: Minus, tone: "muted" },
} as const;

/**
 * A proposal that is out of the viewer's hands, as one line that opens to
 * `details` where it has any.
 */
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
      // A decline's reason is words for the reader, so it always shows whole.
      subjectFit={props.look === "declined" ? "wrap" : "wrap-narrow"}
      mono={false}
      at={null}
      details={props.details}
      // A long chat can hold many of them.
      detailsMount="when-opened"
      action={props.action}
      notice={props.notice}
      initiallyOpen={false}
      find={null}
      findUnitId={null}
    />
  );
}

/** What the line still offers, beside it. */
export function SandboxSetupLineAction(props: {
  readonly label: string;
  /** This is the action being sent. */
  readonly working: boolean;
  /** Whether the version and Settings reads are at one generation. */
  readonly decidable: boolean;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Button
      type="button"
      size="xs"
      variant="ghost"
      className="@max-md:min-h-11"
      disabled={!props.decidable || props.disabled}
      aria-busy={props.working}
      onClick={props.onPress}
    >
      {props.label}
      {props.working ? <SandboxSetupWorking /> : null}
    </Button>
  );
}
