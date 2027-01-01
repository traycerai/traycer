/**
 * What becomes of words typed after the first Send left, and of a send the host
 * answers with a mismatch: both move the draft's words into the chat they
 * belong to. Over the rig in `first-send-test-support.ts`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { File as NodeFile } from "node:buffer";
import { IDBObjectStore as FakeIDBObjectStore } from "fake-indexeddb";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatDraft } from "@/stores/task-bots/chat-draft-store";
import {
  BOT,
  BOT_TARGET,
  type Dispatch,
  EPIC,
  HOST,
  type Rig,
  THREAD_TARGET,
  USER,
  SETTINGS,
  created,
  doc,
  held,
  rig,
  sendOf,
  stored,
  typed,
  startFirstSendTest,
} from "./first-send-test-support";

beforeEach(startFirstSendTest);

async function prepareSentDraftQueue(draft: ChatDraft, text: string) {
  // Load these from the same fresh module graph as `sendOf`: that is the
  // renderer window whose durable handoff this first send is moving.
  const handoffs = await import("@/stores/epics/initial-chat-handoff-store");
  const scope = {
    hostId: HOST,
    userId: USER,
    epicId: EPIC,
    sentDraftId: draft.id,
  };
  handoffs.openSentDraft({
    ...scope,
    draftId: draft.id,
    chatId: draft.chatId,
    content: draft.content,
    browserAnnotations: [],
    settings: SETTINGS,
    worktreeIntent: null,
    messageId: draft.messageId,
    clientActionId: draft.clientActionId,
    createdAt: 1,
  });
  const key = handoffs.initialChatHandoffKey(scope);
  const preview = handoffs.useInitialChatHandoffStore
    .getState()
    .sentDrafts.get(draft.id);
  if (!preview) throw new Error("Missing opening");
  expect(
    handoffs.saveSentDraftQueue({
      ...preview,
      ...scope,
      key,
      status: "sending",
      followUps: [
        {
          text,
          content: doc(text),
          messageId: "second",
          clientActionId: "second-action",
        },
      ],
    }),
  ).toBe(true);
  return { handoffs, scope, key };
}

describe("an edit made while the first Send is out", () => {
  it("keeps the sent picture only for the confirmed thread, even after another edit", async () => {
    const r = await rig();
    const { chatPictureScope, withSentPictures, clearSentPictures } =
      await import("@/lib/attachments/sent-chat-pictures");
    const { sha256Hex } = await import("@/lib/composer/landing-image-store");
    const { bytesToBase64 } = await import("@/lib/composer/image-base64");
    const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1]);
    const hash = await sha256Hex(bytes);
    const draft = await r.store.createChatDraft(
      {
        ...THREAD_TARGET,
        thread: { botChatId: BOT, anchorMessageId: "m-1", anchorAt: 3 },
      },
      null,
    );
    await r.store.editChatDraft(draft, {
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "imageAttachment",
                attrs: {
                  id: "one",
                  fileName: "one.png",
                  mimeType: "image/png",
                  b64content: bytesToBase64(bytes),
                },
              },
            ],
          },
        ],
      },
    });
    const { dispatch, started, answer } = held();
    const sending = sendOf(r, await stored(r, draft), dispatch);
    await started;
    const read = (chatId: string) =>
      withSentPictures({
        scopeKey: chatPictureScope({ hostId: HOST, epicId: EPIC, chatId }),
        fetch: () => Promise.reject(new Error("still missing")),
      }).fetch(hash, new AbortController().signal);
    await expect(read(draft.chatId)).rejects.toThrow("still missing");
    await r.store.editChatDraft(await stored(r, draft), {
      content: doc("the next message"),
    });
    answer({ chatId: "existing-thread", resolution: "appended" });
    await sending;
    await expect(read(draft.chatId)).rejects.toThrow("still missing");
    await expect(read("existing-thread")).resolves.toEqual({
      bytes,
      mediaType: "image/png",
    });
    clearSentPictures();
  });

  it("keeps the queued text on its stable sent draft when an anchored thread redirects", async () => {
    const r = await rig();
    const anchor = await r.store.createChatDraft(
      {
        ...THREAD_TARGET,
        thread: { botChatId: BOT, anchorMessageId: "m-1", anchorAt: 3 },
      },
      null,
    );
    await r.store.editChatDraft(anchor, { content: doc("thread words") });
    const draft = await stored(r, anchor);
    const { dispatch, started, answer } = held();
    const sending = sendOf(r, draft, dispatch);
    await started;
    const submittedRevision = (await stored(r, draft)).submission?.revision;
    const { handoffs, scope, key } = await prepareSentDraftQueue(
      draft,
      "follow the redirected thread",
    );

    answer({ chatId: "redirected-thread", resolution: "appended" });
    await sending;

    const after = await stored(r, draft);
    expect(after.id).toBe(draft.id);
    expect(after.destination).toBe("redirected-thread");
    expect(after.submission?.request.chatId).toBe(draft.chatId);
    expect(after.submission?.revision).toBe(submittedRevision);
    expect(
      handoffs.selectSentDraftQueue(
        handoffs.useInitialChatHandoffStore.getState(),
        scope,
        "redirected-thread",
      ),
    ).toMatchObject({
      key,
      sentDraftId: draft.id,
      chatId: "redirected-thread",
      followUps: [{ text: "follow the redirected thread" }],
    });
  });

  it("returns queued words and a later edit if readiness is lost before the first RPC", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "opening");
    const box = await import("@/lib/bots-in-tasks/sent-draft-box");
    box.takeSentText(draft, draft.content);
    const pause = Promise.withResolvers<void>();
    const claimed = Promise.withResolvers<void>();
    const sending = r.send.sendChatDraft(draft, {
      settings: null,
      showsAnotherPick: false,
      shownPayer: null,
      chatWasMade: () => Promise.reject(new Error("not asked")),
      threadIsAway: false,
      workspaceMode: null,
      flushLocalDraft: null,
      readPendingEdit: (latest, destination) =>
        box.laterEdit(draft, latest, destination),
      onFlushError: null,
      dispatch: async () => {
        claimed.resolve();
        await pause.promise;
        throw new r.send.FirstSendValidationError(
          "Check the model before sending.",
        );
      },
    });
    await claimed.promise;
    const { handoffs, scope } = await prepareSentDraftQueue(draft, "queued");
    box.writeLaterText(draft.id, doc("editing"));
    pause.resolve();
    await sending;
    const saved = await stored(r, draft);
    expect(saved.submission).toBeNull();
    expect(saved.issue).toBeNull();
    expect(saved.content.content).toEqual([
      ...(doc("opening").content ?? []),
      ...(doc("queued").content ?? []),
      ...(doc("editing").content ?? []),
    ]);
    expect(
      handoffs.selectSentDraftQueue(
        handoffs.useInitialChatHandoffStore.getState(),
        scope,
        draft.chatId,
      ),
    ).toBeNull();
    box.forgetSentText(draft.id);
  });

  it("keeps a real follow-up queue through refused creation, reload and Retry", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "thread words");
    const { dispatch, started, answer } = held();
    const sending = sendOf(r, draft, dispatch);
    await started;
    const { handoffs, scope, key } = await prepareSentDraftQueue(
      draft,
      "keep this behind the first message",
    );

    answer({
      chatId: draft.chatId,
      refusal: {
        kind: "local-store-unavailable",
        message: "The store is closed.",
        remedy: "Reopen it.",
      },
    });
    await sending;
    const beforeRetry = handoffs.selectSentDraftQueue(
      handoffs.useInitialChatHandoffStore.getState(),
      scope,
      draft.chatId,
    );
    expect(beforeRetry).toMatchObject({
      key,
      sentDraftId: draft.id,
      status: "sending",
      followUps: [{ text: "keep this behind the first message" }],
    });

    await handoffs.useInitialChatHandoffStore.persist.rehydrate();
    const afterReload = handoffs.selectSentDraftQueue(
      handoffs.useInitialChatHandoffStore.getState(),
      scope,
      draft.chatId,
    );
    expect(afterReload).toEqual(beforeRetry);

    const retry = held();
    const retrying = sendOf(r, await stored(r, draft), retry.dispatch);
    await retry.started;
    retry.answer({ chatId: draft.chatId, resolution: "created" });
    await retrying;
    expect(
      handoffs.selectSentDraftQueue(
        handoffs.useInitialChatHandoffStore.getState(),
        scope,
        draft.chatId,
      ),
    ).toMatchObject({
      key,
      sentDraftId: draft.id,
      followUps: [{ text: "keep this behind the first message" }],
    });
  });

  it("is kept unsent, and the sent message stays the one that was frozen", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "sent words");
    const { dispatch, started, answer } = held();
    const sending = sendOf(r, draft, dispatch);
    await started;

    await r.store.editChatDraft(await stored(r, draft), {
      content: doc("sent words, then more"),
    });
    answer({ chatId: draft.chatId, resolution: "created" });
    await sending;

    const after = await stored(r, draft);
    expect(after.content).toEqual(doc("sent words, then more"));
    expect(after.submission?.request.initialMessage?.content).toEqual(
      doc("sent words"),
    );
    expect(after.destination).toBe(draft.chatId);
    expect(after.issue).toMatchObject({ code: "unsent", retryable: false });
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it("is not sent again by a press once the sent chat is the draft's destination", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "sent words");
    const { dispatch, started, answer } = held();
    const sending = sendOf(r, draft, dispatch);
    await started;
    await r.store.editChatDraft(await stored(r, draft), {
      content: doc("sent words, then more"),
    });
    answer({ chatId: draft.chatId, resolution: "created" });
    await sending;
    const again = vi.fn<Dispatch>(created(draft));

    await sendOf(r, await stored(r, draft), again);

    expect(again).not.toHaveBeenCalled();
  });

  it("awaits flushLocalDraft after dispatch resolves and before recordOutcome compares revisions", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "sent words");
    const flushing = Promise.withResolvers<void>();
    const allowFlush = Promise.withResolvers<void>();

    const sending = r.send.sendChatDraft(draft, {
      settings: null,
      showsAnotherPick: false,
      shownPayer: null,
      chatWasMade: () => Promise.reject(new Error("not asked")),
      threadIsAway: false,
      workspaceMode: null,
      flushLocalDraft: async () => {
        flushing.resolve();
        await allowFlush.promise;
        await r.store.editChatDraft(await stored(r, draft), {
          content: doc("sent words, then more"),
        });
      },
      readPendingEdit: null,
      onFlushError: null,
      dispatch: created(draft),
    });

    await flushing.promise;
    expect((await stored(r, draft)).destination).toBeNull();
    allowFlush.resolve();
    await sending;

    const after = await stored(r, draft);
    expect(after.destination).toBe(draft.chatId);
    expect(after.content).toEqual(doc("sent words, then more"));
    expect(after.issue).toMatchObject({ code: "unsent", retryable: false });
  });

  it("folds an unpersisted edit from readPendingEdit atomically and saves the receipt even when flushLocalDraft rejects", async () => {
    const r = await rig();

    // Unpersisted keystroke remaining after flushLocalDraft resolves.
    const draftMidFlush = await typed(r, THREAD_TARGET, "sent words");
    const markSavedMidFlush = vi.fn();
    await r.send.sendChatDraft(draftMidFlush, {
      settings: null,
      showsAnotherPick: false,
      shownPayer: null,
      chatWasMade: () => Promise.reject(new Error("not asked")),
      threadIsAway: false,
      workspaceMode: null,
      flushLocalDraft: () => Promise.resolve(),
      readPendingEdit: () => ({
        content: doc("typed during flush"),
        selection: { from: 2, to: 2 },
        markSaved: markSavedMidFlush,
      }),
      onFlushError: vi.fn(),
      dispatch: created(draftMidFlush),
    });
    const afterMidFlush = await stored(r, draftMidFlush);
    expect(afterMidFlush.destination).toBe(draftMidFlush.chatId);
    expect(afterMidFlush.content).toEqual(doc("typed during flush"));
    expect(afterMidFlush.issue).toMatchObject({
      code: "unsent",
      retryable: false,
    });
    expect(markSavedMidFlush).toHaveBeenCalledTimes(1);

    // Rejected flushLocalDraft while readPendingEdit still holds an edit.
    const draftRejectedWithEdit = await typed(r, THREAD_TARGET, "sent words");
    const markSavedRejected = vi.fn();
    const onFlushErrorWithEdit = vi.fn();
    await r.send.sendChatDraft(draftRejectedWithEdit, {
      settings: null,
      showsAnotherPick: false,
      shownPayer: null,
      chatWasMade: () => Promise.reject(new Error("not asked")),
      threadIsAway: false,
      workspaceMode: null,
      flushLocalDraft: () => Promise.reject(new Error("save failed")),
      readPendingEdit: () => ({
        content: doc("unsaved after flush error"),
        selection: null,
        markSaved: markSavedRejected,
      }),
      onFlushError: onFlushErrorWithEdit,
      dispatch: created(draftRejectedWithEdit),
    });
    const afterRejectedWithEdit = await stored(r, draftRejectedWithEdit);
    expect(afterRejectedWithEdit.destination).toBe(
      draftRejectedWithEdit.chatId,
    );
    expect(afterRejectedWithEdit.content).toEqual(
      doc("unsaved after flush error"),
    );
    expect(afterRejectedWithEdit.issue).toMatchObject({
      code: "unsent",
      retryable: false,
    });
    expect(markSavedRejected).toHaveBeenCalledTimes(1);
    expect(onFlushErrorWithEdit).not.toHaveBeenCalled();

    // Rejected flushLocalDraft with nothing left to fold notifies onFlushError.
    const draftRejectedEmpty = await typed(r, THREAD_TARGET, "sent words");
    const onFlushErrorEmpty = vi.fn();
    await r.send.sendChatDraft(draftRejectedEmpty, {
      settings: null,
      showsAnotherPick: false,
      shownPayer: null,
      chatWasMade: () => Promise.reject(new Error("not asked")),
      threadIsAway: false,
      workspaceMode: null,
      flushLocalDraft: () => Promise.reject(new Error("save failed")),
      readPendingEdit: () => null,
      onFlushError: onFlushErrorEmpty,
      dispatch: created(draftRejectedEmpty),
    });
    const afterRejectedEmpty = await stored(r, draftRejectedEmpty);
    expect(afterRejectedEmpty.destination).toBe(draftRejectedEmpty.chatId);
    expect(afterRejectedEmpty.issue).toBeNull();
    expect(onFlushErrorEmpty).toHaveBeenCalledTimes(1);
  });
});

describe("a later edit once the sent chat is here", () => {
  it("moves into the sent chat's message box, and the draft points at the chat", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "sent words");
    const { newEmptyEpicSession } =
      await import("@/stores/epics/open-epic/test-support/empty-epic-session");
    const { chatRow } = await import("./start-thread-harness");
    const epic = newEmptyEpicSession(EPIC, HOST).handle;
    const state = epic.store.getState();
    state.applyChatRecords(
      [
        chatRow(BOT, {}, HOST),
        chatRow(
          draft.chatId,
          { chatKind: "thread", threadOf: BOT, parentChatId: BOT },
          HOST,
        ),
      ].map((row) => ({ ...row, ownerUserId: USER })),
      state.peekChatIngestSeq(),
    );
    const { dispatch, started, answer } = held();
    const sending = sendOf(r, draft, dispatch);
    await started;
    await r.store.editChatDraft(await stored(r, draft), {
      content: doc("sent words, then more"),
    });

    answer({ chatId: draft.chatId, resolution: "created" });
    await sending;

    const after = await stored(r, draft);
    expect(after.destination).toBe(draft.chatId);
    const { readComposerDraftSnapshot } =
      await import("@/stores/composer/composer-draft-store");
    expect(
      readComposerDraftSnapshot({ epicId: EPIC, chatId: draft.chatId }).content,
    ).toEqual(doc("sent words, then more"));
  });
});

describe("recovering a later edit after the sent chat's row arrives", () => {
  const DOCUMENT_BYTES = new Uint8Array([1, 2, 3, 4]);

  beforeEach(() => {
    // The draft store's copy of jsdom's own File loses its bytes.
    vi.stubGlobal("File", NodeFile);
  });

  /** A local file whose hash is the real digest of its bytes. */
  async function file(
    name: string,
    bytes: Uint8Array<ArrayBuffer>,
  ): Promise<ChatDraft["files"][number]> {
    const { sha256Hex } = await import("@/lib/composer/landing-image-store");
    return {
      hash: await sha256Hex(bytes),
      fileName: name,
      mediaType: "text/plain",
      file: new File([bytes], name, { type: "text/plain" }),
    };
  }

  function withAttachment(
    text: string,
    attached: ChatDraft["files"][number],
  ): JsonContent {
    return {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text },
            {
              type: "fileAttachment",
              attrs: {
                id: `node-${attached.fileName}`,
                hash: attached.hash,
                fileName: attached.fileName,
                mediaType: attached.mediaType,
                size: attached.file.size,
                uploadState: null,
              },
            },
          ],
        },
      ],
    };
  }

  const messages = [
    "Choose another account to continue.",
    "Another account pays for this chat. Check the account, then try again.",
  ];
  describe.each([
    ["PROFILE_NOT_FOUND", "a thread", THREAD_TARGET],
    ["RPC_ERROR", "a new bot", BOT_TARGET],
  ] as const)(
    "a first message refused with %s, from %s",
    (code, _from, target) => {
      it.each(messages)(
        "returns files and follow-ups with the reason %s",
        async (message) => {
          const r = await rig();
          const attachment = await file("notes.txt", DOCUMENT_BYTES);
          const opening = withAttachment("opening", attachment);
          const draft = await typed(r, target, "opening");
          const settings = {
            ...SETTINGS,
            harnessId: "traycer" as const,
            profileId: "traycer:team:team-a",
          };
          await r.store.editChatDraft(draft, {
            content: opening,
            files: [attachment],
          });
          await r.store.recordDraftPick(draft, settings, settings, true);
          const current = await stored(r, draft);
          const box = await import("@/lib/bots-in-tasks/sent-draft-box");
          box.takeSentText(current, opening);
          const sending = (row: ChatDraft, dispatch: Dispatch) =>
            r.send.sendChatDraft(row, {
              settings: row.settings,
              showsAnotherPick: false,
              shownPayer: null,
              threadIsAway: false,
              workspaceMode: target.thread === null ? "folderless" : null,
              flushLocalDraft: null,
              chatWasMade: () => Promise.reject(new Error("not asked")),
              readPendingEdit: (latest, destination) =>
                box.laterEdit(row, latest, destination),
              onFlushError: null,
              dispatch,
            });
          await sending(current, async () => {
            await prepareSentDraftQueue(current, "queued");
            box.writeLaterText(current.id, doc("editing"));
            throw new r.messenger.HostRpcError({
              code,
              message,
              method: "epic.createChat",
              requestId: "r",
              fatalDetails: null,
            });
          });
          const saved = await stored(r, draft);
          expect(saved).toMatchObject({
            submission: null,
            issue: { message, retryable: true },
            files: [{ hash: attachment.hash, fileName: "notes.txt" }],
          });
          expect(saved.content.content).toEqual([
            ...(opening.content ?? []),
            ...(doc("queued").content ?? []),
            ...(doc("editing").content ?? []),
          ]);
          const next = { ...settings, profileId: "traycer:team:team-b" };
          await r.store.recordDraftPick(
            saved,
            { profileId: next.profileId },
            next,
            true,
          );
          const ready = await stored(r, draft);
          expect(ready.issue).toBeNull();
          const create = vi.fn(created(ready));
          await sending(ready, create);
          expect(create.mock.calls).toMatchObject([
            [
              {
                settings: { profileId: next.profileId },
                initialMessage: {
                  settings: { profileId: next.profileId },
                  accountContext: { type: "TEAM", teamId: "team-b" },
                },
              },
            ],
          ]);
        },
      );
      it("keeps the existing outcome for another host sentence", async () => {
        const r = await rig();
        const draft = await typed(r, THREAD_TARGET, "opening");
        await sendOf(r, draft, () =>
          Promise.reject(
            new r.messenger.HostRpcError({
              code,
              message: "Another problem",
              method: "epic.createChat",
              requestId: "r",
              fatalDetails: null,
            }),
          ),
        );
        const saved = await stored(r, draft);
        expect(saved.submission).not.toBeNull();
        expect(saved.issue).toEqual({
          code,
          retryable: code === "RPC_ERROR",
          message:
            code === "RPC_ERROR"
              ? "Couldn't send the message. Try again."
              : "Couldn't send the message.",
        });
      });
    },
  );

  /** A draft edited while its first Send was out, answered before its chat's row is here. */
  async function sentThenEdited(
    r: Rig,
    extra: Partial<ChatDraft>,
    content: JsonContent,
  ) {
    const draft = await typed(r, THREAD_TARGET, "sent words");
    const { dispatch, started, answer } = held();
    const sending = sendOf(r, draft, dispatch);
    await started;
    await r.store.editChatDraft(await stored(r, draft), {
      content,
      ...extra,
    });
    answer({ chatId: draft.chatId, resolution: "created" });
    await sending;
    return draft;
  }

  async function rowArrives(draft: ChatDraft, owner: string): Promise<void> {
    const { newEmptyEpicSession } =
      await import("@/stores/epics/open-epic/test-support/empty-epic-session");
    const { chatRow } = await import("./start-thread-harness");
    const epic = newEmptyEpicSession(EPIC, HOST).handle;
    const state = epic.store.getState();
    state.applyChatRecords(
      [
        chatRow(BOT, {}, HOST),
        chatRow(
          draft.chatId,
          { chatKind: "thread", threadOf: BOT, parentChatId: BOT },
          HOST,
        ),
      ].map((row) => ({
        ...row,
        ownerUserId: owner,
        origin: owner === USER ? ("own" as const) : ("foreign" as const),
      })),
      state.peekChatIngestSeq(),
    );
  }

  it("keeps the destination and the unsent edit while no row is here", async () => {
    const r = await rig();
    const draft = await sentThenEdited(r, {}, doc("sent words, then more"));

    const after = await stored(r, draft);
    expect(after.destination).toBe(draft.chatId);
    expect(after.content).toEqual(doc("sent words, then more"));
    expect(after.issue).toMatchObject({ code: "unsent" });
  });

  it("moves the edit into the sent chat once the row is here, and leaves no issue", async () => {
    const r = await rig();
    const draft = await sentThenEdited(r, {}, doc("sent words, then more"));
    await rowArrives(draft, USER);

    await r.send.recoverChatDraft(await stored(r, draft), {
      flushLocalDraft: null,
      readPendingEdit: null,
    });

    const after = await stored(r, draft);
    expect(after.destination).toBe(draft.chatId);
    expect(after.issue).toBeNull();
    const { readComposerDraftSnapshot } =
      await import("@/stores/composer/composer-draft-store");
    expect(
      readComposerDraftSnapshot({ epicId: EPIC, chatId: draft.chatId }).content,
    ).toEqual(doc("sent words, then more"));
  });

  it("keeps on this device the files the edit still names, held while the edit moves", async () => {
    const r = await rig();
    const kept = await file("notes.txt", DOCUMENT_BYTES);
    const removed = await file("removed.txt", new Uint8Array([5, 5, 5]));
    const edited = withAttachment("sent words, then more", kept);
    const draft = await sentThenEdited(r, { files: [kept, removed] }, edited);
    await rowArrives(draft, USER);
    const images = await import("@/lib/composer/landing-image-store");
    const { markLandingDraftsReady } =
      await import("@/lib/composer/landing-image-gc");
    const { keptBySweep } =
      await import("@/lib/composer/__tests__/draft-file-sweep");
    markLandingDraftsReady();
    const sweptWhileMoving: boolean[] = [];

    await r.send.recoverChatDraft(await stored(r, draft), {
      flushLocalDraft: async () => {
        sweptWhileMoving.push(await keptBySweep(kept.hash));
      },
      readPendingEdit: null,
    });

    expect(sweptWhileMoving).toEqual([true]);
    const onDevice = await images.getImageBytes(kept.hash);
    expect(Array.from(onDevice ?? [])).toEqual(Array.from(DOCUMENT_BYTES));
    expect(await images.getImageBytes(removed.hash)).toBeUndefined();
    const { readComposerDraftSnapshot } =
      await import("@/stores/composer/composer-draft-store");
    expect(
      readComposerDraftSnapshot({ epicId: EPIC, chatId: draft.chatId }).content,
    ).toEqual(edited);
    expect((await stored(r, draft)).issue).toBeNull();
  });

  it("leaves the text where it was when the device refuses a file, and moves it on the next transfer", async () => {
    const r = await rig();
    const attached = await file("notes.txt", DOCUMENT_BYTES);
    const edited = withAttachment("sent words, then more", attached);
    const draft = await sentThenEdited(r, { files: [attached] }, edited);
    await rowArrives(draft, USER);
    const { readComposerDraftSnapshot } =
      await import("@/stores/composer/composer-draft-store");
    const address = { epicId: EPIC, chatId: draft.chatId };
    // The file's write is the transfer's first one.
    vi.spyOn(FakeIDBObjectStore.prototype, "put").mockImplementationOnce(() => {
      throw new DOMException("no room", "QuotaExceededError");
    });

    await r.send.recoverChatDraft(await stored(r, draft), null);

    const after = await stored(r, draft);
    expect(after.issue).toMatchObject({ code: "unsent" });
    expect(after.content).toEqual(edited);
    expect(readComposerDraftSnapshot(address).content).not.toEqual(edited);

    await r.send.recoverChatDraft(after, null);

    expect(readComposerDraftSnapshot(address).content).toEqual(edited);
    expect((await stored(r, draft)).issue).toBeNull();
  });

  it("restores a crop's bytes under its hash when it moves the edit", async () => {
    const r = await rig();
    const images = await import("@/lib/composer/landing-image-store");
    const bytes = new Uint8Array([9, 8, 7, 6, 5]);
    const hash = await images.sha256Hex(bytes);
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    const draft = await sentThenEdited(
      r,
      {
        browserAnnotations: [
          {
            kind: "browser-annotation",
            annotationId: "annotation-1",
            source: {
              kind: "canvas",
              artifactId: "artifact-1",
              boardPath: "board.canvas",
              canvasPage: null,
              artifactTitle: "Board",
            },
            capturedAt: 1,
            comment: "look here",
            counts: { elements: 0, regions: 0, strokes: 0 },
            elements: [],
            imageFileName: "crop.png",
            imageHash: hash,
            droppedElementCount: 0,
          },
        ],
        crops: [
          {
            id: "crop-1",
            fileName: "crop.png",
            mimeType: "image/png",
            size: bytes.byteLength,
            b64content: btoa(binary),
            hash,
          },
        ],
      },
      doc("sent words, then more"),
    );
    await rowArrives(draft, USER);

    await r.send.recoverChatDraft(await stored(r, draft), {
      flushLocalDraft: null,
      readPendingEdit: null,
    });

    expect(await images.getImageBytes(hash)).toEqual(bytes);
    const { readComposerDraftSnapshot } =
      await import("@/stores/composer/composer-draft-store");
    expect(
      readComposerDraftSnapshot({ epicId: EPIC, chatId: draft.chatId })
        .browserAnnotations,
    ).toEqual([
      expect.objectContaining({
        annotationId: "annotation-1",
        imageHash: hash,
      }),
    ]);
    expect((await stored(r, draft)).issue).toBeNull();
  });

  it("is safe to run again once it has completed", async () => {
    const r = await rig();
    const draft = await sentThenEdited(r, {}, doc("sent words, then more"));
    await rowArrives(draft, USER);
    await r.send.recoverChatDraft(await stored(r, draft), {
      flushLocalDraft: null,
      readPendingEdit: null,
    });

    await r.send.recoverChatDraft(await stored(r, draft), {
      flushLocalDraft: null,
      readPendingEdit: null,
    });

    const after = await stored(r, draft);
    expect(after.issue).toBeNull();
    expect(after.destination).toBe(draft.chatId);
  });

  it("keeps the edit on the draft when the row belongs to another account", async () => {
    const r = await rig();
    const draft = await sentThenEdited(r, {}, doc("sent words, then more"));
    await rowArrives(draft, "someone-else");

    await r.send.recoverChatDraft(await stored(r, draft), {
      flushLocalDraft: null,
      readPendingEdit: null,
    });

    const after = await stored(r, draft);
    expect(after.content).toEqual(doc("sent words, then more"));
    expect(after.issue).not.toBeNull();
  });
});

