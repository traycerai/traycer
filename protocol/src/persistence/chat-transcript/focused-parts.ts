import { isTaskTodoToolName } from "@traycer/protocol/host/agent/gui/task-todo-tools";
import {
  isRenderableSubAgentBlock,
  nestsUnderCard,
  sliceBlockIndicesHomedToCards,
} from "@traycer/protocol/persistence/chat-transcript/bots-view";
import {
  authoredRowAnswer,
  type FocusedRowAnswer,
} from "@traycer/protocol/persistence/chat-transcript/focused-classes";
import {
  cardStub,
  declinedShape,
  displayOrder,
  emptyStub,
  leadingAutonomousResumeId,
  partCopy,
  shownIds,
  steerCopy,
  type FocusedPartBlocks,
  type FocusedTurnDeclineReason,
} from "@traycer/protocol/persistence/chat-transcript/focused-body";
import {
  autonomousResumeCopy,
  fileEditCopy,
  neutralToolCallCopy,
  toolCallCopy,
} from "@traycer/protocol/persistence/chat-transcript/focused-copies";
import { blockStartedAt } from "@traycer/protocol/persistence/chat-transcript/focused-placement";
import {
  focusedTurnSlices,
  sliceExchangeAgentIds,
  type FocusedSliceModel,
} from "@traycer/protocol/persistence/chat-transcript/focused-turn";
import {
  assistantSliceRowId,
  planAssistantTurnRows,
  queueSteerRowId,
  type AssistantTurnRowPlan,
} from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type {
  OpenContentBlock,
  OpenMessage,
} from "@traycer/protocol/persistence/epic/open-harness-records";

/**
 * # What the focused view is sent of a turn that still runs
 *
 * A running turn is stored as several assistant records, its PARTS. A part is
 * closed once a later record of the turn exists; the caller knows that. A
 * closed part is SETTLED, and sent reduced, when nothing in it waits for more
 * and everything the app decides about its blocks can be decided from the
 * part alone. Any other part is sent whole, with every live change.
 *
 * The app draws the turn from its parts put together, so a reduced part keeps,
 * beside what its own rows show, whatever the app reads of it to draw the rest
 * of the turn:
 *
 * - each card, which a later part's blocks may nest under;
 * - the steps the pinned to-do list is folded from (the app folds the running
 *   turn's own steps over the list the host sent before the turn);
 * - every file edit, which the count of changed files is taken from until the
 *   turn ends, and which a request card of the same approval lists, in
 *   whichever part it is;
 * - stubs for each run of left-out blocks (`gapStubs`), so a late
 *   artifact card of a later part finds the same place, and every run between
 *   steers keeps its chunk index and row id.
 */

type AssistantRecord = Extract<OpenMessage, { readonly role: "assistant" }>;
type UserRecord = Extract<OpenMessage, { readonly role: "user" }>;
type ToolCallBlock = Extract<OpenContentBlock, { readonly type: "tool_call" }>;
type FileChangeBlock = Extract<
  OpenContentBlock,
  { readonly type: "file_change" }
>;
type SubagentBlock = Extract<OpenContentBlock, { readonly type: "subagent" }>;
type TodoBlock = Extract<OpenContentBlock, { readonly type: "todo" }>;

/**
 * Why a closed part is sent whole:
 *
 * - `running`: a step or a card in it has not finished;
 * - `waiting`: a question, an approval or a request in it is open;
 * - `error`: an error or a retry notice outside the part's own cards, which
 *   the turn's later errors decide the drawing of;
 * - `routing-receipt`: a routing notice an error of a later part may pair with;
 * - `cut-card`: a block whose parent is not a subagent's card in this part;
 * - `late-card`: an artifact card whose place may lie before the part;
 * - `repeated-block`: a block id the part holds twice;
 * - `other-order`: the reduced part would not draw what the whole one draws,
 *   as with a recovery reply, which only the whole record draws;
 * - the shapes no reduced body carries (`declinedShape`).
 */
export type FocusedPartHold =
  | "running"
  | "waiting"
  | "error"
  | "routing-receipt"
  | "cut-card"
  | "late-card"
  | "repeated-block"
  | FocusedTurnDeclineReason;

export type FocusedPart =
  | { readonly settled: true; readonly copy: FocusedPartBlocks }
  | { readonly settled: false; readonly hold: FocusedPartHold };

