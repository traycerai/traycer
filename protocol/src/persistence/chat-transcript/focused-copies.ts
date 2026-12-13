import type { ArtifactObjectRef } from "@traycer/protocol/persistence/epic/artifacts";
import type {
  AgentFailure,
  AgentMessageSend,
  ApprovalDecision,
  ChatRequestFieldValue,
  ChatRequestInput,
  ChatRequestSecret,
  ChatRequestSettlement,
  ChatRequestStamp,
  InterviewAnswer,
  InterviewQuestion,
  InterviewQuestionOption,
  InterviewSelectionEvidence,
  ProviderNoticeReceipt,
  ProviderNoticeReceiptStep,
  ToolCallArtifactStamp,
  ToolCallPersonReaction,
  ToolCallQuotedPersonMessage,
  ToolInputDetail,
} from "@traycer/protocol/persistence/epic/content-blocks";
import type {
  OpenChatEvent,
  OpenContentBlock,
  OpenMessage,
} from "@traycer/protocol/persistence/epic/open-harness-records";
import {
  approvalCardText,
  nameIsWholeInput,
} from "@traycer/protocol/host/agent/gui/approval-text";
import { courierAsksSimply } from "@traycer/protocol/host/agent/gui/courier-question-shape";
import {
  leafOf,
  relativeTo,
} from "@traycer/protocol/host/agent/gui/path-display";
import { deriveInterviewReviewModel } from "@traycer/protocol/host/agent/gui/interview-review-model";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import { pullRequestCallOf } from "@traycer/protocol/persistence/chat-transcript/pull-request-calls";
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
  };
  return copy;
}

