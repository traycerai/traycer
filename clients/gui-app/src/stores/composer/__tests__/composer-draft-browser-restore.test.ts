import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import type { ChatDraftRestoreClaim } from "@traycer-clients/shared/landing-send-operations";
import { stampDraftKey } from "@traycer-clients/shared/draft-entry-operations";
import { epic1Chat } from "@/lib/drafts/__tests__/epic-1-chat";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { heldComposerDraftKeyPrefix } from "@/lib/persist/keys";
import { storageKeys } from "@/lib/drafts/interview-draft-legacy";
import { requireAccountStorageLock } from "@/lib/persist/account-storage-lock";
import {
  COMPOSER_KEY,
  hashedImageDoc,
  typed as doc,
} from "@/lib/persist/__tests__/per-account-task-drafts-phone.fixture";
import {
  phoneDraftLifetimeKey,
  phoneDraftRowKey,
} from "@/lib/persist/phone-draft-journal";
import {
  installFakeWebLocks,
  type FakeWebLocks,
} from "@/lib/persist/test-support/fake-web-locks";
import type { DraftState } from "../composer-draft-store";

const OWNER = "account-1";
const CHAT = epic1Chat("chat-1");
const OTHER = epic1Chat("chat-2");
const CLAIM: ChatDraftRestoreClaim = {
  hostId: "host-1",
  accountId: OWNER,
  epicId: CHAT.epicId,
  chatId: CHAT.chatId,
  kind: "message-delivery",
  id: "message-1",
};
const always = () => true;

function textOf(content: DraftState["content"]): string {
  return (content.content ?? [])
    .flatMap((block) => block.content ?? [])
    .flatMap((node) => node.text ?? [])
    .join("|");
}

function rowKey(field: string, address: ChatDraftAddress): string {
  return phoneDraftRowKey(
    COMPOSER_KEY,
    OWNER,
    field,
    stampDraftKey(OWNER, chatDraftKey(address)),
  );
}

let webLocks: FakeWebLocks;
const idle = () => requireAccountStorageLock(() => undefined);

// Model a completed browser sweep before the other Clear steps finish.
function clearBrowser() {
  return requireAccountStorageLock(() => {
    window.localStorage.clear();
    window.localStorage.setItem(phoneDraftLifetimeKey, "after-clear");
  });
}

/**
 * A tab: a fresh module graph over the shared Local Storage and lock, signed
 * in as `owner` before the store hydrates.
 */
async function openTab(owner: string) {
  vi.resetModules();
  const auth = await import("@/stores/auth/auth-store");
  auth.useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: owner, username: owner },
  });
  const mod = await import("../composer-draft-store");
  const commits = await import("@/lib/persist/phone-draft-commits");
  const store = mod.useComposerDraftStore;
  const tab = {
    // Restored prompt first, the draft after it, as the driver merges them.
    merge: vi.fn((content: DraftState["content"]) => {
      const draft = textOf(content);
      return doc(draft === "" ? "prompt" : `prompt|${draft}`);
    }),
    type: (text: string) =>
      store.getState().replaceDraft(CHAT, doc(text), null),
    typeIn: (address: ChatDraftAddress, text: string) =>
      store.getState().replaceDraft(address, doc(text), null),
    consume: () => store.getState().clearDraft(CHAT),
    text: (address: ChatDraftAddress) =>
      textOf(mod.readComposerDraftSnapshot(address).content),
    restore: (claim: ChatDraftRestoreClaim | null, current: () => boolean) =>
      mod.restoreBrowserComposerDraft(CHAT, tab.merge, claim, current),
    typeDoc: (content: DraftState["content"]) =>
      store.getState().replaceDraft(CHAT, content, null),
    snapshot: () => mod.readComposerDraftSnapshot(CHAT),
    complete: (draftId: string) =>
      store.getState().completeSubmittedDraftDelete(draftId),
    draftId: () => mod.readComposerDraftSnapshot(CHAT).draftId,
    fence: (draftId: string, retract: boolean) =>
      store.getState().fenceAndDetachSubmittedDraft(CHAT, draftId, {
        clearAndRetire: { hostId: "host-1", retract },
      }),
    fences: () => mod.pendingSubmittedDraftDeletesForHost("host-1"),
    dirty: () =>
      mod
        .collectComposerDirtyWrites()
        .map(({ draft }) => textOf(draft.content)),
    reread: () => store.persist.rehydrate(),
    seedFence: (draftId: string) =>
      store.setState({
        pendingSubmittedDraftDeletes: {
          [draftId]: { hostId: "host-1", retract: true },
        },
      }),
    fenceIds: () =>
      Object.keys(store.getState().pendingSubmittedDraftDeletes).sort(),
    settled: (draftId: string) => commits.pendingPhoneDraftWrite(draftId),
    seedPrevious: (text: string, claim: string | null) =>
      window.localStorage.setItem(
        COMPOSER_KEY,
        JSON.stringify({
          version: 1,
          state: {
            ...(claim === null ? {} : { ownerlessClaim: claim }),
            drafts: {
              [claim === null
                ? chatDraftKey(CHAT)
                : stampDraftKey(claim, chatDraftKey(CHAT))]: {
                ...mod.EMPTY_COMPOSER_DRAFT,
                content: doc(text),
              },
            },
          },
        }),
      ),
    rehydrate: async () => {
      await store.persist.rehydrate();
      await idle();
    },
  };
  await tab.rehydrate();
  return tab;
}

