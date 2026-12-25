import {
  buildChatActivityTimeline,
  type ActivityGroupDetailSegment,
  type ChatActivityTimelineItem,
  isMcpAppToolCall,
} from "@/components/chat/chat-activity-groups";
import { transcriptErrorText } from "@/components/chat/segments/error-row-words";
import {
  planCardSubtitle,
  planFallbackMarkdown,
  planHeadline,
} from "@/components/chat/segments/plan-display";
import { decidedApprovalCall } from "@/components/chat/segments/request-card-text";
import { skillsLineNames } from "@/components/chat/segments/skills-line-find";
import {
  cleanSubagentNotificationText,
  subagentHasChildText,
  subagentProgressItems,
} from "@/components/chat/segments/subagent-display";
import { workerSkillChanges } from "@/components/chat/segments/worker-skills";
import { segmentStepLabel } from "@/lib/chat/todo-status-tones";
import { inlineMessageFor } from "@/stores/chats/hidden-transcript-notices";
import { isThinkingShown } from "@/stores/layout/layout-store";
import type {
  ChatMessage,
  MessageSegment,
  SubagentSegment,
  ToolSegment,
} from "@/stores/composer/chat-store";
import { toolHeaderLine } from "@traycer/protocol/host/agent/gui/tool-input-summary";
import { landOn, openRow } from "./store";

/** One step of the work, and what has to be open to see it. */
export interface WorkPlace {
  readonly blockId: string;
  /** Closed rows around it, outermost first. */
  readonly rows: readonly string[];
}

/** How a search reads a step: as it stands, or as Markdown it lays out. */
export interface WorkSearch {
  words(text: string): boolean;
  markdown(source: string): boolean;
}

interface Words extends WorkPlace {
  readonly text: string | null;
  readonly markdown?: true;
}

const NONE: ReadonlySet<string> = new Set();

/** The first step of a work row whose words match, or null. */
export function findWork(
  item: ChatActivityTimelineItem,
  search: WorkSearch,
): WorkPlace | null {
  for (const words of itemWords(item, [])) {
    const { text, markdown } = words;
    if (text && (markdown ? search.markdown(text) : search.words(text)))
      return words;
  }
  return null;
}

/** Where a work row holds a block, or null when it does not. */
export function workPlaceOf(
  item: ChatActivityTimelineItem,
  blockId: string,
): WorkPlace | null {
  for (const words of itemWords(item, []))
    if (words.blockId === blockId) return words;
  return null;
}

/** The whole text of a message from another agent, whose row starts closed. */
export function agentMessagePlace(message: ChatMessage): WorkPlace {
  return { blockId: message.id, rows: [message.id] };
}

/** Opens what is around a step and marks the step for a moment. */
export function showWork(chatId: string, { blockId, rows }: WorkPlace) {
  for (const row of rows) openRow(chatId, row);
  landOn(blockId, rows);
}

function* itemWords(
  item: ChatActivityTimelineItem,
  rows: readonly string[],
): Generator<Words> {
  switch (item.kind) {
    case "activity_group":
      for (const segment of item.group.segments)
        yield* stepWords(segment, [...rows, item.group.id]);
      return;
    case "segment":
      yield* stepWords(item.segment, rows);
      return;
    case "promoted_subagent":
      yield* subagentWords(item.segment, rows);
      return;
    case "worker_skills":
      yield {
        blockId: item.id,
        rows,
        text: skillsLineNames(workerSkillChanges(item.segments)).names.join(
          "\n",
        ),
      };
      return;
    case "sandbox_group":
      return;
  }
}

