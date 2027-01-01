/**
 * What Retry sends again and which computer a thread draft follows.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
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
import {
  BOT,
  BOT_TARGET,
  type Dispatch,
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
