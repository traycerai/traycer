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

/** A row's blocks with each HTML or canvas create/update card placed. */
export function placeArtifactCards(
  blocks: readonly OpenContentBlock[],
): readonly OpenContentBlock[] {
  const ordered: OpenContentBlock[] = [];
  for (const block of blocks) {
    if (
      block.type !== "artifact_operation" ||
      block.operation === "delete" ||
      (block.kind !== "html" && block.kind !== "canvas")
    ) {
      ordered.push(block);
      continue;
    }
    ordered.splice(
      insertionIndex(
        ordered,
        block.timestamp,
        block.blockId.startsWith(ARTIFACT_CREATE_SWEEP_PREFIX),
      ),
      0,
      block,
    );
  }
  return ordered;
}

/** The id prefix of a card the host's create sweep wrote. */
const ARTIFACT_CREATE_SWEEP_PREFIX = "artifact-create-sweep:";

/**
 * Where a card written at `timestamp` goes among the blocks already placed:
 * after the last one that started by then (an older sweep card, which carries
 * its drain time, only after activity), else before the closing text, else at
 * the end; then past cards placed at or before it.
 */
function insertionIndex(
  ordered: readonly OpenContentBlock[],
  timestamp: number,
  sweep: boolean,
): number {
  const legacySweep =
    sweep && ordered.every((candidate) => candidate.timestamp <= timestamp);
  let insertion = -1;
  for (let index = ordered.length - 1; index >= 0; index -= 1) {
    const candidate = ordered[index];
    const activity =
      candidate.type === "tool_call" ||
      candidate.type === "command" ||
      candidate.type === "file_change";
    // A call's completion moves its timestamp past the cards it wrote.
    const anchorTimestamp =
      candidate.type === "tool_call" || candidate.type === "subagent"
        ? (candidate.startedAt ?? candidate.timestamp)
        : candidate.timestamp;
    if (anchorTimestamp <= timestamp && (!legacySweep || activity)) {
      insertion = index + 1;
      break;
    }
  }
  if (insertion === -1) {
    const closingText = ordered.findLastIndex(
      (candidate) => candidate.type === "text",
    );
    insertion = closingText === -1 ? ordered.length : closingText;
  }
  for (;;) {
    const next = ordered[insertion];
    if (
      next === undefined ||
      next.type !== "artifact_operation" ||
      next.timestamp > timestamp
    ) {
      return insertion;
    }
    insertion += 1;
  }
}
