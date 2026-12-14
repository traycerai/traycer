// The harness installs the desktop bridge before the stores load: keep it first.
import {
  CODEX_READY,
  MESSAGE_CONTENT,
  SANDBOX_HOST,
  answerHost,
  createChatCalls,
  deferred,
  main,
  markedRuns,
  mocks,
  mount,
  pendingDispatchInFlight,
  publishAccountBinding,
  pendingSendSurfaceKey,
  readStagedSandbox,
  receiptRecordedFor,
  recoveryDraftIdOf,
  reloadFromMain,
  seedUnconfirmedMarked,
  seedMarkedClaim,
  seedRefusedMarkedRow,
  seedStagelessConfirmedMarked,
  servedPending,
  stageRetryKeyOf,
  subsequencePrefix,
  syncCount,
  syncKinds,
  useStagedSandboxStore,
  waitForCreateChats,
  writesTo,
} from "./marked-pending-send-harness";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { wholeDraftCard } from "@/lib/drafts/__tests__/whole-draft-card";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import type { CreateChatResponseV12 } from "@traycer/protocol/host/epic/unary-schemas";

function pendingLandingPrepares(): number {
  return main.calls.filter((call) => call.channel === "prepare").length;
}

describe("a marked row's Cancel, recorded by main and given back to its Start-page draft", () => {
  it("returns a refused row once, to its recovery draft, with a cancelled receipt", async () => {
    const row = await seedRefusedMarkedRow();
    const draftId = recoveryDraftIdOf(row.id);

    const cancel = await screen.findByTestId("sandbox-refusal-cancel");
    fireEvent.click(cancel);
    fireEvent.click(cancel);

    await waitFor(() => {
      expect(main.commits).toBe(1);
    });
    await waitFor(() => {
      expect(receiptRecordedFor(row.id)).toBeDefined();
    });
    expect(main.unissuedPrepares).toBe(1);
    expect(main.returnReasons).toEqual(["cancel"]);
    expect(
      subsequencePrefix(syncKinds(), [
        "refuse-driver",
        "prepare-driver",
        "return-driver",
        "finish",
      ]),
    ).toEqual(["refuse-driver", "prepare-driver", "return-driver", "finish"]);
    expect(main.drafts.size).toBe(1);
    expect(main.drafts.get(draftId)).toMatchObject({
      draftId,
      text: "fix the login bug",
      content: MESSAGE_CONTENT,
    });
    expect(main.raw(row.pendingKey)).toBe("null");
    await waitFor(() => {
      expect(readStagedSandbox(pendingSendSurfaceKey(row.id))).toBeNull();
    });
    expect(receiptRecordedFor(row.id)).toMatchObject({
      kind: "cancelled",
      returned: { kind: "landing-draft", draftId },
    });
    expect(createChatCalls()).toHaveLength(1);

    await reloadFromMain();
    mount();
    expect(screen.queryByTestId("sandbox-refusal-line")).toBeNull();
    expect(main.drafts.size).toBe(1);
    expect(main.commits).toBe(1);
  });

  it("refuses a send-again asked after Cancel, and the row still returns", async () => {
    const row = await seedRefusedMarkedRow();
    const release = main.gatePrepares();

    fireEvent.click(await screen.findByTestId("sandbox-refusal-cancel"));
    await waitFor(() => {
      expect(servedPending(row)).toHaveProperty("returnRequested");
    });
    const requested = await useStagedSandboxStore
      .getState()
      .requestRetry(pendingSendSurfaceKey(row.id), "user-1", "send-again");
    expect(requested).toBeNull();
    expect(main.raw(stageRetryKeyOf(row.id))).toBeNull();

    release();
    await waitFor(() => {
      expect(main.commits).toBe(1);
    });
    expect(main.drafts.size).toBe(1);
    expect(syncCount("claim-driver")).toBe(0);
    expect(createChatCalls()).toHaveLength(1);
  });

  it("returns a row whose send-again was published first, and never consumes that request", async () => {
    const row = await seedRefusedMarkedRow();

    fireEvent.click(await screen.findByTestId("sandbox-refusal-send-again"));
    await waitFor(() => {
      expect(main.raw(stageRetryKeyOf(row.id))).not.toBeNull();
    });
    fireEvent.click(await screen.findByTestId("sandbox-refusal-cancel"));

    await waitFor(() => {
      expect(main.commits).toBe(1);
    });
    expect(main.drafts.size).toBe(1);
    expect(syncCount("return-driver")).toBe(1);
    expect(syncCount("claim-driver")).toBe(0);
    expect(createChatCalls()).toHaveLength(1);
  });

  it("resumes a whole draft on reload when the original window left before preparing its return", async () => {
    const row = await seedStagelessConfirmedMarked();
    const saved = JSON.stringify({
      ...servedPending(row),
      request: {
        kind: "chat",
        parentId: null,
        placement: null,
        browserAnnotations: [wholeDraftCard("b".repeat(64))],
      },
      returnRequested: { saveInDrafts: true, destination: null },
    });
    main.setRaw(row.pendingKey, saved);
    await reloadFromMain();
    const prepare = vi.spyOn(main, "prepareLanding");
    onTestFinished(() => {
      prepare.mockRestore();
    });
    publishAccountBinding();
    mount();

    await waitFor(() => expect(main.commits).toBe(1));
    expect(prepare).toHaveBeenCalledWith(
      expect.objectContaining({ pendingId: row.id, expectedRaw: saved }),
    );
    expect(main.raw(row.pendingKey)).toBe("null");
    expect(syncCount("return-driver")).toBe(0);
    expect(createChatCalls()).toHaveLength(0);
  });

  it("finishes a recorded return once on remount, when the window went before the give-back", async () => {
    const row = await seedRefusedMarkedRow();
    main.holdPrepares(Number.POSITIVE_INFINITY);

    fireEvent.click(await screen.findByTestId("sandbox-refusal-cancel"));
    await waitFor(() => {
      expect(syncCount("return-driver")).toBe(1);
    });
    await waitFor(() => {
      expect(pendingLandingPrepares()).toBeGreaterThan(0);
    });
    expect(main.commits).toBe(0);
    expect(main.drafts.size).toBe(0);
    expect(servedPending(row)).toHaveProperty("returnRequested");

    main.holdPrepares(0);
    await reloadFromMain();
    mount();

    await waitFor(() => {
      expect(main.commits).toBe(1);
    });
    expect(main.drafts.size).toBe(1);
    expect(main.raw(row.pendingKey)).toBe("null");
    expect(syncCount("return-driver")).toBe(1);
    expect(createChatCalls()).toHaveLength(1);
  });
});

