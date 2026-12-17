import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type {
  CreateChatRequestV18,
  CreateChatResponseV18,
} from "@traycer/protocol/host/epic/unary-schemas";
import { deriveWorkspaceMode } from "@/lib/worktree/workspace-mode";
import type { ChatDraft } from "@/stores/task-bots/chat-draft-store";

const USER = "user-first-send";
const EPIC = "task-first-send";
const HOST = "host-first-send";
const BOT = "bot-first-send";

const SETTINGS: ChatRunSettings = {
  harnessId: "claude",
  model: "claude-sonnet",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
  ultracode: false,
};

function doc(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

type Dispatch = (
  request: CreateChatRequestV18,
) => Promise<CreateChatResponseV18>;

interface Rig {
  readonly store: typeof import("@/stores/task-bots/chat-draft-store");
  readonly send: typeof import("@/lib/bots-in-tasks/first-send");
  readonly olderComputer: typeof import("@/lib/bots-in-tasks/older-computer");
  readonly auth: typeof import("@/stores/auth/auth-store");
  readonly messenger: typeof import("@traycer-clients/shared/host-transport/host-messenger");
}

/** A fresh module graph over a fresh fake IndexedDB, signed in as the draft's owner. */
async function rig(): Promise<Rig> {
  globalThis.indexedDB = new IDBFactory();
  return restart();
}

/** A fresh module graph over the same fake IndexedDB, as an app restart gives. */
async function restart(): Promise<Rig> {
  vi.resetModules();
  const loaded: Rig = {
    store: await import("@/stores/task-bots/chat-draft-store"),
    send: await import("@/lib/bots-in-tasks/first-send"),
    olderComputer: await import("@/lib/bots-in-tasks/older-computer"),
    auth: await import("@/stores/auth/auth-store"),
    messenger:
      await import("@traycer-clients/shared/host-transport/host-messenger"),
  };
  loaded.auth.useAuthStore
    .getState()
    .setSignedIn(
      { userId: USER, userName: USER, email: `${USER}@test.dev` },
      { userId: USER, username: USER },
      [],
    );
  return loaded;
}

const BOT_TARGET = {
  userId: USER,
  epicId: EPIC,
  hostId: HOST,
  thread: null,
  fork: null,
} as const;
const THREAD_TARGET = {
  ...BOT_TARGET,
  thread: { botChatId: BOT, anchorMessageId: null, anchorAt: null },
} as const;

/** The draft after typing `text`, as the tile that edits it holds it. */
async function typed(
  rig: Rig,
  target: typeof BOT_TARGET | typeof THREAD_TARGET,
  text: string,
): Promise<ChatDraft> {
  const created = await rig.store.createChatDraft(target, null);
  await rig.store.editChatDraft(created, { content: doc(text) });
  const read = await rig.store.readChatDraft(USER, created.id);
  if (read === undefined) throw new Error("the draft was not stored");
  return read;
}

async function stored(rig: Rig, draft: ChatDraft): Promise<ChatDraft> {
  const read = await rig.store.readChatDraft(USER, draft.id);
  if (read === undefined) throw new Error("the draft is gone");
  return read;
}

const created =
  (draft: ChatDraft): Dispatch =>
  () =>
    Promise.resolve({ chatId: draft.chatId, resolution: "created" });

/** A bot draft is sent with the toolbar's settings and the task's folders; a thread draft with neither. */
function sendOf(rig: Rig, draft: ChatDraft, dispatch: Dispatch) {
  const bot = draft.thread === null;
  return rig.send.sendChatDraft(draft, {
    settings: bot ? SETTINGS : null,
    workspaceMode: bot ? deriveWorkspaceMode(1, null) : null,
    flushLocalDraft: null,
    readPendingEdit: null,
    onFlushError: null,
    dispatch,
  });
}

/** A send the test answers when it chooses; `started` settles once the request has left. */
function held() {
  const started = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<CreateChatResponseV18>();
  const dispatch = vi.fn<Dispatch>(() => {
    started.resolve();
    return answer.promise;
  });
  return { dispatch, started: started.promise, answer: answer.resolve };
}

/** Built from the rig's own module graph, which `first-send` tests `instanceof` against. */
function rpcError(
  r: Rig,
  code:
    | "RPC_ERROR"
    | "UNAUTHORIZED"
    | "E_CLOUD_UNREACHABLE"
    | "E_CLOUD_REQUEST_REFUSED"
    | "E_IDEMPOTENCY_CACHE_SATURATED"
    | "E_WRITE_NOT_STARTED"
    | "TASK_UPDATING"
    | "CHAT_STORE_FEATURE_UNAVAILABLE"
    | "THREAD_WORKSPACE_PENDING"
    | "ANCHOR_NOT_FOUND"
    | "THREAD_BOT_INVALID"
    | "NATIVE_THREADS_UNAVAILABLE",
): Error {
  return new r.messenger.HostRpcError({
    code,
    message: `The host said ${code}. Run traycer host restart.`,
    requestId: "r",
    method: "epic.createChat",
    fatalDetails: null,
  });
}

beforeEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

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
            interviewBlockId: "b-1",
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
});

