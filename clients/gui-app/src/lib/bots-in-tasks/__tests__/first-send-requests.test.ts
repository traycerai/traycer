/**
 * What the first Send of a thread draft and of a bot draft sends, what it
 * records once the host confirms, and what Retry sends again. Over the rig in
 * `first-send-test-support.ts`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { deriveWorkspaceMode } from "@/lib/worktree/workspace-mode";
import {
  BOT,
  BOT_TARGET,
  type Dispatch,
  EPIC,
  HOST,
  type Rig,
  SETTINGS,
  THREAD_TARGET,
  USER,
  bodyAddress,
  bodyText,
  created,
  doc,
  editBody,
  held,
  opened,
  pick,
  restart,
  rig,
  rpcError,
  sendOf,
  signIn,
  signInAs,
  stored,
  typed,
  startFirstSendTest,
} from "./first-send-test-support";

beforeEach(startFirstSendTest);

function holdClaimSource(r: Rig) {
  const reached = Promise.withResolvers<void>();
  const drained = Promise.withResolvers<void>();
  let pending: Promise<void> | undefined;
  vi.spyOn(r.composer, "pendingComposerRecoveryWrite").mockImplementation(
    () => pending,
  );
  vi.spyOn(r.composer, "refreshComposerRecoverySource").mockImplementationOnce(
    () => {
      pending = drained.promise;
      r.composer.useComposerDraftStore
        .getState()
        .setSnapshot(
          { epicId: EPIC, chatId: "unrelated-composer" },
          doc("another composer edit"),
          null,
        );
      reached.resolve();
      return null;
    },
  );
  return {
    reached: reached.promise,
    release: () => {
      pending = undefined;
      drained.resolve();
    },
  };
}

describe("claiming a first Send while a composer write is pending", () => {
  it("waits for a write that starts inside the claim and sends the original body once", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "original words");
    const dispatch = vi.fn<Dispatch>(created(draft));
    const gate = holdClaimSource(r);
    const sending = sendOf(r, draft, dispatch);
    await gate.reached;
    expect((await stored(r, draft)).submission).toBeNull();
    expect(dispatch).not.toHaveBeenCalled();

    const competing = sendOf(r, draft, dispatch);
    editBody(r, draft, "original words and later typing");
    gate.release();
    await Promise.all([sending, competing]);

    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0][0].initialMessage?.content).toEqual(
      doc("original words"),
    );
    expect(bodyText(r, draft)).toEqual(doc("original words and later typing"));
    expect((await stored(r, draft)).destination).toBe(draft.chatId);
  });

  it("cancels an old press when another account signs in before the owner returns", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "original words");
    const dispatch = vi.fn<Dispatch>(created(draft));
    const gate = holdClaimSource(r);
    const sending = sendOf(r, draft, dispatch);
    await gate.reached;
    r.auth.useAuthStore.getState().setSignedOut();
    signInAs(r, "different-account");
    editBody(r, draft, "the other account's text");
    r.auth.useAuthStore.getState().setSignedOut();
    signIn(r);
    gate.release();
    await sending;

    expect(dispatch).not.toHaveBeenCalled();
    expect((await stored(r, draft)).submission).toBeNull();
    expect(bodyText(r, draft)).toEqual(doc("original words"));
    await sendOf(r, draft, dispatch);
    expect(dispatch).toHaveBeenCalledTimes(1);
    r.auth.useAuthStore.getState().setSignedOut();
    signInAs(r, "different-account");
    expect(bodyText(r, draft)).toEqual(doc("the other account's text"));
  });

  it("cancels a press if its opening is replaced while it waits", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "original words");
    const address = bodyAddress(draft);
    const originalId = r.composer.readComposerDraftSnapshot(address).draftId;
    if (originalId === null) throw new Error("the opening has no draft ID");
    const dispatch = vi.fn<Dispatch>(created(draft));
    const gate = holdClaimSource(r);
    const sending = sendOf(r, draft, dispatch);
    await gate.reached;
    const store = r.composer.useComposerDraftStore.getState();
    store.clearDraft(address);
    store.fenceAndDetachSubmittedDraft(address, originalId, null);
    editBody(r, draft, "new ordinary draft");
    const replacement = r.composer.readComposerDraftSnapshot(address);
    expect(replacement.draftId).not.toBeNull();
    expect(replacement.draftId).not.toBe(originalId);

    gate.release();
    await sending;

    expect(dispatch).not.toHaveBeenCalled();
    expect((await stored(r, draft)).submission).toBeNull();
    expect(r.composer.readComposerDraftSnapshot(address)).toEqual(replacement);
  });

  it("cancels a press if custody changes revision while it waits", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "original words");
    const dispatch = vi.fn<Dispatch>(created(draft));
    const gate = holdClaimSource(r);
    const sending = sendOf(r, draft, dispatch);
    await gate.reached;
    await r.store.recordDraftPick(draft, { model: "claude-opus" }, SETTINGS);
    gate.release();
    await sending;

    expect(dispatch).not.toHaveBeenCalled();
    expect(await stored(r, draft)).toMatchObject({
      revision: draft.revision + 1,
      submission: null,
      overrides: { model: "claude-opus" },
    });
  });

  it("cancels a press when the Clear generation advances before the claim resumes", async () => {
    const r = await rig();
    const { preferenceStorage } =
      await import("@/lib/persist/preference-storage");
    const clear = vi
      .spyOn(preferenceStorage, "writeClearRevision")
      .mockReturnValue(4);
    const draft = await typed(r, THREAD_TARGET, "original words");
    const dispatch = vi.fn<Dispatch>(created(draft));
    const gate = holdClaimSource(r);
    const sending = sendOf(r, draft, dispatch);
    await gate.reached;
    clear.mockReturnValue(5);
    gate.release();
    await sending;

    expect(dispatch).not.toHaveBeenCalled();
    expect((await stored(r, draft)).submission).toBeNull();
    expect(bodyText(r, draft)).toEqual(doc("original words"));
  });

  it("reports an unavailable saved source when there is no write to await", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "original words");
    const unavailable = vi
      .spyOn(r.composer, "refreshComposerRecoverySource")
      .mockReturnValue(null);
    const dispatch = vi.fn<Dispatch>(created(draft));

    await expect(sendOf(r, draft, dispatch)).rejects.toThrow(
      "Couldn't read the saved draft. Try again.",
    );

    expect(unavailable).toHaveBeenCalledTimes(1);
    expect(dispatch).not.toHaveBeenCalled();
    expect((await stored(r, draft)).submission).toBeNull();
    unavailable.mockRestore();
    await sendOf(r, draft, dispatch);
    expect(dispatch).toHaveBeenCalledTimes(1);
  });
});

describe("the first Send of a thread draft", () => {
  it("keeps a file, browser note and crop through close, sweep and reopen, then sends without explicit picks", async () => {
    const r = await rig();
    const draft = await opened(r, THREAD_TARGET);
    const bytes = new Uint8Array([4, 3, 2, 1]);
    const { sha256Hex } = await import("@/lib/composer/landing-image-store");
    const hash = await sha256Hex(bytes);
    const file = {
      hash,
      fileName: "notes.txt",
      mediaType: "text/plain",
      file: new File([bytes], "notes.txt", { type: "text/plain" }),
    };
    const binary = String.fromCharCode(...bytes);
    const annotation = {
      kind: "browser-annotation" as const,
      annotationId: "legacy-note",
      source: {
        kind: "canvas" as const,
        artifactId: "artifact-legacy",
        boardPath: "board.canvas",
        canvasPage: null,
        artifactTitle: "Board",
      },
      capturedAt: 1,
      comment: "Keep this note with the draft.",
      counts: { elements: 0, regions: 0, strokes: 0 },
      elements: [],
      imageFileName: "crop.png",
      imageHash: hash,
      droppedElementCount: 0,
    };
    const content = {
      type: "doc" as const,
      content: [
        {
          type: "paragraph" as const,
          content: [
            { type: "text" as const, text: "Read the attachment." },
            {
              type: "fileAttachment" as const,
              attrs: {
                id: "legacy-file",
                hash,
                fileName: file.fileName,
                mediaType: file.mediaType,
                size: file.file.size,
                uploadState: null,
              },
            },
          ],
        },
      ],
    };
    r.composer.useComposerDraftStore
      .getState()
      .replaceDraft(bodyAddress(draft), content, null);
    await r.store.changeChatDraft(draft, (current) => ({
      ...current,
      files: [file],
      browserAnnotations: [annotation],
      crops: [
        {
          id: "legacy-crop",
          fileName: "crop.png",
          mimeType: "image/png",
          size: bytes.byteLength,
          b64content: btoa(binary),
          hash,
        },
      ],
    }));

    await r.store.closeChatDraft(USER, draft.id);
    await r.store.sweepClosedChatDrafts(USER, new Set());

    const reopened = await restart();
    const restored = await reopened.store.readChatDraft(USER, draft.id);
    expect(restored?.files.map(({ fileName }) => fileName)).toEqual([
      "notes.txt",
    ]);
    expect(restored?.browserAnnotations).toEqual([annotation]);
    expect(restored?.crops).toMatchObject([{ id: "legacy-crop", hash }]);
    if (restored === undefined) throw new Error("expected reopened draft");
    const dispatch = vi.fn<Dispatch>(created(restored));

    await sendOf(reopened, restored, dispatch);

    const [request] = dispatch.mock.calls[0];
    expect(request.settings).toBeUndefined();
    expect(request.initialMessage?.settings).toBeUndefined();
    expect(request.initialMessage?.browserAnnotations).toEqual([annotation]);
    const sentContent = JSON.stringify(request.initialMessage?.content);
    expect(sentContent).toContain('"type":"fileAttachment"');
    expect(sentContent).toContain(`"hash":"${hash}"`);
    expect(sentContent).toContain('"type":"imageAttachment"');
    expect(sentContent).toContain(`"b64content":"${btoa(binary)}"`);
    expect((await stored(reopened, restored)).submission?.files).toMatchObject([
      { hash, fileName: "notes.txt" },
    ]);
  });

  it("is one epic.createChat carrying the proposed ids, the thread and the message", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "first words");
    const dispatch = vi.fn<Dispatch>(created(draft));

    await sendOf(r, draft, dispatch);

    expect(dispatch).toHaveBeenCalledTimes(1);
    const [request] = dispatch.mock.calls[0];
    expect(request).toMatchObject({
      epicId: EPIC,
      hostId: HOST,
      chatId: draft.chatId,
      title: "",
      parentId: BOT,
      thread: { botChatId: BOT, anchorMessageId: null, anchorAt: null },
      initialMessage: {
        messageId: draft.messageId,
        clientActionId: draft.clientActionId,
        sender: { type: "user", userId: USER },
        content: doc("first words"),
      },
    });
    expect(request.workspaceMode).toBeUndefined();
  });

  it("omits the worktree intent and fork source of an ordinary thread", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "hello");
    const dispatch = vi.fn<Dispatch>(created(draft));

    await sendOf(r, draft, dispatch);

    const [request] = dispatch.mock.calls[0];
    expect(request).not.toHaveProperty("worktreeIntent");
    expect(request).not.toHaveProperty("forkSource");
  });

  it("records the chat that took the message and clears the issue once the host confirms it", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "hello");

    await sendOf(r, draft, created(draft));

    expect(await stored(r, draft)).toMatchObject({
      destination: draft.chatId,
      issue: null,
      submission: { revision: draft.revision },
    });
  });

  it("sends nothing from the second of two presses made together", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "hello");
    const dispatch = vi.fn<Dispatch>(created(draft));

    await Promise.all([sendOf(r, draft, dispatch), sendOf(r, draft, dispatch)]);

    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it("sends nothing once the draft is confirmed, however often it is pressed again", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "hello");
    const dispatch = vi.fn<Dispatch>(created(draft));
    await sendOf(r, draft, dispatch);

    await sendOf(r, await stored(r, draft), dispatch);
    await sendOf(r, draft, dispatch);

    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it("sends nothing for a draft whose owner is not the signed-in account", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "hello");
    r.auth.useAuthStore.setState({ profile: null });
    const dispatch = vi.fn<Dispatch>(created(draft));

    await sendOf(r, draft, dispatch);

    expect(dispatch).not.toHaveBeenCalled();
    expect((await stored(r, draft)).submission).toBeNull();
  });

  it("sends only the settings the person set, and the mask that says which", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "hello");
    await pick(r, draft, {
      overrides: { model: "claude-opus" },
      overrideMask: { ...draft.overrideMask, model: true },
    });
    const dispatch = vi.fn<Dispatch>(created(draft));

    await sendOf(r, await stored(r, draft), dispatch);

    const [request] = dispatch.mock.calls[0];
    expect(request.overrideMask).toMatchObject({
      model: true,
      permissionMode: false,
    });
    expect(request.initialMessage).toMatchObject({
      settings: { model: "claude-opus" },
    });
  });

  it("sends no settings at all where the person set none, so the bot's own apply", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "hello");
    const dispatch = vi.fn<Dispatch>(created(draft));

    await sendOf(r, draft, dispatch);

    const [request] = dispatch.mock.calls[0];
    expect(request.initialMessage).not.toHaveProperty("settings");
    expect(Object.values(request.overrideMask ?? {}).some(Boolean)).toBe(false);
  });

  it("freezes nothing and sends nothing while a chosen setting has no value", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "hello");
    await pick(r, draft, {
      overrides: draft.overrides,
      overrideMask: { ...draft.overrideMask, model: true },
    });
    const dispatch = vi.fn<Dispatch>(created(draft));

    await expect(sendOf(r, await stored(r, draft), dispatch)).rejects.toThrow(
      "Choose the missing thread setting",
    );

    expect(dispatch).not.toHaveBeenCalled();
    expect((await stored(r, draft)).submission).toBeNull();
  });

  it("carries a fork source and its folders into the request", async () => {
    const r = await rig();
    const fork = {
      forkSource: {
        boundary: "assistantMessage" as const,
        sourceChatId: BOT,
        assistantMessageId: "a-1",
        interviewBlockId: "b-1",
        carriedInterviews: "settled" as const,
        sourceOwnerUserId: null,
      },
      worktreeIntent: null,
      titlePrefix: null,
    };
    const draft = await stored(r, await opened(r, { ...THREAD_TARGET, fork }));
    const dispatch = vi.fn<Dispatch>(created(draft));

    await sendOf(r, draft, dispatch);

    expect(dispatch.mock.calls[0][0].forkSource).toEqual(fork.forkSource);
  });

  it("keeps the worktree intent an explicit sibling fork chose", async () => {
    const r = await rig();
    const worktreeIntent = { entries: [] };
    const created1 = await opened(r, {
      ...THREAD_TARGET,
      fork: {
        forkSource: {
          boundary: "assistantMessage" as const,
          sourceChatId: BOT,
          assistantMessageId: "a-1",
          interviewBlockId: "b-1",
          carriedInterviews: "settled" as const,
          sourceOwnerUserId: null,
        },
        worktreeIntent,
        titlePrefix: null,
      },
    });
    const draft = await stored(r, created1);
    const dispatch = vi.fn<Dispatch>(created(draft));

    await sendOf(r, draft, dispatch);

    expect(dispatch.mock.calls[0][0].worktreeIntent).toEqual(worktreeIntent);
  });

  it("is created with the name its anchor message gave it, and a draft stored without one sends none", async () => {
    const r = await rig();
    const opening = await typed(
      r,
      {
        ...THREAD_TARGET,
        thread: { ...THREAD_TARGET.thread, anchorMessageId: "anchor-title" },
        anchorTitle: "The export fails on Sundays",
      },
      "follow-up",
    );
    await r.store.closeChatDraft(opening.userId, opening.id);
    const named = await r.store.openChatDraftForOpening(
      {
        userId: opening.userId,
        epicId: opening.epicId,
        hostId: opening.hostId,
      },
      opening.chatId,
      r.store.chatDraftOpening(opening),
    );
    const dispatchNamed = vi.fn<Dispatch>(created(named));
    await sendOf(r, named, dispatchNamed);
    expect(dispatchNamed.mock.calls[0][0].title).toBe(
      "The export fails on Sundays",
    );

    const fresh = await stored(r, await r.store.createChatDraft(THREAD_TARGET));
    const dispatchFresh = vi.fn<Dispatch>(created(fresh));
    await sendOf(r, fresh, dispatchFresh);
    expect(dispatchFresh.mock.calls[0][0].title).toBe("");
  });

  it("keeps a Cross Question fork's prefixed title over its anchor's name", async () => {
    const r = await rig();
    const draft = await stored(
      r,
      await r.store.createChatDraft({
        ...THREAD_TARGET,
        anchorTitle: "The export fails on Sundays",
        fork: {
          forkSource: {
            boundary: "assistantMessage" as const,
            sourceChatId: BOT,
            assistantMessageId: "a-1",
            interviewBlockId: "b-1",
            carriedInterviews: "settled" as const,
            sourceOwnerUserId: null,
          },
          worktreeIntent: null,
          titlePrefix: "Cross Question",
        },
      }),
    );
    const dispatch = vi.fn<Dispatch>(created(draft));

    await sendOf(r, draft, dispatch);

    expect(dispatch.mock.calls[0][0].title).toBe("Cross Question");
  });

  it("prefixes the create title from the first visible line when fork.titlePrefix is set", async () => {
    const r = await rig();
    const fork = {
      forkSource: {
        boundary: "assistantMessage" as const,
        sourceChatId: BOT,
        assistantMessageId: "a-1",
        interviewBlockId: "b-1",
        carriedInterviews: "settled" as const,
        sourceOwnerUserId: null,
      },
      worktreeIntent: null,
      titlePrefix: "Cross Question",
    };
    const quote = {
      type: "blockquote",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "Staging: Enable caching?" }],
        },
      ],
    };
    const quoted = await opened(r, { ...THREAD_TARGET, fork });
    r.composer.useComposerDraftStore
      .getState()
      .replaceDraft(bodyAddress(quoted), quote, null);
    const withQuote = await stored(r, quoted);
    const dispatchQuoted = vi.fn<Dispatch>(created(withQuote));
    await sendOf(r, withQuote, dispatchQuoted);
    expect(dispatchQuoted.mock.calls[0][0].title).toBe(
      "Cross Question - Staging: Enable caching?",
    );

    const blank = await stored(r, await opened(r, { ...THREAD_TARGET, fork }));
    const dispatchBlank = vi.fn<Dispatch>(created(blank));
    await sendOf(r, blank, dispatchBlank);
    expect(dispatchBlank.mock.calls[0][0].title).toBe("Cross Question");
  });
});

describe("the first Send of a bot draft", () => {
  it("needs the bot's settings and the task's folders, and sends nothing without them", async () => {
    const r = await rig();
    const draft = await typed(r, BOT_TARGET, "hello");
    const dispatch = vi.fn<Dispatch>(created(draft));

    await expect(
      r.send.sendChatDraft(draft, {
        settings: null,
        workspaceMode: null,
        content: bodyText(r, draft),
        dispatch,
      }),
    ).rejects.toThrow(
      "Check the bot's settings and task folders before sending.",
    );

    expect(dispatch).not.toHaveBeenCalled();
    expect((await stored(r, draft)).submission).toBeNull();
  });

  it("is one epic.createChat with the run settings and workspace mode, parented to nothing", async () => {
    const r = await rig();
    const draft = await typed(r, BOT_TARGET, "hello");
    const dispatch = vi.fn<Dispatch>(created(draft));

    await sendOf(r, draft, dispatch);

    expect(dispatch).toHaveBeenCalledTimes(1);
    const [request] = dispatch.mock.calls[0];
    expect(request).toMatchObject({
      chatId: draft.chatId,
      parentId: null,
      workspaceMode: "inherit",
      settings: SETTINGS,
      initialMessage: { settings: SETTINGS, messageId: draft.messageId },
    });
    expect(request.thread).toBeUndefined();
  });

  it.each([
    [1, "inherit"],
    [0, "folderless"],
  ] as const)(
    "sends the workspace mode the task's %s folders give: %s",
    async (folders, mode) => {
      const r = await rig();
      const draft = await typed(r, BOT_TARGET, "hello");
      const dispatch = vi.fn<Dispatch>(created(draft));

      await r.send.sendChatDraft(draft, {
        settings: SETTINGS,
        workspaceMode: deriveWorkspaceMode(folders, null),
        content: bodyText(r, draft),
        dispatch,
      });

      expect(dispatch.mock.calls[0][0].workspaceMode).toBe(mode);
    },
  );
});

describe("Retry", () => {
  /** A send whose transport failed once, and the draft as the retry reads it. */
  async function failedOnce(r: Rig, text: string) {
    const draft = await typed(r, THREAD_TARGET, text);
    const first = vi.fn<Dispatch>(() =>
      Promise.reject(rpcError(r, "RPC_ERROR")),
    );
    await sendOf(r, draft, first);
    return { draft, first, request: first.mock.calls[0][0] };
  }

  it("sends the same frozen request: same chat, message and action ids", async () => {
    const r = await rig();
    const { draft, request } = await failedOnce(r, "hello");
    const retry = vi.fn<Dispatch>(created(draft));

    await sendOf(r, await stored(r, draft), retry);

    expect(retry).toHaveBeenCalledTimes(1);
    expect(retry.mock.calls[0][0]).toEqual(request);
    expect(await stored(r, draft)).toMatchObject({
      destination: draft.chatId,
      issue: null,
    });
  });

  it("sends the first request, not a later edit, and keeps the edit for the person", async () => {
    const r = await rig();
    const { draft, request } = await failedOnce(r, "first words");
    editBody(r, draft, "first words, and more");
    const retry = vi.fn<Dispatch>(created(draft));

    await sendOf(r, await stored(r, draft), retry);

    expect(retry.mock.calls[0][0]).toEqual(request);
    expect(retry.mock.calls[0][0].initialMessage?.content).toEqual(
      doc("first words"),
    );
    const after = await stored(r, draft);
    expect(bodyText(r, draft)).toEqual(doc("first words, and more"));
    expect(after.destination).toBe(draft.chatId);
    expect(after.issue).toBeNull();
  });

  it("is refused for a draft the host refused for good", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "hello");
    await sendOf(r, draft, () =>
      Promise.reject(rpcError(r, "CHAT_STORE_FEATURE_UNAVAILABLE")),
    );
    const retry = vi.fn<Dispatch>(created(draft));

    await sendOf(r, await stored(r, draft), retry);

    expect(retry).not.toHaveBeenCalled();
  });

  it("is made by one press only when two are made together on the failed draft", async () => {
    const r = await rig();
    const { draft } = await failedOnce(r, "hello");
    const retry = vi.fn<Dispatch>(created(draft));
    const latest = await stored(r, draft);

    await Promise.all([sendOf(r, latest, retry), sendOf(r, latest, retry)]);

    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("ignores a press made on a stale copy of the draft after a retry went out", async () => {
    const r = await rig();
    const { draft } = await failedOnce(r, "hello");
    const stale = await stored(r, draft);
    const retry = vi.fn<Dispatch>(created(draft));
    await sendOf(r, stale, retry);

    await sendOf(r, stale, retry);

    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("survives a restart that lost the answer: the claim is stored before the request leaves", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "hello");
    const lost = held();
    void sendOf(r, draft, lost.dispatch);
    await lost.started;
    const claimed = await stored(r, draft);
    expect(claimed.issue).toMatchObject({ retryable: true });
    expect(claimed.destination).toBeNull();

    const after = await restart();
    expect(after.store).not.toBe(r.store);
    const afterRestart = await after.store.readChatDraft(USER, draft.id);
    if (afterRestart === undefined) throw new Error("the claim was lost");
    expect(afterRestart.submission?.request).toEqual(
      claimed.submission?.request,
    );
    const retry = vi.fn<Dispatch>(created(draft));
    await sendOf(after, afterRestart, retry);

    expect(retry).toHaveBeenCalledTimes(1);
    expect(retry.mock.calls[0][0]).toEqual(claimed.submission?.request);
    expect((await stored(after, draft)).destination).toBe(draft.chatId);
  });
});
