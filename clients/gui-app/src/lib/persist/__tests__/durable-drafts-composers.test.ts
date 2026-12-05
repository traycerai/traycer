import {
  COMPOSER_KEY,
  ACCOUNT_A,
  ACCOUNT_B,
  BOT,
  ANCHOR,
  ADDRESS,
  OTHER_ADDRESS,
  IMAGE_HASH,
  OTHER_IMAGE_HASH,
  WINDOW_IMAGE_HASH,
  doc,
  deepDoc,
  imageDoc,
  canvasAnnotation,
  launchMain,
  openDraftWindow,
  openDraftWindowLateAttach,
  pendingImageDoc,
  relaunchAfterChromiumLoss,
  readAccountBoxes,
  typeInBox,
  draftKeysInLocalStorage,
  openLegacyComposerWindow,
  composerText,
} from "./durable-drafts.fixture";
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type DraftDocument } from "@traycer/protocol/host";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import {
  LEGACY_COMPOSER_DRAFT_ID_PREFIX,
  migratedLegacyComposerDraftId,
} from "@/lib/drafts/draft-ids";

describe("durable chat composer drafts", () => {
  it("brings a typed draft back after Chromium loses its Local Storage", async () => {
    const main = await launchMain();
    const first = await openDraftWindow(main, "w1");
    first.composer.useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, doc("unsent"), null);
    await main.flush();

    const next = await relaunchAfterChromiumLoss(main, "w1");
    expect(composerText(next.window, ADDRESS)).toEqual(doc("unsent"));
  });

  it("keeps a pasted image and the caret this window holds when the record becomes known late", async () => {
    const main = await launchMain();
    const late = await openDraftWindowLateAttach(main, "w1", () => undefined);
    const composer = late.window.composer.useComposerDraftStore;
    const caret = { from: 3, to: 3 };
    composer.getState().setSnapshot(ADDRESS, pendingImageDoc("see"), caret);
    const modal = late.window.newConversations.useNewConversationModalStore;
    modal.getState().setContent(ADDRESS.epicId, pendingImageDoc("new agent"));
    modal.getState().setSelection(ADDRESS.epicId, caret);

    await late.attach();

    const row = composer.getState().drafts[chatDraftKey(ADDRESS)];
    expect(row?.content).toEqual(pendingImageDoc("see"));
    expect(row?.selection).toEqual(caret);
    const patch = modal.getState().draftPatchesByEpicId[ADDRESS.epicId];
    expect(patch?.content).toEqual(pendingImageDoc("new agent"));
    expect(patch?.selection).toEqual(caret);

    // The ingest stores the bytes and writes the node by hash: the record
    // then names it.
    composer.getState().setSnapshot(ADDRESS, imageDoc(IMAGE_HASH, "w1"), null);
    await main.flush();
    const record = await readFile(
      join(main.directory, "composer-drafts-by-task.json"),
      "utf8",
    );
    expect(record).toContain(IMAGE_HASH);
  });

  it("keeps a draft nested deeper than a record may nest", async () => {
    const main = await launchMain();
    const first = await openDraftWindow(main, "w1");
    first.composer.useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, deepDoc("deep"), null);
    first.newConversations.useNewConversationModalStore
      .getState()
      .setContent(ADDRESS.epicId, deepDoc("deep new agent"));
    await readAccountBoxes(first, ACCOUNT_A);
    first.bots.useBotDraftsStore.getState().typeThreadBox(BOT, ANCHOR, {
      text: "deep",
      content: deepDoc("deep box"),
      held: [],
    });
    await vi.advanceTimersByTimeAsync(
      first.storage.BOT_BOX_DRAFT_WRITE_DEBOUNCE_MS,
    );
    await main.flush();

    const next = await relaunchAfterChromiumLoss(main, "w1");
    expect(composerText(next.window, ADDRESS)).toEqual(deepDoc("deep"));
    expect(
      next.window.newConversations.useNewConversationModalStore.getState()
        .draftPatchesByEpicId[ADDRESS.epicId]?.content,
    ).toEqual(deepDoc("deep new agent"));
    expect(
      (await readAccountBoxes(next.window, ACCOUNT_A))[BOT]?.[ANCHOR]?.content,
    ).toEqual(deepDoc("deep box"));
  });

  it("imports the Local Storage drafts once, and never again", async () => {
    window.localStorage.setItem(
      COMPOSER_KEY,
      JSON.stringify({
        state: {
          drafts: {
            [chatDraftKey(ADDRESS)]: {
              content: doc("from before"),
              selection: null,
              draftId: "draft-1",
            },
          },
          pendingSubmittedDraftDeletes: {},
        },
        version: 1,
      }),
    );
    window.localStorage.setItem(
      "traycer-gui-app:composer-canvas-annotations-by-task:w1",
      JSON.stringify({
        [chatDraftKey(ADDRESS)]: [canvasAnnotation("c1", null)],
      }),
    );
    window.localStorage.setItem(
      `traycer-gui-app:bot-box-drafts:${ACCOUNT_A}`,
      JSON.stringify({
        state: {
          threadBoxes: {
            [BOT]: {
              [ANCHOR]: {
                text: "bot draft",
                content: null,
                seedId: 0,
                replyTo: null,
              },
            },
          },
        },
        version: 1,
      }),
    );
    const main = await launchMain();
    const first = await openDraftWindow(main, "w1");
    expect(composerText(first, ADDRESS)).toEqual(doc("from before"));
    expect(
      first.composer.useComposerDraftStore
        .getState()
        .drafts[chatDraftKey(ADDRESS)]?.browserAnnotations.map(
          (record) => record.annotationId,
        ),
    ).toEqual(["c1"]);
    expect(
      (await readAccountBoxes(first, ACCOUNT_A))[BOT]?.[ANCHOR]?.text,
    ).toBe("bot draft");
    // The imported keys and the sources folded into them are gone.
    expect(draftKeysInLocalStorage()).toEqual([]);
    await main.flush();

    // An older build writes Local Storage again: the next launch keeps the
    // imported drafts and imports none of it.
    window.localStorage.setItem(
      `traycer-gui-app:bot-box-drafts:${ACCOUNT_A}`,
      JSON.stringify({
        state: {
          threadBoxes: {
            [BOT]: {
              [ANCHOR]: {
                text: "older build",
                content: null,
                seedId: 0,
                replyTo: null,
              },
            },
          },
        },
        version: 1,
      }),
    );
    await main.quit();
    const next = await launchMain();
    const second = await openDraftWindow(next, "w1");
    expect(
      (await readAccountBoxes(second, ACCOUNT_A))[BOT]?.[ANCHOR]?.text,
    ).toBe("bot draft");
  });

  it("removes a fence it moved to its new id once that fence completes", async () => {
    const legacyId = `${LEGACY_COMPOSER_DRAFT_ID_PREFIX}chat-legacy`;
    const derivedId = migratedLegacyComposerDraftId(legacyId);
    const main = await launchMain();
    const first = await openLegacyComposerWindow(main, "w1", {
      [COMPOSER_KEY]: JSON.stringify({
        state: {
          drafts: {},
          pendingSubmittedDraftDeletes: {
            [legacyId]: { hostId: "host-1", retract: false },
          },
        },
        version: 1,
      }),
    });
    expect(
      Object.keys(
        first.composer.useComposerDraftStore.getState()
          .pendingSubmittedDraftDeletes,
      ),
    ).toEqual([derivedId]);
    first.composer.useComposerDraftStore
      .getState()
      .completeSubmittedDraftDelete(derivedId);
    await main.flush();

    const next = await relaunchAfterChromiumLoss(main, "w1");
    expect(
      next.window.composer.useComposerDraftStore.getState()
        .pendingSubmittedDraftDeletes,
    ).toEqual({});
  });

  it("keeps a row a read drops from memory: rows leave the record only by name", async () => {
    const main = await launchMain();
    const first = await openDraftWindow(main, "w1");
    first.composer.useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, doc("kept"), null);
    first.composer.useComposerDraftStore.setState({ drafts: {} });
    first.composer.useComposerDraftStore
      .getState()
      .setSnapshot(OTHER_ADDRESS, doc("other"), null);
    await main.flush();

    const next = await relaunchAfterChromiumLoss(main, "w1");
    expect(composerText(next.window, ADDRESS)).toEqual(doc("kept"));
    expect(composerText(next.window, OTHER_ADDRESS)).toEqual(doc("other"));
  });

  it("removes one window's canvas annotation and keeps another window's for the same chat", async () => {
    const annotationByWindow = Object.fromEntries(
      [
        ["w1", "c1"],
        ["w2", "c2"],
      ].map(([windowId, annotationId]) => [
        `traycer-gui-app:composer-canvas-annotations-by-task:${windowId}`,
        JSON.stringify({
          [chatDraftKey(ADDRESS)]: [canvasAnnotation(annotationId, null)],
        }),
      ]),
    );
    const main = await launchMain();
    const w1 = await openLegacyComposerWindow(main, "w1", annotationByWindow);
    const w1Drafts = w1.composer.useComposerDraftStore;
    expect(
      w1Drafts
        .getState()
        .drafts[chatDraftKey(ADDRESS)]?.browserAnnotations.map(
          (record) => record.annotationId,
        ),
    ).toEqual(["c1"]);
    w1Drafts.getState().removeBrowserAnnotation(ADDRESS, "c1");
    await main.flush();

    const relaunched = await relaunchAfterChromiumLoss(main, "w1");
    const { whenDraftRecordServed } =
      await import("@/lib/persist/desktop-drafts");
    await whenDraftRecordServed(COMPOSER_KEY);
    expect(
      relaunched.window.composer.useComposerDraftStore.getState().drafts[
        chatDraftKey(ADDRESS)
      ]?.browserAnnotations ?? [],
    ).toEqual([]);
    const w2 = await openDraftWindow(relaunched.main, "w2");
    const sibling = await import("@/lib/persist/desktop-drafts");
    await sibling.whenDraftRecordServed(COMPOSER_KEY);
    expect(
      w2.composer.useComposerDraftStore
        .getState()
        .drafts[chatDraftKey(ADDRESS)]?.browserAnnotations.map(
          (record) => record.annotationId,
        ),
    ).toEqual(["c2"]);
  });
});

