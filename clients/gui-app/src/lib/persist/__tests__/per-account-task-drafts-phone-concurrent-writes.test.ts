import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import { describe, expect, it, vi } from "vitest";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { recordMapStorageKey } from "@/lib/persist/keys";
import {
  installPhoneDraftFixture,
  COMPOSER_KEY,
  NEW_CONVERSATION_KEY,
  ACCT_A,
  ACCT_B,
  EMAIL_A,
  EMAIL_B,
  EPIC_ID,
  ADDRESS,
  CHAT_KEY,
  typed,
  hashedImageDoc,
  stampedKey,
  readComposerOwnerlessClaim,
  snapshotStorage,
  rawComposerRow,
  makeAnnotation,
  loadPhoneModules,
  signInVerified,
} from "./per-account-task-drafts-phone.fixture";

describe("per-account task drafts (phone / localStorage path)", () => {
  installPhoneDraftFixture();

  it.each([
    ["save", ACCT_A],
    ["remove", ACCT_A],
    ["save", ACCT_B],
    ["remove", ACCT_B],
  ] as const)(
    "keeps an interleaved draft after A's %s while the other tab uses %s",
    async (operation, owner) => {
      const epic = owner === ACCT_A ? "epic:two/@::%" : EPIC_ID;
      const other = { ...ADDRESS, epicId: epic };
      const a = await loadPhoneModules();
      signInVerified(a.useAuthStore, ACCT_A, EMAIL_A);
      const composer = a.composerMod.useComposerDraftStore;
      const modal = a.newChatMod.useNewConversationModalStore;
      composer
        .getState()
        .setSnapshot(ADDRESS, typed("A initial"), { from: 1, to: 1 });
      modal.getState().setContent(EPIC_ID, typed("A modal initial"));
      const b = await loadPhoneModules();
      signInVerified(
        b.useAuthStore,
        owner,
        owner === ACCT_A ? EMAIL_A : EMAIL_B,
      );
      const doc = hashedImageDoc("B composer", "img-b", "b".repeat(64));
      const annotation = makeAnnotation("ann-b", "B annotation");
      const writes = new Set<string>();
      function interleave(key: string): void {
        for (const record of [COMPOSER_KEY, NEW_CONVERSATION_KEY]) {
          if (
            key !== record &&
            !key.startsWith(recordMapStorageKey(record, ACCT_A))
          )
            continue;
          if (writes.has(record)) continue;
          writes.add(record);
          if (record === COMPOSER_KEY) {
            const store = b.composerMod.useComposerDraftStore;
            store.getState().setSnapshot(other, doc, { from: 2, to: 2 });
            store.getState().addBrowserAnnotation(other, annotation);
          } else {
            b.newChatMod.useNewConversationModalStore
              .getState()
              .setContent(epic, typed("B modal"));
          }
        }
      }
      if (operation === "save") {
        const local = window.localStorage.setItem.bind(window.localStorage);
        const session = window.sessionStorage.setItem.bind(
          window.sessionStorage,
        );
        const spy = vi
          .spyOn(Storage.prototype, "setItem")
          .mockImplementation(function (this: Storage, key, value) {
            if (this === window.localStorage) interleave(key);
            (this === window.localStorage ? local : session)(key, value);
          });
        composer
          .getState()
          .setSnapshot(ADDRESS, typed("A new"), { from: 1, to: 1 });
        modal.getState().setContent(EPIC_ID, typed("A modal new"));
        spy.mockRestore();
      } else {
        const local = window.localStorage.removeItem.bind(window.localStorage);
        const session = window.sessionStorage.removeItem.bind(
          window.sessionStorage,
        );
        const spy = vi
          .spyOn(Storage.prototype, "removeItem")
          .mockImplementation(function (this: Storage, key) {
            if (this === window.localStorage) interleave(key);
            (this === window.localStorage ? local : session)(key);
          });
        composer.persist.clearStorage();
        modal.persist.clearStorage();
        spy.mockRestore();
      }
      expect(writes).toEqual(new Set([COMPOSER_KEY, NEW_CONVERSATION_KEY]));
      const next = await loadPhoneModules();
      signInVerified(
        next.useAuthStore,
        owner,
        owner === ACCT_A ? EMAIL_A : EMAIL_B,
      );
      expect(next.composerMod.readStoredComposerDraftContent(other)).toEqual(
        doc,
      );
      expect(
        next.canvasMod.readWindowCanvasAnnotations()[chatDraftKey(other)],
      ).toEqual([annotation]);
      expect(
        next.newChatMod.useNewConversationModalStore.getState()
          .draftPatchesByEpicId[epic]?.content,
      ).toEqual(typed("B modal"));
      signInVerified(next.useAuthStore, ACCT_A, EMAIL_A);
      expect(next.composerMod.readStoredComposerDraftContent(ADDRESS)).toEqual(
        operation === "save" ? typed("A new") : null,
      );
      expect(
        next.newChatMod.useNewConversationModalStore.getState()
          .draftPatchesByEpicId[EPIC_ID]?.content,
      ).toEqual(operation === "save" ? typed("A modal new") : undefined);
    },
  );

  it.each(["initial hydration", "a delayed legacy claim"])(
    "keeps the other tab's newer draft after %s when this tab edits a different row",
    async (schedule) => {
      const locks = installFakeWebLocks();
      try {
        const first = await loadPhoneModules();
        signInVerified(first.useAuthStore, ACCT_A, EMAIL_A);
        const composer = first.composerMod.useComposerDraftStore;
        const modal = first.newChatMod.useNewConversationModalStore;
        composer.getState().setSnapshot(ADDRESS, typed("initial X"), null);
        modal.getState().setContent(EPIC_ID, typed("initial modal"));
        const grant = locks.holdGrants();
        const stale = await loadPhoneModules();
        if (schedule === "a delayed legacy claim") {
          window.localStorage.setItem(
            COMPOSER_KEY,
            JSON.stringify({
              version: 1,
              state: {
                drafts: {
                  "legacy:another": rawComposerRow("legacy", "claim me"),
                },
              },
            }),
          );
        }
        // Queue the newer writes before the delayed claim. The stale window
        // still reads X until those writes get the grant.
        composer.getState().setSnapshot(ADDRESS, typed("newer X"), null);
        modal.getState().setContent(EPIC_ID, typed("newer modal"));
        signInVerified(stale.useAuthStore, ACCT_A, EMAIL_A);
        expect(
          stale.composerMod.readComposerDraftSnapshot(ADDRESS).content,
        ).toEqual(typed("initial X"));
        const done = navigator.locks.request(
          "traycer-account-retirement",
          () => undefined,
        );
        grant();
        await done;
        if (schedule === "a delayed legacy claim") {
          expect(readComposerOwnerlessClaim()).toBe(ACCT_A);
          expect(
            stale.composerMod.readComposerDraftSnapshot(ADDRESS).content,
          ).toEqual(typed("newer X"));
          expect(
            stale.newChatMod.useNewConversationModalStore.getState()
              .draftPatchesByEpicId[EPIC_ID]?.content,
          ).toEqual(typed("newer modal"));
        }
        stale.composerMod.useComposerDraftStore
          .getState()
          .setSnapshot({ ...ADDRESS, chatId: "other" }, typed("other Y"), null);
        stale.newChatMod.useNewConversationModalStore
          .getState()
          .setContent("another-epic", typed("other modal"));
        const next = await loadPhoneModules();
        signInVerified(next.useAuthStore, ACCT_A, EMAIL_A);
        expect(
          next.composerMod.readStoredComposerDraftContent(ADDRESS),
        ).toEqual(typed("newer X"));
        expect(
          next.newChatMod.useNewConversationModalStore.getState()
            .draftPatchesByEpicId[EPIC_ID]?.content,
        ).toEqual(typed("newer modal"));
      } finally {
        locks.restore();
      }
    },
  );

  it("keeps the submitted draft row after its delete fence write is refused", async () => {
    const { useAuthStore, composerMod } = await loadPhoneModules();
    signInVerified(useAuthStore, ACCT_A, EMAIL_A);
    const composer = composerMod.useComposerDraftStore;
    composer.getState().setSnapshot(ADDRESS, typed("submitted row"), {
      from: 1,
      to: 1,
    });
    const submittedId = composerMod.readComposerDraftSnapshot(ADDRESS).draftId;
    if (submittedId === null)
      throw new Error("expected a submitted draft identity");
    const fenceKey = recordMapStorageKey(
      recordMapStorageKey(COMPOSER_KEY, ACCT_A),
      JSON.stringify([
        "pendingSubmittedDraftDeletes",
        stampedKey(ACCT_A, submittedId),
      ]),
    );
    const local = window.localStorage.setItem.bind(window.localStorage);
    const session = window.sessionStorage.setItem.bind(window.sessionStorage);
    const refuseFence = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, key, value) {
        if (
          this === window.localStorage &&
          (key === fenceKey ||
            (key.startsWith(recordMapStorageKey(COMPOSER_KEY, ACCT_A)) &&
              value.includes("pendingSubmittedDraftDeletes")))
        )
          throw new DOMException("quota", "QuotaExceededError");
        (this === window.localStorage ? local : session)(key, value);
      });
    try {
      expect(() =>
        composer
          .getState()
          .fenceAndDetachSubmittedDraft(ADDRESS, submittedId, "host-1"),
      ).toThrow("quota");
    } finally {
      refuseFence.mockRestore();
    }

    const reloaded = await loadPhoneModules();
    signInVerified(reloaded.useAuthStore, ACCT_A, EMAIL_A);
    expect(
      reloaded.composerMod.readComposerDraftSnapshot(ADDRESS),
    ).toMatchObject({
      content: typed("submitted row"),
      draftId: submittedId,
    });
    expect(
      reloaded.composerMod.useComposerDraftStore.getState()
        .pendingSubmittedDraftDeletes[submittedId],
    ).toBeUndefined();
  });

  it.each(["held", "refused"] as const)(
    "keeps a pending paste safe while the first account claim is %s",
    async (schedule) => {
      const locks = installFakeWebLocks();
      try {
        const legacy = JSON.stringify({
          version: 1,
          state: {
            drafts: { [CHAT_KEY]: rawComposerRow("legacy", "legacy text") },
          },
        });
        window.localStorage.setItem(COMPOSER_KEY, legacy);
        const grant = schedule === "held" ? locks.holdGrants() : null;
        const stopRefusing =
          schedule === "refused" ? locks.refuseRequests() : null;
        const { useAuthStore, composerMod } = await loadPhoneModules();
        signInVerified(useAuthStore, ACCT_A, EMAIL_A);
        const editedAddress = { ...ADDRESS, chatId: "pending-image-chat" };
        const imageHash = "a".repeat(64);
        const pending = hashedImageDoc(
          "pasted while claim waits",
          "pending-claim-image",
          imageHash,
        );
        const selection = { from: 2, to: 2 };
        composerMod.useComposerDraftStore
          .getState()
          .setSnapshot(editedAddress, pending, selection);

        const canonicalRowKey = recordMapStorageKey(
          recordMapStorageKey(COMPOSER_KEY, ACCT_A),
          JSON.stringify([
            "drafts",
            stampedKey(ACCT_A, chatDraftKey(editedAddress)),
          ]),
        );
        expect(window.localStorage.getItem(canonicalRowKey)).toBeNull();
        expect(window.localStorage.getItem(COMPOSER_KEY)).toBe(legacy);

        if (schedule === "held") {
          const barrier = navigator.locks.request(
            "traycer-account-retirement",
            () => undefined,
          );
          if (grant === null) throw new Error("expected the held claim grant");
          grant();
          await barrier;
        } else {
          if (stopRefusing === null)
            throw new Error("expected the refused claim release");
          const refusedBarrier = navigator.locks
            .request("traycer-account-retirement", () => undefined)
            .catch(() => undefined);
          await refusedBarrier;
          stopRefusing();
          await composerMod.useComposerDraftStore.persist.rehydrate();
          await navigator.locks.request(
            "traycer-account-retirement",
            () => undefined,
          );
        }

        expect(readComposerOwnerlessClaim()).toBe(ACCT_A);
        expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toEqual(
          typed("legacy text"),
        );
        expect(
          composerMod.readComposerDraftSnapshot(editedAddress).content,
        ).toEqual(pending);
        expect(
          composerMod.readComposerDraftSnapshot(editedAddress).selection,
        ).toEqual(selection);
        const { landingLiveImageRootHashes } =
          await import("@/lib/composer/landing-image-budget");
        expect(landingLiveImageRootHashes().has(imageHash)).toBe(true);

        const reloaded = await loadPhoneModules();
        signInVerified(reloaded.useAuthStore, ACCT_A, EMAIL_A);
        await navigator.locks.request(
          "traycer-account-retirement",
          () => undefined,
        );
        const { landingLiveImageRootHashes: reloadedImageRoots } =
          await import("@/lib/composer/landing-image-budget");
        expect(
          reloaded.composerMod.readStoredComposerDraftContent(ADDRESS),
        ).toEqual(typed("legacy text"));
        expect(
          JSON.stringify(
            reloaded.composerMod.readStoredComposerDraftContent(editedAddress),
          ),
        ).toContain(imageHash);
        expect(reloadedImageRoots().has(imageHash)).toBe(true);
      } finally {
        locks.restore();
      }
    },
  );

  it("keeps D's stale caret from replacing F and restores D's authored image only after F retires", async ({
    onTestFinished,
  }) => {
    const locks = installFakeWebLocks();
    onTestFinished(locks.restore);
    const tabD = await loadPhoneModules();
    signInVerified(tabD.useAuthStore, ACCT_A, EMAIL_A);
    const hashD = "d".repeat(64);
    const authoredD = hashedImageDoc("authored in D", "image-from-D", hashD);
    tabD.composerMod.useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, authoredD, { from: 1, to: 1 });
    await navigator.locks.request(
      "traycer-account-retirement",
      () => undefined,
    );
    const draftD = tabD.composerMod.readComposerDraftSnapshot(ADDRESS).draftId;
    if (draftD === null) throw new Error("expected draft D");

    const staleD = await loadPhoneModules();
    signInVerified(staleD.useAuthStore, ACCT_A, EMAIL_A);
    expect(staleD.composerMod.readComposerDraftSnapshot(ADDRESS).draftId).toBe(
      draftD,
    );
    tabD.composerMod.useComposerDraftStore
      .getState()
      .fenceAndDetachSubmittedDraft(ADDRESS, draftD, "host-1");
    tabD.composerMod.useComposerDraftStore
      .getState()
      .completeSubmittedDraftDelete(draftD);
    await navigator.locks.request(
      "traycer-account-retirement",
      () => undefined,
    );
    tabD.composerMod.useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, typed("current in F"), { from: 1, to: 1 });
    const draftF = tabD.composerMod.readComposerDraftSnapshot(ADDRESS).draftId;
    if (draftF === null) throw new Error("expected draft F");
    expect(draftF).not.toBe(draftD);

    await navigator.locks.request(
      "traycer-account-retirement",
      () => undefined,
    );
    const staleF = await loadPhoneModules();
    signInVerified(staleF.useAuthStore, ACCT_A, EMAIL_A);
    expect(staleF.composerMod.readComposerDraftSnapshot(ADDRESS).draftId).toBe(
      draftF,
    );
    staleD.composerMod.useComposerDraftStore
      .getState()
      .setSelection(ADDRESS, { from: 2, to: 2 }, "host-1");
    await navigator.locks.request(
      "traycer-account-retirement",
      () => undefined,
    );
    const staleAuthoredD = hashedImageDoc(
      "edited in stale D",
      "image-from-D",
      hashD,
    );
    const canonicalRowKey = recordMapStorageKey(
      recordMapStorageKey(COMPOSER_KEY, ACCT_A),
      JSON.stringify(["drafts", stampedKey(ACCT_A, CHAT_KEY)]),
    );
    const currentFBytes = window.localStorage.getItem(canonicalRowKey);
    expect(currentFBytes).not.toBeNull();
    expect(currentFBytes).toContain("current in F");
    staleD.composerMod.useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, staleAuthoredD, { from: 2, to: 2 });
    await navigator.locks.request(
      "traycer-account-retirement",
      () => undefined,
    );
    expect(window.localStorage.getItem(canonicalRowKey)).toBe(currentFBytes);
    const whileFIsLive = await loadPhoneModules();
    signInVerified(whileFIsLive.useAuthStore, ACCT_A, EMAIL_A);
    expect(
      whileFIsLive.composerMod.readStoredComposerDraftContent(ADDRESS),
    ).toEqual(typed("current in F"));
    expect(
      whileFIsLive.composerMod.readComposerDraftSnapshot(ADDRESS).draftId,
    ).toBe(draftF);

    whileFIsLive.composerMod.useComposerDraftStore
      .getState()
      .clearDraft(ADDRESS);
    whileFIsLive.composerMod.useComposerDraftStore
      .getState()
      .fenceAndDetachSubmittedDraft(ADDRESS, draftF, "host-1");
    whileFIsLive.composerMod.useComposerDraftStore
      .getState()
      .completeSubmittedDraftDelete(draftF);
    await navigator.locks.request(
      "traycer-account-retirement",
      () => undefined,
    );
    const vacantReload = await loadPhoneModules();
    signInVerified(vacantReload.useAuthStore, ACCT_A, EMAIL_A);
    const recoveredD =
      vacantReload.composerMod.readComposerDraftSnapshot(ADDRESS);
    expect(recoveredD.content).toEqual(staleAuthoredD);
    expect(recoveredD.draftId).not.toBeNull();
    expect(recoveredD.draftId).not.toBe(draftD);
    expect(recoveredD.draftId).not.toBe(draftF);
    const { landingLiveImageRootHashes } =
      await import("@/lib/composer/landing-image-budget");
    expect(landingLiveImageRootHashes().has(hashD)).toBe(true);
  });

  it("keeps a durable delete receipt when its content-free retirement marker write is refused", async ({
    onTestFinished,
  }) => {
    const locks = installFakeWebLocks();
    onTestFinished(locks.restore);
    const modules = await loadPhoneModules();
    signInVerified(modules.useAuthStore, ACCT_A, EMAIL_A);
    const composer = modules.composerMod.useComposerDraftStore;
    composer.getState().setSnapshot(ADDRESS, typed("marker refusal text"), {
      from: 1,
      to: 1,
    });
    await navigator.locks.request(
      "traycer-account-retirement",
      () => undefined,
    );
    const submittedId =
      modules.composerMod.readComposerDraftSnapshot(ADDRESS).draftId;
    if (submittedId === null) throw new Error("expected submitted draft D");
    const fenceKey = recordMapStorageKey(
      recordMapStorageKey(COMPOSER_KEY, ACCT_A),
      JSON.stringify([
        "pendingSubmittedDraftDeletes",
        stampedKey(ACCT_A, submittedId),
      ]),
    );
    const markerPrefix = "traycer-gui-app:composer-retired:records:";
    const canonicalRowKey = recordMapStorageKey(
      recordMapStorageKey(COMPOSER_KEY, ACCT_A),
      JSON.stringify(["drafts", stampedKey(ACCT_A, CHAT_KEY)]),
    );
    composer
      .getState()
      .fenceAndDetachSubmittedDraft(ADDRESS, submittedId, "host-1");
    await navigator.locks.request(
      "traycer-account-retirement",
      () => undefined,
    );
    const issuedReceipt =
      composer.getState().pendingSubmittedDraftDeletes[submittedId];
    expect(typeof issuedReceipt?.receiptId).toBe("string");
    expect(issuedReceipt?.receiptId?.length).toBeGreaterThan(0);
    expect(issuedReceipt).toEqual({
      hostId: "host-1",
      retract: false,
      receiptId: issuedReceipt?.receiptId,
    });
    const local = window.localStorage.setItem.bind(window.localStorage);
    const session = window.sessionStorage.setItem.bind(window.sessionStorage);
    let markerRefused = false;
    const refuseMarker = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, key, value) {
        if (this === window.localStorage && key.startsWith(markerPrefix)) {
          markerRefused = true;
          throw new DOMException("quota", "QuotaExceededError");
        }
        (this === window.localStorage ? local : session)(key, value);
      });
    try {
      composer.getState().completeSubmittedDraftDelete(submittedId);
      await navigator.locks.request(
        "traycer-account-retirement",
        () => undefined,
      );
    } finally {
      refuseMarker.mockRestore();
    }
    expect(markerRefused).toBe(true);
    expect(
      composer.getState().pendingSubmittedDraftDeletes[submittedId],
    ).toEqual(issuedReceipt);
    expect(window.localStorage.getItem(fenceKey)).not.toBeNull();
    expect(window.localStorage.getItem(canonicalRowKey)).not.toBeNull();
    await navigator.locks.request(
      "traycer-account-retirement",
      () => undefined,
    );

    const retry = await loadPhoneModules();
    signInVerified(retry.useAuthStore, ACCT_A, EMAIL_A);
    expect(
      retry.composerMod.useComposerDraftStore.getState()
        .pendingSubmittedDraftDeletes[submittedId],
    ).toEqual(issuedReceipt);
    retry.composerMod.useComposerDraftStore
      .getState()
      .completeSubmittedDraftDelete(submittedId);
    await navigator.locks.request(
      "traycer-account-retirement",
      () => undefined,
    );
    const markerEntries = () =>
      Object.entries(snapshotStorage(window.localStorage)).filter(([key]) =>
        key.startsWith(markerPrefix),
      );
    expect(markerEntries().length).toBeGreaterThan(0);
    for (const [, value] of markerEntries())
      expect(value).not.toContain("marker refusal text");

    const finalReload = await loadPhoneModules();
    signInVerified(finalReload.useAuthStore, ACCT_A, EMAIL_A);
    expect(
      finalReload.composerMod.useComposerDraftStore.getState()
        .pendingSubmittedDraftDeletes,
    ).toEqual({});
    expect(markerEntries().length).toBeGreaterThan(0);
    for (const [, value] of markerEntries())
      expect(value).not.toContain("marker refusal text");
  });

  it("does not enumerate localStorage keys for warm edits or receipt settlement", async ({
    onTestFinished,
  }) => {
    const locks = installFakeWebLocks();
    onTestFinished(locks.restore);
    const modules = await loadPhoneModules();
    signInVerified(modules.useAuthStore, ACCT_A, EMAIL_A);
    const composer = modules.composerMod.useComposerDraftStore;
    composer.getState().setSnapshot(ADDRESS, typed("submitted text"), {
      from: 1,
      to: 1,
    });
    await navigator.locks.request(
      "traycer-account-retirement",
      () => undefined,
    );
    const submittedId =
      modules.composerMod.readComposerDraftSnapshot(ADDRESS).draftId;
    if (submittedId === null) throw new Error("expected submitted draft D");
    const enumerate = vi.spyOn(Storage.prototype, "key");
    onTestFinished(() => {
      enumerate.mockRestore();
    });

    composer
      .getState()
      .setSnapshot(
        { ...ADDRESS, chatId: "ordinary-edit" },
        typed("ordinary edit"),
        { from: 1, to: 1 },
      );
    composer
      .getState()
      .fenceAndDetachSubmittedDraft(ADDRESS, submittedId, "host-1");
    composer.getState().completeSubmittedDraftDelete(submittedId);
    await navigator.locks.request(
      "traycer-account-retirement",
      () => undefined,
    );

    expect(enumerate).not.toHaveBeenCalled();
  });

  it("clears a successful first row write after a later row in the same batch is refused", async () => {
    const { useAuthStore, composerMod } = await loadPhoneModules();
    signInVerified(useAuthStore, ACCT_A, EMAIL_A);
    const composer = composerMod.useComposerDraftStore;
    const firstAddress = { ...ADDRESS, chatId: "batch-1" };
    const secondAddress = { ...ADDRESS, chatId: "batch-2" };
    const firstKey = recordMapStorageKey(
      recordMapStorageKey(COMPOSER_KEY, ACCT_A),
      JSON.stringify([
        "drafts",
        stampedKey(ACCT_A, chatDraftKey(firstAddress)),
      ]),
    );
    const secondKey = recordMapStorageKey(
      recordMapStorageKey(COMPOSER_KEY, ACCT_A),
      JSON.stringify([
        "drafts",
        stampedKey(ACCT_A, chatDraftKey(secondAddress)),
      ]),
    );
    const firstRow = {
      ...composerMod.readComposerDraftSnapshot(firstAddress),
      ...rawComposerRow("batch-first", "first row"),
    };
    const secondRow = {
      ...composerMod.readComposerDraftSnapshot(secondAddress),
      ...rawComposerRow("batch-second", "second row"),
    };
    const local = window.localStorage.setItem.bind(window.localStorage);
    const session = window.sessionStorage.setItem.bind(window.sessionStorage);
    let firstWriteCompleted = false;
    let secondWriteRefused = false;
    const failSecond = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, key, value) {
        if (this === window.localStorage && key === firstKey) {
          local(key, value);
          firstWriteCompleted = true;
          return;
        }
        if (this === window.localStorage && key === secondKey) {
          secondWriteRefused = true;
          throw new DOMException("quota", "QuotaExceededError");
        }
        (this === window.localStorage ? local : session)(key, value);
      });
    try {
      expect(() =>
        composer.setState((state) => ({
          drafts: {
            ...state.drafts,
            [chatDraftKey(firstAddress)]: firstRow,
            [chatDraftKey(secondAddress)]: secondRow,
          },
        })),
      ).toThrow("quota");
    } finally {
      failSecond.mockRestore();
    }
    expect(firstWriteCompleted).toBe(true);
    expect(secondWriteRefused).toBe(true);
    expect(window.localStorage.getItem(firstKey)).not.toBeNull();

    composer.persist.clearStorage();
    const reloaded = await loadPhoneModules();
    signInVerified(reloaded.useAuthStore, ACCT_A, EMAIL_A);
    expect(
      reloaded.composerMod.readStoredComposerDraftContent(firstAddress),
    ).toBeNull();
    expect(
      reloaded.composerMod.readStoredComposerDraftContent(secondAddress),
    ).toBeNull();
  });
});
