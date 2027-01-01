import { use, useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { JsonContent } from "@traycer/protocol/common/registry";

import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useChatAttachmentByteReader } from "@/lib/attachments/use-chat-image-fetcher";
import {
  copySentMessage,
  type SentMessageCopy,
} from "@/lib/composer/copy-sent-message";
import { hashOnlyImageHashes } from "@/lib/composer/image-atoms";
import { draftImageByteTargetForHost } from "@/lib/drafts/draft-image-byte-target";
import { resolveDraftImageBytes } from "@/lib/drafts/resolve-draft-image-bytes";
import { appLogger } from "@/lib/logger";
import { reportableErrorToast } from "@/lib/reportable-error-toast";
import {
  progressSuccessToast,
  progressToast,
} from "@/lib/toast/progress-toast";
import { RunnerHostContext } from "@/providers/runner-host-context";

const COPIED_RESET_MS = 1600;

/**
 * How long a copy's images may take before a toast says they are still being
 * fetched. A copy is mostly pasted somewhere else, so by then the person has
 * left the message and no longer sees its button.
 */
const IMAGE_WAIT_NOTICE_MS = 1000;

let imageWaitNotices = 0;

/**
 * Resolves a sent message's image hash to its bytes, for a copy that has to
 * carry them: the message's Copy button, and a selection copied out of the
 * message. Chat-plane read with the reader's own bound: the bytes are not
 * answerable synchronously, so a timeout keeps a missing hash from hanging the
 * clipboard write. A hash that does not resolve is the caller's to deal with:
 * the Copy button leaves the image out, and a copied selection keeps the
 * hash, which paste validation drops.
 */
export function useSentImageBytesResolver(): (
  hash: string,
) => Promise<Uint8Array | null> {
  const readChatAttachmentBytes = useChatAttachmentByteReader();
  // The tab's host, read through the context directly rather than
  // `useTabHostId()`: a copy is not a tile-only affordance, and the right
  // answer outside one is "no host to ask", not a thrown render.
  const tabHostId = use(TabHostContext);
  // Chat plane first, draft custody behind it. The chat reader answers for a
  // SENT image; a hash the message carries that a composer is still holding -
  // one copied out of a draft, or re-copied before its send settled - is in
  // neither the chat plane nor the epic doc, and a bare hash pasted elsewhere
  // resolves nowhere. Purely additive: this leg only runs where the chat
  // reader already answered `null`.
  return useCallback(
    async (hash: string): Promise<Uint8Array | null> => {
      const fromChat = await readChatAttachmentBytes(hash);
      if (fromChat !== null) return fromChat;
      return resolveDraftImageBytes(
        hash,
        draftImageByteTargetForHost(tabHostId),
      );
    },
    [readChatAttachmentBytes, tabHostId],
  );
}

export interface UserMessageCopy {
  /** A copy was pressed and its images are still being fetched. */
  readonly copying: boolean;
  readonly copied: boolean;
  readonly onCopy: () => void;
}

/**
 * Copy behavior shared by the hover chip's copy button, the action line of a
 * bot's conversation and the coarse-pointer "…" menu's Copy item, so every
 * entry point writes the identical clipboard payload (`copySentMessage`).
 *
 * `onCopied` is what a landed copy says where no button can show a check.
 *
 * A copy goes on after the message has left the screen: the person pressed
 * Copy, and scrolling on or opening the chat they mean to paste into does not
 * take that back. What it has to say then, it says in a toast.
 */
