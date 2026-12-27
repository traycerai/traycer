import {
  useCallback,
  useRef,
  useSyncExternalStore,
  type ReactNode,
  type RefCallback,
} from "react";
import { observeArtifactEditorEditable } from "@/editor-core/editor-editability";
import { NodeViewWrapper, type NodeViewProps } from "@tiptap/react";
import {
  AttachmentImage,
  AttachmentImageFailure,
  AttachmentImageLoading,
} from "@/components/chat/segments/attachment-image";
import { useAttachmentBlobSrc } from "@/lib/attachments/use-attachment-blob-src";

export function ArtifactImageNodeView(props: NodeViewProps): ReactNode {
  const src = readStringAttr(props.node.attrs, "src");
  const alt = readStringAttr(props.node.attrs, "alt");
  const href: unknown = props.node.attrs.href;
  const attachmentHash = readStringAttr(props.node.attrs, "attachmentHash");
  const mediaType = readStringAttr(props.node.attrs, "mediaType");
  const image = useAttachmentBlobSrc(
    attachmentHash.length > 0 ? attachmentHash : null,
    mediaType,
    null,
  );
  // A placeholder and the thumbnail have different parents. Hand focus to
  // the replacement only during the same commit, never after an unlink.
  const restoreFocus = useRef(false);
  const linkRef = useCallback<RefCallback<HTMLAnchorElement>>((anchor) => {
    if (anchor === null) return;
    const doc = anchor.ownerDocument;
    if (
      restoreFocus.current &&
      anchor.tabIndex === 0 &&
      doc.activeElement === doc.body
    ) {
      anchor.focus({ preventScroll: true });
    }
    return () => {
      if (doc.activeElement !== anchor) return;
      restoreFocus.current = true;
      queueMicrotask(() => {
        restoreFocus.current = false;
      });
    };
  }, []);
  const renderLink =
    typeof href === "string"
      ? (body: ReactNode) => (
          <ImageLink
            linkRef={linkRef}
            editor={props.editor}
            href={href}
            alt={alt}
          >
            {body}
          </ImageLink>
        )
      : undefined;
  let body: ReactNode;
  if (image.status === "loading") {
    body = (
      <AttachmentImageLoading
        label="Loading image…"
        fullWidth
        width={null}
        height={null}
      />
    );
  } else if (image.status === "computer-offline") {
    body = <AttachmentImageFailure alt={alt} reason={image.message} />;
  } else if (image.status === "unavailable") {
    body = <AttachmentImageFailure alt={alt} reason="Image unavailable" />;
  } else {
    body = (
      <AttachmentImage
        renderLink={renderLink}
        src={image.src}
        alt={alt}
        mediaType={mediaType}
        suggestedName={src.split("/").at(-1) ?? null}
        fullWidth
        width={null}
        height={null}
      />
    );
  }

  return (
    <NodeViewWrapper contentEditable={false} className="not-prose max-w-full">
      {image.status === "ready" || renderLink === undefined
        ? body
        : renderLink(body)}
    </NodeViewWrapper>
  );
}

function ImageLink(props: {
  readonly linkRef: RefCallback<HTMLAnchorElement>;
  readonly editor: NodeViewProps["editor"];
  readonly href: string;
  readonly alt: string;
  readonly children: ReactNode;
}): ReactNode {
  const { editor, alt, children, linkRef } = props;
  const subscribe = useCallback(
    (notify: () => void) => observeArtifactEditorEditable(editor, notify),
    [editor],
  );
  const editable = useSyncExternalStore(
    subscribe,
    () => editor.isEditable,
    () => false,
  );
  const href = props.href.trim();
  const nativeHash = !editable && href.startsWith("#");

  // Only viewer fragments navigate natively. The page routes every other
  // activation and ProseMirror owns the drag, including over the thumbnail.
  return (
    <a
      ref={linkRef}
      aria-label={alt.trim() || href}
      data-image-link=""
      role={nativeHash ? undefined : "link"}
      href={nativeHash ? href : undefined}
      tabIndex={editable ? undefined : 0}
      data-drag-handle=""
      draggable={false}
      className="block cursor-pointer"
    >
      {children}
    </a>
  );
}

function readStringAttr(
  attrs: Readonly<Record<string, unknown>>,
  key: string,
): string {
  const value = attrs[key];
  return typeof value === "string" ? value : "";
}
