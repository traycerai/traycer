import type { PinnedTodoSnapshot } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import {
  applyParsedTaskTodoItems,
  createTaskTodoState,
  isTaskTodoToolName,
  type ParsedTaskTodo,
  type TaskTodoState,
} from "@traycer/protocol/host/agent/gui/task-todo-tools";
import { assistantTurnKey } from "@traycer/protocol/persistence/chat-transcript/fork-boundary";
import type { PinnedTodoFoldState } from "@traycer/protocol/persistence/chat-transcript/pinned-todo-fold";
import type { TranscriptRowSource } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type {
  OpenContentBlock,
  OpenMessage,
} from "@traycer/protocol/persistence/epic/open-harness-records";

/**
 * # The pinned to-do fold, one turn at a time
 *
 * The to-do list a chat pins above its composer, folded over the rows of
 * `projectTranscriptRows`. It differs from `foldPinnedTodoRows` in two rules:
 *
 * - **An empty `todo` block clears** whatever is pinned: the same list, a list
 *   under another id, or a task list.
 * - **A block id resolves inside its row's own turn**, and only to-do blocks
 *   hold one. A harness reuses one id for every turn of a session, so a
 *   chat-wide lookup would show a later turn's content on an earlier row, and
 *   an unreadable block stored as text under its own id would hide a list.
 *
 * A row therefore needs nothing outside its turn, so a fold can stop at any
 * row and resume from the state there. The renderer's fold
 * (`clients/gui-app/src/components/chat/chat-pinned-todos.ts`) applies the
 * same rules to message segments.
 */

/** A block the fold reads: a to-do list, or a call to a task tool. */
export type PinnedTodoBlock =
  | Pick<
      Extract<OpenContentBlock, { type: "todo" }>,
      "type" | "blockId" | "items"
    >
  | Pick<
      Extract<OpenContentBlock, { type: "tool_call" }>,
      "type" | "blockId" | "toolName" | "taskTodoItems"
    >;

type AssistantSliceSource = Extract<
  TranscriptRowSource,
  { kind: "assistant-slice" }
>;

/** What the fold reads of a transcript row. */
export type PinnedTodoRow = {
  readonly source:
    | Pick<AssistantSliceSource, "kind" | "turnKey" | "blockIds">
    | {
        readonly kind: Exclude<TranscriptRowSource["kind"], "assistant-slice">;
      };
};

/** Each turn's to-do blocks by id, keyed by turn key. */
export type TurnTodoBlocks = ReadonlyMap<
  string,
  ReadonlyMap<string, PinnedTodoBlock>
>;

/** `block` when the fold reads it, else `null`. */
export function pinnedTodoBlockOf(
  block: OpenContentBlock,
): PinnedTodoBlock | null {
  if (block.type === "todo") return block;
  if (block.type === "tool_call" && isTaskTodoToolName(block.toolName)) {
    return block;
  }
  return null;
}

/**
 * The to-do blocks of `messages`, by turn. Within a turn the last block that
 * holds an id wins, so `messages` are given in transcript order.
 */
export function todoBlocksByTurn(
  messages: Iterable<OpenMessage>,
): TurnTodoBlocks {
  const turns = new Map<string, Map<string, PinnedTodoBlock>>();
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const raw of message.blocks) {
      const block = pinnedTodoBlockOf(raw);
      if (block === null) continue;
      const turnKey = assistantTurnKey(message);
      const turn = turns.get(turnKey);
      if (turn === undefined) {
        turns.set(turnKey, new Map([[block.blockId, block]]));
      } else {
        turn.set(block.blockId, block);
      }
    }
  }
  return turns;
}

/**
 * Continue the fold over `rows`, the next rows in canonical order.
 *
 * - A row's blocks apply in order. An empty `todo` removes everything before
 *   it, earlier blocks of the same row included; a later list or task step of
 *   the row pins again.
 * - Of what the row still pins at its end, a `todo` list outranks the task
 *   list.
 * - Task steps accumulate across turns. The first `create` after a user or
 *   steer row starts the list over. Clearing leaves the accumulator alone, so
 *   a later step on a known task pins the task list again.
 *
 * `todoBlocks` must hold every to-do block of each turn `rows` name; an id it
 * lacks is skipped.
 */
export function foldTurnTodoRows(
  state: PinnedTodoFoldState,
  rows: readonly PinnedTodoRow[],
  todoBlocks: TurnTodoBlocks,
): PinnedTodoFoldState {
  // Copied, not shared: `applyParsedTaskTodoItems` mutates the accumulator,
  // and `state` may be a caller's held checkpoint.
  let taskTodoState: TaskTodoState = {
    taskTodoItemsById: new Map(state.taskTodoState.taskTodoItemsById),
    taskTodoToolItemIds: new Map(state.taskTodoState.taskTodoToolItemIds),
  };
  let latestTodo = state.latestTodo;
  let resetTaskItemsOnNextCreate = state.resetTaskItemsOnNextCreate;

  for (const { source } of rows) {
    // A steer renders as a user row, so it arms the reset as one does.
    if (source.kind === "user" || source.kind === "steer") {
      resetTaskItemsOnNextCreate = true;
      continue;
    }
    if (source.kind !== "assistant-slice") continue;
    const turn = todoBlocks.get(source.turnKey);
    if (turn === undefined) continue;

    let list: PinnedTodoSnapshot | null = null;
    let tasks: PinnedTodoSnapshot | null = null;
    for (const blockId of source.blockIds) {
      const block = turn.get(blockId);
      if (block === undefined) continue;
      if (block.type === "todo") {
        if (block.items.length === 0) {
          latestTodo = null;
          list = null;
          tasks = null;
          continue;
        }
        list = {
          id: block.blockId,
          // A stored item's id is nullable and the pinned list's is not, so an
          // item without one is keyed by its place in the block.
          items: block.items.map((item, index) => ({
            id: item.id ?? `${block.blockId}:item:${index}`,
            status: item.status,
            text: item.text,
            priority: item.priority,
            activeForm: item.activeForm,
          })),
        };
        continue;
      }

      const parsedItems: readonly ParsedTaskTodo[] = block.taskTodoItems ?? [];
      if (
        resetTaskItemsOnNextCreate &&
        parsedItems.some((parsed) => parsed.action === "create")
      ) {
        taskTodoState = createTaskTodoState();
        resetTaskItemsOnNextCreate = false;
      }
      const items = applyParsedTaskTodoItems(
        taskTodoState,
        block.blockId,
        parsedItems,
      );
      if (items.length > 0) {
        tasks = { id: `${block.blockId}:task-todo`, items };
      }
    }

    latestTodo = list ?? tasks ?? latestTodo;
  }

  return { taskTodoState, latestTodo, resetTaskItemsOnNextCreate };
}
