import { withAccountStorageLock } from "@/lib/persist/account-storage-lock";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stampDraftKey } from "@traycer-clients/shared/draft-entry-operations";
import { interviewDraftKey, interviewDraftKeyPrefix } from "@/lib/persist";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  interviewDraftIsDirty,
  interviewDraftRememberSynced,
  readInterviewDraftSnapshot,
  rehydrateInterviewDraftsFromStorage,
  selectInterviewDraft,
  useInterviewDraftStore,
} from "../interview-draft-store";
import { epic1Chat } from "@/lib/drafts/__tests__/epic-1-chat";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";

const LEGACY_SINGLE_KEY = "traycer-gui-app:interview-drafts-by-task";
const USER_ID = "user-interview-store";

function stampedInterviewKey(
  epicId: string,
  chatId: string,
  blockId: string,
): string {
  const prefix = interviewDraftKeyPrefix();
  const suffix = interviewDraftKey(epicId, chatId, blockId).slice(
    prefix.length,
  );
  return `${prefix}${stampDraftKey(USER_ID, suffix)}`;
}

const sampleDraft = {
  pageIndex: 1,
  answers: [
    {
      selected: ["Alpha"],
      otherText: "",
      otherSelected: false,
    },
    {
      selected: [],
      otherText: "A longer answer",
      otherSelected: true,
    },
  ],
};

beforeEach(() => {
  window.localStorage.clear();
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: USER_ID, username: USER_ID },
  });
  useInterviewDraftStore.setState({ draftsByAddress: {} });
});

afterEach(() => {
  useAuthStore.getState().setSignedOut();
  useInterviewDraftStore.setState({ draftsByAddress: {} });
  window.localStorage.clear();
});

