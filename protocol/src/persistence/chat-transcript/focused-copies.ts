import {
  savedPlaceName,
  savedWriterName,
} from "@traycer/protocol/environment/connector-provider-labels";
import type {
  ConnectorProposalStamp,
  TriggerProposalStamp,
  DeferredTriggerProposalStamp,
} from "@traycer/protocol/persistence/epic/connector-proposal";
import {
  decodedLocalImageSource,
  findAssistantImageResolution,
} from "@traycer/protocol/persistence/chat-transcript/image-resolution";
import { extractMarkdownImageSources } from "@traycer/protocol/persistence/chat-transcript/markdown-image-sources";
import { shellStillRuns } from "@traycer/protocol/persistence/chat-transcript/focused-outside";
import type {
  WebhookRequestDrawing,
  WebhookStamp,
} from "@traycer/protocol/environment/connector-webhooks";
import { TRAYCER_SYSTEM_SENDER_AGENT_ID } from "@traycer/protocol/host/agent/system-sender";
import {
  drawsRequestCard,
  focusedSandboxCard,
  isRequestAnswerMessageId,
} from "@traycer/protocol/persistence/chat-transcript/bots-view";
import {
  dashboardPreviewCallCopy,
  dashboardPreviewCall,
} from "@traycer/protocol/persistence/chat-transcript/dashboard-preview-call";
import type { ArtifactObjectRef } from "@traycer/protocol/persistence/epic/artifacts";
import { queuedPreparationFailureFromEventMetadata } from "@traycer/protocol/persistence/epic/chat-events";
import type {
  AnswersEvent,
  ChatRequestChange,
  ChatRequestListening,
  ConnectorLine,
  ConnectorPostStamp,
  ConnectorReceiver,
  ExternalMessageEvent,
  ExternalMessageNote,
  ExternalMessagePlace,
  OutsidePlace,
  OutsidePostCount,
  PastEvent,
  WaitedEvent,
} from "@traycer/protocol/persistence/epic/outside-conversation";
import type {
  AgentFailure,
  AgentMessageDelivery,
  AgentMessageReceipt,
  AgentMessageSend,
  ApprovalDecision,
  ChatRequestFieldValue,
  ChatRequestInput,
  ChatRequestSecret,
  ChatRequestSettlement,
  ChatRequestStamp,
  ExternalReplyStamp,
  InterviewAnswer,
  InterviewQuestion,
  InterviewQuestionOption,
  InterviewSelectionEvidence,
  ProviderNoticeReceipt,
  ProviderNoticeReceiptStep,
  ToolCallArtifactStamp,
  ToolCallPersonReaction,
  ToolCallQuotedPersonMessage,
  ToolCallSandboxCreated,
  ToolCallSandboxSetupProposalStamp,
  ToolCallSkillChange,
  ToolInputDetail,
} from "@traycer/protocol/persistence/epic/content-blocks";
import type {
  OpenChatEvent,
  OpenContentBlock,
  OpenMessage,
} from "@traycer/protocol/persistence/epic/open-harness-records";
import {
  approvalCardText,
  askedPost,
  nameIsWholeInput,
} from "@traycer/protocol/host/agent/gui/approval-text";
import { courierAsksSimply } from "@traycer/protocol/host/agent/gui/courier-question-shape";
import {
  leafOf,
  relativeTo,
} from "@traycer/protocol/host/agent/gui/path-display";
import { deriveInterviewReviewModel } from "@traycer/protocol/host/agent/gui/interview-review-model";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import { notificationAnchorRowSource } from "@traycer/protocol/persistence/chat-transcript/row-order";
import { markdownArtifactKindSchema } from "@traycer/protocol/common/registry";
import { presentationForUntypedCode } from "@traycer/protocol/host/agent/gui/agent-failure-presentation";
import { ENV_CREDENTIAL_AUTH_ERROR_CODE } from "@traycer/protocol/host/agent/gui/agent-runtime";
import { artifactDiffRenderable } from "@traycer/protocol/host/agent/gui/artifact-diff-renderable";
import { sandboxRefusalCopyFor } from "@traycer/protocol/host/agent/gui/sandbox-refusal-copy";
import { uncheckedCommandOf } from "@traycer/protocol/host/agent/gui/unchecked-command";
import { utf8ByteLength } from "@traycer/protocol/utils/text/utf8";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { TokenUsage } from "@traycer/protocol/persistence/epic/foundation";
import {
  richTextCopy,
  textLeftOut,
} from "@traycer/protocol/persistence/chat-transcript/focused-rich-text";
import {
  personMessageOf,
  personReactionOf,
} from "@traycer/protocol/persistence/chat-transcript/person-message";

/**
 * # What of a record may reach the focused view
 *
 * The focused view is sent only what it shows. Every record it is sent is a
 * copy built here, field by field, by the kind of card the record draws.
 *
 * A copy is built from nothing. Every value that leaves is named, rebuilt
 * and guarded at every nesting level: each literal, nested ones included
 * (a request's fields and their values, a question's options, a notice's
 * receipt, a manifest's entries), is typed {@link Every}, so a field added to
 * any of those schemas (an optional one too) fails to compile until it is
 * given a decision here. Passing any object of the stored record by
 * reference is a defect: it would carry a field no one decided on.
 *
 * A copy is a payload: what one record shows. It does not by itself lay out
 * a turn. Which records are sent, how they nest and which nested calls are
 * lifted out of their cards is decided where a turn's body is assembled,
 * which is tested with these copies as its input.
 *
 * What each card reads is listed in `notes`: the focused feed's field
 * inventory. A field a person can open on that card is kept, even when it
 * holds the agent's words (a decided approval's input, an error's message, an
 * unchecked command's text): the focused view shows them on purpose.
 */

/** Every key of `T`, its optional ones included, with its own value type. */
type Every<T> = { readonly [K in keyof Required<T>]: T[K] };

type UserRecord = Extract<OpenMessage, { readonly role: "user" }>;

type AssistantRecord = Extract<OpenMessage, { readonly role: "assistant" }>;

type ArtifactOperationBlock = Extract<
  OpenContentBlock,
  { readonly type: "artifact_operation" }
>;

type TextNotice = NonNullable<TextBlock["providerNotice"]>;

type TextBlock = Extract<OpenContentBlock, { readonly type: "text" }>;

type ErrorBlock = Extract<OpenContentBlock, { readonly type: "error" }>;

type InterviewBlock = Extract<OpenContentBlock, { readonly type: "interview" }>;

type FileChangeBlock = Extract<
  OpenContentBlock,
  { readonly type: "file_change" }
>;

type ApprovalBlock = Extract<OpenContentBlock, { readonly type: "approval" }>;

type ToolCallBlock = Extract<OpenContentBlock, { readonly type: "tool_call" }>;

/** The encoded size of a value as the focused view is sent it, in UTF-8 bytes. */
export function focusedEncodedBytes(value: unknown): number {
  return utf8ByteLength(JSON.stringify(value));
}

// ---------------------------------------------------------------------------
// Tool calls
// ---------------------------------------------------------------------------

/**
 * The name a tool call's copy carries: the bots view draws no tool's name. Only
 * a dashboard preview keeps its tool's, by which its card is known.
 */
const NEUTRAL_TOOL_NAME = "tool";

/**
 * Tool names the app reads, kept as they are: an image generation is never
 * nested in a card (`isSubagentChildSegment`), and a settling of what waited
 * on a skill is no change of its own, which its stamp does not say.
 */
const STRUCTURAL_TOOL_NAMES = new Set([
  "image_generation",
  "traycer_finish_skill_review",
  // What older chats, and computers from before the new name, call the same.
  "traycer_reconcile_skill",
]);

/**
 * A tool call with nothing of the call but its identity, status and timing:
 * a neutral name, and every input, output and stamp neutral. The base of
 * every tool call copy, and the stand-in for a call the view reads nothing
 * of.
 */
export function neutralToolCallCopy(
  block: Pick<
    ToolCallBlock,
    | "blockId"
    | "status"
    | "timestamp"
    | "parentBlockId"
    | "toolName"
    | "startedAt"
    | "endedAt"
    | "stopped"
  >,
): ToolCallBlock {
  const copy: Every<ToolCallBlock> = {
    blockId: block.blockId,
    status: block.status,
    timestamp: block.timestamp,
    parentBlockId: block.parentBlockId,
    type: "tool_call",
    toolName: STRUCTURAL_TOOL_NAMES.has(block.toolName)
      ? block.toolName
      : NEUTRAL_TOOL_NAME,
    inputSummary: null,
    inputDetail: null,
    taskTodoItems: null,
    error: null,
    agentMessageSend: null,
    agentMessageReceipt: null,
    agentMessageDelivery: null,
    botSendReceipt: null,
    managedCommand: null,
    progress: null,
    backgroundOutput: null,
    startedAt: block.startedAt,
    endedAt: block.endedAt,
    backgroundTask: null,
    stopped: block.stopped,
    imageResults: [],
    artifact: null,
    mcpApp: null,
    feedbackDraft: null,
    feedbackDraftOrigin: undefined,
    sandboxSetupProposal: undefined,
    sandbox: null,
    quotedPersonMessage: undefined,
    personReaction: undefined,
    request: null,
    externalReply: undefined,
    connectorProposal: undefined,
    triggerProposal: undefined,
    deferredTriggerProposal: undefined,
    webhook: undefined,
    nextSteps: undefined,
    reading: undefined,
    skillChange: undefined,
    connectorPost: undefined,
    connectorLine: undefined,
    answersEvent: undefined,
  };
  return copy;
}

/**
 * The one card a tool call draws in the bots view (`projectToolSegment`'s
 * precedence): a request with a form or a secret, else a send to the person
 * (drawn when it completed without error, a failed one drawn as nothing),
 * else a skill change, webhook card, trigger proposal, connector proposal,
 * sandbox setup proposal, created sandbox, artifact or dashboard preview;
 * `null` for a call that draws no card.
 */
