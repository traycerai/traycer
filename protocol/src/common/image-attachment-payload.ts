import { stringValue } from "@traycer/protocol/common/composer-mention-attrs";

/**
 * Whether an image node carries what the message's gallery draws it from:
 * a stored image's hash or a draft's inline bytes.
 */
export function imageAttachmentHasPayload(
  attrs: Record<string, unknown> | undefined,
): boolean {
  return (
    stringValue(attrs?.["hash"]) !== null ||
    stringValue(attrs?.["b64content"]) !== null
  );
}
