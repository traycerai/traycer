import { dashboardPreviewCall } from "./dashboard-preview-call";
import {
  personMessageOf,
  personReactionOf,
} from "@traycer/protocol/persistence/chat-transcript/person-message";
import type { AssistantTurnRowPlan } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type { RowSkeletonFocusedClass } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import type { OpenContentBlock } from "@traycer/protocol/persistence/epic/open-harness-records";

/**
 * # Which rows the focused view needs
 *
 * The focused (bots) view draws a chat as the person's own messages, what the
 * bot sent them, and the cards and notices it draws for them; it also reads a
 * few rows it does not draw as rows of their own (an open question's card, a
 * reaction's mark). A host classifies every row of the one transcript when it
 * folds the row, so it can send the focused view those rows and nothing else.
 *
 * A row's class:
 *
 * - `drawn`: the focused view draws something of it.
 * - `pending` covers open questions, worktree setup and approvals in turns
 *   with outside activity. A stamped permission also draws a card in chat.
 * - `decoration`: drawn under or beside another row, such as a reaction's
 *   mark.
 * - `exchange`: drawn as a line only while the agent it was exchanged with is
 *   one of the task's bots or threads. Which agents are is the task's live
 *   state, which the app holds and no stored class can: the row is given with
 *   the ids of those agents (`focusedRowClasses`), and the app decides.
 * - `none`: the focused view reads nothing of it.
 * - `full`: only the whole row will do. The rule could not decide from the
 *   records it had (a block or a record the row names is missing, a block id
 *   used twice), the view reads what no copy carries (a recovery reply, a new
 *   bot's greeting instruction, where a chat was imported from), or the row
 *   is from before bots in tasks, which the view draws as the Detailed one.
 *   The focused view gets the row as the Detailed view does, so nothing
 *   visible is ever withheld.
 *
 * A turn's rows are classed over the renderer's own decisions on the
 * original turn (which slice a subagent's child is drawn in, which call
 * becomes a card, which error carries the recovery actions), never over a
 * reduced copy of it.
 */

/**
 * The version of what a host stores for the focused view: every row's class
 * now, and what later rules add beside it. A stored answer is trusted only
 * under the version that wrote it.
 *
 * Bump it whenever the same stored records could yield a different class,
 * membership, layout, selected field, event or nested-field reduction,
 * canonical digest, byte count, metadata, address, fallback or code mapping,
 * including a change in a renderer rule the focused-turn model mirrors. A
 * wording change, a working-line label or a read-time decision over unchanged
 * stored inputs (the greeting) needs no bump.
 */
export const BOTS_VIEW_RULE_VERSION = 22;

/** `unconfirmed`: the host couldn't find out whether the bot has its own. */
export type ConnectorOmissionGroup = {
  readonly services?: Readonly<Record<string, string>>;
  readonly keys: readonly string[];
} & (
  | { readonly reason: "name" | "alias" | "unconfirmed" }
  | {
      readonly reason: "settings";
      readonly provider: "claude-code" | "codex" | "grok";
    }
);

/** Start metadata is open and can arrive from another host. Copy display fields only. */
export function connectorOmissions(value: unknown): ConnectorOmissionGroup[] {
  if (!Array.isArray(value)) return [];
  const groups: ConnectorOmissionGroup[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null || !Array.isArray(item.keys))
      continue;
    const keys: string[] = item.keys.filter(
      (key: unknown) =>
        typeof key === "string" &&
        (key === "A connector" || /^[a-zA-Z0-9_-]{1,64}$/.test(key)),
    );
    if (!keys.length) continue;
    const services: [string, string][] = [];
    for (const key of keys) {
      const id: unknown = item.services?.[key];
      if (typeof id === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(id))
        services.push([key, id]);
    }
    const display = services.length
      ? { keys, services: Object.fromEntries(services) }
      : { keys };
    const { reason, provider } = item;
    if (reason === "name" || reason === "alias" || reason === "unconfirmed")
      groups.push({ reason, ...display });
    if (
      reason === "settings" &&
      (provider === "claude-code" ||
        provider === "codex" ||
        provider === "grok")
    )
      groups.push({ reason, provider, ...display });
  }
  return groups;
}

type ToolBlock = Extract<OpenContentBlock, { readonly type: "tool_call" }>;