type ToolCallPayload =
  | "request"
  | "send"
  | "failedSend"
  | "webhook"
  | "trigger"
  | "connector"
  | "sandboxSetup"
  | "sandbox"
  | "artifact"
  | "dashboardPreview"
  | "skill"
  | null;

function toolCallPayload(block: ToolCallBlock): ToolCallPayload {
  if (drawsRequestCard(block)) return "request";
  const message = personMessageOf(block);
  if (message !== null) return message.reached ? "send" : "failedSend";
  if (block.skillChange !== undefined) return "skill";
  if ((block.agentMessageSend ?? null) === null) {
    if (block.webhook !== undefined) return "webhook";
    if (
      block.triggerProposal !== undefined ||
      block.deferredTriggerProposal !== undefined
    )
      return "trigger";
    if (block.connectorProposal !== undefined) return "connector";
    const card = focusedSandboxCard(block);
    if (card !== null) return card;
  }
  if ((block.artifact ?? null) !== null) return "artifact";
  return (block.agentMessageSend ?? null) === null &&
    dashboardPreviewCall(block) !== null
    ? "dashboardPreview"
    : null;
}

/**
 * A tool call as the focused view is sent it, read from the call alone: the
 * one card it draws (`toolCallPayload`), and the marks the bots view reads
 * of any call beside it:
 *
 * - a request: the request card's stamp, not the call's own input;
 * - a send that reached the person: its text, the message it quotes and the
 *   next steps it offers, never the reply routing (`responseId`,
 *   `expectReply`). A send to the person that did not reach them keeps only
 *   that it was one and that it failed, so the call still draws nothing;
 * - a send to another agent, unless the call draws a request: who it went to,
 *   its receipt, its delivery state and whether it failed, which is what its
 *   line reads while that agent is one of the task's bots. Never what it
 *   said, how to answer it or which computer it went to;
 * - a proposal: the service and dismissal, plus the trigger's visible
 *   scope, event and filters and the scope and account keys Allow rechecks.
 *   The agent's reason appears on neither card;
 * - a webhook card: its stamp, all of which the card draws;
 * - a setup proposal: its version, environment and repository labels;
 * - a created sandbox: lookup ids and the name and shape shown when there
 *   is no live row. State, access and actions come from live reads;
 * - an artifact: the artifact card's stamp;
 * - a skill change: the skill change card's stamp;
 * - a dashboard preview: the request it answers, which the card reads live;
 * - beside any of them, the bot's reaction (the mark and the message it is
 *   on), the message it posted into a service, its quiet line, and the
 *   outside message it answers.
 *
 * A stamp a call carries but does not draw is not sent, so nothing hides
 * under the card the app draws: a displaced send to the person leaves an
 * empty send, and a displaced artifact or skill change an empty stamp, the
 * markers the app's nesting reads to lift a nested call out of its card.
 */
export function toolCallCopy(block: ToolCallBlock): ToolCallBlock {
  const payload = toolCallPayload(block);
  const request = block.request ?? null;
  const message = personMessageOf(block);
  const exchange =
    message === null && payload !== "request"
      ? (block.agentMessageSend ?? null)
      : null;
  const receipt = block.agentMessageReceipt ?? null;
  const delivery = block.agentMessageDelivery ?? null;
  const artifact = block.artifact ?? null;
  const skillChange = block.skillChange;
  const reaction = personReactionOf(block);
  const previewed =
    payload === "dashboardPreview" ? dashboardPreviewCall(block) : null;
  return {
    ...neutralToolCallCopy(block),
    ...(previewed === null ? {} : dashboardPreviewCallCopy(previewed)),
    error:
      (payload === "failedSend" || exchange !== null) && block.error !== null
        ? SEND_FAILED
        : null,
    agentMessageSend:
      message === null
        ? exchange === null
          ? null
          : sendCopy(exchange.receiverAgentId, "")
        : sendCopy(
            COURIER_PERSON_RECIPIENT,
            payload === "send" ? message.text : "",
          ),
    agentMessageReceipt:
      exchange === null || receipt === null ? null : agentReceiptCopy(receipt),
    agentMessageDelivery:
      exchange === null || delivery === null
        ? null
        : agentDeliveryCopy(delivery),
    quotedPersonMessage:
      payload === "send" && message?.quote !== undefined
        ? quotedMessageCopy(message.quote)
        : undefined,
    externalReply:
      payload === "send" && message?.externalReply !== undefined
        ? externalReplyCopy(message.externalReply)
        : undefined,
    reading: payload === "send" ? block.reading : undefined,
    nextSteps:
      payload === "send" && message?.nextSteps !== undefined
        ? [...message.nextSteps]
        : undefined,
    request:
      payload === "request" && request !== null
        ? requestStampCopy(request)
        : null,
    deferredTriggerProposal:
      payload === "trigger" &&
      block.triggerProposal === undefined &&
      block.deferredTriggerProposal !== undefined
        ? deferredTriggerProposalCopy(block.deferredTriggerProposal)
        : undefined,
    triggerProposal:
      payload === "trigger" && block.triggerProposal !== undefined
        ? triggerProposalCopy(block.triggerProposal)
        : undefined,
    webhook:
      payload === "webhook" && block.webhook !== undefined
        ? webhookStampCopy(block.webhook)
        : undefined,
    connectorProposal:
      payload === "connector" && block.connectorProposal !== undefined
        ? connectorProposalCopy(block.connectorProposal)
        : undefined,
    sandboxSetupProposal:
      payload === "sandboxSetup" && block.sandboxSetupProposal !== undefined
        ? sandboxSetupCopy(block.sandboxSetupProposal)
        : undefined,
    sandbox:
      payload === "sandbox" && block.sandbox !== null
        ? sandboxCreatedCopy(block.sandbox)
        : null,
    artifact:
      artifact === null
        ? null
        : payload === "artifact"
          ? artifactStampCopy(artifact)
          : artifactMarker(),
    skillChange:
      skillChange === undefined
        ? undefined
        : payload === "skill"
          ? skillChangeCopy(skillChange)
          : skillChangeMarker(),
    personReaction: reaction === null ? undefined : reactionCopy(reaction),
    connectorPost:
      block.connectorPost === undefined
        ? undefined
        : connectorPostCopy(block.connectorPost),
    connectorLine:
      block.connectorLine === undefined
        ? undefined
        : connectorLineCopy(block.connectorLine),
    answersEvent: answersEventCopy(block.answersEvent),
  };
}

/** The copies below are of what a chat says about a conversation outside Traycer. */
function outsidePlaceCopy(place: OutsidePlace): Every<OutsidePlace> {
  return {
    id: place.id,
    name: place.name,
    kind: place.kind,
    threadKey: place.threadKey,
  };
}

function receiverCopy(
  receiver: ConnectorReceiver | null,
): Every<ConnectorReceiver> | null {
  return receiver === null
    ? null
    : { chatId: receiver.chatId, name: receiver.name };
}

function answersEventCopy(
  answers: AnswersEvent | undefined,
): Every<AnswersEvent> | undefined {
  return answers === undefined ? undefined : { messageId: answers.messageId };
}

function connectorPostCopy(
  post: ConnectorPostStamp,
): Every<ConnectorPostStamp> {
  return {
    sendId: post.sendId,
    provider: post.provider,
    place: outsidePlaceCopy(post.place),
    thread: post.thread,
    threadReference: post.threadReference,
    status: post.status,
    cause: post.cause,
    reason: post.reason,
    text: post.text,
    files: [...post.files],
    url: post.url,
    dismissed: post.dismissed,
  };
}

type LineOf<K extends ConnectorLine["kind"]> = Every<
  Extract<ConnectorLine, { readonly kind: K }>
>;

function connectorLineCopy(line: ConnectorLine): ConnectorLine {
  switch (line.kind) {
    case "watching": {
      const copy: LineOf<"watching"> = {
        kind: "watching",
        provider: line.provider,
        bindingId: line.bindingId,
        line: line.line,
        originRef: line.originRef,
      };
      return copy;
    }
    case "receiver": {
      const copy: LineOf<"receiver"> = {
        kind: "receiver",
        provider: line.provider,
        receiver: receiverCopy(line.receiver),
        gets: Array.isArray(line.gets) ? [...line.gets] : line.gets,
      };
      return copy;
    }
    case "changed": {
      const copy: LineOf<"changed"> = {
        kind: "changed",
        provider: line.provider,
        outcome: line.outcome,
        line: line.line,
        url: line.url,
        always: line.always,
      };
      return copy;
    }
    case "place": {
      const copy: LineOf<"place"> = {
        kind: "place",
        provider: line.provider,
        place: outsidePlaceCopy(line.place),
        thread: line.thread,
        threadTitle: line.threadTitle,
        level: line.level,
        receiver: receiverCopy(line.receiver),
      };
      return copy;
    }
    case "recent": {
      const copy: LineOf<"recent"> = {
        kind: "recent",
        provider: line.provider,
        events: line.events.map(pastEventCopy),
      };
      return copy;
    }
    case "waited": {
      const copy: LineOf<"waited"> = {
        kind: "waited",
        provider: line.provider,
        events: line.events.map(waitedEventCopy),
      };
      return copy;
    }
  }
}

function pastEventCopy(event: PastEvent): Every<PastEvent> {
  return {
    id: event.id,
    title: event.title,
    at: event.at,
    level: event.level,
    place: event.place,
    url: event.url,
  };
}

function waitedEventCopy(event: WaitedEvent): Every<WaitedEvent> {
  return {
    id: event.id,
    title: event.title,
    at: event.at,
    place: event.place,
    url: event.url,
    resolvedAt: event.resolvedAt,
  };
}

