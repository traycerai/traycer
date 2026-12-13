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
  returnUnissuedLandingSandboxSend,
  seedUnconfirmedMarked,
  seedMarkedClaim,
  servedPending,
  stageRetryKeyOf,
  subsequencePrefix,
  syncCount,
  syncKinds,
  useStagedSandboxStore,
  waitForCreateChats,
  writesTo,
  type MarkedRow,
} from "./marked-pending-send-harness";
import { describe, expect, it } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import type { CreateChatResponseV12 } from "@traycer/protocol/host/epic/unary-schemas";

/** A marked claim whose create the host refused: main recorded it, Cancel is offered. */
async function refusedRow(): Promise<MarkedRow> {
  publishAccountBinding();
  const row = await seedMarkedClaim("sending", false);
  mocks.createChatRefusal = {
    kind: "local-store-unavailable",
    message: "The local store is busy.",
    remedy: "Try again after the other window closes.",
  };
  answerHost(SANDBOX_HOST, CODEX_READY);
  mount();
  await screen.findByTestId("sandbox-refusal-line");
  await Promise.all(markedRuns());
  expect(syncCount("refuse-driver")).toBe(1);
  expect(createChatCalls()).toHaveLength(1);
  return row;
}

function pendingLandingPrepares(): number {
  return main.calls.filter((call) => call.channel === "prepare").length;
}

describe("a marked row's Cancel, recorded by main and given back to its Start-page draft", () => {
  it("returns a refused row once, to its recovery draft, with a cancelled receipt", async () => {
    const row = await refusedRow();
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
    const row = await refusedRow();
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
    const row = await refusedRow();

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

  it("finishes a recorded return once on remount, when the window went before the give-back", async () => {
    const row = await refusedRow();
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
    expect(
      main.drafts.get(recoveryDraftIdOf(row.id)),
    ).toMatchObject({ text: "fix the login bug" });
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
  it("offers no Cancel, and its landing unwind still writes through the renderer", async () => {
    publishAccountBinding();
    const row = await seedUnconfirmedMarked();
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    await waitFor(() => {
      expect(document.body.textContent).toContain("fix the login bug");
    });
    expect(screen.queryByTestId("sandbox-setup-cancel")).toBeNull();
    expect(screen.queryByTestId("sandbox-refusal-cancel")).toBeNull();
    expect(syncCount("return-driver")).toBe(0);

    const raw = main.raw(row.pendingKey);
    expect(raw).not.toBeNull();
    const returned = await returnUnissuedLandingSandboxSend(
      row.id,
      "epic-1",
      "user-1",
      raw ?? "",
      0,
      () => true,
    );

    expect(returned).toBe(true);
    expect(writesTo(row.pendingKey)).toContain("put");
    expect(syncCount("return-driver")).toBe(0);
    expect(main.commits).toBe(1);
    expect(main.drafts.size).toBe(1);
    expect(main.raw(row.pendingKey)).toBe("null");
  });
});
