/**
 * A listing in a browser, where no main process answers for another tab's
 * Clear: the window reads it from Local Storage before its event arrives.
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import type { DraftDocument } from "@traycer/protocol/host";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import {
  acquireDraftMirrorSession,
  resetDraftMirrorCoordinatorForTests,
} from "@/lib/drafts/draft-mirror-coordinator";
import {
  composerDocument,
  interviewDocument,
  newChatDocument,
  OWNER_HOST_ID,
} from "@/lib/drafts/__tests__/draft-listing-test-support";
import { signallingDraftStreamClient } from "@/lib/drafts/__tests__/draft-mirror-test-stream";
import { withDraftTestRequestMethods } from "@/lib/drafts/__tests__/draft-test-request-methods";
import { phoneDraftLifetimeKey } from "@/lib/persist/phone-draft-journal";
import { installDraftStorageLock } from "@/lib/persist/test-support/draft-storage-lock";
import { useAuthStore } from "@/stores/auth/auth-store";

const INTERVIEW_ID = "browser-clear-interview";
const NEW_CHAT_ID = "browser-clear-new-chat";

/** A composer row with an image this window does not hold, then two without. */
function listedRows(): DraftDocument[] {
  const composer = composerDocument("browser-clear-composer", 1, {
    epicId: "epic-clear",
    chatId: "chat-image",
  });
  if (composer.kind !== "chat-composer")
    throw new Error("expected a composer row");
  const hash = "cd".repeat(32);
  return [
    {
      ...composer,
      portable: {
        ...composer.portable,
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
    },
    interviewDocument(
      INTERVIEW_ID,
      1,
      { epicId: "epic-clear", chatId: "chat-interview" },
      "block-1",
    ),
    newChatDocument(NEW_CHAT_ID, 1, "epic-clear"),
  ];
}

/** Which of the two rows without images Local Storage names. */
function saved(): string[] {
  const entries = Array.from({ length: localStorage.length }, (_, index) => {
    const key = localStorage.key(index);
    return key === null ? "" : `${key}\n${localStorage.getItem(key) ?? ""}`;
  }).join("\n");
  return [INTERVIEW_ID, NEW_CHAT_ID].filter((id) => entries.includes(id));
}

/** Lists {@link listedRows}, running `duringImageRead` while the image is read. */
async function list(duringImageRead: () => void): Promise<number> {
  const subscribed = Promise.withResolvers<void>();
  let rows = listedRows();
  let imageReads = 0;
  acquireDraftMirrorSession({
    hostId: OWNER_HOST_ID,
    client: withDraftTestRequestMethods({
      request: (method: string) => {
        if (method === "drafts.list")
          return Promise.resolve({
            drafts: rows,
            tombstones: [],
            snapshotSeq: 0,
            scopeId: null,
          });
        if (method !== "drafts.readBlob")
          return Promise.reject(new Error(`unexpected ${method}`));
        imageReads += 1;
        // A listing after this one finds what a Clear leaves: nothing.
        rows = [];
        duringImageRead();
        return Promise.resolve({ ok: false, reason: "missing" });
      },
    }) as never,
    streamClient: signallingDraftStreamClient(() => {
      subscribed.resolve();
    }),
    timing: { debounceMs: 0, maxWaitMs: 0 },
  });
  await subscribed.promise;
  return imageReads;
}

beforeEach(() => {
  installDraftStorageLock();
  installFreshIndexedDb();
  localStorage.clear();
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-1", username: "user-1" },
  });
});

afterEach(() => {
  resetDraftMirrorCoordinatorForTests();
  useAuthStore.getState().setSignedOut();
});

it("saves the listed rows that follow an image read", async () => {
  expect(await list(() => undefined)).toBeGreaterThan(0);

  expect(saved()).toEqual([INTERVIEW_ID, NEW_CHAT_ID]);
});

it("saves none of them after another tab clears during the image read", async () => {
  const imageReads = await list(() => {
    // The other tab's Clear, before its storage event arrives.
    localStorage.clear();
    localStorage.setItem(phoneDraftLifetimeKey, "cleared-during-listing");
  });

  expect(imageReads).toBeGreaterThan(0);
  expect(saved()).toEqual([]);
});
