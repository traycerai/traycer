import { deriveToolInputDetail } from "@traycer/protocol/host/agent/gui/tool-input-detail";
import { deriveToolInputSummary } from "@traycer/protocol/host/agent/gui/tool-input-summary";
import { parseTaskTodoToolPayloads } from "@traycer/protocol/host/agent/gui/task-todo-tools";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import { personSend } from "@/components/courier/__tests__/courier-person-send-fixture";
import { setupRow } from "@/components/courier/__tests__/courier-setup-row-fixture";
import { withoutRowsLeftOut } from "@/components/courier/courier-transcript-projection";
import {
  skeletonEntry,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import type {
  ChatMessage,
  CommandSegment,
  MessageSegment,
  ToolSegment,
} from "@/stores/composer/chat-store";

/**
 * One turn of a bot, from its worktree to its end, as the rows of each index.
 * While it runs both list the same rows; when it ends the Focused index leaves
 * out the ones it does not draw.
 */

function taskTool(id: string, toolName: string, input: unknown): ToolSegment {
  return {
    ...personSend(id, "", 1),
    toolName,
    agentMessageSend: null,
    inputSummary: deriveToolInputSummary(toolName, input),
    inputDetail: deriveToolInputDetail(toolName, input),
    taskTodoItems: parseTaskTodoToolPayloads({ toolName, payloads: [input] }),
  };
}

const CREATE = taskTool("task-create-1", "TaskCreate", {
  taskId: "1",
  subject: "Ship the fix",
});
const UPDATE = taskTool("task-update-1", "TaskUpdate", {
  taskId: "1",
  status: "in_progress",
});

function command(isStreaming: boolean): CommandSegment {
  return {
    id: "command-1",
    kind: "command",
    command: "ls",
    cwd: null,
    exitCode: null,
    isStreaming,
    endState: null,
    progress: null,
    startedAt: 1,
    backgroundTask: false,
    stopped: false,
    parentId: null,
  };
}

const PROMPT: ChatMessage = { ...makeMessage(1, "user"), id: "prompt" };

function setup(
  isActive: boolean,
  state: "creating" | "setting-up" | "ready",
): ChatMessage {
  return { ...setupRow(isActive, [state]), id: "setup" };
}

function slice(
  id: string,
  segments: ReadonlyArray<MessageSegment>,
  runState: ChatMessage["runState"],
): ChatMessage {
  return { ...makeMessage(2, "assistant"), id, segments, runState };
}

export interface TurnStep {
  readonly name: string;
  readonly activeTurnId: string | null;
  readonly detailed: ReadonlyArray<ChatMessage>;
  /** The ids of the rows the Focused index classes `none` at this step. */
  readonly leftOut: ReadonlySet<string>;
}

function running(name: string, rows: ReadonlyArray<ChatMessage>): TurnStep {
  return {
    name,
    activeTurnId: "run",
    detailed: [PROMPT, ...rows],
    leftOut: new Set(),
  };
}

const READY = setup(false, "ready");
const FIRST = "assistant:run";
const SECOND = "assistant:run:part:1";

export const TURN_STEPS: readonly TurnStep[] = [
  running("a worktree is being created", [setup(true, "creating")]),
  running("the worktree is being set up", [setup(true, "setting-up")]),
  running("a first step is in flight", [
    READY,
    slice(FIRST, [command(true)], "running"),
  ]),
  running("a to-do list is written", [
    READY,
    slice(FIRST, [command(false), CREATE], "running"),
  ]),
  running("the to-do list changes", [
    READY,
    slice(FIRST, [command(false), CREATE, UPDATE], "running"),
  ]),
  running("a second step is in flight", [
    READY,
    slice(FIRST, [command(false), CREATE, UPDATE], null),
    slice(SECOND, [command(true)], "running"),
  ]),
  {
    name: "the turn ends",
    activeTurnId: null,
    detailed: [
      PROMPT,
      READY,
      slice(FIRST, [command(false), CREATE, UPDATE], null),
      slice(SECOND, [personSend("send-1", "Shipped.", 1)], null),
    ],
    leftOut: new Set([FIRST]),
  },
];

/** The rows a Focused window of the step's chat draws. */
export function focusedRows(step: TurnStep): ReadonlyArray<ChatMessage> {
  const skeleton: RowSkeletonEntry[] = step.detailed.map((row) => ({
    ...skeletonEntry(row.id),
    role: row.role,
    focusedClass: step.leftOut.has(row.id) ? "none" : undefined,
  }));
  return withoutRowsLeftOut(step.detailed, {
    ...windowOf({
      rowCount: skeleton.length,
      spans: [],
      skeleton,
      skeletonComplete: true,
      invalidated: false,
    }),
    focused: { ruleVersion: 1 },
  });
}
