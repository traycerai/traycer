import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { encodeBase64, utf8Bytes } from "../cloud-chat/bytes";

/**
 * The `source` a bot's picture is stored with: what it was drawn from, so a
 * Save can tell whether the stored picture shows the saved look. It is the
 * SHA-256 of the saved appearance's fields in one fixed order, as unpadded
 * base64url, so every device names the same saved look the same way. The
 * fields are the stored ones, never the pixels: two clients may draw the
 * same look to different bytes.
 */
export async function botPictureSourceOf(
  appearance: ChatAppearance | null,
): Promise<string> {
  const fields = [
    "v1",
    appearance?.mark?.kind ?? null,
    appearance?.mark?.shape ?? null,
    appearance?.color ?? null,
    appearance?.eyewear ?? null,
    appearance?.accessory ?? null,
    appearance?.createdColor ?? null,
  ];
  const text = utf8Bytes(JSON.stringify(fields));
  // A plain ArrayBuffer of exactly these bytes, as `digest` hashes a whole buffer.
  const copy = new Uint8Array(text.byteLength);
  copy.set(text);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", copy);
  return encodeBase64(new Uint8Array(digest))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}
