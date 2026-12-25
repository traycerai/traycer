import { Check, X } from "lucide-react";
import type { ApprovalDecision } from "@traycer/protocol/persistence/epic/schemas";
import { askedPost } from "@traycer/protocol/host/agent/gui/approval-text";
import type { ToolInputDetail } from "@traycer/protocol/host/agent/gui/tool-input-detail";
import { useCardFind } from "@/stores/chats/chat-find-force-store-context";
import {
  approvalReasonFindUnitId,
  decidedApprovalCall,
} from "./request-card-text";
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
  /** The row's find unit: find indexes the call. */
  readonly findUnitId: string;
}) {
  const { decision } = props;
  const summary = decidedApprovalCall(props);
  const post = askedPost(props.toolName, props.description);
  const reasonFindUnitId = approvalReasonFindUnitId(props.findUnitId);
  const find = useCardFind(reasonFindUnitId);
  return (
    <OutcomeLine
      initiallyOpen={props.initiallyOpen}
      find={find}
      detailsMount="with-line"
      findUnitId={props.findUnitId}
      icon={decision.approved ? Check : X}
      tone={decision.approved ? "success" : "destructive"}
      verdict={decision.approved ? "Allowed once" : "Denied"}
      verdictKind="words"
      subject={summary}
      subjectFit="cut"
      mono={post === null}
      at={null}
      details={
        <>
          <ApprovalInput
            inputDetail={
              post === null || post.sends === null
                ? props.inputDetail
                : { kind: "command", command: post.sends }
            }
            summary={summary}
          />
          {decision.reason === null ? null : (
            <p
              data-chat-find-unit={reasonFindUnitId}
              className="m-0 whitespace-pre-wrap break-words text-foreground/85"
            >
              {decision.reason}
            </p>
          )}
          {decision.approved ? null : <RequestWhy>It did not run.</RequestWhy>}
        </>
      }
      action={null}
      notice={null}
    />
  );
}

/**
 * A decided call's whole input under its opened line: a command whole, any
 * other call's input in the panel its tool row draws, else the line's summary.
 */
function ApprovalInput(props: {
  readonly inputDetail: ToolInputDetail | null;
  readonly summary: string;
}) {
  const { inputDetail } = props;
  if (inputDetail !== null && inputDetail.kind !== "command") {
    return <ToolInputPanel detail={inputDetail} />;
  }
  return <RequestCommand command={inputDetail?.command ?? props.summary} />;
}