beforeEach(() => {
  window.localStorage.clear();
  webLocks = installFakeWebLocks();
});
afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
  webLocks.restore();
});

describe("browser composer restore claim", () => {
  it("is not installed again after a restart that consumed it before the acknowledgement", async () => {
    const first = await openTab(OWNER);
    first.type("typed");
    await expect(first.restore(CLAIM, always)).resolves.toBe("restored");
    expect(first.text(CHAT)).toBe("prompt|typed");
    first.consume();
    await idle();

    const reloaded = await openTab(OWNER);
    await expect(reloaded.restore(CLAIM, always)).resolves.toBe(
      "unacknowledged",
    );
    expect(reloaded.merge).not.toHaveBeenCalled();
    expect(reloaded.text(CHAT)).toBe("");
  });

  it("is left unclaimed by a failed save or a refusal, so a retry restores", async () => {
    const tab = await openTab(OWNER);
    // The claim is accepted only once its pending row is durable.
    const claimRow = phoneDraftRowKey(COMPOSER_KEY, OWNER, "pending", "active");
    const writeLocal = window.localStorage.setItem.bind(window.localStorage);
    const writeSession = window.sessionStorage.setItem.bind(
      window.sessionStorage,
    );
    const refusing = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, key: string, value: string) {
        if (key === claimRow)
          throw new DOMException("full", "QuotaExceededError");
        (this === window.sessionStorage ? writeSession : writeLocal)(
          key,
          value,
        );
      });
    await expect(tab.restore(CLAIM, always)).resolves.toBe("refused");
    expect(refusing).toHaveBeenCalledWith(claimRow, expect.any(String));
    refusing.mockRestore();
    const flips = [true, false];
    await expect(tab.restore(null, always)).resolves.toBe("refused");
    await expect(tab.restore(CLAIM, () => false)).resolves.toBe("refused");
    await expect(
      tab.restore(CLAIM, () => flips.shift() ?? false),
    ).resolves.toBe("refused");
    expect(tab.text(CHAT)).toBe("");
    await expect((await openTab(OWNER)).restore(CLAIM, always)).resolves.toBe(
      "restored",
    );
  });

  it("repeats only for the identical claim, refuses another account, and leaves other rows and owners alone", async () => {
    const tab = await openTab(OWNER);
    const sibling = await openTab(OWNER);
    sibling.type("newer");
    tab.typeIn(OTHER, "other chat");
    await expect(tab.restore(CLAIM, always)).resolves.toBe("restored");

    const reloaded = await openTab(OWNER);
    expect(reloaded.text(CHAT)).toBe("prompt|newer");
    await expect(
      reloaded.restore({ ...CLAIM, id: "message-2" }, always),
    ).resolves.toBe("restored");
    await expect(
      reloaded.restore({ ...CLAIM, accountId: "account-2" }, always),
    ).resolves.toBe("refused");
    await expect(reloaded.restore(CLAIM, always)).resolves.toBe(
      "unacknowledged",
    );
    expect(reloaded.text(OTHER)).toBe("other chat");

    const second = await openTab("account-2");
    await expect(
      second.restore({ ...CLAIM, accountId: "account-2" }, always),
    ).resolves.toBe("restored");
    await expect((await openTab(OWNER)).restore(CLAIM, always)).resolves.toBe(
      "unacknowledged",
    );
  });
});

