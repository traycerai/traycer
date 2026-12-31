import type {
  ChatMessage as ChatMessageModel,
  MessageSegment,
  SegmentTodoItem,
} from "@/stores/composer/chat-store";
import {
  applyTaskTodoStep,
  isTaskTodoToolName,
  seedTaskTodoState,
  type ParsedTaskTodo,
} from "@traycer/protocol/host/agent/gui/task-todo-tools";
import { assistantRowTurnKey } from "@traycer/protocol/persistence/chat-transcript/row-projection";

export interface PinnedTodoSnapshot {
  readonly id: string;
  readonly items: ReadonlyArray<SegmentTodoItem>;
}

interface PinnedTodoRenderState {
  readonly messages: ReadonlyArray<ChatMessageModel>;
  readonly todo: PinnedTodoSnapshot | null;
}

/**
 * Who answers "which todo is pinned".
 *
 * `derive` is the legacy line: the rows are the whole history, so the fold
 * below can run over them. `host` is the windowed line: the fold is a
 * stateful accumulator with a reset rule keyed on user rows, so run over the
 * HYDRATED SUBSET it answers for whatever turns happen to be hydrated - a
 * live todo created outside the tail would vanish from the dock, reappear
 * while its span was hydrated, and vanish again on eviction. The host runs
 * the same fold over the full transcript and ships the result on every
 * snapshot (`ChatTranscriptDerived.pinnedTodo`). `todo: null` from it says
 * either that nothing is pinned or that the host is still working the list out
 * for a chat from an older file; a later snapshot then brings the list. The
 * rows must look the same in both cases, which is why a task step is hidden
 * on what it carries itself and not only on what is pinned.
 */
export type PinnedTodoAuthority =
  | { readonly kind: "derive" }
  | {
      readonly kind: "host";
      readonly todo: PinnedTodoSnapshot | null;
      /**
       * The host fold's task accumulator - `ChatTranscriptDerived`'s
       * `pinnedTaskTodoItems`, not `todo.items`.
       *
       * Separate because the fold keeps it separate: a semantic todo outranks
       * the task list for DISPLAY without replacing it, so `todo` is regularly
       * some other checklist entirely while this is the one the live turn's
       * deltas address.
       */
      readonly taskItems: ReadonlyArray<SegmentTodoItem>;
      /**
       * The running turn's key, or `null` when none is running.
       *
       * The LIVE-TURN MEMBERSHIP test - see {@link hostAuthorityPinnedTodo}.
       */
      readonly activeTurnId: string | null;
    };

type TodoSegmentModel = Extract<MessageSegment, { kind: "todo" }>;
type ToolSegmentModel = Extract<MessageSegment, { kind: "tool" }>;

interface DerivedPinnedTodo {
  readonly todo: PinnedTodoSnapshot | null;
  /**
   * Whether a list is pinned, or the accumulator still holds tasks, as it does
   * after a clear. Every task-tool segment then belongs to that list, one whose
   * payload could not be read included.
   */
  readonly hasTaskList: boolean;
}

/** Where {@link derivePinnedTodo} picks the accumulator up from. */
interface PinnedTodoFoldSeed {
  /** What the folded prefix leaves pinned. */
  readonly todo: PinnedTodoSnapshot | null;
  /** Task items already accumulated by whoever folded the prefix. */
  readonly taskItems: ReadonlyArray<SegmentTodoItem>;
  /** Whether a user row has been seen since the last `create`. */
  readonly resetOnFirstCreate: boolean;
}

/** The seed for a fold that starts at the beginning of the transcript. */
const EMPTY_PINNED_TODO_SEED: PinnedTodoFoldSeed = {
  todo: null,
  taskItems: [],
  resetOnFirstCreate: false,
};

/**
 * Resolves the pinned todo snapshot - from the rendered rows on the legacy
 * line, from the host's whole-transcript fold on the windowed one (see
 * {@link PinnedTodoAuthority}) - and strips the inline todo and task-tool
 * segments out of the rows. The pinned stack is the only place a list is
 * drawn, so the rows stay the same when a list is pinned, cleared or still on
 * its way from the host. The strip always runs over the rows this renderer
 * HOLDS, by the same rule whichever authority named the todo: see
 * {@link shouldSuppressSegment}.
 */
