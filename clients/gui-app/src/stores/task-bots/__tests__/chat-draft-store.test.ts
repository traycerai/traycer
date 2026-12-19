import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";

const USER = "user-1";
const TARGET = {
  userId: USER,
  epicId: "task-1",
  hostId: "host-1",
  thread: null,
  fork: null,
  anchorTitle: null,
} as const;

async function loadStore(): Promise<
  typeof import("@/stores/task-bots/chat-draft-store")
> {
  vi.resetModules();
  return import("@/stores/task-bots/chat-draft-store");
}

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
});

describe("a chat draft", () => {
  it("starts with no send, its own chat and message ids, and no text of its own", async () => {
    const { createChatDraft, readChatDraft } = await loadStore();

    const draft = await createChatDraft(TARGET);

    expect(draft).toMatchObject({
      ...TARGET,
      content: { type: "doc", content: [{ type: "paragraph" }] },
      revision: 0,
      submission: null,
      destination: null,
      issue: null,
      overrides: {},
      files: [],
      browserAnnotations: [],
    });
    expect(draft.id).toMatch(/^chat-draft:/);
    expect(
      new Set([draft.chatId, draft.messageId, draft.clientActionId]).size,
    ).toBe(3);
    expect(Object.values(draft.overrideMask).every((on) => !on)).toBe(true);
    expect(await readChatDraft(USER, draft.id)).toEqual(draft);
  });

  it("gives each draft ids of its own", async () => {
    const { createChatDraft } = await loadStore();

    const [a, b] = [
      await createChatDraft(TARGET),
      await createChatDraft(TARGET),
    ];

    expect(
      new Set([a.id, b.id, a.chatId, b.chatId, a.messageId, b.messageId]).size,
    ).toBe(6);
  });

  it("keeps its target, thread, fork and ids through a restart", async () => {
    const first = await loadStore();
    const thread = { botChatId: "bot-1", anchorMessageId: "m-1", anchorAt: 5 };
    const created = await first.createChatDraft({ ...TARGET, thread });
    await first.changeChatDraft(created, (current) => ({
      ...current,
      revision: current.revision + 1,
      overrides: { model: "claude-sonnet" },
      overrideMask: { ...current.overrideMask, model: true },
    }));

    const second = await loadStore();
    const restored = await second.readChatDraft(USER, created.id);

    expect(restored).toMatchObject({
      id: created.id,
      chatId: created.chatId,
      messageId: created.messageId,
      clientActionId: created.clientActionId,
      thread,
      overrides: { model: "claude-sonnet" },
      revision: 1,
    });
    expect(restored?.overrideMask.model).toBe(true);
  });

  it("is kept apart per account: another user's id reads nothing", async () => {
    const { createChatDraft, readChatDraft } = await loadStore();
    const draft = await createChatDraft(TARGET);

    expect(await readChatDraft("user-2", draft.id)).toBeUndefined();
  });

  it("publishes what it stores, for the tab that shows it", async () => {
    const { createChatDraft, changeChatDraft, useChatDrafts } =
      await loadStore();
    const draft = await createChatDraft(TARGET);
    expect(useChatDrafts.getState().get(draft.id)).toEqual(draft);

    await changeChatDraft(draft, (current) => ({
      ...current,
      revision: current.revision + 1,
    }));

    expect(useChatDrafts.getState().get(draft.id)?.revision).toBe(1);
  });

  it("applies two edits made together one after the other, never losing one", async () => {
    const { createChatDraft, changeChatDraft, readChatDraft } =
      await loadStore();
    const draft = await createChatDraft(TARGET);

    await Promise.all([
      changeChatDraft(draft, (current) => ({
        ...current,
        revision: current.revision + 1,
      })),
      changeChatDraft(draft, (current) => ({
        ...current,
        revision: current.revision + 1,
      })),
    ]);

    expect((await readChatDraft(USER, draft.id))?.revision).toBe(2);
  });

  it("changes nothing for a draft that is gone", async () => {
    const { changeChatDraft, readChatDraft } = await loadStore();
    const change = vi.fn(() => null);

    expect(
      await changeChatDraft({ userId: USER, id: "chat-draft:none" }, change),
    ).toBeUndefined();
    expect(change).not.toHaveBeenCalled();
    expect(await readChatDraft(USER, "chat-draft:none")).toBeUndefined();
  });
});

