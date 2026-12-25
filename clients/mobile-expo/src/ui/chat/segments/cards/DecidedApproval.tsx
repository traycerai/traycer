import type { ApprovalDecision } from "@traycer/protocol/persistence/epic/schemas";
import { decidedApprovalCall } from "@/components/chat/segments/request-card-text";
import type { ApprovalSegment } from "@/stores/composer/chat-store";
import { inputText } from "./CallDetails";
import { Mono, SettledCard, verdictOf, Why } from "./kit";

/** An approval the turn waited on, once it is decided. */
export function DecidedApproval({
  segment,
  decision,
}: {
  segment: ApprovalSegment;
  decision: ApprovalDecision;
}) {
  const call = decidedApprovalCall(segment);
  const { inputDetail } = segment;
  return (
    <SettledCard
      label="Permission request from the agent"
      kind="Permission"
      verdict={verdictOf(decision.approved ? "allowedOnce" : "denied")}
      subject={call}
      mono
      at={null}
      link={null}
      notice={null}
    >
      <Mono text={inputDetail === null ? call : inputText(inputDetail)} />
      {decision.reason === null ? null : <Why>{decision.reason}</Why>}
      {decision.approved ? null : <Why>It did not run.</Why>}
    </SettledCard>
  );
}
