import { clearSentPictures } from "./sent-chat-pictures";
import { imageBlobCache } from "@/lib/attachments/image-blob-cache";
import { resetChatAttachmentHostSupport } from "@/lib/attachments/use-chat-image-fetcher";
import { clearTranscriptImageBytesFor } from "@/lib/attachments/transcript-image-bytes-store";
import { clearSpriteSheetImages } from "@/lib/task-bots/sprite-sheet-images";
import {
  resetArtifactAttachmentHostSupport,
  resetEpicImageFetcherIdentity,
} from "@/lib/attachments/use-attachment-blob-src";

/**
 * Drops every in-memory image-path map that is keyed without an account id,
 * then the outgoing durable partition.
 *
 * | Map | Keyed with account? | Teardown |
 * | --- | --- | --- |
 * | `imageBlobCache` entries / in-flight fetches | no (host/epic/chat\|artifact) | `clear()` aborts and revokes |
 * | Just-sent chat pictures | per window generation | `clearSentPictures()` releases pending and verified views |
 * | Artifact image reads | one abort signal per viewer generation | reset |
 * | Artifact host-unsupported probe set | no (hostId+version) | reset |
 * | Chat host-unsupported probe set | no (hostId+version) | reset |
 * | Bot sprite sheet images | no (environment+file name) | `clearSpriteSheetImages` revokes; kept copies go with the transcript partition |
 * | Transcript hydrated index + exclusive queue | per-identity generation, singleton maps | `clearTranscriptImageBytesFor` |
 * | Image witness / reset floors | per chat session | `disposeAllChatSessions` |
 */
export function clearImagePathForIdentityTeardown(
  outgoingIdentity: string | null,
): Promise<void> {
  clearSentPictures();
  imageBlobCache.clear();
  resetEpicImageFetcherIdentity();
  resetArtifactAttachmentHostSupport();
  resetChatAttachmentHostSupport();
  clearSpriteSheetImages();
  return clearTranscriptImageBytesFor(outgoingIdentity);
}
