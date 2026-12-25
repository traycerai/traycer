import type { DraftImageByteTarget } from "@/lib/drafts/resolve-draft-image-bytes";

/** Pasted images keep their own bytes here, so no computer is asked. */
export function draftImageByteTargetForHost(
  hostId: string | null,
): DraftImageByteTarget {
  return { hostId, client: null };
}
