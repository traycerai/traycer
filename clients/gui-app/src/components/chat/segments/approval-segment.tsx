import { Check, X } from "lucide-react";
import type { ApprovalDecision } from "@traycer/protocol/persistence/epic/schemas";
import type { ToolInputDetail } from "@traycer/protocol/host/agent/gui/tool-input-detail";
import { toolHeaderLine } from "@traycer/protocol/host/agent/gui/tool-input-summary";
import { OutcomeLine, RequestCommand, RequestWhy } from "./request-shell";
import { ToolInputPanel } from "./tool-input-panel";

/**
 * A decided approval that raised no request, drawn in the transcript and in
 * an activity group as the one line every settled request is: its verdict and
 * the call, opening downward to the whole call and the reason given.
 */
export function DecidedApprovalLine(props: {
  readonly toolName: string | null;
  readonly description: string | null;
  readonly inputSummary: string | null;
  readonly inputDetail: ToolInputDetail | null;
  readonly decision: ApprovalDecision;
  /** See `OutcomeLine`'s `initiallyOpen`. */
  readonly initiallyOpen: boolean;
  /** The row's find unit: find indexes its verdict and the call. */
  readonly findUnitId: string;
}) {
  const { decision } = props;
  const label = props.toolName ?? props.description ?? "Approval";
  const summary =
    toolHeaderLine(props.toolName, props.inputSummary, props.inputDetail) ??
    label;
  const { inputDetail } = props;
  return (
    <OutcomeLine
      initiallyOpen={props.initiallyOpen}
      findUnitId={props.findUnitId}
      icon={decision.approved ? Check : X}
      tone={decision.approved ? "success" : "destructive"}
      verdict={decision.approved ? "Allowed once" : "Denied"}
      subject={summary}
      mono
      at={null}
      details={
        <>
          <ApprovalInput
            inputDetail={inputDetail}
            summary={summary}
            faded={false}
          />
          {decision.reason === null ? null : (
            <p className="m-0 whitespace-pre-wrap break-words text-foreground/85">
              {decision.reason}
            </p>
          )}
          {decision.approved ? null : <RequestWhy>It did not run.</RequestWhy>}
        </>
      }
      notice={null}
    />
  );
}

/**
 * A decided call's whole input under its opened line: a command whole, any
 * other call's input in the panel its tool row draws, else the line's summary.
 */
export function ApprovalInput(props: {
  readonly inputDetail: ToolInputDetail | null;
  readonly summary: string;
  readonly faded: boolean;
}) {
  const { inputDetail } = props;
  if (inputDetail !== null && inputDetail.kind !== "command") {
    return <ToolInputPanel detail={inputDetail} />;
  }
  return (
    <RequestCommand
      command={inputDetail?.command ?? props.summary}
      faded={props.faded}
    />
  );
}