export function buildPinnedTodoRenderState(
  messages: ReadonlyArray<ChatMessageModel>,
  authority: PinnedTodoAuthority,
): PinnedTodoRenderState {
  const derived: DerivedPinnedTodo =
    authority.kind === "host"
      ? hostAuthorityPinnedTodo(
          messages,
          authority.todo,
          authority.taskItems,
          authority.activeTurnId,
        )
      : derivePinnedTodo(messages, EMPTY_PINNED_TODO_SEED);
  const filtered = messages
    .map((message) => {
      return filterTodoSegmentsFromMessage(message, derived.hasTaskList);
    })
    .filter((message): message is ChatMessageModel => message !== null);

  return {
    messages: filteredMessagesChanged(messages, filtered) ? filtered : messages,
    todo: derived.todo,
  };
}

function filteredMessagesChanged(
  messages: ReadonlyArray<ChatMessageModel>,
  filtered: ReadonlyArray<ChatMessageModel>,
): boolean {
  return (
    messages.length !== filtered.length ||
    filtered.some((message, index) => message !== messages[index])
  );
}

/**
 * Whether two pinned todos show the same checklist.
 *
 * The fold builds a new snapshot on every call, and it runs on every streamed
 * flush, so a todo that did not move still arrives with a new identity about
 * thirty times a second, and the dock's todo chip and list re-render with it.
 * Compared item by item, field by field, it keeps the identity it had.
 */
export function pinnedTodoSnapshotsEqual(
  left: PinnedTodoSnapshot | null,
  right: PinnedTodoSnapshot | null,
): boolean {
  if (left === null || right === null) return left === right;
  return (
    left.id === right.id &&
    left.items.length === right.items.length &&
    // `noUncheckedIndexedAccess` is off, and the lengths already match, so
    // this index is a value rather than a value-or-undefined.
    left.items.every((item, index) => todoItemsEqual(item, right.items[index]))
  );
}

function todoItemsEqual(
  left: SegmentTodoItem,
  right: SegmentTodoItem,
): boolean {
  if (left === right) return true;
  const { id, status, text, priority, activeForm, ...unlisted } = left;
  // A field added to the item and not compared below is never trusted equal:
  // this assignment stops compiling, and an item carrying one at runtime
  // reads as changed.
  const uncompared: Readonly<Record<PropertyKey, never>> = unlisted;
  return (
    Object.keys(uncompared).length === 0 &&
    id === right.id &&
    status === right.status &&
    text === right.text &&
    priority === right.priority &&
    activeForm === right.activeForm
  );
}

/**
 * Whether this row is part of the turn running right now.
 *
 * Turn MEMBERSHIP, not `runState !== null`, and the difference is a whole
 * slice. The renderer puts `runState` on the trailing assistant slice only, so
 * a turn split by a safe-point steer has a pre-steer slice with no `runState` -
 * and that is exactly where the turn's `TaskCreate` lives when the task was
 * created before the steer. Filtering on `runState` dropped it, so the trailing
 * `TaskUpdate` looked for a task the seed had never heard of: the host's own
 * seed predates the live tool call (derived snapshots update at turn
 * boundaries), so nothing had it. The dock then stayed on the stale host todo,
 * or empty, until the turn settled.
 *
 * Matched through `assistantRowTurnKey` rather than a local parse of the row
 * id, for the reason the projection module keeps that helper exported: a second
 * implementation of the id format is the drift it exists to prevent.
 */
function liveTurnSlice(
  message: ChatMessageModel,
  activeTurnId: string | null,
): boolean {
  if (activeTurnId === null) return message.runState !== null;
  // `runState` still counts on its own: the LIVE row is synthesized with the
  // `assistant:live` id before the turn's real key is known, so a membership
  // test alone would drop the very row the deltas are arriving on.
  if (message.runState !== null) return true;
  return assistantRowTurnKey(message.id) === activeTurnId;
}

