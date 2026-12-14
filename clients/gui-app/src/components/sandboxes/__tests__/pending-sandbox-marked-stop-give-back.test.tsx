// The harness installs the desktop bridge before the stores load: keep it first.
import {
  SANDBOX_HOST,
  SANDBOX_ID,
  answerHost,
  createChatCalls,
  deferred,
  main,
  mocks,
  pendingSendSurfaceKey,
  readStagedSandbox,
  receiptRecordedFor,
  recoveryDraftIdOf,
  seedRefusedMarkedRow,
  servedPending,
  syncCount,
  untilBoundaryPassed,
  useStagedSandboxStore,
  type MarkedRow,
} from "./marked-pending-send-harness";
import { CODEX_DOWNLOADING } from "./pending-sandbox-send-fixture";
import { describe, expect, it } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import type { SandboxVerbOutcome } from "@/hooks/sandboxes/use-sandbox-verb-mutation";

/**
 * A confirmed, unclaimed marked row on its created sandbox, held on settings
 * that did not apply while its agent is still downloading, where the setup
 * line offers Stop as legacy's does. Each stop verb records how many Stop
 * intents main had taken when it ran.
 */
async function stoppableRow(): Promise<{
  readonly row: MarkedRow;
  readonly intentsAtVerb: number[];
}> {
  const row = await seedRefusedMarkedRow();
  answerHost(SANDBOX_HOST, CODEX_DOWNLOADING);
  act(() => {
    useStagedSandboxStore.getState().report(pendingSendSurfaceKey(row.id), {
      failure: { kind: "settings", code: "SBX-0520" },
    });
  });
  await screen.findByTestId("sandbox-setup-stop");
  // Main takes a Stop's intent only strictly after the record's last boundary.
  await untilBoundaryPassed(row);
  const intentsAtVerb: number[] = [];
  mocks.stopSandbox.mockImplementation(() => {
    intentsAtVerb.push(syncCount("stop-driver"));
  });
  return { row, intentsAtVerb };
}

describe("a marked row's Stop, recorded by main and given back to its Start-page draft", () => {
  it("records the Stop's intent before the stop verb, then gives the stopped message back on its sandbox", async () => {
    const { row, intentsAtVerb } = await stoppableRow();
    const surface = pendingSendSurfaceKey(row.id);
    const answer = deferred<SandboxVerbOutcome>();
    mocks.verbAnswer = answer.promise;

    fireEvent.click(screen.getByTestId("sandbox-setup-stop"));

    await waitFor(() => {
      expect(mocks.stopSandbox).toHaveBeenCalledWith("stop");
    });
    expect(intentsAtVerb).toEqual([1]);
    const intent = servedPending(row);
    expect(intent).toMatchObject({
      stopRequested: true,
      stopStage: { createdSandboxId: SANDBOX_ID },
      dispatch: null,
    });
    expect(intent?.stopRequestedAt).toBe(intent?.observationRequestedAt);
    expect(readStagedSandbox(surface)?.failure).toEqual({
      kind: "settings",
      code: "pending-send-stop",
    });
    expect(main.commits).toBe(0);

    await act(async () => {
      answer.resolve({ kind: "settled", state: "stopped" });
      await answer.promise;
    });

    const draftId = recoveryDraftIdOf(row.id);
    await waitFor(() => {
      expect(main.commits).toBe(1);
    });
    expect(main.returnReasons).toEqual(["cancel"]);
    expect(syncCount("stop-driver")).toBe(1);
    // This window's own Stop keeps the message on its sandbox, as legacy's does.
    expect(main.drafts.get(draftId)).toMatchObject({
      draftId,
      text: "fix the login bug",
      destination: { target: { sandboxId: SANDBOX_ID } },
    });
    expect(main.raw(row.pendingKey)).toBe("null");
    await waitFor(() => {
      expect(receiptRecordedFor(row.id)).toMatchObject({
        kind: "stopped",
        returned: { kind: "landing-draft", draftId },
      });
    });
    expect(mocks.stopSandbox).toHaveBeenCalledTimes(1);
    expect(createChatCalls()).toHaveLength(1);
  });

  it("keeps the message and says the stop failed when the stop verb fails, giving nothing back", async () => {
    const { row } = await stoppableRow();
    const surface = pendingSendSurfaceKey(row.id);
    let fail: (error: Error) => void = () => undefined;
    const refused = new Promise<SandboxVerbOutcome>((_resolve, reject) => {
      fail = reject;
    });
    mocks.verbAnswer = refused;

    fireEvent.click(screen.getByTestId("sandbox-setup-stop"));
    await waitFor(() => {
      expect(mocks.stopSandbox).toHaveBeenCalledWith("stop");
    });
    await act(async () => {
      fail(new Error("The sandbox would not stop."));
      await refused.catch(() => undefined);
    });

    await waitFor(() => {
      expect(readStagedSandbox(surface)?.failure).toEqual({
        kind: "settings",
        code: "stop",
      });
    });
    await waitFor(() => {
      expect(screen.getByTestId("sandbox-setup-line").textContent).toContain(
        "Couldn't stop",
      );
    });
    expect(servedPending(row)).toMatchObject({ stopRequested: true });
    expect(screen.getByTestId("pending-sandbox-message").textContent).toBe(
      "fix the login bug",
    );
    expect(syncCount("return-driver")).toBe(0);
    expect(main.commits).toBe(0);
    expect(main.drafts.size).toBe(0);
    expect(mocks.stopSandbox).toHaveBeenCalledTimes(1);
    expect(createChatCalls()).toHaveLength(1);
  });
});
