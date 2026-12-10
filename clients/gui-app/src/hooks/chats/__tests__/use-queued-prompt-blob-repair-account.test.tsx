import "../../../../__tests__/test-browser-apis";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import type { ChatEvent } from "@traycer/protocol/persistence/epic/chat-events";

import {
  resetQueuedPromptBlobRepairForTests,
  useQueuedPromptBlobRepair,
} from "@/hooks/chats/use-queued-prompt-blob-repair";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { startImageWrite } from "@/lib/composer/landing-image-store";
import { resetDraftBlobTransportForTests } from "@/lib/drafts/draft-blob-transport";
import type { QueuedPromptBlobRepairVerdict } from "@/lib/drafts/queued-prompt-blob-repair";
import {
  ACCOUNT_A,
  ACCOUNT_B,
  createAccountHost,
} from "@/lib/host/__tests__/account-host-fixtures";
import { useAuthStore } from "@/stores/auth/auth-store";

const passes = vi.hoisted(
  () => [] as Array<Promise<QueuedPromptBlobRepairVerdict>>,
);

// The real repair, with its promise kept: the hook's own continuation has run
// by the time a later await on it resumes.
vi.mock("@/lib/drafts/queued-prompt-blob-repair", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/lib/drafts/queued-prompt-blob-repair")
    >();
  return {
    repairQueuedPromptBlobs: (
      input: Parameters<typeof actual.repairQueuedPromptBlobs>[0],
    ) => {
      const pass = actual.repairQueuedPromptBlobs(input);
      passes.push(pass);
      return pass;
    },
  };
});

vi.mock("sonner", () => ({
  toast: { error: vi.fn() },
}));

function preparationFailed(missingHashes: ReadonlyArray<string>): ChatEvent {
  return {
    eventId: "event-1",
    type: "send.failed",
    timestamp: 1,
    clientActionId: null,
    actor: null,
    message: "Couldn't attach an image.",
    turnId: null,
    messageId: null,
    queueItemId: "queue-item-1",
    approvalId: null,
    blockId: null,
    severity: "error",
    metadata: {
      code: "MISSING_ATTACHMENT_BYTES",
      queueItemId: "queue-item-1",
      messageId: "queued-message-1",
      missingHashes: [...missingHashes],
    },
  };
}

beforeEach(() => {
  installFreshIndexedDb();
  resetQueuedPromptBlobRepairForTests();
  passes.length = 0;
});

afterEach(() => {
  cleanup();
  resetQueuedPromptBlobRepairForTests();
  resetDraftBlobTransportForTests();
  useAuthStore.getState().setSignedOut();
});

describe("a queued-prompt repair across an account change", () => {
  it("neither resumes the queue nor raises a toast when the account changes during the re-upload", async () => {
    const putting = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<{ readonly ok: true }>();
    const host = createAccountHost({
      "drafts.putBlob": () => {
        putting.resolve();
        return answer.promise;
      },
    });
    const hash = await startImageWrite().put(
      new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    );
    const resumeQueue = vi.fn<() => string | null>(() => "action-1");
    const events = [preparationFailed([hash])];
    renderHook(() =>
      useQueuedPromptBlobRepair({
        hostId: host.hostId,
        client: host.client,
        events,
        queue: { status: "paused", items: [{ queueItemId: "queue-item-1" }] },
        canAct: true,
        resumeQueue,
      }),
    );
    await putting.promise;

    await act(async () => {
      host.signIn(ACCOUNT_B);
      answer.resolve({ ok: true });
      await passes[0];
    });

    expect(passes).toHaveLength(1);
    expect(resumeQueue).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    expect(host.sent()).toEqual([
      { method: "drafts.putBlob", account: ACCOUNT_A },
    ]);
  });
});