/**
 * The windowed line's todo: the host's whole-transcript answer, with the live
 * turn's own rows folded on top of it.
 *
 * The host baseline alone is not enough, because `derived` rides only
 * snapshot emits and those fire at turn BOUNDARIES - turn start, turn end, a
 * restore - never per tool call. Pinning to it verbatim would freeze the dock
 * for the whole streaming turn, which is exactly when a reader watches it.
 *
 * The overlay is ordering-correct where a fold over all hydrated rows is not:
 * a row still streaming (`runState !== null`) is built from deltas, so its
 * segments are a SUPERSET of whatever persisted state the host's last emit
 * folded - if the host's todo came from this turn, the live copy holds it
 * too, and anything the live copy adds is strictly newer. A fold over all
 * hydrated rows has no such order: an old span's todo would outrank a newer
 * one the host found in an unhydrated region.
 *
 * ## The overlay RESUMES the host's fold rather than restarting it
 *
 * The task tools are a delta protocol: an `update`/`complete`/`cancel` payload
 * carries an id and a status, not the task's text. Folded onto an empty state
 * those payloads name nothing and are dropped, so a turn that only advances
 * tasks created before the last snapshot used to produce no live todo at all -
 * and the dock sat on the host's baseline, showing the OLD statuses, for the
 * whole streaming turn. That is precisely the freeze this overlay exists to
 * prevent, and the legacy fold does not have it: running over the whole
 * history, it still holds the items those updates refer to.
 *
 * So the live fold starts from the host's TASK ACCUMULATOR
 * ({@link seedTaskTodoState}), which is the same state the legacy fold would be
 * carrying at this point in the transcript.
 *
 * That accumulator is `hostTaskItems`, and it is deliberately not
 * `hostTodo.items`. The two coincide only when the host's selection happened
 * to come from the task tools; a semantic `todo` block outranks the task list
 * for display while the accumulator keeps running underneath it, so reading
 * the selection as the accumulator seeds the fold with an unrelated checklist.
 * An update-only turn then either drops its delta (that id is not in the
 * semantic items) or renames a semantic item that collides - the dock shows
 * the wrong checklist for the rest of the turn, which is worse than the freeze
 * this overlay exists to prevent.
 *
 * It starts from the host's PINNED TODO too, rather than falling back to it
 * when the live fold pins nothing. A live turn that says nothing about todos
 * keeps the host's list, and one that clears it ends with nothing pinned; a
 * fallback cannot tell the two apart and would bring a cleared list back.
 *
 * `resetOnFirstCreate` starts ARMED. The rule is "the first `create` after a
 * user row", and the user row that started this turn is outside the filtered
 * subset by construction - only the live turn's own rows survive it. Seeding
 * without arming would merge a fresh turn's new checklist into the previous
 * one's. Together the seed and the arming make the overlay agree with the
 * legacy fold on both a create-bearing turn and an update-only one.
 */
function hostAuthorityPinnedTodo(
  messages: ReadonlyArray<ChatMessageModel>,
  hostTodo: PinnedTodoSnapshot | null,
  hostTaskItems: ReadonlyArray<SegmentTodoItem>,
  activeTurnId: string | null,
): DerivedPinnedTodo {
  const isLive = (message: ChatMessageModel) =>
    liveTurnSlice(message, activeTurnId);
  const first = messages.findIndex(isLive);
  const last = messages.findLastIndex(isLive);
  return derivePinnedTodo(
    messages.filter(
      (message, index) =>
        index >= first &&
        index <= last &&
        (message.role === "user" || isLive(message)),
    ),
    {
      todo: hostTodo,
      taskItems: hostTaskItems,
      resetOnFirstCreate: true,
    },
  );
}

/**
 * Latest-todo selection over the rendered rows:
 *  - a message's segments apply in order,
 *  - a semantic `todo` segment with items pins as-is,
 *  - an empty one clears whatever is pinned, whichever id or kind it has, and
 *    everything before it in its own message; a later list or task step of the
 *    message pins again,
 *  - task-todo `tool_call` segments fold into an accumulated task list via
 *    the protocol's `applyTaskTodoStep` (id `` `${segment.id}:task-todo` ``);
 *    a step that names no task pins nothing,
 *  - of what a message still pins at its end, a semantic todo outranks the
 *    task list,
 *  - the accumulated task items reset on the first readable `create` after a
 *    user row (steer interjections render as user rows, so they reset too).
 *    Clearing leaves them alone, so a later step on a known task pins the list
 *    again.
 *
 * `foldTurnTodoRows` in `@traycer/protocol` applies the same rules to the
 * host's transcript rows.
 *
 * `seed` is where the fold PICKS UP. A fold over the whole history starts at
 * {@link EMPTY_PINNED_TODO_SEED}; the windowed overlay resumes from the host's
 * answer - see {@link hostAuthorityPinnedTodo} for why its fields have to move
 * together.
 */
