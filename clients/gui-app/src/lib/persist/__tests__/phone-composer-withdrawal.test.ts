import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import { describe, expect, it, onTestFinished as afterCase, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatDraftRestoreClaim } from "@traycer-clients/shared/landing-send-operations";
import {
  phoneDraftLifetimeKey,
  phoneDraftRowKey,
} from "@/lib/persist/phone-draft-journal";
import { recordMapStorageKey } from "@/lib/persist/keys";
import {
  installPhoneDraftFixture,
  ACCT_A,
  ACCT_B,
  EMAIL_A,
  EMAIL_B,
  ADDRESS,
  CHAT_KEY,
  COMPOSER_KEY,
  typed,
  stampedKey,
  loadPhoneModules,
  signInVerified,
  makeAnnotation,
  cardIdsAt,
  snapshotStorage,
  saved,
} from "./per-account-task-drafts-phone.fixture";

const PROMPT = "recovered prompt";
const CLAIM: ChatDraftRestoreClaim = {
  accountId: ACCT_A,
  hostId: "host-1",
  epicId: ADDRESS.epicId,
  chatId: ADDRESS.chatId,
  kind: "message-delivery",
  id: "message-1",
};

/** The withdrawn prompt first, whatever was already in the composer after it. */
function promptFirst(prior: JsonContent): JsonContent {
  return {
    type: "doc",
    content: [...(typed(PROMPT).content ?? []), ...(prior.content ?? [])],
  };
}

function paragraphs(content: JsonContent): string[] {
  return (content.content ?? []).map(
    (block) => block.content?.map((node) => node.text ?? "").join("") ?? "",
  );
}

