import { personMessageOf } from "@traycer/protocol/persistence/chat-transcript/person-message";
import { TRAYCER_SYSTEM_SENDER_AGENT_ID } from "@traycer/protocol/host/agent/system-sender";
import { lexer, type MarkedToken, type Token, type Tokens } from "marked";
import {
  inlineMessageFor,
  segmentsShownInTranscript,
  visibleErrorMessage,
} from "@/stores/chats/hidden-transcript-notices";
import {
  buildChatActivityTimeline,
  hidesSoleReasoningHeader,
  isMcpAppToolCall,
  reasoningBlockLabel,
} from "@/components/chat/chat-activity-groups";
import {
  deriveA2AReceivedCollapsibleKey,
  deriveA2ASendCollapsibleKey,
  deriveActivityGroupCollapsibleKey,
  deriveInterviewCollapsibleKey,
  derivePromotedSubagentRenderId,
  deriveSubagentCollapsibleKey,
  type ChatCollapsibleKey,
} from "@/components/chat/chat-collapsible-key";
import { deriveInterviewReviewModel } from "@traycer/protocol/host/agent/gui/interview-review-model";
import {
  cleanSubagentNotificationText,
  subagentHasChildText,
  subagentProgressItems,
} from "@/components/chat/segments/subagent-display";
import { importedChatMarkerLabel } from "@/components/chat/segments/imported-chat-marker-display";
import { autoJudgeUnattendedDenialText } from "@/components/chat/segments/auto-judge-unattended-denial-display";
import { isUncheckedCommandNotice } from "@/components/chat/segments/unchecked-command-notice";
import { conversationErrorText } from "@/components/chat/segments/error-row-words";
import { uncheckedCommandOf } from "@traycer/protocol/host/agent/gui/unchecked-command";
import { genericToolImageCaption } from "@/components/chat/segments/image-result-presentation";
import type { ImageGenerationResult } from "@traycer/protocol/persistence/epic/content-blocks";
import {
  rowPaintsNothing,
  singleSpecialSegment,
} from "@/components/chat/chat-special-segment";
import { assistantTurnPartIndexes } from "@/components/chat/chat-turn-parts";
import {
  assistantTurnPartCuts,
  assistantTurnPartKey,
} from "@/stores/chats/assistant-turn-parts";
import { parseTraycerNextStepsMarkdown } from "@/markdown/traycer-next-steps";
import { composerDisplayPlainText } from "@/lib/composer/composer-clipboard";
import {
  artifactOperationVerb,
  skillOperationVerb,
} from "@/lib/chat/artifact-operation-verb";
import { segmentStepLabel } from "@/lib/chat/todo-status-tones";
import {
  PLAN_PREVIEW_STEP_LIMIT,
  planCardSubtitle,
  planFallbackMarkdown,
  planHeadline,
  planStatusBadgeLabel,
} from "@/components/chat/segments/plan-display";
import { normalizeSearchableText } from "@/lib/find-engine/searchable-text";
import { collapseToSingleLine } from "@/lib/text/format-single-line";
import { toolHeaderLine } from "@traycer/protocol/host/agent/gui/tool-input-summary";
import { isThinkingShown } from "@/stores/layout/layout-store";
import { answeredQuestionFindTexts } from "@/components/courier/courier-answered-question";
import { isCourierLine } from "@/components/courier/courier-lines";
import { courierSkillChangesOf } from "@/components/courier/courier-skills";
import {
  questionBodyFindUnitId,
  questionLabelFindUnitId,
  questionTitleFindUnitId,
} from "@/components/chat/segments/question-find-units";
import {
  questionAnswerWords,
  recommendedAnswerLine,
  settledFieldValue,
} from "@/components/chat/segments/request-question-values";
import { skillsLineFindText } from "@/components/chat/segments/skills-line-find";
import { workerSkillsRun } from "@/components/chat/segments/worker-skills";
import { requestIdOfAnswerMessage } from "@/components/chat/segments/use-request-session";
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
   * the one `persistentMessageId`. What an index hit names, so it is how a
   * hydrated hit finds its rows.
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
   * first row. Absent for every unit whose row key IS its message id, which is
   * every unit of every unsplit row.
   */
  readonly rowKey?: string;
}

