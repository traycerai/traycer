import { useState, type CSSProperties, type ReactNode } from "react";
import { useChatPictureFailure } from "./chat-picture-failure";
import { cn } from "@/lib/utils";
import { useChatAttachmentBlobSrc } from "@/lib/attachments/use-attachment-blob-src";
import { CHAT_IMAGE_MAX_EDGE } from "./chat-image-size";
import { ImageLightbox } from "./image-lightbox";
import {
  recordedImageFrame,
  type RecordedImageFrame,
} from "./image-result-presentation";
import { useSanitizedSvg } from "./use-sanitized-svg";

const thumbnailLimits = {
  maxHeight: CHAT_IMAGE_MAX_EDGE,
  maxWidth: `min(100%, ${CHAT_IMAGE_MAX_EDGE})`,
};

// Give Markdown the intrinsic size of the forthcoming image, including
// its normal margins. The recorded dimensions never constrain real pixels.
function MarkdownImageLoading({
  frame,
}: {
  readonly frame: RecordedImageFrame;
}): ReactNode {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${frame.width}" height="${frame.height}"/>`;
  return (
    <span
      className="relative my-3 block w-fit max-w-[min(100%,var(--image-max-edge))] overflow-hidden rounded-lg border border-border/70 bg-foreground/10 animate-pulse"
      style={{ "--image-max-edge": CHAT_IMAGE_MAX_EDGE } as CSSProperties}
    >
      <span
        inert
        aria-hidden="true"
        className="pointer-events-none invisible block w-fit max-w-full select-none"
      >
        <img
          aria-hidden="true"
          alt=""
          draggable={false}
          src={`data:image/svg+xml,${encodeURIComponent(svg)}`}
          width={frame.width}
          height={frame.height}
          style={thumbnailLimits}
          className="block h-auto w-auto max-w-full object-contain"
        />
      </span>
      <span
        role="status"
        className="absolute inset-0 flex items-center justify-center text-ui-sm text-muted-foreground"
      >
        Loading image…
      </span>
    </span>
  );
}

export function AttachmentImageLoading(props: {
  readonly label: string;
  readonly fullWidth: boolean;
  readonly width: number | null;
  readonly height: number | null;
}): ReactNode {
  const frame = recordedImageFrame(props);
  return (
    <span
      data-chat-image-unreserved={unreservedImageMarker(frame)}
      className={cn(
        "flex w-[var(--image-width)] aspect-[var(--image-aspect)] animate-pulse items-center justify-center bg-foreground/10 text-ui-sm text-muted-foreground",
        !props.fullWidth && "max-w-[var(--image-max-edge)]",
        frame !== null && "my-3 rounded-lg border border-border/70",
      )}
      style={
        {
          "--image-width": imageFrameWidth(props.fullWidth, frame),
          "--image-aspect": frame?.aspectRatio ?? 16 / 9,
          "--image-max-edge": CHAT_IMAGE_MAX_EDGE,
        } as CSSProperties
      }
      role="status"
    >
      {props.label}
    </span>
  );
}

function unreservedImageMarker(
  frame: RecordedImageFrame | null,
): "" | undefined {
  return frame === null ? "" : undefined;
}

function imageFrameWidth(
  fullWidth: boolean,
  frame: RecordedImageFrame | null,
): string {
  if (fullWidth || frame === null) return "100%";
  return `min(100%, ${frame.width}px, ${CHAT_IMAGE_MAX_EDGE}, calc(${CHAT_IMAGE_MAX_EDGE} * ${frame.aspectRatio}))`;
}

function readyFrameWidthClass(
  fullWidth: boolean,
  frame: RecordedImageFrame | null,
): string {
  if (fullWidth) return "w-full";
  if (frame !== null)
    return "w-[var(--image-width)] max-w-[var(--image-max-edge)]";
  return "w-fit max-w-[min(100%,var(--image-max-edge))]";
}

function imageIntrinsicSize(frame: RecordedImageFrame | null): {
  readonly width: number | undefined;
  readonly height: number | undefined;
} {
  if (frame === null) return { width: undefined, height: undefined };
  return { width: frame.width, height: frame.height };
}

export function AttachmentImageFailure(props: {
  readonly alt: string;
  readonly reason: string;
}): ReactNode {
  useChatPictureFailure();
  return (
    <span
      className="my-2 inline-block max-w-full text-ui-sm leading-relaxed text-muted-foreground"
      role="status"
      aria-label={
        props.alt.length > 0 ? `${props.alt}: ${props.reason}` : props.reason
      }
      data-assistant-image-failure
    >
      {props.reason}
    </span>
  );
}

function useThumbnail(source: string, mediaType: string | null) {
  const [status, setStatus] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const sanitize = mediaType === "image/svg+xml" && !source.startsWith("data:");
  const svg = useSanitizedSvg(source, sanitize);
  return {
    src: sanitize ? svg.src : source,
    status: sanitize ? svg.status : status,
    setStatus,
  };
}