describe("a refused or unconfirmed first Send", () => {
  it("keeps the whole draft, with the host's reason and a retry, when the host's store is unavailable", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "hello");
    const dispatch = vi.fn<Dispatch>(() =>
      Promise.resolve({
        chatId: draft.chatId,
        refusal: {
          kind: "local-store-unavailable" as const,
          message: "The store is closed.",
          remedy: "Reopen it.",
        },
      }),
    );

    await sendOf(r, draft, dispatch);

    const after = await stored(r, draft);
    expect(after.issue).toEqual({
      message: "Repair the chat storage on the selected computer, then retry.",
      retryable: true,
      code: "local-store-unavailable",
    });
    expect(after.destination).toBeNull();
    expect(after.content).toEqual(doc("hello"));
    expect(after.submission?.request.chatId).toBe(draft.chatId);
  });

  it("offers Retry for a refusal about attachment bytes", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "hello");
    const dispatch = vi.fn<Dispatch>(() =>
      Promise.resolve({
        chatId: draft.chatId,
        refusal: {
          kind: "missing-attachment-bytes" as const,
          message: "A file is missing.",
          remedy: "Attach it again.",
        },
      }),
    );

    await sendOf(r, draft, dispatch);

    expect((await stored(r, draft)).issue).toMatchObject({
      retryable: true,
      code: "missing-attachment-bytes",
    });
  });

  it("is not confirmed by an answer that names another chat", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "hello");

    await sendOf(r, draft, () =>
      Promise.resolve({ chatId: "someone-else", resolution: "created" }),
    );

    expect(await stored(r, draft)).toMatchObject({
      destination: null,
      issue: {
        message: "The computer didn't confirm where the message went.",
        retryable: true,
        code: "unconfirmed",
      },
    });
  });

  it("is not confirmed by an answer with no resolution", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "hello");

    await sendOf(r, draft, () => Promise.resolve({ chatId: draft.chatId }));

    expect((await stored(r, draft)).issue).toMatchObject({
      retryable: true,
      code: "unconfirmed",
    });
  });

  it.each(["appended", "reopened"] as const)(
    "takes the existing thread an anchored message was %s to as its destination",
    async (resolution) => {
      const r = await rig();
      const created1 = await r.store.createChatDraft(
        {
          ...BOT_TARGET,
          thread: { botChatId: BOT, anchorMessageId: "m-1", anchorAt: 3 },
        },
        null,
      );
      const draft = await stored(r, created1);

      await sendOf(r, draft, () =>
        Promise.resolve({ chatId: "existing-thread", resolution }),
      );

      expect(await stored(r, draft)).toMatchObject({
        destination: "existing-thread",
        issue: null,
      });
    },
  );

  it("does not take another chat as the destination of an unanchored draft", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "hello");

    await sendOf(r, draft, () =>
      Promise.resolve({ chatId: "existing-thread", resolution: "appended" }),
    );

    expect(await stored(r, draft)).toMatchObject({
      destination: null,
      issue: { retryable: true, code: "unconfirmed" },
    });
  });

  it("keeps the draft and says to update when the computer is too old, and allows a retry once it is", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "hello");

    await sendOf(r, draft, () =>
      Promise.reject(new r.olderComputer.OlderComputerError("old")),
    );

    expect((await stored(r, draft)).issue).toMatchObject({
      message: "Update Traycer on the selected computer, then retry.",
      retryable: true,
    });
    const retry = vi.fn<Dispatch>(created(draft));
    await sendOf(r, await stored(r, draft), retry);
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("answers a method the computer's version does not serve with the update copy, retryable", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "hello");

    await sendOf(r, draft, () =>
      Promise.reject(
        new r.messenger.HostMethodVersionUnsatisfiedError({
          requirement: {
            method: "epic.createChat",
            version: { major: 1, minor: 8 },
          },
          negotiated: { major: 1, minor: 7 },
          requestId: "r",
          method: "epic.createChat",
          hostId: HOST,
        }),
      ),
    );

    const { issue } = await stored(r, draft);
    expect(issue).toMatchObject({
      message: "Update Traycer on the selected computer, then retry.",
      retryable: true,
    });
  });

  it.each([
    ["a lost connection", "RPC_ERROR", true],
    ["an unreachable cloud", "E_CLOUD_UNREACHABLE", true],
    ["a refused cloud request", "E_CLOUD_REQUEST_REFUSED", true],
    ["a credential the host could not verify", "UNAUTHORIZED", true],
    ["a saturated idempotency cache", "E_IDEMPOTENCY_CACHE_SATURATED", true],
    ["a write that never started", "E_WRITE_NOT_STARTED", true],
    ["a task still updating", "TASK_UPDATING", true],
    [
      "a store that cannot hold threads",
      "CHAT_STORE_FEATURE_UNAVAILABLE",
      false,
    ],
    [
      "a thread workspace still being prepared",
      "THREAD_WORKSPACE_PENDING",
      true,
    ],
    ["an anchor message the host cannot find", "ANCHOR_NOT_FOUND", false],
    ["a bot the host calls invalid for threads", "THREAD_BOT_INVALID", false],
    ["a host with no native threads", "NATIVE_THREADS_UNAVAILABLE", false],
  ] as const)(
    "keeps the draft on %s, retryable: %s",
    async (_why, code, retryable) => {
      const r = await rig();
      const draft = await typed(r, THREAD_TARGET, "hello");

      await sendOf(r, draft, () => Promise.reject(rpcError(r, code)));

      const after = await stored(r, draft);
      expect(after.issue).toMatchObject({ retryable, code });
      expect(after.destination).toBeNull();
      expect(after.content).toEqual(doc("hello"));
      if (!retryable) {
        expect(after.issue?.message).toBeTruthy();
        expect(after.issue?.message).not.toMatch(
          /The host said|traycer host|[A-Z]{2,}_[A-Z_]+/,
        );
      }
    },
  );

  it("treats a failure the host marked retryable as retryable, whatever its code", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "hello");

    await sendOf(r, draft, () =>
      Promise.reject(
        new r.messenger.HostRpcError({
          code: "ANCHOR_NOT_FOUND",
          message: "The host said ANCHOR_NOT_FOUND.",
          requestId: "r",
          method: "epic.createChat",
          fatalDetails: {
            code: "UNAUTHORIZED",
            reason: "signing key unavailable",
            retryable: true,
            incompatibleMethods: null,
            upgradeGuidance: null,
          },
        }),
      ),
    );

    expect((await stored(r, draft)).issue?.retryable).toBe(true);
  });

  it("treats a transport failure as retryable", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "hello");

    await sendOf(r, draft, () =>
      Promise.reject(
        new r.messenger.HostTransportFailureError({
          code: "RPC_ERROR",
          message: "socket closed",
          requestId: "r",
          method: "epic.createChat",
          fatalDetails: null,
        }),
      ),
    );

    expect((await stored(r, draft)).issue?.retryable).toBe(true);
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

