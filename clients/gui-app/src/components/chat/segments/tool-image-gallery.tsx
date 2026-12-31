import { ToolPictures } from "./chat-picture";
import type { ReactNode } from "react";
import type { ImageGenerationResult } from "@traycer/protocol/persistence/epic/content-blocks";
import { chatFindToolImageGalleryUnitId } from "@/components/chat/chat-find";
import { ResolvedImage } from "./attachment-image";
import {
  genericToolImageCaption,
  imageResultFileName,
} from "./image-result-presentation";

export function ToolImageGallery(props: {
  readonly id: string;
  readonly sourceMessageId?: string;
  readonly imageResults: ReadonlyArray<ImageGenerationResult>;
}): ReactNode {
  if (props.imageResults.length === 0) return null;
  return (
    <div
      data-chat-find-unit={chatFindToolImageGalleryUnitId(props.id)}
      className="flex w-full min-w-0 flex-col gap-2"
    >
      <ToolPictures
        id={props.id}
        sourceMessageId={props.sourceMessageId}
        results={props.imageResults}
      >
        {(result, index) => {
          const caption = genericToolImageCaption(result, index);
          return (
            <figure className="min-w-0">
              <div data-find-skip>
                <ResolvedImage
                  alt={caption}
                  hash={result.attachmentHash}
                  mediaType={result.mediaType}
                  suggestedName={imageResultFileName(result)}
                  width={result.width}
                  height={result.height}
                />
              </div>
              <figcaption className="text-ui-xs text-muted-foreground">
                {caption}
              </figcaption>
            </figure>
          );
        }}
      </ToolPictures>
    </div>
  );
}
