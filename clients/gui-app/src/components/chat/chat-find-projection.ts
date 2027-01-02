import { isReplyBubble } from "@traycer/protocol/persistence/chat-transcript/reply-bubble";
import { dashboardPreviewCall } from "@traycer/protocol/persistence/chat-transcript/dashboard-preview-call";
import { personMessageOf } from "@traycer/protocol/persistence/chat-transcript/person-message";
import { TRAYCER_SYSTEM_SENDER_AGENT_ID } from "@traycer/protocol/host/agent/system-sender";
import {
  inlineMessageFor,
  segmentsShownInTranscript,
} from "@/stores/chats/hidden-transcript-notices";
import {
  buildChatActivityTimeline,
  isMcpAppToolCall,
} from "@/components/chat/chat-activity-groups";
import {
  deriveA2AReceivedCollapsibleKey,
  deriveA2ASendCollapsibleKey,
  deriveActivityGroupCollapsibleKey,
  deriveInterviewCollapsibleKey,
  deriveSubagentCollapsibleKey,
  type ChatCollapsibleKey,
} from "@/components/chat/chat-collapsible-key";
import { deriveInterviewReviewModel } from "@traycer/protocol/host/agent/gui/interview-review-model";
import {
  cleanSubagentNotificationText,
  subagentHasChildText,
  subagentProgressItems,
} from "@/components/chat/segments/subagent-display";
import { autoJudgeUnattendedDenialText } from "@/components/chat/segments/auto-judge-unattended-denial-display";
import { isUncheckedCommandNotice } from "@/components/chat/segments/unchecked-command-notice";
import {
  conversationErrorText,
  transcriptErrorText,
} from "@/components/chat/segments/error-row-words";
import {
  pastEventFindUnitId,
  pastEventsOf,
} from "@/components/chat/segments/past-events";
import { proposalFindUnitId } from "@/components/chat/segments/proposal-card-text";
import {
  approvalSubject,
  listeningAsk,
  answeredCallSubject,
  changeCardFindTexts,
  approvalReasonFindUnitId,
  decidedApprovalCall,
  denialNote,
  permissionCardFindTexts,
  secretCardFindTexts,
} from "@/components/chat/segments/request-card-text";
import { uncheckedCommandOf } from "@traycer/protocol/host/agent/gui/unchecked-command";
import {
  postDeliveryText,
  postFindUnitId,
} from "@/components/chat/segments/connector-post-words";
import { genericToolImageCaption } from "@/components/chat/segments/image-result-presentation";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ThreadStartMessage } from "@traycer/protocol/host/epic/thread-starts";
import type { BrowserAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import { externalBatchContent } from "@/components/chat/external-batch-content";
import {
  missedIncidentsOf,
  type MissedIncidents,
} from "@/components/chat/missed-incidents";
import {
  drawnExternalEvent,
  drawnTriedEvent,
  externalBatchLine,
  externalEventLines,
  externalHeadText,
  externalNoteSentence,
  isExternalNoteLine,
  omittedSlackFileNames,
  slackSenderName,
  userMessageShownSentAt,
} from "@/components/chat/external-sender-label";
import { sentMessageParts } from "@/components/chat/sent-message-parts";
import { currentBuyingOffer } from "@/lib/buying/buying-offer";
import { withinOffer } from "@/lib/buying/purchase-sentences";
import { mentionChipLabel } from "@/lib/composer/mentions/attachments";
import type { ImageGenerationResult } from "@traycer/protocol/persistence/epic/content-blocks";
import {
  rowPaintsNothing,
  singleSpecialSegment,
} from "@/components/chat/chat-special-segment";
import type { FoldedOutsideRows } from "@/components/courier/courier-outside-folds";
import { segmentKey } from "@/stores/chats/segment-block-ids";
import { assistantTurnPartIndexes } from "@/components/chat/chat-turn-parts";
import {
  assistantTurnPartCuts,
  assistantTurnPartKey,
} from "@/stores/chats/assistant-turn-parts";
import { parseTraycerNextStepsMarkdown } from "@/markdown/traycer-next-steps";
import { attachedCommentText } from "@/lib/composer/attached-comments";
import {
  sentPrQuotes,
  type AttachedPrQuote,
} from "@/lib/composer/attached-pr-quotes";
import { drawnComposerText } from "@/components/chat/composer/content-renderer/drawn-composer-text";
import { COURIER_QUOTE_BLOCKS_SHOWN } from "@/components/courier/courier-reply-quote";
import { segmentStepLabel } from "@/lib/chat/todo-status-tones";
import {
  PLAN_PREVIEW_STEP_LIMIT,
  planCardSubtitle,
  planFallbackMarkdown,
  planHeadline,
} from "@/components/chat/segments/plan-display";
import {
  normalizeSearchableText,
  searchableLine,
} from "@/lib/find-engine/searchable-text";
import { collapseToSingleLine } from "@/lib/text/format-single-line";
import { toolHeaderLine } from "@traycer/protocol/host/agent/gui/tool-input-summary";
import { isThinkingShown } from "@/stores/layout/layout-store";
import { answeredQuestionFindTexts } from "@/components/courier/courier-answered-question";
import {
  courierExchangeOf,
  namedExchangePeers,
} from "@/components/courier/courier-bot-exchanges";
import { courierDocumentsOf } from "@/components/courier/courier-documents";
import { courierIncidentsOf } from "@/components/courier/courier-incidents";
import {
  courierDocumentsLayout,
  documentsNamedIn,
} from "@/components/courier/courier-documents-rows";
import {
  courierDocumentsListFindUnitId,
  courierLineFindUnitId,
  courierThreadFindUnitId,
  THREAD_OPENING_FIND_ID,
} from "@/components/courier/courier-find-units";
import { isCourierLine } from "@/components/courier/courier-lines";
import {
  connectorLineText,
  courierConnectorLineOf,
  drawnConnectorLine,
  isConnectorLineOnly,
  type DrawnConnectorLine,
} from "@/components/courier/courier-connector-lines";
import { drawnPlaceLine } from "@/components/courier/courier-places";
import type { CourierNames } from "@/components/courier/use-courier-names";
import type { ThreadOpening } from "@/components/courier/use-thread-opening";
import { courierSkillChangesOf } from "@/components/courier/courier-skills";
import {
  courierFailure,
  courierFailuresOf,
  failedRow,
  rowsFoldedIntoFailure,
  type CourierFailure,
} from "@/components/courier/courier-failures";
import { rowsNamedOn } from "@/components/courier/courier-transcript-projection";
import {
  questionBodyFindUnitId,
  questionLabelFindUnitId,
  questionTitleFindUnitId,
} from "@/components/chat/segments/question-find-units";
import {
  questionAnswerWords,
  settledFieldValue,
} from "@/components/chat/segments/request-question-values";
import { drawnAnswerText } from "@/components/chat/segments/answer-mention-doc";
import { skillsLineNames } from "@/components/chat/segments/skills-line-find";
import type { AgentSkillChange } from "@/components/chat/segments/skill-change-standing";
import { workerSkillChanges } from "@/components/chat/segments/worker-skills";
import { requestIdOfAnswerMessage } from "@/components/chat/segments/use-request-session";
import type { ReadProposalFindText } from "@/components/chat/segments/use-proposal-find-text";
import {
  webhookRequestFindText,
  webhookRequestParts,
} from "@/components/chat/segments/webhook/webhook-request-parts";
import type {
  ChatRequestInput,
  ChatRequestSettlement,
  ChatRequestStamp,
} from "@traycer/protocol/persistence/epic/content-blocks";
import type { DrawnReplyQuoteReader } from "@/components/chat/drawn-reply-quote";
import type {
  ActivityGroupModel,
  ChatActivityTimelineItem,
} from "@/components/chat/chat-activity-groups";
import type {
  ChatMessage as ChatMessageModel,
  CommandSegment,
  FileChangeSegment,
  InterviewSegment,
  MessageSegment,
  PlanSegmentModel,
  ApprovalSegment,
  SubagentSegment,
  ToolSegment,
} from "@/stores/composer/chat-store";

export interface ChatFindRow {
  readonly messageId: string;
  /**
   * The persisted records this row renders - the row id for a user row; for
   * an assistant slice every record its turn folds (`turnMessageIds`), or
   * the one `persistentMessageId`, with those of the rows whose names its
   * first line took in. What an index hit names, so it is how a hydrated hit
   * finds its rows.
   */
  readonly recordIds: ReadonlyArray<string>;
  readonly units: ReadonlyArray<ChatFindUnit>;
}

export interface ChatFindUnit {
  readonly unitId: string;
  readonly text: string;
  readonly owningChain: ReadonlyArray<ChatCollapsibleKey>;
  /**
   * The LIST ROW that paints this unit, when it is not the message's own row.
   *
   * A long assistant turn is drawn as several list items, so the row find has
   * to scroll to for a match is the part holding the match, not the turn's
   * first row. An activity line can also split a part around a card.
   */
  readonly rowKey?: string;
}

/** What every unit is read with, whichever card it is in. */
export interface ChatFindUnitReading {
  readonly outsideBotName?: string;
  readonly tileInstanceId: string;
  /** The drawn text of a message's Markdown; see `DrawnMarkdownTexts`. */
  readonly markdownText: (markdown: string) => string;
  /** A file's path as a permission card shows it, under the chat's folder. */
  readonly shownPath: (path: string) => string;
  readonly courierNames: CourierNames;
  /** The words the proposal card draws, including edits to a trigger or webhook. */
  readonly proposalText: ReadProposalFindText;
}

/**
 * How the transcript is being DRAWN, which Find has to mirror exactly: hidden
 * thinking and hidden notices have no painted text to match, and a turn drawn
 * as several list rows needs its units to name the row that paints them.
 */
interface ChatFindRendering extends Omit<
  ChatFindUnitReading,
  "tileInstanceId"
> {
  readonly pieces?: FoldedOutsideRows["pieces"] | undefined;
  readonly hideReasoning: boolean;
  readonly queuePauseReasonProtocolSupported: boolean | null;
  /**
   * The SAME decision `transcriptListRows` was given. A transcript that is not
   * split draws one row per turn under the message's own key, and a unit
   * carrying a part key there would send a hit to a row the list never built.
   */
  readonly splitLongTurns: boolean;
  /**
   * How a person's reply is drawn where its quote is a strip of the author and
   * one line (`useDrawnReplyQuoteReader`); `null` where a quote is drawn whole
   * in the message.
   */
  readonly drawnReplyQuote: DrawnReplyQuoteReader | null;
  /**
   * Whether a message is drawn as a bot conversation draws it, where some
   * cards differ from the full transcript's.
   */
  readonly isBotConversationRow: (message: ChatMessageModel) => boolean;
}

/** The rendering, and what one row reads of the others. */
interface ChatFindReading extends ChatFindRendering, ChatFindUnitReading {
  /** An answer bubble's words by its row id; see `requestAnswerReader`. */
  readonly answerWords: (messageId: string) => string | null;
}

const NO_PART_CUTS: readonly string[] = [];

const NO_UNITS: ReadonlyArray<ChatFindUnit> = [];

/**
 * Search the view's original messages before folding. Closed conversations
 * still have matches, while the previews and counts add none.
 */
export function buildChatFindRows(
  messages: ReadonlyArray<ChatMessageModel>,
  tileInstanceId: string,
  /**
   * The renderer's live promotion set, threaded in verbatim. Find must group
   * runs exactly as the renderer does: a unit id and owning chain are both
   * derived from the group a segment lands in, so a projection that grouped
   * differently would emit ids no element carries and chains that open the
   * wrong disclosure - matches counted but impossible to paint or navigate to.
   */
  promotedToolBlockIds: ReadonlySet<string>,
  rendering: ChatFindRendering,
): ReadonlyArray<ChatFindRow> {
  const reading: ChatFindReading = {
    ...rendering,
    tileInstanceId,
    answerWords: requestAnswerReader(messages),
  };
  return messages.map((message) => {
    // A row the tile withholds (`rowPaintsNothing`: a person's reaction, which
    // is a mark under the message it names) has no text to paint a hit on.
    const units = rowPaintsNothing(message)
      ? NO_UNITS
      : originalUnits(message, promotedToolBlockIds, reading);
    return {
      messageId: message.id,
      recordIds: [
        message,
        ...rowsNamedOn(message),
        ...rowsFoldedIntoFailure(message),
      ].flatMap(
        (row) => row.turnMessageIds ?? [row.persistentMessageId ?? row.id],
      ),
      units,
    };
  });
}

/** The top of a thread's conversation, above its `firstRowKey`. */
export function threadOpeningFindRow(
  opening: ThreadOpening,
  firstRowKey: string,
  reading: ChatFindUnitReading,
): ChatFindRow {
  const { title, message } = opening;
  return {
    messageId: THREAD_OPENING_FIND_ID,
    recordIds: [],
    units: compactUnits([
      chatFindUnit({
        unitId: THREAD_OPENING_FIND_ID,
        text: [title, ...threadStartMessageText(message, reading)].join("\n"),
        owningChain: [],
      }),
    ]).map((unit) => ({ ...unit, rowKey: firstRowKey })),
  };
}

function threadStartMessageText(
  message: ThreadStartMessage | null,
  reading: ChatFindUnitReading,
): ReadonlyArray<string> {
  if (message === null) return [];
  return message.from === "bot"
    ? textSegmentSearchText(
        { markdown: message.text, isStreaming: false },
        reading,
      )
    : [message.text];
}

/** What `TextSegment` paints of Markdown: its next-step blocks' prose and steps, and the rest as rendered. */
function textSegmentSearchText(
  segment: { readonly markdown: string; readonly isStreaming: boolean },
  reading: ChatFindUnitReading,
): ReadonlyArray<string> {
  return parseTraycerNextStepsMarkdown(
    segment.markdown,
    segment.isStreaming,
  ).flatMap((part) =>
    part.kind === "markdown"
      ? [reading.markdownText(part.markdown)]
      : [
          reading.markdownText(part.prose),
          ...part.options.map((option) => searchableLine(option.prompt)),
        ],
  );
}

/** The steps `ReplyNextSteps` draws under a bot's message to the person. */
function nextStepsSearchUnit(
  segment: Extract<MessageSegment, { kind: "tool" | "text" }>,
  parentChain: ReadonlyArray<ChatCollapsibleKey>,
): ChatFindUnit | null {
  return chatFindUnit({
    unitId: chatFindNextStepsUnitId(segmentKey(segment)),
    text: (segment.nextSteps ?? []).map(searchableLine).join("\n"),
    owningChain: parentChain,
  });
}

export function chatFindMessageContentUnitId(messageId: string): string {
  return `message:${messageId}:content`;
}

/** The strip of a reply's quote, above the message's own content. */
export function chatFindReplyQuoteUnitId(messageId: string): string {
  return `message:${messageId}:reply-quote`;
}

/** Who sent a message from another app, above it. */
export function chatFindMessageSenderUnitId(messageId: string): string {
  return `message:${messageId}:sender`;
}

/** The names of the files a Slack message left behind, under it. */
export function chatFindOmittedFilesUnitId(messageId: string): string {
  return `message:${messageId}:omitted-files`;
}

/** The notes a person made on a page or canvas, above their message. */
export function chatFindAnnotationsUnitId(messageId: string): string {
  return `message:${messageId}:annotations`;
}

/** The quotes from pull requests a person attached, above their message. */
export function chatFindPrQuotesUnitId(messageId: string): string {
  return `message:${messageId}:pr-quotes`;
}

/** The next steps a bot's message to the person offers, under it. */
export function chatFindNextStepsUnitId(segmentId: string): string {
  return `next-steps:${segmentId}`;
}

export function chatFindSegmentUnitId(segmentId: string): string {
  return `segment:${segmentId}`;
}

/** The line a call draws about one of the bot's services. */
export function chatFindConnectorLineUnitId(segmentId: string): string {
  return `segment:${segmentId}:connector-line`;
}

/** The command a background command's card folds away. */
export function chatFindBackgroundCommandUnitId(segmentId: string): string {
  return `tool:${segmentId}:background-command`;
}

export function chatFindToolImageGalleryUnitId(segmentId: string): string {
  return `tool:${segmentId}:image-gallery`;
}

export function chatFindActivityGroupChildHeaderUnitId(
  groupId: string,
  segmentId: string,
): string {
  return `activity-group:${groupId}:child:${segmentId}:header`;
}

export function chatFindSubagentHeaderUnitId(renderId: string): string {
  return `subagent:${renderId}:header`;
}

export function chatFindSubagentBodyUnitId(renderId: string): string {
  return `subagent:${renderId}:body`;
}

export function chatFindSubagentResultUnitId(renderId: string): string {
  return `subagent:${renderId}:result`;
}

/** The one find row an open-as-chat view projects while it is open. */
export function subagentChatFindRowId(cardId: string): string {
  return `subagent-chat:${cardId}`;
}

export function chatFindSubagentChatTaskUnitId(cardId: string): string {
  return `subagent-chat:${cardId}:task`;
}

export function chatFindSubagentChatResultUnitId(cardId: string): string {
  return `subagent-chat:${cardId}:result`;
}

/**
 * Find's rows while an open-as-chat view covers the transcript: ONE row, the
 * open card's conversation exactly as `SubagentChatView` draws it - the task
 * bubble, the conversation (the same units the card's own body projects, but
 * rooted at the view, so no card collapsible sits in front of them), then the
 * Result panel when the view shows one. The transcript underneath is not
 * searched: what a reader can see is the open conversation. `null` (the card
 * left the loaded transcript) searches nothing.
 */
export function buildSubagentChatFindRows(
  card: SubagentSegment | null,
  reading: ChatFindUnitReading,
): ReadonlyArray<ChatFindRow> {
  if (card === null) return [];
  const cardId = segmentKey(card);
  // Mirrors the view: no Result panel once the conversation has text.
  const shownResult = subagentHasChildText(card.children) ? null : card.result;
  return [
    {
      messageId: subagentChatFindRowId(cardId),
      // A synthetic row over one card's conversation, not a persisted record:
      // a match here confirms no index hit (the card's scope never asks the
      // index anyway - see `use-chat-find-controller.ts`).
      recordIds: [],
      units: [
        ...compactUnits([
          chatFindUnit({
            unitId: chatFindSubagentChatTaskUnitId(cardId),
            text: cleanSubagentNotificationText(card.task) ?? "",
            owningChain: [],
          }),
        ]),
        ...subagentConversationSearchUnits(card, [], reading),
        ...compactUnits([
          shownResult === null
            ? null
            : chatFindUnit({
                unitId: chatFindSubagentChatResultUnitId(cardId),
                text: reading.markdownText(shownResult),
                owningChain: [],
              }),
          toolImageGallerySearchUnit(cardId, card.toolImageResults, []),
        ]),
      ],
    },
  ];
}

export function chatFindGoalUnitId(blockId: string): string {
  return `goal:${blockId}`;
}

export function chatFindA2ASendBodyUnitId(segmentId: string): string {
  return `a2a-send:${segmentId}:body`;
}

export function chatFindA2AReceivedBodyUnitId(messageId: string): string {
  return `a2a-received:${messageId}:body`;
}

/**
 * Read each split part as the timeline draws it, even when the line hides it.
 * In particular a post on either side of an approval has its own row and
 * activity group. The line and its previews are never additional matches.
 */
function originalUnits(
  message: ChatMessageModel,
  promoted: ReadonlySet<string>,
  reading: ChatFindReading,
): ReadonlyArray<ChatFindUnit> {
  const pieces = reading.pieces;
  if (!pieces?.size || message.role !== "assistant")
    return chatFindUnitsForMessage(message, promoted, reading);
  const cuts = reading.splitLongTurns
    ? assistantTurnPartCuts(message.segments)
    : NO_PART_CUTS;
  const keys = [
    message.id,
    ...cuts.map((_, i) => assistantTurnPartKey(message.id, cuts, i + 1)),
  ];
  if (!keys.some((key) => pieces.has(key)))
    return chatFindUnitsForMessage(message, promoted, reading);

  const intact = keys.every((key) => pieces.has(key))
    ? null
    : Map.groupBy(
        chatFindUnitsForMessage(message, promoted, reading),
        (unit) => unit.rowKey ?? message.id,
      );
  return keys.flatMap((key) => {
    const split = pieces.get(key);
    if (!split) return intact?.get(key) ?? NO_UNITS;
    return split.flatMap((row) =>
      chatFindUnitsForMessage(row.model, promoted, reading).map((unit) => ({
        ...unit,
        rowKey: row.key,
      })),
    );
  });
}

function botBubbleUnits(
  segment: MessageSegment,
  units: ReadonlyArray<ChatFindUnit>,
  reading: ChatFindUnitReading,
): ReadonlyArray<ChatFindUnit> {
  // CourierTextDelivery omits the success mark in an outside conversation.
  const delivery =
    segment.kind === "text" && segment.connectorPost?.status === "posted"
      ? postFindUnitId(segment.id, "delivery")
      : null;
  const visible =
    delivery === null
      ? units
      : units.filter((unit) => unit.unitId !== delivery);
  return [...visible, ...threadChipUnits(segment.id, reading)];
}

function chatFindUnitsForMessage(
  message: ChatMessageModel,
  promotedToolBlockIds: ReadonlySet<string>,
  rendering: ChatFindReading,
): ReadonlyArray<ChatFindUnit> {
  // A message a bot or a thread sent this chat, drawn as a line naming it.
  if (isCourierLine(message)) return courierLineUnits(message, rendering);
  if (message.role === "assistant") {
    const turnState = message.runState === null ? "complete" : "active";
    const settled = settledCardSegmentIds(message);
    // The renderer's own list: the hidden notices go before grouping, exactly
    // as `AssistantMessageBody` drops them.
    const shown = segmentsShownInTranscript(
      message.segments,
      rendering.queuePauseReasonProtocolSupported,
    );
    const timeline = buildChatActivityTimeline(shown, {
      turnState,
      promotedToolBlockIds,
      hideReasoning: rendering.hideReasoning,
    });
    const botConversation = rendering.isBotConversationRow(message);
    const unitsOf = (
      item: ChatActivityTimelineItem,
    ): ReadonlyArray<ChatFindUnit> => {
      if (botConversation && item.kind === "segment") {
        if (item.segment.kind === "interview") {
          const card = {
            cardId: item.segment.id,
            texts: answeredQuestionFindTexts(item.segment),
          };
          return foldingCardUnits(card, rendering, []);
        }
        const proposal =
          item.segment.kind === "tool"
            ? rendering.proposalText(item.segment)
            : null;
        if (proposal !== null) {
          const card = proposalCard(item.segment.id, proposal);
          return foldingCardUnits(card, rendering, []);
        }
        if (item.segment.kind === "error") {
          const failures = courierFailuresOf(item.segment) ?? [
            courierFailure(failedRow(message), item.segment),
          ];
          const card = {
            cardId: chatFindSegmentUnitId(item.segment.id),
            texts: failures.map(failureFindText),
          };
          return foldingCardUnits(card, rendering, []);
        }
        // Its failure holds its words.
        if (segmentKey(item.segment) === settled?.noticeId) return NO_UNITS;
      }
      const units =
        settled !== null && item.kind === "segment"
          ? settledCardSearchUnits(item.segment, settled, rendering)
          : timelineItemSearchUnits(item, rendering);
      const isBotBubble =
        botConversation &&
        item.kind === "segment" &&
        isReplyBubble(item.segment);
      return isBotBubble
        ? botBubbleUnits(item.segment, units, rendering)
        : units;
    };
    const cuts = rendering.splitLongTurns
      ? assistantTurnPartCuts(message.segments)
      : NO_PART_CUTS;
    if (cuts.length === 0) return timeline.flatMap(unitsOf);
    // Which part of the turn each item lands in, so a match scrolls to the
    // list row that actually paints it. The renderer slices its own timeline
    // the same way; see `chat-turn-parts.ts`.
    const partIndexes = assistantTurnPartIndexes(timeline, cuts);
    return timeline.flatMap((item, index) => {
      const rowKey = assistantTurnPartKey(message.id, cuts, partIndexes[index]);
      return unitsOf(item).map((unit) => ({ ...unit, rowKey }));
    });
  }

  // Of the messages Traycer sends the agent, a person's answer to a question
  // draws as their own words; any other draws as a line that is
  // `data-find-skip`.
  if (
    message.role === "user" &&
    message.agentSenderInfo?.agentId === TRAYCER_SYSTEM_SENDER_AGENT_ID
  ) {
    return compactUnits([
      chatFindUnit({
        unitId: chatFindMessageContentUnitId(message.id),
        text: rendering.answerWords(message.id) ?? "",
        owningChain: [],
      }),
    ]);
  }

  if (message.role === "user" && message.agentSenderInfo !== null) {
    return compactUnits([
      chatFindUnit({
        unitId: chatFindA2AReceivedBodyUnitId(message.id),
        text: rendering.markdownText(message.content),
        owningChain: [
          deriveA2AReceivedCollapsibleKey(rendering.tileInstanceId, message.id),
        ],
      }),
    ]);
  }

  // A synthesized row whose single segment is a setup-card / forked-chat-link
  // / imported-chat-marker
  // renders that segment's own find anchor and no content block (the render side
  // is renderSpecialSegment in chat-message.tsx; both key off the shared
  // singleSpecialSegment predicate), so index the segment.
  const specialSegment = singleSpecialSegment(message.segments);
  if (specialSegment !== null) {
    return segmentSearchUnits(specialSegment, rendering, []);
  }

  return rendering.isBotConversationRow(message)
    ? [
        ...personMessageSearchUnits(message, rendering),
        ...threadChipUnits(message.id, rendering),
      ]
    : personMessageSearchUnits(message, rendering);
}

/**
 * One failed turn of a bot's conversation: what the provider said, under its
 * reason, or what routing says of the turn it could not save.
 */
function failureFindText({ error, settled }: CourierFailure): {
  readonly unitId: string;
  readonly text: string;
} {
  if (settled !== null) {
    const { title, message } = settled.notice;
    return {
      unitId: chatFindSegmentUnitId(settled.id),
      text: [title, message ?? ""].join("\n"),
    };
  }
  return {
    unitId: chatFindSegmentUnitId(error.id),
    text: withinOffer(conversationErrorText(error), currentBuyingOffer()),
  };
}

/** The names on a quiet line of a bot's conversation. */
function courierLineUnits(
  item: { readonly id: string },
  reading: ChatFindUnitReading,
): ReadonlyArray<ChatFindUnit> {
  const { ofChat, ofDocument } = reading.courierNames;
  const lineUnit = (names: ReadonlyArray<string>): ChatFindUnit | null =>
    chatFindUnit({
      unitId: courierLineFindUnitId(item.id),
      text: names.map(searchableLine).join("\n"),
      owningChain: [],
    });
  const exchange = courierExchangeOf(item);
  if (exchange !== null)
    return compactUnits([lineUnit(namedExchangePeers(exchange).map(ofChat))]);
  const documents = courierDocumentsOf(item)?.documents ?? null;
  if (documents !== null) {
    const { rows, list } = courierDocumentsLayout(documents);
    const onlyInList = list
      .filter(({ namedInLine }) => !namedInLine)
      .map(({ document }) => searchableLine(ofDocument(document)));
    // A match on a document the line only counts opens its list.
    const card = {
      cardId: item.id,
      texts: [
        {
          unitId: courierDocumentsListFindUnitId(item.id),
          text: onlyInList.join("\n"),
        },
      ],
    };
    return [
      ...compactUnits([lineUnit(documentsNamedIn(rows).map(ofDocument))]),
      ...foldingCardUnits(card, reading, []),
    ];
  }
  const connectorLine = courierConnectorLineOf(item);
  if (connectorLine !== null) {
    return compactUnits([
      connectorLineSearchUnit(item.id, connectorLine, reading, []),
    ]);
  }
  const skillChanges = courierSkillChangesOf(item);
  return skillChanges === null
    ? []
    : skillsLineUnits(item.id, skillChanges, reading);
}

/** The names on a line about changed skills. */
function skillsLineUnits(
  lineId: string,
  changes: readonly AgentSkillChange[],
  reading: ChatFindUnitReading,
): ReadonlyArray<ChatFindUnit> {
  const { names, counts } = skillsLineNames(changes);
  const line = {
    unitId: chatFindSegmentUnitId(lineId),
    text: names.map(searchableLine).join("\n"),
  };
  // A match on names the line only counts shows them under it.
  return counts
    ? foldingCardUnits({ cardId: lineId, texts: [line] }, reading, [])
    : compactUnits([chatFindUnit({ ...line, owningChain: [] })]);
}

/** The chips of the threads started from a message or bubble, under it. */
function threadChipUnits(
  anchorId: string,
  reading: ChatFindUnitReading,
): ReadonlyArray<ChatFindUnit> {
  return compactUnits(
    reading.courierNames.threadsFrom(anchorId).map((thread) =>
      chatFindUnit({
        unitId: courierThreadFindUnitId(thread.threadId),
        text: [thread.title, thread.newest].map(searchableLine).join("\n"),
        owningChain: [],
      }),
    ),
  );
}

/** A card that folds its words away. A match opens it by `cardId` (`useCardFind`). */
interface FoldingCard {
  readonly cardId: string;
  readonly texts: ReadonlyArray<{
    readonly unitId: string;
    readonly text: string;
  }>;
}

function foldingCardUnits(
  card: FoldingCard,
  reading: ChatFindUnitReading,
  parentChain: ReadonlyArray<ChatCollapsibleKey>,
): ReadonlyArray<ChatFindUnit> {
  const owningChain = [
    ...parentChain,
    deriveInterviewCollapsibleKey(reading.tileInstanceId, card.cardId),
  ];
  return compactUnits(
    card.texts.map((entry) => chatFindUnit({ ...entry, owningChain })),
  );
}

function proposalCard(blockId: string, text: string): FoldingCard {
  return {
    cardId: blockId,
    texts: [{ unitId: proposalFindUnitId(blockId), text }],
  };
}

/**
 * The card a segment is, where it asks the person for something or proposes
 * it; `null` for any other segment.
 */
function requestCard(
  segment: MessageSegment,
  reading: ChatFindUnitReading,
): FoldingCard | null {
  if (segment.kind === "approval" && segment.request !== undefined) {
    const { change, requestId, settlement } = segment.request;
    const subject = approvalSubject(segment);
    return {
      cardId: requestId,
      texts:
        change === undefined
          ? permissionCardFindTexts(requestId, subject, settlement)
          : changeCardFindTexts(requestId, change, subject),
    };
  }
  if (segment.kind === "file_change" && segment.request !== undefined) {
    const { requestId, settlement } = segment.request.stamp;
    const subject = {
      kind: "fileEdit",
      paths: segment.request.paths.map(reading.shownPath),
      operation: segment.operation,
    } as const;
    return {
      cardId: requestId,
      texts: permissionCardFindTexts(requestId, subject, settlement),
    };
  }
  return segment.kind === "tool" ? toolCard(segment, reading) : null;
}

/** A line of the app's own words over text it folds away. */
function textCard(
  segment: MessageSegment,
  reading: ChatFindUnitReading,
): FoldingCard | null {
  const unitId = chatFindSegmentUnitId(segment.id);
  if (segment.kind === "compaction") {
    const { status, summary, notApplied, error } = segment;
    const failure = notApplied ? null : error;
    const text =
      status === "completed" ? reading.markdownText(summary ?? "") : failure;
    return { cardId: unitId, texts: [{ unitId, text: text ?? "" }] };
  }
  if (
    segment.kind === "provider_notice" &&
    isUncheckedCommandNotice(segment.id)
  ) {
    const text = uncheckedCommandOf(segment.message ?? null);
    return { cardId: unitId, texts: [{ unitId, text }] };
  }
  const past = segment.kind === "tool" ? pastEventsOf(segment) : null;
  if (past !== null) {
    return {
      cardId: segmentKey(segment),
      texts: past.events.map((event) => ({
        unitId: pastEventFindUnitId(segmentKey(segment), event.id),
        text: searchableLine(event.title),
      })),
    };
  }
  if (segment.kind === "tool" && segment.managedCommand !== null) {
    const { inputDetail, managedCommand } = segment;
    const commandUnitId = chatFindBackgroundCommandUnitId(segment.id);
    const asked = inputDetail?.kind === "command" ? inputDetail.command : "";
    const text =
      managedCommand.event === "restarted"
        ? managedCommand.effectiveCommand
        : asked;
    return {
      cardId: commandUnitId,
      texts: [
        { unitId, text: searchableLine(managedCommand.description) },
        { unitId: commandUnitId, text },
      ],
    };
  }
  return null;
}

function toolCard(
  segment: ToolSegment,
  reading: ChatFindUnitReading,
): FoldingCard | null {
  if (segment.request === undefined) {
    const proposal = reading.proposalText(segment);
    return proposal === null ? null : proposalCard(segment.id, proposal);
  }
  const { input, listening, requestId, secret, settlement } = segment.request;
  if (secret !== null) {
    return { cardId: requestId, texts: secretCardFindTexts(requestId, secret) };
  }
  if (listening !== undefined) {
    const subject = { kind: "listening", listening } as const;
    return {
      cardId: requestId,
      texts: permissionCardFindTexts(requestId, subject, settlement),
    };
  }
  return input === null
    ? null
    : {
        cardId: requestId,
        texts: questionCardTexts(requestId, input, settlement, reading),
      };
}

/** What `RequestQuestionCard` draws of a question, by the unit it is drawn in. */
function questionCardTexts(
  requestId: string,
  input: ChatRequestInput,
  settlement: ChatRequestSettlement | null,
  reading: ChatFindUnitReading,
): ReadonlyArray<{ readonly unitId: string; readonly text: string }> {
  return [
    { unitId: questionTitleFindUnitId(requestId), text: input.title ?? "" },
    ...input.fields.flatMap((field, index) => {
      const typed =
        settlement === null
          ? null
          : (settledFieldValue(settlement, field)?.text ?? null);
      return [
        {
          unitId: questionLabelFindUnitId(requestId, index),
          text: field.label,
        },
        {
          unitId: questionBodyFindUnitId(requestId, index),
          text: [
            field.details === null ? "" : reading.markdownText(field.details),
            ...field.options.flatMap((option) => [
              option.label,
              option.description ?? "",
            ]),
            drawnAnswerText(typed ?? ""),
            field.pick?.text ?? "",
          ].join("\n"),
        },
      ];
    }),
  ];
}

/**
 * The words an answer's bubble draws, read from the request the rows hold it
 * under; `null` for one whose request is not among them, which the bubble
 * cannot name either. The requests are gathered on the first answer asked
 * about, so a chat with none walks nothing.
 */
function requestAnswerReader(
  messages: ReadonlyArray<ChatMessageModel>,
): (messageId: string) => string | null {
  let answers: ReadonlyMap<string, string> | null = null;
  return (messageId) => {
    const requestId = requestIdOfAnswerMessage(messageId);
    if (requestId === null) return null;
    answers ??= new Map(
      messages.flatMap((message) =>
        message.segments.flatMap((segment) => {
          const answer = requestAnswerOf(segment);
          return answer === null ? [] : [answer];
        }),
      ),
    );
    return answers.get(requestId) ?? null;
  };
}

/** The request `segment` raised, and its answer as `RequestAnswerWords` draws it. */
function requestAnswerOf(
  segment: MessageSegment,
): readonly [requestId: string, words: string] | null {
  if (segment.kind === "file_change" && segment.request !== undefined) {
    return permissionAnswer(segment.request.stamp, segment.filePath);
  }
  if (segment.kind === "approval" && segment.request !== undefined) {
    const { listening } = segment.request;
    return permissionAnswer(
      segment.request,
      listening === undefined
        ? answeredCallSubject(segment)
        : listeningAsk(listening),
    );
  }
  if (segment.kind !== "tool" || segment.request === undefined) return null;
  const { input, requestId, secret, settlement } = segment.request;
  if (settlement === null) return null;
  if (secret !== null) return [requestId, secret.name];
  return input === null
    ? null
    : [requestId, questionAnswerWords(input, settlement)];
}

function permissionAnswer(
  { requestId, settlement }: ChatRequestStamp,
  subject: string,
): readonly [requestId: string, words: string] | null {
  if (settlement === null) return null;
  return [
    requestId,
    [searchableLine(subject), denialNote(settlement)].join("\n"),
  ];
}

/**
 * The words of the card a message draws in place of its text, one line above
 * the other: an event's, one the person has the bot try, or many incidents'.
 */
function eventCardText(message: ChatMessageModel): string | null {
  const { externalMessage } = message;
  // The facts of an event the person has the bot try name its day as seen now.
  const tried = drawnTriedEvent(message);
  if (tried !== null) return searchableLine(tried.title);
  if (externalMessage === undefined) return null;
  const incidents = courierIncidentsOf(message);
  if (incidents !== null) {
    return [
      ...incidents.shown.flatMap(({ title, facts }) => [title, facts]),
      incidents.more,
    ].join("\n");
  }
  const event = drawnExternalEvent(message);
  if (event === null) return null;
  const { title, facts } = externalEventLines(
    externalMessage.sender,
    event,
    userMessageShownSentAt(message),
  );
  return [title, facts].join("\n");
}

/** The open incidents' titles, the line of the resolved ones, and theirs under it. */
function missedIncidentsUnits(
  messageId: string,
  missed: MissedIncidents,
  reading: ChatFindReading,
): ReadonlyArray<ChatFindUnit> {
  const titles = (incidents: MissedIncidents["open"]) =>
    incidents.map(({ id, title }) => ({
      unitId: pastEventFindUnitId(messageId, id),
      text: searchableLine(title),
    }));
  return [
    ...compactUnits([
      ...titles(missed.open).map((title) =>
        chatFindUnit({ ...title, owningChain: [] }),
      ),
      chatFindUnit({
        unitId: chatFindMessageSenderUnitId(messageId),
        text: missed.resolvedLine ?? "",
        owningChain: [],
      }),
    ]),
    ...foldingCardUnits(
      { cardId: messageId, texts: titles(missed.resolved) },
      reading,
      [],
    ),
  ];
}

/** A message drawn by `UserMessageBody`: its content, and what stands around it. */
function personMessageSearchUnits(
  message: ChatMessageModel,
  rendering: ChatFindReading,
): ReadonlyArray<ChatFindUnit> {
  // Every other user/system message renders its own words as ONE anchor
  // (message:{id}:content) via UserMessageBody - never per-segment anchors. Its
  // `text` segments mirror that content, so also projecting them would
  // double-count every match with a phantom unit that has no anchor to paint.
  // Project the content unit alone so the count matches what actually renders.
  const sender = chatFindUnit({
    unitId: chatFindMessageSenderUnitId(message.id),
    text: messageSenderText(message, rendering),
    owningChain: [],
  });
  if (isExternalNoteLine(message)) return compactUnits([sender]);
  // A reply's quote is drawn apart, one line of it: the rest of what it quotes
  // is on screen only at the message it answers.
  const replyQuote = rendering.drawnReplyQuote?.(message) ?? null;
  const { externalMessage, slackMessage } = message;
  const cardText = eventCardText(message);
  if (cardText !== null) {
    return compactUnits([
      chatFindUnit({
        unitId: chatFindMessageContentUnitId(message.id),
        text: cardText,
        owningChain: [],
      }),
    ]);
  }
  const missed = missedIncidentsOf(message);
  if (missed !== null)
    return missedIncidentsUnits(message.id, missed, rendering);
  const batchLine = externalBatchLine(message);
  if (batchLine !== null) {
    return [
      ...compactUnits([
        chatFindUnit({
          unitId: chatFindMessageSenderUnitId(message.id),
          text: batchLine,
          owningChain: [],
        }),
      ]),
      ...foldingCardUnits(
        {
          cardId: message.id,
          texts: [
            {
              unitId: chatFindMessageContentUnitId(message.id),
              text: personMessageText(
                message,
                externalBatchContent(message.structuredContent),
                rendering,
              ),
            },
          ],
        },
        rendering,
        [],
      ),
    ];
  }
  const { quotes, text } = sentPrQuotes(
    replyQuote?.rest ?? message.structuredContent,
  );
  return compactUnits([
    sender,
    replyQuote === null
      ? null
      : chatFindUnit({
          unitId: chatFindReplyQuoteUnitId(message.id),
          // On two lines, as the strip draws them: no match spans both.
          text: [replyQuote.author, replyQuote.line].join("\n"),
          owningChain: [],
        }),
    chatFindUnit({
      unitId: chatFindAnnotationsUnitId(message.id),
      text: (message.browserAnnotations ?? []).map(annotationText).join("\n"),
      // Several comments fold into one card.
      owningChain: [
        deriveInterviewCollapsibleKey(
          rendering.tileInstanceId,
          chatFindAnnotationsUnitId(message.id),
        ),
      ],
    }),
    chatFindUnit({
      unitId: chatFindPrQuotesUnitId(message.id),
      text: quotes.map(prQuoteText).join("\n"),
      // Several quotes fold into one card.
      owningChain: [
        deriveInterviewCollapsibleKey(
          rendering.tileInstanceId,
          chatFindPrQuotesUnitId(message.id),
        ),
      ],
    }),
    chatFindUnit({
      unitId: chatFindMessageContentUnitId(message.id),
      text: personMessageText(message, text, rendering),
      // A long message is folded past its first lines.
      owningChain: [
        deriveInterviewCollapsibleKey(
          rendering.tileInstanceId,
          chatFindMessageContentUnitId(message.id),
        ),
      ],
    }),
    slackMessage === undefined || externalMessage !== undefined
      ? null
      : chatFindUnit({
          unitId: chatFindOmittedFilesUnitId(message.id),
          text: omittedSlackFileNames(slackMessage),
          owningChain: [],
        }),
  ]);
}

function messageSenderText(
  message: ChatMessageModel,
  rendering: ChatFindReading,
): string {
  const external = message.externalMessage;
  if (external === undefined)
    return message.slackMessage === undefined
      ? ""
      : slackSenderName(message.slackMessage);
  const { note, webhook } = external;
  if (webhook !== undefined) return webhookRequestParts(webhook).name;
  if (note === undefined) return externalHeadText(external);
  const { who, words } = externalNoteSentence(
    external,
    note,
    rendering.outsideBotName ?? "the bot",
    message.content,
  );
  return who === null ? words : `${who} ${words}`;
}

/** An attached comment's card, whose fixed words find leaves out. */
function annotationText(record: BrowserAnnotationRecord): string {
  const { text, detail } = attachedCommentText(record);
  return [text, detail]
    .filter((line) => line !== null)
    .map(searchableLine)
    .join("\n");
}

/** A quote's card, line by line as it draws them. */
function prQuoteText({ slug, text, origin }: AttachedPrQuote): string {
  return normalizeSearchableText(
    [text, [slug, origin].filter((part) => part !== null).join(" · ")].join(
      "\n",
    ),
  );
}

function personMessageText(
  message: ChatMessageModel,
  content: JsonContent | null,
  rendering: ChatFindRendering,
): string {
  const webhook = message.externalMessage?.webhook;
  if (webhook !== undefined)
    return webhookRequestFindText(webhookRequestParts(webhook));
  // Drawn as sent, on its own lines (`SlackMessageDisplayView`).
  if (message.slackMessage !== undefined) return message.content;
  if (content === null)
    return searchableLine(
      sentMessageParts(message.content, message.attachments)
        .map((part) =>
          part.kind === "text" ? part.text : mentionChipLabel(part.mention),
        )
        .join(""),
    );
  return drawnComposerText(
    content,
    rendering.isBotConversationRow(message)
      ? COURIER_QUOTE_BLOCKS_SHOWN
      : Number.POSITIVE_INFINITY,
  );
}

/**
 * The two segments a settled routing card paints as one, or `null` when the
 * row has no such card (`ChatMessage.routingSettledNoticeId`, set only beside
 * the anchor).
 */
function settledCardSegmentIds(
  message: ChatMessageModel,
): { readonly noticeId: string; readonly anchorId: string } | null {
  const noticeId = message.routingSettledNoticeId ?? null;
  const anchorId = message.manualRungAnchorId ?? null;
  if (noticeId === null || anchorId === null) return null;
  return { noticeId, anchorId };
}

/**
 * Find units for a row whose settled card absorbs its notice and anchor error.
 *
 * The card paints the notice's title and message in the notice's own unit,
 * and nothing of the error or the notice's detail rows - those travel only in
 * the Report issue payload - so the notice indexes exactly those two strings
 * and the error indexes nothing. Indexing either the way their standalone rows
 * do would count matches the highlighter has no text to paint.
 */
function settledCardSearchUnits(
  segment: MessageSegment,
  settled: { readonly noticeId: string; readonly anchorId: string },
  reading: ChatFindUnitReading,
): ReadonlyArray<ChatFindUnit> {
  if (segmentKey(segment) === settled.anchorId) return [];
  if (
    segmentKey(segment) === settled.noticeId &&
    segment.kind === "provider_notice"
  ) {
    return compactUnits([
      chatFindUnit({
        unitId: chatFindSegmentUnitId(settled.noticeId),
        text: [segment.title, segment.message ?? ""].join(" "),
        owningChain: [],
      }),
    ]);
  }
  return segmentSearchUnits(segment, reading, []);
}

function timelineItemSearchUnits(
  item: ChatActivityTimelineItem,
  reading: ChatFindUnitReading,
): ReadonlyArray<ChatFindUnit> {
  if (item.kind === "segment") {
    return segmentSearchUnits(item.segment, reading, []);
  }
  // The sandbox card paints live state and is `data-find-skip`.
  if (item.kind === "sandbox_group") return [];
  if (item.kind === "worker_skills")
    return skillsLineUnits(item.id, workerSkillChanges(item.segments), reading);
  if (item.kind === "promoted_subagent") {
    const renderId = item.renderId;
    return subagentSegmentSearchUnits({
      segment: item.segment,
      renderId,
      parentChain: [],
      ownKey: deriveSubagentCollapsibleKey(reading.tileInstanceId, renderId),
      reading,
    });
  }
  return activityGroupSearchUnits(item.group, reading, []);
}

/**
 * `parentChain` is every collapsible a reader must open to reach the group: none
 * at the top level, the owning card's body chain for a group inside a subagent's
 * conversation.
 */
function activityGroupSearchUnits(
  group: ActivityGroupModel,
  reading: ChatFindUnitReading,
  parentChain: ReadonlyArray<ChatCollapsibleKey>,
): ReadonlyArray<ChatFindUnit> {
  const groupKey = deriveActivityGroupCollapsibleKey(
    reading.tileInstanceId,
    group.id,
  );
  // A match opens the group, and each of these rows is then drawn.
  return group.segments.flatMap((segment) =>
    activityGroupChildSearchUnits({
      segment,
      groupId: group.id,
      groupChain: [...parentChain, groupKey],
      reading,
    }),
  );
}

interface ActivityGroupChildSearchUnitsArgs {
  readonly segment: ActivityGroupModel["segments"][number];
  readonly groupId: string;
  readonly groupChain: ReadonlyArray<ChatCollapsibleKey>;
  readonly reading: ChatFindUnitReading;
}

function activityGroupChildSearchUnits(
  args: ActivityGroupChildSearchUnitsArgs,
): ReadonlyArray<ChatFindUnit> {
  const { segment, groupId, groupChain, reading } = args;
  if (segment.kind === "subagent") {
    const renderId = segmentKey(segment);
    return subagentSegmentSearchUnits({
      segment,
      renderId,
      parentChain: groupChain,
      ownKey: deriveSubagentCollapsibleKey(reading.tileInstanceId, renderId),
      reading,
    });
  }
  if (segment.kind === "tool" && segment.agentMessageSend !== null) {
    return compactUnits([
      chatFindUnit({
        unitId: chatFindA2ASendBodyUnitId(segment.id),
        text: reading.markdownText(segment.agentMessageSend.message),
        owningChain: [
          ...groupChain,
          deriveA2ASendCollapsibleKey(reading.tileInstanceId, segment.id),
        ],
      }),
    ]);
  }

  if (segment.kind === "approval") {
    return decidedApprovalUnits(
      segment,
      chatFindActivityGroupChildHeaderUnitId(groupId, segment.id),
      groupChain,
      reading,
    );
  }

  return compactUnits([
    chatFindUnit({
      unitId: chatFindActivityGroupChildHeaderUnitId(groupId, segment.id),
      text: activityGroupChildHeaderSearchText(segment).join("\n"),
      owningChain: groupChain,
    }),
    segment.kind === "tool"
      ? genericToolImageGallerySearchUnit(segment, groupChain)
      : null,
  ]);
}

function chatFindUnit(args: {
  readonly unitId: string;
  readonly text: string;
  readonly owningChain: ReadonlyArray<ChatCollapsibleKey>;
}): ChatFindUnit | null {
  const text = normalizeSearchableText(args.text);
  if (text.length === 0) return null;
  return {
    unitId: args.unitId,
    text,
    owningChain: args.owningChain,
  };
}

function compactUnits(
  units: ReadonlyArray<ChatFindUnit | null>,
): ReadonlyArray<ChatFindUnit> {
  return units.filter((unit): unit is ChatFindUnit => unit !== null);
}

/** `parentChain`: see `activityGroupSearchUnits`. */
function segmentSearchUnits(
  segment: MessageSegment,
  reading: ChatFindUnitReading,
  parentChain: ReadonlyArray<ChatCollapsibleKey>,
): ReadonlyArray<ChatFindUnit> {
  if (isCourierLine(segment)) return courierLineUnits(segment, reading);
  if (segment.kind === "interview") {
    return interviewSearchUnits(segment, reading);
  }
  if (segment.kind === "autonomous_resume") {
    return goalUnits(segment, parentChain);
  }
  if (segment.kind === "subagent") {
    const renderId = segmentKey(segment);
    return subagentSegmentSearchUnits({
      segment,
      renderId,
      parentChain,
      ownKey: deriveSubagentCollapsibleKey(reading.tileInstanceId, renderId),
      reading,
    });
  }
  if (segment.kind === "tool" && segment.agentMessageSend !== null) {
    return compactUnits([
      chatFindUnit({
        unitId: chatFindA2ASendBodyUnitId(segment.id),
        text: reading.markdownText(segment.agentMessageSend.message),
        // A message to the person is plain text, with no card to open.
        owningChain:
          personMessageOf(segment) !== null
            ? parentChain
            : [
                ...parentChain,
                deriveA2ASendCollapsibleKey(reading.tileInstanceId, segment.id),
              ],
      }),
      nextStepsSearchUnit(segment, parentChain),
      connectorLineSearchUnit(
        segment.id,
        drawnConnectorLine(segment.connectorLine),
        reading,
        parentChain,
      ),
    ]);
  }
  const card = requestCard(segment, reading) ?? textCard(segment, reading);
  if (card !== null) return foldingCardUnits(card, reading, parentChain);
  if (segment.kind === "approval") {
    return decidedApprovalUnits(
      segment,
      chatFindSegmentUnitId(segment.id),
      parentChain,
      reading,
    );
  }
  if (segment.kind === "tool") {
    return toolSearchUnits(segment, reading, parentChain);
  }

  return compactUnits([
    chatFindUnit({
      unitId: chatFindSegmentUnitId(
        segment.kind === "text" ? segmentKey(segment) : segment.id,
      ),
      text: segmentSearchText(segment, reading).join("\n"),
      owningChain: parentChain,
    }),
    segment.kind === "text" ? nextStepsSearchUnit(segment, parentChain) : null,
    ...(segment.kind === "text" && segment.connectorPost
      ? postDetails(segment.id, segment.connectorPost, reading, parentChain)
      : []),
  ]);
}

function postDetails(
  blockId: string,
  post: NonNullable<ToolSegment["connectorPost"]>,
  reading: ChatFindUnitReading,
  owningChain: ReadonlyArray<ChatCollapsibleKey>,
): ReadonlyArray<ChatFindUnit | null> {
  return [
    chatFindUnit({
      unitId: postFindUnitId(blockId, "files"),
      text: post.files.join(", "),
      owningChain,
    }),
    chatFindUnit({
      unitId: postFindUnitId(blockId, "delivery"),
      text: postDeliveryText(post, reading.outsideBotName ?? "the bot"),
      owningChain,
    }),
  ];
}

/** A call's own card, or the text of the post it made. */
function toolSearchUnits(
  segment: ToolSegment,
  reading: ChatFindUnitReading,
  parentChain: ReadonlyArray<ChatCollapsibleKey>,
): ReadonlyArray<ChatFindUnit> {
  const post = segment.connectorPost;
  const text =
    post === undefined
      ? toolSegmentSearchText(segment)
      : textSegmentSearchText(
          { markdown: post.text ?? "", isStreaming: false },
          reading,
        );
  const unitId = chatFindSegmentUnitId(segment.id);
  const owningChain =
    post === undefined
      ? parentChain
      : [
          ...parentChain,
          deriveInterviewCollapsibleKey(reading.tileInstanceId, unitId),
        ];
  return compactUnits([
    chatFindUnit({
      unitId,
      text: text.join("\n"),
      owningChain,
    }),
    genericToolImageGallerySearchUnit(segment, parentChain),
    connectorLineSearchUnit(
      segment.id,
      drawnConnectorLine(segment.connectorLine),
      reading,
      parentChain,
    ),
    ...(post === undefined
      ? []
      : postDetails(segment.id, post, reading, owningChain)),
  ]);
}

/** What a call says about one of the bot's services (`CourierConnectorLine`). */
function connectorLineSearchUnit(
  segmentId: string,
  line: DrawnConnectorLine | null,
  reading: ChatFindUnitReading,
  owningChain: ReadonlyArray<ChatCollapsibleKey>,
): ChatFindUnit | null {
  return line === null
    ? null
    : chatFindUnit({
        unitId: chatFindConnectorLineUnitId(segmentId),
        text: connectorLineText(line, reading.courierNames.botName),
        owningChain,
      });
}

/** The goals a turn was started for, which the person wrote. */
function goalUnits(
  segment: Extract<MessageSegment, { kind: "autonomous_resume" }>,
  owningChain: ReadonlyArray<ChatCollapsibleKey>,
): ReadonlyArray<ChatFindUnit> {
  return compactUnits(
    segment.triggers.map(({ blockId, codexGoal }) =>
      chatFindUnit({
        unitId: chatFindGoalUnitId(blockId),
        text: searchableLine(codexGoal?.objective ?? ""),
        owningChain,
      }),
    ),
  );
}

/** A decided approval's line, and the reason under it, which a match opens. */
function decidedApprovalUnits(
  segment: ApprovalSegment,
  lineUnitId: string,
  parentChain: ReadonlyArray<ChatCollapsibleKey>,
  reading: ChatFindUnitReading,
): ReadonlyArray<ChatFindUnit> {
  const reasonUnitId = approvalReasonFindUnitId(lineUnitId);
  return compactUnits([
    chatFindUnit({
      unitId: lineUnitId,
      text: decidedApprovalCall(segment),
      owningChain: parentChain,
    }),
    chatFindUnit({
      unitId: reasonUnitId,
      text: segment.decision?.reason ?? "",
      owningChain: [
        ...parentChain,
        deriveInterviewCollapsibleKey(reading.tileInstanceId, reasonUnitId),
      ],
    }),
  ]);
}

function genericToolImageGallerySearchUnit(
  segment: ToolSegment,
  owningChain: ReadonlyArray<ChatCollapsibleKey>,
): ChatFindUnit | null {
  if (
    segment.imageResults.length === 0 ||
    segment.toolName === "image_generation" ||
    segment.agentMessageSend !== null ||
    segment.managedCommand !== null ||
    segment.artifact !== null ||
    isMcpAppToolCall(segment)
  ) {
    return null;
  }
  return toolImageGallerySearchUnit(
    segment.id,
    segment.imageResults,
    owningChain,
  );
}

function toolImageGallerySearchUnit(
  segmentId: string,
  imageResults: ReadonlyArray<ImageGenerationResult>,
  owningChain: ReadonlyArray<ChatCollapsibleKey>,
): ChatFindUnit | null {
  if (imageResults.length === 0) return null;
  return chatFindUnit({
    unitId: chatFindToolImageGalleryUnitId(segmentId),
    text: imageResults
      .map((result, index) => genericToolImageCaption(result, index))
      .join("\n"),
    owningChain,
  });
}

function interviewSearchUnits(
  segment: InterviewSegment,
  reading: ChatFindUnitReading,
): ReadonlyArray<ChatFindUnit> {
  if (segment.status === "streaming") return [];
  const model = deriveInterviewReviewModel({
    blockId: segment.id,
    status: segment.status,
    questions: segment.questions,
    answers: segment.answers,
    draftAnswers: segment.draftAnswers,
    outcome: segment.outcome,
    settlement: segment.settlement,
    error: segment.error,
    delivery: segment.delivery,
    forkedWithoutAnswer: segment.forkedWithoutAnswer,
  });
  // Historical interview details live behind the card disclosure. Every field
  // therefore owns the same force-open chain as the rendered card, including
  // the summary (which remains mounted both before and after expansion).
  const owningChain = [
    deriveInterviewCollapsibleKey(reading.tileInstanceId, segment.id),
  ];
  return model.searchableFields.map((field) => ({
    unitId: field.unitId,
    text: field.text,
    owningChain,
  }));
}

// The branch count mirrors the persisted chat segment taxonomy.
// eslint-disable-next-line complexity
function segmentSearchText(
  segment: MessageSegment,
  reading: ChatFindUnitReading,
): ReadonlyArray<string> {
  switch (segment.kind) {
    case "text":
      return textSegmentSearchText(segment, reading);
    case "tool":
      return toolSegmentSearchText(segment);
    case "file_change":
      return fileChangeSegmentSearchText(segment);
    case "command":
      return commandSegmentSearchText(segment);
    case "subagent":
      return subagentBodySearchText(segment);
    case "approval":
    case "compaction":
    case "interview":
      // Drawn as units of their own.
      return [];
    case "artifact_operation":
      return [searchableLine(segment.title ?? "")];
    case "plan":
      return planSegmentSearchText(segment);
    case "todo":
      return todoSegmentSearchText(segment);
    case "error":
      return [withinOffer(transcriptErrorText(segment), currentBuyingOffer())];
    case "provider_notice":
      return [providerNoticeSearchText(segment)];
    case "forked-chat-link":
      return [
        normalizeSearchableText(`Forked from ${segment.sourceChatTitle}`),
      ];
    case "auto-judge-unattended-denial":
      // The one line the row paints, through the row's own formatter - the
      // rule and reason are IN that string, so indexing them separately would
      // count matches the highlighter has no text to paint.
      return [
        normalizeSearchableText(
          autoJudgeUnattendedDenialText({
            rule: segment.rule,
            reason: segment.reason,
          }),
        ),
      ];
    case "auto-judge-notice":
    case "autonomous_resume":
    case "file_change_group":
    case "imported-chat-marker":
    case "reasoning":
    case "setup-card":
      // The app's own words, or text that is not drawn where find can light it.
      return [];
    default: {
      const _exhaustive: never = segment;
      void _exhaustive;
      return [];
    }
  }
}

function activityGroupChildHeaderSearchText(
  segment: ActivityGroupModel["segments"][number],
): ReadonlyArray<string> {
  switch (segment.kind) {
    case "tool":
      return toolSegmentSearchText(segment);
    case "command":
      return commandSegmentSearchText(segment);
    case "file_change":
      return fileChangeSegmentSearchText(segment);
    case "approval":
    case "subagent":
      // Each has units of its own.
      return [];
    case "autonomous_resume":
    case "reasoning":
      return [];
    default: {
      const _exhaustive: never = segment;
      void _exhaustive;
      return [];
    }
  }
}

function toolSegmentSearchText(segment: ToolSegment): ReadonlyArray<string> {
  // A stamped setup card paints live setup state and is `data-find-skip`.
  if (segment.sandboxSetupProposal !== undefined) return [];
  // A proposal's card and a request's have units of their own.
  if (
    segment.connectorProposal !== undefined ||
    segment.deferredTriggerProposal !== undefined ||
    segment.triggerProposal !== undefined ||
    segment.request !== undefined
  )
    return [];
  // So does a dashboard preview: what it says is read live.
  if (dashboardPreviewCall(segment) !== null) return [];
  // A place given to an agent names what others wrote or are called.
  if (drawnPlaceLine(segment.connectorLine) !== null) return [];
  // A quiet line the computer wrote draws no tool card of its own; `connectorLineSearchUnit` counts the line.
  if (isConnectorLineOnly(segment)) return [];
  // A page row paints nothing find can reach: its document is inside a
  // sandboxed frame, and the row's own chrome is `data-find-skip`.
  if (segment.artifact !== null) return [];
  // A skill card is found as an artifact card is: by its name.
  if (segment.skillChange !== undefined)
    return [searchableLine(segment.skillChange.name)];
  // The same for an app row: the app is a sandboxed document too.
  if (isMcpAppToolCall(segment)) return [];
  // Its name and its command are units of its card (`textCard`).
  if (segment.managedCommand !== null) return [];
  // Its card shows the picture, and what was asked for in a fold.
  if (segment.toolName === "image_generation") return [];
  if (segment.agentMessageSend !== null) {
    // The header's "Sent message" label is screen-reader-only, so it is not
    // indexed: a find hit on it would highlight nothing. The collapsed
    // preview is what actually paints - its whole text, which `line-clamp-2`
    // cuts at the row's width (`AgentMessagePreview`), so the index carries the
    // same text the preview element does.
    return [
      normalizeSearchableText(
        collapseToSingleLine(segment.agentMessageSend.message),
      ),
    ];
  }
  return [
    normalizeSearchableText(
      [
        segment.toolName,
        // What the header paints (`toolHeaderLine`), not the capped summary.
        toolHeaderLine(
          segment.toolName,
          segment.inputSummary,
          segment.inputDetail,
        ) ?? "",
      ].join(" "),
    ),
  ];
}

function fileChangeSegmentSearchText(
  segment: FileChangeSegment,
): ReadonlyArray<string> {
  // A permission card is `data-find-skip`: it folds.
  if (segment.request !== undefined) return [];
  return [
    normalizeSearchableText(
      [
        fileChangeVerb(segment.operation),
        segment.filePath,
        `+${segment.additions}`,
        `-${segment.deletions}`,
      ].join(" "),
    ),
  ];
}

function commandSegmentSearchText(
  segment: CommandSegment,
): ReadonlyArray<string> {
  return [normalizeSearchableText(segment.command)];
}

/** A notice's line. The details it folds away are the harness's own. */
function providerNoticeSearchText(
  segment: Extract<MessageSegment, { kind: "provider_notice" }>,
): string {
  const message =
    segment.presentation === "retry"
      ? null
      : inlineMessageFor(segment.noticeKind, segment.message ?? null);
  return normalizeSearchableText(
    message === null ? segment.title : `${segment.title} · ${message}`,
  );
}

// A subagent card projects, in DOM order:
//   - header (name + agent type): always visible while the parent is open, so
//     its owning chain is the PARENT chain - it must stay findable even when the
//     subagent's own body is collapsed.
//   - body (task + progress, or for a workflow card: intent + activity):
//     inside the subagent's own collapsible, so its chain additionally
//     includes the subagent's own key.
//   - its conversation: every child entry, projected exactly as the card draws
//     it (`SubagentConversation` runs the same activity timeline over the
//     children), each chained through this card's body. A nested agent
//     recurses here, one body key deeper.
//   - result: its own unit, present only while the card draws the panel.
// Units never nest: a unit is painted by walking its root's text, so a root
// holding another unit's text would shift every occurrence after it.
interface SubagentSegmentSearchUnitsArgs {
  readonly segment: SubagentSegment;
  readonly renderId: string;
  readonly parentChain: ReadonlyArray<ChatCollapsibleKey>;
  readonly ownKey: ChatCollapsibleKey;
  readonly reading: ChatFindUnitReading;
}

function subagentSegmentSearchUnits(
  args: SubagentSegmentSearchUnitsArgs,
): ReadonlyArray<ChatFindUnit> {
  const { ownKey, parentChain, renderId, segment, reading } = args;
  const bodyChain = [...parentChain, ownKey];
  // Mirrors `SubagentResultSection`: no panel once the card has child text.
  const shownResult = subagentHasChildText(segment.children)
    ? null
    : segment.result;
  return [
    ...compactUnits([
      chatFindUnit({
        unitId: chatFindSubagentHeaderUnitId(renderId),
        text: subagentHeaderSearchText(segment),
        owningChain: parentChain,
      }),
      chatFindUnit({
        unitId: chatFindSubagentBodyUnitId(renderId),
        text: subagentBodySearchText(segment).join("\n"),
        owningChain: bodyChain,
      }),
    ]),
    ...subagentConversationSearchUnits(segment, bodyChain, reading),
    ...compactUnits([
      shownResult === null
        ? null
        : chatFindUnit({
            unitId: chatFindSubagentResultUnitId(renderId),
            text: reading.markdownText(shownResult),
            owningChain: bodyChain,
          }),
      toolImageGallerySearchUnit(
        segmentKey(segment),
        segment.toolImageResults,
        parentChain,
      ),
    ]),
  ];
}

const NO_PROMOTED_TOOL_BLOCK_IDS: ReadonlySet<string> = new Set();

/**
 * A card's conversation, projected through the SAME timeline
 * `SubagentConversation` renders: activity groups, standalone entries, and
 * nested agents as `row` cards keyed by their own block id.
 */
function subagentConversationSearchUnits(
  segment: SubagentSegment,
  bodyChain: ReadonlyArray<ChatCollapsibleKey>,
  reading: ChatFindUnitReading,
): ReadonlyArray<ChatFindUnit> {
  if (segment.children.length === 0) return [];
  return buildChatActivityTimeline(segment.children, {
    turnState: segment.isStreaming ? "active" : "complete",
    promotedToolBlockIds: NO_PROMOTED_TOOL_BLOCK_IDS,
    // The card groups its runs the way `SubagentConversation` renders them,
    // and Thinking's Shown regroups them there too.
    hideReasoning: !isThinkingShown(),
  }).flatMap((item) => {
    if (item.kind === "activity_group") {
      return activityGroupSearchUnits(item.group, reading, bodyChain);
    }
    if (item.kind === "sandbox_group" || item.kind === "worker_skills")
      return [];
    if (item.kind === "promoted_subagent") {
      const renderId = segmentKey(item.segment);
      return subagentSegmentSearchUnits({
        segment: item.segment,
        renderId,
        parentChain: bodyChain,
        ownKey: deriveSubagentCollapsibleKey(reading.tileInstanceId, renderId),
        reading,
      });
    }
    return segmentSearchUnits(item.segment, reading, bodyChain);
  });
}

// The always-visible header line: the cleaned display name (falling back to the
// rendered "Subagent" placeholder) plus the cleaned agent-type badge text.
function subagentHeaderSearchText(segment: SubagentSegment): string {
  return [
    cleanSubagentNotificationText(segment.name) ?? "Subagent",
    cleanSubagentNotificationText(segment.agentType) ?? "",
  ].join(" ");
}

// The body unit: task + progress (intent + activity for a workflow card). The
// result is its own unit - see `subagentSegmentSearchUnits`.
function subagentBodySearchText(
  segment: SubagentSegment,
): ReadonlyArray<string> {
  const workflowMeta = segment.workflowMeta;
  // The workflow card replaces Task/Progress with Intent/Activity, so index
  // only what it actually renders - the base task/progressUpdates fields are
  // the dual-written degradation for old readers, never shown here.
  if (workflowMeta !== null) {
    return [
      workflowMeta.intent ?? "",
      ...workflowMeta.activity.map((entry) => entry.text),
    ];
  }
  return [
    cleanSubagentNotificationText(segment.task) ?? "",
    // Progress is rendered raw, minus the lines the conversation already
    // shows, and adjacent-deduped; index the SAME lines so the counter matches
    // the rendered list (no phantom duplicates).
    ...subagentProgressItems(segment.progressUpdates, segment.children).map(
      (item) => item.text,
    ),
  ];
}

// Index ONLY what the inline plan card says: the headline, the optional
// subtitle, and the first N step labels. The full markdown preview and the
// remaining steps live behind an unopened dialog, so indexing them would
// over-count un-findable matches.
function planSegmentSearchText(
  segment: PlanSegmentModel,
): ReadonlyArray<string> {
  const cardHeadline = planHeadline(segment, planFallbackMarkdown(segment));
  return [
    normalizeSearchableText(
      [
        cardHeadline,
        planCardSubtitle(segment, cardHeadline) ?? "",
        ...segment.steps
          .slice(0, PLAN_PREVIEW_STEP_LIMIT)
          .map((step) => segmentStepLabel(step)),
      ].join(" "),
    ),
  ];
}

// One status-aware label per item. The status / priority words are NOT rendered,
// so they must not be indexed.
function todoSegmentSearchText(
  segment: Extract<MessageSegment, { kind: "todo" }>,
): ReadonlyArray<string> {
  return segment.items.map((item) => segmentStepLabel(item));
}

function fileChangeVerb(operation: string): string {
  switch (operation) {
    case "delete":
      return "Delete";
    case "create":
      return "Create";
    case "ambiguous":
      return "Write";
    default:
      return "Edit";
  }
}