function requestChangeCopy(
  change: ChatRequestChange | undefined,
): Every<ChatRequestChange> | undefined {
  if (change === undefined) return undefined;
  const always: Every<NonNullable<ChatRequestChange["always"]>> | null =
    change.always === null
      ? null
      : { action: change.always.action, label: change.always.label };
  return {
    provider: change.provider,
    question: change.question,
    subject: change.subject,
    url: change.url,
    always,
    acceptsAlways: change.acceptsAlways,
  };
}

function requestListeningCopy(
  listening: ChatRequestListening | undefined,
): Every<ChatRequestListening> | undefined {
  if (listening === undefined) return undefined;
  const posts: Every<OutsidePostCount> | null =
    listening.posts === null
      ? null
      : { count: listening.posts.count, more: listening.posts.more };
  return {
    provider: listening.provider,
    place: outsidePlaceCopy(listening.place),
    thread: listening.thread,
    threadTitle: listening.threadTitle,
    level: listening.level,
    posts,
    receiver: receiverCopy(listening.receiver),
  };
}

function messagePlaceCopy(
  place: ExternalMessagePlace,
  sender: ExternalSender,
): Every<ExternalMessagePlace> {
  return {
    ...outsidePlaceCopy(place),
    name: savedPlaceName(sender, place),
    shared: place.shared,
    thread: place.thread,
    threadTitle: place.threadTitle,
    threadReference: place.threadReference,
    answerIn: place.answerIn,
    message: place.message,
    asked: place.asked,
    botsInARow: place.botsInARow,
    url: place.url,
  };
}

type NoteOf<K extends ExternalMessageNote["kind"]> = Every<
  Extract<ExternalMessageNote, { readonly kind: K }>
>;

function messageNoteCopy(note: ExternalMessageNote): ExternalMessageNote {
  switch (note.kind) {
    case "edited":
    case "deleted":
    case "added":
    case "removed":
    case "stopped":
    case "told": {
      const copy: NoteOf<typeof note.kind> = { kind: note.kind };
      return copy;
    }
    case "reaction": {
      const copy: NoteOf<"reaction"> = {
        kind: "reaction",
        emoji: note.emoji,
        removed: note.removed,
      };
      return copy;
    }
    case "press": {
      const copy: NoteOf<"press"> = { kind: "press", label: note.label };
      return copy;
    }
    case "level":
    case "given_back": {
      const copy: NoteOf<typeof note.kind> = {
        kind: note.kind,
        level: note.level,
      };
      return copy;
    }
    case "paused":
    case "missed": {
      const copy: NoteOf<typeof note.kind> = {
        kind: note.kind,
        from: note.from,
        to: note.to,
      };
      return copy;
    }
    case "events_ended": {
      const copy: NoteOf<"events_ended"> = {
        kind: "events_ended",
        reason: note.reason,
        at: note.at,
      };
      return copy;
    }
    case "account_changed": {
      const copy: NoteOf<"account_changed"> = {
        kind: "account_changed",
        from: note.from,
        to: note.to,
      };
      return copy;
    }
  }
}

type EventTrigger = ExternalMessageEvent["triggers"][number];
type EventBatch = NonNullable<ExternalMessageEvent["batch"]>;
type EventWait = NonNullable<ExternalMessageEvent["waited"]>;
type EventState = NonNullable<ExternalMessageEvent["state"]>;
type EventIncident = NonNullable<ExternalMessageEvent["incidents"]>[number];

function messageEventCopy(
  event: ExternalMessageEvent,
): Every<ExternalMessageEvent> {
  const batch: Every<EventBatch> | null =
    event.batch === null
      ? null
      : {
          count: event.batch.count,
          open: event.batch.open,
          firstAt: event.batch.firstAt,
          lastAt: event.batch.lastAt,
        };
  const waited: Every<EventWait> | undefined = event.waited && {
    computer: event.waited.computer,
    offAt: event.waited.offAt,
    onAt: event.waited.onAt,
  };
  const state: Every<EventState> | undefined = event.state && {
    resolved: event.state.resolved,
    at: event.state.at,
  };
  return {
    title: event.title,
    url: event.url,
    reference: event.reference,
    facts: [...event.facts],
    triggers: event.triggers.map(
      ({ bindingId, line }): Every<EventTrigger> => ({ bindingId, line }),
    ),
    batch,
    waited,
    state,
    incidents: event.incidents?.map((incident): Every<EventIncident> => ({
      id: incident.id,
      title: incident.title,
      at: incident.at,
      level: incident.level,
      place: incident.place,
      url: incident.url,
      reference: incident.reference,
      priority: incident.priority,
      state: { resolved: incident.state.resolved, at: incident.state.at },
    })),
  };
}

type SetupRepository =
  ToolCallSandboxSetupProposalStamp["repositories"][number];

function sandboxSetupCopy(
  stamp: ToolCallSandboxSetupProposalStamp,
): Every<ToolCallSandboxSetupProposalStamp> {
  return {
    environmentId: stamp.environmentId,
    versionId: stamp.versionId,
    repositories: stamp.repositories.map(
      ({ owner, repo }): Every<SetupRepository> => ({ owner, repo }),
    ),
  };
}

function sandboxCreatedCopy(
  stamp: ToolCallSandboxCreated,
): Every<ToolCallSandboxCreated> {
  return {
    sandboxId: stamp.sandboxId,
    hostId: stamp.hostId,
    name: stamp.name,
    os: stamp.os,
    cpus: stamp.cpus,
    memoryMb: stamp.memoryMb,
  };
}

function connectorProposalCopy(
  stamp: ConnectorProposalStamp,
): Every<ConnectorProposalStamp> {
  return {
    catalogueId: stamp.catalogueId,
    dismissed: stamp.dismissed,
    reason: NEUTRAL_ID,
    purpose: stamp.purpose,
    channel:
      stamp.channel === undefined ? undefined : channelCopy(stamp.channel),
    place: stamp.place === undefined ? undefined : placeCopy(stamp.place),
    repository:
      stamp.repository === undefined
        ? undefined
        : repositoryCopy(stamp.repository),
  };
}

type ProposedChannel = NonNullable<ConnectorProposalStamp["channel"]>;

function channelCopy(channel: ProposedChannel): Every<ProposedChannel> {
  return {
    state: channel.state,
    name: channel.name,
    url: channel.url,
    server:
      channel.server === undefined ? undefined : serverCopy(channel.server),
  };
}

type ProposedServer = NonNullable<ProposedChannel["server"]>;

function serverCopy(server: ProposedServer): Every<ProposedServer> {
  return { id: server.id, name: server.name };
}

type ProposedRepository = NonNullable<ConnectorProposalStamp["repository"]>;

function repositoryCopy(
  repository: ProposedRepository,
): Every<ProposedRepository> {
  return {
    state: repository.state,
    owner: repository.owner,
    name: repository.name,
  };
}

function webhookStampCopy(stamp: WebhookStamp): Every<WebhookStamp> {
  return {
    kind: stamp.kind,
    bindingId: stamp.bindingId,
    name: stamp.name,
    instruction: stamp.instruction,
    receiverChatId: stamp.receiverChatId,
    state: stamp.state,
    reason: stamp.reason,
    forkedWithoutAnswer: stamp.forkedWithoutAnswer,
  };
}

function webhookRequestCopy(
  request: WebhookRequestDrawing,
): Every<WebhookRequestDrawing> {
  return {
    bindingId: request.bindingId,
    name: request.name,
    title: request.title,
    fields: request.fields.map(
      ({ label, value }): Every<WebhookRequestDrawing["fields"][number]> => ({
        label,
        value,
      }),
    ),
    raw: request.raw,
    cut: request.cut,
    test: request.test,
  };
}

type ProposedPlace = NonNullable<ConnectorProposalStamp["place"]>;

function placeCopy(place: ProposedPlace): Every<ProposedPlace> {
  return { name: place.name, state: place.state };
}

type InstallSnapshot = TriggerProposalStamp["installSnapshot"];

function installSnapshotCopy(snapshot: InstallSnapshot): InstallSnapshot {
  if (snapshot.state === "connected") {
    const connected: Every<Extract<InstallSnapshot, { state: "connected" }>> = {
      state: "connected",
      installKeys: [...snapshot.installKeys],
    };
    return connected;
  }
  const disconnected: Every<
    Extract<InstallSnapshot, { state: "disconnected" }>
  > = {
    state: "disconnected",
  };
  return disconnected;
}

function triggerRuleCopy(
  stamp: DeferredTriggerProposalStamp | TriggerProposalStamp,
): Every<Omit<DeferredTriggerProposalStamp, "state">> {
  return {
    catalogueId: stamp.catalogueId,
    reason: NEUTRAL_ID,
    scopeKey: stamp.scopeKey,
    eventKind: stamp.eventKind,
    filters: Object.fromEntries(
      Object.entries(stamp.filters).map(([key, value]) => [
        key,
        Array.isArray(value) ? [...value] : value,
      ]),
    ),
  };
}

function deferredTriggerProposalCopy(
  stamp: DeferredTriggerProposalStamp,
): Every<DeferredTriggerProposalStamp> {
  return { ...triggerRuleCopy(stamp), state: stamp.state };
}

function triggerProposalCopy(
  stamp: TriggerProposalStamp,
): Every<TriggerProposalStamp> {
  return {
    ...triggerRuleCopy(stamp),
    dismissed: stamp.dismissed,
    scopeLabel: stamp.scopeLabel,
    instruction: stamp.instruction,
    installSnapshot: installSnapshotCopy(stamp.installSnapshot),
    to:
      stamp.to === undefined || stamp.to === "bot"
        ? stamp.to
        : (receiverCopy(stamp.to) ?? undefined),
    heldBecause: stamp.heldBecause,
    replaces: stamp.replaces,
    replaced: stamp.replaced && {
      scopeKey: stamp.replaced.scopeKey,
      triggers: stamp.replaced.triggers.map(({ kind, parameters }) => ({
        kind,
        parameters: structuredClone(parameters),
      })),
    },
  };
}

