// The harness installs the desktop bridge before the stores load: keep it first.
import {
  CODEX_READY,
  deferred,
  SANDBOX_HOST,
  SANDBOX_ID,
  answerHost,
  answerSandboxRows,
  listAnswers,
  holdLocksAsForeignWindow,
  recoveryDraftIdOf,
  reloadFromMain,
  createChatCalls,
  main,
  markedRuns,
  mocks,
  mount,
  publishAccountBinding,
  seedMarkedClaim,
  seedPendingClaim,
  usePendingSandboxSendStore,
  servedPending,
  subsequencePrefix,
  syncCount,
  syncKinds,
  untilBoundaryPassed,
  waitForCreateChats,
  writesTo,
} from "./marked-pending-send-harness";
import { sandboxOperationFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { SANDBOX_START_SLOT_UNAVAILABLE } from "@traycer/protocol/host/sandbox-control";
import { sandboxWakeCapacityRefusalMessage } from "@traycer-clients/shared/host-client/sandbox-control";

describe("a marked claim whose sandbox rests, woken by the person's Retry", () => {
  it("records the rest as uncertain once, then wakes, sends once and records the receipt", async () => {
    const row = await seedMarkedClaim("sending", false);
    const awake = mocks.sandboxes;
    mocks.sandboxes = awake.map((sandbox) => ({
      ...sandbox,
      state: "stopped" as const,
    }));
    mocks.wake.mockImplementation(() => {
      mocks.sandboxes = awake;
      answerHost(SANDBOX_HOST, CODEX_READY);
      return Promise.resolve({ kind: "awake" });
    });
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    const retry = await screen.findByTestId("pending-sandbox-dispatch-retry");
    expect(syncCount("uncertain-driver")).toBe(1);
    expect(createChatCalls()).toEqual([]);

    await untilBoundaryPassed(row);
    fireEvent.click(retry);

    await waitForCreateChats(1);
    await waitFor(() => {
      expect(servedPending(row)).toMatchObject({
        dispatch: null,
        delivery: { chatId: row.chatId },
      });
    });
    await Promise.all(markedRuns());
    expect(mocks.wake).toHaveBeenCalledTimes(1);
    expect(
      subsequencePrefix(syncKinds(), [
        "uncertain-driver",
        "retry-driver",
        "observe-driver",
        "record-driver-receipt",
      ]),
    ).toEqual([
      "uncertain-driver",
      "retry-driver",
      "observe-driver",
      "record-driver-receipt",
    ]);
    // While the wake runs no uncertainty is recorded again.
    expect(syncCount("uncertain-driver")).toBe(1);
    expect(createChatCalls()).toHaveLength(1);
    expect(writesTo(row.pendingKey)).toEqual([]);
    expect(main.raw(row.pendingKey)).not.toBeNull();
  });

  it.each([
    { pair: "two marked claims", owner: "marked", peer: "marked", check: 0 },
    {
      pair: "a marked owner and ordinary chat",
      owner: "marked",
      peer: "ordinary",
      check: 1,
    },
    {
      pair: "an ordinary owner and marked chat",
      owner: "ordinary",
      peer: "marked",
      check: 1,
    },
    {
      pair: "two ordinary claims",
      owner: "ordinary",
      peer: "ordinary",
      check: 0,
    },
  ] as const)(
    "spends one shared Resume across $pair and a reload",
    async ({ owner, peer, check }) => {
      const row = await seedPendingClaim(owner, "uncertain", false);
      const follower = await seedPendingClaim(peer, "uncertain", false);
      const requests = () =>
        [row, follower].map(({ id }) => {
          const send = usePendingSandboxSendStore.getState().sends[id];
          return {
            request: send.request,
            input: send.dispatch?.input,
            source: send.landingSource,
          };
        });
      const original = structuredClone(requests());
      const wake = await import("@/lib/sandboxes/sandbox-wake");
      const real = await vi.importActual<typeof wake>(
        "@/lib/sandboxes/sandbox-wake",
      );
      const starts = vi
        .spyOn(wake, "startSandboxWake")
        .mockImplementation(real.startSandboxWake);
      onTestFinished(() => starts.mockRestore());
      const resting = mocks.sandboxes.map((sandbox) => ({
        ...sandbox,
        state: "suspended" as const,
        operation: sandboxOperationFixture({
          at: 100,
          fromState: "awake",
          state: "suspended",
        }),
      }));
      mocks.sandboxes = resting;
      mocks.listSandboxes.mockResolvedValue(listAnswers(resting));
      const lost = {
        kind: "network-error",
        detail: "the request never completed (TimeoutError)",
      } as const;
      const first = deferred<typeof lost>();
      const atIssue: unknown[] = [];
      mocks.runSandboxVerb
        .mockReturnValueOnce(first.promise)
        .mockImplementation(() => {
          atIssue.push(servedPending(row));
          return Promise.resolve(lost);
        });
      onTestFinished(() => first.resolve(lost));
      answerHost(SANDBOX_HOST, CODEX_READY);
      mount();
      const retry = "pending-sandbox-dispatch-retry";
      await waitFor(() => expect(screen.getAllByTestId(retry)).toHaveLength(2));
      fireEvent.click(screen.getAllByTestId(retry)[0]);
      await waitFor(() =>
        expect(mocks.runSandboxVerb).toHaveBeenCalledTimes(1),
      );
      await untilBoundaryPassed(row);
      fireEvent.click(
        within(screen.getAllByTestId("pending-sandbox-send")[1]).getByTestId(
          retry,
        ),
      );
      await waitFor(() => expect(starts).toHaveBeenCalledTimes(2));
      const [{ client }] = starts.mock.calls[0];
      await act(async () => {
        first.resolve(lost);
        await first.promise;
      });
      const checks = () =>
        within(screen.getByTestId("pending-sandbox-sends")).getAllByRole(
          "button",
          {
            name: "Check again",
          },
        );
      await waitFor(() => expect(checks()).toHaveLength(2));
      expect(mocks.runSandboxVerb).toHaveBeenCalledTimes(1);
      expect(servedPending(row)?.observationRequestedAt).not.toBe(
        servedPending(follower)?.observationRequestedAt,
      );
      expect(mocks.runSandboxVerb.mock.calls[0]?.slice(0, 3)).toEqual([
        SANDBOX_ID,
        "resume",
        "send",
      ]);
      if (owner === "marked" && peer === "marked") {
        // Accept the check mailbox, refuse the spend, then allow another explicit check.
        main.script("wake-driver", "recorded", true);
        main.script("wake-driver", "held", false);
        fireEvent.click(checks()[0]);
        await waitFor(() => expect(syncCount("wake-driver")).toBe(4));
        expect(mocks.runSandboxVerb).toHaveBeenCalledTimes(1);
      }
      fireEvent.click(checks()[check]);
      await waitFor(() =>
        expect(mocks.runSandboxVerb).toHaveBeenCalledTimes(2),
      );
      expect(atIssue).toMatchObject([
        { dispatch: { wakeUnconfirmed: { resent: true } } },
      ]);
      expect(mocks.runSandboxVerb.mock.calls[1]?.slice(0, 3)).toEqual([
        SANDBOX_ID,
        "resume",
        "send",
      ]);

      await reloadFromMain();
      mount();
      await waitFor(() => expect(checks()).toHaveLength(2));
      const before = mocks.refetchSandboxes.mock.calls.length;
      fireEvent.click(checks()[0]);
      expect(mocks.refetchSandboxes.mock.calls.length).toBeGreaterThan(before);
      const operations =
        await import("@/stores/sandboxes/unconfirmed-sandbox-operations");
      const repeat = vi.spyOn(operations, "takeWakeResend");
      onTestFinished(() => repeat.mockRestore());
      const reads = mocks.listSandboxes.mock.calls.length;
      fireEvent.click(checks()[1]);
      await waitFor(() => expect(repeat).toHaveReturnedTimes(1));
      expect(repeat.mock.calls[0][0].client).not.toBe(client);
      expect(mocks.listSandboxes.mock.calls.length).toBeGreaterThan(reads);
      expect(mocks.runSandboxVerb).toHaveBeenCalledTimes(2);
      expect(writesTo(follower.retryKey)).toEqual(
        check === 1
          ? ["put-retry", "put-retry", "put-retry"]
          : ["put-retry", "put-retry"],
      );
      expect(servedPending(follower)).toMatchObject({
        dispatch: { wakeUnconfirmed: { repeatOwnerId: row.id } },
      });
      expect(requests()).toEqual(original);
      expect(syncCount("retry-driver")).toBe(
        [owner, peer].filter((kind) => kind === "marked").length,
      );
      if (owner === "marked") expect(writesTo(row.pendingKey)).toEqual([]);
      if (peer === "marked") expect(writesTo(follower.pendingKey)).toEqual([]);
      expect(createChatCalls()).toEqual([]);
    },
  );

  it("leaves a foreign owner's lost Start in its mailbox without spending it", async () => {
    const row = await seedMarkedClaim("uncertain", false);
    mocks.sandboxes = mocks.sandboxes.map((sandbox) => ({
      ...sandbox,
      state: "stopped" as const,
    }));
    mocks.wake.mockResolvedValue({
      kind: "unconfirmed",
      name: "Sandbox",
      source: "stopped",
      evidence: { verb: "start", result: "unproved", cause: null },
    });
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();
    fireEvent.click(
      await screen.findByTestId("pending-sandbox-dispatch-retry"),
    );
    await screen.findByRole("button", { name: "Check again" });
    await reloadFromMain();
    main.clearCalls();
    holdLocksAsForeignWindow();
    mount();
    const before = main.raw(row.pendingKey);
    fireEvent.click(await screen.findByRole("button", { name: "Check again" }));
    await waitFor(() => expect(writesTo(row.retryKey)).toEqual(["put-retry"]));
    expect(JSON.parse(main.raw(row.retryKey) ?? "null")).toMatchObject({
      checkWakeAt: servedPending(row)?.observationRequestedAt,
    });
    expect(main.raw(row.pendingKey)).toBe(before);
    expect(syncCount("wake-driver")).toBe(0);
    expect(mocks.runSandboxVerb).not.toHaveBeenCalled();
  });

  it("returns the draft on a later plain Stop after a server-held Resume", async () => {
    publishAccountBinding();
    const row = await seedMarkedClaim("uncertain", false);
    mocks.sandboxes = mocks.sandboxes.map((sandbox) => ({
      ...sandbox,
      state: "suspended" as const,
    }));
    mocks.wake.mockResolvedValue({
      kind: "unconfirmed",
      name: "Sandbox",
      previousAt: 100,
      evidence: { verb: "resume", result: "unproved", cause: "network" },
    });
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();
    fireEvent.click(
      await screen.findByTestId("pending-sandbox-dispatch-retry"),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Check again" }));
    answerSandboxRows(
      mocks.sandboxes.map((sandbox) => ({
        ...sandbox,
        state: "stopped",
        operation: sandboxOperationFixture({
          at: 200,
          fromState: "awake",
          state: "stopped",
        }),
      })),
      Date.now() + 60_000,
    );
    await waitFor(() => expect(main.commits).toBe(1));
    expect(main.drafts.get(recoveryDraftIdOf(row.id))).toMatchObject({
      text: "fix the login bug",
      destination: { target: { kind: "existing", sandboxId: SANDBOX_ID } },
    });
    expect(mocks.runSandboxVerb).not.toHaveBeenCalled();
    expect(syncCount("wake-failed-driver")).toBe(0);
    expect(createChatCalls()).toEqual([]);
  });

  it("records a refused wake with its code, and a later Retry wakes, sends once and records the receipt", async () => {
    const row = await seedMarkedClaim("sending", false);
    const awake = mocks.sandboxes;
    mocks.sandboxes = awake.map((sandbox) => ({
      ...sandbox,
      state: "stopped" as const,
      failureCode: SANDBOX_START_SLOT_UNAVAILABLE,
    }));
    mocks.wake.mockResolvedValue({
      kind: "failed",
      detail: "no room",
      failureCode: SANDBOX_START_SLOT_UNAVAILABLE,
    });
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    await untilBoundaryPassed(row);
    fireEvent.click(
      await screen.findByTestId("pending-sandbox-dispatch-retry"),
    );

    await waitFor(() => {
      expect(syncCount("wake-failed-driver")).toBe(1);
    });
    const line = await screen.findByTestId("pending-sandbox-dispatch");
    await waitFor(() => {
      expect(
        within(line).getByText(
          sandboxWakeCapacityRefusalMessage(SANDBOX_START_SLOT_UNAVAILABLE) ??
            "",
        ),
      ).toBeDefined();
    });
    expect(servedPending(row)).toMatchObject({
      dispatch: { status: "sending", blocker: "wake" },
    });
    expect(createChatCalls()).toEqual([]);

    mocks.wake.mockImplementation(() => {
      mocks.sandboxes = awake;
      answerHost(SANDBOX_HOST, CODEX_READY);
      return Promise.resolve({ kind: "awake" });
    });
    await untilBoundaryPassed(row);
    fireEvent.click(
      await screen.findByTestId("pending-sandbox-dispatch-retry"),
    );

    await waitForCreateChats(1);
    await waitFor(() => {
      expect(servedPending(row)).toMatchObject({
        dispatch: null,
        delivery: { chatId: row.chatId },
      });
    });
    await Promise.all(markedRuns());
    expect(syncCount("retry-driver")).toBe(2);
    expect(mocks.wake).toHaveBeenCalledTimes(2);
    expect(createChatCalls()).toHaveLength(1);
    expect(writesTo(row.pendingKey)).toEqual([]);
  });
});
