import { lazy, Suspense, useRef, useState, type ReactNode } from "react";
import { useMutation } from "@tanstack/react-query";
import { isClipboardImageMediaType } from "@traycer-clients/shared/images/clipboard-image-media";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useOpenSavedFile } from "@/hooks/files/use-open-saved-file";
import { useOpenLinkWithPending } from "@/lib/links/open-link";
import { imageMutationKeys } from "@/lib/query-keys";
import { toastFromRunnerError } from "@/lib/runner-error-toast";
import { cn } from "@/lib/utils";
import { useFileSaveHost } from "@/hooks/files/use-file-save-host";
import { useCanCopyImages } from "@/hooks/images/use-can-copy-images";
import {
  canDownloadToDevice,
  hasSeparateDownloadRoute,
} from "@/lib/files/save-blob-to-disk";

import {
  type ImageAction,
  imageFileName,
  performImageAction,
} from "@/lib/images/perform-image-action";

import { ZoomableImageDialogBody } from "../zoomable-image-dialog-body";
import { ImageActions } from "./image-actions";

interface ImageLightboxProps {
  readonly renderTrigger?: (thumbnail: ReactNode) => ReactNode;
  readonly src: string;
  readonly alt: string;
  readonly mediaType: string | null;
  readonly suggestedName: string | null;
  readonly children: ReactNode;
  readonly className: string | undefined;
}

const UntrustedSvgLightbox = lazy(() =>
  import("./untrusted-svg-lightbox").then((module) => ({
    default: module.UntrustedSvgLightbox,
  })),
);

export function ImageLightbox(props: ImageLightboxProps): ReactNode {
  const openInBrowser = useOpenLinkWithPending();
  const contentRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const fileSave = useFileSaveHost();
  const openSaved = useOpenSavedFile();
  const alt = props.alt.length > 0 ? props.alt : "Image";
  const suggestedName =
    props.suggestedName ?? imageFileName(alt, props.src, props.mediaType);
  const remoteUrl = /^https:/i.test(props.src) ? props.src : null;
  // Three facts, all required: the bytes must be local, the media type must be
  // one the clipboard takes, and the SHELL must actually reach the system
  // clipboard with an image - Android's WebView resolves that write having
  // written nothing.
  const canCopyOnShell = useCanCopyImages();
  const canCopy =
    remoteUrl === null &&
    isClipboardImageMediaType(props.mediaType) &&
    canCopyOnShell;
  const canShare = hasSeparateDownloadRoute(fileSave);

  const imageAction = useMutation<void, Error, ImageAction>({
    mutationKey: imageMutationKeys.perform(),
    mutationFn: (action) =>
      performImageAction({
        action,
        src: props.src,
        mediaType: props.mediaType,
        suggestedName,
        openSaved: openSaved.mutate,
        fileSave,
      }),
    onError: (error, action) =>
      toastFromRunnerError(error, `Failed to ${action} image`),
  });

  const actions = (
    <ImageActions
      pendingAction={imageAction.isPending ? imageAction.variables : null}
      canCopy={canCopy}
      canShare={canShare}
      canDownload={canDownloadToDevice(fileSave)}
      remote={
        remoteUrl === null
          ? null
          : {
              pending: openInBrowser.isPending,
              onOpen: (event) => {
                void openInBrowser.openLink(remoteUrl, "image", event);
              },
            }
      }
      onCopy={() => imageAction.mutate("copy")}
      onShare={() => imageAction.mutate("share")}
      onDownload={() => imageAction.mutate("download")}
    />
  );

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <div className={cn("group relative", props.className)}>
        {props.renderTrigger !== undefined ? (
          props.renderTrigger(props.children)
        ) : (
          /* A mouse press leaves focus where it was, and the viewer, opened
            without a Radix trigger, hands focus back there when it closes.
            Focus left on the image drew its ring after the closing Escape and
            kept its action bar on. Tab still reaches the image, and focus
            comes back to it. */
          <button
            type="button"
            className="block max-h-full max-w-full cursor-zoom-in outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-label={`Open ${alt}`}
            aria-haspopup="dialog"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setOpen(true)}
          >
            {props.children}
          </button>
        )}
        {/* Hover is the disclosure on a fine pointer; a coarse pointer has no
            hover state to reach it with, so the same bar is simply present
            there - the app's standing answer for hover-gated chrome. */}
        <div
          role="presentation"
          className="pointer-events-none absolute right-2 top-2 z-10 opacity-0 transition-opacity group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100 @max-[8rem]:bottom-1 @max-[8rem]:left-1 @max-[8rem]:right-auto @max-[8rem]:top-auto @max-[8rem]:pointer-events-auto @max-[8rem]:opacity-100 motion-reduce:transition-none"
          onMouseDown={(event) => {
            event.preventDefault();
            event.stopPropagation();
          }}
        >
          {actions}
        </div>
      </div>
      <DialogContent
        className="w-[min(95vw,80rem)] max-w-[min(95vw,80rem,var(--safe-area-width))] sm:max-w-[min(95vw,80rem,var(--safe-area-width))]"
        showCloseButton
        ref={contentRef}
        // Focus the dialog itself, not the first action button, whose tooltip
        // pops open on that focus. Radix skips its own focus move once this is
        // prevented, so the dialog has to take focus explicitly or it would be
        // left outside the modal, on the trigger Radix hides from screen readers.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          contentRef.current?.focus();
        }}
      >
        <DialogTitle className="sr-only">{alt}</DialogTitle>
        {props.mediaType === "image/svg+xml" ? (
          <div className="relative h-[min(88vh,52rem)] w-full overflow-hidden rounded-lg bg-foreground/3">
            <Suspense
              fallback={
                <div className="size-full animate-pulse bg-foreground/10 motion-reduce:animate-none" />
              }
            >
              <UntrustedSvgLightbox src={props.src} alt={alt} />
            </Suspense>
            <div className="absolute bottom-safe-bottom-gutter right-3">
              {actions}
            </div>
          </div>
        ) : (
          <ZoomableImageDialogBody
            src={props.src}
            alt={alt}
            actions={actions}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