describe("an edit made while the first Send is out", () => {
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
    const upload = vi.fn(() => Promise.resolve());

    await r.send.recoverChatDraft(await stored(r, draft), {
      uploadFiles: upload,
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

  it("uploads only the files the edit still references, and waits for the upload before it moves the edit", async () => {
    const r = await rig();
    const kept = await file("notes.txt", DOCUMENT_BYTES);
    const removed = await file("removed.txt", new Uint8Array([5, 5, 5]));
    const edited = withAttachment("sent words, then more", kept);
    const draft = await sentThenEdited(r, { files: [kept, removed] }, edited);
    await rowArrives(draft, USER);
    const upload = Promise.withResolvers<void>();
    const asked = Promise.withResolvers<ChatDraft["files"]>();
    const uploader = vi.fn((files: ChatDraft["files"]) => {
      asked.resolve(files);
      return upload.promise;
    });
    const { readComposerDraftSnapshot } =
      await import("@/stores/composer/composer-draft-store");
    const address = { epicId: EPIC, chatId: draft.chatId };

    const recovering = r.send.recoverChatDraft(await stored(r, draft), {
      uploadFiles: uploader,
      flushLocalDraft: null,
      readPendingEdit: null,
    });
    expect((await asked.promise).map((f) => f.fileName)).toEqual(["notes.txt"]);
    expect(readComposerDraftSnapshot(address).content).not.toEqual(edited);
    expect((await stored(r, draft)).issue).toMatchObject({ code: "unsent" });

    upload.resolve();
    await recovering;

    expect(readComposerDraftSnapshot(address).content).toEqual(edited);
    expect((await stored(r, draft)).issue).toBeNull();
  });

  it("resolves, moves nothing and leaves the edit unsent when the upload fails", async () => {
    const r = await rig();
    const attached = await file("notes.txt", DOCUMENT_BYTES);
    const edited = withAttachment("sent words, then more", attached);
    const draft = await sentThenEdited(r, { files: [attached] }, edited);
    await rowArrives(draft, USER);
    const { readComposerDraftSnapshot } =
      await import("@/stores/composer/composer-draft-store");

    await r.send.recoverChatDraft(await stored(r, draft), {
      uploadFiles: () => Promise.reject(new Error("upload failed")),
      flushLocalDraft: null,
      readPendingEdit: null,
    });

    const after = await stored(r, draft);
    expect(after.destination).toBe(draft.chatId);
    expect(after.issue).toMatchObject({ code: "unsent" });
    expect(after.content).toEqual(edited);
    expect(
      readComposerDraftSnapshot({ epicId: EPIC, chatId: draft.chatId }).content,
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
    await rowArrives(draft, USER);

    await r.send.recoverChatDraft(await stored(r, draft), {
      uploadFiles: () => Promise.resolve(),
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
    const upload = vi.fn(() => Promise.resolve());
    await r.send.recoverChatDraft(await stored(r, draft), {
      uploadFiles: upload,
      flushLocalDraft: null,
      readPendingEdit: null,
    });

    await r.send.recoverChatDraft(await stored(r, draft), {
      uploadFiles: upload,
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
    const upload = vi.fn(() => Promise.resolve());

    await r.send.recoverChatDraft(await stored(r, draft), {
      uploadFiles: upload,
      flushLocalDraft: null,
      readPendingEdit: null,
    });

    const after = await stored(r, draft);
    expect(after.content).toEqual(doc("sent words, then more"));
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