const BUILT_IN_MARKED_TOKEN_TYPES = [
  "blockquote",
  "br",
  "checkbox",
  "code",
  "codespan",
  "def",
  "del",
  "em",
  "escape",
  "heading",
  "hr",
  "html",
  "image",
  "link",
  "list",
  "list_item",
  "paragraph",
  "space",
  "strong",
  "table",
  "text",
] as const;

/**
 * How the transcript is being DRAWN, which Find has to mirror exactly: hidden
 * thinking and hidden notices have no painted text to match, and a turn drawn
 * as several list rows needs its units to name the row that paints them.
 */
interface ChatFindRendering {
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
interface ChatFindReading extends ChatFindRendering {
  /** An answer bubble's words by its row id; see `questionAnswerReader`. */
  readonly answerWords: (messageId: string) => string | null;
}

const NO_PART_CUTS: readonly string[] = [];

const NO_UNITS: ReadonlyArray<ChatFindUnit> = [];

/**
 * `messages` are the rows the list DRAWS, projection and all: a row or a
 * segment the view leaves out has nothing on screen to find.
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
    answerWords: questionAnswerReader(messages),
  };
  return messages.map((message) => {
    // A row the tile withholds (`rowPaintsNothing`: a person's reaction, which
    // is a mark under the message it names) has no text to paint a hit on.
    const units = rowPaintsNothing(message)
      ? NO_UNITS
      : chatFindUnitsForMessage(
          message,
          tileInstanceId,
          promotedToolBlockIds,
          reading,
        );
    return {
      messageId: message.id,
      recordIds: message.turnMessageIds ?? [
        message.persistentMessageId ?? message.id,
      ],
      units,
    };
  });
}

/** What `TextSegment` paints of Markdown: its next-step blocks' prose, and the rest as rendered. */
function textSegmentSearchText(
  markdown: string,
  isStreaming: boolean,
): ReadonlyArray<string> {
  return parseTraycerNextStepsMarkdown(markdown, isStreaming).map((part) =>
    markdownToChatSearchText(
      part.kind === "markdown" ? part.markdown : part.prose,
    ),
  );
}

export function markdownToChatSearchText(markdown: string): string {
  return normalizeSearchableText(tokensToText(lexer(markdown, { gfm: true })));
}

export function chatFindMessageContentUnitId(messageId: string): string {
  return `message:${messageId}:content`;
}

/** The strip of a reply's quote, above the message's own content. */
export function chatFindReplyQuoteUnitId(messageId: string): string {
  return `message:${messageId}:reply-quote`;
}

export function chatFindSegmentUnitId(segmentId: string): string {
  return `segment:${segmentId}`;
}

export function chatFindToolImageGalleryUnitId(segmentId: string): string {
  return `tool:${segmentId}:image-gallery`;
}

export function chatFindActivityGroupSummaryUnitId(groupId: string): string {
  return `activity-group:${groupId}:summary`;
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
  tileInstanceId: string,
): ReadonlyArray<ChatFindRow> {
  if (card === null) return [];
  // Mirrors the view: no Result panel once the conversation has text.
  const shownResult = subagentHasChildText(card.children) ? null : card.result;
  return [
    {
      messageId: subagentChatFindRowId(card.id),
      // A synthetic row over one card's conversation, not a persisted record:
      // a match here confirms no index hit (the card's scope never asks the
      // index anyway - see `use-chat-find-controller.ts`).
      recordIds: [],
      units: [
        ...compactUnits([
          chatFindUnit({
            unitId: chatFindSubagentChatTaskUnitId(card.id),
            text: cleanSubagentNotificationText(card.task) ?? "",
            owningChain: [],
          }),
        ]),
        ...subagentConversationSearchUnits(card, [], tileInstanceId),
        ...compactUnits([
          shownResult === null
            ? null
            : chatFindUnit({
                unitId: chatFindSubagentChatResultUnitId(card.id),
                text: markdownToChatSearchText(shownResult),
                owningChain: [],
              }),
          toolImageGallerySearchUnit(card.id, card.toolImageResults, []),
        ]),
      ],
    },
  ];
}

export function chatFindA2ASendBodyUnitId(segmentId: string): string {
  return `a2a-send:${segmentId}:body`;
}

export function chatFindA2AReceivedBodyUnitId(messageId: string): string {
  return `a2a-received:${messageId}:body`;
}

function chatFindUnitsForMessage(
  message: ChatMessageModel,
  tileInstanceId: string,
  promotedToolBlockIds: ReadonlySet<string>,
  rendering: ChatFindReading,
): ReadonlyArray<ChatFindUnit> {
  // A message a bot or a thread sent this chat, drawn as a line naming it.
  if (isCourierLine(message)) return [];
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
          return foldingCardUnits(
            tileInstanceId,
            [],
            item.segment.id,
            answeredQuestionFindTexts(item.segment),
          );
        }
        if (item.segment.kind === "error" && settled === null) {
          const unitId = chatFindSegmentUnitId(item.segment.id);
          return foldingCardUnits(tileInstanceId, [], unitId, [
            { unitId, text: conversationErrorText(item.segment) },
          ]);
        }
      }
      return settled !== null && item.kind === "segment"
        ? settledCardSearchUnits(item.segment, settled, tileInstanceId)
        : timelineItemSearchUnits(item, tileInstanceId);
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
        text: markdownToChatSearchText(message.content),
        owningChain: [
          deriveA2AReceivedCollapsibleKey(tileInstanceId, message.id),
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
    return segmentSearchUnits(specialSegment, tileInstanceId, []);
  }

  return personMessageSearchUnits(message, rendering);
}