describe("closing a chat draft", () => {
  it("deletes one nothing was sent for, from storage and from the published map", async () => {
    const { createChatDraft, closeChatDraft, readChatDraft, useChatDrafts } =
      await loadStore();
    const draft = await createChatDraft(TARGET);

    await closeChatDraft(USER, draft.id);

    expect(useChatDrafts.getState().has(draft.id)).toBe(false);
    expect(await readChatDraft(USER, draft.id)).toBeUndefined();
  });

  it("keeps one whose send was frozen, so a retry still has its request", async () => {
    const { createChatDraft, changeChatDraft, closeChatDraft, readChatDraft } =
      await loadStore();
    const draft = await createChatDraft(TARGET);
    const submission = {
      revision: 0,
      bodyRevision: null,
      files: [],
      request: {
        epicId: draft.epicId,
        hostId: draft.hostId,
        chatId: draft.chatId,
        title: "",
        parentId: null,
      },
    };
    await changeChatDraft(draft, (current) => ({
      ...current,
      submission,
    }));

    await closeChatDraft(USER, draft.id);

    expect((await readChatDraft(USER, draft.id))?.submission).toEqual(
      submission,
    );
  });
});

type Store = typeof import("@/stores/task-bots/chat-draft-store");
type Draft = import("@/stores/task-bots/chat-draft-store").ChatDraft;

const BLOB = new File([new Uint8Array([1, 2, 3])], "notes.txt", {
  type: "text/plain",
});

/** A draft holding a local file, in the state `change` puts it in. */
async function inState(
  store: Store,
  userId: string,
  state: "unsent" | "unconfirmed" | "refused" | "refused-retryable" | "done",
): Promise<Draft> {
  const draft = await store.createChatDraft({ ...TARGET, userId });
  if (state === "unsent") return draft;
  await store.changeChatDraft(draft, (current) => ({
    ...current,
    files: [
      { hash: "h", fileName: "notes.txt", mediaType: "text/plain", file: BLOB },
    ],
    submission: {
      revision: 0,
      bodyRevision: null,
      files: [],
      request: {
        epicId: current.epicId,
        hostId: current.hostId,
        chatId: current.chatId,
        title: "",
        parentId: null,
      },
    },
    destination: state === "done" ? current.chatId : null,
    issue:
      state === "done"
        ? null
        : {
            message: "x",
            retryable: state !== "refused",
            ...(state === "unconfirmed"
              ? {}
              : { code: "local-store-unavailable" }),
          },
  }));
  return draft;
}

describe("closing a chat draft the host refused for good", () => {
  it("deletes it with its local files, from storage and from the published map", async () => {
    const store = await loadStore();
    const draft = await inState(store, USER, "refused");

    await store.closeChatDraft(USER, draft.id);

    expect(store.useChatDrafts.getState().has(draft.id)).toBe(false);
    expect(await store.readChatDraft(USER, draft.id)).toBeUndefined();
  });

  it("keeps one that was refused for a reason a retry may clear", async () => {
    const store = await loadStore();
    const draft = await inState(store, USER, "refused-retryable");

    await store.closeChatDraft(USER, draft.id);

    expect((await store.readChatDraft(USER, draft.id))?.files).toHaveLength(1);
  });
});

