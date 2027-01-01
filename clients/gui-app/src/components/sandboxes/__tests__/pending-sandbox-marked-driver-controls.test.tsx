// The harness installs the desktop bridge before the stores load: keep it first.
import {
  LANDING_SOURCE,
  readStagedSandbox,
  useStagedSandboxStore,
  stageKeyOf,
  stageRetryKeyOf,
  pendingSendSurfaceKey,
  CODEX_READY,
  SANDBOX_HOST,
  SEEDED,
  SEND_ID,
  answerHost,
  answerReadySettings,
  createChatCalls,
  deferred,
  legacyRuns,
  main,
  markedRuns,
  mocks,
  mount,
  pendingDispatchInFlight,
  reloadFromMain,
  seed,
  seedMarkedClaim,
  servedPending,
  servedPendingOf,
  servedRetryRequestId,
  settleAsyncWork,
  subsequencePrefix,
  syncCount,
  untilBoundaryPassed,
  syncKinds,
  usePendingSandboxSendStore,
  waitForCreateChats,
  writesTo,
  type MarkedRow,
} from "./marked-pending-send-harness";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";

import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import {
  chooseAcme,
  ACME_ACCOUNT,
} from "@/hooks/sandboxes/__tests__/sandbox-payer-fixture";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import { stagedRunActive } from "@/lib/sandboxes/staged-sandbox-run";

describe("a desktop owner taking up a pending Retry", () => {
  it.each(["refused", "lost account"])(
    "sends the pressed payer after a %s create",
    async (kind) => {
      const id = "retry-payer-" + kind;
      const surface = pendingSendSurfaceKey(id);
      const key = stageKeyOf(id);
      seed({
        ...SEEDED,
        phase: "creating",
        created: false,
        send: { id, landingSource: LANDING_SOURCE },
      });
      const stage = readStagedSandbox(surface);
      if (!stage?.clientRequestId) throw new Error("missing create");
      if (kind === "lost account") {
        main.setRaw(
          key,
          JSON.stringify({ ...stage, createAccount: { type: "TEAM" } }),
        );
        await reloadFromMain();
        expect(readStagedSandbox(surface)?.clientRequestId).not.toBe(
          stage.clientRequestId,
        );
        expect(JSON.parse(main.raw(key) ?? "null")).toMatchObject({
          clientRequestId: readStagedSandbox(surface)?.clientRequestId,
        });
      } else
        useStagedSandboxStore.getState().report(surface, {
          failure: { kind: "unavailable", freshCreateKey: true },
        });
      mocks.createSandbox.mockResolvedValue({
        kind: "network-error",
        detail: "offline",
      });
      const locks = installFakeWebLocks();
      onTestFinished(locks.restore);
      const release = locks.holdGrants();
      onTestFinished(release);
      chooseAcme();
      mount();
      expect(
        (await screen.findByTestId("sandbox-retry-payer")).textContent,
      ).toBe("Retry uses Acme's credits.");
      expect(mocks.createSandbox).not.toHaveBeenCalled();
      fireEvent.click(
        screen.getByRole("button", {
          name: kind === "refused" ? "Retry" : "Retry creation",
        }),
      );
      expect(main.raw(stageRetryKeyOf(id))).not.toBeNull();
      await act(() =>
        useAccountContextStore.setState({
          accountContext: { type: "PERSONAL" },
        }),
      );
      release();
      await waitFor(() => {
        expect(mocks.createSandbox).toHaveBeenCalledTimes(1);
        expect(stagedRunActive(surface)).toBe(false);
      });
      const request = mocks.createSandbox.mock.calls[0][0];
      expect(request.accountContext).toEqual(ACME_ACCOUNT);
      expect(request.clientRequestId).not.toBe(stage.clientRequestId);
      expect(JSON.parse(main.raw(key) ?? "null")).toMatchObject({
        clientRequestId: request.clientRequestId,
        createAccount: ACME_ACCOUNT,
      });
    },
  );
});

/** Every create the host saw for this row's chat, in order. */
function createsOf(row: MarkedRow) {
  return createChatCalls().filter((call) => call.input.chatId === row.chatId);
}