/** The units of a card that folds its words away, which a match opens (`useCardFind`). */
function foldingCardUnits(
  tileInstanceId: string,
  parentChain: ReadonlyArray<ChatCollapsibleKey>,
  cardId: string,
  texts: ReadonlyArray<{ readonly unitId: string; readonly text: string }>,
): ReadonlyArray<ChatFindUnit> {
  const owningChain = [
    ...parentChain,
    deriveInterviewCollapsibleKey(tileInstanceId, cardId),
  ];
  return compactUnits(
    texts.map((entry) => chatFindUnit({ ...entry, owningChain })),
  );
}

/** What `RequestQuestionCard` draws of a question, by the unit it is drawn in. */
function questionCardTexts(
  requestId: string,
  input: ChatRequestInput,
  settlement: ChatRequestSettlement | null,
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
            field.details === null
              ? ""
              : markdownToChatSearchText(field.details),
            ...field.options.flatMap((option) => [
              option.label,
              option.description ?? "",
            ]),
            typed ?? "",
            recommendedAnswerLine(field) ?? "",
          ].join("\n"),
        },
      ];
    }),
  ];
}

/**
 * The words an answer's bubble draws, read from the question the rows hold it
 * under; `null` for one whose question is not among them, which the bubble
 * cannot name either. The questions are gathered on the first answer asked
 * about, so a chat with none walks nothing.
 */
function questionAnswerReader(
  messages: ReadonlyArray<ChatMessageModel>,
): (messageId: string) => string | null {
  let stamps: ReadonlyMap<string, ChatRequestStamp> | null = null;
  return (messageId) => {
    const requestId = requestIdOfAnswerMessage(messageId);
    if (requestId === null) return null;
    stamps ??= new Map(
      messages.flatMap((message) =>
        message.segments.flatMap((segment) =>
          segment.kind === "tool" && segment.request !== undefined
            ? [[segment.request.requestId, segment.request] as const]
            : [],
        ),
      ),
    );
    const stamp = stamps.get(requestId);
    if (stamp === undefined || stamp.input === null) return null;
    return stamp.settlement === null
      ? null
      : questionAnswerWords(stamp.input, stamp.settlement);
  };
}

