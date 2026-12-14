import { createHash } from "node:crypto";
import type { DraftImageRead } from "@traycer-clients/shared/platform/draft-images";
import { sniffImageMimeType } from "@/lib/attachments/image-mime-signature";
import type { PendingLandingImage } from "./pending-landing-content-match";

/** Check actual durable bytes for every image claim, under the captured Clear. */
export async function pendingLandingImagesReadable(
  images: readonly PendingLandingImage[],
  revision: number,
  current: () => boolean,
  get: (hash: string) => Promise<DraftImageRead>,
): Promise<boolean> {
  const checked = new Map<
    string,
    { readonly mimeType: string; readonly size: number }
  >();
  for (const image of images) {
    if (!current()) return false;
    let result = checked.get(image.hash);
    if (result === undefined) {
      let read: DraftImageRead;
      try {
        read = await get(image.hash);
      } catch {
        return false;
      }
      if (
        !current() ||
        read.revision !== revision ||
        read.buffered === true ||
        read.bytes === null ||
        createHash("sha256").update(read.bytes).digest("hex") !== image.hash
      )
        return false;
      const mimeType = sniffImageMimeType(read.bytes);
      if (mimeType === null) return false;
      result = { mimeType, size: read.bytes.byteLength };
      checked.set(image.hash, result);
    }
    if (
      (image.mimeType !== null && image.mimeType !== result.mimeType) ||
      (image.size !== null && image.size !== result.size)
    )
      return false;
  }
  return current();
}
