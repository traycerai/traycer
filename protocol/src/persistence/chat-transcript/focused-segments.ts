import { codexRetryVisibility } from "@traycer/protocol/host/agent/gui/retry-feedback";
import { isRenderableSubAgentBlock } from "@traycer/protocol/persistence/chat-transcript/bots-view";
import type { OpenContentBlock } from "@traycer/protocol/persistence/epic/open-harness-records";

/**
 * # A slice's segments, as the renderer builds them
 *
 * The app's renderer turns each assistant slice's blocks into segments
 * (`buildAssistantSegments` in `rendered-messages.ts`): one per block that
 * draws anything, a file edit's sibling edits folded into the one that asked
 * permission, every child drawn inside the card that owns it (a tool call
 * becomes a card when a child names it), then the calls that spawned a drawn
 * subagent and the edit calls whose file change is drawn left out. This is
 * that pipeline over the original blocks, reduced to what the focused view's
 * decisions about a turn read. Each step names the renderer function it
 * mirrors; a change there is a change here and a new `BOTS_VIEW_RULE_VERSION`.
 */

/** A rendered segment, reduced to what the decisions read. */
export interface FocusedSegment {
  readonly id: string;
  readonly kind:
    | "text"
    | "reasoning"
    | "tool"
    | "card"
    | "file_change"
    | "command"
    | "approval"
    | "todo"
    | "plan"
    | "error"
    | "compaction"
    | "autonomous_resume"
    | "interview"
    | "artifact_operation"
    | "provider_notice";
  readonly block: OpenContentBlock;
  readonly parentId: string | null;
  /** A card's children, in order (only on `card`). */
  readonly children: readonly FocusedSegment[];
}

/**
 * One slice's segments as the renderer builds them (`buildAssistantSegments`):
 * each block's segment (or none), a file edit's siblings folded into its
 * request, children nested under their cards, then the spawn and edit calls
 * left out.
 */
export function sliceSegmentsOf(
  blocks: readonly OpenContentBlock[],
  harnessId: string | null,
  turnEnded: boolean,
): readonly FocusedSegment[] {
  const flat: FocusedSegment[] = [];
  for (const block of blocks) {
    const segment = segmentOf(block, harnessId, turnEnded);
    if (segment !== null) flat.push(segment);
  }
  const folded = foldFileEditSiblings(flat);
  const nested = nestUnderCards(folded);
  const spawnIds = new Set<string>();
  collectSpawnIds(nested, spawnIds);
  return withoutEditCalls(dropTools(nested, (id) => spawnIds.has(id), true));
}

/**
 * `suppressEditToolCalls`: the calls whose file change one list draws (the
 * change's id extends the call's id) left out of that list. The renderer runs
 * it on each card's children as it resolves them and on the top level, so a
 * call is matched only against the file changes beside it.
 */
function withoutEditCalls(
  segments: readonly FocusedSegment[],
): readonly FocusedSegment[] {
  const fileChangeIds = segments.flatMap((segment) =>
    segment.kind === "file_change" ? [segment.id] : [],
  );
  if (fileChangeIds.length === 0) return segments;
  return dropTools(
    segments,
    (id) =>
      fileChangeIds.some((fileChangeId) => fileChangeId.startsWith(`${id}:`)),
    false,
  );
}

/** `BLOCK_HANDLERS`: the segment a block renders as, or `null` for none. */
function segmentOf(
  block: OpenContentBlock,
  harnessId: string | null,
  turnEnded: boolean,
): FocusedSegment | null {
  const parentId = block.parentBlockId ?? null;
  const of = (kind: FocusedSegment["kind"], parent: string | null) => ({
    id: block.blockId,
    kind,
    block,
    parentId: parent,
    children: [],
  });
  switch (block.type) {
    case "text":
      if (block.providerNotice !== null) return of("provider_notice", parentId);
      // An empty text is kept when it is a recovery reply: its delivery
      // status draws without any text (`buildAssistantSegments`).
      return block.text.length === 0 && block.externalReply === undefined
        ? null
        : of("text", parentId);
    case "reasoning":
      return block.content.length === 0 ? null : of("reasoning", parentId);
    case "tool_call":
      return of("tool", parentId);
    case "file_change":
      return of("file_change", parentId);
    case "command":
      return of("command", parentId);
    case "subagent":
      return isRenderableSubAgentBlock(block) ? of("card", parentId) : null;
    case "approval":
      return of("approval", null);
    case "steer":
      return null;
    case "todo":
      return of("todo", null);
    case "plan":
      return block.markdownPreview.length > 0 ||
        block.steps.length > 0 ||
        block.fullContentRef !== null
        ? of("plan", null)
        : null;
    case "error":
      switch (codexRetryVisibility(harnessId, block.code, turnEnded)) {
        case "active":
          return of("provider_notice", parentId);
        case "hidden":
          return null;
        case null:
          return of("error", parentId);
      }
      return null;
    case "compaction":
      return of("compaction", null);
    case "autonomous_resume":
      return of("autonomous_resume", null);
    case "interview":
      return of("interview", null);
    case "artifact_operation":
      // Artifact cards stay top-level whoever wrote them.
      return of("artifact_operation", null);
  }
}

