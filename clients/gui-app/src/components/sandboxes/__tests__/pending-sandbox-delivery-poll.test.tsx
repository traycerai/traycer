// Load the shared boundary mocks before importing the components under test.
import {
  answerHost,
  answerSandboxRows,
  CODEX_READY,
  createChatCalls,
  mocks,
  mount,
  PERSONAL_ENVIRONMENT_ID,
  SANDBOX_HOST,
  SANDBOX_ID,
  SEND_ID,
} from "./pending-sandbox-send-fixture";
import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
