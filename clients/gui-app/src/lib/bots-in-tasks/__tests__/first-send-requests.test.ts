/**
 * What the first Send of a thread draft and of a bot draft sends, what it
 * records once the host confirms, and what Retry sends again. Over the rig in
 * `first-send-test-support.ts`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";
import {
  forgetSentText,
  laterEdit,
  laterTextReader,
  laterTextToSave,
  noteSavedText,
  takeSentText,
  writeLaterText,
} from "@/lib/bots-in-tasks/sent-draft-box";
import { deriveWorkspaceMode } from "@/lib/worktree/workspace-mode";
import type { ChatDraft } from "@/stores/task-bots/chat-draft-store";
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
  created,
  doc,
  held,
  restart,
  rig,
  rpcError,
  sendOf,
  stored,
  typed,
  startFirstSendTest,
} from "./first-send-test-support";

beforeEach(startFirstSendTest);

const PICKED_WORKTREE: WorktreeIntent = {
  entries: [
    {
      kind: "worktree",
      workspacePath: "/repo/app",
      repoIdentifier: null,
      isPrimary: true,
      branch: {
        type: "new",
        name: "traycer/new-bot",
        source: "main",
        carryUncommittedChanges: false,
      },
      scripts: null,
    },
  ],
};

/** A Send that also carries what the draft's folder picker decided. */
function sendWithWorkspace(
  r: Rig,
  draft: ChatDraft,
  workspace: {
    readonly worktreeIntent: WorktreeIntent | null;
    readonly deferWorktreeProvisioning: boolean;
  },
  dispatch: Dispatch,
) {
  return r.send.sendChatDraft(draft, {
    settings: SETTINGS,
    showsAnotherPick: false,
    shownPayer: null,
    chatWasMade: () => Promise.reject(new Error("not asked")),
    threadIsAway: false,
    workspaceMode: deriveWorkspaceMode(1, workspace.worktreeIntent),
    ...workspace,
    flushLocalDraft: null,
    readPendingEdit: null,
    onFlushError: null,
    dispatch,
  });
}

