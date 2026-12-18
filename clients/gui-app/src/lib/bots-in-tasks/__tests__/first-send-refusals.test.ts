/**
 * A first Send the host refuses or does not confirm. Over the rig in
 * `first-send-test-support.ts`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  BOT,
  BOT_TARGET,
  type Dispatch,
  HOST,
  THREAD_TARGET,
  created,
  doc,
  rig,
  rpcError,
  sendOf,
  stored,
  typed,
  startFirstSendTest,
} from "./first-send-test-support";

beforeEach(startFirstSendTest);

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
