import type { ArtifactObjectRef } from "@traycer/protocol/persistence/epic/artifacts";
import type {
  AgentMessageSend,
  ApprovalDecision,
  ChatRequestFieldValue,
  ChatRequestInput,
  ChatRequestSecret,
  ChatRequestSettlement,
  ChatRequestStamp,
  InterviewAnswer,
  InterviewDeliveryProjection,
  InterviewQuestion,
  InterviewQuestionOption,
  InterviewSelectionEvidence,
  InterviewSettlementAuthority,
  ToolCallArtifactStamp,
  ToolCallPersonReaction,
  ToolCallQuotedPersonMessage,
  ToolInputDetail,
} from "@traycer/protocol/persistence/epic/content-blocks";
import type { OpenContentBlock } from "@traycer/protocol/persistence/epic/open-harness-records";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import { pullRequestCallOf } from "@traycer/protocol/persistence/chat-transcript/pull-request-calls";
import { utf8ByteLength } from "@traycer/protocol/utils/text/utf8";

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

/** The name a tool call's copy carries: the bots view draws no tool's name. */
const NEUTRAL_TOOL_NAME = "tool";

/**
 * Tool names the app reads for the call's place, kept as they are: an image
 * generation is never nested in a card (`isSubagentChildSegment`).
 */
const STRUCTURAL_TOOL_NAMES = new Set(["image_generation"]);

/**
 * A tool call with nothing of the call but its identity, status and timing:
 * a neutral name, and every input, output and stamp neutral. The base of
 * every tool call copy, and the stand-in for a call the view reads nothing
 * of.
 */
export function neutralToolCallCopy(block: ToolCallBlock): ToolCallBlock {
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
  };
  return copy;
}

/**
 * The one card a tool call draws in the bots view (`projectToolSegment`'s
 * precedence): a request with a form or a secret, else a send to the person
 * (drawn when it completed without error, a failed one drawn as nothing),
 * else an artifact; `null` for a call that draws no card.
 */
type ToolCallPayload = "request" | "send" | "failedSend" | "artifact" | null;

function toolCallPayload(block: ToolCallBlock): ToolCallPayload {
  const request = block.request ?? null;
  if (request !== null && (request.input !== null || request.secret !== null)) {
    return "request";
  }
  const send = block.agentMessageSend ?? null;
  if (send !== null && send.receiverAgentId === COURIER_PERSON_RECIPIENT) {
    return block.status === "completed" && block.error === null
      ? "send"
      : "failedSend";
  }
  return (block.artifact ?? null) === null ? null : "artifact";
}

/**
 * A tool call as the focused view is sent it, read from the call alone: the
 * one card it draws (`toolCallPayload`), and the marks the bots view reads
 * of any call beside it:
 *
 * - a request: the request card's stamp, not the call's own input;
 * - a send that reached the person: its text and the message it quotes,
 *   never the reply routing (`responseId`, `expectReply`). A send to the
 *   person that did not reach them keeps only that it was one and that it
 *   failed, so the call still draws nothing; a send to anyone else is the
 *   agent's private work;
 * - an artifact: the artifact card's stamp;
 * - beside any of them, the bot's reaction (the mark and the message it is
 *   on) and, for a call that opened a pull request (`pull-request-calls.ts`),
 *   a create tool naming only the repository.
 *
 * A stamp a call carries but does not draw is not sent, so nothing hides
 * under the card the app draws: a displaced send to the person leaves an
 * empty send, and a displaced artifact an empty stamp, the markers the app's
 * nesting reads to lift a nested call out of its card.
 */