describe("sweeping the drafts of closed tabs", () => {
  it("deletes closed drafts that were never sent, were refused for good, or were confirmed clean", async () => {
    const store = await loadStore();
    const drafts = [
      await inState(store, USER, "unsent"),
      await inState(store, USER, "refused"),
      await inState(store, USER, "done"),
    ];

    await store.sweepClosedChatDrafts(USER, new Set());

    for (const draft of drafts)
      expect(await store.readChatDraft(USER, draft.id)).toBeUndefined();
  });

  it("keeps drafts whose tab is open", async () => {
    const store = await loadStore();
    const open = await inState(store, USER, "unsent");
    const openRefused = await inState(store, USER, "refused");
    const closed = await inState(store, USER, "unsent");

    await store.sweepClosedChatDrafts(USER, new Set([open.id, openRefused.id]));

    expect(await store.readChatDraft(USER, open.id)).toBeDefined();
    expect(await store.readChatDraft(USER, openRefused.id)).toBeDefined();
    expect(await store.readChatDraft(USER, closed.id)).toBeUndefined();
  });

  it("keeps closed drafts whose send is unconfirmed or may be retried, files included", async () => {
    const store = await loadStore();
    const unconfirmed = await inState(store, USER, "unconfirmed");
    const retryable = await inState(store, USER, "refused-retryable");

    await store.sweepClosedChatDrafts(USER, new Set());

    for (const draft of [unconfirmed, retryable])
      expect((await store.readChatDraft(USER, draft.id))?.files).toHaveLength(
        1,
      );
  });

  it("touches only the drafts of the account that owns the window", async () => {
    const store = await loadStore();
    const mine = await inState(store, USER, "unsent");
    const theirs = await inState(store, "user-2", "unsent");

    await store.sweepClosedChatDrafts(USER, new Set());

    expect(await store.readChatDraft(USER, mine.id)).toBeUndefined();
    expect(await store.readChatDraft("user-2", theirs.id)).toBeDefined();
  });

  it("keeps drafts opened or marked open while the ownership snapshot is in flight, and deletes pre-existing closed ones", async () => {
    const store = await loadStore();
    const ownership = await import("@/lib/windows/desktop-epic-ownership");
    const { createDesktopWindowsBridgeForTests } =
      await import("@/lib/windows/test-support/desktop-windows-bridge");
    const baseBridge = createDesktopWindowsBridgeForTests(
      { claims: [], releases: [], focusRequests: [], perWindowUpdates: [] },
      { ok: true },
    );
    const snapshotStarted = Promise.withResolvers<void>();
    const snapshotAnswer = Promise.withResolvers<
      Array<{
        readonly tabId: string;
        readonly epicId: string;
        readonly windowId: string;
      }>
    >();
    ownership.setDesktopEpicOwnershipBridge({
      ...baseBridge,
      ownership: {
        ...baseBridge.ownership,
        snapshot: () => {
          snapshotStarted.resolve();
          return snapshotAnswer.promise;
        },
      },
    });
    try {
      const closed = await inState(store, USER, "unsent");
      const markedOpenDuringSweep = await inState(store, USER, "unsent");
      const liveOpenIds = new Set<string>();

      const sweeping = store.sweepClosedChatDrafts(USER, () => liveOpenIds);
      await snapshotStarted.promise;

      const createdDuringSweep = await store.createChatDraft(TARGET);
      liveOpenIds.add(markedOpenDuringSweep.id);

      snapshotAnswer.resolve([]);
      await sweeping;

      expect(store.useChatDrafts.getState().has(closed.id)).toBe(false);
      expect(store.useChatDrafts.getState().has(createdDuringSweep.id)).toBe(
        true,
      );
      expect(store.useChatDrafts.getState().has(markedOpenDuringSweep.id)).toBe(
        true,
      );
      expect(await store.readChatDraft(USER, closed.id)).toBeUndefined();
      expect(await store.readChatDraft(USER, createdDuringSweep.id)).toEqual(
        createdDuringSweep,
      );
      expect(await store.readChatDraft(USER, markedOpenDuringSweep.id)).toEqual(
        markedOpenDuringSweep,
      );
    } finally {
      ownership.setDesktopEpicOwnershipBridge(null);
    }
  });
});