describe("a send the host answers with a mismatch", () => {
  const EXISTING = "existing-thread";

  async function mismatchedTo(
    r: Rig,
    draft: ChatDraft,
    destination: { epicId: string; chatId: string },
  ): Promise<void> {
    await sendOf(r, draft, () =>
      Promise.resolve({
        chatId: draft.chatId,
        refusal: {
          kind: "mismatch" as const,
          message: "That message was already sent.",
          remedy: "Open the thread it went to.",
          destination,
        },
      }),
    );
  }

  it("moves the draft's words into a destination this account owns here, and points the draft at it", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "my words");
    const { newEmptyEpicSession } =
      await import("@/stores/epics/open-epic/test-support/empty-epic-session");
    const { chatRow } = await import("./start-thread-harness");
    const epic = newEmptyEpicSession(EPIC, HOST).handle;
    const state = epic.store.getState();
    state.applyChatRecords(
      [
        chatRow(BOT, {}, HOST),
        chatRow(
          EXISTING,
          { chatKind: "thread", threadOf: BOT, parentChatId: BOT },
          HOST,
        ),
      ].map((row) => ({ ...row, ownerUserId: USER })),
      state.peekChatIngestSeq(),
    );

    await mismatchedTo(r, draft, { epicId: EPIC, chatId: EXISTING });

    const after = await stored(r, draft);
    expect(after.destination).toBe(EXISTING);
    const { readComposerDraftSnapshot } =
      await import("@/stores/composer/composer-draft-store");
    expect(
      readComposerDraftSnapshot({ epicId: EPIC, chatId: EXISTING }).content,
    ).toEqual(doc("my words"));
  });

  it("keeps the draft where it is, with the host's reason, when the destination is not one this account may write to here", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "my words");

    await mismatchedTo(r, draft, { epicId: EPIC, chatId: EXISTING });

    const after = await stored(r, draft);
    expect(after.destination).toBeNull();
    expect(after.issue).toMatchObject({ code: "mismatch", retryable: false });
    expect(after.content).toEqual(doc("my words"));
    const { readComposerDraftSnapshot } =
      await import("@/stores/composer/composer-draft-store");
    expect(
      readComposerDraftSnapshot({ epicId: EPIC, chatId: EXISTING }).content,
    ).not.toEqual(doc("my words"));
  });

  it("preserves a same-task mismatch while its row is missing or unowned, then transfers once an owned row arrives", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "my words");

    await mismatchedTo(r, draft, { epicId: EPIC, chatId: EXISTING });

    const pending = await stored(r, draft);
    expect(pending.destination).toBeNull();
    expect(pending.issue).toMatchObject({ code: "mismatch", retryable: false });
    expect(pending.transfer).toEqual({ epicId: EPIC, chatId: EXISTING });
    expect(r.store.keepClosedDraft(pending)).toBe(true);
    await r.store.closeChatDraft(USER, draft.id);
    expect(await r.store.readChatDraft(USER, draft.id)).toBeDefined();

    const { newEmptyEpicSession } =
      await import("@/stores/epics/open-epic/test-support/empty-epic-session");
    const { chatRow } = await import("./start-thread-harness");
    const { readComposerDraftSnapshot } =
      await import("@/stores/composer/composer-draft-store");
    const epic = newEmptyEpicSession(EPIC, HOST).handle;
    const state = epic.store.getState();
    state.applyChatRecords(
      [
        chatRow(BOT, {}, HOST),
        {
          ...chatRow(
            EXISTING,
            { chatKind: "thread", threadOf: BOT, parentChatId: BOT },
            HOST,
          ),
          ownerUserId: "someone-else",
          origin: "foreign" as const,
        },
      ],
      state.peekChatIngestSeq(),
    );

    await r.send.recoverChatDraft(await stored(r, draft), null);
    expect(
      readComposerDraftSnapshot({ epicId: EPIC, chatId: EXISTING }).content,
    ).not.toEqual(doc("my words"));
    expect(await stored(r, draft)).toMatchObject({
      destination: null,
      transfer: { epicId: EPIC, chatId: EXISTING },
    });

    state.applyChatRecords(
      [
        {
          ...chatRow(
            EXISTING,
            { chatKind: "thread", threadOf: BOT, parentChatId: BOT },
            HOST,
          ),
          ownerUserId: USER,
          origin: "own" as const,
        },
      ],
      state.peekChatIngestSeq(),
    );

    await r.send.recoverChatDraft(await stored(r, draft), null);
    expect(
      readComposerDraftSnapshot({ epicId: EPIC, chatId: EXISTING }).content,
    ).toEqual(doc("my words"));
    expect(await stored(r, draft)).toMatchObject({
      destination: EXISTING,
      transfer: null,
      issue: null,
    });
  });

  it("transfers a cross-task mismatch without replacing destination, keeping transfer pending until recoverable", async () => {
    const OTHER_EPIC = "other-task";
    const LATER = "later-thread";
    const r = await rig();
    const { newEmptyEpicSession } =
      await import("@/stores/epics/open-epic/test-support/empty-epic-session");
    const { chatRow } = await import("./start-thread-harness");
    const { readComposerDraftSnapshot, useComposerDraftStore } =
      await import("@/stores/composer/composer-draft-store");
    const otherEpic = newEmptyEpicSession(OTHER_EPIC, HOST).handle;
    const otherState = otherEpic.store.getState();
    otherState.applyChatRecords(
      [
        chatRow(BOT, {}, HOST),
        chatRow(
          EXISTING,
          { chatKind: "thread", threadOf: BOT, parentChatId: BOT },
          HOST,
        ),
      ].map((row) => ({ ...row, ownerUserId: USER })),
      otherState.peekChatIngestSeq(),
    );

    const immediate = await typed(r, THREAD_TARGET, "first cross words");
    await mismatchedTo(r, immediate, { epicId: OTHER_EPIC, chatId: EXISTING });

    expect(
      readComposerDraftSnapshot({ epicId: OTHER_EPIC, chatId: EXISTING })
        .content,
    ).toEqual(doc("first cross words"));
    expect(await stored(r, immediate)).toMatchObject({
      destination: null,
      transfer: null,
      issue: { code: "mismatch", retryable: false },
    });

    const deferred = await typed(r, THREAD_TARGET, "second cross words");
    await mismatchedTo(r, deferred, { epicId: OTHER_EPIC, chatId: LATER });

    const pending = await stored(r, deferred);
    expect(pending.destination).toBeNull();
    expect(pending.transfer).toEqual({ epicId: OTHER_EPIC, chatId: LATER });
    expect(r.store.keepClosedDraft(pending)).toBe(true);

    otherState.applyChatRecords(
      [
        {
          ...chatRow(
            LATER,
            { chatKind: "thread", threadOf: BOT, parentChatId: BOT },
            HOST,
          ),
          ownerUserId: USER,
          origin: "own" as const,
        },
      ],
      otherState.peekChatIngestSeq(),
    );
    useComposerDraftStore
      .getState()
      .setSnapshot(
        { epicId: OTHER_EPIC, chatId: LATER },
        doc("occupied"),
        null,
      );

    await r.send.recoverChatDraft(await stored(r, deferred), null);
    expect(
      readComposerDraftSnapshot({ epicId: OTHER_EPIC, chatId: LATER }).content,
    ).toEqual(doc("occupied"));
    expect((await stored(r, deferred)).transfer).toEqual({
      epicId: OTHER_EPIC,
      chatId: LATER,
    });

    const occupiedDraftId = readComposerDraftSnapshot({
      epicId: OTHER_EPIC,
      chatId: LATER,
    }).draftId;
    useComposerDraftStore
      .getState()
      .clearDraft({ epicId: OTHER_EPIC, chatId: LATER });
    if (occupiedDraftId !== null) {
      useComposerDraftStore
        .getState()
        .fenceAndDetachSubmittedDraft(
          { epicId: OTHER_EPIC, chatId: LATER },
          occupiedDraftId,
          null,
        );
    }
    await r.send.recoverChatDraft(await stored(r, deferred), null);

    expect(
      readComposerDraftSnapshot({ epicId: OTHER_EPIC, chatId: LATER }).content,
    ).toEqual(doc("second cross words"));
    expect(await stored(r, deferred)).toMatchObject({
      destination: null,
      transfer: null,
    });
  });
});