/** A closed part's reduced copy, or why it is sent whole. */
export function settledFocusedPart(input: {
  readonly record: AssistantRecord;
  /** The user records its steers steered in, by message id. */
  readonly steeredUsers: ReadonlyMap<string, UserRecord>;
}): FocusedPart {
  const { blocks, messageId, sender } = input.record;
  const byId = new Map(blocks.map((block) => [block.blockId, block] as const));
  const hold =
    blocks.map((block) => blockHold(block, byId)).find(isHold) ??
    lateCardHold(blocks);
  if (hold !== null) return { settled: false, hold };
  const plan = planAssistantTurnRows(blocks);
  const models = modelsOf(blocks, plan, sender.harnessId);
  if (models === "unknown") return { settled: false, hold: "repeated-block" };

  const shownIn = new Map<string, FocusedSliceModel>();
  const todoSteps = new Set<OpenContentBlock>();
  for (const model of models.values()) {
    for (const id of shownIds(model)) shownIn.set(id, model);
    for (const step of todoStepsOf(model)) todoSteps.add(step);
  }
  const resumeId = leadingAutonomousResumeId(blocks);
  const copyOf = (block: OpenContentBlock): OpenContentBlock | null => {
    const model = shownIn.get(block.blockId);
    switch (block.type) {
      case "steer":
        return steerCopy(block, input.steeredUsers);
      case "file_change":
        return editCopy(block);
      case "todo":
        return todoSteps.has(block) ? todoCopy(block) : null;
      case "tool_call": {
        const drawn = model === undefined ? null : toolCallCopy(block);
        return todoSteps.has(block) ? taskStepCopy(block, drawn) : drawn;
      }
      case "subagent":
        return isRenderableSubAgentBlock(block) ? liveCard(block) : null;
      case "autonomous_resume":
        return block.blockId === resumeId ? autonomousResumeCopy(block) : null;
      default:
        return model === undefined ? null : partCopy(block, model);
    }
  };
  const kept = new Map<string, OpenContentBlock>();
  // Kept for the to-do list and the changed files alone: nothing is drawn at
  // their place, so left-out blocks on both sides of one are one run.
  const placeless = new Set<string>();
  for (const block of blocks) {
    const copy = copyOf(block);
    if (copy === null) continue;
    kept.set(block.blockId, copy);
    if (
      (block.type === "file_change" || todoSteps.has(block)) &&
      !shownIn.has(block.blockId)
    ) {
      placeless.add(block.blockId);
    }
  }
  const shape = declinedShape(blocks, kept);
  if (shape !== null) return { settled: false, hold: shape };

  const copied = withGapStubs(blocks, plan, kept, placeless);
  const reduced = modelsOf(
    copied,
    planAssistantTurnRows(copied),
    sender.harnessId,
  );
  return reduced !== "unknown" && drawingOf(reduced) === drawingOf(models)
    ? { settled: true, copy: { messageId, blocks: copied } }
    : { settled: false, hold: "other-order" };
}

/**
 * The class of each row of a running turn that no later block can change, by
 * row id: a row before the turn's last slice, drawn from settled parts alone.
 * A row left out has no class yet; one that draws a card has none until the
 * turn ends, since a finished subagent can be given more work, which is drawn
 * in its card's row.
 */
export function settledFocusedRows(input: {
  readonly turnKey: string;
  /**
   * Every assistant record of the turn so far, in walk order; a settled one
   * with its copy's blocks.
   */
  readonly records: readonly AssistantRecord[];
  readonly settledMessageIds: ReadonlySet<string>;
  /** The turn's steered user records, by message id. */
  readonly steeredUsers: ReadonlyMap<string, UserRecord>;
}): ReadonlyMap<string, FocusedRowAnswer> {
  const blocks = input.records.flatMap((record) => record.blocks);
  const settled = input.records.flatMap((record) =>
    record.blocks.map(() => input.settledMessageIds.has(record.messageId)),
  );
  const plan = planAssistantTurnRows(blocks);
  const models = modelsOf(
    blocks,
    plan,
    input.records.at(0)?.sender.harnessId ?? null,
  );
  const rows = new Map<string, FocusedRowAnswer>();
  if (models === "unknown") return rows;
  const last = plan.entries.findLastIndex((entry) => entry.kind === "slice");
  for (const entry of plan.entries.slice(0, Math.max(last, 0))) {
    if (entry.kind === "slice") {
      const model = models.get(entry.chunkIndex);
      if (
        model !== undefined &&
        entry.blockIndices.every((index) => settled[index]) &&
        model.segments.every((segment) => segment.kind !== "card")
      ) {
        rows.set(
          assistantSliceRowId(input.turnKey, entry.chunkIndex, plan.split),
          {
            // The running reduction has no start events. Its first slice
            // can still carry a connector card until the final fold decides.
            focusedClass:
              entry.chunkIndex === 0 &&
              (model.focusedClass === "none" ||
                model.focusedClass === "exchange")
                ? "pending"
                : model.focusedClass,
            exchangeAgentIds: sliceExchangeAgentIds(model),
          },
        );
      }
      continue;
    }
    const block = blocks[entry.blockIndex];
    if (block.type !== "steer" || !settled[entry.blockIndex]) continue;
    const user = input.steeredUsers.get(block.messageId);
    const rowId =
      user === undefined ? queueSteerRowId(block.queueItemId) : user.messageId;
    rows.set(
      rowId,
      user === undefined
        ? authoredRowAnswer(rowId, block.sender, block.content)
        : authoredRowAnswer(rowId, user.sender, user.message.content),
    );
  }
  return rows;
}