describe("handing a draft's body to the synced composer row", () => {
  const TEXT: JsonContent = {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: "old" }] }],
  };

  async function signedInStore(): Promise<Store> {
    const store = await loadStore();
    const { useAuthStore } = await import("@/stores/auth/auth-store");
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: USER, userName: USER, email: `${USER}@test.dev` },
        { userId: USER, username: USER },
        [],
      );
    return store;
  }

  it("leaves queued custody untouched after sign-out", async () => {
    const store = await signedInStore();
    const draft = await withText(store, false);
    const { useAuthStore } = await import("@/stores/auth/auth-store");
    useAuthStore.getState().setSignedOut();
    const composer = await import("@/stores/composer/composer-draft-store");
    await store.handOverChatDraftBody(draft);
    expect(
      composer.readComposerDraftSnapshot({
        epicId: draft.epicId,
        chatId: draft.chatId,
      }),
    ).toMatchObject({ draftId: null, opening: null });
    expect((await store.readChatDraft(USER, draft.id))?.content).toEqual(TEXT);
  });

  async function withText(store: Store, send: boolean): Promise<Draft> {
    const draft = await store.createChatDraft(TARGET);
    await store.changeChatDraft(draft, (current) => ({
      ...current,
      content: TEXT,
      submission: send
        ? {
            revision: 0,
            bodyRevision: null,
            files: [],
            request: {
              epicId: current.epicId,
              hostId: current.hostId,
              chatId: current.chatId,
              title: "",
              parentId: null,
            },
          }
        : null,
    }));
    return (await store.readChatDraft(USER, draft.id)) ?? draft;
  }

  it("moves a pre-change draft's text into the row once, and seeds its opening", async () => {
    const store = await signedInStore();
    const composer = await import("@/stores/composer/composer-draft-store");
    const draft = await withText(store, false);
    const address = { epicId: draft.epicId, chatId: draft.chatId };

    await store.handOverChatDraftBody(draft);
    await store.handOverChatDraftBody(
      (await store.readChatDraft(USER, draft.id)) ?? draft,
    );

    const row = composer.readComposerDraftSnapshot(address);
    expect(row.content).toEqual(TEXT);
    expect(row.opening).toMatchObject({
      messageId: draft.messageId,
      clientActionId: draft.clientActionId,
    });
    expect((await store.readChatDraft(USER, draft.id))?.content).toEqual({
      type: "doc",
      content: [{ type: "paragraph" }],
    });
  });

  it("keeps the text on a draft with a send in flight", async () => {
    const store = await signedInStore();
    const composer = await import("@/stores/composer/composer-draft-store");
    const draft = await withText(store, true);

    await store.handOverChatDraftBody(draft);

    expect(
      composer.readComposerDraftSnapshot({
        epicId: draft.epicId,
        chatId: draft.chatId,
      }).content.content,
    ).toEqual([{ type: "paragraph" }]);
    expect((await store.readChatDraft(USER, draft.id))?.content).toEqual(TEXT);
  });

  it("leaves no row behind when an empty tab is closed", async () => {
    const store = await signedInStore();
    const composer = await import("@/stores/composer/composer-draft-store");
    const draft = await store.createChatDraft(TARGET);
    await store.handOverChatDraftBody(draft);
    const address = { epicId: draft.epicId, chatId: draft.chatId };
    expect(composer.readComposerDraftSnapshot(address).opening).not.toBeNull();

    await store.closeChatDraft(USER, draft.id);

    expect(composer.readComposerDraftSnapshot(address).opening).toBeNull();
    expect(composer.readComposerDraftSnapshot(address).draftId).toBeNull();
  });

  it("keeps the row of a tab with text when it is closed", async () => {
    const store = await signedInStore();
    const composer = await import("@/stores/composer/composer-draft-store");
    const draft = await store.createChatDraft(TARGET);
    await store.handOverChatDraftBody(draft);
    const address = { epicId: draft.epicId, chatId: draft.chatId };
    composer.useComposerDraftStore.getState().replaceDraft(address, TEXT, null);

    await store.closeChatDraft(USER, draft.id);

    expect(composer.readComposerDraftSnapshot(address).content).toEqual(TEXT);
    expect(composer.readComposerDraftSnapshot(address).opening).not.toBeNull();
  });
});