describe("durable interview and new-agent drafts", () => {
  const ANSWER = {
    questionIdentity: "q-1",
    selected: ["Yes"],
    selectedOptionIndices: [0],
    otherText: "typed answer",
    otherSelected: true,
  };

  it("brings them back after Chromium loses its Local Storage", async () => {
    const main = await launchMain();
    const first = await openDraftWindow(main, "w1");
    first.interviews.useInterviewDraftStore
      .getState()
      .saveDraft(ADDRESS, "block-1", { pageIndex: 1, answers: [ANSWER] });
    first.newConversations.useNewConversationModalStore
      .getState()
      .setContent(ADDRESS.epicId, doc("new agent draft"));
    await main.flush();

    const next = await relaunchAfterChromiumLoss(main, "w1");
    expect(
      next.window.interviews.readInterviewDraftSnapshot(ADDRESS, "block-1")
        ?.answers,
    ).toEqual([ANSWER]);
    expect(
      next.window.newConversations.useNewConversationModalStore.getState()
        .draftPatchesByEpicId[ADDRESS.epicId]?.content,
    ).toEqual(doc("new agent draft"));
  });

  it("does not rewrite a mirrored new-agent draft with an image on restart", async () => {
    const main = await launchMain();
    const first = await openDraftWindow(main, "w1");
    const document: DraftDocument = {
      kind: "new-chat",
      draftId: "nc-host",
      target: { epicId: ADDRESS.epicId, chatId: null, blockId: null },
      revision: 4,
      lastTouchedAt: 100,
      workspace: null,
      ownerHostId: "host-a",
      origin: "own",
      adoption: { state: "adopted", hostId: "host-a" },
      publication: {
        status: "unpublished",
        lastPublishedAt: null,
        publishedRevision: null,
        halted: null,
      },
      supersedes: null,
      portable: {
        content: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [
                {
                  type: "imageAttachment",
                  attrs: {
                    contentHash: IMAGE_HASH,
                    mimeType: "image/png",
                    size: 12,
                  },
                },
              ],
            },
          ],
        },
        selection: { from: 1, to: 1 },
        runSettings: null,
        composerMode: "chat",
        blobHashes: [IMAGE_HASH],
        closed: false,
      },
    };
    expect(first.newConversations.applyNewChatHostDocument(document)).toBe(
      true,
    );
    await main.flush();
    const before = await readFile(
      join(main.directory, "new-conversation-drafts.json"),
      "utf8",
    );

    const next = await relaunchAfterChromiumLoss(main, "w1");
    const store = next.window.newConversations;
    expect(
      store.applyNewChatHostDocument({
        ...structuredClone(document),
        revision: 0,
        origin: "replica",
      }),
    ).toBe(true);
    expect(store.applyNewChatHostDocument(structuredClone(document))).toBe(
      true,
    );
    store.newChatDraftRememberSynced(
      document.draftId,
      document.revision,
      Number.POSITIVE_INFINITY,
    );
    await next.main.flush();
    expect(
      await readFile(
        join(next.main.directory, "new-conversation-drafts.json"),
        "utf8",
      ),
    ).toBe(before);
  });

  it("imports them from Local Storage once", async () => {
    window.localStorage.setItem(
      `traycer-gui-app:interview-drafts-by-task:${chatDraftKey(ADDRESS)}:block-1`,
      JSON.stringify({ pageIndex: 0, answers: [ANSWER], draftId: "iv-1" }),
    );
    window.localStorage.setItem(
      "traycer-gui-app:new-conversation-drafts",
      JSON.stringify({
        state: {
          draftPatchesByEpicId: {
            [ADDRESS.epicId]: { content: doc("from before"), draftId: "nc-1" },
          },
        },
        version: 1,
      }),
    );
    const main = await launchMain();
    const first = await openDraftWindow(main, "w1");
    expect(
      first.interviews.readInterviewDraftSnapshot(ADDRESS, "block-1")?.draftId,
    ).toBe("iv-1");
    expect(
      first.newConversations.useNewConversationModalStore.getState()
        .draftPatchesByEpicId[ADDRESS.epicId]?.content,
    ).toEqual(doc("from before"));
    expect(draftKeysInLocalStorage()).toEqual([]);

    const next = await relaunchAfterChromiumLoss(main, "w1");
    expect(
      next.window.interviews.readInterviewDraftSnapshot(ADDRESS, "block-1")
        ?.draftId,
    ).toBe("iv-1");
  });

  it.each(["chat", "terminal"])(
    "imports a 1.5.x new-agent draft kept in %s mode as the draft the window shows",
    async (composerMode) => {
      window.localStorage.setItem(
        "traycer-gui-app:new-conversation-drafts",
        JSON.stringify({
          state: {
            draftPatchesByEpicId: {
              [ADDRESS.epicId]: {
                content: doc("from 1.5.x"),
                selection: null,
                settings: null,
                composerMode,
                workspace: null,
                draftId: "nc-1",
              },
            },
          },
          version: 1,
        }),
      );
      const main = await launchMain();
      const { newConversations } = await openDraftWindow(main, "w1");
      const store = newConversations.useNewConversationModalStore;
      const shown = store.getState().draftPatchesByEpicId[ADDRESS.epicId];
      if (shown === undefined) throw new Error("the draft was not imported");
      expect(shown.content).toEqual(doc("from 1.5.x"));
      await main.flush();
      const file = join(main.directory, "new-conversation-drafts.json");
      const imported = await readFile(file, "utf8");
      expect(imported).toContain("from 1.5.x");
      expect(imported).not.toContain("composerMode");

      store.getState().setContent(ADDRESS.epicId, doc("edited"));
      await main.flush();
      const saved = await readFile(file, "utf8");
      expect(saved).toContain("edited");
      expect(saved).not.toContain("composerMode");
    },
  );

  it("removes a new-agent draft only when it is cleared", async () => {
    const main = await launchMain();
    const first = await openDraftWindow(main, "w1");
    const store = first.newConversations.useNewConversationModalStore;
    store.getState().setContent("epic-kept", doc("kept"));
    store.getState().setContent("epic-sent", doc("sent"));
    store.getState().clearDraft("epic-sent");
    // A read that drops a draft from memory removes nothing saved.
    store.setState({ draftPatchesByEpicId: {} });
    store.getState().setContent("epic-other", doc("other"));
    await main.flush();

    const next = await relaunchAfterChromiumLoss(main, "w1");
    const patches =
      next.window.newConversations.useNewConversationModalStore.getState()
        .draftPatchesByEpicId;
    expect(Object.keys(patches).toSorted()).toEqual([
      "epic-kept",
      "epic-other",
    ]);
  });
});

