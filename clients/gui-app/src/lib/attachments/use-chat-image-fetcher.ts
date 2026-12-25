import { useCallback, useMemo } from "react";

import {
  HostMethodVersionUnsatisfiedError,
  HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";

import {
  useChatAttachmentScope,
  type ChatAttachmentScopeValue,
} from "@/components/chat/chat-attachment-scope-context";
import type {
  ImageBytesFetcher,
  ImageBytesResult,
  ScopedImageBytesFetcher,
} from "@/lib/attachments/image-blob-cache";
import { persistTranscriptImageBytes } from "@/lib/attachments/transcript-image-bytes-store";
import { ImageSourceNotReadyError } from "@/lib/attachments/can-image-still-come";
import type { ImageBlobUrlState } from "@/lib/attachments/use-image-blob-url";
import type { ImageBytes } from "@/lib/attachments/image-bytes";
import { base64ToBytes } from "@/lib/composer/image-base64";
import { getImageBytes } from "@/lib/composer/landing-image-store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { isLocalHomedEpicHandle } from "@/lib/epic-selectors";
import { readNegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { CHAT_CONTENT_READ_RESPONSE_TIMEOUT_MS } from "@/lib/host-rpc-policy/chat-content-read-response-timeout";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";

/**
 * The `epic.readChatAttachment` minor whose request carries
 * `plane: "local-only"` - the selector that lets a caller ask for the DISK leg
 * without the bearer pass-through behind it.
 */
export const READ_CHAT_ATTACHMENT_LOCAL_ONLY_MINOR = 1;

/**
 * Whether this host can be asked for the disk leg alone.
 *
 * A DISPATCH-time read of the negotiated registry, not a hook: this runs
 * inside the fetcher, and the fetcher is not a component. Fails closed on both
 * `null` (no handshake settled) and `false` (method absent).
 */
function hostServesLocalOnlyAttachmentRead(
  scope: ChatAttachmentScopeValue,
): boolean {
  const version = readNegotiatedMethodVersion(
    scope.servingHostId,
    "epic.readChatAttachment",
  );
  if (version === null || version === false) return false;
  return (
    version.major === 1 &&
    version.minor >= READ_CHAT_ATTACHMENT_LOCAL_ONLY_MINOR
  );
}

/**
 * Whether the chat-plane leg may be dispatched for this read.
 *
 * `epic.readChatAttachment` serves from the host's own disk store first, but
 * for an attachment another host published it is a bearer pass-through to the
 * cloud blob. On the released `@1.0` line the request carries no plane
 * selector, so the host cannot be told to stop at its disk, and the host
 * connection carries no renderer verdict either. So for a session without a
 * cloud verdict the leg is skipped for a cloud-homed epic: the retained bearer
 * must not read published bytes after the verdict was withdrawn. A local-homed
 * epic (`local` / `promoting`, read LIVE from the session's
 * current-then-retained durability statement, the same selection every other
 * local-home gate reads) has no cloud task the host could fall back to, so its
 * disk-served images keep rendering either way.
 *
 * `@1.1` is what removes the cost. The host CAN be told to stop at its disk,
 * so an unverified session gets its cloud-homed epic's disk-served images
 * back, and a hash the disk does not hold comes back `missing` - the same
 * answer, and the same rendered marker, as asking a host with no copy.
 *
 * The two arms must stay in agreement, which is why the plane is derived from
 * the same inputs rather than passed alongside: admitting the leg without
 * sending the selector is precisely the request this gate exists to prevent.
 */
function chatPlaneLegAdmitted(
  handle: OpenEpicStoreHandle | null,
  scope: ChatAttachmentScopeValue | null,
): boolean {
  if (authorizesCloudCapability(useAuthStore.getState().status)) return true;
  if (scope !== null && hostServesLocalOnlyAttachmentRead(scope)) return true;
  return isLocalHomedEpicHandle(handle);
}

/**
 * The selector this read should carry, or `null` for the released two-leg
 * chain. Derived from the SAME verdict + negotiation the admission above is,
 * so there is no path that admits an unverified session and then asks the
 * host for the cloud leg anyway.
 */
function chatPlaneReadSelector(
  scope: ChatAttachmentScopeValue,
): "local-only" | null {
  if (authorizesCloudCapability(useAuthStore.getState().status)) return null;
  return hostServesLocalOnlyAttachmentRead(scope) ? "local-only" : null;
}

/**
 * How long a one-shot byte read (clipboard re-inline, draft image resolution)
 * waits before giving up and treating the image as unresolvable.
 *
 * These callers are not renderers: nothing paints while they run, and each has
 * a defined "couldn't get it" behavior (drop the image from the clipboard
 * write / report it unavailable). An unbounded wait would hang a Cmd+C instead.
 */
export const CHAT_ATTACHMENT_READ_TIMEOUT_MS = 8_000;

/**
 * Bound on the local landing-store fallback after a transient host RPC failure.
 * On desktop a miss in `getImageBytes` can await `legacyImportCompleted()`
 * indefinitely, which would stall `useImageBlobUrl` from scheduling the next
 * RPC retry once the host recovers.
 */
export const LANDING_FALLBACK_TIMEOUT_MS = 1_000;

/**
 * How long the computer is asked alone before this window's own image store is
 * looked at too. A computer may take up to an hour over one image
 * ({@link CHAT_CONTENT_READ_RESPONSE_TIMEOUT_MS}), and nobody waits that long
 * for a picture they attached here.
 */
export const OWN_IMAGE_HEAD_START_MS = 1_000;

async function readLandingImageBytesBounded(
  hash: string,
  signal: AbortSignal,
): Promise<ImageBytes | undefined> {
  if (signal.aborted) return undefined;
  return new Promise<ImageBytes | undefined>((resolve) => {
    let settled = false;
    const finish = (value: ImageBytes | undefined) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      resolve(value);
    };
    const onAbort = () => finish(undefined);
    const timer = setTimeout(
      () => finish(undefined),
      LANDING_FALLBACK_TIMEOUT_MS,
    );
    signal.addEventListener("abort", onAbort, { once: true });
    getImageBytes(hash).then(finish, () => finish(undefined));
  });
}

/**
 * Host BUILDS that have answered `E_HOST_UNSUPPORTED` for
 * `epic.readChatAttachment`, keyed on the `(hostId, version)` pair.
 *
 * Per build, not per image: the answer is a property of the host binary's
 * negotiated method set, so re-deriving it once per image would rebuild the
 * same rejection per thumbnail to re-learn a constant. A build in this set
 * falls straight through to the epic doc-replica read - which is that build's
 * only byte source, so the "degraded" path is exactly its current behavior.
 *
 * The VERSION is in the key because Traycer can install and activate a newer
 * host under the SAME `hostId` without the renderer ever reloading. Keyed on
 * the id alone, that upgrade would leave every attachment read skipping a
 * method the running host now supports, and chat-plane-only images (whose
 * bytes are not in the doc replica at all) would stay unavailable until a full
 * app reload. Keyed on the pair, an upgrade re-probes exactly once.
 */
const hostBuildsWithoutChatAttachmentRead = new Set<string>();
let chatHostSupportGeneration = 0;

/**
 * The key a verdict is remembered under, or `null` when it must not be
 * remembered at all.
 *
 * An unknown version (`null` - the directory has not resolved this host's
 * build) is deliberately NOT a key. Collapsing every unknown-version state
 * into one bucket would let a single probe pin a permanent negative verdict
 * that no later upgrade could clear, which is precisely the failure the
 * version is here to prevent. Re-deriving instead costs one extra
 * unsupported-method resolution per image, and that resolution never leaves
 * the process: the client already knows from the handshake manifest that the
 * peer does not advertise the method (`resolveUnavailableMethodDegrade`), so
 * it is an error construction, not a round trip.
 */
function hostBuildKey(scope: ChatAttachmentScopeValue): string | null {
  if (scope.hostVersion === null) return null;
  // JSON-encoded, not newline-joined. The previous comment here asserted that
  // "a host id never contains one" - an assumption about a value that crosses
  // the wire as an unconstrained string, and it says nothing about
  // `hostVersion` at all. A newline in either aliases distinct pairs, so an
  // `E_HOST_UNSUPPORTED` verdict learned for one build would suppress
  // attachment fetches for a different one for the rest of the session.
  return JSON.stringify([scope.servingHostId, scope.hostVersion]);
}

/**
 * Forgets every remembered `E_HOST_UNSUPPORTED` verdict. Host ids belong to
 * an account; identity teardown must not leave account A's probe pinning
 * account B's session.
 */
export function resetChatAttachmentHostSupport(): void {
  chatHostSupportGeneration += 1;
  hostBuildsWithoutChatAttachmentRead.clear();
}

function isHostUnsupported(error: unknown): boolean {
  return error instanceof HostRpcError && isUnservedMethodCode(error.code);
}

/**
 * The chat-plane leg: ask the peer serving the chat (the scope's host) for one
 * attachment's bytes.
 *
 * Returns `null` for every "these bytes are not obtainable here" answer - the
 * peer said `missing`, the peer predates the method (an older Traycer cloud
 * too), or there is no chat scope / no reachable peer - so the caller can fall
 * through to the doc replica. It
 * THROWS for transient failures, which is what keeps the image blob cache's
 * retry ladder alive for a blob that is one publish away.
 *
 * The response's `mediaType` rides along with the bytes rather than being
 * dropped: it is derived from the delivered bytes' magic bytes and is the only
 * non-forgeable statement about what this image IS (see `@traycer/protocol`
 * `host/epic/chat-attachment.ts`). The alternative - the media type stored on
 * the message by whichever composer wrote it - is a claim, and the SVG
 * sanitization gate downstream keys on whichever one reaches it.
 */
async function readChatAttachmentFromHost(
  scope: ChatAttachmentScopeValue | null,
  hash: string,
  signal: AbortSignal,
): Promise<ImageBytesResult | null> {
  if (scope === null) return null;
  if (scope.client === null) throw new ImageSourceNotReadyError();
  const buildKey = hostBuildKey(scope);
  if (buildKey !== null && hostBuildsWithoutChatAttachmentRead.has(buildKey)) {
    return null;
  }
  const probeGeneration = chatHostSupportGeneration;
  // `plane` is omitted rather than sent as `null` when there is no selector:
  // it is an OPTIONAL literal on the wire, so a null would fail the host's
  // parse instead of reading as "no preference".
  const plane = chatPlaneReadSelector(scope);
  const request =
    plane === null
      ? { epicId: scope.epicId, chatId: scope.chatId, hash }
      : { epicId: scope.epicId, chatId: scope.chatId, hash, plane };
  try {
    // A SELECTED request carries its floor to the wire; an unselected one pays
    // none. The capability read above happens before the send, and the process
    // it described can be replaced in between - `plane` is an OPTIONAL literal
    // on the released `@1.0` line, so the replacement STRIPS it and quietly
    // restores the cloud fallback the selector existed to refuse: a bearer
    // spent by a session that asked for the disk leg precisely because it may
    // hold none. Binding the floor to the frame is the only check the
    // replacement cannot outrun.
    const response = await scope.client.requestWithOptions(
      "epic.readChatAttachment",
      request,
      {
        idempotencyKey: null,
        responseTimeoutMs: CHAT_CONTENT_READ_RESPONSE_TIMEOUT_MS,
        requiredHostMethodVersion:
          plane === null
            ? null
            : {
                method: "epic.readChatAttachment",
                version: {
                  major: 1,
                  minor: READ_CHAT_ATTACHMENT_LOCAL_ONLY_MINOR,
                },
              },
        signal,
      },
    );
    if (!response.ok) return null;
    const bytes = base64ToBytes(response.bytesBase64);
    if (bytes === null) {
      // A malformed base64 body is a wire bug, not an absent image: throwing
      // keeps it retryable and keeps it OUT of the "stored on the originating
      // device" marker, which would report a transport fault as a data loss.
      throw new Error(`Message attachment ${hash} had an undecodable body`);
    }
    return { bytes, mediaType: response.mediaType };
  } catch (error: unknown) {
    if (isHostUnsupported(error)) {
      if (
        buildKey !== null &&
        !signal.aborted &&
        probeGeneration === chatHostSupportGeneration
      ) {
        hostBuildsWithoutChatAttachmentRead.add(buildKey);
      }
      return null;
    }
    throw error;
  }
}

/**
 * The chat plane's answer, or this window's own copy when that answer takes
 * longer than {@link OWN_IMAGE_HEAD_START_MS}. A window without a copy goes on
 * waiting for the computer. The read nobody needs any more is cancelled.
 */
async function readChatPlaneOrOwnCopy(
  scope: ChatAttachmentScopeValue | null,
  hash: string,
  signal: AbortSignal,
): Promise<ImageBytesResult | null> {
  const read = new AbortController();
  const cancel = (): void => read.abort();
  if (signal.aborted) cancel();
  signal.addEventListener("abort", cancel, { once: true });
  let headStart: number | undefined;
  const ownCopy = new Promise<ImageBytesResult>((resolve) => {
    headStart = window.setTimeout(() => {
      getImageBytes(hash).then(
        (bytes) => {
          if (bytes !== undefined) resolve({ bytes, mediaType: null });
        },
        () => {
          // Partition missing (tests, no IndexedDB): only the computer has it.
        },
      );
    }, OWN_IMAGE_HEAD_START_MS);
  });
  try {
    return await Promise.race([
      readChatAttachmentFromHost(scope, hash, read.signal),
      ownCopy,
    ]);
  } finally {
    window.clearTimeout(headStart);
    signal.removeEventListener("abort", cancel);
    cancel();
  }
}

/**
 * The byte source for images rendered INSIDE a chat.
 *
 * Resolution order, and each leg is here for a different era of the same image:
 *
 * 1. `imageBlobCache` - not in this function. The cache wraps the fetcher
 *    (`use-image-blob-url.ts`), so a hash already resolved anywhere in the app
 *    never reaches this code at all.
 * 2. `epic.readChatAttachment` on the peer serving the chat - the chat plane,
 *    where chat image bytes now live. A computer serves it from its own
 *    per-epic disk store when it has the file, else as a bearer pass-through to
 *    the blob the owning host published, where the server applies the chat's
 *    ACL; Traycer cloud, for a chat read at rest, reads that published blob
 *    with the reader's own bearer.
 * 3. This window's own image store, which holds what was attached here. It is
 *    asked once leg 2 has no image, and beside it when leg 2 is slow.
 *
 * With no chat scope (a chat-shaped surface rendered outside a tile) leg 2 is
 * skipped, which is exactly where those surfaces already were.
 *
 * Referentially stable per (scope, epic handle) so it can be handed to
 * `useImageBlobUrl` / `AttachmentStrip` without re-acquiring every render.
 */
export function useChatImageFetcher(
  persistBytes: boolean,
): ScopedImageBytesFetcher {
  const scope = useChatAttachmentScope();
  const handle = useMaybeOpenEpicHandle();
  const fetch = useCallback<ImageBytesFetcher>(
    async (hash, signal) => {
      // Re-read per fetch, not captured at hook time: a Retry or a late
      // render after a demotion must see the verdict as it is now.
      let fromChatPlane: ImageBytesResult | null = null;
      let hasChatPlaneError = false;
      let chatPlaneError: unknown;
      if (chatPlaneLegAdmitted(handle, scope)) {
        try {
          fromChatPlane = await readChatPlaneOrOwnCopy(scope, hash, signal);
        } catch (error: unknown) {
          if (
            signal.aborted ||
            error instanceof HostMethodVersionUnsatisfiedError
          ) {
            throw error;
          }
          hasChatPlaneError = true;
          chatPlaneError = error;
        }
      } else if (scope !== null) {
        hasChatPlaneError = true;
        chatPlaneError = new ImageSourceNotReadyError();
      }
      if (fromChatPlane !== null) return fromChatPlane;
      try {
        const fromLanding = hasChatPlaneError
          ? await readLandingImageBytesBounded(hash, signal)
          : await getImageBytes(hash);
        if (fromLanding !== undefined) {
          return { bytes: fromLanding, mediaType: null };
        }
      } catch {
        // Partition missing (tests, no IndexedDB) is hash-only unavailable.
      }
      if (hasChatPlaneError) throw chatPlaneError;
      throw new Error(`Image attachment ${hash} unavailable`);
    },
    [scope, handle],
  );
  return useMemo<ScopedImageBytesFetcher>(() => {
    const fetcher = { scopeKey: chatAttachmentScopeKey(handle, scope), fetch };
    return persistBytes ? persistTranscriptImageBytes(fetcher) : fetcher;
  }, [handle, scope, fetch, persistBytes]);
}

/**
 * What a chat image says instead of `status` while the chat's computer is offline,
 * or null. Traycer cloud is asked in that computer's place: a read there is
 * still loading, but not having the image is no answer from the computer.
 */
export function chatImageWaitsFor(
  scope: ChatAttachmentScopeValue | null,
  status: ImageBlobUrlState["status"],
): string | null {
  if (scope === null) return null;
  const waiting =
    scope.servingHostId === scope.hostId ? "loading" : "unavailable";
  return status === waiting ? scope.imageWaitsFor : null;
}

/**
 * What a chat-plane byte read is authorized against, as a cache subject.
 *
 * `epic.readChatAttachment` takes `(epicId, chatId, hash)` and the server
 * applies the CHAT's ACL behind it, so the chat id is the authorization
 * subject and not a routing detail - the same argument
 * `artifact-attachment-scope-context.ts` makes for the artifact id. Keyed on
 * the bare hash, a hash learned from any other chat would be served from cache
 * before that ACL ever ran.
 *
 * Deliberately a DIFFERENT namespace from the artifact leg's key: sharing one
 * would make the cache decide that two authorizations are interchangeable. The
 * cost is one extra fetch for an image referenced from both a chat and an
 * artifact.
 */
function chatAttachmentScopeKey(
  handle: OpenEpicStoreHandle | null,
  scope: ChatAttachmentScopeValue | null,
): string {
  return JSON.stringify([
    "chat-attachment",
    scope?.hostId ?? "",
    scope?.epicId ?? handle?.epicId ?? "",
    scope?.chatId ?? "",
  ]);
}

export type ChatAttachmentByteReader = (
  hash: string,
) => Promise<ImageBytes | null>;

/**
 * The same resolution chain as `useChatImageFetcher`, as a one-shot read that
 * answers `null` instead of throwing and gives up after
 * `CHAT_ATTACHMENT_READ_TIMEOUT_MS`.
 *
 * For the non-rendering consumers - the clipboard re-inline on a copied user
 * message, and draft hash resolution. On `null` the clipboard write leaves the
 * image as a bare hash, and a draft reports the image as unavailable.
 *
 * Bytes only, deliberately: both consumers re-attach the image to a model that
 * already carries its own media type, so the host's sniffed verdict has no
 * render-time gate to reach from here.
 *
 * Deliberately NOT routed through `imageBlobCache`: that cache hands back a
 * blob URL, not bytes, and its entries are reference-counted against mounted
 * renderers. A copy is neither.
 *
 * THIS WINDOW'S COMPOSER STORE IS TRIED FIRST here, unlike in the rendering
 * fetcher, where it is the last leg. Both resolve the same hash - the fetcher's
 * chain falls through to that store too - so this is about WHICH leg answers
 * first, and hash-first composers changed the answer. An image attached to a
 * chat draft but not yet SENT now lives only in this window's store; before,
 * such a node carried its own inline base64 and never reached this resolver at
 * all. Asking the host first would mean a round-trip per image, on every prompt
 * stash save of an unsent draft, that is now routinely a miss - and on a remote
 * host that is a network round-trip. The reorder cannot return the wrong bytes:
 * the store is content-addressed, so a hit under `hash` IS that image.
 */
export function useChatAttachmentByteReader(): ChatAttachmentByteReader {
  const fetcher = useChatImageFetcher(true);
  return useCallback<ChatAttachmentByteReader>(
    async (hash) => {
      const local = await getImageBytes(hash).catch(() => undefined);
      if (local !== undefined) return local;
      const controller = new AbortController();
      const timer = setTimeout(
        () => controller.abort(),
        CHAT_ATTACHMENT_READ_TIMEOUT_MS,
      );
      try {
        // `.fetch` directly: this read never touches `imageBlobCache` (see the
        // doc comment), so it needs the byte source, not the cache subject.
        return (await fetcher.fetch(hash, controller.signal)).bytes;
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
      }
    },
    [fetcher],
  );
}