export function toolCallCopy(block: ToolCallBlock): ToolCallBlock {
  const payload = toolCallPayload(block);
  const request = block.request ?? null;
  const send = block.agentMessageSend ?? null;
  const artifact = block.artifact ?? null;
  const reaction = block.personReaction ?? null;
  const quoted = block.quotedPersonMessage;
  const pullRequest = pullRequestCallOf(block);
  return {
    ...neutralToolCallCopy(block),
    ...(pullRequest === null
      ? {}
      : {
          toolName: PULL_REQUEST_TOOL_NAME,
          inputDetail: repositoryFields(pullRequest.repository),
        }),
    error:
      payload === "failedSend" && block.error !== null ? SEND_FAILED : null,
    agentMessageSend:
      send === null || send.receiverAgentId !== COURIER_PERSON_RECIPIENT
        ? null
        : personSendCopy(payload === "send" ? send.message : ""),
    quotedPersonMessage:
      payload === "send" && quoted !== undefined
        ? quotedMessageCopy(quoted)
        : undefined,
    request:
      payload === "request" && request !== null
        ? requestStampCopy(request)
        : null,
    artifact:
      artifact === null
        ? null
        : payload === "artifact"
          ? artifactStampCopy(artifact)
          : artifactMarker(),
    personReaction: reaction === null ? undefined : reactionCopy(reaction),
  };
}

/**
 * What a displaced artifact stamp leaves: that the call carried one, and
 * nothing of it. The app's nesting reads only that a nested call carries an
 * artifact or a send to lift it out of its card; the card it draws is still
 * the one the copy carries.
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

/** A neutral value for an id a copy must carry but the app does not read. */
const NEUTRAL_ID = "-";

/** The error a failed send to the person carries in its copy. */
const SEND_FAILED = "The message was not sent.";

/** The tool name a pull request call's copy carries. */
const PULL_REQUEST_TOOL_NAME = "create_pull_request";

/** A send to the person with `message`, and no reply routing. */
function personSendCopy(message: string): AgentMessageSend {
  const copy: Every<AgentMessageSend> = {
    receiverAgentId: COURIER_PERSON_RECIPIENT,
    message,
    responseId: null,
    expectReply: false,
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
  };
  return copy;
}

type CommandBlock = Extract<OpenContentBlock, { readonly type: "command" }>;

/**
 * A command that opened a pull request (`pull-request-calls.ts`), as the
 * focused view is sent it: the same block kind (so nothing nests or lifts
 * differently), running only `gh pr create` with the repository it named;
 * `null` for any other command, which the focused view reads nothing of.
 */
export function pullRequestCommandStandIn(
  block: CommandBlock,
): CommandBlock | null {
  const call = pullRequestCallOf(block);
  if (call === null) return null;
  const copy: Every<CommandBlock> = {
    blockId: block.blockId,
    status: block.status,
    timestamp: block.timestamp,
    parentBlockId: block.parentBlockId,
    type: "command",
    command:
      call.repository === null
        ? "gh pr create"
        : `gh pr create --repo ${call.repository}`,
    cwd: null,
    exitCode: block.exitCode,
    backgroundTask: block.backgroundTask,
    stopped: block.stopped,
  };
  return copy;
}

type FieldsDetail = Extract<ToolInputDetail, { readonly kind: "fields" }>;
type FieldsEntry = FieldsDetail["entries"][number];

/** A pull request create tool's fields: the repository's owner and name only. */
function repositoryFields(repository: string | null): FieldsDetail | null {
  if (repository === null) return null;
  const [owner, repo] = repository.split("/");
  const entry = (key: string, label: string, value: string): FieldsEntry => {
    const copy: Every<FieldsEntry> = { key, label, value };
    return copy;
  };
  const detail: Every<FieldsDetail> = {
    kind: "fields",
    entries: [
      entry("owner", "Owner", owner),
      entry("repo", "Repository", repo),
    ],
  };
  return detail;
}
// ---------------------------------------------------------------------------
// Approvals, file edits, interviews
// ---------------------------------------------------------------------------

/**
 * A decided approval, and the permission an approval asked: the card shows
 * what was allowed or denied, input included. An approval that raised a
 * request is drawn as the request's permission card, which reads the
 * approval's call and the request's stamp but not the decision's reason, so
 * then only whether it was approved rides (it still marks the approval
 * decided).
 */
export function decidedApprovalCopy(block: ApprovalBlock): ApprovalBlock {
  const copy: Every<ApprovalBlock> = {
    blockId: block.blockId,
    status: block.status,
    timestamp: block.timestamp,
    parentBlockId: block.parentBlockId,
    type: "approval",
    toolName: block.toolName,
    description: block.description,
    inputSummary: block.inputSummary,
    inputDetail:
      block.inputDetail === null
        ? null
        : toolInputDetailCopy(block.inputDetail),
    decision:
      block.decision === null
        ? null
        : decisionCopy(block.decision, block.request === null),
    request: block.request === null ? null : requestStampCopy(block.request),
  };
  return copy;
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
  };
  return copy;
}

