import { deriveToolInputDetail } from "@traycer/protocol/host/agent/gui/tool-input-detail";
import { deriveToolInputSummary } from "@traycer/protocol/host/agent/gui/tool-input-summary";
import { parseTaskTodoToolPayloads } from "@traycer/protocol/host/agent/gui/task-todo-tools";
import { messageSchema } from "@traycer/protocol/persistence/epic/messages";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import { personSend } from "@/components/courier/__tests__/courier-person-send-fixture";
import { setupRow } from "@/components/courier/__tests__/courier-setup-row-fixture";
import {
  skeletonEntry,
  span,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import {
  applyIndexChange,
  hydratedRecords,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import type {
  ChatMessage,
  CommandSegment,
  MessageSegment,
  ToolSegment,
} from "@/stores/composer/chat-store";

/**
 * One turn of a bot, from its worktree to its end, as the rows of each index.
 * The Focused index reclasses the rows it does not draw, mid-turn or at its
 * end; the readers are fed from the window that update leaves.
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
const CREATE_SECOND = taskTool("task-create-2", "TaskCreate", {
  taskId: "2",
  subject: "Test the fix",
});
const CREATE_THIRD = taskTool("task-create-3", "TaskCreate", {
  taskId: "3",
  subject: "Note the fix",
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
  /** What the Focused index's update at this step classes rows as, by id. */
  readonly classed: ReadonlyMap<string, RowSkeletonEntry["focusedClass"]>;
  /** The update rewrites the body of the rows it classes, too. */
  readonly rewritten: boolean;
}

function running(name: string, rows: ReadonlyArray<ChatMessage>): TurnStep {
  return {
    name,
    activeTurnId: "run",
    detailed: [PROMPT, ...rows],
    classed: new Map(),
    rewritten: false,
  };
}

const READY = setup(false, "ready");
const FIRST = "assistant:run";
const SECOND = "assistant:run:part:1";

/** The first slice reclassed while the second is still being written. */
function settledMidTurn(
  name: string,
  firstClass: "none" | "pending",
  rewritten: boolean,
): TurnStep {
  return {
    ...running(name, [
      READY,
      slice(FIRST, [command(false), CREATE, CREATE_SECOND], null),
      slice(SECOND, [CREATE_THIRD, command(true)], "running"),
    ]),
    classed: new Map([[FIRST, firstClass]]),
    rewritten,
  };
}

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
  // A rewritten body is what would have the window drop a row it does not
  // draw; the running turn's keeps its seat.
  settledMidTurn(
    "the first slice leaves the view, its body held",
    "none",
    true,
  ),
  settledMidTurn("the first slice is pending, and loaded", "pending", false),
  {
    name: "the turn ends",
    activeTurnId: null,
    detailed: [
      PROMPT,
      READY,
      slice(FIRST, [command(false), CREATE, UPDATE], null),
      slice(SECOND, [personSend("send-1", "Shipped.", 1)], null),
    ],
    classed: new Map([[FIRST, "none"]]),
    rewritten: false,
  },
];

function record(messageId: string): Message {
  return messageSchema.parse({
    role: "user",
    messageId,
    sender: { type: "user", userId: "u-1" },
    message: { kind: "user", content: { type: "text", text: "hello" } },
    timestamp: 1000,
    sessionAnchor: null,
  });
}

/**
 * A Focused window holding every row of the step's chat, after the step's
 * index update: the rows the tile still hands its readers, unfiltered, and the
 * ones the window still seats. A row's body stands as one record of its own.
 */
export function focusedRows(step: TurnStep): {
  readonly rows: ReadonlyArray<ChatMessage>;
  readonly seated: ReadonlyArray<string>;
} {
  const indexed = step.detailed.filter((row) => row.role !== "system");
  const skeleton = indexed.map((row) => ({
    ...skeletonEntry(row.id),
    role: row.role,
  }));
  const window: TranscriptWindow = {
    ...windowOf({
      rowCount: indexed.length,
      spans: indexed.map((row, ordinal) => ({
        ...span(ordinal, [row.id]),
        messages: [record(row.id)],
      })),
      skeleton,
      skeletonComplete: true,
      invalidated: false,
    }),
    focused: { ruleVersion: 1 },
  };
  const after = applyIndexChange(window, {
    epoch: window.epoch,
    rowCount: window.rowCount,
    indexRevision: window.indexRevision + 1,
    changes: [
      {
        type: "updated",
        entries: skeleton.flatMap((entry, ordinal) => {
          const focusedClass = step.classed.get(entry.rowId);
          return focusedClass === undefined
            ? []
            : [
                {
                  ordinal,
                  entry: {
                    ...entry,
                    focusedClass,
                    bodyDigest: step.rewritten
                      ? `${entry.bodyDigest}-settled`
                      : entry.bodyDigest,
                  },
                },
              ];
        }),
      },
    ],
    activeTurnId: step.activeTurnId,
  });
  const held = new Set(
    hydratedRecords(after).messages.map((message) => message.messageId),
  );
  return {
    rows: step.detailed.filter(
      (row) => row.role === "system" || held.has(row.id),
    ),
    seated: after.spans.flatMap((seat) => seat.rowIds),
  };
}

/** The ids of the rows of `step` a window keeps seated while the turn runs. */
export function indexedRowIds(step: TurnStep): ReadonlyArray<string> {
  return step.detailed.flatMap((row) =>
    row.role === "system" ? [] : [row.id],
  );
}