/**
 * What a displaced artifact stamp leaves: that the call carried one, and
 * nothing of it. The app's nesting reads only that a nested call carries an
 * artifact, a skill change or a send to lift it out of its card; the card it
 * draws is still the one the copy carries.
 */
function artifactMarker(): ToolCallArtifactStamp {
  const manifest: Every<ArtifactManifest> = { files: {}, capturedAt: 0 };
  const copy: Every<ToolCallArtifactStamp> = {
    artifactId: NEUTRAL_ID,
    title: "",
    manifest,
    originChatId: NEUTRAL_ID,
  };
  return copy;
}

/** What a displaced skill change leaves, as {@link artifactMarker} does. */
function skillChangeMarker(): ToolCallSkillChange {
  const copy: Every<ToolCallSkillChange> = {
    operation: "update",
    environmentId: NEUTRAL_ID,
    skillId: NEUTRAL_ID,
    version: NEUTRAL_ID,
    name: NEUTRAL_ID,
    waiting: false,
  };
  return copy;
}

/** The skill change card's stamp: the change, and where to read the skill. */
function skillChangeCopy(stamp: ToolCallSkillChange): ToolCallSkillChange {
  const copy: Every<ToolCallSkillChange> = {
    operation: stamp.operation,
    environmentId: stamp.environmentId,
    skillId: stamp.skillId,
    version: stamp.version,
    name: stamp.name,
    waiting: stamp.waiting,
  };
  return copy;
}

/** A neutral value for an id a copy must carry but the app does not read. */
const NEUTRAL_ID = "-";

/** The error a failed send carries in its copy. */
const SEND_FAILED = "The message was not sent.";

/** A send to `receiverAgentId` with `message`, and no reply routing. */
function sendCopy(receiverAgentId: string, message: string): AgentMessageSend {
  const copy: Every<AgentMessageSend> = {
    receiverAgentId,
    message,
    responseId: null,
    expectReply: false,
  };
  return copy;
}

/**
 * A call that keeps a turn open for a request (`focused-outside`): still
 * running, its shell still running, or a message it sent.
 */
export function openCallCopy(block: ToolCallBlock): ToolCallBlock {
  const send = block.agentMessageSend ?? null;
  const shell = block.managedCommand;
  return {
    ...neutralToolCallCopy(block),
    error: send !== null && block.error !== null ? SEND_FAILED : null,
    agentMessageSend: send === null ? null : sendCopy(send.receiverAgentId, ""),
    managedCommand:
      shell?.event === "started" && shellStillRuns(block)
        ? {
            event: "started",
            commandId: shell.commandId,
            description: "",
            monitoring: false,
            cwd: null,
            lastStatus: shell.lastStatus,
          }
        : null,
    answersEvent: answersEventCopy(block.answersEvent),
  };
}

/** Where a send to another agent landed: its line opens the conversation there. */
function agentReceiptCopy(receipt: AgentMessageReceipt): AgentMessageReceipt {
  const copy: Every<AgentMessageReceipt> = {
    receiverAgentId: receipt.receiverAgentId,
    messageId: receipt.messageId,
  };
  return copy;
}

/**
 * Whether a send to another computer is known not to have arrived. That the
 * computer looked offline is said on the Detailed view's card alone.
 */
function agentDeliveryCopy(
  delivery: AgentMessageDelivery,
): AgentMessageDelivery {
  const copy: Every<AgentMessageDelivery> = {
    targetHostId: NEUTRAL_ID,
    eventId: NEUTRAL_ID,
    state: delivery.state,
    targetHostOffline: false,
  };
  return copy;
}

function quotedMessageCopy(
  quoted: ToolCallQuotedPersonMessage,
): ToolCallQuotedPersonMessage {
  const copy: Every<ToolCallQuotedPersonMessage> = {
    messageId: quoted.messageId,
    text: quoted.text,
    senderUserId: quoted.senderUserId,
  };
  return copy;
}

/** The reply status the app draws on a send to the person. */
function externalReplyCopy(stamp: ExternalReplyStamp): ExternalReplyStamp {
  const copy: Every<ExternalReplyStamp> = {
    sendId: stamp.sendId,
    status: stamp.status,
  };
  return copy;
}

function reactionCopy(
  reaction: ToolCallPersonReaction,
): ToolCallPersonReaction {
  const copy: Every<ToolCallPersonReaction> = {
    messageId: reaction.messageId,
    emoji: reaction.emoji,
  };
  return copy;
}

type ArtifactManifest = ToolCallArtifactStamp["manifest"];

function artifactStampCopy(
  stamp: ToolCallArtifactStamp,
): ToolCallArtifactStamp {
  const files: Record<string, Omit<ArtifactObjectRef, "status">> = {};
  for (const [path, ref] of Object.entries(stamp.manifest.files)) {
    files[path] = objectRefCopy(ref);
  }
  const manifest: Every<ArtifactManifest> = {
    files,
    capturedAt: stamp.manifest.capturedAt,
  };
  const copy: Every<ToolCallArtifactStamp> = {
    artifactId: stamp.artifactId,
    title: stamp.title,
    manifest,
    // Where the artifact came from is not drawn; the card reads it live.
    originChatId: NEUTRAL_ID,
  };
  return copy;
}

function objectRefCopy(
  ref: Omit<ArtifactObjectRef, "status">,
): Omit<ArtifactObjectRef, "status"> {
  const copy: Every<Omit<ArtifactObjectRef, "status">> = {
    sha256: ref.sha256,
    byteLength: ref.byteLength,
    mediaType: ref.mediaType,
  };
  return copy;
}

/**
 * A request card's stamp. A request asking for a secret is drawn as the
 * secret card even when it also carries a form (`use-request-session.ts`), so
 * then the form and its answers are not sent.
 */
function requestStampCopy(stamp: ChatRequestStamp): ChatRequestStamp {
  const secret = stamp.secret;
  const copy: Every<ChatRequestStamp> = {
    requestId: stamp.requestId,
    input:
      secret === null && stamp.input !== null
        ? requestInputCopy(stamp.input)
        : null,
    secret: secret === null ? null : secretCopy(secret),
    settlement:
      stamp.settlement === null
        ? null
        : requestSettlementCopy(stamp.settlement, secret === null),
    change: requestChangeCopy(stamp.change),
    listening: requestListeningCopy(stamp.listening),
    answersEvent: answersEventCopy(stamp.answersEvent),
  };
  return copy;
}

/** A secret request: the variable's name and the agent's reason (never a value). */
function secretCopy(secret: ChatRequestSecret): ChatRequestSecret {
  const copy: Every<ChatRequestSecret> = {
    name: secret.name,
    reason: secret.reason,
  };
  return copy;
}

type RequestField = ChatRequestInput["fields"][number];
type RequestOption = RequestField["options"][number];

function requestInputCopy(input: ChatRequestInput): ChatRequestInput {
  const copy: Every<ChatRequestInput> = {
    title: input.title,
    fields: input.fields.map((field) => {
      const fieldCopy: Every<RequestField> = {
        fieldId: field.fieldId,
        label: field.label,
        details: field.details,
        type: field.type,
        options: field.options.map((option) => {
          const optionCopy: Every<RequestOption> = {
            id: option.id,
            label: option.label,
            description: option.description,
            preview: option.preview,
          };
          return optionCopy;
        }),
        allowsCustomAnswer: field.allowsCustomAnswer,
        // The agent's own pick is shown on the card on purpose.
        pick: field.pick === null ? null : fieldValueCopy(field.pick),
      };
      return fieldCopy;
    }),
  };
  return copy;
}

/** A field's value: the options picked by id, and the typed text. */
function fieldValueCopy(value: ChatRequestFieldValue): ChatRequestFieldValue {
  const copy: Every<ChatRequestFieldValue> = {
    optionIds: [...value.optionIds],
    text: value.text,
  };
  return copy;
}

type SettlementAnswer = ChatRequestSettlement["answers"][number];

/** How a request settled; its answers only when its form is drawn. */
function requestSettlementCopy(
  settlement: ChatRequestSettlement,
  formDrawn: boolean,
): ChatRequestSettlement {
  const answers = formDrawn ? settlement.answers : [];
  const copy: Every<ChatRequestSettlement> = {
    outcome: settlement.outcome,
    at: settlement.at,
    by: settlement.by,
    answers: answers.map((answer) => {
      const answerCopy: Every<SettlementAnswer> = {
        fieldId: answer.fieldId,
        value: fieldValueCopy(answer.value),
      };
      return answerCopy;
    }),
    note: settlement.note,
    byName: settlement.byName,
    byUserId: settlement.byUserId,
    via: settlement.via,
  };
  return copy;
}

// ---------------------------------------------------------------------------
// Approvals, file edits, interviews
// ---------------------------------------------------------------------------

type ApprovalSubject = Pick<
  ApprovalBlock,
  "toolName" | "description" | "inputSummary" | "inputDetail"
>;

/**
 * A decided approval, as the bots view draws it: what its card reads, by
 * which card draws it (the field list is the spec in the cards' tests).
 *
 * - With no request, the decided line: the call's name, summary and input,
 *   the verdict and its reason; the description only for a call with no name.
 * - With a request, the request's permission card: its stamp
 *   ({@link permissionStampCopy}) and, of the call, what its subject reads:
 *   a command alone; a named call's name, summary and input, and its
 *   description only when the card heads with it (`approvalCardText`); an
 *   unnamed call's summary and description. The decision keeps only whether
 *   it was approved, which still marks the approval decided.
 */