/** What each slice draws, in order, for one form of a part to match another. */
function drawingOf(models: ReadonlyMap<number, FocusedSliceModel>): string {
  return JSON.stringify(
    Array.from(models, ([chunkIndex, model]) => [
      chunkIndex,
      model.focusedClass,
      model.exchangeAgentIds,
      displayOrder(model),
    ]),
  );
}

function modelsOf(
  blocks: readonly OpenContentBlock[],
  plan: AssistantTurnRowPlan,
  harnessId: string | null,
): ReadonlyMap<number, FocusedSliceModel> | "unknown" {
  const blocksById = new Map(
    blocks.map((block) => [block.blockId, block] as const),
  );
  if (blocksById.size !== blocks.length) return "unknown";
  return focusedTurnSlices({
    slices: plan.entries.flatMap((entry) =>
      entry.kind === "slice"
        ? [
            {
              chunkIndex: entry.chunkIndex,
              split: plan.split,
              blockIds: entry.blockIndices.map(
                (index) => blocks[index].blockId,
              ),
            },
          ]
        : [],
    ),
    blocksById,
    harnessId,
    events: [],
  });
}

function isHold(hold: FocusedPartHold | null): hold is FocusedPartHold {
  return hold !== null;
}

/** What one block alone holds its part back for. */
function blockHold(
  block: OpenContentBlock,
  byId: ReadonlyMap<string, OpenContentBlock>,
): FocusedPartHold | null {
  const parentId = block.parentBlockId ?? null;
  if (parentId !== null) {
    // Blocks nest under a call only in an imported turn, which never runs.
    const parent = byId.get(parentId);
    if (parent?.type !== "subagent" || !isRenderableSubAgentBlock(parent)) {
      return "cut-card";
    }
  }
  switch (block.type) {
    case "tool_call":
    case "file_change":
      if (block.status === "streaming") return "running";
      return isOpenRequest(block.request) ? "waiting" : null;
    case "approval":
      return block.decision === null || isOpenRequest(block.request)
        ? "waiting"
        : null;
    case "interview":
      return block.status === "streaming" ? "waiting" : null;
    case "error":
      return parentId === null ? "error" : null;
    case "text":
      if (block.status === "streaming") return "running";
      return (block.providerNotice?.receipt ?? null) === null
        ? null
        : "routing-receipt";
    case "command":
    case "subagent":
    case "reasoning":
    case "plan":
    case "compaction":
      return block.status === "streaming" ? "running" : null;
    case "todo":
    case "steer":
    case "artifact_operation":
    case "autonomous_resume":
      return null;
  }
}

function isOpenRequest(request: ToolCallBlock["request"]): boolean {
  return request?.settlement === null;
}

/**
 * An artifact card in the part's first run is placed among that run's blocks
 * and those of the parts before it. Its place is known here only when a block
 * of the run had started by the card's time (`placeArtifactCards`).
 */
function lateCardHold(
  blocks: readonly OpenContentBlock[],
): FocusedPartHold | null {
  let earliest = Number.POSITIVE_INFINITY;
  for (const block of blocks) {
    if (block.type === "steer") return null;
    if (
      block.type === "artifact_operation" &&
      block.operation !== "delete" &&
      (block.kind === "html" || block.kind === "canvas") &&
      earliest > block.timestamp
    ) {
      return "late-card";
    }
    earliest = Math.min(earliest, blockStartedAt(block));
  }
  return null;
}

/**
 * A card of a running turn: `cardStub` with the call that spawned it, which
 * the app leaves out wherever in the turn it is.
 */
function liveCard(block: SubagentBlock): OpenContentBlock {
  const stub = cardStub(block, blockStartedAt(block));
  return stub.type === "subagent"
    ? { ...stub, spawnToolCallId: block.spawnToolCallId }
    : stub;
}

/**
 * The steps of a slice the pinned to-do list is folded from
 * (`derivePinnedTodo`): every task call, and the last whole list, which
 * replaces the slice's earlier ones or, when empty, clears all before it.
 */
function todoStepsOf(
  model: FocusedSliceModel,
): readonly (TodoBlock | ToolCallBlock)[] {
  const top = model.segments.map((segment) => segment.block);
  const lastList = top.findLast((block) => block.type === "todo");
  return top.filter(
    (block): block is TodoBlock | ToolCallBlock =>
      block === lastList ||
      (block.type === "tool_call" && isTaskTodoToolName(block.toolName)),
  );
}

