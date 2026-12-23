/**
 * What the first Send of a thread draft and of a bot draft sends, what it
 * records once the host confirms, and what Retry sends again. Over the rig in
 * `first-send-test-support.ts`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";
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
        interviewBlockId: "b-1",
        carriedInterviews: "settled" as const,
        sourceOwnerUserId: null,
      },
      worktreeIntent: null,
      titlePrefix: null,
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

  it("takes neither the folders nor the deferral a bot draft would send", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "hello");
    const dispatch = vi.fn<Dispatch>(created(draft));

    await sendWithWorkspace(
      r,
      draft,
      { worktreeIntent: PICKED_WORKTREE, deferWorktreeProvisioning: true },
      dispatch,
    );

    const [request] = dispatch.mock.calls[0];
    expect(request).not.toHaveProperty("worktreeIntent");
    expect(request).not.toHaveProperty("deferWorktreeProvisioning");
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
            interviewBlockId: "b-1",
            carriedInterviews: "settled" as const,
            sourceOwnerUserId: null,
          },
          worktreeIntent,
          titlePrefix: null,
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

  it("keeps a Cross Question fork's prefixed title over its anchor's name", async () => {
    const r = await rig();
    const draft = await stored(
      r,
      await r.store.createChatDraft(
        {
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
        },
        null,
      ),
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
    const withQuote = await stored(
      r,
      await r.store.createChatDraft({ ...THREAD_TARGET, fork }, quote),
    );
    const dispatchQuoted = vi.fn<Dispatch>(created(withQuote));
    await sendOf(r, withQuote, dispatchQuoted);
    expect(dispatchQuoted.mock.calls[0][0].title).toBe(
      "Cross Question - Staging: Enable caching?",
    );

    const blank = await stored(
      r,
      await r.store.createChatDraft({ ...THREAD_TARGET, fork }, null),
    );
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
        flushLocalDraft: null,
        readPendingEdit: null,
        onFlushError: null,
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
