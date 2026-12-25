import { isCourierLine } from "@/components/courier/courier-lines";
import type { MessageSegment, ToolSegment } from "@/stores/composer/chat-store";
import { dashboardPreviewRequestId } from "@traycer/protocol/persistence/chat-transcript/dashboard-preview-call";
import {
  personMessageOf,
  personReactionOf,
} from "@traycer/protocol/persistence/chat-transcript/person-message";

/**
 * Which renderer draws a segment.
 *
 * - `text`: a reply bubble or the agent's own prose (Transcript + Markdown)
 * - `card`: something the person answers, opens or must know (segments/cards)
 * - `work`: what the agent did (segments/work)
 * - `notice`: where the chat came from, and other single quiet lines
 *   (segments/Notices)
 */
export type SegmentOwner = "text" | "card" | "work" | "notice" | "none";

export function segmentOwner(segment: MessageSegment): SegmentOwner {
  if (isCourierLine(segment)) return "card";
  switch (segment.kind) {
    case "text":
      return segment.browserSession === undefined ? "text" : "work";
    case "interview":
    case "approval":
    case "artifact_operation":
    case "error":
    case "provider_notice":
    case "setup-card":
      return "card";
    case "tool":
      return toolOwner(segment);
    case "file_change":
      return segment.request === undefined ? "work" : "card";
    case "reasoning":
    case "command":
    case "subagent":
    case "file_change_group":
    case "todo":
    case "plan":
    case "compaction":
    case "autonomous_resume":
      return "work";
    case "forked-chat-link":
    case "imported-chat-marker":
    case "auto-judge-unattended-denial":
      return "notice";
    case "auto-judge-notice":
      return "none";
  }
}

function toolOwner(segment: ToolSegment): SegmentOwner {
  if (
    segment.sandboxSetupProposal !== undefined ||
    segment.request !== undefined ||
    segment.connectorProposal !== undefined ||
    segment.triggerProposal !== undefined ||
    segment.deferredTriggerProposal !== undefined ||
    segment.feedbackDraft !== null ||
    segment.artifact !== null ||
    dashboardPreviewRequestId(segment) !== null
  )
    return "card";
  if (personReactionOf(segment) !== null) return "notice";
  const message = personMessageOf(segment);
  return message !== null && message.reached ? "text" : "work";
}
