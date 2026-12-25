import { memo } from "react";
import { dashboardPreviewRequestId } from "@traycer/protocol/persistence/chat-transcript/dashboard-preview-call";
import { isUncheckedCommandNotice } from "@/components/chat/segments/unchecked-command-notice";
import { isCourierLine } from "@/components/courier/courier-lines";
import type { MessageSegment, ToolSegment } from "@/stores/composer/chat-store";
import type { TurnInfo } from "../types";
import { AnsweredInterview } from "./AnsweredInterview";
import { ArtifactCard } from "./ArtifactCard";
import { ConnectorCard } from "./ConnectorCard";
import { DashboardCard } from "./DashboardCard";
import { DecidedApproval } from "./DecidedApproval";
import { ErrorCard } from "./ErrorCard";
import { FeedbackCard } from "./FeedbackCard";
import { ProviderNotice, UncheckedCommand } from "./Notice";
import { PermissionCard } from "./PermissionCard";
import { QuestionCard } from "./QuestionCard";
import { QuietLine } from "./QuietLine";
import { SecretCard } from "./SecretCard";
import { SetupCard } from "./SetupCard";
import { SetupProposalCard } from "./SetupProposalCard";
import { DeferredTriggerCard, TriggerCard } from "./TriggerCard";
import { VisualRow } from "./VisualRow";

export { RequestAnswerBody } from "./AnswerBody";
export { ReplyNextSteps } from "./NextSteps";
export { useFieldReplaced } from "./pending";
export { PendingCards } from "./PendingCards";
export { AnswerPlacements } from "./placements";
export { QuietLine } from "./QuietLine";
export { QuotedHeader } from "./quote";
export { ReactionMarks, ReactionPicker } from "./reactions";
export { SetupProposalCard } from "./SetupProposalCard";

/** Something in a turn the person answers, opens or must know. */
export const CardSegment = memo(function CardSegment({
  segment,
  turn,
}: {
  segment: MessageSegment;
  turn: TurnInfo;
}) {
  if (isCourierLine(segment)) return <QuietLine item={segment} />;
  switch (segment.kind) {
    case "tool":
      return <ToolCard segment={segment} />;
    case "file_change":
      return segment.request === undefined ? null : (
        <PermissionCard
          subject={{
            kind: "fileEdit",
            paths: segment.request.paths,
            operation: segment.operation,
          }}
          stamp={segment.request.stamp}
          worker={null}
        />
      );
    case "approval":
      if (segment.request !== undefined)
        return (
          <PermissionCard
            subject={{ kind: "tool", segment }}
            stamp={segment.request}
            worker={null}
          />
        );
      return segment.decision === null ? null : (
        <DecidedApproval segment={segment} decision={segment.decision} />
      );
    case "interview":
      return segment.status === "streaming" ? null : (
        <AnsweredInterview segment={segment} />
      );
    case "artifact_operation":
      return <ArtifactCard segment={segment} />;
    case "error":
      return <ErrorCard segment={segment} turn={turn} />;
    case "provider_notice":
      if (isUncheckedCommandNotice(segment.id))
        return <UncheckedCommand message={segment.message} />;
      return segment.id === turn.routingSettledNoticeId ? null : (
        <ProviderNotice segment={segment} />
      );
    case "setup-card":
      return <SetupCard model={segment.model} />;
    default:
      return null;
  }
});

// Kept in the reference's order: a call can carry more than one of these.
function ToolCard({ segment }: { segment: ToolSegment }) {
  const { request, startedAt } = segment;
  if (segment.sandboxSetupProposal !== undefined)
    return <SetupProposalCard stamp={segment.sandboxSetupProposal} />;
  if (request?.secret)
    return (
      <SecretCard stamp={request} secret={request.secret} askedAt={startedAt} />
    );
  if (request !== undefined)
    return <QuestionCard stamp={request} askedAt={startedAt} />;
  if (segment.deferredTriggerProposal !== undefined)
    return (
      <DeferredTriggerCard
        blockId={segment.id}
        proposal={segment.deferredTriggerProposal}
        askedAt={startedAt}
      />
    );
  if (segment.triggerProposal !== undefined)
    return (
      <TriggerCard
        blockId={segment.id}
        proposal={segment.triggerProposal}
        askedAt={startedAt}
      />
    );
  if (segment.connectorProposal !== undefined)
    return (
      <ConnectorCard
        blockId={segment.id}
        proposal={segment.connectorProposal}
        askedAt={startedAt}
      />
    );
  const previewed = dashboardPreviewRequestId(segment);
  if (previewed !== null)
    return <DashboardCard requestId={previewed} askedAt={startedAt} />;
  if (segment.feedbackDraft)
    return (
      <FeedbackCard
        blockId={segment.id}
        stamp={segment.feedbackDraft}
        askedAt={startedAt}
      />
    );
  return segment.artifact ? <VisualRow visual={segment.artifact} /> : null;
}