const FILE_EDIT_BLOCK_MARKER = ":file-change:";

function fileEditApprovalPrefix(blockId: string): string | null {
  const at = blockId.lastIndexOf(FILE_EDIT_BLOCK_MARKER);
  return at < 0 ? null : blockId.slice(0, at + FILE_EDIT_BLOCK_MARKER.length);
}

/**
 * `dedupeAndFoldRequestRows`: a file edit without a request whose approval
 * stamped a sibling edit with one is drawn inside that sibling's card.
 */
function foldFileEditSiblings(
  flat: readonly FocusedSegment[],
): readonly FocusedSegment[] {
  const prefixes = new Set<string>();
  for (const segment of flat) {
    if (segment.kind !== "file_change") continue;
    if (segment.block.type !== "file_change") continue;
    if ((segment.block.request ?? null) === null) continue;
    const prefix = fileEditApprovalPrefix(segment.id);
    if (prefix !== null) prefixes.add(prefix);
  }
  if (prefixes.size === 0) return flat;
  return flat.filter((segment) => {
    if (
      segment.kind !== "file_change" ||
      segment.block.type !== "file_change"
    ) {
      return true;
    }
    if ((segment.block.request ?? null) !== null) return true;
    const prefix = fileEditApprovalPrefix(segment.id);
    return prefix === null || !prefixes.has(prefix);
  });
}

/** `isSubagentChildSegment`: the kinds a card draws inside itself. */
function nestsInCard(segment: FocusedSegment): boolean {
  switch (segment.kind) {
    case "tool":
      return (
        segment.block.type !== "tool_call" ||
        segment.block.toolName !== "image_generation"
      );
    case "file_change":
    case "command":
    case "card":
    case "provider_notice":
    case "text":
    case "reasoning":
    case "error":
      return true;
    default:
      return false;
  }
}

/**
 * `nestSubagentChildren`: a tool call a child names becomes a card
 * (`withToolCardParents`); every child whose parent is a card is drawn
 * inside it; a card left unreached by a parent cycle is drawn on its own.
 */
function nestUnderCards(
  input: readonly FocusedSegment[],
): readonly FocusedSegment[] {
  const owners = new Set<string>();
  for (const segment of input) {
    if (nestsInCard(segment) && segment.parentId !== null) {
      owners.add(segment.parentId);
    }
  }
  const flat = input.map((segment) =>
    segment.kind === "tool" && owners.has(segment.id)
      ? { ...segment, kind: "card" as const }
      : segment,
  );
  const cardIds = new Set(
    flat.flatMap((segment) => (segment.kind === "card" ? [segment.id] : [])),
  );
  if (cardIds.size === 0) return flat;
  const children = new Map<string, FocusedSegment[]>();
  const topLevel: FocusedSegment[] = [];
  for (const segment of flat) {
    const parent = segment.parentId;
    if (nestsInCard(segment) && parent !== null && cardIds.has(parent)) {
      const bucket = children.get(parent) ?? [];
      bucket.push(segment);
      children.set(parent, bucket);
      continue;
    }
    topLevel.push(segment);
  }
  const reached = new Set<string>();
  const reach = (id: string): void => {
    if (reached.has(id)) return;
    reached.add(id);
    for (const child of children.get(id) ?? []) {
      if (child.kind === "card") reach(child.id);
    }
  };
  for (const segment of topLevel) {
    if (segment.kind === "card") reach(segment.id);
  }
  const unreached = flat.filter(
    (segment) => segment.kind === "card" && !reached.has(segment.id),
  );
  const resolve = (
    segment: FocusedSegment,
    ancestors: ReadonlySet<string>,
  ): FocusedSegment => {
    if (segment.kind !== "card" || ancestors.has(segment.id)) return segment;
    const path = new Set([...ancestors, segment.id]);
    return {
      ...segment,
      children: withoutEditCalls(
        (children.get(segment.id) ?? []).map((child) => resolve(child, path)),
      ),
    };
  };
  return [...topLevel, ...unreached].map((segment) =>
    resolve(segment, new Set()),
  );
}

function collectSpawnIds(
  segments: readonly FocusedSegment[],
  ids: Set<string>,
): void {
  for (const segment of segments) {
    if (segment.kind !== "card") continue;
    if (segment.block.type === "subagent") {
      const spawn = segment.block.spawnToolCallId ?? null;
      if (spawn !== null) ids.add(spawn);
    }
    collectSpawnIds(segment.children, ids);
  }
}

/** Tool segments `shouldDrop` names, removed (inside cards too when `deep`). */
function dropTools(
  segments: readonly FocusedSegment[],
  shouldDrop: (id: string) => boolean,
  deep: boolean,
): readonly FocusedSegment[] {
  return segments
    .filter((segment) => segment.kind !== "tool" || !shouldDrop(segment.id))
    .map((segment) =>
      deep && segment.kind === "card" && segment.children.length > 0
        ? {
            ...segment,
            children: dropTools(segment.children, shouldDrop, deep),
          }
        : segment,
    );
}
