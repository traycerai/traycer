import { registerUnchargedRootSource } from "@/lib/composer/landing-image-budget";
import { scheduleLandingImageReconcile } from "@/lib/composer/landing-image-gc";

const held = new Set<ReadonlyArray<string>>();

registerUnchargedRootSource({ hashes: () => [...held].flat() });

/**
 * Keeps the bytes of attachments just taken off a message box while the person
 * can still undo that. Call it before the removal: a sweep deletes bytes no
 * draft names. The function returned lets them go.
 */
export function holdRemovedAttachmentBytes(
  hashes: ReadonlyArray<string>,
): () => void {
  held.add(hashes);
  return () => {
    if (held.delete(hashes)) scheduleLandingImageReconcile();
  };
}
