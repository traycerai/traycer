import type { JsonContent } from "@traycer/protocol/common/registry";

import { CHAT_ATTACHMENT_READ_TIMEOUT_MS } from "@/lib/attachments/use-chat-image-fetcher";
import {
  copyComposerContentToClipboard,
  writeComposerContentToClipboard,
} from "@/lib/composer/composer-clipboard";
import {
  containsImageAtoms,
  hashOnlyImageHashes,
  inlineHashOnlyImageBytes,
  omitImageAtomsByHash,
} from "@/lib/composer/image-atoms";
import { bytesToBase64 } from "@/lib/composer/image-base64";
import { appLogger } from "@/lib/logger";
import { readClipboardText } from "@/lib/native-clipboard";

/** What a copy of a sent message left on the clipboard. */
export type SentMessageCopy =
  /**
   * The message is on the clipboard. `missingImages` of its images did not
   * arrive within the copy's wait and are not.
   */
  | { readonly kind: "copied"; readonly missingImages: number }
  /**
   * The text is on the clipboard. The window was behind another before the
   * images arrived, so they were left out: see `copySentMessage`.
   */
  | { readonly kind: "images-skipped" }
  /**
   * The text is on the clipboard, which did not take the message's content
   * and so none of its images.
   */
  | { readonly kind: "images-refused" }
  /** Something copied since is on the clipboard, and was left there. */
  | { readonly kind: "replaced" };

interface SentMessageCopyArgs {
  /** The message's content, or `null` for one that is text alone. */
  readonly content: JsonContent | null;
  readonly plainText: string;
  readonly resolveImageBytes: (hash: string) => Promise<Uint8Array | null>;
  /**
   * The shell reads the clipboard without asking the person
   * (`IRunnerHost.readsClipboardQuietly`), so the text can go first.
   */
  readonly textFirst: boolean;
}

/**
 * Tells the copy before this one that a later copy was pressed. Its images
 * are then no longer wanted, whatever text the two share.
 */
let endOlderCopy: () => void = () => undefined;

interface LaterCopyWatch {
  readonly pressed: () => boolean;
  /** Settles when a later copy is pressed, so a fetch need not be waited out. */
  readonly whenPressed: Promise<"replaced">;
}

function watchForLaterCopy(): LaterCopyWatch {
  endOlderCopy();
  let pressed = false;
  const whenPressed = new Promise<"replaced">((resolve) => {
    endOlderCopy = () => {
      pressed = true;
      resolve("replaced");
    };
  });
  return { pressed: () => pressed, whenPressed };
}

/**
 * Copies a sent message. A sent image is held by hash, which the prompt box
 * it is pasted into cannot always resolve (the start page, another task's
 * chat), so the copy carries each image's bytes, and those may have to be
 * fetched. An image whose bytes are not there is left out of what is written:
 * a prompt box draws a hash it cannot resolve as a broken image.
 *
 * Where the shell allows it the text goes on the clipboard at the press and
 * the images follow, so a paste made during the fetch brings the message and
 * not whatever was copied before it. The images replace that first write only
 * while the clipboard still holds it: anything the person copied meanwhile is
 * newer and stays. The look that tells is taken only if the window stayed in
 * front throughout. Had it left, another app may have filled the clipboard,
 * which is not this copy's to read, so the images are left out instead.
 *
 * A shell that cannot look at the clipboard writes once, when the images are
 * in.
 *
 * Call it from the press itself: the first write starts before anything is
 * awaited.
 */
export async function copySentMessage(
  args: SentMessageCopyArgs,
): Promise<SentMessageCopy> {
  const { content, plainText } = args;
  const laterCopy = watchForLaterCopy();
  if (content === null) {
    await navigator.clipboard.writeText(plainText);
    return { kind: "copied", missingImages: 0 };
  }
  const hashes = hashOnlyImageHashes(content);
  if (hashes.length === 0) return writeMessage(content, plainText, 0);
  const fetching = fetchImagesWithinWait(
    content,
    hashes,
    args.resolveImageBytes,
  );
  if (!args.textFirst) {
    const images = await Promise.race([fetching, laterCopy.whenPressed]);
    if (images === "replaced") return { kind: "replaced" };
    return writeMessage(images.content, plainText, images.missing);
  }
  const front = watchWindowInFront();
  try {
    const text = await copyComposerContentToClipboard({
      content: omitImageAtomsByHash(content, new Set(hashes)),
      plainText,
    });
    if (!text.richContentWritten) return { kind: "images-refused" };
    const images = await Promise.race([fetching, laterCopy.whenPressed]);
    // The images can have arrived before the later copy was pressed, while
    // the first write was still on its way: the race then answers with them.
    if (images === "replaced" || laterCopy.pressed()) {
      return { kind: "replaced" };
    }
    if (front.left()) return { kind: "images-skipped" };
    return await followWithImages(images, plainText, {
      laterCopyPressed: laterCopy.pressed,
      leftFront: front.left,
    });
  } finally {
    front.stop();
  }
}

