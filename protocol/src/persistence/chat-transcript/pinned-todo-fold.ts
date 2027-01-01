import type {
  PinnedTodoItem,
  PinnedTodoSnapshot,
} from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import {
  applyParsedTaskTodoItems,
  createTaskTodoState,
  isTaskTodoToolName,
  type ParsedTaskTodo,
  type TaskTodoState,
} from "@traycer/protocol/host/agent/gui/task-todo-tools";
import type { TranscriptRowDescriptor } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type {
  TodoBlock,
  ContentBlock,
  Message,
} from "@traycer/protocol/persistence/epic/schemas";

import type {
  OpenContentBlock,
  OpenMessage,
} from "@traycer/protocol/persistence/epic/open-harness-records";

/**
 * # Where this lives, and why it moved
 *
 * The GUI parity test needs this fold in protocol because a standalone
 * OSS checkout cannot import `traycer-host`.
 *
 * # The pinned-todo fold, host-side
 *
 * The todo stack the chat pins above its scrollback. A STATEFUL accumulator
 * with a reset rule keyed on user rows, so it cannot be evaluated over a
 * window: a client holding only the tail would show whatever turn it happens to
 * have hydrated. That is why the answer ships as a scalar on
 * `chatTranscriptDerived` and why the host has to run the fold.
 *
 * ## This mirrors `chat-pinned-todos.ts`, and that is a debt
 *
 * The renderer folds rendered segments. The host folds their underlying
 * persisted records.
 *
 * The correspondence is exact rather than approximate, and the three places it
 * is load-bearing are called out at their use sites below: a `todo` segment IS
 * a `todo` block and its segment id IS `block.blockId`; a task-todo `tool`
 * segment IS a `tool_call` block whose `toolName` passes
 * {@link isTaskTodoToolName}, carrying its already-parsed `taskTodoItems`; and
 * a semantic todo item's id falls back to `` `${blockId}:item:${index}` ``,
 * which is the renderer's own synthesis in `todoItemsFromBlock`.
 *
 * Keep the folds in sync with `pinned-todo-fold-equivalence.test.tsx` in
 * the GUI until both can use one implementation.
 *
 * ## Why it walks ROWS rather than records
 *
 * The reset rule is "the first `create` after a user ROW", and a steer bubble
 * is a user row rendered from a block inside an ASSISTANT record - so a walk
 * over `chat.messages` would miss every steer reset. Walking
 * `projectTranscriptRows`'s output gets canonical order and the steer rows for
 * free, from the same enumeration the ordinals come from.
 */

function pinnedTodoItemsFromBlock(block: TodoBlock): PinnedTodoItem[] {
  // The renderer's `todoItemsFromBlock` synthesis, verbatim: a persisted todo
  // item's id is nullable and the pinned stack's is not, so an item without one
  // is keyed by its position in the block.
  return block.items.map((item, index) => ({
    id: item.id ?? `${block.blockId}:item:${index}`,
    status: item.status,
    text: item.text,
    priority: item.priority,
    activeForm: item.activeForm,
  }));
}

/**
 * Every assistant block in the transcript, by id. Two signatures, one body:
 * the host indexes the closed records it wrote and reads closed blocks back;
 * a `chat.subscribe@1.22` client indexes open ones. The body only re-keys what
 * it is given, so the closed signature is sound.
 */
export function contentBlocksById(
  messages: readonly Message[],
): ReadonlyMap<string, ContentBlock>;
export function contentBlocksById(
  messages: readonly OpenMessage[],
): ReadonlyMap<string, OpenContentBlock>;
export function contentBlocksById(
  messages: readonly OpenMessage[],
): ReadonlyMap<string, OpenContentBlock> {
  const blocks = new Map<string, OpenContentBlock>();
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const block of message.blocks) blocks.set(block.blockId, block);
  }
  return blocks;
}

/**
 * What a whole-transcript pinned-todo fold ends holding.
 *
 * Two values, because the fold maintains two and the SELECTED one does not
 * determine the other. `todo` is what the dock shows; `taskItems` is the
 * task-tool accumulator, which keeps running underneath a semantic todo that
 * outranks it and is still what a later `update`/`complete` applies to.
 *
 * Both are needed to resume the fold, and only the pair is sound. A resumer
 * given `todo` alone has to guess: seeding the accumulator from a SEMANTIC
 * todo's items either drops the delta (its id is not in there) or, worse,
 * rewrites an unrelated semantic item that happens to collide - leaving the
 * checklist wrong rather than merely stale.
 */
export interface PinnedTodoFoldResult {
  /**
   * The live pinned todo, or `null` when the fold found none - which is the
   * ordinary state for most chats.
   */
  readonly todo: PinnedTodoSnapshot | null;
  /**
   * The task-tool accumulator as of the end of the fold, whether or not `todo`
   * came from it. Empty when the transcript used no task tools.
   */
  readonly taskItems: readonly PinnedTodoItem[];
}