export function decidedApprovalCopy(block: ApprovalBlock): ApprovalBlock {
  const request = block.request;
  const copy: Every<ApprovalBlock> = {
    blockId: block.blockId,
    status: block.status,
    timestamp: block.timestamp,
    parentBlockId: block.parentBlockId,
    type: "approval",
    ...(request === null
      ? decidedLineSubject(block)
      : permissionSubject(block)),
    decision:
      block.decision === null
        ? null
        : decisionCopy(block.decision, request === null),
    request: request === null ? null : permissionStampCopy(request),
    connectorLine:
      block.connectorLine === undefined
        ? undefined
        : connectorLineCopy(block.connectorLine),
  };
  return copy;
}

function decidedLineSubject(block: ApprovalBlock): ApprovalSubject {
  return {
    toolName: block.toolName,
    description:
      block.toolName === null ||
      askedPost(block.toolName, block.description) !== null
        ? block.description
        : null,
    inputSummary: block.inputSummary,
    inputDetail:
      block.inputDetail === null
        ? null
        : toolInputDetailCopy(block.inputDetail),
  };
}

function permissionSubject(block: ApprovalBlock): ApprovalSubject {
  const detail = block.inputDetail;
  if (detail !== null && detail.kind === "command") {
    return {
      toolName: null,
      description: null,
      inputSummary: null,
      inputDetail: toolInputDetailCopy(detail),
    };
  }
  if (block.toolName === null) {
    return {
      toolName: null,
      description: block.description,
      inputSummary: block.inputSummary,
      inputDetail: null,
    };
  }
  const text = approvalCardText(
    block.toolName,
    block.inputSummary,
    block.description ?? "",
    detail,
  );
  // The card draws a call named by its whole input as that name alone
  // (`nameIsWholeInput`), and otherwise heads with the description for an
  // asked post or when `approvalCardText` makes it the headline.
  const descriptionDrawn =
    askedPost(block.toolName, block.description) !== null ||
    (!nameIsWholeInput(block.toolName, detail) && text.headline !== null);
  return {
    toolName: block.toolName,
    description: descriptionDrawn ? block.description : null,
    inputSummary: block.inputSummary,
    inputDetail: detail === null ? null : toolInputDetailCopy(detail),
  };
}

/**
 * An approval still open: only that it is open, for the row's wait. Its card
 * is the composer's, drawn from the session's own pending approvals.
 */
export function openApprovalCopy(block: ApprovalBlock): ApprovalBlock {
  const copy: Every<ApprovalBlock> = {
    blockId: block.blockId,
    status: block.status,
    timestamp: block.timestamp,
    parentBlockId: block.parentBlockId,
    type: "approval",
    toolName: "",
    description: null,
    inputSummary: null,
    inputDetail: null,
    decision: null,
    request: null,
    connectorLine: undefined,
  };
  return copy;
}

type FieldsDetail = Extract<ToolInputDetail, { readonly kind: "fields" }>;
type FieldsEntry = FieldsDetail["entries"][number];
type CommandDetail = Extract<ToolInputDetail, { readonly kind: "command" }>;

/** A call's input as a card shows it, each kind rebuilt. */
function toolInputDetailCopy(detail: ToolInputDetail): ToolInputDetail {
  switch (detail.kind) {
    case "command": {
      const copy: Every<CommandDetail> = {
        kind: "command",
        command: detail.command,
      };
      return copy;
    }
    case "fields": {
      const copy: Every<FieldsDetail> = {
        kind: "fields",
        entries: detail.entries.map((entry) => {
          const entryCopy: Every<FieldsEntry> = {
            key: entry.key,
            label: entry.label,
            value: entry.value,
          };
          return entryCopy;
        }),
      };
      return copy;
    }
  }
}

/** A decision: whether it was approved, and its reason when it is drawn. */
function decisionCopy(
  decision: ApprovalDecision,
  reasonDrawn: boolean,
): ApprovalDecision {
  const copy: Every<ApprovalDecision> = {
    approved: decision.approved,
    reason: reasonDrawn ? decision.reason : null,
  };
  return copy;
}

/**
 * A permission request's stamp, as its card and its answer read it: the
 * request's id and how it settled, the person's note only on a denial. A
 * permission card draws no form, secret or answers, so none ride.
 */
function permissionStampCopy(stamp: ChatRequestStamp): ChatRequestStamp {
  const settlement = stamp.settlement;
  let settled: ChatRequestSettlement | null = null;
  if (settlement !== null) {
    const settledCopy: Every<ChatRequestSettlement> = {
      outcome: settlement.outcome,
      at: settlement.at,
      by: settlement.by,
      answers: [],
      note: settlement.outcome === "denied" ? settlement.note : null,
      byName: settlement.byName,
      byUserId: settlement.byUserId,
      via: settlement.via,
    };
    settled = settledCopy;
  }
  const copy: Every<ChatRequestStamp> = {
    requestId: stamp.requestId,
    input: null,
    secret: null,
    settlement: settled,
    change: requestChangeCopy(stamp.change),
    listening: requestListeningCopy(stamp.listening),
    answersEvent: answersEventCopy(stamp.answersEvent),
  };
  return copy;
}

/**
 * A file edit that asked permission, as its permission card draws it: its
 * path (also the subject of the person's answer), its operation and its
 * stamp. Not the change itself, its capture or its counts.
 */
export function fileEditCopy(block: FileChangeBlock): FileChangeBlock {
  return fileEditStub(
    block,
    block.filePath,
    block.operation,
    block.request === null ? null : permissionStampCopy(block.request),
  );
}

/**
 * Another edit of the same approval, folded into its card: only the path
 * the card lists for it. The card shows a path under a workspace folder
 * relative to it and any other path by its file name, so a path outside
 * every folder rides as its file name alone (rooted, so the card's own
 * shortening reads it back as that name).
 */
export function foldedFileEditCopy(
  block: FileChangeBlock,
  workspaceRoots: readonly string[],
): FileChangeBlock {
  return fileEditStub(
    block,
    displayablePath(block.filePath, workspaceRoots),
    "",
    null,
  );
}

function fileEditStub(
  block: FileChangeBlock,
  filePath: string,
  operation: string,
  request: ChatRequestStamp | null,
): FileChangeBlock {
  const copy: Every<FileChangeBlock> = {
    blockId: block.blockId,
    status: block.status,
    timestamp: block.timestamp,
    parentBlockId: block.parentBlockId,
    type: "file_change",
    filePath,
    operation,
    diffSource: "none",
    beforeHash: null,
    afterHash: null,
    additions: 0,
    deletions: 0,
    reason: "not_intercepted",
    request,
  };
  return copy;
}

/**
 * A path as the card can show it without carrying more of it (see above),
 * by the card's own path rules (`path-display.ts`).
 */
function displayablePath(path: string, roots: readonly string[]): string {
  if (roots.some((root) => relativeTo(path, root) !== null)) return path;
  return `/${leafOf(path)}`;
}

/**
 * A question the agent asked, as the bots view draws it in each state (the
 * field lists are the spec in the cards' tests):
 *
 * - open: the composer's question card, which reads the questions whole
 *   (headers, options with their descriptions and previews, and how they may
 *   be answered); nothing of any answer or draft;
 * - answered: the answered card, which draws each question, its option
 *   labels, which were chosen and what was typed, as the review model
 *   (`deriveInterviewReviewModel`) reads them. The copy sends exactly those
 *   choices, rebuilt from the model, and nothing else of the answers;
 * - skipped (or ended any other way): the questions and their option
 *   labels, nothing chosen.
 *
 * Never notes, drafts, errors, settlement or delivery facts, headers or
 * option details of a settled question, or the tool's name.
 */
export function interviewCopy(block: InterviewBlock): InterviewBlock {
  if (block.status === "streaming") {
    // A single pick-one question with no free answer is drawn as the
    // conversation's own card (`courierAsksSimply`), which can never open the
    // full card: then no header or preview is drawn.
    const simpleOnly =
      courierAsksSimply(block.questions) &&
      block.questions[0]?.allowsCustomAnswer !== true;
    return interviewStub(
      block,
      block.questions.map((question) => openQuestionCopy(question, simpleOnly)),
      [],
    );
  }
  if (block.outcome === "answered") {
    return answeredInterviewCopy(block);
  }
  return interviewStub(block, block.questions.map(settledQuestionCopy), []);
}

function interviewStub(
  block: InterviewBlock,
  questions: InterviewQuestion[],
  answers: InterviewAnswer[],
): InterviewBlock {
  const copy: Every<InterviewBlock> = {
    blockId: block.blockId,
    status: block.status,
    timestamp: block.timestamp,
    parentBlockId: block.parentBlockId,
    type: "interview",
    toolName: NEUTRAL_TOOL_NAME,
    title: null,
    description: null,
    questions,
    answers,
    error: null,
    metadata:
      block.metadata?.["forkedWithoutAnswer"] === true
        ? { forkedWithoutAnswer: true }
        : null,
    outcome: block.outcome,
    draftAnswers: [],
    settlement: null,
    diagnostics: [],
    delivery: null,
    settlementExtensions: {},
    answersEvent: answersEventCopy(block.answersEvent),
  };
  return copy;
}

/**
 * An open question as the composer's card can show it: whole for the full
 * card, without its header and option previews for the simple one.
 */
function openQuestionCopy(
  question: InterviewQuestion,
  simpleOnly: boolean,
): InterviewQuestion {
  const copy: Every<InterviewQuestion> = {
    questionId: question.questionId,
    question: question.question,
    header: simpleOnly ? null : question.header,
    options: question.options.map((option) => {
      const optionCopy: Every<InterviewQuestionOption> = {
        label: option.label,
        description: option.description,
        preview: simpleOnly ? null : option.preview,
      };
      return optionCopy;
    }),
    multiSelect: question.multiSelect,
    allowsCustomAnswer: question.allowsCustomAnswer,
  };
  return copy;
}

