import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import type { ChatDraftRestoreClaim } from "@traycer-clients/shared/landing-send-operations";
import { epic1Chat } from "@/lib/drafts/__tests__/epic-1-chat";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import type { DraftState } from "../composer-draft-store";
import {
  installComposerWebLocks,
  removeComposerWebLocks,
  type ComposerWebLocks,
} from "./composer-web-locks-fixture";

const NEW_KEY = "traycer-composer:v1";
const PREVIOUS_KEY = "traycer-gui-app:composer-drafts-by-task";
const CHAT = epic1Chat("chat-1");
const OTHER = epic1Chat("chat-2");
const CLAIM: ChatDraftRestoreClaim = {
  hostId: "host-1",
  accountId: "account-1",
  epicId: CHAT.epicId,
  chatId: CHAT.chatId,
  kind: "message-delivery",
  id: "message-1",
};
const always = () => true;

function doc(text: string): DraftState["content"] {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function textOf(content: DraftState["content"]): string {
  return (content.content ?? [])
    .flatMap((block) => block.content ?? [])
    .map((node) => node.text ?? "")
    .join("|");
}

let locks: ComposerWebLocks;

/** A tab: a fresh module graph over the shared Local Storage and lock. */
async function openTab() {
  vi.resetModules();
  const mod = await import("../composer-draft-store");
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
    draftId: () => mod.readComposerDraftSnapshot(CHAT).draftId,
    fence: (draftId: string) =>
      store.getState().fenceAndDetachSubmittedDraft(CHAT, draftId, "host-1"),
    fences: () => mod.pendingSubmittedDraftDeletesForHost("host-1"),
    dirty: () =>
      mod
        .collectComposerDirtyWrites()
        .map(({ draft }) => textOf(draft.content)),
    clear: () => store.persist.clearStorage(),
    // Clear's own browser step; a later step of Clear may still fail.
    clearBrowser: () =>
      import("../browser-composer-storage").then((m) =>
        m.clearBrowserComposer(),
      ),
    reread: () => store.persist.rehydrate(),
    seedFence: (draftId: string) =>
      store.setState({
        pendingSubmittedDraftDeletes: {
          [draftId]: { hostId: "host-1", retract: true },
        },
      }),
    record: (draftId: string) =>
      store.getState().recordPendingSubmittedDraftRetract(draftId, "host-1"),
    fenceIds: () =>
      Object.keys(store.getState().pendingSubmittedDraftDeletes).sort(),
    seedPrevious: (text: string) =>
      window.localStorage.setItem(
        PREVIOUS_KEY,
        JSON.stringify({
          version: 1,
          state: {
            drafts: {
              [chatDraftKey(CHAT)]: {
                ...mod.EMPTY_COMPOSER_DRAFT,
                content: doc(text),
              },
            },
          },
        }),
      ),
    rehydrate: async () => {
      await store.persist.rehydrate();
      await locks.idle();
    },
  };
  await tab.rehydrate();
  return tab;
}

beforeEach(() => {
  window.localStorage.clear();
  locks = installComposerWebLocks();
});
afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
  removeComposerWebLocks();
});

describe("browser composer restore claim", () => {
  it("is not installed again after a restart that consumed it before the acknowledgement", async () => {
    const first = await openTab();
    first.type("typed");
    await expect(first.restore(CLAIM, always)).resolves.toBe("restored");
    expect(first.text(CHAT)).toBe("prompt|typed");
    first.consume();
    await locks.idle();

    const reloaded = await openTab();
    await expect(reloaded.restore(CLAIM, always)).resolves.toBe(
      "unacknowledged",
    );
    expect(reloaded.merge).not.toHaveBeenCalled();
    expect(reloaded.text(CHAT)).toBe("");
  });

  it("is left unclaimed by a failed save or a refusal, so a retry restores", async () => {
    const tab = await openTab();
    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new DOMException("full", "QuotaExceededError");
      });
    await expect(tab.restore(CLAIM, always)).resolves.toBe("refused");
    setItem.mockRestore();
    const flips = [true, false];
    await expect(tab.restore(null, always)).resolves.toBe("refused");
    await expect(tab.restore(CLAIM, () => false)).resolves.toBe("refused");
    await expect(
      tab.restore(CLAIM, () => flips.shift() ?? false),
    ).resolves.toBe("refused");
    removeComposerWebLocks();
    await expect(tab.restore(CLAIM, always)).resolves.toBe("refused");
    locks = installComposerWebLocks();

    expect(tab.text(CHAT)).toBe("");
    await expect((await openTab()).restore(CLAIM, always)).resolves.toBe(
      "restored",
    );
  });

  it("repeats only for the identical claim and leaves other rows alone", async () => {
    const tab = await openTab();
    const sibling = await openTab();
    sibling.type("newer");
    tab.typeIn(OTHER, "other chat");
    await tab.restore(CLAIM, always);

    const reloaded = await openTab();
    expect(reloaded.text(CHAT)).toBe("prompt|newer");
    for (const other of [{ id: "message-2" }, { accountId: "account-2" }]) {
      await expect(
        reloaded.restore({ ...CLAIM, ...other }, always),
      ).resolves.toBe("restored");
    }
    await expect(reloaded.restore(CLAIM, always)).resolves.toBe(
      "unacknowledged",
    );
    expect(reloaded.text(OTHER)).toBe("other chat");
  });
});

