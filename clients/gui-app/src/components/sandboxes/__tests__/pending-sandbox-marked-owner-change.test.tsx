// The harness installs the desktop bridge before the stores load: keep it first.
import {
  CODEX_READY,
  SANDBOX_HOST,
  answerHost,
  createChatCalls,
  main,
  markedRuns,
  mocks,
  mount,
  publishDeliveryBinding,
  recoveryDraftIdOf,
  seedMarkedClaim,
  untilBoundaryPassed,
  waitForCreateChats,
  type MarkedRow,
} from "./marked-pending-send-harness";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen } from "@testing-library/react";
import { HOST_OWNER_CHANGED_MESSAGE } from "@/lib/host/host-owner";
import {
  installHostDirectoryRows,
  resetHostDirectoryRows,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";

const shown = vi.hoisted(() => ({ lines: [] as string[] }));
vi.mock("@/lib/reportable-error-toast", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/reportable-error-toast")>()),
  reportableWarningToast: (line: string) => void shown.lines.push(line),
}));

/** The host refused it, so it waits for the person's Retry. */
async function retryUnder(owner: typeof PERSONAL): Promise<MarkedRow> {
  publishDeliveryBinding();
  const row = await seedMarkedClaim("sending", false);
  mocks.createChatRefusal = {
    kind: "local-store-unavailable",
    message: "The local store is busy.",
    remedy: "Try again after the other window closes.",
  };
  answerHost(SANDBOX_HOST, CODEX_READY);
  mount();
  const sendAgain = await screen.findByTestId("sandbox-refusal-send-again");
  await Promise.all(markedRuns());
  mocks.createChatRefusal = null;
  await untilBoundaryPassed(row);
  act(() => installHostDirectoryRows([owner]));
  fireEvent.click(sendAgain);
  return row;
}

const PERSONAL = sandboxHostEntry(SANDBOX_HOST, null);
const TEAM = sandboxHostEntry(SANDBOX_HOST, { id: "team-1", name: "Team" });

describe("a Start page message whose sandbox changes owner while it waits", () => {
  beforeEach(() => {
    shown.lines.length = 0;
  });
  afterEach(() => resetHostDirectoryRows());

  it("goes back to the Start page, and says why once", async () => {
    const row = await retryUnder(TEAM);

    // The harness moves the clock waitFor counts by.
    for (let turn = 0; turn < 200 && main.commits === 0; turn += 1)
      await act(() => vi.advanceTimersByTimeAsync(10));
    expect(main.commits).toBe(1);
    expect(main.raw(row.pendingKey)).toBe("null");
    expect(main.drafts.get(recoveryDraftIdOf(row.id))).toMatchObject({
      text: "fix the login bug",
    });
    expect(createChatCalls()).toHaveLength(1);
    expect(shown.lines).toEqual([HOST_OWNER_CHANGED_MESSAGE]);
  });

  it("is sent when the owner is the same", async () => {
    await retryUnder(PERSONAL);
    await waitForCreateChats(2);
    expect(shown.lines).toEqual([]);
  });
});
