import {
  approvalCardText,
  askedPost,
  nameIsWholeInput,
  type ApprovalCardText,
  type AskedPost,
} from "@traycer/protocol/host/agent/gui/approval-text";
import { approvalDisplay } from "@traycer/protocol/host/agent/gui/agent-runtime-accumulator";
import { bareToolName } from "@traycer/protocol/host/agent/gui/activity-step-label";
import type { ChatRequest } from "@traycer/protocol/host/agent/gui/subscribe";
import { toolHeaderLine } from "@traycer/protocol/host/agent/gui/tool-input-summary";
import type {
  ChatRequestSecret,
  ChatRequestSettlement,
  ToolInputDetail,
} from "@traycer/protocol/persistence/epic/content-blocks";
import type {
  ChatRequestChange,
  ChatRequestListening,
} from "@traycer/protocol/persistence/epic/outside-conversation";
import {
  heardPlace,
  postsIn24h,
} from "@/components/chat/external-sender-label";
import { levelLabel } from "@/components/task-bots/bot-channels/listening/listening-words";
import { displayTitle } from "@/lib/display-title";
import { searchableLine } from "@/lib/find-engine/searchable-text";
import type { ApprovalSegment } from "@/stores/composer/chat-store";

/**
 * What a permission is for, as the transcript records it: a tool call, at its
 * approval block, or a file edit, at its stamped `file_change` row with the
 * paths of the rows folded into it, or more to hear in a place outside. A
 * child's request in its parent's chat has no block and passes the live card's.
 */
export type PermissionSubject =
  | { readonly kind: "tool"; readonly segment: ApprovalSegment }
  | {
      readonly kind: "fileEdit";
      readonly paths: ReadonlyArray<string>;
      readonly operation: string;
    }
  | { readonly kind: "listening"; readonly listening: ChatRequestListening };

type PermissionPayload = Extract<
  ChatRequest,
  { kind: "permission" }
>["payload"];

/** The same subject for a permission whose approval is carried by the stream. */
export function permissionApprovalSubject(
  approval: PermissionPayload["approval"],
  blockId: string,
): PermissionSubject {
  if (approval.kind === "fileEdit") {
    return {
      kind: "fileEdit",
      paths: approval.card.paths,
      operation: approval.card.operation,
    };
  }
  const { toolName, description, input } = approval.card;
  return {
    kind: "tool",
    segment: {
      id: blockId,
      kind: "approval",
      toolName,
      ...approvalDisplay(toolName, description, input),
      decision: null,
    },
  };
}

/** What the card at an approval block is for: its call, or more to hear. */
export function approvalSubject(segment: ApprovalSegment): PermissionSubject {
  const listening = segment.request?.listening;
  return listening === undefined
    ? { kind: "tool", segment }
    : { kind: "listening", listening };
}

/**
 * What a request to hear more asks for, "#sentry-alerts: Everything". A
 * Telegram group has no mark that tells its name from other words.
 */
export function listeningAsk(listening: ChatRequestListening): string {
  const { provider, place, thread, threadTitle, level } = listening;
  const heard = heardPlace({ ...place, thread, threadTitle }, provider);
  return provider === "telegram" && level === "everything"
    ? `Hear all messages in ${heard}`
    : `${heard}: ${levelLabel(provider, { thread }, level)}`;
}

/** What heads the card: the service, for more to hear in Telegram. */
export function permissionKind(
  subject: PermissionSubject,
): "Permission" | "Telegram" {
  return subject.kind === "listening" &&
    subject.listening.provider === "telegram"
    ? "Telegram"
    : "Permission";
}

/** How much would come, and to whom: "214 posts in 24 h, to Sentry triage", or "". */
export function listeningVolume(listening: ChatRequestListening): string {
  const { posts, receiver } = listening;
  return [
    posts === null ? "" : postsIn24h(posts),
    receiver === null ? "" : `to ${displayTitle(receiver.name, "agent")}`,
  ]
    .filter((part) => part.length > 0)
    .join(", ");
}

/**
 * What a call's card says of it. `call` names a tool and its input; a shell
 * call, or one named by its whole input, shows the `command` alone; one with
 * no name has only its `description`, if any. A bot's `post` is asked in its
 * host's own words.
 */
export type ToolPermissionText =
  | {
      readonly kind: "command";
      readonly command: string;
      readonly isShellCall: boolean;
    }
  | { readonly kind: "description"; readonly description: string | null }
  | {
      readonly kind: "post";
      readonly post: AskedPost;
      readonly input: ToolInputDetail | null;
    }
  | {
      readonly kind: "call";
      readonly name: string;
      readonly input: ApprovalCardText;
    };