describe("browser composer writes under the lock", () => {
  it("keeps the winner on disk against a stale tab's typing and refuses its restore", async () => {
    const stale = await openTab();
    const winner = await openTab();
    winner.type("winner");
    await locks.idle();
    stale.type("stale");
    stale.typeIn(OTHER, "unrelated");
    await locks.idle();

    const reloaded = await openTab();
    expect([reloaded.text(CHAT), reloaded.text(OTHER)]).toEqual([
      "winner",
      "unrelated",
    ]);
    expect(stale.text(CHAT)).toBe("stale");
    await expect(stale.restore(CLAIM, always)).resolves.toBe("refused");
    expect(stale.merge).not.toHaveBeenCalled();
    expect(stale.dirty()).not.toContain("stale");
    await stale.rehydrate();
    expect(stale.text(CHAT)).toBe("stale");
    expect(stale.dirty()).not.toContain("stale");
    expect((await openTab()).text(CHAT)).toBe("winner");
  });

  it("never offers an ordinary edit to the mirror when there is no lock to save it under", async () => {
    const tab = await openTab();
    removeComposerWebLocks();
    tab.type("unsaved words");

    expect(tab.dirty()).not.toContain("unsaved words");
  });

  it("records no fence for a submit whose slot another tab changed first, and a retry stays a no-op", async () => {
    const loser = await openTab();
    loser.type("sent text");
    await locks.idle();
    const submitted = loser.draftId();
    const winner = await openTab();
    winner.type("winner's text");
    await locks.idle();

    if (submitted === null) throw new Error("expected a draft id");
    loser.fence(submitted);
    await locks.idle();
    loser.fence(submitted);
    await locks.idle();

    expect(loser.fences()).toEqual([]);
    const reloaded = await openTab();
    expect(reloaded.fences()).toEqual([]);
    expect(reloaded.text(CHAT)).toBe("winner's text");
  });

  it("persists the later of two edits queued behind a sibling and keeps typing made while a restore waits", async () => {
    const tab = await openTab();
    const sibling = locks.hold();
    tab.type("first");
    tab.type("second");
    sibling.release();
    await locks.idle();
    expect((await openTab()).text(CHAT)).toBe("second");

    const queued = locks.hold();
    const restoring = tab.restore(CLAIM, always);
    tab.type("typed while waiting");
    queued.release();
    await expect(restoring).resolves.toBe("restored");
    expect((await openTab()).text(CHAT)).toBe("prompt|typed while waiting");
  });
});

describe("browser composer record cutover", () => {
  it("imports the previous record once under the lock and ignores older tabs afterwards", async () => {
    const tab = await openTab();
    tab.seedPrevious("from before");
    const previous = window.localStorage.getItem(PREVIOUS_KEY);
    window.localStorage.removeItem(NEW_KEY);
    const sibling = locks.hold();
    const importing = tab.rehydrate();
    expect(window.localStorage.getItem(NEW_KEY)).toBeNull();
    sibling.release();
    await importing;
    expect(window.localStorage.getItem(PREVIOUS_KEY)).toBe(previous);

    tab.typeIn(OTHER, "new");
    await locks.idle();
    tab.seedPrevious("old tab");
    const reloaded = await openTab();
    expect([reloaded.text(CHAT), reloaded.text(OTHER)]).toEqual([
      "from before",
      "new",
    ]);
  });

  it("stays cleared after Clear, even against a stale tab that still holds the old row", async () => {
    const stale = await openTab();
    stale.seedPrevious("from before");
    window.localStorage.removeItem(NEW_KEY);
    await stale.rehydrate();
    const clearing = await openTab();
    clearing.clear();
    await locks.idle();

    await expect(stale.restore(CLAIM, always)).resolves.toBe("refused");
    await locks.idle();
    expect((await openTab()).text(CHAT)).toBe("");
  });

  it("persists fresh typing without a reload after Clear's browser step succeeded and a later step failed, and resurrects no stale row", async () => {
    const tab = await openTab();
    tab.typeIn(OTHER, "stale other");
    tab.type("stale");
    await locks.idle();

    await tab.clearBrowser();
    tab.type("fresh");
    await locks.idle();

    const reloaded = await openTab();
    expect([reloaded.text(CHAT), reloaded.text(OTHER)]).toEqual(["fresh", ""]);
  });

  it("keeps a retract recorded under a held lock through a rehydrate, offers it only after the locked commit, and keeps stored fences", async () => {
    const tab = await openTab();
    tab.seedFence("stored");
    await locks.idle();

    const storage = await import("../browser-composer-storage");
    const sibling = locks.hold();
    tab.record("recorded");
    const committed = storage.browserComposerSave;
    await tab.reread();
    expect(tab.fenceIds()).toEqual(["recorded", "stored"]);
    expect(tab.fences().map(({ draftId }) => draftId)).toEqual(["stored"]);

    sibling.release();
    await expect(committed).resolves.toBe(true);
    expect(
      tab
        .fences()
        .map(({ draftId }) => draftId)
        .sort(),
    ).toEqual(["recorded", "stored"]);
    expect((await openTab()).fenceIds()).toEqual(["recorded", "stored"]);
  });
});