function* stepWords(
  segment: MessageSegment | ActivityGroupDetailSegment,
  rows: readonly string[],
): Generator<Words> {
  const blockId = segment.id;
  const inside = [...rows, blockId];
  switch (segment.kind) {
    case "subagent":
      yield* subagentWords(segment, rows);
      return;
    case "tool":
      yield* toolWords(segment, rows);
      return;
    case "command":
      yield { blockId, rows, text: segment.command };
      return;
    case "file_change":
      yield { blockId, rows, text: segment.filePath };
      return;
    case "approval":
      yield { blockId, rows, text: decidedApprovalCall(segment) };
      yield { blockId, rows: inside, text: segment.decision?.reason ?? null };
      return;
    case "plan": {
      const headline = planHeadline(segment, planFallbackMarkdown(segment));
      yield { blockId, rows, text: headline };
      yield { blockId, rows, text: planCardSubtitle(segment, headline) };
      yield {
        blockId,
        rows,
        text: segment.steps.map(segmentStepLabel).join("\n"),
      };
      return;
    }
    case "todo":
      yield {
        blockId,
        rows: inside,
        text: segment.items.map(segmentStepLabel).join("\n"),
      };
      return;
    case "text":
      yield { blockId, rows, text: segment.markdown, markdown: true };
      return;
    case "compaction": {
      const { error, notApplied, status, summary } = segment;
      yield status === "completed"
        ? { blockId, rows: inside, text: summary, markdown: true }
        : { blockId, rows, text: notApplied ? null : error };
      return;
    }
    case "error":
      yield { blockId, rows, text: transcriptErrorText(segment) };
      return;
    case "provider_notice": {
      const { message, noticeKind, presentation, title } = segment;
      const said =
        presentation === "retry" ? null : inlineMessageFor(noticeKind, message);
      yield {
        blockId,
        rows,
        text: said === null ? title : `${title} · ${said}`,
      };
      return;
    }
    default:
      yield { blockId, rows, text: null };
  }
}

function* toolWords(
  segment: ToolSegment,
  rows: readonly string[],
): Generator<Words> {
  const {
    id: blockId,
    agentMessageSend,
    managedCommand,
    skillChange,
    toolName,
  } = segment;
  if (agentMessageSend !== null)
    yield {
      blockId,
      rows: [...rows, blockId],
      text: agentMessageSend.message,
      markdown: true,
    };
  else if (skillChange !== undefined)
    yield { blockId, rows, text: skillChange.name };
  else if (managedCommand !== null) {
    yield { blockId, rows, text: managedCommand.description };
    yield {
      blockId,
      rows: [...rows, blockId],
      text:
        managedCommand.event === "restarted"
          ? managedCommand.effectiveCommand
          : segment.inputDetail?.kind === "command"
            ? segment.inputDetail.command
            : null,
    };
  } else if (isMcpAppToolCall(segment) || toolName === "image_generation")
    yield { blockId, rows, text: null };
  else
    yield {
      blockId,
      rows,
      text: [
        toolName,
        toolHeaderLine(toolName, segment.inputSummary, segment.inputDetail),
      ].join(" "),
    };
}

function* subagentWords(
  segment: SubagentSegment,
  rows: readonly string[],
): Generator<Words> {
  const { id: blockId, workflowMeta, children } = segment;
  const inside = [...rows, blockId];
  yield {
    blockId,
    rows,
    text: [segment.name, segment.agentType]
      .map((text) => cleanSubagentNotificationText(text) ?? "")
      .join(" "),
  };
  const body =
    workflowMeta === null
      ? [
          cleanSubagentNotificationText(segment.task) ?? "",
          ...subagentProgressItems(segment.progressUpdates, children).map(
            (item) => item.text,
          ),
        ]
      : [
          workflowMeta.intent ?? "",
          ...workflowMeta.activity.map((entry) => entry.text),
        ];
  yield { blockId, rows: inside, text: body.join("\n") };
  for (const item of buildChatActivityTimeline(children, {
    turnState: segment.isStreaming ? "active" : "complete",
    promotedToolBlockIds: NONE,
    hideReasoning: !isThinkingShown(),
  }))
    yield* itemWords(item, inside);
  if (!subagentHasChildText(children))
    yield { blockId, rows: inside, text: segment.result, markdown: true };
}
