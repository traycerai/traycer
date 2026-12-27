import type { CopyReplacement } from "@/lib/canvas/tile-open/chat-open-gate";

/**
 * Whether the chat open gate made a {@link CopyReplacement}. The gate registers
 * the check as it loads: it imports the canvas store, which so cannot import
 * it. Until then there is none to take.
 */
let madeByGate: (replacement: CopyReplacement) => boolean = () => false;

export function checkCopyReplacementsWith(
  check: (replacement: CopyReplacement) => boolean,
): void {
  madeByGate = check;
}

export function isMadeByGate(replacement: CopyReplacement): boolean {
  return madeByGate(replacement);
}
