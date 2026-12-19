/**
 * A chat-draft read that was still waiting on storage when the account left
 * must not put its answer into the in-memory map the sign-out just emptied,
 * whether nobody is signed in by then or the same account has come back. The
 * read's storage answer is held at its request, so the sign-out or the return
 * lands while the read is in flight.
 */
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const USER = "user-deferred-read";
const TARGET = {
  userId: USER,
  epicId: "task-deferred-read",
  hostId: "host-deferred-read",
  thread: null,
  fork: null,
  anchorTitle: null,
} as const;

/** Holds the answer of the next chat-draft read until it is released. */
function holdNextCustodyRead(): {
  readonly arrived: Promise<void>;
  readonly release: () => void;
} {
  const dispatchRequestEvent: unknown = Reflect.get(
    IDBRequest.prototype,
    "dispatchEvent",
  );
  if (typeof dispatchRequestEvent !== "function") {
    throw new Error("IDBRequest has no dispatchEvent");
  }
  const arrived = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  let armed = true;
  vi.spyOn(IDBRequest.prototype, "dispatchEvent").mockImplementation(function (
    this: IDBRequest,
    event: Event,
  ): boolean {
    if (
      armed &&
      event.type === "success" &&
      this.transaction?.mode === "readonly" &&
      this.transaction.db.name === "traycer-chat-drafts"
    ) {
      armed = false;
      arrived.resolve();
      void released.promise.then(() => {
        Reflect.apply(dispatchRequestEvent, this, [event]);
      });
      return true;
    }
    return Reflect.apply(dispatchRequestEvent, this, [event]) !== false;
  });
  return { arrived: arrived.promise, release: released.resolve };
}

async function load() {
  vi.resetModules();
  const store = await import("@/stores/task-bots/chat-draft-store");
  const { useAuthStore } = await import("@/stores/auth/auth-store");
  const signIn = (): void =>
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: USER, userName: USER, email: `${USER}@test.dev` },
        { userId: USER, username: USER },
        [],
      );
  signIn();
  return { store, auth: useAuthStore, signIn };
}

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a chat-draft read in flight when the account signs out", () => {
  it("leaves the emptied map empty while nobody is signed in", async () => {
    const { store, auth } = await load();
    const draft = await store.createChatDraft(TARGET);
    expect(store.useChatDrafts.getState().get(draft.id)).toBeDefined();
    const hold = holdNextCustodyRead();
    const read = store.readChatDraft(USER, draft.id);
    await hold.arrived;

    auth.getState().setSignedOut();
    expect(store.useChatDrafts.getState().size).toBe(0);
    hold.release();
    await read;

    expect(store.useChatDrafts.getState().size).toBe(0);
  });

  it("does not overwrite what the returned account has stored since", async () => {
    const { store, auth, signIn } = await load();
    const draft = await store.createChatDraft(TARGET);
    const hold = holdNextCustodyRead();
    const read = store.readChatDraft(USER, draft.id);
    await hold.arrived;

    auth.getState().setSignedOut();
    signIn();
    expect(store.useChatDrafts.getState().size).toBe(0);
    await store.changeChatDraft(draft, (current) => ({
      ...current,
      revision: current.revision + 1,
    }));
    expect(store.useChatDrafts.getState().get(draft.id)?.revision).toBe(1);
    hold.release();
    await read;

    expect(store.useChatDrafts.getState().get(draft.id)?.revision).toBe(1);
    expect((await store.readChatDraft(USER, draft.id))?.revision).toBe(1);
  });
});