/**
 * Replaces the first write with the images that arrived, if the clipboard
 * still holds that write.
 */
async function followWithImages(
  images: FetchedImages,
  plainText: string,
  since: {
    readonly laterCopyPressed: () => boolean;
    readonly leftFront: () => boolean;
  },
): Promise<SentMessageCopy> {
  try {
    const held = await readClipboardText();
    // Asked again: the look took a moment of its own.
    if (since.laterCopyPressed() || !sameLines(held, plainText)) {
      return { kind: "replaced" };
    }
    if (since.leftFront()) return { kind: "images-skipped" };
    if (images.arrived > 0) {
      await writeComposerContentToClipboard({
        content: images.content,
        plainText,
      });
    }
    return { kind: "copied", missingImages: images.missing };
  } catch (error) {
    // The first write stays on the clipboard, so a look or a write refused
    // here costs the images and nothing else.
    appLogger.warn("[copy-sent-message] images did not follow the text", {
      error: error instanceof Error ? error.name : typeof error,
    });
    return { kind: "images-refused" };
  }
}

async function writeMessage(
  content: JsonContent,
  plainText: string,
  missingImages: number,
): Promise<SentMessageCopy> {
  const written = await copyComposerContentToClipboard({ content, plainText });
  // Plain text names each image and carries none of them.
  if (!written.richContentWritten && containsImageAtoms(content)) {
    return { kind: "images-refused" };
  }
  return { kind: "copied", missingImages };
}

interface FetchedImages {
  /** The message with the images that arrived inline, and the others left out. */
  readonly content: JsonContent;
  readonly arrived: number;
  readonly missing: number;
}

async function fetchImagesWithinWait(
  content: JsonContent,
  hashes: ReadonlyArray<string>,
  resolveImageBytes: (hash: string) => Promise<Uint8Array | null>,
): Promise<FetchedImages> {
  const base64ByHash = new Map<string, string>();
  await Promise.all(
    hashes.map(async (hash) => {
      const bytes = await withinCopyWait(resolveImageBytes(hash));
      if (bytes !== null) base64ByHash.set(hash, bytesToBase64(bytes));
    }),
  );
  const missing = new Set(hashes.filter((hash) => !base64ByHash.has(hash)));
  return {
    content: omitImageAtomsByHash(
      inlineHashOnlyImageBytes(content, base64ByHash),
      missing,
    ),
    arrived: base64ByHash.size,
    missing: missing.size,
  };
}

/**
 * The read's answer, or `null` once the copy has waited as long as it does for
 * one image. The limit is the reader's own, held here over the whole read: not
 * every place the reader looks is under it.
 */
async function withinCopyWait(
  read: Promise<Uint8Array | null>,
): Promise<Uint8Array | null> {
  let timer: number | undefined;
  const waitedOut = new Promise<null>((resolve) => {
    timer = window.setTimeout(
      () => resolve(null),
      CHAT_ATTACHMENT_READ_TIMEOUT_MS,
    );
  });
  try {
    return await Promise.race([read, waitedOut]);
  } finally {
    window.clearTimeout(timer);
  }
}

interface WindowInFrontWatch {
  /** Whether the window has been behind another since the watch began. */
  readonly left: () => boolean;
  readonly stop: () => void;
}

function watchWindowInFront(): WindowInFrontWatch {
  let left = false;
  // Focus moving into a frame of this window blurs it too, and leaves the
  // window in front.
  const onBlur = (): void => {
    if (!document.hasFocus()) left = true;
  };
  window.addEventListener("blur", onBlur);
  return {
    left: () => left || !document.hasFocus(),
    stop: () => window.removeEventListener("blur", onBlur),
  };
}

/** Windows hands text back with its own line ends. */
function sameLines(held: string, written: string): boolean {
  return held.replaceAll("\r\n", "\n") === written.replaceAll("\r\n", "\n");
}
