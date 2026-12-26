import type { OpenContentBlock } from "@traycer/protocol/persistence/epic/open-harness-records";

/**
 * # Where an artifact card sits in its row
 *
 * The app's renderer moves a late HTML or canvas create/update card back
 * beside the activity that wrote it (`placeObjectArtifactCards` and
 * `objectArtifactInsertionIndex` in `rendered-messages.ts`), before it builds
 * a row's segments. This is that rule, so the focused view's segments come in
 * the order the app draws them. A change there is a change here and a new
 * `BOTS_VIEW_RULE_VERSION`.
 */

export interface PlacedArtifactCards {
  /** A row's blocks with each HTML or canvas create/update card placed. */
  readonly ordered: readonly OpenContentBlock[];
  /**
   * The blocks those cards were placed by: each card's place is the same over
   * any of the row's blocks that keep these, with their type of block and
   * their times.
   */
  readonly anchorIds: readonly string[];
}

export function placeArtifactCards(
  blocks: readonly OpenContentBlock[],
): PlacedArtifactCards {
  const ordered: OpenContentBlock[] = [];
  const anchorIds = new Set<string>();
  for (const block of blocks) {
    if (
      block.type !== "artifact_operation" ||
      block.operation === "delete" ||
      (block.kind !== "html" && block.kind !== "canvas")
    ) {
      ordered.push(block);
      continue;
    }
    const { index, anchorId } = insertionPlace(
      ordered,
      block.timestamp,
      block.blockId.startsWith(ARTIFACT_CREATE_SWEEP_PREFIX),
    );
    ordered.splice(index, 0, block);
    if (anchorId !== null) anchorIds.add(anchorId);
  }
  return { ordered, anchorIds: [...anchorIds] };
}

/**
 * When a block started, as a card's place reads it: a call's completion moves
 * its timestamp past the cards it wrote.
 */
export function blockStartedAt(block: OpenContentBlock): number {
  return block.type === "tool_call" || block.type === "subagent"
    ? (block.startedAt ?? block.timestamp)
    : block.timestamp;
}

/** The id prefix of a card the host's create sweep wrote. */
const ARTIFACT_CREATE_SWEEP_PREFIX = "artifact-create-sweep:";

/**
 * Where a card written at `timestamp` goes among the blocks already placed:
 * after the last one that started by then (an older sweep card, which carries
 * its drain time, only after activity), else before the closing text, else at
 * the end; then past cards placed at or before it. The anchor is the block that
 * decided it, `null` for the end.
 */
function insertionPlace(
  ordered: readonly OpenContentBlock[],
  timestamp: number,
  sweep: boolean,
): { readonly index: number; readonly anchorId: string | null } {
  const legacySweep =
    sweep && ordered.every((candidate) => candidate.timestamp <= timestamp);
  let insertion = -1;
  let anchorId: string | null = null;
  for (let index = ordered.length - 1; index >= 0; index -= 1) {
    const candidate = ordered[index];
    const activity =
      candidate.type === "tool_call" ||
      candidate.type === "command" ||
      candidate.type === "file_change";
    if (blockStartedAt(candidate) <= timestamp && (!legacySweep || activity)) {
      insertion = index + 1;
      anchorId = candidate.blockId;
      break;
    }
  }
  if (insertion === -1) {
    const closingText = ordered.findLastIndex(
      (candidate) => candidate.type === "text",
    );
    if (closingText === -1) {
      insertion = ordered.length;
    } else {
      insertion = closingText;
      anchorId = ordered[closingText].blockId;
    }
  }
  for (;;) {
    const next = ordered[insertion];
    if (
      next === undefined ||
      next.type !== "artifact_operation" ||
      next.timestamp > timestamp
    ) {
      return { index: insertion, anchorId };
    }
    insertion += 1;
  }
}
