import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
