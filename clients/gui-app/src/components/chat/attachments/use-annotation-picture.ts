import { useChatAttachmentScope } from "@/components/chat/chat-attachment-scope-context";
import type { ExpandedImageState } from "@/components/chat/expanded-image-dialog";
import type { ScopedImageBytesFetcher } from "@/lib/attachments/image-blob-cache";
import { chatImageWaitsFor } from "@/lib/attachments/use-chat-image-fetcher";
import { useImageBlobUrlState } from "@/lib/attachments/use-image-blob-url";
import { sniffImageMimeType } from "@/lib/attachments/image-mime-signature";
import { sessionImageBytes } from "@/lib/composer/landing-image-store";
import type { BrowserAnnotationRecord } from "@/lib/browser-view/annotation/browser-annotation-record";

/** An attached comment and where the bytes of its picture come from. */
export interface AnnotationPictureSource {
  readonly record: BrowserAnnotationRecord;
  readonly imageFetcher: ScopedImageBytesFetcher;
  /** Same-session synchronous object URL for a hash, or null if unseen. */
  readonly sessionObjectUrl: (hash: string) => string | null;
}

export function useAnnotationPicture(
  source: AnnotationPictureSource,
): ExpandedImageState {
  const hash = source.record.imageHash;
  const scope = useChatAttachmentScope();
  const blob = useImageBlobUrlState(hash, "image/png", source.imageFetcher);
  if (hash === null) return { status: "unavailable" };
  const sessionUrl = source.sessionObjectUrl(hash);
  if (sessionUrl !== null) {
    // A stored capture can have been made a WebP.
    const bytes = sessionImageBytes(hash);
    const mediaType = bytes === null ? null : sniffImageMimeType(bytes);
    return {
      status: "ready",
      src: sessionUrl,
      mediaType: mediaType ?? "image/png",
    };
  }
  if (blob.status === "ready")
    return { status: "ready", src: blob.url, mediaType: blob.mediaType };
  const message = chatImageWaitsFor(scope, blob.status);
  if (message !== null) return { status: "computer-offline", message };
  return { status: blob.status };
}