function decidedLineSubject(block: ApprovalBlock): ApprovalSubject {
  return {
    toolName: block.toolName,
    description: block.toolName === null ? block.description : null,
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
  // (`nameIsWholeInput`), and otherwise heads with the description only when
  // `approvalCardText` makes it the headline.
  const descriptionDrawn =
    !nameIsWholeInput(block.toolName, detail) && text.headline !== null;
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
  };
  return copy;
}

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
    };
    settled = settledCopy;
  }
  const copy: Every<ChatRequestStamp> = {
    requestId: stamp.requestId,
    input: null,
    secret: null,
    settlement: settled,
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

/** A harness the notice copy names: the card reads no notice's harness. */
const NEUTRAL_NOTICE_HARNESS = "traycer";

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
    harnessId: NEUTRAL_NOTICE_HARNESS,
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
 *   ({@link errorCardText}).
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
      const text = errorCardText(row.code, row.message);
      return {
        ...base,
        // The row is the chat's own, not a turn's.
        turnId: null,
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
 * A person's message, as the focused view draws it: what they wrote,
 * attached and annotated, by whom and when. Not the session anchor (its
 * session ids and working folders); the one profile fact a deleted-profile
 * footer reads rides with the row instead.
 */
export function personRecordCopy(record: UserRecord): UserRecord {
  const copy: Every<UserRecord> = {
    role: "user",
    messageId: record.messageId,
    sender: senderCopy(record.sender),
    message: payloadCopy(record.message),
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

/**
 * The message that carries a person's answer to a request back to the agent:
 * its identity and sender only. The answer bubble is drawn from the request's
 * settlement; the message's own text is the instruction Traycer wrote for the
 * agent and is not drawn.
 */
export function requestAnswerRecordCopy(record: UserRecord): UserRecord {
  return {
    ...personRecordCopy(record),
    message: neutralPayload(record.message),
  };
}

type UserMessageSender = UserRecord["sender"];
type UserSender = Extract<UserMessageSender, { readonly type: "user" }>;
type AgentSender = AssistantRecord["sender"];
type AgentReply = AgentSender["reply"];
type UserPayload = UserRecord["message"];
type PersonPayload = Extract<UserPayload, { readonly kind: "user" }>;
type AgentPayload = Extract<UserPayload, { readonly kind: "agent" }>;
type SlackPayload = Extract<UserPayload, { readonly kind: "slack" }>;
type SlackAuthor = SlackPayload["author"];
type SlackOmission = SlackPayload["omitted"][number];
type JsonMark = NonNullable<JsonContent["marks"]>[number];

/** Who sent a person row: a person by id, or an agent by identity. */
function senderCopy(sender: UserMessageSender): UserMessageSender {
  // A person row from an agent is drawn only as a request answer, which
  // reads the agent's id alone.
  if (sender.type === "agent") return agentIdentityCopy(sender, null);
  const copy: Every<UserSender> = { type: "user", userId: sender.userId };
  return copy;
}

/**
 * An agent sender's identity: never its reply routing, which is the agent's
 * own private plumbing. The message it answers (`inReplyTo`) is an id.
 */
function agentSenderCopy(sender: AgentSender): AgentSender {
  return agentIdentityCopy(sender, sender.displayName);
}

/**
 * An agent sender's identity: its harness and id, and its display name where
 * it is drawn (a turn's "Model"). Never its reply routing or the message it
 * answers, which no card draws.
 */
function agentIdentityCopy(
  sender: AgentSender,
  displayName: string | null,
): AgentSender {
  const copy: Every<AgentSender> = {
    type: "agent",
    harnessId: sender.harnessId,
    agentId: sender.agentId,
    displayName,
    reply: noReply(),
    inReplyTo: null,
  };
  return copy;
}

function noReply(): AgentReply {
  const copy: Every<Extract<AgentReply, { readonly expectsReply: false }>> = {
    expectsReply: false,
  };
  return copy;
}

/**
 * A person row's message by its kind: a person's own (text, attachments and
 * annotations as the bubble draws them), a Slack one (with its author and
 * the files left behind), or an agent's, which the focused view draws
 * nothing of.
 */
function payloadCopy(payload: UserPayload): UserPayload {
  switch (payload.kind) {
    case "user": {
      const copy: Every<PersonPayload> = {
        kind: "user",
        content: jsonContentCopy(payload.content),
        browserAnnotations: payload.browserAnnotations.map(annotationCopy),
      };
      return copy;
    }
    case "slack": {
      const author: Every<SlackAuthor> = {
        displayName: payload.author.displayName,
        slackUserId: payload.author.slackUserId,
        traycerUserId: payload.author.traycerUserId,
      };
      const copy: Every<SlackPayload> = {
        kind: "slack",
        content: jsonContentCopy(payload.content),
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
    case "agent":
      return neutralPayload(payload);
  }
}

/** A message of the same kind with nothing in it, for a row drawn as its identity. */
function neutralPayload(payload: UserPayload): UserPayload {
  const content: Every<JsonContent> = {
    type: "doc",
    attrs: undefined,
    content: undefined,
    marks: undefined,
    text: undefined,
  };
  switch (payload.kind) {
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
    case "agent": {
      const copy: Every<AgentPayload> = {
        kind: "agent",
        content,
        fromAgentId: payload.fromAgentId,
        senderTitle: payload.senderTitle,
        senderHarnessId: payload.senderHarnessId,
        reply: noReply(),
      };
      return copy;
    }
  }
}

/**
 * A person's document as they wrote it, node by node. A node's and a mark's
 * attributes (a mention's id and label, an image's hash) are the document's
 * own, drawn as written; they are copied as JSON values, never by reference.
 */
function jsonContentCopy(node: JsonContent): JsonContent {
  const copy: Every<JsonContent> = {
    type: node.type,
    attrs: node.attrs === undefined ? undefined : jsonRecordCopy(node.attrs),
    content: node.content?.map(jsonContentCopy),
    marks: node.marks?.map((mark) => {
      const markCopy: Every<JsonMark> = {
        type: mark.type,
        attrs:
          mark.attrs === undefined ? undefined : jsonRecordCopy(mark.attrs),
      };
      return markCopy;
    }),
    text: node.text,
  };
  return copy;
}

function jsonRecordCopy(
  record: Record<string, unknown>,
): Record<string, unknown> {
  const parsed: unknown = JSON.parse(JSON.stringify(record));
  return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
    ? { ...parsed }
    : {};
}

type AnnotationRecord = PersonPayload["browserAnnotations"][number];
type CanvasAnnotation = Extract<
  AnnotationRecord,
  { readonly source: { readonly kind: "canvas" } }
>;
type BrowserAnnotation = Exclude<AnnotationRecord, CanvasAnnotation>;
type AnnotationCounts = AnnotationRecord["counts"];
type CanvasElement = CanvasAnnotation["elements"][number];

/**
 * An annotation as its card draws it: its id, comment, counts and image,
 * and where it was taken (a browser tab, a canvas board). Not the page's
 * address or title, nor the captured elements, which the browser card does
 * not draw; a canvas card draws only its first element's quote or name.
 */
function annotationCopy(annotation: AnnotationRecord): AnnotationRecord {
  const counts: Every<AnnotationCounts> = {
    elements: annotation.counts.elements,
    regions: annotation.counts.regions,
    strokes: annotation.counts.strokes,
  };
  if ("tabId" in annotation) {
    const source: Every<BrowserAnnotation["source"]> = {
      kind: "browser",
      tabId: annotation.source.tabId,
      sessionId: annotation.source.sessionId,
      origin: "",
      pageUrl: "",
      pageTitle: "",
    };
    const copy: Every<BrowserAnnotation> = {
      kind: "browser-annotation",
      annotationId: annotation.annotationId,
      tabId: annotation.tabId,
      sessionId: annotation.sessionId,
      origin: "",
      pageUrl: "",
      pageTitle: "",
      capturedAt: annotation.capturedAt,
      comment: annotation.comment,
      counts,
      elements: [],
      imageFileName: NEUTRAL_ID,
      imageHash: annotation.imageHash,
      droppedElementCount: annotation.droppedElementCount,
      source,
    };
    return copy;
  }
  const source: Every<CanvasAnnotation["source"]> = {
    kind: "canvas",
    artifactId: NEUTRAL_ID,
    boardPath: annotation.source.boardPath,
    canvasPage: null,
    artifactTitle: "",
  };
  const first = annotation.elements.at(0);
  const copy: Every<CanvasAnnotation> = {
    kind: "browser-annotation",
    annotationId: annotation.annotationId,
    source,
    capturedAt: annotation.capturedAt,
    comment: annotation.comment,
    counts,
    elements: first === undefined ? [] : [canvasElementCopy(first)],
    imageFileName: annotation.imageFileName === null ? null : NEUTRAL_ID,
    imageHash: annotation.imageHash,
    droppedElementCount: annotation.droppedElementCount,
  };
  return copy;
}

type ElementBox = CanvasElement["boundingBox"];
type ElementTextRange = NonNullable<CanvasElement["textRange"]>;

/** A canvas element as the card draws it: its quote, name or preview only. */
function canvasElementCopy(element: CanvasElement): CanvasElement {
  const boundingBox: Every<ElementBox> = {
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  };
  const range = element.textRange;
  let textRange: ElementTextRange | null = null;
  if (range !== null) {
    const rangeCopy: Every<ElementTextRange> = {
      start: range.start,
      end: range.end,
      quote: range.quote,
    };
    textRange = rangeCopy;
  }
  const copy: Every<CanvasElement> = {
    selector: "",
    tagName: "",
    elementId: null,
    classNames: [],
    textPreview: element.textPreview,
    ariaRole: null,
    accessibleName: element.accessibleName,
    boundingBox,
    computedStyles: [],
    sourceRange: null,
    tid: null,
    textRange,
  };
  return copy;
}

/** A variable name: what `envCredentialVar` is defined to hold, nothing else. */
const ENV_VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

/**
 * An assistant record around the blocks the focused view is sent: who ran the
 * turn and with what, as the bubble's turn details show it. A credential
 * variable that is not a bare variable name is dropped.
 */
export function assistantEnvelopeCopy(
  record: AssistantRecord,
  blocks: readonly OpenContentBlock[],
): AssistantRecord {
  const copy: Every<AssistantRecord> = {
    role: "assistant",
    messageId: record.messageId,
    sender: agentSenderCopy(record.sender),
    blocks: [...blocks],
    startedAt: record.startedAt,
    blocksVersion: undefined,
    timestamp: record.timestamp,
    turnId: record.turnId,
    usage: record.usage === null ? null : usageCopy(record.usage),
    reasoningEffort: record.reasoningEffort,
    serviceTier: record.serviceTier,
    envCredentialVar:
      record.envCredentialVar !== null &&
      ENV_VARIABLE_NAME.test(record.envCredentialVar)
        ? record.envCredentialVar
        : null,
    imageResolutions: [],
    turnProfile:
      record.turnProfile === undefined
        ? undefined
        : turnProfileCopy(record.turnProfile),
    announcement: undefined,
    options: undefined,
    repliesTo: undefined,
    question: undefined,
    surface: undefined,
    feedbackDraft: undefined,
  };
  return copy;
}

/** A turn's cost, the one use figure its details show. */
function usageCopy(usage: TokenUsage): TokenUsage {
  const copy: Every<TokenUsage> = {
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    cacheReadInputTokens: undefined,
    cacheCreationInputTokens: undefined,
    contextTokens: undefined,
    contextWindow: undefined,
    contextBaselineTokens: undefined,
    costUsd: usage.costUsd,
  };
  return copy;
}

type TurnProfile = NonNullable<AssistantRecord["turnProfile"]>;

/** The profile a turn ran on, as its footer names it. */
function turnProfileCopy(profile: TurnProfile): TurnProfile {
  const copy: Every<TurnProfile> = {
    profileId: profile.profileId,
    labelSnapshot: profile.labelSnapshot,
  };
  return copy;
}