function derivePinnedTodo(
  messages: ReadonlyArray<ChatMessageModel>,
  seed: PinnedTodoFoldSeed,
): DerivedPinnedTodo {
  const taskTodoState = seedTaskTodoState(seed.taskItems);
  let latestTodo = seed.todo;
  let resetTaskItemsOnNextCreate = seed.resetOnFirstCreate;

  for (const message of messages) {
    if (message.role === "user") {
      resetTaskItemsOnNextCreate = true;
    }

    let latestSemanticTodo: PinnedTodoSnapshot | null = null;
    let latestTaskTodo: PinnedTodoSnapshot | null = null;
    for (const segment of message.segments) {
      if (isTodoSegment(segment)) {
        if (segment.items.length === 0) {
          latestTodo = null;
          latestSemanticTodo = null;
          latestTaskTodo = null;
          continue;
        }
        latestSemanticTodo = { id: segment.id, items: segment.items };
        continue;
      }

      if (!isTaskTodoToolSegment(segment)) continue;

      const step = applyTaskTodoStep(
        taskTodoState,
        segment.id,
        parseTaskTodoToolSegment(segment),
        resetTaskItemsOnNextCreate,
      );
      if (step.startedOver) resetTaskItemsOnNextCreate = false;
      if (step.pinned === null) continue;
      latestTaskTodo = {
        id: `${segment.id}:task-todo`,
        items: step.pinned,
      };
    }

    latestTodo = latestSemanticTodo ?? latestTaskTodo ?? latestTodo;
  }

  return {
    todo: latestTodo,
    // A clear leaves the accumulator alone, so it still says there was a list.
    hasTaskList:
      latestTodo !== null || taskTodoState.taskTodoItemsById.size > 0,
  };
}

function filterTodoSegmentsFromMessage(
  message: ChatMessageModel,
  hasTaskList: boolean,
): ChatMessageModel | null {
  const hasSuppressedSegment = message.segments.some((segment) =>
    shouldSuppressSegment(segment, hasTaskList),
  );
  if (!hasSuppressedSegment) return message;

  const segments = message.segments.filter(
    (segment) => !shouldSuppressSegment(segment, hasTaskList),
  );
  if (
    message.role === "assistant" &&
    message.runState === null &&
    segments.length === 0
  ) {
    return null;
  }
  return { ...message, segments };
}

function isTodoSegment(segment: MessageSegment): segment is TodoSegmentModel {
  return segment.kind === "todo";
}

function isToolSegment(segment: MessageSegment): segment is ToolSegmentModel {
  return segment.kind === "tool";
}

/**
 * A todo segment never shows inline. A task-tool segment does only when the
 * chat has no list and the segment itself says nothing about one: task tools
 * are matched by name, and another tool may share one (`list_tasks`).
 */
export function shouldSuppressSegment(
  segment: MessageSegment,
  hasTaskList: boolean,
): boolean {
  if (isTodoSegment(segment)) return true;
  if (!isTaskTodoToolSegment(segment)) return false;
  return hasTaskList || isTaskListStep(segment);
}

/**
 * Whether the segment names a task, or is Claude's `TaskList`, whose call has
 * nothing to name. Any other call parsed without an id or a text may be a tool
 * that only shares the name.
 */
function isTaskListStep(segment: ToolSegmentModel): boolean {
  return parseTaskTodoToolSegment(segment).some(
    (parsed) =>
      parsed.id !== null ||
      parsed.text !== null ||
      segment.toolName === "TaskList",
  );
}

function isTaskTodoToolSegment(
  segment: MessageSegment,
): segment is ToolSegmentModel {
  return isToolSegment(segment) && isTaskTodoToolName(segment.toolName);
}

function parseTaskTodoToolSegment(
  segment: ToolSegmentModel,
): ReadonlyArray<ParsedTaskTodo> {
  // Task-todo items are parsed on the host at block-build time and persisted
  // structured (raw input is no longer stored); read them straight off the
  // segment. Null for non-task-todo tools (filtered out by the caller).
  return segment.taskTodoItems ?? [];
}
