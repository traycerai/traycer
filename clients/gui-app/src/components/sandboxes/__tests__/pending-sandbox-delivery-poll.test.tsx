// Load the shared boundary mocks before importing the components under test.
import {
  answerHost,
  answerSandboxRows,
  CODEX_READY,
  createChatCalls,
  deliveryLines,
  listAnswers,
  mocks,
  mount,
  mountDroppableStrip,
  PERSONAL_ENVIRONMENT_ID,
  SANDBOX_HOST,
  SANDBOX_ID,
  sandboxListState,
  seed,
  SEEDED,
  SEND_ID,
} from "./pending-sandbox-send-fixture";
import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  __resetDocumentVisibilitySubscribersForTests,
  __setBrowserDocumentHiddenForTests,
} from "@/lib/dom/document-visibility";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import {
  MESSAGE_CONTENT,
  pendingSend,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { sandboxQueryKeys } from "@/lib/query-keys";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";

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

/** A message claimed for its sandbox `ago` ms before the clock's start. */
function claimedAgo(ago: number): void {
  usePendingSandboxSendStore.getState().add(
    pendingSend({
      id: SEND_ID,
      request: { kind: "chat", parentId: null, placement: null },
      createdAt: START - ago - 1_000,
      observationRequestedAt: START - ago,
      dispatch: {
        input: {
          epicId: "epic-1",
          hostId: SANDBOX_HOST,
          parentId: null,
          chatId: "claimed-chat",
          title: "",
          workspaceMode: "folderless",
          worktreeIntent: null,
          settings: PICKED_SETTINGS,
          initialMessage: {
            messageId: "claimed-message",
            clientActionId: "claimed-action",
            content: sendable(MESSAGE_CONTENT),
            sender: { type: "user", userId: "user-1" },
            settings: PICKED_SETTINGS,
            accountContext: { type: "PERSONAL" },
            sentFromHostId: null,
          },
        },
        status: "sending",
        delivery: {
          chatId: "claimed-chat",
          hostId: SANDBOX_HOST,
          sandboxId: SANDBOX_ID,
          readySeconds: 24,
        },
      },
    }),
  );
}

const pass = (ms: number): Promise<void> =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

/** The driver mounts its work once it holds the send, in the same instant. */
async function mountDriver(): Promise<void> {
  mount();
  await pass(0);
}

describe("the list reads a claimed message waits on", () => {
  let readsAt: number[] = [];

  beforeEach(() => {
    vi.useFakeTimers({ now: START });
    readsAt = [];
    mocks.refetchSandboxes.mockImplementation(() => {
      readsAt.push(Date.now() - START);
      return Promise.resolve(undefined);
    });
    // Read before the claim, so it cannot let the message go.
    answerSandboxRows([rowIn("awake")], START - 60_000);
    answerHost(SANDBOX_HOST, CODEX_READY);
  });
  afterEach(() => {
    __setBrowserDocumentHiddenForTests(false);
    __resetDocumentVisibilitySubscribersForTests();
  });

  it("asks at once, then every 500 ms for 10 s, then every 2 s", async () => {
    claimedAgo(0);
    await mountDriver();
    expect(readsAt).toEqual([0]);

    await pass(20_000);

    const quick = readsAt.filter((at) => at < 10_000);
    const slow = readsAt.filter((at) => at >= 10_000);
    expect(quick).toEqual(Array.from({ length: 20 }, (_, n) => n * 500));
    expect(slow).toHaveLength(5);
    expect(readsAt).toHaveLength(25);
    expect(createChatCalls()).toEqual([]);
  });

  it("sends the message on the first read after the claim, and asks no faster than every 2 s while its create runs", async () => {
    const answer = Promise.withResolvers<void>();
    mocks.createChatGate = answer.promise;
    mocks.refetchSandboxes.mockImplementationOnce(async () => {
      const sentAt = Date.now();
      readsAt.push(sentAt - START);
      await new Promise((resolve) => setTimeout(resolve, 300));
      answerSandboxRows([rowIn("awake")], sentAt);
      return undefined;
    });
    claimedAgo(1);
    await mountDriver();
    await pass(400);

    expect(readsAt).toEqual([0]);
    expect(createChatCalls()).toHaveLength(1);

    await pass(6_000);
    expect(readsAt.length).toBeLessThanOrEqual(4);
    answer.resolve();
    await pass(0);
  });

  it("asks nothing while the window is hidden, and once when it shows again", async () => {
    __setBrowserDocumentHiddenForTests(true);
    claimedAgo(0);
    await mountDriver();
    await pass(4_000);
    expect(readsAt).toEqual([]);

    act(() => __setBrowserDocumentHiddenForTests(false));
    expect(readsAt).toEqual([4_000]);
  });

  it.each([
    ["claimed more than 10 s ago", 10_000, "awake", START - 60_000],
    ["whose sandbox is still waking", 0, "resuming", START + 60_000],
  ] as const)(
    "keeps the 2 s pace for a message %s",
    async (_label, ago, state, readAt) => {
      answerSandboxRows([rowIn(state)], readAt);
      claimedAgo(ago);
      await mountDriver();
      await pass(6_500);

      expect(readsAt).toEqual([2_000, 4_000, 6_000]);
    },
  );
});

describe("a list read already out when the message is claimed", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: START });
    sandboxListState.realRows = true;
    answerHost(SANDBOX_HOST, CODEX_READY);
  });

  it("times the read that let the message go, on its delivery line", async () => {
    const { lines } = deliveryLines();
    mocks.listSandboxes.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 700));
      return listAnswers([rowIn("awake")]);
    });
    seed(SEEDED);
    await mountDriver();
    await pass(5_000);

    expect(lines()).toEqual([
      expect.objectContaining({ outcome: "delivered" }),
    ]);
    const { listReadMs } = z
      .object({ listReadMs: z.number() })
      .parse(lines()[0]);
    // The 700 ms the list took, and the few ms until the app has read it.
    expect(listReadMs).toBeGreaterThanOrEqual(700);
    expect(listReadMs).toBeLessThan(710);
  });

  it.each([
    { name: "is replaced by a new one", answerMs: 200 },
    {
      name: "is replaced once: a slow new one is left to answer",
      answerMs: 700,
    },
  ])("$name", async ({ answerMs }) => {
    // The list answers once, the next read never does, and the ones after it
    // take `answerMs`.
    mocks.listSandboxes
      .mockResolvedValueOnce(listAnswers([rowIn("awake")]))
      .mockImplementationOnce(() => Promise.withResolvers<never>().promise)
      .mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve, answerMs));
        return listAnswers([rowIn("awake")]);
      });
    // A message still waiting for its sandbox watches the list.
    seed({ ...SEEDED, phase: "creating" });
    await mountDriver();
    // Its next poll sends the read that is still out at the claim.
    await pass(3_000);
    expect(mocks.listSandboxes).toHaveBeenCalledTimes(2);

    // Claimed 1 ms ago, so the read sent now is after it.
    act(() => claimedAgo(-2_999));
    await pass(answerMs - 1);
    expect(createChatCalls()).toEqual([]);
    // The new read is the only one: the ticks since joined it.
    expect(mocks.listSandboxes).toHaveBeenCalledTimes(3);

    await pass(10);
    expect(createChatCalls()).toHaveLength(1);
  });

  it("is left to answer when the same claim starts its quick reads again", async () => {
    // Every read after the claim finds the sandbox waking: the 2 s pace.
    mocks.listSandboxes.mockResolvedValue(listAnswers([rowIn("resuming")]));
    claimedAgo(1);
    const { client } = mountDroppableStrip();
    await pass(1_900);
    const readsBefore = mocks.listSandboxes.mock.calls.length;

    mocks.listSandboxes.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 700));
      return listAnswers([rowIn("awake")]);
    });
    await pass(200);
    expect(mocks.listSandboxes).toHaveBeenCalledTimes(readsBefore + 1);

    // Rows from no read of the list say nothing of the sandbox now, so the
    // claim reads quickly again, with the slow read still out.
    act(() => {
      client.setQueriesData(
        { queryKey: sandboxQueryKeys.listAll() },
        { sandboxes: [rowIn("resuming")] },
      );
    });
    await pass(400);
    expect(createChatCalls()).toEqual([]);
    expect(mocks.listSandboxes).toHaveBeenCalledTimes(readsBefore + 1);

    await pass(210);
    expect(createChatCalls()).toHaveLength(1);
  });
});