/** A settled question: its text and option labels, and how it may be picked. */
function settledQuestionCopy(question: InterviewQuestion): InterviewQuestion {
  const copy: Every<InterviewQuestion> = {
    questionId: question.questionId,
    question: question.question,
    header: null,
    options: question.options.map((option) => {
      const optionCopy: Every<InterviewQuestionOption> = {
        label: option.label,
        description: null,
        preview: null,
      };
      return optionCopy;
    }),
    multiSelect: question.multiSelect,
    allowsCustomAnswer: null,
  };
  return copy;
}

/**
 * An answered question: its questions, and one answer per question rebuilt
 * from what the answered card draws of it (the review model's pages): the
 * chosen options and typed text as exact selection evidence, or, where the
 * model could only show the answer's text, that text, with an empty
 * selection that keeps the model from inferring choices the card did not
 * show. With no questions, the answers the card draws whole.
 */
function answeredInterviewCopy(block: InterviewBlock): InterviewBlock {
  const model = deriveInterviewReviewModel({
    blockId: block.blockId,
    status: block.status,
    questions: block.questions,
    answers: block.answers,
    draftAnswers: block.draftAnswers,
    outcome: block.outcome,
    settlement: block.settlement,
    error: block.error,
    delivery: block.delivery,
    forkedWithoutAnswer: block.metadata?.["forkedWithoutAnswer"] === true,
  });
  const questions = block.questions.map(settledQuestionCopy);
  if (block.questions.length === 0) {
    return interviewStub(
      block,
      questions,
      model.fallbackAnswers.flatMap((fallback) =>
        fallback.draft
          ? []
          : [answerOf(null, null, [...fallback.values], null)],
      ),
    );
  }
  const answers = model.pages.flatMap((page, index): InterviewAnswer[] => {
    const question = page.question;
    const typed =
      page.customText !== null && page.customText.trim().length > 0
        ? page.customText
        : null;
    const chosen = page.selectedOptionIndices;
    if (chosen.length > 0 || typed !== null) {
      const labels = chosen.flatMap((optionIndex) => {
        const option = question.options.at(optionIndex);
        return option === undefined ? [] : [option.label];
      });
      return [
        answerOf(
          question.questionId,
          question.question,
          typed === null ? labels : [...labels, typed],
          selectionOf(index, [...chosen], labels, typed),
        ),
      ];
    }
    if (page.fidelity === "neutral" && page.values.length > 0) {
      return [
        answerOf(
          question.questionId,
          question.question,
          [...page.values],
          selectionOf(index, [], [], null),
        ),
      ];
    }
    return [];
  });
  return interviewStub(block, questions, answers);
}

function answerOf(
  questionId: string | null,
  question: string | null,
  values: string[],
  selection: InterviewSelectionEvidence | null,
): InterviewAnswer {
  const copy: Every<InterviewAnswer> = {
    questionId,
    question,
    values,
    notes: null,
    selection,
  };
  return copy;
}

function selectionOf(
  questionIndex: number,
  optionIndices: number[],
  optionLabels: string[],
  customText: string | null,
): InterviewSelectionEvidence {
  const copy: Every<InterviewSelectionEvidence> = {
    questionIndex,
    optionIndices,
    optionLabels,
    customText,
  };
  return copy;
}
// ---------------------------------------------------------------------------
// Errors, notices, artifact cards
// ---------------------------------------------------------------------------

/**
 * The error a failed turn ended on, as the bots view draws it (the field
 * list is the spec in the notices' tests):
 *
 * - on its own, the failed-turn card: its failure's reason (the headline),
 *   and its code and message as the card shows them ({@link errorCardText});
 * - absorbed into a settled routing card (`absorbed`: the turn's settled
 *   notice is on the same row), the card draws the notice and nothing of the
 *   error, so only the error's place rides.
 */
export function anchorErrorCopy(
  block: ErrorBlock,
  absorbed: boolean,
): ErrorBlock {
  const failure = block.failure;
  const text = absorbed
    ? { code: null, message: "" }
    : errorCardText(block.code, block.message);
  const copy: Every<ErrorBlock> = {
    blockId: block.blockId,
    status: block.status,
    timestamp: block.timestamp,
    parentBlockId: block.parentBlockId,
    type: "error",
    message: text.message,
    // Read only by the issue report, never drawn.
    recoverable: false,
    code: text.code,
    failure: absorbed || failure === null ? null : failureCopy(failure),
  };
  return copy;
}

/** A code no card rule reads: it stands for "a code", and names nothing. */
const NEUTRAL_ERROR_CODE = "-";

/**
 * An error's code and message as the failed-turn card shows them, by the
 * card's own rules. A sandbox refusal (`sandboxRefusalCopyFor`) is shown as
 * its own copy, with the host's message only where the card shows it, so
 * the copy carries the refusal's code and that detail alone. Otherwise the
 * message is shown (behind the card's details), and the code only steers
 * the card: one it vouches for (`presentationForUntypedCode`, the credential
 * settings action) is kept, and any other becomes a neutral code, so the
 * card still reads the row by its code and never by a message prefix.
 */
function errorCardText(
  code: string | null,
  message: string,
): { readonly code: string | null; readonly message: string } {
  const refusal = sandboxRefusalCopyFor(code, message);
  if (refusal !== null) {
    return {
      code: refusal.code,
      message:
        refusal.hostDetail === null
          ? ""
          : `${refusal.code}: ${refusal.hostDetail}`,
    };
  }
  if (code === null || code.length === 0) return { code: null, message };
  const vouched =
    presentationForUntypedCode(code) !== null ||
    code === ENV_CREDENTIAL_AUTH_ERROR_CODE;
  return { code: vouched ? code : NEUTRAL_ERROR_CODE, message };
}

/**
 * What the error card reads of a failure: its reason, the card's headline.
 * Not the reset time (the wait reads the live session's), the window's scope
 * or the provider's own detail.
 */
function failureCopy(failure: AgentFailure): AgentFailure {
  const copy: Every<AgentFailure> = {
    reason: failure.reason,
    resetsAt: undefined,
    resetsAtSource: undefined,
    scope: undefined,
    providerDetail: undefined,
  };
  return copy;
}

/** The two notices the bots view draws, by the card that draws them. */
export type FocusedNoticeRole = "settled" | "unchecked";

/** A harness a copy names where its card reads none. */
const NEUTRAL_HARNESS = "traycer";

/** What an unchecked-command copy's message leads with before its command. */
const UNCHECKED_NOTICE_LEAD = "Ran unchecked";

/**
 * A notice, as the card its role draws it (the turn's selection decides the
 * role; the settled routing card wins over the unchecked line):
 *
 * - `settled`: the settled routing card's title, message and receipt, each
 *   step as the card lists it ({@link receiptCopy});
 * - `unchecked`: the unchecked-command line, which draws only the command its
 *   message names (`uncheckedCommandOf`), so the message carries a fixed lead
 *   and that command.
 *
 * Never the notice's details, metadata, harness or the receipt's cause,
 * which only an issue report reads. `null` for a text block that is no
 * notice.
 */
export function noticeCopy(
  block: TextBlock,
  role: FocusedNoticeRole,
): TextBlock | null {
  const notice = block.providerNotice;
  if (notice === null) return null;
  const settled = role === "settled";
  const receipt =
    !settled || notice.receipt === null || notice.receipt === undefined
      ? null
      : receiptCopy(notice.receipt);
  const noticeFields: Every<TextNotice> = {
    harnessId: NEUTRAL_HARNESS,
    noticeKind: notice.noticeKind,
    tone: notice.tone,
    title: settled ? notice.title : "",
    message: settled
      ? notice.message
      : `${UNCHECKED_NOTICE_LEAD}: ${uncheckedCommandOf(notice.message)}`,
    details: [],
    metadata: null,
    receipt,
  };
  const copy: Every<TextBlock> = {
    blockId: block.blockId,
    status: block.status,
    timestamp: block.timestamp,
    parentBlockId: block.parentBlockId,
    type: "text",
    text: "",
    providerNotice: noticeFields,
    browserSession: undefined,
    externalReply: undefined,
    answersEvent: undefined,
  };
  return copy;
}

/** Keep the original reference for the viewer’s inventory, without copying prose. */
export function browserSessionCopy(
  block: TextBlock,
  session: NonNullable<TextBlock["browserSession"]>,
): TextBlock {
  const reference: Every<typeof session> = {
    hostId: session.hostId,
    sessionId: session.sessionId,
    tabId: session.tabId,
    profile: session.profile,
    title: session.title,
  };
  const copy: Every<TextBlock> = {
    blockId: block.blockId,
    status: block.status,
    timestamp: block.timestamp,
    parentBlockId: block.parentBlockId,
    type: "text",
    text:
      session.profile === "primary"
        ? "Browser · Primary"
        : "Browser · Isolated",
    providerNotice: null,
    browserSession: reference,
    externalReply: undefined,
    answersEvent: undefined,
  };
  return copy;
}

/** The bot's own words to an outside message, which it did not post there. */
export function outsideAnswerCopy(block: TextBlock): TextBlock {
  const copy: Every<TextBlock> = {
    blockId: block.blockId,
    status: block.status,
    timestamp: block.timestamp,
    parentBlockId: block.parentBlockId,
    type: "text",
    text: block.text,
    providerNotice: null,
    browserSession: undefined,
    externalReply: undefined,
    answersEvent: answersEventCopy(block.answersEvent),
  };
  return copy;
}

/**
 * A settled routing receipt: each step as the card lists it. A wait names
 * only the profile it waited on and when it resumed; any other step its
 * provider, model and profile, and no resume time. Every step keeps how it
 * ended.
 */
