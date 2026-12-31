import { expect, it, vi } from "vitest";
import type { DraftDocument } from "@traycer/protocol/host";
import { harness } from "./mirrored-draft-delivery.fixture";
import {
  afterBatch,
  connect,
  ids,
  landedIds,
  listedRows,
  noBlobs,
  openWindow,
} from "./draft-listing-window";

it.each(["composer", "landing"] as const)(
  "fails a %s listing when the Clear question throws at install, and the next one works",
  async (kind) => {
    const { renderer, bridge } = await openWindow();
    const rows = await listedRows(kind, 3);
    afterBatch(
      renderer,
      () => true,
      () => {
        vi.spyOn(bridge, "currentClearRevision").mockImplementationOnce(() => {
          throw new Error("main is gone");
        });
        return [];
      },
    );
    const host = connect(renderer, rows, noBlobs);

    await host.session.refresh();

    // The row whose check threw failed alone; the listing failed with it, so
    // only the next one opened the subscription.
    expect(host.listings).toEqual([[], ["listed-1", "listed-2"]]);
    expect(landedIds(renderer)).toEqual(ids(rows));
    expect(host.subscriptions()).toBe(1);
  },
);

/** `row` with an image this window does not hold, so its apply reads it. */
function withImage(row: DraftDocument): DraftDocument {
  if (row.kind !== "chat-composer") throw new Error("expected a composer row");
  const hash = "ab".repeat(32);
  return {
    ...row,
    portable: {
      ...row.portable,
      content: {
        type: "doc",
        content: [
          {
            type: "imageAttachment",
            attrs: {
              id: "image-1",
              fileName: "shot.png",
              mimeType: "image/png",
              size: 4,
              hash,
            },
          },
        ],
      },
      blobHashes: [hash],
    },
  };
}

it("does not land a composer row when a Clear is accepted while its image is read", async () => {
  const { renderer, bridge } = await openWindow();
  const [plain, second] = await listedRows("composer", 2);
  const accepted = bridge.currentClearRevision() + 1;
  let imageReads = 0;
  const host = connect(renderer, [plain, withImage(second)], () => {
    imageReads += 1;
    vi.spyOn(bridge, "currentClearRevision").mockReturnValue(accepted);
    return Promise.reject(new Error("no such blob"));
  });

  await host.session.refresh();

  expect(imageReads).toBeGreaterThan(0);
  // The row before it installed ahead of the wait, while nothing was cleared.
  expect(landedIds(renderer)).toEqual(["listed-0"]);
});

type ImagelessKind = "new-chat" | "interview";

/**
 * Lists a composer row with an image and then a `kind` row without one, and
 * answers whether the second landed. With `clear`, main accepts a Clear during
 * the image read, which this window has not heard of.
 */
async function landsAfterImageRead(
  kind: ImagelessKind,
  clear: boolean,
): Promise<boolean> {
  const { renderer, bridge } = await openWindow();
  const [composer] = await listedRows("composer", 1);
  const { newChatDocument, interviewDocument } =
    await import("@/lib/drafts/__tests__/draft-listing-test-support");
  const { useNewConversationModalStore } =
    await import("@/stores/epics/new-conversation-modal-store");
  const draftId = "listed-imageless";
  const imageless = {
    ...(kind === "new-chat"
      ? newChatDocument(draftId, 1, "task")
      : interviewDocument(
          draftId,
          1,
          { epicId: "task", chatId: "interviewed-chat" },
          "block-1",
        )),
    ownerHostId: composer.ownerHostId,
    adoption: composer.adoption,
  };
  const accepted = bridge.currentClearRevision() + 1;
  let imageReads = 0;
  const host = connect(renderer, [withImage(composer), imageless], () => {
    imageReads += 1;
    if (clear)
      vi.spyOn(bridge, "currentClearRevision").mockReturnValue(accepted);
    return Promise.reject(new Error("no such blob"));
  });

  // Returns once the first listing is over.
  await host.session.refresh();

  expect(imageReads).toBeGreaterThan(0);
  return kind === "new-chat"
    ? useNewConversationModalStore.getState().draftPatchesByEpicId.task
        ?.draftId === draftId
    : JSON.stringify(
        renderer.interview.useInterviewDraftStore.getState().draftsByAddress,
      ).includes(draftId);
}

it.each(["new-chat", "interview"] as const)(
  "lands a listed %s row that follows a composer row's image read",
  async (kind) => {
    expect(await landsAfterImageRead(kind, false)).toBe(true);
  },
);

it.each(["new-chat", "interview"] as const)(
  "does not land a listed %s row when a Clear is accepted during an earlier row's image read",
  async (kind) => {
    expect(await landsAfterImageRead(kind, true)).toBe(false);
  },
);

it("does not acknowledge an unsynced landing edit whose draft main retired", async () => {
  const { renderer } = await openWindow();
  const rows = await listedRows("landing", 3);
  const { typed } =
    await import("@/lib/drafts/__tests__/draft-listing-test-support");
  const store = renderer.landingDrafts.useLandingDraftStore;
  let edited = false;
  const unsubscribe = store.subscribe(({ drafts }) => {
    if (edited || !drafts.some((draft) => draft.id === "listed-1")) return;
    edited = true;
    store.setState({
      drafts: drafts.map((draft) =>
        draft.id === "listed-1"
          ? {
              ...draft,
              content: typed("local change"),
              generation: draft.syncedGeneration + 1,
              localContentGeneration: draft.syncedGeneration + 1,
            }
          : draft,
      ),
    });
  });
  harness.cleanup.push(unsubscribe);
  // Main retires it right after it answers for the rows acknowledged together.
  afterBatch(
    renderer,
    () => edited,
    () => ["listed-1"],
  );

  await connect(renderer, rows, noBlobs).subscribed;

  const row = store.getState().drafts.find((draft) => draft.id === "listed-1");
  if (row === undefined) throw new Error("the edited row is gone");
  expect(row.generation).toBeGreaterThan(row.syncedGeneration);
});
