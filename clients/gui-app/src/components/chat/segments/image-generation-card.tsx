import { useChatRowSendRecord } from "../chat-row-turn-context";
import { type CSSProperties, type ReactNode } from "react";
import type {
  ImageGenerationResult,
  ToolInputDetail,
} from "@traycer/protocol/persistence/epic/content-blocks";
import type { SegmentEndState } from "@/stores/composer/chat-store";
import { useChatAttachmentBlobSrc } from "@/lib/attachments/use-attachment-blob-src";
import { ChatPicture } from "./chat-picture";
import { CHAT_IMAGE_MAX_EDGE } from "./chat-image-size";
import { AttachmentImageFailure } from "./attachment-image";
import { useSanitizedSvg } from "./use-sanitized-svg";
import {
  ImageGeneration,
  type ImageGenerationStatus,
} from "./image-generation/image-generation";
import { ImageLightbox } from "./image-lightbox";
import {
  imageResultFileName,
  recordedImageAspectRatio,
} from "./image-result-presentation";

interface ImageGenerationCardProps {
  readonly id: string;
  readonly inputSummary: string | null;
  readonly inputDetail: ToolInputDetail | null;
  readonly error: string | null;
  readonly isStreaming: boolean;
  readonly endState: SegmentEndState;
  readonly stopped: boolean;
  readonly imageResults: ReadonlyArray<ImageGenerationResult>;
}

interface GenerationPresentation {
  readonly aspectRatio: number;
  readonly prompt: string;
}

export function ImageGenerationCard(
  props: ImageGenerationCardProps,
): ReactNode {
  const messageId = useChatRowSendRecord()?.(props.id);
  const presentation = generationPresentation(
    props.inputSummary,
    props.inputDetail,
  );
  const status = generationStatus({
    error: props.error,
    isStreaming: props.isStreaming,
    resultCount: props.imageResults.length,
    endState: props.endState,
    stopped: props.stopped,
  });
  const resultKeyCounts = new Map<string, number>();

  return (
    <section
      tabIndex={-1}
      data-image-generation-card={props.id}
      className="w-full max-w-full outline-none focus-visible:ring-2 focus-visible:ring-ring"
      aria-label="Image generation"
    >
      {(props.imageResults.length === 0 ? [null] : props.imageResults).map(
        (result) => {
          const baseKey =
            messageId && result
              ? JSON.stringify([messageId, props.id, result.filePath])
              : `${props.id}-${result?.attachmentHash ?? "pending"}`;
          const occurrence = resultKeyCounts.get(baseKey) ?? 0;
          resultKeyCounts.set(baseKey, occurrence + 1);
          const key = `${baseKey}-${occurrence}`;
          const cell = (
            <GenerationCell
              key={key}
              result={result}
              status={status}
              prompt={result?.revisedPrompt ?? presentation.prompt}
              fallbackAspectRatio={presentation.aspectRatio}
            />
          );
          if (!messageId || !result) return cell;
          return (
            <ChatPicture key={key} hash={result.attachmentHash}>
              {cell}
            </ChatPicture>
          );
        },
      )}
    </section>
  );
}

function GenerationCell(props: {
  readonly result: ImageGenerationResult | null;
  readonly status: ImageGenerationStatus;
  readonly prompt: string;
  readonly fallbackAspectRatio: number;
}): ReactNode {
  const aspectRatio =
    props.result === null
      ? props.fallbackAspectRatio
      : (recordedImageAspectRatio(props.result) ?? props.fallbackAspectRatio);
  const resolution =
    props.result !== null &&
    props.result.width !== null &&
    props.result.height !== null
      ? `${props.result.width} × ${props.result.height}`
      : "";

  return (
    <ImageGeneration
      status={props.status}
      prompt={props.prompt}
      resolution={resolution}
      aspectRatio={aspectRatio}
      mediaStyle={generationFrameStyle(props.result, aspectRatio)}
    >
      {props.result === null ? null : (
        <GeneratedImageContent
          result={props.result}
          fallbackAlt={props.prompt}
        />
      )}
    </ImageGeneration>
  );
}

function generationStatus(props: {
  readonly error: string | null;
  readonly isStreaming: boolean;
  readonly resultCount: number;
  readonly endState: SegmentEndState;
  readonly stopped: boolean;
}): ImageGenerationStatus {
  if (props.resultCount > 0) return "complete";
  if (props.endState === "superseded") return "superseded";
  if (props.endState === "interrupted" || props.stopped) return "stopped";
  if (props.error !== null || !props.isStreaming) return "error";
  return "generating";
}

