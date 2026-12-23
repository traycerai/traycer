// The harness installs the desktop bridge before the stores load: keep it first.
import {
  CODEX_READY,
  SANDBOX_HOST,
  SANDBOX_ID,
  answerHost,
  createChatCalls,
  main,
  mocks,
  pendingSendSurfaceKey,
  readStagedSandbox,
  receiptRecordedFor,
  recoveryDraftIdOf,
  seedRefusedMarkedRow,
  syncCount,
  type MarkedRow,
} from "./marked-pending-send-harness";
import { describe, expect, it } from "vitest";
import { waitFor } from "@testing-library/react";

/** The row's sandbox as the next list read shows it. */
function sandboxNow(state: "suspended" | "destroyed"): void {
  mocks.sandboxes = mocks.sandboxes.map((sandbox) => ({ ...sandbox, state }));
  answerHost(SANDBOX_HOST, CODEX_READY);
}

/** Main recorded one return for `reason` and finished it into the recovery draft; nothing was sent again. */
async function givenBack(
  row: MarkedRow,
  reason: string,
  creates: number,
): Promise<unknown> {
  await waitFor(() => {
    expect(main.commits).toBe(1);
  });
  expect(main.returnReasons).toEqual([reason]);
  expect(syncCount("return-driver")).toBe(1);
  expect(main.raw(row.pendingKey)).toBe("null");
  expect(createChatCalls()).toHaveLength(creates);
  const draftId = recoveryDraftIdOf(row.id);
  const draft = main.drafts.get(draftId);
  expect(draft).toMatchObject({ draftId, text: "fix the login bug" });
  return draft?.destination;
}

describe("a marked row given back on its own, where legacy's watched return gives one back", () => {
  it("goes back on its sandbox once the sandbox rests, with the rested receipt", async () => {
    const row = await seedRefusedMarkedRow();

    sandboxNow("suspended");

    const destination = await givenBack(row, "cancel", 1);
    expect(destination).toMatchObject({
      target: { kind: "existing", sandboxId: SANDBOX_ID },
    });
    await waitFor(() => {
      expect(receiptRecordedFor(row.id)).toMatchObject({
        kind: "rested",
        sandboxId: SANDBOX_ID,
        returned: { kind: "landing-draft", draftId: recoveryDraftIdOf(row.id) },
      });
    });
  });

  it("goes back once its sandbox ended, asking for that sandbox afresh, with the ended receipt", async () => {
    const row = await seedRefusedMarkedRow();
    const target = readStagedSandbox(pendingSendSurfaceKey(row.id))?.target;

    sandboxNow("destroyed");

    expect(await givenBack(row, "cancel", 1)).toMatchObject({
      target: { kind: target?.kind },
    });
    await waitFor(() => {
      expect(receiptRecordedFor(row.id)).toMatchObject({
        kind: "ended",
        sandboxId: SANDBOX_ID,
      });
    });
  });
});