describe("browser composer writes under the lock", () => {
  it("keeps held words across reload when a queued phone draft write hits quota", async () => {
    const tab = await openTab(OWNER);
    const held = await import("../held-composer-draft");
    held.holdComposerDraft(
      CHAT,
      { content: doc("waiting"), selection: null },
      tab.snapshot().content,
    );
    const release = webLocks.holdGrants();
    const pending = phoneDraftRowKey(COMPOSER_KEY, OWNER, "pending", "active");
    const write = localStorage.setItem.bind(localStorage);
    const refuse = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation((key, value) => {
        if (key === pending)
          throw new DOMException("full", "QuotaExceededError");
        write(key, value);
      });
    try {
      expect(held.storeHeldComposerDraft(CHAT, "host-1")).toBe(true);
      const id = tab.draftId();
      if (id === null) throw new Error("missing handoff id");
      const saving = tab.settled(id);
      release();
      await expect(saving).resolves.toBe(false);
    } finally {
      release();
      refuse.mockRestore();
    }
    const next = await openTab(OWNER);
    expect(next.text(CHAT)).toBe("");
    const reloaded = await import("../held-composer-draft");
    expect(reloaded.openHeldComposerDraft(CHAT)?.content).toEqual(
      doc("waiting"),
    );
  });

  it("retires a queued join without erasing a newer held edit in the same window", async () => {
    const tab = await openTab(OWNER);
    const held = await import("../held-composer-draft");
    const empty = tab.snapshot().content;
    held.holdComposerDraft(
      CHAT,
      { content: doc("first"), selection: null },
      empty,
    );
    tab.type("elsewhere");
    await idle();
    const release = webLocks.holdGrants();
    try {
      expect(held.storeHeldComposerDraft(CHAT, "host-1")).toBe(false);
      held.holdComposerDraft(
        CHAT,
        { content: doc("second"), selection: null },
        tab.snapshot().content,
      );
    } finally {
      release();
    }
    await idle();
    const next = await openTab(OWNER);
    expect(next.text(CHAT)).toBe("elsewhere|first");
    const fresh = await import("../held-composer-draft");
    expect(fresh.openHeldComposerDraft(CHAT)?.content).toEqual(doc("second"));
  });

  it.each(["original", "reload"])(
    "counts each surviving source once after partial cleanup (%s)",
    async (reader) => {
      const tab = await openTab(OWNER);
      const original = await import("../held-composer-draft");
      const empty = tab.snapshot().content;
      original.holdComposerDraft(
        CHAT,
        { content: doc("first"), selection: null },
        empty,
      );
      const prefix = heldComposerDraftKeyPrefix(OWNER, CHAT);
      const source = storageKeys(localStorage).find((key) =>
        key.startsWith(prefix),
      );
      if (!source) throw new Error("missing held text");
      await openTab(OWNER);
      const second = await import("../held-composer-draft");
      second.holdComposerDraft(
        CHAT,
        { content: doc("second"), selection: null },
        empty,
      );
      await openTab(OWNER);
      const joined = await import("../held-composer-draft");
      const remove = localStorage.removeItem.bind(localStorage);
      const refuse = vi
        .spyOn(Storage.prototype, "removeItem")
        .mockImplementation((key) => {
          if (key === source)
            throw new DOMException("unavailable", "InvalidStateError");
          remove(key);
        });
      try {
        const merged = joined.openHeldComposerDraft(CHAT);
        if (!merged) throw new Error("expected both texts");
        expect(textOf(merged.content)).toBe("first|second");
        if (reader === "original") {
          expect(original.openHeldComposerDraft(CHAT)?.content).toEqual(
            merged.content,
          );
          return;
        }
        joined.storeHeldComposerDraft(CHAT, "host-1");
        await idle();
      } finally {
        refuse.mockRestore();
      }
      const next = await openTab(OWNER);
      expect(next.text(CHAT)).toBe("first|second");
      const fresh = await import("../held-composer-draft");
      expect(original.hasHeldComposerWriting(CHAT)).toBe(false);
      expect(fresh.openHeldComposerDraft(CHAT)).toBeNull();
    },
  );

  it("shows the winner and recovers the stale tab's text once after retirement", async () => {
    const stale = await openTab(OWNER);
    const winner = await openTab(OWNER);
    winner.type("winner");
    await idle();
    const allow = webLocks.refuseRequests();
    stale.type("stale");
    const staleId = stale.draftId();
    if (staleId === null) throw new Error("expected a draft id");
    await expect(stale.settled(staleId)).resolves.toBe(false);
    expect(stale.text(CHAT)).toBe("stale");
    await expect(stale.restore(CLAIM, always)).resolves.toBe("refused");
    expect(stale.merge).not.toHaveBeenCalled();
    allow();
    stale.typeIn(OTHER, "unrelated");
    await idle();

    const reloaded = await openTab(OWNER);
    expect([reloaded.text(CHAT), reloaded.text(OTHER)]).toEqual([
      "winner",
      "unrelated",
    ]);
    const conflict = rowKey("conflict", CHAT);
    expect(window.localStorage.getItem(conflict)).toContain("stale");
    expect(stale.text(CHAT)).toBe("winner");
    expect(stale.dirty()).not.toContain("stale");
    await stale.rehydrate();
    expect(stale.text(CHAT)).toBe("winner");
    expect(stale.dirty()).not.toContain("stale");

    expect((await openTab(OWNER)).text(CHAT)).toBe("winner");
    const winnerId = winner.draftId();
    if (winnerId === null) throw new Error("expected a draft id");
    winner.fence(winnerId, false);
    await expect(winner.settled(winnerId)).resolves.toBe(true);
    winner.complete(winnerId);
    await idle();
    const recovered = await openTab(OWNER);
    expect(recovered.text(CHAT)).toBe("stale");
    const recoveredId = recovered.draftId();
    expect(recoveredId).not.toBeNull();
    expect(recoveredId).not.toBe(winnerId);
    await recovered.rehydrate();
    expect(recovered.text(CHAT)).toBe("stale");
    expect(recovered.draftId()).toBe(recoveredId);
    expect(window.localStorage.getItem(conflict)).toBeNull();
  });

  it("offers an ordinary edit after the document queue saves it without Web Locks", async () => {
    const tab = await openTab(OWNER);
    webLocks.remove();
    await expect(tab.restore(CLAIM, always)).resolves.toBe("refused");
    expect(tab.text(CHAT)).toBe("");
    tab.type("saved words");
    await idle();

    expect(tab.dirty()).toContain("saved words");
    expect(window.localStorage.getItem(rowKey("drafts", CHAT))).toContain(
      "saved words",
    );
  });

  it("retires only the submitted identity when a sibling saved a newer draft with an image", async () => {
    const sender = await openTab(OWNER);
    sender.type("sent text");
    await idle();
    const submitted = sender.draftId();
    if (submitted === null) throw new Error("expected a draft id");
    const sibling = await openTab(OWNER);
    const edited = hashedImageDoc("winner's text", "paste", "ab".repeat(32));
    sibling.typeDoc(edited);
    await idle();
    expect(sibling.draftId()).toBe(submitted);

    const release = webLocks.holdGrants();
    sender.fence(submitted, false);
    const committed = sender.settled(submitted);
    expect(sender.fences()).toEqual([]);
    release();
    await expect(committed).resolves.toBe(true);
    expect(sender.fences()).toEqual([{ draftId: submitted, retract: false }]);

    const reloaded = await openTab(OWNER);
    const fresh = reloaded.draftId();
    expect(fresh).not.toBeNull();
    expect(fresh).not.toBe(submitted);
    expect(reloaded.snapshot().content).toEqual(edited);
    expect(reloaded.fenceIds()).toEqual([submitted]);
    reloaded.complete(submitted);
    await idle();
    reloaded.complete(submitted);
    await idle();
    expect(reloaded.fences()).toEqual([]);
    expect(reloaded.draftId()).toBe(fresh);
    expect(reloaded.dirty()).toContain("winner's text");

    const next = await openTab(OWNER);
    expect(next.fenceIds()).toEqual([]);
    expect(next.draftId()).toBe(fresh);
    expect(next.snapshot().content).toEqual(edited);
  });

  it("persists the later of two edits queued behind a sibling and keeps typing made while a restore waits", async () => {
    const tab = await openTab(OWNER);
    const release = webLocks.holdGrants();
    tab.type("first");
    tab.type("second");
    release();
    await idle();
    expect((await openTab(OWNER)).text(CHAT)).toBe("second");

    const releaseQueued = webLocks.holdGrants();
    const restoring = tab.restore(CLAIM, always);
    tab.type("typed while waiting");
    releaseQueued();
    await expect(restoring).resolves.toBe("restored");
    expect((await openTab(OWNER)).text(CHAT)).toBe(
      "prompt|typed while waiting",
    );
  });
});