describe("durable bot box drafts", () => {
  it("brings a box draft back after Chromium loses its Local Storage, and keeps it through sign-out", async () => {
    const main = await launchMain();
    const first = await openDraftWindow(main, "w1");
    await readAccountBoxes(first, ACCOUNT_A);
    await typeInBox(first, "unsent to the bot");
    // Signing out retires the account: its drafts stay for its next sign-in.
    first.bots.useBotDraftsStore
      .getState()
      .retire(
        (kept) => kept ?? { text: "", content: null, seedId: 0, replyTo: null },
        null,
      );
    await main.flush();

    const next = await relaunchAfterChromiumLoss(main, "w1");
    expect(
      (await readAccountBoxes(next.window, ACCOUNT_A))[BOT]?.[ANCHOR]?.text,
    ).toBe("unsent to the bot");
  });

  it("serves another account's drafts to a window that switches to it", async () => {
    const main = await launchMain();
    const w1 = await openDraftWindow(main, "w1");
    await readAccountBoxes(w1, ACCOUNT_B);
    await typeInBox(w1, "b's draft");
    await main.flush();

    const w2 = await openDraftWindow(main, "w2");
    await readAccountBoxes(w2, ACCOUNT_A);
    w2.bots.useBotDraftsStore
      .getState()
      .retire(
        (kept) => kept ?? { text: "", content: null, seedId: 0, replyTo: null },
        { userId: ACCOUNT_B },
      );
    expect((await readAccountBoxes(w2, ACCOUNT_B))[BOT]?.[ANCHOR]?.text).toBe(
      "b's draft",
    );
  });

  it("keeps an image reference when Local Storage and IndexedDB are both lost", async () => {
    window.localStorage.setItem(
      `traycer-gui-app:bot-box-drafts:${ACCOUNT_A}`,
      JSON.stringify({
        state: {
          threadBoxes: {
            [BOT]: {
              [ANCHOR]: {
                text: "see",
                content: imageDoc(IMAGE_HASH, "w1"),
                seedId: 0,
                replyTo: null,
              },
            },
          },
        },
        version: 1,
      }),
    );
    const main = await launchMain();
    await openDraftWindow(main, "w1");
    await main.flush();
    // Chromium loses Local Storage and IndexedDB, the window's image store,
    // together; the next launch edits the box. The reference is written back
    // with the edit, for the bytes to come back to.
    Reflect.set(globalThis, "indexedDB", new IDBFactory());
    const next = await relaunchAfterChromiumLoss(main, "w1");
    await readAccountBoxes(next.window, ACCOUNT_A);
    await vi.waitFor(() => {
      expect(
        next.window.bots.useBotDraftsStore.getState().boxesReading,
      ).toEqual({});
    });
    await typeInBox(next.window, "see more");
    await next.main.flush();

    await next.main.quit();
    const record = await readFile(
      join(next.main.directory, "bot-box-drafts-by-account.json"),
      "utf8",
    );
    expect(record).toContain(IMAGE_HASH);
    expect(record).toContain("see more");
  });
});

describe("image roots of every account and window", () => {
  it("roots another account's bot image and another window's canvas image", async () => {
    window.localStorage.setItem(
      `traycer-gui-app:bot-box-drafts:${ACCOUNT_B}`,
      JSON.stringify({
        state: {
          threadBoxes: {
            [BOT]: {
              [ANCHOR]: {
                text: "",
                content: imageDoc(OTHER_IMAGE_HASH, "w2"),
                seedId: 0,
                replyTo: null,
              },
            },
          },
        },
        version: 1,
      }),
    );
    window.localStorage.setItem(
      "traycer-gui-app:composer-canvas-annotations-by-task:w2",
      JSON.stringify({
        [chatDraftKey(ADDRESS)]: [canvasAnnotation("c2", WINDOW_IMAGE_HASH)],
      }),
    );
    const main = await launchMain();
    const w1 = await openDraftWindow(main, "w1");
    await readAccountBoxes(w1, ACCOUNT_A);
    const roots = w1.budget.landingLiveImageRootHashes();
    expect(roots.has(OTHER_IMAGE_HASH)).toBe(true);
    expect(roots.has(WINDOW_IMAGE_HASH)).toBe(true);
  });
});