describe("the first Send of a thread draft", () => {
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

  it("carries its own settings and folders and the message it is from when its bot is on another computer", async () => {
    const r = await rig();
    const created1 = await r.store.createChatDraft(
      { ...THREAD_TARGET, anchorText: "The export fails on Sundays" },
      null,
    );
    await r.store.editChatDraft(created1, { content: doc("why?") });
    const draft = await stored(r, created1);
    const dispatch = vi.fn<Dispatch>(created(draft));

    await r.send.sendChatDraft(draft, {
      settings: SETTINGS,
      showsAnotherPick: false,
      shownPayer: null,
      chatWasMade: () => Promise.reject(new Error("not asked")),
      threadIsAway: true,
      workspaceMode: "folderless",
      worktreeIntent: null,
      flushLocalDraft: null,
      readPendingEdit: null,
      onFlushError: null,
      dispatch,
    });

    const [request] = dispatch.mock.calls[0];
    expect(request).toMatchObject({
      thread: { botChatId: BOT },
      settings: SETTINGS,
      workspaceMode: "folderless",
      initialMessage: {
        settings: SETTINGS,
        content: {
          type: "doc",
          content: [
            {
              type: "blockquote",
              content: doc("The export fails on Sundays").content,
            },
            ...(doc("why?").content ?? []),
          ],
        },
      },
    });
    expect(request.overrideMask).toBeUndefined();
    expect((await stored(r, draft)).content).toEqual(doc("why?"));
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

  it("keeps the message it starts from for the account that sent it, not one signed in since", async () => {
    const r = await rig();
    const { useKeptThreadStartMessage } =
      await import("@/stores/courier/thread-start-message-store");
    const { act, renderHook } = await import("@testing-library/react");
    const startMessage = { from: "bot", text: "The plan is ready" } as const;
    const draft = await r.store.createChatDraft(
      {
        ...THREAD_TARGET,
        thread: { botChatId: BOT, anchorMessageId: "anchor-1", anchorAt: 1 },
        startMessage,
      },
      null,
    );
    await r.store.editChatDraft(draft, { content: doc("hello") });
    const { dispatch, started, answer } = held();
    const sending = sendOf(r, await stored(r, draft), dispatch);
    await started;
    const sender = r.auth.useAuthStore.getState().profile;
    if (sender === null) throw new Error("nobody is signed in");

    r.auth.useAuthStore.setState({ profile: { ...sender, userId: "other" } });
    answer({ chatId: draft.chatId, resolution: "created" });
    await sending;

    const { result } = renderHook(() =>
      useKeptThreadStartMessage(EPIC, draft.chatId),
    );
    expect(result.current).toBeNull();
    act(() => r.auth.useAuthStore.setState({ profile: sender }));
    expect(result.current).toEqual(startMessage);
  });

  it("sends only the settings the person set, and the mask that says which", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "hello");
    await r.store.editChatDraft(draft, {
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

  it("releases an unissued claim when the pack fails before dispatch", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "still editable");
    await sendOf(r, draft, () => {
      throw new r.send.FirstSendValidationError(
        "Check the model before sending.",
      );
    });
    const editable = await stored(r, draft);
    expect(editable).toMatchObject({
      submission: null,
      issue: null,
      content: doc("still editable"),
    });
    const dispatch = vi.fn<Dispatch>(created(draft));
    await sendOf(r, editable, dispatch);
    expect(dispatch).toHaveBeenCalledTimes(1);
  });
  it("freezes nothing and sends nothing while a chosen setting has no value", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "hello");
    await r.store.editChatDraft(draft, {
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
        interviewBlockId: null,
        carriedInterviews: "settled" as const,
        sourceOwnerUserId: null,
      },
      worktreeIntent: null,
    };
    const created1 = await r.store.createChatDraft(
      { ...THREAD_TARGET, fork },
      null,
    );
    const draft = await stored(r, created1);
    const dispatch = vi.fn<Dispatch>(created(draft));

    await sendOf(r, draft, dispatch);

    expect(dispatch.mock.calls[0][0].forkSource).toEqual(fork.forkSource);
  });

  it("keeps the worktree intent an explicit sibling fork chose", async () => {
    const r = await rig();
    const worktreeIntent = { entries: [] };
    const created1 = await r.store.createChatDraft(
      {
        ...THREAD_TARGET,
        fork: {
          forkSource: {
            boundary: "assistantMessage" as const,
            sourceChatId: BOT,
            assistantMessageId: "a-1",
            interviewBlockId: null,
            carriedInterviews: "settled" as const,
            sourceOwnerUserId: null,
          },
          worktreeIntent,
        },
      },
      null,
    );
    const draft = await stored(r, created1);
    const dispatch = vi.fn<Dispatch>(created(draft));

    await sendOf(r, draft, dispatch);

    expect(dispatch.mock.calls[0][0].worktreeIntent).toEqual(worktreeIntent);
  });

  it("is created with the name its anchor message gave it, and a draft stored without one sends none", async () => {
    const r = await rig();
    const named = await stored(
      r,
      await r.store.createChatDraft(
        { ...THREAD_TARGET, anchorTitle: "The export fails on Sundays" },
        null,
      ),
    );
    const dispatchNamed = vi.fn<Dispatch>(created(named));
    await sendOf(r, named, dispatchNamed);
    expect(dispatchNamed.mock.calls[0][0].title).toBe(
      "The export fails on Sundays",
    );

    const fresh = await stored(
      r,
      await r.store.createChatDraft(THREAD_TARGET, null),
    );
    const dispatchFresh = vi.fn<Dispatch>(created(fresh));
    await sendOf(r, fresh, dispatchFresh);
    expect(dispatchFresh.mock.calls[0][0].title).toBe("");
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
        showsAnotherPick: false,
        shownPayer: null,
        chatWasMade: () => Promise.reject(new Error("not asked")),
        threadIsAway: false,
        workspaceMode: null,
        flushLocalDraft: null,
        readPendingEdit: null,
        onFlushError: null,
        dispatch,
      }),
    ).rejects.toThrow("Check the model and folders before sending.");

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
        showsAnotherPick: false,
        shownPayer: null,
        chatWasMade: () => Promise.reject(new Error("not asked")),
        threadIsAway: false,
        workspaceMode: deriveWorkspaceMode(folders, null),
        flushLocalDraft: null,
        readPendingEdit: null,
        onFlushError: null,
        dispatch,
      });

      expect(dispatch.mock.calls[0][0].workspaceMode).toBe(mode);
    },
  );

  it("freezes the picked folders and their deferral, which Retry sends whatever it is handed", async () => {
    const r = await rig();
    const draft = await typed(r, BOT_TARGET, "hello");
    const first = vi.fn<Dispatch>(() =>
      Promise.reject(rpcError(r, "RPC_ERROR")),
    );
    await sendWithWorkspace(
      r,
      draft,
      { worktreeIntent: PICKED_WORKTREE, deferWorktreeProvisioning: true },
      first,
    );
    const retry = vi.fn<Dispatch>(created(draft));
    const laterPick: WorktreeIntent = {
      entries: [
        {
          kind: "local",
          workspacePath: "/repo/other",
          repoIdentifier: null,
          isPrimary: true,
        },
      ],
    };

    await sendWithWorkspace(
      r,
      await stored(r, draft),
      { worktreeIntent: laterPick, deferWorktreeProvisioning: false },
      retry,
    );

    const [request] = first.mock.calls[0];
    expect(request).toMatchObject({
      worktreeIntent: PICKED_WORKTREE,
      deferWorktreeProvisioning: true,
    });
    expect(retry.mock.calls[0][0]).toEqual(request);
  });

  it("leaves both off the request where no folders were staged and nothing is deferred", async () => {
    const r = await rig();
    const draft = await typed(r, BOT_TARGET, "hello");
    const dispatch = vi.fn<Dispatch>(created(draft));

    await sendWithWorkspace(
      r,
      draft,
      { worktreeIntent: null, deferWorktreeProvisioning: false },
      dispatch,
    );

    const [request] = dispatch.mock.calls[0];
    expect(request).not.toHaveProperty("worktreeIntent");
    expect(request).not.toHaveProperty("deferWorktreeProvisioning");
  });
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

  it("a local refusal on a retry cannot unfreeze a request that may have arrived", async () => {
    const r = await rig();
    const { draft, request } = await failedOnce(r, "hello");
    await sendOf(r, await stored(r, draft), () => {
      throw new r.send.FirstSendValidationError(
        "Check the model before sending.",
      );
    });
    const retry = await stored(r, draft);
    expect(retry.submission?.request).toEqual(request);
    expect(retry.issue?.retryable).toBe(true);
  });
  it("notes the model of the frozen request, not the one shown at Retry", async () => {
    const r = await rig();
    const { useModelStandInStore } =
      await import("@/stores/composer/model-stand-in-store");
    const draft = await typed(r, BOT_TARGET, "hello");
    const press = {
      showsAnotherPick: true,
      shownPayer: null,
      threadIsAway: false,
      workspaceMode: deriveWorkspaceMode(1, null),
      chatWasMade: () => Promise.reject(new Error("not asked")),
      flushLocalDraft: null,
      readPendingEdit: null,
      onFlushError: null,
    };
    await r.send.sendChatDraft(draft, {
      ...press,
      settings: SETTINGS,
      run: { sent: SETTINGS, picked: { ...SETTINGS, model: "claude-opus" } },
      dispatch: () => Promise.reject(rpcError(r, "RPC_ERROR")),
    });
    expect(useModelStandInStore.getState().byChatId).toEqual({});

    await r.send.sendChatDraft(await stored(r, draft), {
      ...press,
      settings: { ...SETTINGS, model: "claude-haiku" },
      run: {
        sent: { ...SETTINGS, model: "claude-haiku" },
        picked: { ...SETTINGS, model: "claude-fable" },
      },
      dispatch: created(draft),
    });
    expect(
      useModelStandInStore.getState().byChatId[draft.chatId],
    ).toMatchObject({ chosenModel: "claude-opus", usedModel: SETTINGS.model });
  });

  it("ends an older note on the thread its message reached, sent on another model", async () => {
    const r = await rig();
    const { recordModelStandIn, useModelStandInStore } =
      await import("@/stores/composer/model-stand-in-store");
    recordModelStandIn("older-thread", SETTINGS, {
      ...SETTINGS,
      model: "claude-opus",
    });
    const anchored = await r.store.createChatDraft(
      {
        ...THREAD_TARGET,
        thread: { botChatId: BOT, anchorMessageId: "m-1", anchorAt: 1 },
      },
      null,
    );
    await r.store.editChatDraft(anchored, { content: doc("hello") });
    const draft = await stored(r, anchored);
    const haiku = { ...SETTINGS, model: "claude-haiku" };

    await r.send.sendChatDraft(draft, {
      settings: haiku,
      run: { sent: haiku, picked: undefined },
      showsAnotherPick: false,
      shownPayer: null,
      threadIsAway: false,
      workspaceMode: null,
      chatWasMade: () => Promise.reject(new Error("not asked")),
      flushLocalDraft: null,
      readPendingEdit: null,
      onFlushError: null,
      dispatch: () =>
        Promise.resolve({ chatId: "older-thread", resolution: "appended" }),
    });

    expect((await stored(r, draft)).destination).toBe("older-thread");
    expect(useModelStandInStore.getState().byChatId).toEqual({});
  });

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

  it("hands the chat what was typed right after the press, saved before the draft was read", async () => {
    const r = await rig();
    const { draft } = await failedOnce(r, "hello");
    const refused = await stored(r, draft);
    takeSentText(refused, refused.content);
    writeLaterText(draft.id, doc("typed after"));

    noteSavedText({ ...refused, later: laterTextToSave(draft.id) });

    expect(laterTextReader(draft.id)?.()).toEqual(doc("typed after"));
    forgetSentText(draft.id);
  });

  it("keeps what another window typed after a press that window never finished", async () => {
    const r = await rig();
    const { draft } = await failedOnce(r, "hello");
    const refused = await stored(r, draft);
    takeSentText(refused, refused.content);

    noteSavedText({ ...refused, later: doc("typed elsewhere") });

    expect(laterTextReader(draft.id)).toBeUndefined();
    expect(laterEdit(refused, refused, draft.chatId)?.content).toEqual(
      doc("typed elsewhere"),
    );
    forgetSentText(draft.id);
  });

  it("sends the first request, not a later edit, and keeps the edit for the person", async () => {
    const r = await rig();
    const { draft, request } = await failedOnce(r, "first words");
    await r.store.editChatDraft(await stored(r, draft), {
      content: doc("first words, and more"),
    });
    const retry = vi.fn<Dispatch>(created(draft));

    await sendOf(r, await stored(r, draft), retry);

    expect(retry.mock.calls[0][0]).toEqual(request);
    expect(retry.mock.calls[0][0].initialMessage?.content).toEqual(
      doc("first words"),
    );
    const after = await stored(r, draft);
    expect(after.content).toEqual(doc("first words, and more"));
    expect(after.issue).toMatchObject({ code: "unsent", retryable: false });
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

describe("the computer of a thread draft", () => {
  it("moves with the draft, which drops an account picked on the last computer", async () => {
    const r = await rig();
    const pick = { ...SETTINGS, model: "claude-opus", profileId: "work" };
    const draft = await typed(r, THREAD_TARGET, "hello");
    await r.store.recordDraftPick(
      draft,
      { model: pick.model, profileId: pick.profileId },
      pick,
      true,
    );

    await r.store.setChatDraftHost(draft, "other-host", "person");

    const moved = await stored(r, draft);
    expect(moved).toMatchObject({
      hostId: "other-host",
      overrideMask: { model: true, profileId: false },
    });
    expect(moved.overrides).toEqual({ model: "claude-opus" });
  });

  it("stays the bot's for a draft saved without the text of its message", async () => {
    const r = await rig();
    const draft = await r.store.createChatDraft(
      {
        ...THREAD_TARGET,
        thread: { botChatId: BOT, anchorMessageId: "m-1", anchorAt: 5 },
        anchorText: undefined,
      },
      null,
    );

    await r.store.setChatDraftHost(draft, "other-host", "person");

    expect((await stored(r, draft)).hostId).toBe(HOST);
  });

  it("stays its source's for a fork", async () => {
    const r = await rig();
    const draft = await r.store.createChatDraft(
      {
        ...THREAD_TARGET,
        fork: {
          forkSource: {
            boundary: "assistantMessage" as const,
            sourceChatId: BOT,
            assistantMessageId: "a-1",
            interviewBlockId: null,
            carriedInterviews: "settled" as const,
            sourceOwnerUserId: null,
          },
          worktreeIntent: null,
        },
      },
      null,
    );

    await r.store.setChatDraftHost(draft, "other-host", "person");

    expect((await stored(r, draft)).hostId).toBe(HOST);
  });
});