/** `liveToolName` names a call whose block does not, while its request is open. */
export function toolPermissionText(
  segment: ApprovalSegment,
  liveToolName: string | null,
): ToolPermissionText {
  if (segment.inputDetail?.kind === "command") {
    const { command } = segment.inputDetail;
    return { kind: "command", command, isShellCall: true };
  }
  const toolName = segment.toolName ?? liveToolName;
  if (toolName === null) {
    return { kind: "description", description: segment.description };
  }
  const post = askedPost(toolName, segment.description);
  if (post !== null) return { kind: "post", post, input: segment.inputDetail };
  if (nameIsWholeInput(toolName, segment.inputDetail)) {
    return { kind: "command", command: toolName, isShellCall: false };
  }
  return {
    kind: "call",
    name: bareToolName(toolName),
    input: approvalCardText(
      toolName,
      segment.inputSummary,
      segment.description ?? "",
      segment.inputDetail,
    ),
  };
}

/** The call a decided approval's line names. */
export function decidedApprovalCall(
  approval: Pick<
    ApprovalSegment,
    "toolName" | "description" | "inputSummary" | "inputDetail"
  >,
): string {
  const { description, inputDetail, inputSummary, toolName } = approval;
  return (
    askedPost(toolName, description)?.question ??
    toolHeaderLine(toolName, inputSummary, inputDetail) ??
    toolName ??
    description ??
    "Approval"
  );
}

/** Find's unit for the reason under a decided approval's line. */
export function approvalReasonFindUnitId(lineFindUnitId: string): string {
  return `${lineFindUnitId}:reason`;
}

/** What the person's answer to a permission names of the call. */
export function answeredCallSubject(
  call: Pick<
    ApprovalSegment,
    "toolName" | "description" | "inputSummary" | "inputDetail"
  >,
): string {
  return call.inputDetail?.kind === "command"
    ? call.inputDetail.command
    : (askedPost(call.toolName, call.description)?.question ??
        call.inputSummary ??
        call.toolName ??
        "Permission");
}

/** The person's words on a permission they denied. */
export function denialNote(
  settlement: ChatRequestSettlement | null,
): string | null {
  return settlement?.outcome === "denied" ? settlement.note : null;
}

/**
 * Find's units in a permission, change or secret card: what is asked for, what stands
 * under it, and the person's note. The card marks them and the projection
 * counts them, so what is counted is what can be lit; the card's fixed words
 * are in none.
 */
export function requestCardFindUnitId(
  requestId: string,
  part: "asked" | "details" | "note",
): string {
  return `request:${requestId}:${part}`;
}

interface FindUnitText {
  readonly unitId: string;
  readonly text: string;
}

export function permissionCardFindTexts(
  requestId: string,
  subject: PermissionSubject,
  settlement: ChatRequestSettlement | null,
): ReadonlyArray<FindUnitText> {
  const { asked, details } = permissionCardWords(subject);
  return [
    { unitId: requestCardFindUnitId(requestId, "asked"), text: asked },
    { unitId: requestCardFindUnitId(requestId, "details"), text: details },
    {
      unitId: requestCardFindUnitId(requestId, "note"),
      text: searchableLine(denialNote(settlement) ?? ""),
    },
  ];
}

/** A Jira change carries the standing offer. Only the approval has the full post. */
export function changePost(
  change: ChatRequestChange,
  subject: PermissionSubject,
): Extract<ToolPermissionText, { kind: "post" }> | null {
  if (change.provider !== "jira" || subject.kind !== "tool") return null;
  const text = toolPermissionText(subject.segment, null);
  return text.kind === "post" && text.post.sends !== null ? text : null;
}

/** The question before a change in a service, as its card draws it. */
export function changeCardFindTexts(
  requestId: string,
  change: ChatRequestChange,
  subject: PermissionSubject,
): ReadonlyArray<FindUnitText> {
  return [
    {
      unitId: requestCardFindUnitId(requestId, "asked"),
      text: change.question,
    },
    {
      unitId: requestCardFindUnitId(requestId, "details"),
      text: changePost(change, subject)?.post.sends ?? change.subject,
    },
  ];
}

function permissionCardWords(subject: PermissionSubject): {
  readonly asked: string;
  readonly details: string;
} {
  if (subject.kind === "fileEdit") {
    return { asked: "", details: subject.paths.join("\n") };
  }
  if (subject.kind === "listening") {
    return { asked: listeningAsk(subject.listening), details: "" };
  }
  const text = toolPermissionText(subject.segment, null);
  switch (text.kind) {
    case "command":
      return { asked: text.command, details: "" };
    case "description":
      return { asked: searchableLine(text.description ?? ""), details: "" };
    case "post":
      return { asked: text.post.question, details: text.post.sends ?? "" };
    case "call":
      return {
        asked: text.name,
        details: [text.input.inputSummary, text.input.headline].join("\n"),
      };
  }
}

export function secretCardFindTexts(
  requestId: string,
  secret: ChatRequestSecret,
): ReadonlyArray<FindUnitText> {
  return [
    { unitId: requestCardFindUnitId(requestId, "asked"), text: secret.name },
    {
      unitId: requestCardFindUnitId(requestId, "details"),
      text: searchableLine(secret.reason),
    },
  ];
}
