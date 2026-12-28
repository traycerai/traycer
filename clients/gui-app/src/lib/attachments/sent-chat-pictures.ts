import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  collectImageAtoms,
  type ComposerImageAtom,
} from "@/lib/composer/image-atoms";
import { base64ToBytes } from "@/lib/composer/image-base64";
import { PREPARED_IMAGE_MAX_BYTES } from "@/lib/composer/composer-image-preparation-session";
import {
  sessionImageBytes,
  sha256Hex,
} from "@/lib/composer/landing-image-store";
import { sniffImageMimeType } from "./image-mime-signature";
import {
  buildScopedImageCacheKey,
  imageBlobCache,
  type ImageBytesResult,
  type ScopedImageBytesFetcher,
} from "./image-blob-cache";

interface Destination {
  readonly hostId: string;
  readonly epicId: string;
  readonly chatId: string;
}

export function chatPictureScope(chat: Destination): string {
  return JSON.stringify([
    "chat-attachment",
    chat.hostId,
    chat.epicId,
    chat.chatId,
  ]);
}

// A short handoff to the ordinary mounted blob lease, never a transcript
// write. Include work still hashing and room for a second copy during
// decode or blob creation. Over budget, use the ordinary reader.
const MAX_BYTES = 2 * PREPARED_IMAGE_MAX_BYTES;
const MAX_PICTURES = 8;
const HANDOFF_MS = 30_000;
let reserved = 0;
let slots = 0;

interface SentMessage {
  readonly clientActionId: string;
  readonly messageId: string;
}

interface Picture extends SentMessage {
  readonly generation: number;
  readonly scope: string;
  readonly verified: Promise<void>;
  readonly release: () => void;
  hash: string | null;
  image: ImageBytesResult | null;
}

const pictures = new Set<Picture>();

function verify(
  owner: SentMessage & { scope: string; signal: AbortSignal | undefined },
  image: ImageBytesResult,
  expected: string | null,
): void {
  const { scope, clientActionId, messageId, signal } = owner;
  const generation = imageBlobCache.generation;
  const ready = Promise.withResolvers<void>();
  const cost = image.bytes.byteLength * 2;
  reserved += cost;
  slots += 1;
  // Web Crypto cannot cancel a digest. If a send goes away during one,
  // discard its view now but do not spend that budget again until it settles.
  let hashing = true;
  function returnBudget(): void {
    reserved -= cost;
    slots -= 1;
  }
  let unsubscribe: (() => void) | undefined;
  const picture: Picture = {
    generation,
    scope,
    clientActionId,
    messageId,
    image,
    hash: null,
    verified: ready.promise,
    release() {
      if (!pictures.delete(picture)) return;
      picture.image = null;
      if (!hashing) returnBudget();
      signal?.removeEventListener("abort", picture.release);
      clearTimeout(timer);
      unsubscribe?.();
      ready.resolve();
    },
  };
  pictures.add(picture);
  const timer = setTimeout(picture.release, HANDOFF_MS);
  signal?.addEventListener("abort", picture.release, { once: true });
  void sha256Hex(image.bytes)
    .then((hash) => {
      const key = buildScopedImageCacheKey(scope, hash);
      if (
        !pictures.has(picture) ||
        generation !== imageBlobCache.generation ||
        imageBlobCache.hasResolved(key) ||
        (expected !== null && hash !== expected)
      ) {
        picture.release();
        return;
      }
      // One immutable view for identical uploads, with independent lifetimes.
      // Count both reservations conservatively until their owners let go.
      const existing = sessionImageBytes(hash);
      if (existing && picture.image)
        picture.image = { ...picture.image, bytes: existing };
      for (const other of pictures) {
        if (
          other.generation === generation &&
          other.scope === scope &&
          other.hash === hash
        ) {
          picture.image = other.image;
          break;
        }
      }
      picture.hash = hash;
      // Only a successful matching read takes custody. A cancelled read or
      // a rejected host request must leave the next viewer able to try.
      unsubscribe = imageBlobCache.retryWhenResolved(
        key,
        undefined,
        picture.release,
      );
      ready.resolve();
    })
    .catch(picture.release)
    .finally(() => {
      hashing = false;
      if (!pictures.has(picture)) returnBudget();
    });
}