/** Work visible on its own in Focused. A card's children are checked separately. */
export function focusedWorkDraws(block: OpenContentBlock): boolean {
  switch (block.type) {
    case "tool_call":
      return toolDraws(block);
    case "text":
      return (
        block.browserSession !== undefined ||
        block.externalReply !== undefined ||
        block.answersEvent !== undefined
      );
    case "file_change":
      return block.request != null;
    case "artifact_operation":
      return true;
    default:
      return false;
  }
}

/** `projectToolSegment`: a top-level call the bots view draws. */
export function toolDraws(block: ToolBlock): boolean {
  if (drawsRequestCard(block)) return true;
  const message = personMessageOf(block);
  if (message !== null) return message.reached;
  return liftedToolCard(block);
}

/** A host card that survives the removal of a subagent's private work. */
export function liftedToolCard(block: ToolBlock): boolean {
  if (
    (block.artifact ?? null) !== null ||
    block.skillChange !== undefined ||
    block.connectorPost !== undefined ||
    block.connectorLine !== undefined
  )
    return true;
  if (drawsRequestCard(block)) return false;
  return (
    (block.agentMessageSend ?? null) === null &&
    (block.webhook !== undefined ||
      block.triggerProposal !== undefined ||
      block.deferredTriggerProposal !== undefined ||
      block.connectorProposal !== undefined ||
      focusedSandboxCard(block) !== null ||
      dashboardPreviewCall(block) !== null)
  );
}

/**
 * Whether a call draws the card of the request it raised: a form, a secret, a
 * change in a service, or more to hear in a place. Any other permission's card
 * is drawn from the approval or the edit that asked.
 */
export function drawsRequestCard(call: Pick<ToolBlock, "request">): boolean {
  const request = call.request ?? null;
  return (
    request !== null &&
    (request.input !== null ||
      request.secret !== null ||
      request.change !== undefined ||
      request.listening !== undefined)
  );
}

type SandboxCardSource = Pick<
  ToolBlock,
  | "toolName"
  | "sandboxSetupProposal"
  | "artifact"
  | "personReaction"
  | "feedbackDraft"
  | "mcpApp"
> &
  Partial<Pick<ToolBlock, "sandbox">>;

/**
 * After requests, sends, skills and connector/trigger proposals, setup draws
 * directly in AssistantSegment. A created sandbox reaches ToolSegment only
 * after the earlier card types. A mixed stamp must never promote a private
 * tool's image, feedback draft or app into the conversation.
 */
export function focusedSandboxCard(
  call: SandboxCardSource,
): "sandboxSetup" | "sandbox" | null {
  if (call.sandboxSetupProposal !== undefined) return "sandboxSetup";
  if (
    (call.sandbox ?? null) === null ||
    (call.artifact ?? null) !== null ||
    personReactionOf(call) !== null ||
    call.toolName === "image_generation" ||
    (call.feedbackDraft ?? null) !== null ||
    (call.mcpApp ?? null) !== null
  )
    return null;
  return "sandbox";
}

/** One set of values with the index entry that carries it. */
export type FocusedRowClass = RowSkeletonFocusedClass;

/** What the id of the message carrying a person's answer to a request starts with. */
export const REQUEST_ANSWER_MESSAGE_PREFIX = "request-answer:";

export function isRequestAnswerMessageId(messageId: string): boolean {
  return messageId.startsWith(REQUEST_ANSWER_MESSAGE_PREFIX);
}

/** What the host's warning that a command ran unchecked starts its block id with. */
export const UNCHECKED_COMMAND_NOTICE_PREFIX = "shell-gate-unchecked:";

/** Whether a block or segment id is the host's warning that a command ran unchecked. */
export function isUncheckedCommandNoticeId(id: string): boolean {
  return id.startsWith(UNCHECKED_COMMAND_NOTICE_PREFIX);
}

type SubagentBlock = Extract<OpenContentBlock, { readonly type: "subagent" }>;

/**
 * Whether a subagent block draws a card: only once it has a task or some
 * progress. A name-only block (a background command surfaced as a
 * pseudo-subagent) draws nothing.
 */
export function isRenderableSubAgentBlock(
  block: Pick<SubagentBlock, "task" | "progressUpdates">,
): boolean {
  return (
    (block.task !== null && block.task.trim().length > 0) ||
    block.progressUpdates.length > 0
  );
}

/**
 * A user or steer row's class, given who wrote it, in the bots view's order
 * (`projectRow`): a person's reaction is a decoration, whatever its id; then
 * a person's message and an answer to a request are drawn (an answer another
 * agent delivered too); another agent's message is an exchange, Traycer's own
 * included: it is never drawn, but the first user row after a new bot's
 * greeting ends that turn whoever sent it, so the row has to be listed.
 */
