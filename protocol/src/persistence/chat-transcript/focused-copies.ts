import type { ArtifactObjectRef } from "@traycer/protocol/persistence/epic/artifacts";
import type {
  ChatRequestInput,
  ChatRequestSettlement,
  ChatRequestStamp,
  ToolCallArtifactStamp,
  ToolCallPersonReaction,
  ToolCallQuotedPersonMessage,
} from "@traycer/protocol/persistence/epic/content-blocks";
import type { OpenContentBlock } from "@traycer/protocol/persistence/epic/open-harness-records";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import { pullRequestCallOf } from "@traycer/protocol/persistence/chat-transcript/pull-request-calls";
import { utf8ByteLength } from "@traycer/protocol/utils/text/utf8";

/**
 * # What of a record may reach the focused view
 *
 * The focused view is sent only what it shows. Every record it is sent is a
 * copy built here, field by field, by the kind of card the record draws. A
 * copy names EVERY field of its type, kept or replaced by a neutral value:
 * its literal is typed {@link Every}, so a field added to a record's schema
 * (an optional one too) fails to compile until it is given a decision here.
 * Nested values the focused view reads (a request's fields, a question's
 * options, a notice's receipt, a manifest's entries) are copied the same way.
 *
 * What each card reads is listed in `notes`: the focused feed's field
 * inventory. A field a person can open on that card is kept, even when it
 * holds the agent's words (a decided approval's input, an error's message, an
 * unchecked command's text): the focused view shows them on purpose.
 */

/** Every key of `T`, its optional ones included, with its own value type. */
type Every<T> = { readonly [K in keyof Required<T>]: T[K] };

type ToolCallBlock = Extract<OpenContentBlock, { readonly type: "tool_call" }>;
type TextBlock = Extract<OpenContentBlock, { readonly type: "text" }>;

/** The encoded size of a value as the focused view is sent it, in UTF-8 bytes. */
export function focusedEncodedBytes(value: unknown): number {
  return utf8ByteLength(JSON.stringify(value));
}

// ---------------------------------------------------------------------------
// Tool calls
// ---------------------------------------------------------------------------

/**
 * A tool call with nothing of the call but its identity and status: every
 * input, output and stamp neutral. The base of every tool call copy, and the
 * stand-in for a call the view reads nothing of.
 */
export function neutralToolCallCopy(block: ToolCallBlock): ToolCallBlock {
  const copy: Every<ToolCallBlock> = {
    blockId: block.blockId,
    status: block.status,
    timestamp: block.timestamp,
    parentBlockId: block.parentBlockId,
    type: "tool_call",
    toolName: block.toolName,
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
 * A tool call as the focused view is sent it, read from the call alone: every
 * stamp the bots view reads, each copied without its private fields, so the
 * app draws the copy exactly as it draws the call, its own precedence
 * included (a request with a form or secret, else a send that reached the
 * person, else an artifact; a reaction mark and a pull request's place on
 * any of them):
 *
 * - a send to the person: its text and the message it quotes, never the reply
 *   routing (`responseId`, `expectReply`); a send that failed keeps that it
 *   failed, not why. A send to anyone else is the agent's private work.
 * - a request: the request card's stamp, not the call's own input;
 * - an artifact: the artifact card's stamp;
 * - the bot's reaction: the mark and the message it is on;
 * - a call that opened a pull request (`pull-request-calls.ts`): a create
 *   tool naming only the repository.
 */
export function toolCallCopy(block: ToolCallBlock): ToolCallBlock {
  const send = block.agentMessageSend ?? null;
  const toPerson =
    send !== null && send.receiverAgentId === COURIER_PERSON_RECIPIENT;
  const request = block.request ?? null;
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
    error: toPerson && block.error !== null ? SEND_FAILED : null,
    agentMessageSend:
      send === null || !toPerson
        ? null
        : {
            receiverAgentId: send.receiverAgentId,
            message: send.message,
            responseId: null,
            expectReply: false,
          },
    quotedPersonMessage:
      toPerson && quoted !== undefined ? quotedMessageCopy(quoted) : undefined,
    request: request === null ? null : requestStampCopy(request),
    artifact: artifact === null ? null : artifactStampCopy(artifact),
    personReaction: reaction === null ? undefined : reactionCopy(reaction),
  };
}

/** The error a failed send to the person carries in its copy. */
const SEND_FAILED = "The message was not sent.";

/** The tool name a pull request call's copy carries. */
const PULL_REQUEST_TOOL_NAME = "create_pull_request";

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

function artifactStampCopy(
  stamp: ToolCallArtifactStamp,
): ToolCallArtifactStamp {
  const files: Record<string, Omit<ArtifactObjectRef, "status">> = {};
  for (const [path, ref] of Object.entries(stamp.manifest.files)) {
    files[path] = objectRefCopy(ref);
  }
  const copy: Every<ToolCallArtifactStamp> = {
    artifactId: stamp.artifactId,
    title: stamp.title,
    manifest: { files, capturedAt: stamp.manifest.capturedAt },
    // Where the artifact came from is not drawn; the card reads it live.
    originChatId: stamp.originChatId,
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

function requestStampCopy(stamp: ChatRequestStamp): ChatRequestStamp {
  const copy: Every<ChatRequestStamp> = {
    requestId: stamp.requestId,
    input: stamp.input === null ? null : requestInputCopy(stamp.input),
    secret:
      stamp.secret === null
        ? null
        : { name: stamp.secret.name, reason: stamp.secret.reason },
    settlement:
      stamp.settlement === null
        ? null
        : requestSettlementCopy(stamp.settlement),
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
        pick: field.pick,
      };
      return fieldCopy;
    }),
  };
  return copy;
}

type SettlementAnswer = ChatRequestSettlement["answers"][number];

function requestSettlementCopy(
  settlement: ChatRequestSettlement,
): ChatRequestSettlement {
  const copy: Every<ChatRequestSettlement> = {
    outcome: settlement.outcome,
    at: settlement.at,
    by: settlement.by,
    answers: settlement.answers.map((answer) => {
      const answerCopy: Every<SettlementAnswer> = {
        fieldId: answer.fieldId,
        value: answer.value,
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

function repositoryFields(
  repository: string | null,
): ToolCallBlock["inputDetail"] {
  if (repository === null) return null;
  const [owner, repo] = repository.split("/");
  return {
    kind: "fields",
    entries: [
      { key: "owner", label: "Owner", value: owner },
      { key: "repo", label: "Repository", value: repo },
    ],
  };
}
