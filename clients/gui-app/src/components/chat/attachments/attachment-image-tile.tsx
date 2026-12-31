import type { ReactNode } from "react";
import { ImageOff, X } from "lucide-react";

import type { ExpandedImageState } from "@/components/chat/expanded-image-dialog";
import { imageStateLabel } from "@/components/chat/image-state-label";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import type { ImageAttachmentDisplayLabel } from "@/lib/composer/image-attachment-labels";
import { cn } from "@/lib/utils";

/** A picture in whichever state its bytes are in, filling its frame. */
export function AttachmentPicture(props: {
  readonly image: ExpandedImageState;
  readonly alt: string;
}): ReactNode {
  const { image, alt } = props;
  if (image.status === "ready") {
    return (
      <img
        src={image.src}
        alt={alt}
        className="size-full object-cover"
        draggable={false}
      />
    );
  }
  if (image.status === "unavailable") {
    return (
      <span
        data-attachment-image-unavailable=""
        className="flex size-full items-center justify-center bg-foreground/8 text-muted-foreground"
        aria-hidden
      >
        <ImageOff className="size-4" />
      </span>
    );
  }
  return (
    <span
      className={cn(
        "block size-full bg-foreground/10",
        image.status === "loading" && "animate-pulse",
      )}
      aria-hidden
    />
  );
}

/**
 * One attached image, the same in a message box and in a sent message. The
 * number is the one its "Image#1" chip carries in the text.
 */
export function AttachmentImageTile(props: {
  readonly label: ImageAttachmentDisplayLabel;
  readonly image: ExpandedImageState;
  readonly alt: string;
  readonly onOpen: () => void;
  /** `null` where the image can't be taken off. */
  readonly onRemove: (() => void) | null;
}): ReactNode {
  const { label, image, onRemove } = props;
  return (
    <div className="group relative size-14 shrink-0 overflow-hidden rounded-xl border border-border/70 bg-foreground/5 transition-colors hover:border-foreground/40">
      <span
        className="pointer-events-none absolute left-1 top-1 z-10 flex h-4 min-w-4 items-center justify-center rounded-md border border-border/70 bg-background/90 px-1 text-[0.625rem] font-semibold leading-none text-foreground shadow-sm"
        data-attachment-image-badge={label.badgeLabel}
      >
        {label.badgeLabel}
      </span>
      {/* Around the open button alone, so that focusing Remove does not raise
          the file name. */}
      <TooltipWrapper
        label={label.title}
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        <button
          type="button"
          aria-label={`Open ${label.ariaLabel}${imageStateLabel(image)}`}
          aria-haspopup="dialog"
          data-attachment-image-tile=""
          // Focus left on a clicked tile drew its ring, its tooltip and a sent
          // message's action bar once the viewer closed.
          onMouseDown={(event) => event.preventDefault()}
          onClick={props.onOpen}
          className="block size-full cursor-zoom-in rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          <AttachmentPicture image={image} alt={props.alt} />
        </button>
      </TooltipWrapper>
      {onRemove === null ? null : (
        <Button
          type="button"
          size="icon"
          variant="secondary"
          aria-label={`Remove ${label.ariaLabel}`}
          onPointerDown={(event) => event.stopPropagation()}
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            onRemove();
          }}
          className="absolute right-1 top-1 z-10 size-4 rounded-full opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
        >
          <X className="size-3" aria-hidden />
        </Button>
      )}
    </div>
  );
}

/** Stands for the images a shelf has no tile for. */
export function MoreImagesTile(props: {
  readonly count: number;
  readonly onOpen: () => void;
}): ReactNode {
  return (
    <button
      type="button"
      aria-label={`Show ${props.count} more images`}
      onMouseDown={(event) => event.preventDefault()}
      onClick={props.onOpen}
      className="flex size-14 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-border/70 bg-foreground/5 text-ui-sm font-semibold text-foreground outline-none transition-colors hover:border-foreground/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      +{props.count}
    </button>
  );
}