/**
 * The fold's running state between rows: everything {@link foldPinnedTodoRows}
 * carries from one row to the next.
 *
 * Immutable to its holders. A step copies the task accumulator before it
 * applies anything, so a caller can keep a state at a row and resume from it
 * later - the host holds one through the rows that have settled and folds the
 * live turn's rows on top of it, never re-walking the history below.
 */
export interface PinnedTodoFoldState {
  readonly taskTodoState: TaskTodoState;
  readonly latestTodo: PinnedTodoSnapshot | null;
  readonly resetTaskItemsOnNextCreate: boolean;
}

/** The state before the first row. */
export function startPinnedTodoFold(): PinnedTodoFoldState {
  return {
    taskTodoState: createTaskTodoState(),
    latestTodo: null,
    resetTaskItemsOnNextCreate: false,
  };
}

/**
 * Continue the fold over `rows`, the next rows in canonical order.
 *
 * Latest-todo selection, matching the renderer's:
 *  - semantic `todo` blocks pin as-is (newest non-empty wins),
 *  - task-todo `tool_call` blocks fold into an accumulated list through the
 *    shared protocol helpers,
 *  - a semantic todo outranks the task list within the same row,
 *  - the accumulated task items reset on the first `create` after a user row.
 *
 * `blocksById` must hold every block `rows` name; a block it lacks is skipped,
 * exactly as the whole-transcript fold skips one.
 */
export function foldPinnedTodoRows(
  state: PinnedTodoFoldState,
  rows: readonly TranscriptRowDescriptor[],
  blocksById: ReadonlyMap<string, OpenContentBlock>,
): PinnedTodoFoldState {
  // Copied, not shared: `applyParsedTaskTodoItems` mutates the accumulator,
  // and `state` may be a caller's held checkpoint.
  let taskTodoState: TaskTodoState = {
    taskTodoItemsById: new Map(state.taskTodoState.taskTodoItemsById),
    taskTodoToolItemIds: new Map(state.taskTodoState.taskTodoToolItemIds),
  };
  let latestTodo = state.latestTodo;
  let resetTaskItemsOnNextCreate = state.resetTaskItemsOnNextCreate;

  for (const row of rows) {
    const { source } = row;
    // A steer renders as a user row (`row-skeleton`'s `rowRole` agrees), so it
    // arms the reset exactly as a top-level user record does.
    if (source.kind === "user" || source.kind === "steer") {
      resetTaskItemsOnNextCreate = true;
      continue;
    }
    // Every other row kind (stopped turn, fork link, notification anchor,
    // setup card) renders no blocks of its own, so it can carry no todo.
    if (source.kind !== "assistant-slice") continue;

    let latestSemanticTodo: PinnedTodoSnapshot | null = null;
    let latestTaskTodo: PinnedTodoSnapshot | null = null;
    for (const blockId of source.blockIds) {
      const block = blocksById.get(blockId);
      if (block === undefined) continue;
      if (block.type === "todo") {
        if (block.items.length === 0) continue;
        latestSemanticTodo = {
          id: block.blockId,
          items: pinnedTodoItemsFromBlock(block),
        };
        continue;
      }
      if (block.type !== "tool_call") continue;
      if (!isTaskTodoToolName(block.toolName)) continue;

      // Parsed on the host at block-build time and persisted structured - the
      // raw tool input is not stored, so this is the only reading of it.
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
      if (items.length === 0) continue;
      latestTaskTodo = { id: `${block.blockId}:task-todo`, items };
    }

    latestTodo = latestSemanticTodo ?? latestTaskTodo ?? latestTodo;
  }

  return { taskTodoState, latestTodo, resetTaskItemsOnNextCreate };
}

/** What a fold that has reached `state` answers. */
export function pinnedTodoFoldResult(
  state: PinnedTodoFoldState,
): PinnedTodoFoldResult {
  return {
    todo: state.latestTodo,
    // Read from the accumulator rather than from `latestTodo`, which is a
    // different thing whenever a semantic todo won the selection.
    taskItems: Array.from(state.taskTodoState.taskTodoItemsById.values()),
  };
}

/**
 * Fold a whole transcript to its pinned todo and its task accumulator: the
 * steps above, from the start, over every row.
 */
export function foldPinnedTodo(
  rows: readonly TranscriptRowDescriptor[],
  blocksById: ReadonlyMap<string, OpenContentBlock>,
): PinnedTodoFoldResult {
  return pinnedTodoFoldResult(
    foldPinnedTodoRows(startPinnedTodoFold(), rows, blocksById),
  );
}