function GeneratedImageContent(props: {
  readonly result: ImageGenerationResult;
  readonly fallbackAlt: string;
}): ReactNode {
  const image = useChatAttachmentBlobSrc(
    props.result.attachmentHash,
    props.result.mediaType,
    null,
  );
  const alt =
    props.result.alt ?? props.result.revisedPrompt ?? props.fallbackAlt;
  // The resolved blob's OWN type once it exists, falling back to the stored
  // claim only while nothing is resolved yet (the gate is inert then anyway,
  // since there is no `src` to sanitize). A host-sniffed type overrides the
  // claim, so SVG bytes stored as `image/png` still reach the sanitizer.
  const effectiveMediaType =
    image.status === "ready" ? image.mediaType : props.result.mediaType;
  const sanitizedSvg = useSanitizedSvg(
    image.src ?? "",
    image.src !== null &&
      effectiveMediaType === "image/svg+xml" &&
      !image.src.startsWith("data:"),
  );

  if (image.status === "loading") {
    return (
      <div className="flex items-center justify-center text-ui-sm text-muted-foreground">
        Loading image…
      </div>
    );
  }
  if (image.status === "computer-offline") {
    return <AttachmentImageFailure alt={alt} reason={image.message} />;
  }
  if (image.status === "unavailable") {
    return <AttachmentImageFailure alt={alt} reason="Image unavailable" />;
  }
  if (sanitizedSvg.status === "loading") {
    return (
      <div className="flex items-center justify-center text-ui-sm text-muted-foreground">
        Loading image…
      </div>
    );
  }
  if (sanitizedSvg.status === "error") {
    return (
      <AttachmentImageFailure alt={alt} reason="Couldn't display this SVG." />
    );
  }
  const displaySrc = sanitizedSvg.src ?? image.src;

  return (
    <div className="group relative size-full @container">
      <ImageLightbox
        src={image.src}
        alt={alt.length > 0 ? alt : "Generated image"}
        mediaType={effectiveMediaType}
        suggestedName={imageResultFileName(props.result)}
        className="size-full overflow-hidden"
      >
        <img
          src={displaySrc}
          alt={alt.length > 0 ? alt : "Generated image"}
          className="block h-auto w-auto max-h-full max-w-full object-contain"
          style={{
            maxHeight: CHAT_IMAGE_MAX_EDGE,
            maxWidth: `min(100%, ${CHAT_IMAGE_MAX_EDGE})`,
          }}
          draggable={false}
        />
      </ImageLightbox>
    </div>
  );
}

function generationPresentation(
  inputSummary: string | null,
  inputDetail: ToolInputDetail | null,
): GenerationPresentation {
  if (inputDetail?.kind !== "fields") {
    return { aspectRatio: 1, prompt: inputSummary ?? "" };
  }
  const prompt =
    inputDetail.entries.find((entry) => entry.key === "prompt")?.value ??
    inputSummary ??
    "";
  const ratioHint = inputDetail.entries.find((entry) =>
    ["aspect_ratio", "aspectRatio", "size"].includes(entry.key),
  )?.value;
  return { aspectRatio: parseAspectRatio(ratioHint), prompt };
}

function parseAspectRatio(value: string | undefined): number {
  if (value === undefined) return 1;
  const match = /^(\d+(?:\.\d+)?)\s*(?::|x|×)\s*(\d+(?:\.\d+)?)$/i.exec(
    value.trim(),
  );
  if (match === null) return 1;
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (width <= 0 || height <= 0) return 1;
  return Math.min(4, Math.max(0.25, width / height));
}

function generationFrameStyle(
  result: ImageGenerationResult | null,
  aspectRatio: number,
): CSSProperties {
  const intrinsicWidth =
    result !== null && result.width !== null && result.width > 0
      ? `${result.width}px`
      : CHAT_IMAGE_MAX_EDGE;
  return {
    width: `min(${intrinsicWidth}, ${CHAT_IMAGE_MAX_EDGE}, calc(${CHAT_IMAGE_MAX_EDGE} * ${aspectRatio}))`,
    maxHeight: CHAT_IMAGE_MAX_EDGE,
  };
}
