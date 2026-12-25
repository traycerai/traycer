import { inlineMessageFor } from "@/stores/chats/hidden-transcript-notices";
import type { MessageSegment, ToolSegment } from "@/stores/composer/chat-store";
import { autoJudgeUnattendedDenialText } from "@/components/chat/segments/auto-judge-unattended-denial-display";
import { transcriptErrorText } from "@/components/chat/segments/error-row-words";
import { proposalFindText } from "@/components/chat/segments/proposal-card-text";
import {
  decidedApprovalCall,
  permissionCardFindTexts,
  secretCardFindTexts,
} from "@/components/chat/segments/request-card-text";
import { settledFieldValue } from "@/components/chat/segments/request-question-values";
import { answeredQuestionFindTexts } from "@/components/courier/courier-answered-question";

/** The words a card or a quiet line shows, a text for each part of it. */
export function cardTexts(segment: MessageSegment): readonly string[] {
  switch (segment.kind) {
    case "tool":
      return toolTexts(segment);
    case "file_change": {
      if (segment.request === undefined) return [];
      const { paths, stamp } = segment.request;
      return textsOf(
        permissionCardFindTexts(
          stamp.requestId,
          { kind: "fileEdit", paths, operation: segment.operation },
          stamp.settlement,
        ),
      );
    }
    case "approval":
      return segment.request === undefined
        ? [decidedApprovalCall(segment), segment.decision?.reason ?? ""]
        : textsOf(
            permissionCardFindTexts(
              segment.request.requestId,
              { kind: "tool", segment },
              segment.request.settlement,
            ),
          );
    case "interview":
      return segment.status === "streaming"
        ? []
        : textsOf(answeredQuestionFindTexts(segment));
    case "artifact_operation":
      return [segment.title ?? ""];
    case "error":
      return [transcriptErrorText(segment)];
    case "provider_notice":
      return [
        segment.title,
        segment.presentation === "retry"
          ? ""
          : (inlineMessageFor(segment.noticeKind, segment.message ?? null) ??
            ""),
      ];
    case "forked-chat-link":
      return [`Forked from ${segment.sourceChatTitle}`];
    case "auto-judge-unattended-denial":
      return [
        autoJudgeUnattendedDenialText({
          rule: segment.rule,
          reason: segment.reason,
        }),
      ];
    default:
      return [];
  }
}

function toolTexts(segment: ToolSegment): readonly string[] {
  if (segment.request === undefined)
    return [proposalFindText(segment, true) ?? ""];
  const { requestId, secret, input, settlement } = segment.request;
  if (secret !== null) return textsOf(secretCardFindTexts(requestId, secret));
  if (input === null) return [];
  return [
    input.title ?? "",
    ...input.fields.flatMap((field) => [
      field.label,
      field.details ?? "",
      ...field.options.flatMap(({ label, description }) => [
        label,
        description ?? "",
      ]),
      settlement === null
        ? ""
        : (settledFieldValue(settlement, field)?.text ?? ""),
      field.pick?.text ?? "",
    ]),
  ];
}

function textsOf(units: readonly { readonly text: string }[]) {
  return units.map(({ text }) => text);
}
