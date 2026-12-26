// The harness installs the desktop bridge before the stores load: keep it first.
import {
  LANDING_SOURCE,
  markedRuns,
  seedMarkedClaim,
  servedPending,
} from "./marked-pending-send-harness";
import {
  answerHost,
  CODEX_READY,
  createChatCalls,
  deliveryLines,
  listAnswers,
  mocks,
  mount,
  PERSONAL_ENVIRONMENT_ID,
  SANDBOX_HOST,
  SANDBOX_ID,
  sandboxListState,
  seed,
  SEEDED,
} from "./pending-sandbox-send-fixture";
import { act, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { SandboxFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";

const START = Date.parse("2026-12-24T23:00:00Z");

function rowIn(state: SandboxSummary["state"]): SandboxSummary {
  return sandboxSummaryFixture({
    id: SANDBOX_ID,
    hostId: SANDBOX_HOST,
    state,
    environmentId: PERSONAL_ENVIRONMENT_ID,
    guestConfigured: true,
    phase: "ready",
  });
}

function answerOneRow(state: SandboxSummary["state"], afterMs: number): void {
  mocks.getSandbox.mockImplementation(async (): Promise<SandboxFetchResult> => {
    await new Promise((resolve) => setTimeout(resolve, afterMs));
    return { kind: "ok", sandbox: rowIn(state) };
  });
}

const pass = (ms: number): Promise<void> =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

const listReadOf = (line: unknown): number =>
  z.object({ listReadMs: z.number() }).parse(line).listReadMs;

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  sandboxListState.realRows = true;
  // The card on screen reads the list too. It never answers here, so only the
  // one-row read can move the message.
  mocks.listSandboxes.mockReturnValue(Promise.withResolvers<never>().promise);
  answerHost(SANDBOX_HOST, CODEX_READY);
});

describe("a claimed message's wait for its sandbox", () => {
  it.each([
    { name: "a legacy send", send: {} },
    {
      name: "a marked send",
      send: { id: "send-one-row", landingSource: LANDING_SOURCE },
    },
  ])("reads only the one row for $name", async ({ send }) => {
    const { lines } = deliveryLines();
    answerOneRow("awake", 700);
    seed({ ...SEEDED, send });
    mount();
    await pass(5_000);

    expect(createChatCalls()).toHaveLength(1);
    expect(mocks.getSandbox).toHaveBeenCalledWith(SANDBOX_ID);
    // The card's own read, still out: the wait asked for no other.
    expect(mocks.listSandboxes).toHaveBeenCalledTimes(1);
    expect(lines()).toEqual([
      expect.objectContaining({ outcome: "delivered" }),
    ]);
    // The 700 ms the one-row read took, and the few ms until the app read it.
    expect(listReadOf(lines()[0])).toBeGreaterThanOrEqual(700);
    expect(listReadOf(lines()[0])).toBeLessThan(710);
  });

  it.each(["stopped", "suspended"] as const)(
    "wakes and sends nothing when the row reads %s",
    async (state) => {
      const marked = await seedMarkedClaim("sending", false);
      answerOneRow(state, 0);
      seed(SEEDED);
      mount();
      await pass(5_000);
      await act(() => Promise.all(markedRuns()));

      expect(mocks.getSandbox).toHaveBeenCalledWith(SANDBOX_ID);
      expect(createChatCalls()).toEqual([]);
      expect(mocks.runSandboxVerb).not.toHaveBeenCalled();
      expect(servedPending(marked)?.delivery).toBeNull();
    },
  );

  it("keeps the send while the row is 404 and the list cannot be read", async () => {
    mocks.listSandboxes.mockResolvedValue({
      kind: "network-error",
      detail: "down",
    });
    seed(SEEDED);
    mount();
    await pass(10_000);

    expect(mocks.listSandboxes).toHaveBeenCalled();
    expect(createChatCalls()).toEqual([]);
    expect(screen.queryByTestId("sandbox-refusal-line")).toBeNull();

    mocks.listSandboxes.mockResolvedValue(listAnswers([rowIn("awake")]));
    await pass(10_000);
    expect(createChatCalls()).toHaveLength(1);
  });
});