/** A message drawn by `UserMessageBody` as its content, and a reply's quote above it. */
function personMessageSearchUnits(
  message: ChatMessageModel,
  rendering: ChatFindRendering,
): ReadonlyArray<ChatFindUnit> {
  // Every other user/system message renders its whole body as ONE anchor
  // (message:{id}:content) via UserMessageBody - never per-segment anchors. Its
  // `text` segments mirror that content, so also projecting them would
  // double-count every match with a phantom unit that has no anchor to paint.
  // Project the content unit alone so the count matches what actually renders.
  // The DISPLAY projection, not the clipboard one: find has to index the text
  // the DOM actually paints, or a `$`-written chip is unfindable by what it
  // reads as and findable by a `/name` the highlighter cannot locate.
  // A reply's quote is drawn apart, one line of it: the rest of what it quotes
  // is on screen only at the message it answers.
  const replyQuote = rendering.drawnReplyQuote?.(message) ?? null;
  const content = replyQuote?.rest ?? message.structuredContent;
  const contentText =
    content === null ? message.content : composerDisplayPlainText(content);
  return compactUnits([
    replyQuote === null
      ? null
      : chatFindUnit({
          unitId: chatFindReplyQuoteUnitId(message.id),
          // On two lines, as the strip draws them: no match spans both.
          text: [replyQuote.author, replyQuote.line].join("\n"),
          owningChain: [],
        }),
    chatFindUnit({
      unitId: chatFindMessageContentUnitId(message.id),
      text: contentText,
      owningChain: [],
    }),
  ]);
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
  tileInstanceId: string,
): ReadonlyArray<ChatFindUnit> {
  if (segment.id === settled.anchorId) return [];
  if (segment.id === settled.noticeId && segment.kind === "provider_notice") {
    return compactUnits([
      chatFindUnit({
        unitId: chatFindSegmentUnitId(segment.id),
        text: [segment.title, segment.message ?? ""].join(" "),
        owningChain: [],
      }),
    ]);
  }
  return segmentSearchUnits(segment, tileInstanceId, []);
}

/** The row of neighbouring skill changes by workers. */
function workerSkillsSearchUnits(
  item: Extract<ChatActivityTimelineItem, { kind: "worker_skills" }>,
): ReadonlyArray<ChatFindUnit> {
  return compactUnits([
    chatFindUnit({
      unitId: chatFindSegmentUnitId(item.id),
      text: skillsLineFindText(workerSkillsRun(item.segments)),
      owningChain: [],
    }),
  ]);
}

function timelineItemSearchUnits(
  item: ChatActivityTimelineItem,
  tileInstanceId: string,
): ReadonlyArray<ChatFindUnit> {
  if (item.kind === "segment") {
    return segmentSearchUnits(item.segment, tileInstanceId, []);
  }
  // The sandbox card paints live state and is `data-find-skip`.
  if (item.kind === "sandbox_group") return [];
  if (item.kind === "worker_skills") return workerSkillsSearchUnits(item);
  if (item.kind === "promoted_subagent") {
    const renderId = derivePromotedSubagentRenderId(item.segment.id);
    return subagentSegmentSearchUnits({
      segment: item.segment,
      renderId,
      parentChain: [],
      ownKey: deriveSubagentCollapsibleKey(tileInstanceId, renderId),
      tileInstanceId,
    });
  }
  return activityGroupSearchUnits(item.group, tileInstanceId, []);
}

/**
 * `parentChain` is every collapsible a reader must open to reach the group: none
 * at the top level, the owning card's body chain for a group inside a subagent's
 * conversation.
 */
function activityGroupSearchUnits(
  group: ActivityGroupModel,
  tileInstanceId: string,
  parentChain: ReadonlyArray<ChatCollapsibleKey>,
): ReadonlyArray<ChatFindUnit> {
  const groupKey = deriveActivityGroupCollapsibleKey(tileInstanceId, group.id);
  // Hoisted: a group property, not a per-child one, and computing it inside the
  // flatMap would walk the segment list once per segment.
  const headerlessReasoning = hidesSoleReasoningHeader(group.segments);
  return compactUnits([
    chatFindUnit({
      unitId: chatFindActivityGroupSummaryUnitId(group.id),
      text: group.label,
      owningChain: parentChain,
    }),
    // A reveal force-opens the group, and every child that renders a header
    // renders it in both the live window and the expanded body, so each of
    // these units has somewhere to paint. The ONE child that renders no header
    // is a group's sole reasoning block, and it is skipped below - its label is
    // already the group summary's own leading clause, so nothing leaves the
    // index with it.
    ...group.segments.flatMap((segment) =>
      activityGroupChildSearchUnits({
        segment,
        groupId: group.id,
        groupChain: [...parentChain, groupKey],
        tileInstanceId,
        headerlessReasoning,
      }),
    ),
  ]);
}

