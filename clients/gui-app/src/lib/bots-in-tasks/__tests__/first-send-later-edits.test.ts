/**
 * What becomes of words typed after the first Send left, and of a send the host
 * answers with a mismatch: both move the draft's words into the chat they
 * belong to. Over the rig in `first-send-test-support.ts`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatDraft } from "@/stores/task-bots/chat-draft-store";
import {
  BOT,
  type Dispatch,
  EPIC,
  HOST,
  type Rig,
  THREAD_TARGET,
  USER,
  bodyAddress,
  bodyText,
  created,
  doc,
  editBody,
  held,
  rig,
  restart,
  sendOf,
  stored,
  typed,
  startFirstSendTest,
} from "./first-send-test-support";

beforeEach(startFirstSendTest);

// Hold delivery of the real transaction completion so the composer can change
// after the custody write was chosen but before changeChatDraft resumes.
let onWrite: (() => Promise<void>) | null = null;
vi.mock("idb-keyval", async (importOriginal) => {
  const idb = await importOriginal<typeof import("idb-keyval")>();
  return {
    ...idb,
    async promisifyRequest<T>(request: IDBRequest<T> | IDBTransaction) {
      const result = await idb.promisifyRequest(request);
      if (
        "db" in request &&
        request.db.name === "traycer-chat-drafts" &&
        request.mode === "readwrite" &&
        request.objectStoreNames.contains("drafts")
      )
        await onWrite?.();
      return result;
    },
  };
});

function holdCustodyWrite() {
  const held = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  onWrite = () => {
    held.resolve();
    return release.promise;
  };
  return {
    started: held.promise,
    finish() {
      onWrite = null;
      release.resolve();
    },
  };
}

describe("typing during a custody write", () => {
  it.each(["claim", "receipt"])("keeps the edit during the %s", async (gap) => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "initial");
    const { dispatch, started, answer } = held();
    const address = bodyAddress(draft);
    const content = doc(
      gap === "claim" ? "initial + during claim" : "typed during receipt",
    );
    const claim = gap === "claim" ? holdCustodyWrite() : null;
    const sending = sendOf(r, draft, dispatch);
    if (claim === null) await started;
    const gate = claim ?? holdCustodyWrite();
    answer({ chatId: draft.chatId, resolution: "created" });
    try {
      await Promise.race([
        gate.started,
        sending.then(() => {
          throw new Error("Send skipped custody write");
        }),
      ]);
      r.composer.useComposerDraftStore
        .getState()
        .setSnapshot(address, content, null);
    } finally {
      gate.finish();
    }
    await sending;
    expect(dispatch.mock.calls[0][0].initialMessage?.content).toEqual(
      doc("initial"),
    );
    expect((await stored(r, draft)).destination).toBe(draft.chatId);
    expect(r.composer.readComposerDraftSnapshot(address)).toMatchObject({
      content,
      opening: null,
    });
  });
});

describe("an edit made while the first Send is out", () => {
  it("stays in the sent chat's message box as its own draft, and the sent message stays the one that was frozen", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "sent words");
    const { dispatch, started, answer } = held();
    const sending = sendOf(r, draft, dispatch);
    await started;

    editBody(r, draft, "sent words, then more");
    answer({ chatId: draft.chatId, resolution: "created" });
    await sending;

    const after = await stored(r, draft);
    expect(bodyText(r, draft)).toEqual(doc("sent words, then more"));
    expect(after.submission?.request.initialMessage?.content).toEqual(
      doc("sent words"),
    );
    expect(after.destination).toBe(draft.chatId);
    expect(after.transfer).toBeNull();
    expect(after.issue).toBeNull();
    expect(
      r.composer.readComposerDraftSnapshot(bodyAddress(draft)).opening,
    ).toBeNull();
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it("is not sent again by a press once the sent chat is the draft's destination", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "sent words");
    const { dispatch, started, answer } = held();
    const sending = sendOf(r, draft, dispatch);
    await started;
    editBody(r, draft, "sent words, then more");
    answer({ chatId: draft.chatId, resolution: "created" });
    await sending;
    const again = vi.fn<Dispatch>(created(draft));

    await sendOf(r, await stored(r, draft), again);

    expect(again).not.toHaveBeenCalled();
  });

  it("deletes the row when nothing was typed after the claim", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "sent words");

    await sendOf(r, draft, created(draft));

    expect(bodyText(r, draft)).toEqual({
      type: "doc",
      content: [{ type: "paragraph" }],
    });
    expect((await stored(r, draft)).destination).toBe(draft.chatId);
  });
});

describe("a first Send receipt", () => {
  it("records a completed dispatch after sign-out without settling the composer in memory", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "sent words");
    const { dispatch, started, answer } = held();
    const sending = sendOf(r, draft, dispatch);
    await started;

    r.auth.useAuthStore.getState().setSignedOut();
    answer({ chatId: draft.chatId, resolution: "created" });
    await sending;

    expect(r.store.useChatDrafts.getState().size).toBe(0);
    const receipt = await stored(r, draft);
    expect(receipt.destination).toBe(draft.chatId);
    expect(receipt.pendingBodySettlement).toBeDefined();
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it("resumes an interrupted receipt settlement after sign-in without another send", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "sent words");
    const { dispatch, started, answer } = held();
    const sending = sendOf(r, draft, dispatch);
    await started;
    r.auth.useAuthStore.getState().setSignedOut();
    answer({ chatId: draft.chatId, resolution: "created" });
    await sending;
    const receipt = await stored(r, draft);
    expect(receipt.destination).toBe(draft.chatId);
    expect(receipt.pendingBodySettlement).toBeDefined();

    const settled = new Promise<void>((resolve) => {
      const unsubscribe = r.store.useChatDrafts.subscribe((drafts) => {
        const current = drafts.get(draft.id);
        if (
          current?.destination === draft.chatId &&
          current.pendingBodySettlement === undefined
        ) {
          unsubscribe();
          resolve();
        }
      });
    });
    r.auth.useAuthStore
      .getState()
      .setSignedIn(
        { userId: USER, userName: USER, email: `${USER}@test.dev` },
        { userId: USER, username: USER },
        [],
      );
    await settled;

    expect((await stored(r, draft)).pendingBodySettlement).toBeUndefined();
    expect(
      r.composer.readComposerDraftSnapshot(bodyAddress(draft)).opening,
    ).toBeNull();
    expect(dispatch).toHaveBeenCalledTimes(1);
  });
});

describe("a later edit once the sent chat is here", () => {
  it("moves into the sent chat's message box, and the draft points at the chat", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "sent words");
    // These fixtures may install fake IndexedDB when the graph loads.
    const database = globalThis.indexedDB;
    const { newEmptyEpicSession } =
      await import("@/stores/epics/open-epic/test-support/empty-epic-session");
    const { chatRow } = await import("./start-thread-harness");
    globalThis.indexedDB = database;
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
    editBody(r, draft, "sent words, then more");

    answer({ chatId: draft.chatId, resolution: "created" });
    await sending;

    const after = await stored(r, draft);
    expect(after.destination).toBe(draft.chatId);
    expect(bodyText(r, draft)).toEqual(doc("sent words, then more"));
  });
});

describe("recovering a transfer after the destination chat's row arrives", () => {
  const DOCUMENT_BYTES = new Uint8Array([1, 2, 3, 4]);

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
    ...files: ChatDraft["files"]
  ): JsonContent {
    return {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text },
            ...files.map((attached) => ({
              type: "fileAttachment",
              attrs: {
                id: `node-${attached.fileName}`,
                hash: attached.hash,
                fileName: attached.fileName,
                mediaType: attached.mediaType,
                size: attached.file.size,
                uploadState: null,
              },
            })),
          ],
        },
      ],
    };
  }

  const TARGET_CHAT = "transfer-target-thread";

  /**
   * A draft whose first Send the host answered with a mismatch naming a thread
   * whose row is not here yet: its words wait, in the draft's composer row,
   * for that thread.
   */
  async function sentThenEdited(
    r: Rig,
    extra: Partial<ChatDraft>,
    content: JsonContent,
  ) {
    const draft = await typed(r, THREAD_TARGET, "sent words");
    r.composer.useComposerDraftStore
      .getState()
      .replaceDraft(bodyAddress(draft), content, null);
    await r.store.changeChatDraft(draft, (current) => ({
      ...current,
      ...extra,
      revision: current.revision + 1,
    }));
    await sendOf(r, await stored(r, draft), () =>
      Promise.resolve({
        chatId: draft.chatId,
        refusal: {
          kind: "mismatch" as const,
          message: "That message was already sent.",
          remedy: "Open the thread it went to.",
          destination: { epicId: EPIC, chatId: TARGET_CHAT },
        },
      }),
    );
    return draft;
  }

  async function rowArrives(owner: string): Promise<void> {
    const { newEmptyEpicSession } =
      await import("@/stores/epics/open-epic/test-support/empty-epic-session");
    const { chatRow } = await import("./start-thread-harness");
    const epic = newEmptyEpicSession(EPIC, HOST).handle;
    const state = epic.store.getState();
    state.applyChatRecords(
      [
        chatRow(BOT, {}, HOST),
        chatRow(
          TARGET_CHAT,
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

  it("keeps the transfer and the words in the draft's row while no row is here", async () => {
    const r = await rig();
    const draft = await sentThenEdited(r, {}, doc("sent words, then more"));

    const after = await stored(r, draft);
    expect(after.destination).toBeNull();
    expect(after.transfer).toEqual({ epicId: EPIC, chatId: TARGET_CHAT });
    expect(bodyText(r, draft)).toEqual(doc("sent words, then more"));
    expect(after.issue).toMatchObject({ code: "mismatch" });
  });

  it("keeps typing in the source composer during the recovery write", async () => {
    const r = await rig();
    const edit = doc("later edit");
    const draft = await sentThenEdited(r, {}, edit);
    await rowArrives(USER);
    const pending = await stored(r, draft);
    const address = bodyAddress(draft);
    const gate = holdCustodyWrite();
    const recovering = r.send.recoverChatDraft(pending, null);
    const content = doc("typed during recovery");
    try {
      await Promise.race([
        gate.started,
        recovering.then(() => {
          throw new Error("Recovery skipped custody write");
        }),
      ]);
      r.composer.useComposerDraftStore
        .getState()
        .setSnapshot(address, content, null);
    } finally {
      gate.finish();
    }
    await recovering;
    expect((await stored(r, draft)).destination).toBe(TARGET_CHAT);
    expect(bodyText(r, draft)).toEqual(content);
    expect(
      r.composer.readComposerDraftSnapshot({
        epicId: EPIC,
        chatId: TARGET_CHAT,
      }).content,
    ).toEqual(edit);
  });

  it("moves the edit into the sent chat once the row is here, and leaves no issue", async () => {
    const r = await rig();
    const draft = await sentThenEdited(r, {}, doc("sent words, then more"));
    await rowArrives(USER);
    const upload = vi.fn(() => Promise.resolve());

    await r.send.recoverChatDraft(await stored(r, draft), {
      uploadFiles: upload,
    });

    const after = await stored(r, draft);
    expect(after.destination).toBe(TARGET_CHAT);
    expect(after.issue).toBeNull();
    const { readComposerDraftSnapshot } =
      await import("@/stores/composer/composer-draft-store");
    expect(
      readComposerDraftSnapshot({ epicId: EPIC, chatId: TARGET_CHAT }).content,
    ).toEqual(doc("sent words, then more"));
  });

  it("uploads only the files the edit still references, and waits for the upload before it moves the edit", async () => {
    const r = await rig();
    const kept = await file("notes.txt", DOCUMENT_BYTES);
    const removed = await file("removed.txt", new Uint8Array([5, 5, 5]));
    const edited = withAttachment("sent words, then more", kept);
    const draft = await sentThenEdited(r, { files: [kept, removed] }, edited);
    await rowArrives(USER);
    const upload = Promise.withResolvers<void>();
    const asked = Promise.withResolvers<ChatDraft["files"]>();
    const uploader = vi.fn((files: ChatDraft["files"]) => {
      asked.resolve(files);
      return upload.promise;
    });
    const { readComposerDraftSnapshot } =
      await import("@/stores/composer/composer-draft-store");
    const address = { epicId: EPIC, chatId: TARGET_CHAT };

    const recovering = r.send.recoverChatDraft(await stored(r, draft), {
      uploadFiles: uploader,
    });
    expect((await asked.promise).map((f) => f.fileName)).toEqual(["notes.txt"]);
    expect(readComposerDraftSnapshot(address).content).not.toEqual(edited);
    expect((await stored(r, draft)).issue).toMatchObject({ code: "mismatch" });

    upload.resolve();
    await recovering;

    expect(readComposerDraftSnapshot(address).content).toEqual(edited);
    expect((await stored(r, draft)).issue).toBeNull();
  });

  it.each([
    ["one restored file completes the transfer", false],
    ["another restore leaves the transfer pending for a restart", true],
  ] as const)(
    "when an upload is held, %s",
    async (_name, restartAfterAnotherRestore) => {
      const r = await rig();
      const database = globalThis.indexedDB;
      const x = await file("x.txt", DOCUMENT_BYTES);
      const y = await file("y.txt", new Uint8Array([5, 5, 5]));
      const z = await file("z.txt", new Uint8Array([6, 6, 6]));
      const initial = withAttachment("words to move", x);
      const draft = await sentThenEdited(r, { files: [x, y, z] }, initial);
      const custody = await stored(r, draft);
      await rowArrives(USER);

      const first = Promise.withResolvers<void>();
      const second = Promise.withResolvers<void>();
      const firstStarted = Promise.withResolvers<void>();
      const secondStarted = Promise.withResolvers<void>();
      const uploader = vi
        .fn<(files: ChatDraft["files"]) => Promise<void>>()
        .mockImplementationOnce(() => {
          firstStarted.resolve();
          return first.promise;
        })
        .mockImplementationOnce(() => {
          secondStarted.resolve();
          return second.promise;
        });
      const restoreSource = (content: JsonContent): void => {
        expect(
          r.composer.restoreComposerDraft(
            bodyAddress(draft),
            () => {
              r.composer.useComposerDraftStore
                .getState()
                .replaceDraft(bodyAddress(draft), content, null);
            },
            null,
          ),
        ).toBe("restored");
      };

      const recovering = r.send.recoverChatDraft(custody, {
        uploadFiles: uploader,
      });
      await firstStarted.promise;
      const withY = withAttachment("words with Y restored", x, y);
      restoreSource(withY);
      first.resolve();
      await Promise.race([secondStarted.promise, recovering]);
      expect(
        uploader.mock.calls.map(([files]) =>
          files.map((file) => file.fileName),
        ),
      ).toEqual([["x.txt"], ["y.txt"]]);
      expect((await stored(r, draft)).revision).toBe(custody.revision);

      const latest = withAttachment("words with Z restored", x, y, z);
      if (restartAfterAnotherRestore) restoreSource(latest);
      second.resolve();
      await recovering;

      const destination = { epicId: EPIC, chatId: TARGET_CHAT };
      if (!restartAfterAnotherRestore) {
        expect(
          r.composer.readComposerDraftSnapshot(destination).content,
        ).toEqual(withY);
        expect((await stored(r, draft)).transfer).toBeNull();
        return;
      }

      expect(uploader).toHaveBeenCalledTimes(2);
      expect((await stored(r, draft)).transfer).toEqual(destination);
      globalThis.indexedDB = database;
      const reopened = await restart();
      expect(globalThis.indexedDB).toBe(database);
      const pending = await stored(reopened, draft);
      await rowArrives(USER);
      expect(bodyText(reopened, draft)).toEqual(latest);
      const retry = vi.fn(() => Promise.resolve());
      await reopened.send.recoverChatDraft(pending, {
        uploadFiles: retry,
      });
      expect(retry).toHaveBeenCalledExactlyOnceWith(
        expect.arrayContaining([
          expect.objectContaining({ fileName: "x.txt" }),
          expect.objectContaining({ fileName: "y.txt" }),
          expect.objectContaining({ fileName: "z.txt" }),
        ]),
      );
      expect(
        reopened.composer.readComposerDraftSnapshot(destination).content,
      ).toEqual(latest);
      expect((await stored(reopened, draft)).transfer).toBeNull();
    },
  );

  it("resolves, moves nothing and leaves the edit unsent when the upload fails", async () => {
    const r = await rig();
    const attached = await file("notes.txt", DOCUMENT_BYTES);
    const edited = withAttachment("sent words, then more", attached);
    const draft = await sentThenEdited(r, { files: [attached] }, edited);
    await rowArrives(USER);
    const { readComposerDraftSnapshot } =
      await import("@/stores/composer/composer-draft-store");

    await r.send.recoverChatDraft(await stored(r, draft), {
      uploadFiles: () => Promise.reject(new Error("upload failed")),
    });

    const after = await stored(r, draft);
    expect(after.destination).toBeNull();
    expect(after.issue).toMatchObject({ code: "mismatch" });
    expect(bodyText(r, draft)).toEqual(edited);
    expect(
      readComposerDraftSnapshot({ epicId: EPIC, chatId: TARGET_CHAT }).content,
    ).not.toEqual(edited);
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
    await rowArrives(USER);

    await r.send.recoverChatDraft(await stored(r, draft), {
      uploadFiles: () => Promise.resolve(),
    });

    expect(await images.getImageBytes(hash)).toEqual(bytes);
    const { readComposerDraftSnapshot } =
      await import("@/stores/composer/composer-draft-store");
    expect(
      readComposerDraftSnapshot({ epicId: EPIC, chatId: TARGET_CHAT })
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
    await rowArrives(USER);
    const upload = vi.fn(() => Promise.resolve());
    await r.send.recoverChatDraft(await stored(r, draft), {
      uploadFiles: upload,
    });

    await r.send.recoverChatDraft(await stored(r, draft), {
      uploadFiles: upload,
    });

    const after = await stored(r, draft);
    expect(after.issue).toBeNull();
    expect(after.destination).toBe(TARGET_CHAT);
  });

  it("keeps the edit on the draft when the row belongs to another account", async () => {
    const r = await rig();
    const draft = await sentThenEdited(r, {}, doc("sent words, then more"));
    await rowArrives("someone-else");
    const upload = vi.fn(() => Promise.resolve());

    await r.send.recoverChatDraft(await stored(r, draft), {
      uploadFiles: upload,
    });

    const after = await stored(r, draft);
    expect(bodyText(r, draft)).toEqual(doc("sent words, then more"));
    expect(after.issue).not.toBeNull();
    expect(upload).not.toHaveBeenCalled();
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
    expect(bodyText(r, draft)).toEqual(doc("my words"));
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