describe("browser composer record cutover", () => {
  it.each([
    { shape: "unstamped", claim: null },
    { shape: "already claimed", claim: OWNER },
  ])(
    "protects the $shape legacy record when another account opens first after an old tab overwrites it",
    async ({ claim }) => {
      const tab = await openTab(OWNER);
      tab.seedPrevious("from before", claim);
      const previous = window.localStorage.getItem(COMPOSER_KEY);
      const release = webLocks.holdGrants();
      const claiming = tab.rehydrate();
      expect(window.localStorage.getItem(rowKey("drafts", CHAT))).toBeNull();
      expect(window.localStorage.getItem(COMPOSER_KEY)).toBe(previous);
      release();
      await claiming;
      const claimed: unknown = JSON.parse(
        window.localStorage.getItem(COMPOSER_KEY) ?? "null",
      );
      expect(claimed).toMatchObject({
        state: {
          ownerlessClaim: OWNER,
          drafts: {
            [stampDraftKey(OWNER, chatDraftKey(CHAT))]: {
              content: doc("from before"),
            },
          },
        },
      });
      expect(JSON.stringify(claimed)).toContain("from before");

      expect(window.localStorage.getItem(rowKey("drafts", CHAT))).toContain(
        "from before",
      );
      tab.typeIn(OTHER, "new");
      await idle();
      expect(window.localStorage.getItem(rowKey("drafts", OTHER))).toContain(
        "new",
      );
      tab.seedPrevious("old tab", null);
      const otherOwner = await openTab("account-2");
      expect([otherOwner.text(CHAT), otherOwner.text(OTHER)]).toEqual(["", ""]);
      expect(otherOwner.dirty()).not.toContain("old tab");
      const reloaded = await openTab(OWNER);
      expect([reloaded.text(CHAT), reloaded.text(OTHER)]).toEqual([
        "from before",
        "new",
      ]);
    },
  );

  it("stays cleared after Clear, even against a stale tab that still holds the old row", async () => {
    const stale = await openTab(OWNER);
    stale.seedPrevious("from before", null);
    await stale.rehydrate();
    expect(stale.text(CHAT)).toBe("from before");

    // Clear queues ahead of the restore behind a held lock.
    const release = webLocks.holdGrants();
    const cleared = clearBrowser();
    const restoring = stale.restore(CLAIM, always);
    release();
    await cleared;
    await expect(restoring).resolves.toBe("refused");
    await idle();
    expect((await openTab(OWNER)).text(CHAT)).toBe("");
  });

  it("persists fresh typing without a reload after Clear's browser step succeeded and a later step failed, and resurrects no stale row", async () => {
    const tab = await openTab(OWNER);
    tab.typeIn(OTHER, "stale other");
    tab.type("stale");
    await idle();

    await clearBrowser();
    tab.type("fresh");
    await idle();

    const reloaded = await openTab(OWNER);
    expect([reloaded.text(CHAT), reloaded.text(OTHER)]).toEqual(["fresh", ""]);
  });

  it("keeps a retract recorded under a held lock through a rehydrate, offers it only after the locked commit, and keeps stored fences", async () => {
    const tab = await openTab(OWNER);
    tab.type("recorded text");
    const recorded = tab.draftId();
    if (recorded === null) throw new Error("expected a draft id");
    await idle();
    tab.seedFence("stored");
    await idle();

    const release = webLocks.holdGrants();
    tab.fence(recorded, true);
    const committed = tab.settled(recorded);
    await tab.reread();
    expect(tab.fenceIds()).toEqual([recorded, "stored"].sort());
    expect(tab.fences().map(({ draftId }) => draftId)).toEqual(["stored"]);

    release();
    await expect(committed).resolves.toBe(true);
    expect(
      tab
        .fences()
        .map(({ draftId }) => draftId)
        .sort(),
    ).toEqual([recorded, "stored"].sort());
    expect((await openTab(OWNER)).fenceIds()).toEqual(
      [recorded, "stored"].sort(),
    );
  });
});