describe("a marked row and a legacy row in one window", () => {
  it("drives each through its own runner, with one create each and no write of the legacy lifecycle to the marked record", async () => {
    const row = await seedMarkedClaim("sending", false);
    seed(SEEDED);
    const create = deferred<void>();
    mocks.createChatGate = create.promise;
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    await waitForCreateChats(2);
    const legacyClaim = servedPendingOf(SEND_ID)?.dispatch;
    expect(pendingDispatchInFlight(row.id)).toBe(true);
    expect(pendingDispatchInFlight(SEND_ID)).toBe(true);
    expect(markedRuns().length).toBeGreaterThan(0);
    expect(legacyRuns().length).toBeGreaterThan(0);

    // A reload of the stores and a re-render of both drivers, mid-flight.
    await usePendingSandboxSendStore.persist.rehydrate();
    answerHost(SANDBOX_HOST, CODEX_READY);
    expect(pendingDispatchInFlight(row.id)).toBe(true);
    expect(pendingDispatchInFlight(SEND_ID)).toBe(true);
    expect(createChatCalls()).toHaveLength(2);

    create.resolve();
    await Promise.all([...markedRuns(), ...legacyRuns()]);

    expect(createsOf(row).map((call) => call.issueGuarded)).toEqual([true]);
    expect(createChatCalls()).toHaveLength(2);
    expect(pendingDispatchInFlight(row.id)).toBe(false);
    expect(pendingDispatchInFlight(SEND_ID)).toBe(false);
    expect(servedPending(row)).toMatchObject({
      dispatch: null,
      delivery: { chatId: row.chatId },
    });

    // Both marked and legacy creates carry an issue guard at the send boundary.
    const legacyCalls = createChatCalls().filter(
      (call) => call.input.chatId !== row.chatId,
    );
    expect(legacyCalls).toHaveLength(1);
    const [{ input: legacyRequest, issueGuarded }] = legacyCalls;
    expect(legacyClaim).toEqual(
      expect.objectContaining({ input: legacyRequest }),
    );
    expect(issueGuarded).toBe(true);
    expect(usePendingSandboxSendStore.getState().sends[SEND_ID]).toMatchObject({
      dispatch: null,
      delivery: { chatId: legacyRequest.chatId },
    });

    expect(
      subsequencePrefix(syncKinds(), [
        "prepare-driver",
        "check-driver",
        "observe-driver",
        "cancel",
        "prepare-driver",
        "check-driver",
        "cancel",
        "prepare-driver",
        "check-driver",
        "record-driver-receipt",
        "cancel",
      ]),
    ).toEqual([
      "prepare-driver",
      "check-driver",
      "observe-driver",
      "cancel",
      "prepare-driver",
      "check-driver",
      "cancel",
      "prepare-driver",
      "check-driver",
      "record-driver-receipt",
      "cancel",
    ]);
    expect(writesTo(row.pendingKey)).toEqual([]);
  });
});

