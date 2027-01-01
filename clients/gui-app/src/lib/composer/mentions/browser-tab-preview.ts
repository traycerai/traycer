/**
 * Browser sessions stay on their owning host. Attach the host, title and URL
 * plus an optional screenshot as context for remote tabs. Reuse the pasted
 * imageAttachment format to avoid new persistence or client-frame fields and
 * the persisted, chat.subscribe@1.7-gated browserAnnotations path.
 */
import { v4 as uuidv4 } from "uuid";
import { captureBrowserTabPreview } from "@/lib/browser-view/sessions/browser-sessions-coordinator";
import type { ImageAttachmentAttrs } from "@/components/chat/composer/editor/extensions/image-attachment-extension";
import type { BrowserTabMentionEntry } from "@/lib/composer/types";
import { hostNameFromLabel } from "@/hooks/agent/use-host-reachability";

/** The one line the agent reads; it names the host so "localhost" is not ambiguous. */
export function browserTabPreviewText(entry: BrowserTabMentionEntry): string {
  const hostName = hostNameFromLabel(entry.hostLabel, entry.hostId);
  return `browser tab on ${hostName}: ${entry.label} - ${entry.url}`;
}

/**
 * Asks the owning host for the still. Resolves to `null` whenever no image is
 * coming (a dormant tab, a stream that went away, a host that refused): the
 * text line is already in the composer and stands on its own.
 */
export async function fetchBrowserTabPreviewImage(
  entry: BrowserTabMentionEntry,
): Promise<ImageAttachmentAttrs | null> {
  const preview = await captureBrowserTabPreview(
    entry.coordinatorKey,
    entry.tabId,
  ).catch(() => null);
  if (preview === null || !preview.ok || preview.screenshotBase64 === null) {
    return null;
  }
  return {
    id: uuidv4(),
    fileName: `${entry.hostLabel ?? entry.hostId}-tab.jpg`,
    mimeType: "image/jpeg",
    size: null,
    b64content: preview.screenshotBase64,
    // We label the capture JPEG before the preparer classifies its bytes.
    // Keep them inline until the pending-image sweep sets eligibility.
    byHashEligible: false,
  };
}