export function focusedUserRowClass(input: {
  readonly rowId: string;
  readonly sentByAgent: boolean;
  readonly personReaction: boolean;
}): FocusedRowClass {
  if (input.personReaction) return "decoration";
  if (isRequestAnswerMessageId(input.rowId)) return "drawn";
  return input.sentByAgent ? "exchange" : "drawn";
}

/**
 * Each assistant slice's block indices with every subagent child moved into
 * the slice that holds its card (keyed by `chunkIndex`), or an empty map when
 * no child sits outside its card's slice.
 *
 * A steer splits a turn into slices, and each slice builds its segments on its
 * own - so a card's children that stream in after a steer land in a LATER
 * slice than the card, find no card there, and render flat in the parent
 * agent's voice. This homes each child block to its ROOT card's slice (a
 * nested agent follows its own parent), in block order. Membership only: the
 * plan, its row count and every row id are untouched, so the host's ordinals
 * still agree. Every slice gets a bucket, so a slice whose blocks all moved
 * out reads as EMPTY rather than falling back to its planned blocks; the
 * renderer hides that slice exactly like a slice of hidden retries.
 *
 * Shared because the host's bots-view answer for a slice reads the blocks the
 * app draws in it: a send a subagent made after a steer is drawn in its card's
 * slice, not in the slice that holds the block.
 */
export function sliceBlockIndicesHomedToCards(
  plan: AssistantTurnRowPlan,
  blocks: readonly OpenContentBlock[],
): ReadonlyMap<number, readonly number[]> {
  if (!plan.split) return NO_HOMED_SLICES;
  const sliceByIndex = new Map<number, number>();
  const homed = new Map<number, number[]>();
  for (const entry of plan.entries) {
    if (entry.kind === "steer") continue;
    homed.set(entry.chunkIndex, []);
    for (const index of entry.blockIndices) {
      sliceByIndex.set(index, entry.chunkIndex);
    }
  }
  const cardIndexById = cardBlockIndexById(blocks);
  let moved = false;
  for (let index = 0; index < blocks.length; index += 1) {
    const own = sliceByIndex.get(index);
    if (own === undefined) continue;
    const home =
      sliceByIndex.get(rootCardBlockIndex(blocks, cardIndexById, index)) ?? own;
    if (home !== own) moved = true;
    homed.get(home)?.push(index);
  }
  return moved ? homed : NO_HOMED_SLICES;
}

const NO_HOMED_SLICES: ReadonlyMap<number, readonly number[]> = new Map();

/**
 * Blocks a child can name as its card: a rendered subagent block, or a tool
 * call (a tool row that owns children draws as a card). A subagent wins an id
 * it shares with a tool call.
 */
function cardBlockIndexById(
  blocks: readonly OpenContentBlock[],
): ReadonlyMap<string, number> {
  const byId = new Map<string, number>();
  blocks.forEach((block, index) => {
    if (block.type === "subagent" && isRenderableSubAgentBlock(block)) {
      byId.set(block.blockId, index);
    }
  });
  blocks.forEach((block, index) => {
    if (block.type === "tool_call" && !byId.has(block.blockId)) {
      byId.set(block.blockId, index);
    }
  });
  return byId;
}

/**
 * The index of the outermost card a block nests under (itself when it nests
 * under none), following `parentBlockId` through blocks that nest. A cycle
 * stops where it closes.
 */
function rootCardBlockIndex(
  blocks: readonly OpenContentBlock[],
  cardIndexById: ReadonlyMap<string, number>,
  start: number,
): number {
  const seen = new Set<number>([start]);
  let current = start;
  for (;;) {
    const block = blocks[current];
    const parentId = nestsUnderCard(block)
      ? (block.parentBlockId ?? null)
      : null;
    const parentIndex =
      parentId === null ? undefined : cardIndexById.get(parentId);
    if (parentIndex === undefined || seen.has(parentIndex)) return current;
    seen.add(parentIndex);
    current = parentIndex;
  }
}

/** Whether the app draws a block inside the card it names as its parent. */
export function nestsUnderCard(block: OpenContentBlock): boolean {
  switch (block.type) {
    case "text":
    case "reasoning":
    case "error":
    case "file_change":
    case "command":
    case "subagent":
      return true;
    case "tool_call":
      return block.toolName !== "image_generation";
    default:
      return false;
  }
}