/**
 * A file edit with what the changed-files count reads of it: `fileEditCopy`
 * with the change it made, by its hashes and line counts.
 */
function editCopy(block: FileChangeBlock): FileChangeBlock {
  return {
    ...fileEditCopy(block),
    diffSource: block.diffSource,
    beforeHash: block.beforeHash,
    afterHash: block.afterHash,
    additions: block.additions,
    deletions: block.deletions,
    reason: block.reason,
  };
}

function todoCopy(block: TodoBlock): TodoBlock {
  return {
    blockId: block.blockId,
    status: block.status,
    timestamp: block.timestamp,
    parentBlockId: block.parentBlockId,
    type: "todo",
    items: block.items,
  };
}

/** A task call as the list reads it, on top of the card it draws, if any. */
function taskStepCopy(
  block: ToolCallBlock,
  drawn: ToolCallBlock | null,
): ToolCallBlock {
  return {
    ...(drawn ?? neutralToolCallCopy(block)),
    toolName: block.toolName,
    taskTodoItems: block.taskTodoItems,
  };
}

/** The kept copies in order, with stubs for each run left out between them. */
function withGapStubs(
  blocks: readonly OpenContentBlock[],
  plan: AssistantTurnRowPlan,
  kept: ReadonlyMap<string, OpenContentBlock>,
  placeless: ReadonlySet<string>,
): readonly OpenContentBlock[] {
  // The row a card's block is drawn in, where a steer parted it from its card.
  const rowOf = new Map<string, number>();
  for (const [row, indices] of sliceBlockIndicesHomedToCards(plan, blocks)) {
    for (const index of indices) rowOf.set(blocks[index].blockId, row);
  }
  const out: OpenContentBlock[] = [];
  let gap: OpenContentBlock[] = [];
  for (const block of blocks) {
    const copy = kept.get(block.blockId);
    if (copy === undefined || placeless.has(block.blockId)) {
      gap.push(block);
    } else {
      out.push(...gapStubs(gap, kept, rowOf), copy);
      gap = [];
    }
  }
  out.push(...gapStubs(gap, kept, rowOf));
  return out;
}

/**
 * Stands in for a run of left-out blocks, in which a kept copy nothing is drawn
 * at stays where it is. A late artifact card goes after the last block that had
 * started by its time, else before its row's last text (`placeArtifactCards`).
 * So of each row the run is cut at its last text, and either side is one stub,
 * as early as its earliest block, for each card its blocks nest under: a card
 * then goes to the same side of that text, and cards on one side stand in the
 * order of their times. An old host's sweep card asks more, and no turn that
 * still runs holds one.
 */
function gapStubs(
  gap: readonly OpenContentBlock[],
  kept: ReadonlyMap<string, OpenContentBlock>,
  rowOf: ReadonlyMap<string, number>,
): readonly OpenContentBlock[] {
  const lastTexts = new Map<number | undefined, string>();
  for (const block of gap) {
    if (block.type === "text")
      lastTexts.set(rowOf.get(block.blockId), block.blockId);
  }
  const pastText = new Set<number | undefined>();
  const sides = new Map<string, OpenContentBlock[]>();
  for (const block of gap) {
    if (kept.has(block.blockId)) continue;
    const row = rowOf.get(block.blockId);
    if (lastTexts.get(row) === block.blockId) pastText.add(row);
    const side = JSON.stringify([pastText.has(row), cardIdOf(block)]);
    const siblings = sides.get(side);
    if (siblings === undefined) sides.set(side, [block]);
    else siblings.push(block);
  }
  const stubs = new Map<string, OpenContentBlock>();
  for (const siblings of sides.values()) {
    const first = siblings[0];
    const startedAt = Math.min(...siblings.map(blockStartedAt));
    const isLastText =
      lastTexts.get(rowOf.get(first.blockId)) === first.blockId;
    stubs.set(first.blockId, {
      ...(isLastText
        ? emptyStub(first, startedAt)
        : emptyReasoning(first.blockId, startedAt)),
      parentBlockId: cardIdOf(first),
    });
  }
  return gap.flatMap((block) => {
    const copy = kept.get(block.blockId) ?? stubs.get(block.blockId);
    return copy === undefined ? [] : [copy];
  });
}

/** The card a block nests under, if any. */
function cardIdOf(block: OpenContentBlock): string | null {
  return nestsUnderCard(block) ? (block.parentBlockId ?? null) : null;
}

function emptyReasoning(blockId: string, timestamp: number): OpenContentBlock {
  return {
    blockId,
    status: "completed",
    timestamp,
    parentBlockId: null,
    type: "reasoning",
    content: "",
    startedAt: null,
  };
}
