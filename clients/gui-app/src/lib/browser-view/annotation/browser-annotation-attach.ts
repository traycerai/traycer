import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import type { BrowserAnnotationRecord } from "@/lib/browser-view/annotation/browser-annotation-record";
import type { BrowserAnnotationAttachPayload } from "@traycer-clients/shared/platform/browser-annotation";
import type { ImageBytes } from "@/lib/attachments/image-bytes";
import {
  createComposerImagePreparationSession,
  prepareComposerImageBytesOrRefuse,
} from "@/lib/composer/composer-image-preparation";
import { scheduleLandingImageReconcile } from "@/lib/composer/landing-image-gc";
import { sha256Hex, startImageWrite } from "@/lib/composer/landing-image-store";
import { bytesToBase64 } from "@/lib/composer/image-base64";
import {
  captureDraftOwnerLifetime,
  draftOwnerLifetimeCurrent,
} from "@/lib/persist/draft-owner";
import { changeChatDraft } from "@/stores/task-bots/chat-draft-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";

type AttachBrowserAnnotationResult =
  | { readonly status: "attached" }
  | { readonly status: "store-failed" };

/**
 * Prepare the crop under the composer's universal policy, store THOSE bytes in
 * the existing hash-backed composer image store, mint the record (hash +
 * filename only), and append it to the target chat's draft. A card is never
 * created without its crop.
 *
 * Preparation happens here rather than at submit because `imageHash` is the
 * crop's identity everywhere downstream: the attachment gallery keys off it,
 * and `omitImageAtomsByHash` uses it to stop a sent message rendering the crop
 * twice. Preparing after the record was minted would leave the record pointing
 * at bytes nobody sends. A retina full-page crop really can exceed 2000 px, so
 * this is not a theoretical pass-through — it is where the crop is made to fit.
 */
export async function attachBrowserAnnotation(input: {
  readonly address: ChatDraftAddress;
  readonly payload: BrowserAnnotationAttachPayload;
  readonly png: ImageBytes;
}): Promise<AttachBrowserAnnotationResult> {
  const lifetime = captureDraftOwnerLifetime();
  if (lifetime === null) return { status: "store-failed" };
  const userId = useAuthStore.getState().profile?.userId;
  const local = input.address.chatId.startsWith("chat-draft:");
  const write = local ? null : startImageWrite();
  try {
    const session = createComposerImagePreparationSession();
    const prepared = await prepareComposerImageBytesOrRefuse(
      session,
      input.png,
      `browser-annotation-${input.payload.annotationId}.png`,
      "image/png",
    );
    // A crop that cannot be made to fit reports as a store failure: the caller
    // already surfaces exactly one toast for "the crop did not make it", and the
    // user's next move is the same either way.
    if (prepared.kind === "refused" || !draftOwnerLifetimeCurrent(lifetime)) {
      return { status: "store-failed" };
    }
    const { bytes, fileName, mimeType } = prepared.image;
    const imageHash =
      write === null
        ? await sha256Hex(bytes)
        : await write.put(bytes).catch(() => null);
    if (imageHash === null) return { status: "store-failed" };
    if (!draftOwnerLifetimeCurrent(lifetime)) {
      scheduleLandingImageReconcile();
      return { status: "store-failed" };
    }
    const record: BrowserAnnotationRecord = {
      kind: "browser-annotation",
      ...input.payload,
      source: {
        kind: "browser",
        tabId: input.payload.tabId,
        sessionId: input.payload.sessionId,
        origin: input.payload.origin,
        pageUrl: input.payload.pageUrl,
        pageTitle: input.payload.pageTitle,
      },
      imageFileName: prepared.image.fileName,
      imageHash,
    };
    if (local) {
      if (!userId || userId !== useAuthStore.getState().profile?.userId)
        return { status: "store-failed" };
      const crop = {
        id: record.annotationId,
        fileName,
        mimeType,
        hash: imageHash,
        size: bytes.byteLength,
        b64content: bytesToBase64(bytes),
      };
      const draft = await changeChatDraft(
        { userId, id: input.address.chatId },
        (current) => {
          if (
            current.epicId !== input.address.epicId ||
            current.submission !== null ||
            current.browserAnnotations.some(
              (item) => item.annotationId === record.annotationId,
            )
          )
            return current;
          return {
            ...current,
            revision: current.revision + 1,
            browserAnnotations: [...current.browserAnnotations, record],
            crops: [...current.crops, crop],
          };
        },
      );
      return draft?.browserAnnotations.some(
        (item) => item.annotationId === record.annotationId,
      )
        ? { status: "attached" }
        : { status: "store-failed" };
    }
    useComposerDraftStore
      .getState()
      .addBrowserAnnotation(input.address, record);
    return { status: "attached" };
  } finally {
    write?.end();
  }
}
