import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CANVAS_COMMENT,
  PAY_BUTTON,
} from "@/lib/comments/__tests__/attached-comment-test-support";
import { CURRENT_PERSIST_VERSION, persistKey, STORE_KEYS } from "@/lib/persist";

const STORAGE_KEY = persistKey(STORE_KEYS.attachedCommentRevisions);

/** The store as the app has it once it has started. */
async function startApp(): Promise<
  typeof import("@/stores/comments/attached-comment-revision-store")
> {
  vi.resetModules();
  return import("@/stores/comments/attached-comment-revision-store");
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the revision an attached comment was made on", () => {
  it("is still known after the app starts again", async () => {
    (await startApp()).rememberAttachedCommentRevision("comment", "sha-made");

    const store = await startApp();

    expect(store.attachedCommentRevision("comment")).toBe("sha-made");
  });

  it("is not known for a comment this device did not attach", async () => {
    const store = await startApp();
    store.rememberAttachedCommentRevision("comment", "sha-made");

    expect(store.attachedCommentRevision("another")).toBeNull();
  });

  it("is forgotten for the oldest comment once more than 300 were attached", async () => {
    const store = await startApp();
    for (let made = 0; made < 300; made += 1)
      store.rememberAttachedCommentRevision(
        `comment-${String(made)}`,
        `sha-${String(made)}`,
      );
    expect(store.attachedCommentRevision("comment-0")).toBe("sha-0");

    store.rememberAttachedCommentRevision("comment-300", "sha-300");

    expect(store.attachedCommentRevision("comment-0")).toBeNull();
    expect(store.attachedCommentRevision("comment-1")).toBe("sha-1");
    expect(store.attachedCommentRevision("comment-300")).toBe("sha-300");
  });

  it("is known until the app closes when the device has no room to save it", async () => {
    const store = await startApp();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });

    store.rememberAttachedCommentRevision("comment", "sha-made");

    expect(store.attachedCommentRevision("comment")).toBe("sha-made");
  });

  it("is kept for new comments when what was saved cannot be read", async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        state: { revisions: "not a list" },
        version: CURRENT_PERSIST_VERSION,
      }),
    );
    const store = await startApp();
    expect(store.attachedCommentRevision("comment")).toBeNull();

    store.rememberAttachedCommentRevision("comment", "sha-made");

    expect(store.attachedCommentRevision("comment")).toBe("sha-made");
  });
});

/** A comment on an element that had no id when it was attached. */
const WITHOUT_ID = {
  ...CANVAS_COMMENT,
  elements: [{ ...PAY_BUTTON, tid: null }],
};

describe("the id an attached comment's element got", () => {
  it("is still known after the app starts again", async () => {
    const before = await startApp();
    before.rememberAttachedCommentRevision(WITHOUT_ID.annotationId, "sha-made");
    before.rememberAttachedCommentTid(WITHOUT_ID.annotationId, "tid-made");

    const store = await startApp();

    expect(store.withElementTid(WITHOUT_ID).elements[0].tid).toBe("tid-made");
  });

  it("is absent from an entry saved without one, which still gives its revision", async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        state: {
          revisions: [
            { annotationId: WITHOUT_ID.annotationId, sha256: "sha-made" },
          ],
        },
        version: CURRENT_PERSIST_VERSION,
      }),
    );

    const store = await startApp();

    expect(store.attachedCommentRevision(WITHOUT_ID.annotationId)).toBe(
      "sha-made",
    );
    expect(store.withElementTid(WITHOUT_ID)).toEqual(WITHOUT_ID);
  });

  it("does not replace the id a comment already has", async () => {
    const store = await startApp();
    store.rememberAttachedCommentRevision(
      CANVAS_COMMENT.annotationId,
      "sha-made",
    );
    store.rememberAttachedCommentTid(CANVAS_COMMENT.annotationId, "tid-made");

    expect(store.withElementTid(CANVAS_COMMENT)).toEqual(CANVAS_COMMENT);
  });

  it("is not given to a comment this device does not know", async () => {
    const store = await startApp();
    store.rememberAttachedCommentRevision("another", "sha-made");
    store.rememberAttachedCommentTid("another", "tid-made");

    expect(store.withElementTid(WITHOUT_ID)).toEqual(WITHOUT_ID);
  });

  it("is given to a message's canvas comments, not to one on a browser page", async () => {
    const onBrowserPage = { ...WITHOUT_ID, tabId: "browser-tab" };
    const store = await startApp();
    store.rememberAttachedCommentRevision(WITHOUT_ID.annotationId, "sha-made");
    store.rememberAttachedCommentTid(WITHOUT_ID.annotationId, "tid-made");

    const [canvas, browser] = store.withElementTids([
      WITHOUT_ID,
      onBrowserPage,
    ]);

    expect(canvas.elements[0]).toEqual({ ...PAY_BUTTON, tid: "tid-made" });
    expect(browser).toBe(onBrowserPage);
  });
});