function bytesWithinBudget(atom: ComposerImageAtom) {
  // A hash-only send already has an owner in the landing partition.
  // Borrow that exact view. Inline bytes are authoritative even if the
  // source node used to carry a hash before the send stripped it.
  const inline = atom.b64content;
  const held =
    inline === null && atom.hash ? sessionImageBytes(atom.hash) : null;
  // No await between the budget check, decode and reservation.
  const size =
    inline === null ? held?.byteLength : Math.floor((inline.length * 3) / 4);
  if (
    !size ||
    size > PREPARED_IMAGE_MAX_BYTES ||
    reserved + size * 2 > MAX_BYTES
  )
    return null;
  return inline === null ? held : base64ToBytes(inline);
}

export function rememberSentPictures(
  chat: Destination,
  { clientActionId, messageId }: SentMessage,
  content: JsonContent,
  signal: AbortSignal | undefined,
): void {
  if (signal?.aborted) return;
  const atoms = collectImageAtoms(content);
  if (!atoms.length) return;
  const owner = {
    scope: chatPictureScope(chat),
    clientActionId,
    messageId,
    signal,
  };
  for (const atom of atoms) {
    if (slots >= MAX_PICTURES) return;
    const bytes = bytesWithinBudget(atom);
    const mediaType = bytes && sniffImageMimeType(bytes);
    if (bytes && mediaType)
      verify(
        owner,
        { bytes, mediaType },
        atom.b64content === null ? atom.hash : null,
      );
  }
}

export function forgetSentPictures(
  chat: Destination,
  match: { clientActionId: string } | { messageId: string } | null,
): void {
  if (!pictures.size) return;
  const scope = chatPictureScope(chat);
  for (const picture of pictures) {
    if (picture.scope !== scope) continue;
    if (
      match === null ||
      ("messageId" in match
        ? picture.messageId === match.messageId
        : picture.clientActionId === match.clientActionId)
    )
      picture.release();
  }
}

export function clearSentPictures(): void {
  for (const picture of pictures) picture.release();
}

// An image can mount before its digest finishes. Never hold up a different
// picture in the same chat behind a stalled digest.
async function waitForDigest(pending: Promise<void>[]): Promise<void> {
  const limit = Promise.withResolvers<void>();
  const timer = setTimeout(limit.resolve, 100);
  try {
    await Promise.race([Promise.all(pending), limit.promise]);
  } finally {
    clearTimeout(timer);
  }
}

/** Scheduling hint only. The reader below still verifies the digest and scope. */
export function mayHaveSentPicture(scope: string, hash: string): boolean {
  for (const picture of pictures) {
    if (
      picture.generation === imageBlobCache.generation &&
      picture.scope === scope &&
      (picture.hash === null || picture.hash === hash)
    )
      return true;
  }
  return false;
}

/** Wrap only mounted chat readers, outside the durable transcript cache. */
export function withSentPictures(
  source: ScopedImageBytesFetcher,
): ScopedImageBytesFetcher {
  return {
    ...source,
    async fetch(hash, signal) {
      signal.throwIfAborted();
      const generation = imageBlobCache.generation;
      const pending: Promise<void>[] = [];
      for (const picture of pictures) {
        if (
          picture.generation !== generation ||
          picture.scope !== source.scopeKey
        )
          continue;
        if (picture.hash === hash && picture.image) return picture.image;
        if (!picture.hash) pending.push(picture.verified);
      }
      if (pending.length) {
        await waitForDigest(pending);
        signal.throwIfAborted();
        if (generation !== imageBlobCache.generation)
          throw new DOMException("Cancelled", "AbortError");
        for (const picture of pictures) {
          if (
            picture.generation === generation &&
            picture.scope === source.scopeKey &&
            picture.hash === hash &&
            picture.image
          )
            return picture.image;
        }
      }
      return source.fetch(hash, signal);
    },
  };
}