function receiptCopy(receipt: ProviderNoticeReceipt): ProviderNoticeReceipt {
  const copy: Every<ProviderNoticeReceipt> = {
    // The cause is read only by the issue report.
    causeLabel: "",
    steps: receipt.steps.map((step) => {
      const wait = step.kind === "wait";
      const stepCopy: Every<ProviderNoticeReceiptStep> = {
        kind: step.kind,
        providerLabel: step.providerLabel,
        modelLabel: wait ? "" : step.modelLabel,
        profileLabel: step.profileLabel,
        resumedAt: wait ? step.resumedAt : null,
        endedLabel: step.endedLabel,
      };
      return stepCopy;
    }),
  };
  return copy;
}

/**
 * An artifact card: what it names (its operation, kind, id and the title it
 * falls back to); the card reads the artifact itself live. The change's
 * hashes ride only where the card offers a diff: a Markdown artifact's
 * renderable change (`artifactDiffRenderable`).
 */
export function artifactOperationCopy(
  block: ArtifactOperationBlock,
): ArtifactOperationBlock {
  const diff =
    markdownArtifactKindSchema.options.some((kind) => kind === block.kind) &&
    artifactDiffRenderable({
      operation: block.operation,
      beforeHash: block.beforeHash,
      afterHash: block.afterHash,
    });
  const copy: Every<ArtifactOperationBlock> = {
    blockId: block.blockId,
    status: block.status,
    timestamp: block.timestamp,
    parentBlockId: block.parentBlockId,
    type: "artifact_operation",
    operation: block.operation,
    kind: block.kind,
    artifactId: block.artifactId,
    title: block.title,
    beforeHash: diff ? block.beforeHash : null,
    afterHash: diff ? block.afterHash : null,
  };
  return copy;
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

/**
 * An event the focused view reads, with only what it reads, or `null` for
 * any other event:
 *
 * - a turn's lifecycle (`turn.started`, `turn.completed`, `turn.interrupted`):
 *   its turn and time, for whether the turn ended and when it ran;
 * - `turn.stopped` of a turn: also the stop's reason and the message it
 *   stopped;
 * - `send.failed` drawn as its own row (`notificationAnchorRowSource`): its
 *   message and code as the row's error card shows them
 *   ({@link errorCardText}), or both whole when a queued message could not be
 *   prepared: the app repairs that message from them.
 *
 * Not a wait's open and close (`approval.*`, `interview.*`): the waits only
 * shorten an elapsed time the bots view does not draw.
 */
export function focusedEventCopy(event: OpenChatEvent): OpenChatEvent | null {
  const base: Every<OpenChatEvent> = {
    eventId: event.eventId,
    type: event.type,
    timestamp: event.timestamp,
    clientActionId: null,
    actor: null,
    message: null,
    turnId: event.turnId,
    messageId: null,
    queueItemId: null,
    approvalId: null,
    blockId: null,
    // Drawn nowhere in the bots view.
    severity: "info",
    metadata: null,
    providerSelection: undefined,
  };
  switch (event.type) {
    case "turn.started":
    case "turn.completed":
    case "turn.interrupted":
      return base;
    case "turn.stopped":
      // A stop no turn owns decorates nothing.
      if (event.turnId === null) return null;
      return { ...base, message: event.message, messageId: event.messageId };
    case "send.failed": {
      const row = notificationAnchorRowSource(event);
      if (row === null) return null;
      // The row is the chat's own, not a turn's.
      const own = { ...base, turnId: null };
      if (queuedPreparationFailureFromEventMetadata(event.metadata) !== null) {
        return {
          ...own,
          message: event.message,
          metadata: structuredClone(event.metadata),
        };
      }
      const text = errorCardText(row.code, row.message);
      return {
        ...own,
        message: text.message,
        metadata: {
          notificationAnchor: true,
          ...(text.code === null ? {} : { code: text.code }),
        },
      };
    }
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Records
// ---------------------------------------------------------------------------

/**
 * A user row, as the focused view draws it, or `null` for one it sends whole:
 *
 * - a message a person wrote (their own, a Slack one, one from outside
 *   Traycer), whatever its id: what they wrote, attached and annotated, by
 *   whom and when;
 * - a message Traycer sent the bot (`TRAYCER_SYSTEM_SENDER_AGENT_ID`): its
 *   identity only. One carrying a person's answer to a request (a
 *   `request-answer:` id) is drawn from the request's settlement; any other
 *   is not drawn. The text is the instruction Traycer wrote for the agent;
 * - a message another agent sent: who sent it and when, its text marked left
 *   out (`textLeftOut`). It is a line naming its sender while that agent is
 *   one of the task's bots, and not drawn otherwise;
 * - `null` for a record whose card draws more than these: another agent's
 *   under a request answer's id, and an agent's payload under a person's name.
 *
 * Never the session anchor (its session ids and working folders).
 */
export function personRecordCopy(record: UserRecord): UserRecord | null {
  const { sender, message } = record;
  if (sender.type !== "agent") {
    return message.kind === "agent"
      ? null
      : recordCopy(record, payloadCopy(message));
  }
  if (sender.agentId === TRAYCER_SYSTEM_SENDER_AGENT_ID) {
    return recordCopy(
      record,
      neutralPayload(message.kind, sender.agentId, { type: "doc" }),
    );
  }
  if (isRequestAnswerMessageId(record.messageId)) return null;
  return recordCopy(
    record,
    neutralPayload(message.kind, sender.agentId, textLeftOut()),
  );
}

function recordCopy(record: UserRecord, message: UserPayload): UserRecord {
  const copy: Every<UserRecord> = {
    role: "user",
    messageId: record.messageId,
    sender: senderCopy(record.sender),
    message,
    timestamp: record.timestamp,
    sessionAnchor: null,
    providerHistory: undefined,
    conversationRequest: undefined,
    questionAnswer: undefined,
    // Not drawn.
    spoken: undefined,
    questionAnswers: undefined,
    repliesTo: undefined,
  };
  return copy;
}

type UserMessageSender = UserRecord["sender"];
type UserSender = Extract<UserMessageSender, { readonly type: "user" }>;
type AgentSender = Extract<UserMessageSender, { readonly type: "agent" }>;
type AgentReply = AgentSender["reply"];
type UserPayload = UserRecord["message"];
type PersonPayload = Extract<UserPayload, { readonly kind: "user" }>;
type AgentPayload = Extract<UserPayload, { readonly kind: "agent" }>;
type PersonWrittenPayload = Exclude<UserPayload, AgentPayload>;
type SlackPayload = Extract<UserPayload, { readonly kind: "slack" }>;
type SlackAuthor = SlackPayload["author"];
type SlackOmission = SlackPayload["omitted"][number];
type ExternalPayload = Extract<UserPayload, { readonly kind: "external" }>;
type ExternalSender = ExternalPayload["sender"];

/**
 * Who sent a user row: a person by id; or an agent by its id alone, by which
 * the app tells Traycer's own message (`TRAYCER_SYSTEM_SENDER_AGENT_ID`) and
 * finds the bot a line names. Not its harness, name, reply routing or the
 * message it answers, which no card of the row draws.
 */
function senderCopy(sender: UserMessageSender): UserMessageSender {
  if (sender.type === "agent") {
    const copy: Every<AgentSender> = {
      type: "agent",
      harnessId: NEUTRAL_HARNESS,
      agentId: sender.agentId,
      displayName: null,
      reply: noReply(),
      inReplyTo: null,
    };
    return copy;
  }
  const copy: Every<UserSender> = { type: "user", userId: sender.userId };
  return copy;
}

type AutonomousResumeBlock = Extract<
  OpenContentBlock,
  { readonly type: "autonomous_resume" }
>;

/**
 * The resume divider a turn opens with, as the app reads it to tell an
 * autonomous turn and time it: when it was delivered and where. Not what woke
 * the agent.
 */
export function autonomousResumeCopy(
  block: AutonomousResumeBlock,
): AutonomousResumeBlock {
  const copy: Every<AutonomousResumeBlock> = {
    blockId: block.blockId,
    status: block.status,
    timestamp: block.timestamp,
    parentBlockId: block.parentBlockId,
    type: "autonomous_resume",
    deliveryPlacement: block.deliveryPlacement,
    triggers: [],
  };
  return copy;
}

/** A steer's sender, as a person row's (`senderCopy`); `null` when it names none. */
export function steerSenderCopy(
  sender: UserMessageSender | null,
): UserMessageSender | null {
  return sender === null ? null : senderCopy(sender);
}

function noReply(): AgentReply {
  const copy: Every<Extract<AgentReply, { readonly expectsReply: false }>> = {
    expectsReply: false,
  };
  return copy;
}

/**
 * A person's message by its kind: their own, whole, because editing it sends
 * back what the row holds; a Slack one (with its author and the files left
 * behind); or one from a conversation outside Traycer (with its sender and
 * time).
 */
function payloadCopy(payload: PersonWrittenPayload): UserPayload {
  switch (payload.kind) {
    case "user":
      return structuredClone(payload);
    case "slack": {
      const linked = payload.author.traycerUserId;
      const author: Every<SlackAuthor> = {
        displayName: savedWriterName(payload.author),
        // A linked author is drawn as the member; only an unlinked one by
        // their Slack account.
        slackUserId: linked === null ? payload.author.slackUserId : NEUTRAL_ID,
        traycerUserId: linked,
      };
      const copy: Every<SlackPayload> = {
        kind: "slack",
        content: richTextCopy(payload.content),
        author,
        // The bubble draws the author, the text and the files left behind.
        ts: NEUTRAL_ID,
        trigger: "mention",
        followUp: false,
        omitted: payload.omitted.map((omission) => {
          const omissionCopy: Every<SlackOmission> = {
            fileName: omission.fileName,
            reason: "not_retrieved",
          };
          return omissionCopy;
        }),
      };
      return copy;
    }
    case "external": {
      const sender: Every<ExternalSender> = {
        displayName: savedWriterName(payload.sender),
        provider: payload.sender.provider,
        standing: undefined,
        detail: payload.sender.detail,
        accountId: undefined,
      };
      const copy: Every<ExternalPayload> = {
        kind: "external",
        content: richTextCopy(payload.content),
        // A copy shares what its row shows.
        before: undefined,
        // The row draws its sender, place and time, and what happened there.
        sender,
        replyable: false,
        late: false,
        occurredAt: payload.occurredAt,
        // Consent belongs to the source chat's person, never to a copy's.
        fromCreator: undefined,
        textAuthor: undefined,
        webhook:
          payload.webhook === undefined
            ? undefined
            : webhookRequestCopy(payload.webhook),
        writer: undefined,
        workerAnswer: payload.workerAnswer
          ? { ...payload.workerAnswer }
          : undefined,
        deliveryId: payload.deliveryId,
        place:
          payload.place === undefined
            ? undefined
            : messagePlaceCopy(payload.place, payload.sender),
        note:
          payload.note === undefined
            ? undefined
            : messageNoteCopy(payload.note),
        event:
          payload.event === undefined
            ? undefined
            : messageEventCopy(payload.event),
        happened: undefined,
        ended: payload.ended,
      };
      return copy;
    }
  }
}

/**
 * A message of a kind with only `content` in it, for a row drawn as its
 * identity. An agent's names its sender, by the sender's own id.
 */
function neutralPayload(
  kind: UserPayload["kind"],
  senderAgentId: string,
  content: JsonContent,
): UserPayload {
  switch (kind) {
    case "user": {
      const copy: Every<PersonPayload> = {
        kind: "user",
        content,
        browserAnnotations: [],
      };
      return copy;
    }
    case "slack": {
      const author: Every<SlackAuthor> = {
        displayName: null,
        slackUserId: NEUTRAL_ID,
        traycerUserId: null,
      };
      const copy: Every<SlackPayload> = {
        kind: "slack",
        content,
        author,
        ts: NEUTRAL_ID,
        trigger: "mention",
        followUp: false,
        omitted: [],
      };
      return copy;
    }
    case "external": {
      const sender: Every<ExternalSender> = {
        displayName: null,
        provider: NEUTRAL_ID,
        standing: undefined,
        detail: undefined,
        accountId: undefined,
      };
      const copy: Every<ExternalPayload> = {
        kind: "external",
        content,
        before: undefined,
        sender,
        replyable: false,
        late: false,
        occurredAt: undefined,
        fromCreator: undefined,
        textAuthor: undefined,
        webhook: undefined,
        writer: undefined,
        workerAnswer: undefined,
        deliveryId: undefined,
        place: undefined,
        note: undefined,
        event: undefined,
        happened: undefined,
        ended: undefined,
      };
      return copy;
    }
    case "agent":
      return agentPayloadCopy(senderAgentId, content);
  }
}

/** An agent's message: its sender by id, and `content`. */
function agentPayloadCopy(
  senderAgentId: string,
  content: JsonContent,
): AgentPayload {
  const copy: Every<AgentPayload> = {
    kind: "agent",
    content,
    fromAgentId: senderAgentId,
    senderTitle: null,
    senderHarnessId: null,
    reply: noReply(),
  };
  return copy;
}

/**
 * A turn's details, as the bubble's details show them (model, provider,
 * effort, speed, credential variable, profile and cost), chosen once from
 * the whole turn the way the app's turn accumulator chooses them
 * (`addAssistantMessageToAccumulator`): the first record's model, the first
 * effort, speed and variable any record carries, the turn's profile label as
 * the app resolves it, and the latest cost. `null` for a turn whose rows show
 * no details.
 */
export interface FocusedTurnDetails {
  /** The first record's sender: its model id and display name. */
  readonly agentId: string;
  readonly displayName: string | null;
  readonly reasoningEffort: string | null;
  readonly serviceTier: string | null;
  readonly envCredentialVar: string | null;
  /** The account the turn ran on, as its footer names it. */
  readonly profileLabel: string | null;
  readonly costUsd: number | null;
  readonly costEstimated: boolean;
}

/**
 * A variable name: what `envCredentialVar` is defined to hold, of any length
 * the record's schema accepts.
 */
const ENV_VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * An assistant record around the blocks the focused view is sent, or `null`
 * for one the focused view sends whole:
 *
 * - its identity, its turn and its harness (which decides how its errors
 *   show), always;
 * - its times: a running turn's record carries its start as its time, which
 *   a private streaming update moves on the original; a record of no turn
 *   keeps its own, which names its turn (`ts:`);
 * - the turn's details only as handed in: every record of a turn carries the
 *   same, so a change the details do not show leaves its bytes as they were;
 *   a cost only above zero, as the details show one;
 * - its blocks as handed in, copied, never shared;
 * - `null` when its credential variable is not a variable name: the details
 *   disclose that the sign-in was bypassed by naming it, which only the whole
 *   row can.
 *
 * A reduced reply carries only the image entries its visible Markdown uses.
 * Recovery replies still travel whole (`focused-turn.ts`).
 */
export function assistantEnvelopeCopy(
  record: AssistantRecord,
  blocks: readonly OpenContentBlock[],
  details: FocusedTurnDetails | null,
  live: boolean,
): AssistantRecord | null {
  const env = details?.envCredentialVar ?? null;
  if (env !== null && !ENV_VARIABLE_NAME.test(env)) return null;
  const cost = details?.costUsd ?? null;
  const costEstimated = details?.costEstimated ?? false;
  const label = details?.profileLabel ?? null;
  const copy: Every<AssistantRecord> = {
    role: "assistant",
    messageId: record.messageId,
    sender: assistantSenderCopy(record.sender, details),
    blocks: structuredClone([...blocks]),
    startedAt: record.startedAt,
    blocksVersion: undefined,
    timestamp:
      live && record.turnId !== null && record.startedAt !== null
        ? record.startedAt
        : record.timestamp,
    turnId: record.turnId,
    usage: cost !== null && cost > 0 ? costUsage(cost, costEstimated) : null,
    reasoningEffort: details?.reasoningEffort ?? null,
    serviceTier: details?.serviceTier ?? null,
    envCredentialVar: env,
    imageResolutions: replyImages(record, blocks),
    turnProfile: label === null ? undefined : labelledProfile(label),
    announcement: undefined,
    options: undefined,
    repliesTo: undefined,
    question: undefined,
    surface: undefined,
    feedbackDraft: undefined,
  };
  return copy;
}

type ReplyImage = AssistantRecord["imageResolutions"][number];

// Inspect only the reduced blocks on this record. A hidden text block can
// have resolved the same source, or a different file with the same name.
function replyImages(
  record: AssistantRecord,
  blocks: readonly OpenContentBlock[],
): ReplyImage[] {
  if (!record.imageResolutions?.length) return [];
  const used = new Set<ReplyImage>();
  for (const block of blocks) {
    const text = replyMarkdownOf(block);
    if (!text?.includes("![")) continue;
    for (const source of extractMarkdownImageSources(text)) {
      if (
        block.type === "tool_call" &&
        decodedLocalImageSource(source) === null
      )
        continue;
      const match = findAssistantImageResolution(
        record.imageResolutions,
        source,
        (entry) => entry,
      );
      if (match !== null) used.add(match);
    }
  }
  return record.imageResolutions
    .filter((entry) => used.has(entry))
    .map(replyImageCopy);
}

function replyMarkdownOf(block: OpenContentBlock): string | undefined {
  if (block.type === "tool_call") {
    const message = personMessageOf(block);
    if (message?.reached) return message.text;
  }
  if (
    block.type === "text" &&
    block.providerNotice === null &&
    block.browserSession === undefined
  )
    return block.text;
  return undefined;
}

function replyImageCopy(entry: ReplyImage): ReplyImage {
  const { source, canonicalSource, width, height } = entry;
  const identity = { source, canonicalSource, width, height };
  return (
    entry.state === "resolved"
      ? {
          ...identity,
          state: entry.state,
          attachmentHash: entry.attachmentHash,
          mediaType: entry.mediaType,
        }
      : {
          ...identity,
          state: entry.state,
          attachmentHash: null,
          mediaType: null,
        }
  ) satisfies Every<ReplyImage>;
}

type AssistantSender = AssistantRecord["sender"];

/**
 * An assistant's sender: its harness always, and the turn's model only with
 * its details. Never its reply routing or the message it answers.
 */
function assistantSenderCopy(
  sender: AssistantSender,
  details: FocusedTurnDetails | null,
): AssistantSender {
  const copy: Every<AssistantSender> = {
    type: "agent",
    harnessId: sender.harnessId,
    agentId: details?.agentId ?? NEUTRAL_ID,
    displayName: details?.displayName ?? null,
    reply: noReply(),
    inReplyTo: null,
  };
  return copy;
}

/** A turn's cost, the one use figure its details show. */
function costUsage(costUsd: number, costEstimated: boolean): TokenUsage {
  const copy: Every<TokenUsage> = {
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    cacheReadInputTokens: undefined,
    cacheCreationInputTokens: undefined,
    contextTokens: undefined,
    contextWindow: undefined,
    contextBaselineTokens: undefined,
    costUsd,
    costEstimated: costEstimated ? true : undefined,
  };
  return copy;
}

type TurnProfile = NonNullable<AssistantRecord["turnProfile"]>;

/**
 * The profile a turn ran on, as its label alone: the app names a recorded
 * profile by its label, so the profile's id is never needed.
 */
function labelledProfile(label: string): TurnProfile {
  const copy: Every<TurnProfile> = {
    profileId: NEUTRAL_ID,
    labelSnapshot: label,
  };
  return copy;
}