describe("an accepted create whose receipt main did not record", () => {
  it.each([
    // Held is asked for again after each of the four waits.
    { answer: "held" as const, asks: 5 },
    { answer: "uncertain" as const, asks: 1 },
  ])(
    "records the claim uncertain on a $answer receipt, then settles with one repeat create after Retry",
    async ({ answer, asks }) => {
      const row = await seedMarkedClaim("sending", false);
      for (let ask = 0; ask < asks; ask += 1)
        main.script("record-driver-receipt", answer, false);
      answerHost(SANDBOX_HOST, CODEX_READY);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      onTestFinished(() => {
        vi.useRealTimers();
      });
      mount();

      await main.whenAsked("record-driver-receipt", 1);
      await act(() => vi.advanceTimersByTimeAsync(100 + 400 + 1_500 + 5_000));
      vi.useRealTimers();
      const retry = await screen.findByTestId("pending-sandbox-dispatch-retry");
      await Promise.all(markedRuns());
      expect(syncCount("record-driver-receipt")).toBe(asks);
      expect(syncCount("uncertain-driver")).toBe(1);
      expect(pendingDispatchInFlight(row.id)).toBe(false);
      expect(createsOf(row)).toHaveLength(1);
      expect(servedPending(row)).toMatchObject({
        dispatch: { status: "uncertain" },
      });

      // The host answers its own opening again with the chat and nothing more.
      mocks.createChatDeferred = Promise.resolve({ chatId: row.chatId });
      await untilBoundaryPassed(row);
      fireEvent.click(retry);

      await waitForCreateChats(2);
      await waitFor(() => {
        expect(servedPending(row)).toMatchObject({
          dispatch: null,
          delivery: { chatId: row.chatId },
        });
      });
      await Promise.all(markedRuns());
      const requestId = servedRetryRequestId(row);
      expect(requestId).not.toBeNull();
      expect(servedPending(row)?.retryHandledId).toBe(requestId);
      expect(syncCount("retry-driver")).toBe(1);
      expect(syncCount("record-driver-receipt")).toBe(asks + 1);
      expect(
        subsequencePrefix(syncKinds(), [
          "uncertain-driver",
          "retry-driver",
          "prepare-driver",
          "observe-driver",
          "record-driver-receipt",
        ]),
      ).toEqual([
        "uncertain-driver",
        "retry-driver",
        "prepare-driver",
        "observe-driver",
        "record-driver-receipt",
      ]);
      const creates = createsOf(row);
      expect(creates).toHaveLength(2);
      for (const create of creates) {
        expect(create.input.initialMessage?.messageId).toBe(row.messageId);
        expect(create.input.initialMessage?.clientActionId).toBe(
          row.clientActionId,
        );
      }
      expect(pendingDispatchInFlight(row.id)).toBe(false);
      expect(writesTo(row.pendingKey)).toEqual([]);

      await reloadFromMain();
      expect(
        usePendingSandboxSendStore.getState().sends[row.id]?.delivery,
      ).toMatchObject({ chatId: row.chatId });
    },
  );

  it("keeps its latch until restart, with no Retry, when main's receipt is delivered but unconfirmed", async () => {
    const row = await seedMarkedClaim("sending", false);
    main.script("record-driver-receipt", "uncertain", true);
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    await waitFor(() => {
      expect(syncCount("record-driver-receipt")).toBe(1);
    });
    await Promise.all(markedRuns());
    await waitFor(() => {
      expect(servedPending(row)).toMatchObject({
        dispatch: null,
        delivery: { chatId: row.chatId },
      });
    });
    expect(pendingDispatchInFlight(row.id)).toBe(true);
    expect(screen.queryByTestId("pending-sandbox-dispatch-retry")).toBeNull();
    expect(syncCount("uncertain-driver")).toBe(0);
    expect(writesTo(row.retryKey)).toEqual([]);
    expect(createsOf(row)).toHaveLength(1);
  });

  it("does not issue a marked create when a live negative settings receipt arrives during observe-to-issue rehydrate", async () => {
    const row = await seedMarkedClaim("sending", false);
    const originalRehydrate = usePendingSandboxSendStore.persist.rehydrate.bind(
      usePendingSandboxSendStore.persist,
    );
    let flipped = false;
    const rehydrateSpy = vi
      .spyOn(usePendingSandboxSendStore.persist, "rehydrate")
      .mockImplementation(async (...args) => {
        await originalRehydrate(...args);
        if (!flipped && syncCount("observe-driver") > 0) {
          flipped = true;
          mocks.settingsStatus = {
            principal: { kind: "personal" },
            items: [{ kind: "variable", status: "failed" }],
          };
          mocks.settingsReady = false;
        }
      });
    try {
      answerHost(SANDBOX_HOST, CODEX_READY);
      mount();

      await waitFor(() => {
        expect(syncCount("observe-driver")).toBe(1);
      });
      await Promise.all(markedRuns());
      await settleAsyncWork();

      expect(flipped).toBe(true);
      expect(createsOf(row)).toEqual([]);
      expect(pendingDispatchInFlight(row.id)).toBe(false);
      expect(servedPending(row)).toMatchObject({
        dispatch: { status: "sending" },
        delivery: null,
      });

      answerReadySettings();
      answerHost(SANDBOX_HOST, CODEX_READY);
      await waitForCreateChats(1);
      await Promise.all(markedRuns());
      expect(createsOf(row)).toHaveLength(1);
    } finally {
      rehydrateSpy.mockRestore();
    }
  });
});