describe("interview draft store", () => {
  it("persists and rehydrates drafts by chat and interview block", () => {
    useInterviewDraftStore
      .getState()
      .saveDraft(epic1Chat("chat-1"), "block-1", sampleDraft);

    const perKey = stampedInterviewKey("epic-1", "chat-1", "block-1");
    const persisted = window.localStorage.getItem(perKey);
    expect(persisted).not.toBeNull();
    expect(window.localStorage.getItem(LEGACY_SINGLE_KEY)).toBeNull();
    expect(JSON.parse(persisted ?? "null")).toEqual(
      expect.objectContaining(sampleDraft),
    );

    useInterviewDraftStore.setState({ draftsByAddress: {} });
    rehydrateInterviewDraftsFromStorage();

    expect(readInterviewDraftSnapshot(epic1Chat("chat-1"), "block-1")).toEqual(
      expect.objectContaining(sampleDraft),
    );
  });

  it("removes the per-key entry and chat bucket after its last interview draft is cleared", () => {
    const store = useInterviewDraftStore.getState();
    store.saveDraft(epic1Chat("chat-1"), "block-1", {
      pageIndex: 0,
      answers: [],
    });
    expect(
      window.localStorage.getItem(
        stampedInterviewKey("epic-1", "chat-1", "block-1"),
      ),
    ).not.toBeNull();

    store.clearDraft(epic1Chat("chat-1"), "block-1");

    expect(
      window.localStorage.getItem(
        stampedInterviewKey("epic-1", "chat-1", "block-1"),
      ),
    ).toBeNull();
    expect(useInterviewDraftStore.getState().draftsByAddress).toEqual({});
  });

  it("drops malformed persisted drafts during hydration", async () => {
    window.localStorage.setItem(
      stampedInterviewKey("epic-1", "chat-1", "broken-owned"),
      JSON.stringify({ pageIndex: "first", answers: "not-an-array" }),
    );
    window.localStorage.setItem(
      interviewDraftKey("epic-1", "chat-1", "broken"),
      JSON.stringify({ pageIndex: "first", answers: "not-an-array" }),
    );

    rehydrateInterviewDraftsFromStorage();
    await withAccountStorageLock(() => undefined);

    expect(
      window.localStorage.getItem(
        interviewDraftKey("epic-1", "chat-1", "broken"),
      ),
    ).toBeNull();
    expect(useInterviewDraftStore.getState().draftsByAddress).toEqual({});
  });

  it("a write from a stale second store context does not erase another chat's draft", () => {
    const draftA = {
      pageIndex: 0,
      answers: [{ selected: ["A"], otherText: "", otherSelected: false }],
    };
    const draftB = {
      pageIndex: 1,
      answers: [{ selected: ["B"], otherText: "kept", otherSelected: true }],
    };

    useInterviewDraftStore
      .getState()
      .saveDraft(epic1Chat("chatA"), "block", draftA);
    // Simulate a stale second writer that only knows about chatB.
    window.localStorage.setItem(
      stampedInterviewKey("epic-1", "chatB", "block"),
      JSON.stringify(draftB),
    );
    useInterviewDraftStore
      .getState()
      .saveDraft(epic1Chat("chatB"), "block", draftB);

    expect(
      window.localStorage.getItem(
        stampedInterviewKey("epic-1", "chatA", "block"),
      ),
    ).not.toBeNull();
    expect(
      window.localStorage.getItem(
        stampedInterviewKey("epic-1", "chatB", "block"),
      ),
    ).not.toBeNull();
    expect(
      JSON.parse(
        window.localStorage.getItem(
          stampedInterviewKey("epic-1", "chatA", "block"),
        ) ?? "null",
      ),
    ).toMatchObject(draftA);
    expect(
      JSON.parse(
        window.localStorage.getItem(
          stampedInterviewKey("epic-1", "chatB", "block"),
        ) ?? "null",
      ),
    ).toMatchObject(draftB);
  });

  it("rehydrates from a storage event when another window seeds a per-key entry", () => {
    const draft = {
      pageIndex: 0,
      answers: [{ selected: ["X"], otherText: "", otherSelected: false }],
    };
    const key = stampedInterviewKey("epic-1", "chatX", "blockX");
    window.localStorage.setItem(key, JSON.stringify(draft));

    window.dispatchEvent(new StorageEvent("storage", { key }));

    expect(
      useInterviewDraftStore.getState().draftsByAddress[
        chatDraftKey(epic1Chat("chatX"))
      ]?.["blockX"],
    ).toMatchObject(draft);
  });

  it("ignores storage events for unrelated keys without wiping in-memory drafts", () => {
    const draft = {
      pageIndex: 0,
      answers: [{ selected: ["Keep"], otherText: "", otherSelected: false }],
      draftId: "draft-keep",
      hostRevision: 0,
      lastTouchedAt: 0,
      generation: 0,
      syncedGeneration: 0,
    };
    // Memory-only row: if rehydrate ran against empty storage it would wipe.
    useInterviewDraftStore.setState({
      draftsByAddress: {
        [chatDraftKey(epic1Chat("chat-keep"))]: {
          block: draft,
        },
      },
    });
    window.localStorage.clear();

    window.dispatchEvent(
      new StorageEvent("storage", { key: "traycer-gui-app:settings" }),
    );

    expect(
      useInterviewDraftStore.getState().draftsByAddress[
        chatDraftKey(epic1Chat("chat-keep"))
      ]?.block,
    ).toMatchObject(draft);
  });

  it("pruneChatDrafts removes non-kept blocks from memory and localStorage", () => {
    const draftA = {
      pageIndex: 0,
      answers: [{ selected: ["A"], otherText: "", otherSelected: false }],
    };
    const draftB = {
      pageIndex: 1,
      answers: [{ selected: ["B"], otherText: "", otherSelected: false }],
    };
    const store = useInterviewDraftStore.getState();
    store.saveDraft(epic1Chat("chat-1"), "blockA", draftA);
    store.saveDraft(epic1Chat("chat-1"), "blockB", draftB);

    store.pruneChatDrafts(epic1Chat("chat-1"), new Set(["blockA"]), null);

    expect(
      readInterviewDraftSnapshot(epic1Chat("chat-1"), "blockA"),
    ).toMatchObject(draftA);
    expect(
      readInterviewDraftSnapshot(epic1Chat("chat-1"), "blockB"),
    ).toBeNull();
    expect(
      window.localStorage.getItem(
        stampedInterviewKey("epic-1", "chat-1", "blockA"),
      ),
    ).not.toBeNull();
    expect(
      window.localStorage.getItem(
        stampedInterviewKey("epic-1", "chat-1", "blockB"),
      ),
    ).toBeNull();
  });

  it("pruneChatDrafts with an empty keep set drops the chat bucket", () => {
    const store = useInterviewDraftStore.getState();
    store.saveDraft(epic1Chat("chat-1"), "blockA", {
      pageIndex: 0,
      answers: [],
    });
    store.saveDraft(epic1Chat("chat-1"), "blockB", {
      pageIndex: 0,
      answers: [],
    });

    store.pruneChatDrafts(epic1Chat("chat-1"), new Set(), null);

    expect(useInterviewDraftStore.getState().draftsByAddress).toEqual({});
    expect(
      window.localStorage.getItem(
        stampedInterviewKey("epic-1", "chat-1", "blockA"),
      ),
    ).toBeNull();
    expect(
      window.localStorage.getItem(
        stampedInterviewKey("epic-1", "chat-1", "blockB"),
      ),
    ).toBeNull();
  });

  it("pruneChatDrafts is a no-op when every draft is kept", () => {
    const draft = {
      pageIndex: 0,
      answers: [{ selected: ["Keep"], otherText: "", otherSelected: false }],
    };
    const store = useInterviewDraftStore.getState();
    store.saveDraft(epic1Chat("chat-1"), "blockA", draft);
    const before = useInterviewDraftStore.getState().draftsByAddress;

    store.pruneChatDrafts(epic1Chat("chat-1"), new Set(["blockA"]), null);

    expect(useInterviewDraftStore.getState().draftsByAddress).toBe(before);
    expect(
      readInterviewDraftSnapshot(epic1Chat("chat-1"), "blockA"),
    ).toMatchObject(draft);
  });

  it("does not pollute Object.prototype when chatId or blockId is __proto__", () => {
    const draft = {
      pageIndex: 0,
      answers: [{ selected: ["Safe"], otherText: "", otherSelected: false }],
    };
    useInterviewDraftStore
      .getState()
      .saveDraft(epic1Chat("__proto__"), "b", draft);

    expect(Object.hasOwn(Object.prototype, "b")).toBe(false);
    const probe: Record<string, unknown> = {};
    expect(probe.b).toBeUndefined();
    expect(
      readInterviewDraftSnapshot(epic1Chat("__proto__"), "b"),
    ).toMatchObject(draft);
    expect(
      selectInterviewDraft(
        useInterviewDraftStore.getState().draftsByAddress,
        epic1Chat("__proto__"),
        "b",
      ),
    ).toMatchObject(draft);
    expect(
      readInterviewDraftSnapshot(epic1Chat("normal-chat"), "b"),
    ).toBeNull();
    expect(
      window.localStorage.getItem(
        stampedInterviewKey("epic-1", "__proto__", "b"),
      ),
    ).not.toBeNull();

    useInterviewDraftStore.getState().clearDraft(epic1Chat("__proto__"), "b");
    expect(readInterviewDraftSnapshot(epic1Chat("__proto__"), "b")).toBeNull();
    expect(Object.hasOwn(Object.prototype, "b")).toBe(false);
    expect(probe.b).toBeUndefined();
  });

  it("does not pollute Object.prototype when chatId is constructor", () => {
    const draft = {
      pageIndex: 0,
      answers: [
        { selected: ["Constructor"], otherText: "", otherSelected: false },
      ],
    };
    useInterviewDraftStore
      .getState()
      .saveDraft(epic1Chat("constructor"), "block", draft);

    expect(Object.hasOwn(Object.prototype, "block")).toBe(false);
    expect(
      readInterviewDraftSnapshot(epic1Chat("constructor"), "block"),
    ).toMatchObject(draft);
    expect(readInterviewDraftSnapshot(epic1Chat("other"), "block")).toBeNull();
  });

  it("hydrates special ids from per-key storage without prototype pollution", async () => {
    const draft = {
      pageIndex: 2,
      answers: [
        { selected: ["Hydrated"], otherText: "", otherSelected: false },
      ],
    };
    window.localStorage.setItem(
      interviewDraftKey("epic-1", "__proto__", "__proto__"),
      JSON.stringify(draft),
    );

    rehydrateInterviewDraftsFromStorage();
    await withAccountStorageLock(() => undefined);

    // Pollution would put a draft-shaped own property on every plain object.
    // `Object.prototype` always exposes `__proto__` as a language accessor, so
    // we probe a fresh object instead of asserting on the prototype key name.
    const probe: Record<string, unknown> = {};
    expect(Object.hasOwn(probe, "__proto__")).toBe(false);
    expect(probe["__proto__"]).not.toEqual(draft);
    expect(
      readInterviewDraftSnapshot(epic1Chat("__proto__"), "__proto__"),
    ).toMatchObject(draft);
    expect(
      selectInterviewDraft(
        useInterviewDraftStore.getState().draftsByAddress,
        epic1Chat("__proto__"),
        "__proto__",
      ),
    ).toMatchObject(draft);
    expect(
      Object.hasOwn(
        useInterviewDraftStore.getState().draftsByAddress,
        chatDraftKey(epic1Chat("__proto__")),
      ),
    ).toBe(true);
    // A different chat id must not resolve through the prototype chain.
    expect(
      readInterviewDraftSnapshot(epic1Chat("other-chat"), "__proto__"),
    ).toBeNull();
  });
});