type CommandDetail = Extract<ToolInputDetail, { readonly kind: "command" }>;

/** A call's input as a decided approval's card shows it, each kind rebuilt. */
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
 * A file edit that asked permission, or one of the same approval's edits its
 * card lists: the path and the operation, never the change itself.
 */
export function fileEditCopy(block: FileChangeBlock): FileChangeBlock {
  const copy: Every<FileChangeBlock> = {
    blockId: block.blockId,
    status: block.status,
    timestamp: block.timestamp,
    parentBlockId: block.parentBlockId,
    type: "file_change",
    filePath: block.filePath,
    operation: block.operation,
    diffSource: block.diffSource,
    beforeHash: null,
    afterHash: null,
    additions: block.additions,
    deletions: block.deletions,
    reason: block.reason,
    request: block.request === null ? null : requestStampCopy(block.request),
  };
  return copy;
}

/**
 * A question the agent asked: its questions, the person's answers and
 * drafts, and how it settled. Not its free-form metadata, diagnostics or
 * extensions; a fork's unanswered copy keeps only that it is one.
 */
export function interviewCopy(block: InterviewBlock): InterviewBlock {
  const copy: Every<InterviewBlock> = {
    blockId: block.blockId,
    status: block.status,
    timestamp: block.timestamp,
    parentBlockId: block.parentBlockId,
    type: "interview",
    // The question card draws no tool's name.
    toolName: NEUTRAL_TOOL_NAME,
    title: null,
    description: null,
    questions: block.questions.map(questionCopy),
    answers: block.answers.map(answerCopy),
    error: block.error,
    metadata:
      block.metadata?.["forkedWithoutAnswer"] === true
        ? { forkedWithoutAnswer: true }
        : null,
    outcome: block.outcome,
    draftAnswers: block.draftAnswers.map(answerCopy),
    settlement:
      block.settlement === null
        ? null
        : settlementAuthorityCopy(block.settlement),
    diagnostics: [],
    delivery: block.delivery === null ? null : deliveryCopy(block.delivery),
    settlementExtensions: {},
  };
  return copy;
}

function questionCopy(question: InterviewQuestion): InterviewQuestion {
  const copy: Every<InterviewQuestion> = {
    questionId: question.questionId,
    question: question.question,
    header: question.header,
    options: question.options.map((option) => {
      const optionCopy: Every<InterviewQuestionOption> = {
        label: option.label,
        description: option.description,
        preview: option.preview,
      };
      return optionCopy;
    }),
    multiSelect: question.multiSelect,
    allowsCustomAnswer: question.allowsCustomAnswer,
  };
  return copy;
}

function answerCopy(answer: InterviewAnswer): InterviewAnswer {
  const copy: Every<InterviewAnswer> = {
    questionId: answer.questionId,
    question: answer.question,
    values: [...answer.values],
    notes: answer.notes,
    selection:
      answer.selection === null || answer.selection === undefined
        ? answer.selection
        : selectionCopy(answer.selection),
  };
  return copy;
}

function selectionCopy(
  selection: InterviewSelectionEvidence,
): InterviewSelectionEvidence {
  const copy: Every<InterviewSelectionEvidence> = {
    questionIndex: selection.questionIndex,
    optionIndices: [...selection.optionIndices],
    optionLabels: [...selection.optionLabels],
    customText: selection.customText,
  };
  return copy;
}

function settlementAuthorityCopy(
  settlement: InterviewSettlementAuthority,
): InterviewSettlementAuthority {
  const copy: Every<InterviewSettlementAuthority> = {
    settlementId: settlement.settlementId,
    source: settlement.source,
  };
  return copy;
}

function deliveryCopy(
  delivery: InterviewDeliveryProjection,
): InterviewDeliveryProjection {
  const copy: Every<InterviewDeliveryProjection> = {
    deliveryId: delivery.deliveryId,
    status: delivery.status,
    retryable: delivery.retryable,
    generation: delivery.generation,
  };
  return copy;
}
