import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";

import {
  LANDING_IMAGE_BUDGET_BYTES,
  resetLandingImageBudgetReservationsForTesting,
  tryReserveLandingImageBudget,
} from "@/lib/composer/landing-image-budget";
import {
  holdComposerContentImageRoots,
  releaseComposerContentImageRoots,
  __resetComposerContentImageRootsForTests,
} from "@/lib/composer/composer-content-image-roots";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
// Imported for its module-load side effect: this is the file that registers the
// composer-draft and modal-patch ROOT source and the SIZE source beside it.
// Without the import the two stores below hold documents nothing prices, which
// is the bug under test.
import "@/lib/drafts/draft-mirror-coordinator";
import { epic1Chat } from "@/lib/drafts/__tests__/epic-1-chat";

/**
 * W-6: EVERY HOLDER THAT ROOTS IMAGES ALSO PRICES THEM.
 *
 * Each paste releases its reservation after inserting the node. The holder
 * must keep charging the image or subsequent pastes can exceed the budget.
 *
 * ## What this file covers, and what it deliberately does not
 *
 * Write no bytes. Mirrored drafts can name images before recovery fetches
 * them, so the budget needs declared sizes from the registered holders.
 * After hydration an absent, unmeasured image without a declared size
 * costs zero until recovery reserves space to write it. Measured sizes
 * take precedence (see landing-image-budget.test.ts).
 *
 * ## Why an exact sum rather than a refusal
 *
 * Probe the last free byte and one beyond it. Refusal alone would also
 * pass if the budget charged the per-image ceiling before hydration.
 */

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), {
    info: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    success: vi.fn(),
  }),
}));

const IMAGE_BYTES = 3 * 1024 * 1024;

function imageDoc(
  images: ReadonlyArray<{ readonly hash: string; readonly size: number }>,
): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: images.map((image) => ({
          type: "imageAttachment",
          attrs: {
            id: `node-${image.hash.slice(0, 8)}`,
            fileName: "shot.png",
            hash: image.hash,
            b64content: null,
            mimeType: "image/png",
            size: image.size,
            byHashEligible: true,
          },
        })),
      },
    ],
  };
}

function hashOf(index: number): string {
  return String(index).padStart(64, "0");
}

function pastedImages(
  count: number,
): ReadonlyArray<{ readonly hash: string; readonly size: number }> {
  const images: Array<{ readonly hash: string; readonly size: number }> = [];
  for (let index = 0; index < count; index += 1) {
    images.push({ hash: hashOf(index), size: IMAGE_BYTES });
  }
  return images;
}

/**
 * The exact free space the budget believes it has, read through the only
 * observable the module exposes: what it will and will not admit. Each probe
 * releases, so measuring never changes the thing measured.
 */
function expectHeadroom(usedBytes: number): void {
  const expected = LANDING_IMAGE_BUDGET_BYTES - usedBytes;
  const exact = tryReserveLandingImageBudget([{ hash: null, bytes: expected }]);
  const admitsExactly = exact !== null;
  exact?.release();
  const overBy1 = tryReserveLandingImageBudget([
    { hash: null, bytes: expected + 1 },
  ]);
  const refusesOneMore = overBy1 === null;
  overBy1?.release();
  expect(admitsExactly).toBe(true);
  expect(refusesOneMore).toBe(true);
}

function mountContentHolder(content: JsonContent): { release: () => void } {
  const holderId = "holder-0";
  holdComposerContentImageRoots(holderId, content);
  return { release: () => releaseComposerContentImageRoots(holderId) };
}

function resetAll(): void {
  // Hash deduplication could let a leaked holder mask a missing charge.
  __resetComposerContentImageRootsForTests();
  resetLandingImageBudgetReservationsForTesting();
  draftRuntimeRegistry.resetForTesting();
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  useComposerDraftStore.setState({ drafts: {} });
  useNewConversationModalStore.getState().resetForTests();
}

beforeEach(resetAll);
afterEach(resetAll);

describe("image byte budget: the chat composer's own draft is priced", () => {
  it("baseline: with no holders the whole budget is free", () => {
    expectHeadroom(0);
  });

  it("the same bytes pasted twice are charged once", () => {
    // Content-addressed: two nodes, one hash, one copy in the store. Charging
    // per-node would block a composer that is holding one image.
    const duplicate = { hash: hashOf(0), size: IMAGE_BYTES };
    useComposerDraftStore
      .getState()
      .setSnapshot(epic1Chat("chat-1"), imageDoc([duplicate, duplicate]), null);

    expectHeadroom(IMAGE_BYTES);
  });

  it("images in two different chats' drafts are both charged", () => {
    useComposerDraftStore
      .getState()
      .setSnapshot(epic1Chat("chat-1"), imageDoc(pastedImages(2)), null);
    useComposerDraftStore
      .getState()
      .setSnapshot(
        epic1Chat("chat-2"),
        imageDoc([{ hash: hashOf(9), size: IMAGE_BYTES }]),
        null,
      );

    expectHeadroom(3 * IMAGE_BYTES);
  });

  it("clearing the draft returns its bytes to the budget", () => {
    useComposerDraftStore
      .getState()
      .setSnapshot(epic1Chat("chat-1"), imageDoc(pastedImages(4)), null);
    expectHeadroom(4 * IMAGE_BYTES);

    // The send is accepted and the draft is cleared. Its bytes are no longer
    // held by anything, and the next paste has the whole budget again.
    useComposerDraftStore.setState({ drafts: {} });

    expectHeadroom(0);
  });
});

describe("image byte budget: the new-conversation modal is priced", () => {
  it("a modal draft and a chat draft holding the SAME hash are charged once", () => {
    const shared = [{ hash: hashOf(0), size: IMAGE_BYTES }];
    useComposerDraftStore
      .getState()
      .setSnapshot(epic1Chat("chat-1"), imageDoc(shared), null);
    useNewConversationModalStore
      .getState()
      .setContent("epic-1", imageDoc(shared));

    expectHeadroom(IMAGE_BYTES);
  });

  it("clearing the modal draft returns its bytes", () => {
    useNewConversationModalStore
      .getState()
      .setContent("epic-1", imageDoc(pastedImages(3)));
    expectHeadroom(3 * IMAGE_BYTES);

    useNewConversationModalStore.getState().clearDraft("epic-1", null);

    expectHeadroom(0);
  });
});

describe("image byte budget: an open inline edit is priced", () => {
  // Direct registrations cannot check the mounted tile's Escape/Cancel
  // cleanup. See chat-tile.test.tsx for that wiring.
  it("releasing the holder returns its bytes", () => {
    const holder = mountContentHolder(imageDoc(pastedImages(2)));
    expectHeadroom(2 * IMAGE_BYTES);

    holder.release();

    expectHeadroom(0);
  });

  it("an inline edit and a chat draft holding the SAME hash are charged once", () => {
    const shared = [{ hash: hashOf(0), size: IMAGE_BYTES }];
    useComposerDraftStore
      .getState()
      .setSnapshot(epic1Chat("chat-1"), imageDoc(shared), null);
    mountContentHolder(imageDoc(shared));

    expectHeadroom(IMAGE_BYTES);
  });
});