describe("a withdrawn prompt restored into the phone composer", () => {
  installPhoneDraftFixture();

  const canonical = phoneDraftRowKey(
    COMPOSER_KEY,
    ACCT_A,
    "drafts",
    stampedKey(ACCT_A, CHAT_KEY),
  );
  const pointer = recordMapStorageKey(
    recordMapStorageKey(COMPOSER_KEY, ACCT_A),
    JSON.stringify(["pending", "active"]),
  );

  /** Refuses matching `localStorage` writes until the returned allow call. */
  function denyLocalWrites(
    match: (key: string, value: string) => boolean,
  ): () => void {
    const local = localStorage.setItem.bind(localStorage);
    const session = sessionStorage.setItem.bind(sessionStorage);
    const spy = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, key, value) {
        if (this === localStorage && match(key, value))
          throw new DOMException("quota", "QuotaExceededError");
        (this === localStorage ? local : session)(key, value);
      });
    afterCase(() => {
      spy.mockRestore();
    });
    return () => {
      spy.mockRestore();
    };
  }

  /** A tab whose last edit was accepted into the journal but never applied. */
  async function interruptedTab() {
    const locks = installFakeWebLocks();
    afterCase(locks.restore);
    const tab = await loadPhoneModules();
    signInVerified(tab.useAuthStore, ACCT_A, EMAIL_A);
    const editor = tab.composerMod.useComposerDraftStore.getState();
    editor.setSnapshot(ADDRESS, typed("old text"), null);
    await saved();
    const id = tab.composerMod.readComposerDraftSnapshot(ADDRESS).draftId;
    if (id === null) throw new Error("Missing interrupted draft");
    const allow = denyLocalWrites((key) => key === canonical);
    editor.setSnapshot(ADDRESS, typed("journaled text"), { from: 6, to: 6 });
    await saved();
    allow();
    expect(localStorage.getItem(pointer)).toContain("journaled text");
    return { stale: tab, id, locks };
  }

  async function otherTab() {
    const tab = await loadPhoneModules();
    signInVerified(tab.useAuthStore, ACCT_A, EMAIL_A);
    const current = () =>
      tab.useAuthStore.getState().contextMetadata?.userId === ACCT_A;
    return {
      tab,
      restore: () =>
        tab.composerMod.restoreBrowserComposerDraft(
          ADDRESS,
          promptFirst,
          CLAIM,
          current,
        ),
    };
  }

  async function withCanvasDraft() {
    const locks = installFakeWebLocks();
    afterCase(locks.restore);
    const { tab, restore } = await otherTab();
    const editor = tab.composerMod.useComposerDraftStore.getState();
    editor.setSnapshot(ADDRESS, typed("original text"), null);
    editor.addBrowserAnnotation(ADDRESS, makeAnnotation("cafe11", "note"));
    await saved();
    const priorId = tab.composerMod.readComposerDraftSnapshot(ADDRESS).draftId;
    if (priorId === null) throw new Error("Missing original draft");
    return { tab, restore, priorId };
  }

  it("completes a withdrawal whose draft row write was refused once when another module reads cold, carrying the canvas card, and a retry after consumption installs nothing", async () => {
    const { restore, priorId } = await withCanvasDraft();
    const allow = denyLocalWrites((key) => key === canonical);
    // The withdrawal itself is accepted into the pending journal; the row is not.
    await expect(restore()).resolves.toBe("refused");
    await saved();
    allow();
    expect(localStorage.getItem(pointer)).toContain(PROMPT);

    const cold = await loadPhoneModules();
    signInVerified(cold.useAuthStore, ACCT_A, EMAIL_A);
    await cold.composerMod.useComposerDraftStore.persist.rehydrate();
    await saved();

    const row = cold.composerMod.readComposerDraftSnapshot(ADDRESS);
    expect(paragraphs(row.content)).toEqual([PROMPT, "original text"]);
    expect(
      cardIdsAt(cold.composerMod.useComposerDraftStore.getState().drafts),
    ).toEqual(["cafe11"]);
    // The fresh visible row points at the draft it replaced, not at itself.
    expect(row.supersedes).toBe(priorId);
    expect(row.draftId).not.toBe(priorId);
    expect(
      Object.keys(cold.composerMod.useComposerDraftStore.getState().drafts),
    ).toEqual([CHAT_KEY]);
    expect(localStorage.getItem(pointer)).toBeNull();
    expect(
      cold.composerMod
        .collectComposerDirtyWrites()
        .map(({ address }) => address),
    ).toEqual([ADDRESS]);
    expect(
      JSON.stringify(cold.composerMod.useComposerDraftStore.getState().drafts),
    ).not.toContain(CLAIM.id);

    cold.composerMod.useComposerDraftStore.getState().clearDraft(ADDRESS);
    await saved();
    await expect(
      cold.composerMod.restoreBrowserComposerDraft(
        ADDRESS,
        promptFirst,
        CLAIM,
        () => true,
      ),
    ).resolves.toBe("unacknowledged");
    expect(
      paragraphs(cold.composerMod.readComposerDraftSnapshot(ADDRESS).content),
    ).not.toContain(PROMPT);
  });

  it("keeps the original row and its private canvas card when the journal append is refused twice, then restores once", async () => {
    const { tab, restore } = await withCanvasDraft();
    const before = snapshotStorage(sessionStorage);
    const allow = denyLocalWrites((key) => key === pointer);

    await expect(restore()).resolves.toBe("refused");
    await expect(restore()).resolves.toBe("refused");
    await saved();

    expect(snapshotStorage(sessionStorage)).toEqual(before);
    expect(
      paragraphs(tab.composerMod.readComposerDraftSnapshot(ADDRESS).content),
    ).toEqual(["original text"]);
    expect(
      cardIdsAt(tab.composerMod.useComposerDraftStore.getState().drafts),
    ).toEqual(["cafe11"]);

    allow();
    await expect(restore()).resolves.toBe("restored");
    await saved();
    expect(
      paragraphs(tab.composerMod.readComposerDraftSnapshot(ADDRESS).content),
    ).toEqual([PROMPT, "original text"]);
    expect(
      cardIdsAt(tab.composerMod.useComposerDraftStore.getState().drafts),
    ).toEqual(["cafe11"]);
    expect(
      Object.keys(tab.composerMod.useComposerDraftStore.getState().drafts),
    ).toEqual([CHAT_KEY]);
  });

  it("projects the saved row once on retry when only the receipt failed", async () => {
    const { tab, restore } = await withCanvasDraft();
    const allow = denyLocalWrites(
      (key, value) =>
        key !== canonical && key !== pointer && value.includes(CLAIM.id),
    );
    await expect(restore()).resolves.toBe("refused");
    await saved();
    allow();
    await expect(restore()).resolves.toBe("unacknowledged");
    expect(
      paragraphs(tab.composerMod.readComposerDraftSnapshot(ADDRESS).content),
    ).toEqual([PROMPT, "original text"]);
  });

  it("keeps the recovered prompt, under a fresh visible identity, when a stale tab types into the same draft id afterwards", async () => {
    const { stale, id } = await interruptedTab();
    const { restore } = await otherTab();
    await expect(restore()).resolves.toBe("restored");
    await saved();

    stale.composerMod.useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, typed("stale late typing"), { from: 4, to: 4 });
    await saved();

    const stored = localStorage.getItem(canonical);
    expect(stored).toContain(PROMPT);
    const row = (await otherTab()).tab.composerMod.readComposerDraftSnapshot(
      ADDRESS,
    );
    expect(row.draftId).not.toBe(id);
    expect(row.supersedes).toBe(id);
  });

  it.each(["an account switch", "a Clear"])(
    "writes nothing for a restore that waited on the grant across %s",
    async (change) => {
      const locks = installFakeWebLocks();
      afterCase(locks.restore);
      const { tab, restore } = await otherTab();
      const release = locks.holdGrants();

      const restoring = restore();
      if (change === "a Clear")
        localStorage.setItem(phoneDraftLifetimeKey, crypto.randomUUID());
      else signInVerified(tab.useAuthStore, ACCT_B, EMAIL_B);
      release();

      await expect(restoring).resolves.toBe("refused");
      await saved();
      expect(JSON.stringify(snapshotStorage(localStorage))).not.toContain(
        PROMPT,
      );
    },
  );
});
