import type { ReactNode } from "react";
import {
  AttachmentImageTile,
  AttachmentPicture,
} from "@/components/chat/attachments/attachment-image-tile";
import {
  ExpandedImageBody,
  type ExpandedImageState,
} from "@/components/chat/expanded-image-dialog";
import { useChatAttachmentScope } from "@/components/chat/chat-attachment-scope-context";
import type { ComposerImageAtom } from "@/lib/composer/image-atoms";
import { type ScopedImageBytesFetcher } from "@/lib/attachments/image-blob-cache";
import { chatImageWaitsFor } from "@/lib/attachments/use-chat-image-fetcher";
import { useImageBlobUrlState } from "@/lib/attachments/use-image-blob-url";
import type { ImageAttachmentDisplayLabel } from "@/lib/composer/image-attachment-labels";

/** Where a draft image's bytes come from; the chip and the expanded view share it. */
interface ComposerImageSource {
  atom: ComposerImageAtom;
  /** Streams a hash's bytes when no synchronous source is available, scoped to the subject those bytes are authorized against. */
  fetcher: ScopedImageBytesFetcher;
  /** Same-session synchronous object-URL for a hash, or null if unseen. */
  sessionObjectUrl: (hash: string) => string | null;
}

interface ImageAttachmentChipProps extends ComposerImageSource {
  displayLabel: ImageAttachmentDisplayLabel;
  /** `null` while the message is being sent. */
  onRemove: (() => void) | null;
  /** Opens the strip's viewer at this image. */
  onOpen: () => void;
}

function composerImageAlt(atom: ComposerImageAtom): string {
  return atom.fileName.length > 0 ? atom.fileName : "Pasted image";
}

function useComposerImage(source: ComposerImageSource): ExpandedImageState {
  const { atom, fetcher, sessionObjectUrl } = source;
  const dataUrl =
    atom.b64content === null
      ? null
      : `data:${atom.mimeType};base64,${atom.b64content}`;
  // Priority: a same-session paste's synchronous object-URL (no flash), then the
  // async blob stream for a restored hash, then chat's inline base64. The hook is
  // called unconditionally; for a base64-only atom (`hash === null`) it returns
  // null, so the `dataUrl` fallback keeps chat paste instant.
  const sessionUrl = atom.hash === null ? null : sessionObjectUrl(atom.hash);
  const scope = useChatAttachmentScope();
  const blob = useImageBlobUrlState(atom.hash, atom.mimeType, fetcher);
  const src = sessionUrl ?? blob.url ?? dataUrl;
  // A restored hash's bytes are typed by the serving host's sniff, which can
  // disagree with the stored claim and decides whether Copy is offered at all.
  // The claim only stands where it IS the source: a same-session paste or
  // inline base64.
  const mediaType =
    sessionUrl === null && blob.status === "ready"
      ? blob.mediaType
      : atom.mimeType;
  if (src !== null) return { status: "ready", src, mediaType };
  const message = chatImageWaitsFor(scope, blob.status);
  if (message !== null) return { status: "computer-offline", message };
  return blob.status === "unavailable"
    ? { status: "unavailable" }
    : { status: "loading" };
}

export function ImageAttachmentChip(props: ImageAttachmentChipProps) {
  const { atom, onRemove } = props;
  return (
    <AttachmentImageTile
      label={props.displayLabel}
      image={useComposerImage(props)}
      alt={composerImageAlt(atom)}
      onOpen={props.onOpen}
      onRemove={onRemove}
    />
  );
}

/** The image small, for the list beside the expanded view. */
export function ComposerImageThumbnail(props: ComposerImageSource): ReactNode {
  return <AttachmentPicture image={useComposerImage(props)} alt="" />;
}

/** The strip's shown image, resolved the way its chip resolves the thumbnail. */
export function ExpandedComposerImage(props: ComposerImageSource): ReactNode {
  const image = useComposerImage(props);
  return (
    <ExpandedImageBody
      alt={composerImageAlt(props.atom)}
      image={image}
      suggestedName={
        props.atom.fileName.length > 0 ? props.atom.fileName : null
      }
    />
  );
}