interface ActivityGroupChildSearchUnitsArgs {
  readonly segment: ActivityGroupModel["segments"][number];
  readonly groupId: string;
  readonly groupChain: ReadonlyArray<ChatCollapsibleKey>;
  readonly tileInstanceId: string;
  /** The group's sole reasoning block renders unheaded, so it has no anchor. */
  readonly headerlessReasoning: boolean;
}

function activityGroupChildSearchUnits(
  args: ActivityGroupChildSearchUnitsArgs,
): ReadonlyArray<ChatFindUnit> {
  const { segment, groupId, groupChain, tileInstanceId } = args;
  if (segment.kind === "autonomous_resume") return [];
  if (segment.kind === "reasoning" && args.headerlessReasoning) return [];
  if (segment.kind === "subagent") {
    const renderId = segment.id;
    return subagentSegmentSearchUnits({
      segment,
      renderId,
      parentChain: groupChain,
      ownKey: deriveSubagentCollapsibleKey(tileInstanceId, renderId),
      tileInstanceId,
    });
  }
  if (segment.kind === "tool" && segment.agentMessageSend !== null) {
    return compactUnits([
      chatFindUnit({
        unitId: chatFindA2ASendBodyUnitId(segment.id),
        text: markdownToChatSearchText(segment.agentMessageSend.message),
        owningChain: [
          ...groupChain,
          deriveA2ASendCollapsibleKey(tileInstanceId, segment.id),
        ],
      }),
    ]);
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
  tileInstanceId: string,
  parentChain: ReadonlyArray<ChatCollapsibleKey>,
): ReadonlyArray<ChatFindUnit> {
  const skillChanges = courierSkillChangesOf(segment);
  if (skillChanges !== null) {
    return compactUnits([
      chatFindUnit({
        unitId: chatFindSegmentUnitId(segment.id),
        text: skillsLineFindText({ changes: skillChanges, byWorkers: null }),
        owningChain: parentChain,
      }),
    ]);
  }
  // Any other line names chats or documents, not what was sent or written.
  if (isCourierLine(segment)) return [];
  if (segment.kind === "interview") {
    return interviewSearchUnits(segment, tileInstanceId);
  }
  if (segment.kind === "subagent") {
    const renderId = segment.id;
    return subagentSegmentSearchUnits({
      segment,
      renderId,
      parentChain,
      ownKey: deriveSubagentCollapsibleKey(tileInstanceId, renderId),
      tileInstanceId,
    });
  }
  if (segment.kind === "tool" && segment.agentMessageSend !== null) {
    return compactUnits([
      chatFindUnit({
        unitId: chatFindA2ASendBodyUnitId(segment.id),
        text: markdownToChatSearchText(segment.agentMessageSend.message),
        // A message to the person is plain text, with no card to open.
        owningChain:
          personMessageOf(segment) !== null
            ? parentChain
            : [
                ...parentChain,
                deriveA2ASendCollapsibleKey(tileInstanceId, segment.id),
              ],
      }),
    ]);
  }
  const question = segment.kind === "tool" ? segment.request : undefined;
  if (question !== undefined && question.input !== null) {
    const { requestId, input, settlement } = question;
    return foldingCardUnits(
      tileInstanceId,
      parentChain,
      requestId,
      questionCardTexts(requestId, input, settlement),
    );
  }
  if (
    segment.kind === "provider_notice" &&
    isUncheckedCommandNotice(segment.id)
  ) {
    const unitId = chatFindSegmentUnitId(segment.id);
    return foldingCardUnits(tileInstanceId, parentChain, unitId, [
      { unitId, text: uncheckedCommandOf(segment.message ?? null) },
    ]);
  }
  if (segment.kind === "tool") {
    return compactUnits([
      chatFindUnit({
        unitId: chatFindSegmentUnitId(segment.id),
        text: toolSegmentSearchText(segment).join("\n"),
        owningChain: parentChain,
      }),
      genericToolImageGallerySearchUnit(segment, parentChain),
    ]);
  }

  return compactUnits([
    chatFindUnit({
      unitId: chatFindSegmentUnitId(segment.id),
      text: segmentSearchText(segment).join("\n"),
      owningChain: parentChain,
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
  tileInstanceId: string,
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
    deriveInterviewCollapsibleKey(tileInstanceId, segment.id),
  ];
  return model.searchableFields.map((field) => ({
    unitId: field.unitId,
    text: field.text,
    owningChain,
  }));
}

// The branch count mirrors the persisted chat segment taxonomy.
// eslint-disable-next-line complexity
function segmentSearchText(segment: MessageSegment): ReadonlyArray<string> {
  switch (segment.kind) {
    case "text":
      return textSegmentSearchText(segment.markdown, segment.isStreaming);
    case "reasoning":
      return reasoningSegmentSearchText(segment);
    case "tool":
      return toolSegmentSearchText(segment);
    case "file_change":
      return fileChangeSegmentSearchText(segment);
    case "file_change_group":
      return [fileChangeGroupSearchText(segment)];
    case "command":
      return commandSegmentSearchText(segment);
    case "subagent":
      return subagentBodySearchText(segment);
    case "approval":
      return approvalLineSearchText(segment);
    case "artifact_operation":
      return [
        normalizeSearchableText(
          [
            artifactOperationVerb(segment.operation),
            segment.artifactKind,
            segment.title ?? "",
          ].join(" "),
        ),
      ];
    case "plan":
      return planSegmentSearchText(segment);
    case "todo":
      return todoSegmentSearchText(segment);
    case "error":
      return [
        normalizeSearchableText(
          [
            visibleErrorMessage(segment.code, segment.message),
            segment.code,
          ].join(" "),
        ),
      ];
    case "compaction":
      if (segment.status === "errored" && segment.notApplied) {
        return [
          normalizeSearchableText(
            segment.trigger === "auto"
              ? "Auto-compaction not applied"
              : "Compaction not applied",
          ),
        ];
      }
      return [
        normalizeSearchableText(
          [segment.summary ?? "", segment.error ?? "", segment.status].join(
            " ",
          ),
        ),
      ];
    case "provider_notice":
      return providerNoticeSegmentSearchText(segment);
    case "interview":
      return [];
    case "forked-chat-link":
      return [
        normalizeSearchableText(`Forked from ${segment.sourceChatTitle}`),
      ];
    case "imported-chat-marker":
      // The marker's own label, and nothing else it does not paint. The raw
      // `sourceProvider` id is never on screen (the row shows "Claude Code"),
      // and `sourceCwd` lives in a tooltip portal outside the find anchor -
      // indexing either counts matches the highlighter has no text to paint.
      return [
        normalizeSearchableText(
          importedChatMarkerLabel({
            sourceProvider: segment.sourceProvider,
            importedAt: segment.importedAt,
          }),
        ),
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
      // Never drawn (`rowPaintsNothing`: the tile withholds the row), so it
      // has no text a find hit could be painted onto.
      return [];
    case "setup-card":
      return [
        normalizeSearchableText(
          [
            "Folder setup",
            segment.model.aggregate.state,
            ...segment.model.workspaces.flatMap((workspace) => [
              workspace.label,
              workspace.workspacePath,
              workspace.worktreePath ?? "",
              workspace.branch ?? "",
              workspace.state,
            ]),
          ].join(" "),
        ),
      ];
    case "autonomous_resume":
      // Not find-indexed: the autonomous-resume card carries no find-unit
      // anchor, so indexing it would count matches that cannot be highlighted.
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
    case "autonomous_resume":
      return [];
    case "tool":
      return toolSegmentSearchText(segment);
    case "command":
      return commandSegmentSearchText(segment);
    case "file_change":
      return fileChangeSegmentSearchText(segment);
    case "approval":
      return approvalLineSearchText(segment);
    case "subagent":
      return [];
    case "reasoning":
      return reasoningSegmentSearchText(segment);
    default: {
      const _exhaustive: never = segment;
      void _exhaustive;
      return [];
    }
  }
}

function approvalLineSearchText(
  segment: ApprovalSegment,
): ReadonlyArray<string> {
  // Mirror the outcome line's row: its verdict and what it was about
  // (`DecidedApprovalLine`). The opened details are unanchored, so indexing
  // them would count matches that cannot paint. A permission card is
  // `data-find-skip`: it folds.
  if (segment.request !== undefined) return [];
  const { toolName, inputSummary, inputDetail } = segment;
  return [
    segment.decision?.approved === true ? "Allowed once" : "Denied",
    toolHeaderLine(toolName, inputSummary, inputDetail) ??
      toolName ??
      segment.description ??
      "Approval",
  ];
}

function toolSegmentSearchText(segment: ToolSegment): ReadonlyArray<string> {
  // A stamped setup card paints live setup state and is `data-find-skip`.
  if (segment.sandboxSetupProposal !== undefined) return [];
  // The proposal card paints the catalogue name and is `data-find-skip`.
  if (
    segment.connectorProposal !== undefined ||
    segment.deferredTriggerProposal !== undefined ||
    segment.triggerProposal !== undefined
  )
    return [];
  // So does a secret request's card. A question's has units of its own.
  if (segment.request !== undefined) return [];
  // A page row paints nothing find can reach: its document is inside a
  // sandboxed frame, and the row's own chrome is `data-find-skip`.
  if (segment.artifact !== null) return [];
  // A skill card is found as an artifact card is: its change, kind and name.
  if (segment.skillChange !== undefined)
    return [
      normalizeSearchableText(
        [
          skillOperationVerb(segment.skillChange.operation),
          "skill",
          segment.skillChange.name,
        ].join(" "),
      ),
    ];
  // The same for an app row: the app is a sandboxed document too.
  if (isMcpAppToolCall(segment)) return [];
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
        segment.error === null || segment.error.length === 0 ? "" : "error",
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

function fileChangeGroupSearchText(
  segment: Extract<MessageSegment, { kind: "file_change_group" }>,
): string {
  const additions = segment.files.reduce(
    (total, file) => total + file.additions,
    0,
  );
  const deletions = segment.files.reduce(
    (total, file) => total + file.deletions,
    0,
  );
  return normalizeSearchableText(
    [
      "Changes",
      changeCountLabel(segment.files.length, segment.artifacts.length),
      additions > 0 ? `+${additions}` : "",
      deletions > 0 ? `-${deletions}` : "",
    ].join(" "),
  );
}

function commandSegmentSearchText(
  segment: CommandSegment,
): ReadonlyArray<string> {
  return [normalizeSearchableText(segment.command)];
}

function providerNoticeSegmentSearchText(
  segment: Extract<MessageSegment, { kind: "provider_notice" }>,
): ReadonlyArray<string> {
  // Retry diagnostics are optional disclosure content, outside the Find unit.
  if (segment.presentation === "retry") {
    return [normalizeSearchableText(segment.title)];
  }
  return [
    normalizeSearchableText(
      [
        segment.title,
        inlineMessageFor(segment.noticeKind, segment.message ?? null) ?? "",
        ...segment.details.flatMap((detail) => [detail.label, detail.value]),
      ].join(" "),
    ),
  ];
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
  readonly tileInstanceId: string;
}

function subagentSegmentSearchUnits(
  args: SubagentSegmentSearchUnitsArgs,
): ReadonlyArray<ChatFindUnit> {
  const { ownKey, parentChain, renderId, segment, tileInstanceId } = args;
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
    ...subagentConversationSearchUnits(segment, bodyChain, tileInstanceId),
    ...compactUnits([
      shownResult === null
        ? null
        : chatFindUnit({
            unitId: chatFindSubagentResultUnitId(renderId),
            text: markdownToChatSearchText(shownResult),
            owningChain: bodyChain,
          }),
      toolImageGallerySearchUnit(
        segment.id,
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
  tileInstanceId: string,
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
      return activityGroupSearchUnits(item.group, tileInstanceId, bodyChain);
    }
    if (item.kind === "sandbox_group") return [];
    if (item.kind === "worker_skills") return workerSkillsSearchUnits(item);
    if (item.kind === "promoted_subagent") {
      return subagentSegmentSearchUnits({
        segment: item.segment,
        renderId: item.segment.id,
        parentChain: bodyChain,
        ownKey: deriveSubagentCollapsibleKey(tileInstanceId, item.segment.id),
        tileInstanceId,
      });
    }
    return segmentSearchUnits(item.segment, tileInstanceId, bodyChain);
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

// Reasoning is intentionally summary-only: the find unit is the header BUTTON,
// whose only text is this label ("Thinking" while streaming, "Thought for Xs"
// once done). The streaming tail and the expanded full trace render in a SIBLING
// element OUTSIDE the find-unit anchor, so they are neither paintable nor
// counted - indexing them would be a phantom match. Keep this in lockstep with
// the button label in `reasoning-segment.tsx`.
function reasoningSegmentSearchText(
  segment: Extract<MessageSegment, { kind: "reasoning" }>,
): ReadonlyArray<string> {
  return [reasoningBlockLabel(segment.isStreaming, segment.durationMs)];
}

// Index ONLY what the inline plan card renders: the headline, the status badge
// label (suppressed for awaiting_approval), the optional subtitle, and the first
// N step labels. The full markdown preview and the remaining steps live behind
// an unopened dialog, so indexing them would over-count un-findable matches.
function planSegmentSearchText(
  segment: PlanSegmentModel,
): ReadonlyArray<string> {
  const cardHeadline = planHeadline(segment, planFallbackMarkdown(segment));
  return [
    normalizeSearchableText(
      [
        cardHeadline,
        planStatusBadgeLabel(segment.planStatus) ?? "",
        planCardSubtitle(segment, cardHeadline) ?? "",
        ...segment.steps
          .slice(0, PLAN_PREVIEW_STEP_LIMIT)
          .map((step) => segmentStepLabel(step)),
      ].join(" "),
    ),
  ];
}

// The todo card renders a "<done> of <total> Done" header line and one
// status-aware label per item. The status / priority words are NOT rendered, so
// they must not be indexed (they were phantom matches before).
function todoSegmentSearchText(
  segment: Extract<MessageSegment, { kind: "todo" }>,
): ReadonlyArray<string> {
  const done = segment.items.filter(
    (item) => item.status === "completed",
  ).length;
  return [
    `${done} of ${segment.items.length} Done`,
    ...segment.items.map((item) => segmentStepLabel(item)),
  ];
}

function tokensToText(tokens: ReadonlyArray<Token>): string {
  return tokens
    .flatMap((token) => {
      const text = tokenToText(token);
      return text.length > 0 ? [text] : [];
    })
    .join("\n");
}

// The branch count follows marked's token union.
// eslint-disable-next-line complexity
function tokenToText(token: Token): string {
  if (!isBuiltInMarkedToken(token)) return "";

  switch (token.type) {
    case "space":
    case "hr":
    case "def":
    case "html":
    case "br":
      return "";
    case "code":
    case "codespan":
    case "escape":
    case "text":
      return token.text;
    case "image":
      return token.text;
    case "blockquote":
    case "del":
    case "em":
    case "heading":
    case "link":
    case "paragraph":
    case "strong":
      return tokensToText(token.tokens);
    case "list":
      return token.items.map(tokenToText).join("\n");
    case "list_item":
      return tokensToText(token.tokens);
    case "checkbox":
      return token.checked ? "checked" : "unchecked";
    case "table":
      return tableToText(token);
    default:
      return "";
  }
}

function tableToText(token: Tokens.Table): string {
  return [
    ...token.header.map((cell) => tokensToText(cell.tokens)),
    ...token.rows.flatMap((row) =>
      row.map((cell) => tokensToText(cell.tokens)),
    ),
  ].join("\n");
}

function isBuiltInMarkedToken(token: Token): token is MarkedToken {
  return BUILT_IN_MARKED_TOKEN_TYPES.some((type) => type === token.type);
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

function changeCountLabel(fileCount: number, artifactCount: number): string {
  const parts: string[] = [];
  if (fileCount > 0) {
    parts.push(`${fileCount} file${fileCount > 1 ? "s" : ""}`);
  }
  if (artifactCount > 0) {
    parts.push(`${artifactCount} artifact${artifactCount > 1 ? "s" : ""}`);
  }
  return parts.join(" ");
}
