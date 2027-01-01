/**
 * The single centralized discriminator deciding whether a
 * pane tab renders through `StableTileSurfaceHost` (a `TileSurfaceSlot`
 * geometry anchor, real body painted elsewhere) or inline (`ActiveTabBody`'s
 * `EpicNodeTile` path). Non-chat surfaces, including pinned terminals, stay
 * inline. A remote-deleted chat also
 * stays inline - `ActiveTabBody` already renders `DeletedArtifactBody` for it,
 * and hosting a chat that's about to disappear would need the hosted body to
 * duplicate that deletion detection for no behavioral gain.
 *
 * `isHostedSurfaceEligible` is the shared candidate rule extracted so
 * `tile-surface-membership.ts`'s canvas-wide membership derivation and this
 * module's render-routing decision are structurally incapable of disagreeing
 * and assigning two owners to a remotely deleted chat.
 */
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";

export type TileSurfaceOwner = "hosted" | "inline";

export function isHostedSurfaceEligible(args: {
  readonly node: EpicCanvasTileRef;
  readonly isRemoteDeleted: boolean;
}): boolean {
  if (args.isRemoteDeleted) return false;
  if (args.node.type !== "chat") return false;
  return true;
}

export function surfaceOwnerFor(args: {
  readonly node: EpicCanvasTileRef;
  readonly isRemoteDeleted: boolean;
}): TileSurfaceOwner {
  return isHostedSurfaceEligible(args) ? "hosted" : "inline";
}