function failedThumbnail(props: {
  readonly alt: string;
  readonly mediaType: string | null;
  readonly renderLink?: (thumbnail: ReactNode) => ReactNode;
}): ReactNode {
  const failure = (
    <span className="inline-flex max-w-full items-center gap-2">
      <AttachmentImageFailure
        alt={props.alt}
        reason={
          props.mediaType === "image/svg+xml"
            ? "Couldn't display this SVG."
            : "Couldn't display this image."
        }
      />
    </span>
  );
  return props.renderLink === undefined ? failure : props.renderLink(failure);
}

export function AttachmentImage(props: {
  readonly loadingFrame?: RecordedImageFrame | null;
  readonly renderLink?: (thumbnail: ReactNode) => ReactNode;
  readonly alt: string;
  readonly src: string;
  readonly mediaType: string | null;
  readonly suggestedName: string | null;
  readonly fullWidth: boolean;
  readonly width: number | null;
  readonly height: number | null;
}): ReactNode {
  const { src, status, setStatus } = useThumbnail(props.src, props.mediaType);
  const frame = recordedImageFrame(props);
  const intrinsicSize = imageIntrinsicSize(frame);
  const unreserved = unreservedImageMarker(frame);
  const linkedLoading = status === "loading" && props.renderLink !== undefined;

  if (status === "error") {
    return failedThumbnail(props);
  }
  if (props.renderLink !== undefined && src === null) {
    return props.renderLink(
      <AttachmentImageLoading label="Loading image…" {...props} />,
    );
  }
  const loadingFrame = status === "loading" ? props.loadingFrame : null;
  const thumbnail = (
    <span
      className={cn(
        "group relative my-3 block overflow-hidden rounded-lg border border-border/70 bg-foreground/6",
        readyFrameWidthClass(props.fullWidth, frame),
        loadingFrame && "hidden",
        frame !== null && "aspect-[var(--image-aspect)]",
      )}
      style={
        {
          "--image-width": imageFrameWidth(props.fullWidth, frame),
          "--image-aspect": frame?.aspectRatio,
          "--image-max-edge": CHAT_IMAGE_MAX_EDGE,
        } as CSSProperties
      }
    >
      {status === "loading" && !loadingFrame ? (
        <span
          data-chat-image-unreserved={unreserved}
          className={cn(
            "absolute inset-0 z-10 flex items-center justify-center bg-foreground/10 text-ui-sm text-muted-foreground",
            { "pointer-events-none": linkedLoading },
          )}
          role="status"
        >
          Loading image…
        </span>
      ) : null}
      {src === null ? null : (
        <ImageLightbox
          renderTrigger={props.renderLink}
          src={props.src}
          alt={props.alt}
          mediaType={props.mediaType}
          suggestedName={props.suggestedName}
          className={props.fullWidth ? "w-full" : "w-fit max-w-full"}
        >
          <img
            data-chat-image-unreserved={unreserved}
            src={src}
            alt={props.alt}
            width={intrinsicSize.width}
            height={intrinsicSize.height}
            className={cn(
              "block h-auto object-contain",
              props.fullWidth ? "w-full" : "w-auto max-w-full",
              {
                "opacity-0": status === "loading",
                "aspect-video": linkedLoading,
              },
            )}
            style={props.fullWidth ? undefined : thumbnailLimits}
            draggable={false}
            onLoad={() => setStatus("ready")}
            onError={() => setStatus("error")}
          />
        </ImageLightbox>
      )}
    </span>
  );
  return (
    <>
      {loadingFrame ? <MarkdownImageLoading frame={loadingFrame} /> : null}
      {thumbnail}
    </>
  );
}

export function ResolvedImage(props: {
  readonly loadingFrame?: RecordedImageFrame | null;
  readonly alt: string;
  readonly hash: string;
  readonly mediaType: string;
  readonly suggestedName: string | null;
  readonly width: number | null;
  readonly height: number | null;
}): ReactNode {
  const image = useChatAttachmentBlobSrc(
    props.hash,
    props.mediaType,
    null,
    null,
  );
  if (image.status === "loading") {
    if (props.loadingFrame)
      return <MarkdownImageLoading frame={props.loadingFrame} />;
    return (
      <AttachmentImageLoading
        label="Loading image…"
        fullWidth={false}
        width={props.width}
        height={props.height}
      />
    );
  }
  if (image.status === "computer-offline") {
    return <AttachmentImageFailure alt={props.alt} reason={image.message} />;
  }
  if (image.status === "unavailable") {
    return (
      <AttachmentImageFailure alt={props.alt} reason="Image unavailable" />
    );
  }
  return (
    <AttachmentImage
      key={image.src}
      loadingFrame={props.loadingFrame ?? null}
      src={image.src}
      // The resolved blob's OWN type, not `props.mediaType`: the latter is the
      // claim stored on the message, and `AttachmentImage` gates SVG
      // sanitization on what it is handed. A host-sniffed type overrides the
      // claim (see `ImageBlobResolution`), so bytes that are really SVG cannot
      // slip past the gate behind a stored `image/png`.
      mediaType={image.mediaType}
      alt={props.alt}
      suggestedName={props.suggestedName}
      fullWidth={false}
      width={props.width}
      height={props.height}
    />
  );
}