describe("host-mirror bookkeeping", () => {
  it("persists a minted id and keeps generation across rehydration", async () => {
    // A row written before drafts carried ids.
    window.localStorage.setItem(
      interviewDraftKey("epic-1", "chat-legacy", "block-legacy"),
      JSON.stringify({
        pageIndex: 0,
        answers: [{ selected: ["Alpha"], otherText: "", otherSelected: false }],
      }),
    );

    rehydrateInterviewDraftsFromStorage();
    await withAccountStorageLock(() => undefined);
    const first = readInterviewDraftSnapshot(
      epic1Chat("chat-legacy"),
      "block-legacy",
    );
    expect(first?.draftId).toBeDefined();
    // Legacy row: dirty exactly once, so it publishes.
    expect(first?.generation).toBe(1);
    expect(first?.syncedGeneration).toBe(0);

    // The id is now IN storage, so a second window reads the same one instead
    // of minting a rival and publishing a duplicate host row.
    const persisted: unknown = JSON.parse(
      window.localStorage.getItem(
        stampedInterviewKey("epic-1", "chat-legacy", "block-legacy"),
      ) ?? "null",
    );
    expect(persisted).toMatchObject({ draftId: first?.draftId });

    // And a row that has already synced stays synced across a storage event.
    useInterviewDraftStore
      .getState()
      .saveDraft(epic1Chat("chat-legacy"), "block-legacy", {
        pageIndex: 0,
        answers: [{ selected: ["Beta"], otherText: "", otherSelected: false }],
      });
    const beforeSync = readInterviewDraftSnapshot(
      epic1Chat("chat-legacy"),
      "block-legacy",
    );
    interviewDraftRememberSynced(
      beforeSync?.draftId ?? "",
      4,
      Number.POSITIVE_INFINITY,
      undefined,
    );
    expect(interviewDraftIsDirty(beforeSync?.draftId ?? "")).toBe(false);

    rehydrateInterviewDraftsFromStorage();
    expect(interviewDraftIsDirty(beforeSync?.draftId ?? "")).toBe(false);
  });
});
