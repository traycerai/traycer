import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import { describe, expect, it, onTestFinished as afterCase, vi } from "vitest";
import { recordMapStorageKey } from "@/lib/persist/keys";
import {
  installPhoneDraftFixture,
  COMPOSER_KEY,
  ACCT_A,
  EMAIL_A,
  ADDRESS,
  CHAT_KEY,
  typed,
  stampedKey,
  loadPhoneModules,
  signInVerified,
  refuseSecondAppend,
  clickSaveRetry,
  saved,
} from "./per-account-task-drafts-phone.fixture";

describe("per-account task drafts (phone / localStorage path)", () => {
  installPhoneDraftFixture();

  function interceptRecoveryRead(
    mode: string,
    canonical: string,
    pointer: string,
  ) {
    let blockRead = mode === "refresh unreadable";
    if (blockRead) {
      const local = localStorage.getItem.bind(localStorage);
      const session = sessionStorage.getItem.bind(sessionStorage);
      const read = vi
        .spyOn(Storage.prototype, "getItem")
        .mockImplementation(function (this: Storage, key) {
          if (
            blockRead &&
            this === localStorage &&
            key === canonical &&
            local(pointer) === null
          )
            throw new Error("unreadable projection");
          return (this === localStorage ? local : session)(key);
        });
      afterCase(() => {
        read.mockRestore();
      });
    }
    return () => {
      blockRead = false;
    };
  }

  it.each([
    "caret",
    "other chat",
    "dispatch",
    "refused follower",
    "refresh throws",
    "refresh then type",
    "refresh unreadable",
  ])(
    "preserves an interrupted journal on cold replay with %s",
    async (mode) => {
      const locks = installFakeWebLocks();
      afterCase(locks.restore);
      const old = await loadPhoneModules();
      signInVerified(old.useAuthStore, ACCT_A, EMAIL_A);
      const editor = old.composerMod.useComposerDraftStore.getState();
      const other = { ...ADDRESS, chatId: "second-chat" };
      editor.setSnapshot(ADDRESS, typed("old text"), null);
      editor.setSnapshot(other, typed("other old"), null);
      await saved();
      const id = old.composerMod.readComposerDraftSnapshot(ADDRESS).draftId;
      if (id === null) throw new Error("Missing interrupted draft");
      const prefix = recordMapStorageKey(COMPOSER_KEY, ACCT_A);
      const canonical = recordMapStorageKey(
        prefix,
        JSON.stringify(["drafts", stampedKey(ACCT_A, CHAT_KEY)]),
      );
      const pointer = recordMapStorageKey(
        prefix,
        JSON.stringify(["pending", "active"]),
      );
      const writeLocal = localStorage.setItem.bind(localStorage);
      const writeSession = sessionStorage.setItem.bind(sessionStorage);
      const stop = vi
        .spyOn(Storage.prototype, "setItem")
        .mockImplementation(function (this: Storage, key, value) {
          if (this === localStorage && key === canonical)
            throw new DOMException("quota", "QuotaExceededError");
          (this === localStorage ? writeLocal : writeSession)(key, value);
        });
      afterCase(() => {
        stop.mockRestore();
      });
      editor.setSnapshot(ADDRESS, typed("journaled text"), { from: 6, to: 6 });
      await saved();
      stop.mockRestore();
      expect(localStorage.getItem(pointer)).toContain("journaled text");
      expect(localStorage.getItem(canonical)).toContain("old text");
      const release = locks.holdGrants();
      const fresh = await loadPhoneModules();
      signInVerified(fresh.useAuthStore, ACCT_A, EMAIL_A);
      const store = fresh.composerMod.useComposerDraftStore;
      const { pendingPhoneDraftWrite } = await import("../phone-draft-commits");
      const held = pendingPhoneDraftWrite(id);
      const denied =
        mode === "refused follower" ? await refuseSecondAppend() : null;
      const report = vi.spyOn(
        await import("@/lib/reportable-error-toast"),
        "reportableErrorToast",
      );
      afterCase(() => {
        report.mockRestore();
      });
      if (denied !== null)
        store
          .getState()
          .setSnapshot(other, typed("one two"), { from: 4, to: 4 });
      const writes = vi.spyOn(Storage.prototype, "setItem");
      afterCase(() => {
        writes.mockRestore();
      });
      if (["refresh throws", "refresh then type"].includes(mode)) {
        const refresh = vi
          .spyOn(store.persist, "rehydrate")
          .mockImplementationOnce(() => {
            throw new Error("interrupted refresh");
          });
        afterCase(() => {
          refresh.mockRestore();
        });
      }
      const allowRead = interceptRecoveryRead(mode, canonical, pointer);
      if (mode === "caret")
        store.getState().setSelection(ADDRESS, { from: 2, to: 2 }, "host-1");
      if (mode === "other chat")
        store
          .getState()
          .setSnapshot(other, typed("other edit"), { from: 7, to: 7 });
      const settled = saved();
      release();
      await settled;
      if (mode === "dispatch") expect(held).not.toBeNull();
      if (denied !== null || mode.startsWith("refresh ")) {
        allowRead();
        expect(localStorage.getItem(canonical)).toContain("journaled text");
        expect(localStorage.getItem(pointer)).toBeNull();
        expect(pendingPhoneDraftWrite(id)).not.toBeNull();
        expect(await pendingPhoneDraftWrite(id)).toBe(false);
        if (mode === "refresh then type") {
          expect(
            fresh.composerMod.readComposerDraftSnapshot(ADDRESS).content,
          ).toEqual(typed("old text"));
          store
            .getState()
            .setSnapshot(ADDRESS, typed("old text!"), { from: 8, to: 8 });
          await saved();
          expect(localStorage.getItem(canonical)).toContain("journaled text");
        }
        if (denied !== null) {
          expect(
            fresh.composerMod.readComposerDraftSnapshot(other).content,
          ).toEqual(typed("one two"));
          denied(1)();
        } else {
          const action = report.mock.calls.find(
            ([message]) => message === "Your draft hasn't been saved.",
          )?.[1]?.action;
          clickSaveRetry(action);
        }
        await saved();
        expect(pendingPhoneDraftWrite(id)).toBeNull();
        if (denied === null)
          expect(
            writes.mock.calls.filter(([key]) => key === canonical),
          ).toHaveLength(1);
      }
      const check = (mod: typeof fresh.composerMod) => {
        expect(mod.readComposerDraftSnapshot(ADDRESS)).toMatchObject({
          content: typed("journaled text"),
          selection: { from: 6, to: 6 },
          draftId: id,
        });
        expect(mod.composerDraftIsDirty(id)).toBe(true);
        if (denied !== null) {
          expect(mod.readComposerDraftSnapshot(other)).toMatchObject({
            content: typed("one two"),
            selection: { from: 4, to: 4 },
          });
        }
        if (mode === "other chat") {
          const edit = mod.readComposerDraftSnapshot(other);
          expect(edit).toMatchObject({
            content: typed("other edit"),
            selection: { from: 7, to: 7 },
          });
          expect(edit.generation).toBeGreaterThan(edit.syncedGeneration);
        }
      };
      check(fresh.composerMod);
      expect(localStorage.getItem(pointer)).toBeNull();
      const next = await loadPhoneModules();
      signInVerified(next.useAuthStore, ACCT_A, EMAIL_A);
      await saved();
      check(next.composerMod);
      if (mode === "refresh then type") {
        const live = next.composerMod.useComposerDraftStore.getState();
        live.clearDraft(ADDRESS);
        await saved();
        live.fenceAndDetachSubmittedDraft(ADDRESS, id, "host-1");
        await saved();
        live.completeSubmittedDraftDelete(id);
        await saved();
        const recovered = next.composerMod.readComposerDraftSnapshot(ADDRESS);
        expect(recovered.content).toEqual(typed("old text!"));
        expect(recovered.draftId).not.toBeNull();
        expect(recovered.draftId).not.toBe(id);
        expect(recovered.generation).toBeGreaterThan(
          recovered.syncedGeneration,
        );
      }
    },
  );
});