describe("a claimed marked row whose sandbox ended", () => {
  it("is given back by main's recorded return, and sends nothing", async () => {
    publishAccountBinding();
    const row = await seedMarkedClaim("sending", false);
    mocks.sandboxes = mocks.sandboxes.map((sandbox) => ({
      ...sandbox,
      state: "destroyed" as const,
    }));
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    await waitFor(() => {
      expect(main.commits).toBe(1);
    });
    expect(main.returnReasons).toEqual(["sandbox-ended"]);
    expect(main.drafts.get(recoveryDraftIdOf(row.id))).toMatchObject({
      text: "fix the login bug",
    });
    expect(main.raw(row.pendingKey)).toBe("null");
    expect(createChatCalls()).toEqual([]);
    expect(syncCount("refuse-driver")).toBe(0);
  });

  it("attempts no return while its create is still in flight", async () => {
    publishAccountBinding();
    const row = await seedMarkedClaim("sending", false);
    const create = deferred<CreateChatResponseV12>();
    mocks.createChatDeferred = create.promise;
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();
    await waitForCreateChats(1);

    mocks.sandboxes = mocks.sandboxes.map((sandbox) => ({
      ...sandbox,
      state: "destroyed" as const,
    }));
    answerHost(SANDBOX_HOST, CODEX_READY);
    expect(pendingDispatchInFlight(row.id)).toBe(true);
    expect(syncCount("return-driver")).toBe(0);

    create.resolve({ chatId: row.chatId });
    await Promise.all(markedRuns());
    expect(syncCount("return-driver")).toBe(0);
    expect(main.commits).toBe(0);
    expect(createChatCalls()).toHaveLength(1);
  });
});

describe("an unconfirmed marked row", () => {
  it("offers Cancel on its refusal line, which returns it through the renderer's own write and no return-driver", async () => {
    publishAccountBinding();
    const row = await seedUnconfirmedMarked();
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    fireEvent.click(await screen.findByTestId("sandbox-refusal-cancel"));

    await waitFor(() => {
      expect(main.commits).toBe(1);
    });
    expect(writesTo(row.pendingKey)).toContain("put");
    expect(syncCount("return-driver")).toBe(0);
    expect(main.drafts.size).toBe(1);
    expect(main.raw(row.pendingKey)).toBe("null");
    expect(createChatCalls()).toEqual([]);
  });
});
