import { isMarkdownArtifactKind } from "@/lib/artifacts/node-display";
import type { TileKindId } from "@/stores/epics/canvas/tile-kinds";

/**
 * Whether a tile stops only what needs the task's session while there is none
 * to act on, so its pane leaves the body in reach: an artifact, whose text can
 * be read, and an opening chat, whose box is this window's alone.
 */
export function holdsItselfReadOnly(kind: TileKindId): boolean {
  return isMarkdownArtifactKind(kind) || kind === "chat-opening";
}