export function useUserMessageCopy(
  text: string,
  structuredContent: JsonContent | null,
  onCopied: (() => void) | null,
): UserMessageCopy {
  const [state, setState] = useState<"idle" | "copying" | "copied">("idle");
  const fetching = useRef(false);
  const resetTimer = useRef<number | undefined>(undefined);
  const resolveImageBytes = useSentImageBytesResolver();
  // The shell, read through its context as the tab's host is above: a message
  // is also drawn with no shell around it, and a copy there does without the
  // look at the clipboard.
  const textFirst = use(RunnerHostContext)?.readsClipboardQuietly ?? false;

  useEffect(() => () => window.clearTimeout(resetTimer.current), []);

  const onCopy = useCallback(() => {
    // Not every entry point can be disabled while its copy fetches (a menu
    // item, the action line of a bot's conversation), and a second copy of
    // the same message would only race the first.
    if (fetching.current) return;
    const imageCount =
      structuredContent === null
        ? 0
        : hashOnlyImageHashes(structuredContent).length;
    const waitNotice = imageCount === 0 ? null : imageWaitNotice(imageCount);
    window.clearTimeout(resetTimer.current);
    // Only a copy that fetches can take long enough to show as one.
    if (imageCount > 0) {
      fetching.current = true;
      setState("copying");
    }
    copySentMessage({
      content: structuredContent,
      plainText: text,
      resolveImageBytes,
      textFirst,
    }).then(
      (copy) => {
        fetching.current = false;
        const whole = copy.kind === "copied" && copy.missingImages === 0;
        const noticeShown =
          waitNotice?.settle(whole ? "Images copied" : null) ?? false;
        if (copy.kind === "replaced") {
          setState("idle");
          return;
        }
        setState("copied");
        resetTimer.current = window.setTimeout(
          () => setState("idle"),
          COPIED_RESET_MS,
        );
        if (!whole) {
          reportMissingImages(copy, imageCount);
          return;
        }
        if (!noticeShown && onCopied !== null) onCopied();
      },
      (error: unknown) => {
        appLogger.error("[clipboard] message copy failed", {}, error);
        fetching.current = false;
        waitNotice?.settle(null);
        setState("idle");
        reportCopyError();
      },
    );
  }, [onCopied, resolveImageBytes, structuredContent, text, textFirst]);

  return { copying: state === "copying", copied: state === "copied", onCopy };
}

interface ImageWaitNotice {
  /**
   * Ends the notice once the copy has settled. One that is showing turns into
   * `news`, or goes when there is none. Answers whether it was showing.
   */
  readonly settle: (news: string | null) => boolean;
}

function imageWaitNotice(imageCount: number): ImageWaitNotice {
  imageWaitNotices += 1;
  const id = `message-copy-images-${imageWaitNotices}`;
  let shown = false;
  const timer = window.setTimeout(() => {
    shown = true;
    progressToast(`Copying ${imagesLabel(imageCount)}…`, {
      id,
      duration: Infinity,
    });
  }, IMAGE_WAIT_NOTICE_MS);
  return {
    settle: (news) => {
      window.clearTimeout(timer);
      if (!shown) return false;
      if (news === null) toast.dismiss(id);
      else progressSuccessToast(news, { id });
      return true;
    },
  };
}

function imagesLabel(count: number): string {
  return count === 1 ? "1 image" : `${count} images`;
}

function reportMissingImages(
  copy: Exclude<SentMessageCopy, { kind: "replaced" }>,
  imageCount: number,
): void {
  if (copy.kind === "images-refused") {
    reportableErrorToast(
      "Images weren't copied",
      {
        description:
          "The text was copied, but this device couldn't place the images on the clipboard.",
      },
      {
        title: "Images were not copied",
        message: null,
        code: null,
        source: "Message",
      },
    );
    return;
  }
  if (copy.kind === "images-skipped") {
    // Nothing failed: the person went to another window, and the copy left
    // the clipboard to it.
    toast.warning(noImagesCopiedTitle(imageCount), {
      description: "The text was copied. Copy again to get the images.",
    });
    return;
  }
  const none = copy.missingImages === imageCount;
  reportableErrorToast(
    none
      ? noImagesCopiedTitle(imageCount)
      : `${copy.missingImages} of ${imageCount} images weren't copied`,
    {
      description: none
        ? "The text was copied."
        : "The text and the other images were copied.",
    },
    {
      title: "Images were not copied",
      message: null,
      code: null,
      source: "Message",
    },
  );
}

function noImagesCopiedTitle(imageCount: number): string {
  return imageCount === 1
    ? "The image wasn't copied"
    : "The images weren't copied";
}

function reportCopyError(): void {
  reportableErrorToast("Couldn't copy to clipboard.", undefined, {
    title: "Could not copy to clipboard",
    message: null,
    code: null,
    source: "Clipboard",
  });
}
