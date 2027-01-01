import { repairQueuedPromptBlobs } from "@/lib/drafts/queued-prompt-blob-repair";
import { putAndEnd } from "@/lib/composer/__tests__/ended-image-writes";
import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import type { ChatEvent } from "@traycer/protocol/persistence/epic/chat-events";
import type { HostRequester } from "@traycer-clients/shared/host-client/host-client";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";

import type { HostRpcRegistry } from "@/lib/host";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { startImageWrite } from "@/lib/composer/landing-image-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  type DraftBlobClient,
  isDraftBlobConfirmed,
  putDraftBlobs,
  resetDraftBlobTransportForTests,
} from "@/lib/drafts/draft-blob-transport";
import {
  resetQueuedPromptBlobRepairForTests,
  useQueuedPromptBlobRepair,
  type QueueRepairView,
} from "@/hooks/chats/use-queued-prompt-blob-repair";

vi.mock("@/lib/drafts/queued-prompt-blob-repair", { spy: true });

vi.mock("sonner", () => ({ toast: { error: vi.fn(), info: vi.fn() } }));

/**
 * Item B: THE QUEUED-DRAIN MISSING-HASH ARM.
 *
 * Queued sends pause with the item retained. No return to the composer
 * clears its upload confirmation, so Retry would hit the same missing
 * bytes. The durable send.failed event replays in snapshots. Repair on
 * mount and deduplicate deliveries to avoid uploading twice.
 */

const OWNER_ID = "owner-queued-repair";
const HOST_ID = "host-queued-repair";
const QUEUE_ITEM_ID = "queue-item-1";

const blobMocks = vi.hoisted(() => ({
  putBlobCalls: [] as string[],
  ackedHashes: new Set<string>(),
}));

type PutBlobResponse = ResponseOfMethod<HostRpcRegistry, "drafts.putBlob">;

const CLIENT: DraftBlobClient = {
  request: () => Promise.reject(new Error("unexpected request call")),
  requestWithOptions: ((method: string, params: unknown) => {
    if (method !== "drafts.putBlob") {
      return Promise.reject(new Error(`unexpected method ${method}`));
    }
    const sha256 = (params as { readonly sha256: string }).sha256;
    blobMocks.putBlobCalls.push(sha256);
    // Typed as the METHOD's response rather than left to infer from the
    // branches: the inferred union widens the `resolve` below to the union
    // and stops matching `ResponseOfMethod<…, "drafts.putBlob">`.
    const answer: PutBlobResponse = blobMocks.ackedHashes.has(sha256)
      ? { ok: true }
      : { ok: false, reason: "digest-mismatch" };
    return Promise.resolve(answer);
  }) as HostRequester<HostRpcRegistry>["requestWithOptions"],
};

function pngBytes(marker: number): Uint8Array<ArrayBuffer> {
  return new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, marker]);
}

/**
 * A `send.failed` event carrying a queued preparation failure.
 *
 * The bag's `queueItemId`/`messageId` are the QUEUED ITEM's, and are what the
 * arm acts on; the event's own top-level `messageId` is deliberately `null`
 * here, because that is what the host writes for a preparation that fails
 * before the queued message row is persisted. An arm that reached for the
 * event's id instead of the bag's would be reading `null` on this row.
 */
function preparationFailedEvent(input: {
  readonly eventId: string;
  readonly code: string;
  readonly missingHashes: ReadonlyArray<string>;
}): ChatEvent {
  return {
    eventId: input.eventId,
    type: "send.failed",
    timestamp: 1,
    clientActionId: null,
    actor: null,
    message: "Couldn't attach an image.",
    turnId: null,
    messageId: null,
    queueItemId: QUEUE_ITEM_ID,
    approvalId: null,
    blockId: null,
    severity: "error",
    metadata: {
      code: input.code,
      queueItemId: QUEUE_ITEM_ID,
      messageId: "queued-message-1",
      missingHashes: [...input.missingHashes],
    },
  };
}

function pausedQueue(): QueueRepairView {
  return { status: "paused", items: [{ queueItemId: QUEUE_ITEM_ID }] };
}

async function settle(): Promise<void> {
  for (const result of vi.mocked(repairQueuedPromptBlobs).mock.results) {
    if (result.type !== "return")
      throw new Error("Image repair did not return a promise");
    await result.value;
  }
}
interface ArmProps {
  readonly events: ReadonlyArray<ChatEvent>;
  readonly queue: QueueRepairView;
  readonly canAct: boolean;
}

function mountArm(initial: ArmProps): {
  readonly unmount: () => void;
  readonly rerender: (next: ArmProps) => void;
} {
  const view = renderHook(
    (props: ArmProps) =>
      useQueuedPromptBlobRepair({
        hostId: HOST_ID,
        client: CLIENT,
        events: props.events,
        queue: props.queue,
        canAct: props.canAct,
      }),
    { initialProps: initial },
  );
  return view;
}

beforeEach(() => {
  installFreshIndexedDb();
  // Confirmations are recorded and read PER ACCOUNT, and a null owner confirms
  // nothing - so without an identity every `isDraftBlobConfirmed(...)` below
  // answers false. The `toBe(true)` cases would red loudly; the `toBe(false)`
  // ones would pass for the wrong reason, which is the failure this seeding
  // exists to prevent.
  useAuthStore.setState({
    contextMetadata: { userId: OWNER_ID, username: OWNER_ID },
  });
  blobMocks.putBlobCalls.length = 0;
  blobMocks.ackedHashes.clear();
  vi.mocked(repairQueuedPromptBlobs).mockClear();
  vi.mocked(toast.error).mockClear();
  resetQueuedPromptBlobRepairForTests();
  resetDraftBlobTransportForTests();
});

afterEach(() => {
  resetQueuedPromptBlobRepairForTests();
  resetDraftBlobTransportForTests();
});

describe("useQueuedPromptBlobRepair", () => {
  it("re-uploads a previously confirmed hash and records the confirmation", async () => {
    const hash = await putAndEnd(startImageWrite(), pngBytes(1));
    blobMocks.ackedHashes.add(hash);
    // This window already holds the host's acknowledgement for these bytes.
    await putDraftBlobs(HOST_ID, CLIENT, [hash], OWNER_ID);
    expect(isDraftBlobConfirmed(HOST_ID, hash, OWNER_ID)).toBe(true);
    blobMocks.putBlobCalls.length = 0;

    mountArm({
      events: [
        preparationFailedEvent({
          eventId: "event-1",
          code: "MISSING_ATTACHMENT_BYTES",
          missingHashes: [hash],
        }),
      ],
      queue: pausedQueue(),
      canAct: true,
    });

    await settle();
    expect(isDraftBlobConfirmed(HOST_ID, hash, OWNER_ID)).toBe(true);
    expect(blobMocks.putBlobCalls).toEqual([hash]);
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled();
  });

  it("a hash with no local bytes leaves the queue paused and says so", async () => {
    // Never written to the image store, so there are no bytes to put back.
    const lostHash = "ab".repeat(32);

    mountArm({
      events: [
        preparationFailedEvent({
          eventId: "event-1",
          code: "MISSING_ATTACHMENT_BYTES",
          missingHashes: [lostHash],
        }),
      ],
      queue: pausedQueue(),
      canAct: true,
    });

    await waitFor(() => {
      expect(vi.mocked(toast.error)).toHaveBeenCalledTimes(1);
    });
    // The toast names neither the hash nor the item.
    const message = vi.mocked(toast.error).mock.calls[0]?.[0];
    expect(message).toBe("Couldn't attach an image");
  });

  // Both putDraftBlobs and confirmAttachmentsByHash skip confirmed hashes.
  // Invalidate the stale confirmation before retrying. If repair fails,
  // leave it cleared so the next send can upload the bytes.
  it("retracts the stale ack even when the re-upload fails, so the next send cannot skip it", async () => {
    const hash = await putAndEnd(startImageWrite(), pngBytes(6));
    // Confirmed on this host first...
    blobMocks.ackedHashes.add(hash);
    await putDraftBlobs(HOST_ID, CLIENT, [hash], OWNER_ID);
    expect(isDraftBlobConfirmed(HOST_ID, hash, OWNER_ID)).toBe(true);
    // ...and now the host refuses it, so the repair's own put cannot restore
    // the confirmation.
    blobMocks.ackedHashes.clear();

    mountArm({
      events: [
        preparationFailedEvent({
          eventId: "event-1",
          code: "MISSING_ATTACHMENT_BYTES",
          missingHashes: [hash],
        }),
      ],
      queue: pausedQueue(),
      canAct: true,
    });

    await waitFor(() => {
      expect(vi.mocked(toast.error)).toHaveBeenCalledTimes(1);
    });
    expect(isDraftBlobConfirmed(HOST_ID, hash, OWNER_ID)).toBe(false);
  });

  it("an empty missingHashes set is paused-with-nothing-to-do, not a vacuous success", async () => {
    // The host filters the hash set to well-formed sha256 before writing, so a
    // wholly malformed set reaches the renderer as the code plus `[]`. There is
    // nothing to re-upload, so resuming would re-run the drain into the same
    // refusal - and on a durable event that is a loop.
    const arm = mountArm({
      events: [
        preparationFailedEvent({
          eventId: "event-1",
          code: "MISSING_ATTACHMENT_BYTES",
          missingHashes: [],
        }),
      ],
      queue: pausedQueue(),
      canAct: true,
    });

    await waitFor(() => {
      expect(vi.mocked(toast.error)).toHaveBeenCalledTimes(1);
    });
    expect(blobMocks.putBlobCalls).toEqual([]);

    // And the attempt is NOT spent: no upload succeeded, so nothing can loop, and a
    // later row for this item that does name hashes must still repair.
    const hash = await putAndEnd(startImageWrite(), pngBytes(17));
    blobMocks.ackedHashes.add(hash);
    arm.rerender({
      events: [
        preparationFailedEvent({
          eventId: "event-1",
          code: "MISSING_ATTACHMENT_BYTES",
          missingHashes: [],
        }),
        preparationFailedEvent({
          eventId: "event-2",
          code: "MISSING_ATTACHMENT_BYTES",
          missingHashes: [hash],
        }),
      ],
      queue: pausedQueue(),
      canAct: true,
    });
    await settle();
    expect(blobMocks.putBlobCalls).toEqual([hash]);
  });

  it("the same event delivered twice runs one upload pass", async () => {
    const hash = await putAndEnd(startImageWrite(), pngBytes(2));
    blobMocks.ackedHashes.add(hash);
    const event = preparationFailedEvent({
      eventId: "event-1",
      code: "MISSING_ATTACHMENT_BYTES",
      missingHashes: [hash],
    });

    const arm = mountArm({
      events: [event],
      queue: pausedQueue(),
      canAct: true,
    });
    await settle();
    expect(isDraftBlobConfirmed(HOST_ID, hash, OWNER_ID)).toBe(true);

    // The snapshot lands again with the same durable row - a new array
    // identity, so the effect re-runs - and the arm must recognise it.
    arm.rerender({
      events: [{ ...event }],
      queue: pausedQueue(),
      canAct: true,
    });
    await settle();
    expect(blobMocks.putBlobCalls).toEqual([hash]);
  });

  it("a second failure for the same item under a new event id does not repair again", async () => {
    const hash = await putAndEnd(startImageWrite(), pngBytes(7));
    blobMocks.ackedHashes.add(hash);

    const arm = mountArm({
      events: [
        preparationFailedEvent({
          eventId: "event-1",
          code: "MISSING_ATTACHMENT_BYTES",
          missingHashes: [hash],
        }),
      ],
      queue: pausedQueue(),
      canAct: true,
    });
    await settle();
    expect(isDraftBlobConfirmed(HOST_ID, hash, OWNER_ID)).toBe(true);

    // The drain ran, failed again, and wrote a SECOND durable row.
    arm.rerender({
      events: [
        preparationFailedEvent({
          eventId: "event-1",
          code: "MISSING_ATTACHMENT_BYTES",
          missingHashes: [hash],
        }),
        preparationFailedEvent({
          eventId: "event-2",
          code: "MISSING_ATTACHMENT_BYTES",
          missingHashes: [hash],
        }),
      ],
      queue: pausedQueue(),
      canAct: true,
    });

    await settle();
    expect(blobMocks.putBlobCalls).toEqual([hash]);
    expect(vi.mocked(toast.error)).toHaveBeenCalledTimes(1);
  });

  it("a no-bytes outcome does not spend the item's attempt: a later event with bytes still repairs", async () => {
    // Never written to the image store, so the first pass can find nothing.
    const lostHash = "cd".repeat(32);

    const arm = mountArm({
      events: [
        preparationFailedEvent({
          eventId: "event-1",
          code: "MISSING_ATTACHMENT_BYTES",
          missingHashes: [lostHash],
        }),
      ],
      queue: pausedQueue(),
      canAct: true,
    });
    await waitFor(() => {
      expect(vi.mocked(toast.error)).toHaveBeenCalledTimes(1);
    });
    // Nothing was even attempted on the wire - no local bytes means no put.
    expect(blobMocks.putBlobCalls).toEqual([]);

    // The user makes the bytes local again and the item fails once more.
    const hash = await putAndEnd(startImageWrite(), pngBytes(9));
    blobMocks.ackedHashes.add(hash);
    arm.rerender({
      events: [
        preparationFailedEvent({
          eventId: "event-1",
          code: "MISSING_ATTACHMENT_BYTES",
          missingHashes: [lostHash],
        }),
        preparationFailedEvent({
          eventId: "event-2",
          code: "MISSING_ATTACHMENT_BYTES",
          missingHashes: [hash],
        }),
      ],
      queue: pausedQueue(),
      canAct: true,
    });

    await settle();
    // Upload first, as in the loop case above: it is the assertion that names
    // the defect. An arm that spent the attempt on the no-bytes pass never
    // reaches the wire for the second event, so it reddens here rather than on
    // a `waitFor` that simply runs out.
    expect(blobMocks.putBlobCalls).toEqual([hash]);
    expect(vi.mocked(toast.error)).toHaveBeenCalledTimes(1);
  });

  it("the per-item cap is per item: a different queueItemId still repairs", async () => {
    const hash = await putAndEnd(startImageWrite(), pngBytes(8));
    blobMocks.ackedHashes.add(hash);
    const otherItemId = "queue-item-2";

    const arm = mountArm({
      events: [
        preparationFailedEvent({
          eventId: "event-1",
          code: "MISSING_ATTACHMENT_BYTES",
          missingHashes: [hash],
        }),
      ],
      queue: {
        status: "paused",
        items: [{ queueItemId: QUEUE_ITEM_ID }, { queueItemId: otherItemId }],
      },
      canAct: true,
    });
    await settle();
    expect(isDraftBlobConfirmed(HOST_ID, hash, OWNER_ID)).toBe(true);

    // A DIFFERENT queued item fails. The first item's spent attempt says
    // nothing about this one.
    arm.rerender({
      events: [
        preparationFailedEvent({
          eventId: "event-1",
          code: "MISSING_ATTACHMENT_BYTES",
          missingHashes: [hash],
        }),
        {
          ...preparationFailedEvent({
            eventId: "event-2",
            code: "MISSING_ATTACHMENT_BYTES",
            missingHashes: [hash],
          }),
          queueItemId: otherItemId,
          metadata: {
            code: "MISSING_ATTACHMENT_BYTES",
            queueItemId: otherItemId,
            messageId: "queued-message-2",
            missingHashes: [hash],
          },
        },
      ],
      queue: {
        status: "paused",
        items: [{ queueItemId: QUEUE_ITEM_ID }, { queueItemId: otherItemId }],
      },
      canAct: true,
    });

    await settle();
    expect(blobMocks.putBlobCalls).toEqual([hash, hash]);
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled();
  });

  it("a read-only viewer neither repairs nor consumes the event, so the owner still can", async () => {
    const hash = await putAndEnd(startImageWrite(), pngBytes(15));
    blobMocks.ackedHashes.add(hash);
    const events = [
      preparationFailedEvent({
        eventId: "event-1",
        code: "MISSING_ATTACHMENT_BYTES",
        missingHashes: [hash],
      }),
    ];

    // A read-only collaborator opens the owner's paused chat.
    const readOnly = mountArm({
      events,
      queue: pausedQueue(),
      canAct: false,
    });
    await settle();
    expect(blobMocks.putBlobCalls).toEqual([]);
    // And no toast: this is not their prompt and not their failure.
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled();
    readOnly.unmount();

    // THE LEDGER MUST BE UNTOUCHED. If the read-only mount had claimed this
    // event, the owner's later snapshot would find it already answered and
    // never repair - the failure mode that makes "just skip the work" the
    // wrong shape of gate.
    mountArm({ events, queue: pausedQueue(), canAct: true });
    await settle();
    expect(isDraftBlobConfirmed(HOST_ID, hash, OWNER_ID)).toBe(true);
    expect(blobMocks.putBlobCalls).toEqual([hash]);
  });

  it("starts the repair when eligibility arrives on the SAME mount, inputs unchanged", async () => {
    const hash = await putAndEnd(startImageWrite(), pngBytes(18));
    blobMocks.ackedHashes.add(hash);
    // Built once and reused by reference on the rerender.
    const events: ReadonlyArray<ChatEvent> = [
      preparationFailedEvent({
        eventId: "event-1",
        code: "MISSING_ATTACHMENT_BYTES",
        missingHashes: [hash],
      }),
    ];
    const queue = pausedQueue();

    const arm = mountArm({ events, queue, canAct: false });
    await settle();
    expect(blobMocks.putBlobCalls).toEqual([]);

    // The tile becomes actionable. Nothing else about the snapshot moved.
    arm.rerender({ events, queue, canAct: true });

    await settle();
    expect(blobMocks.putBlobCalls).toEqual([hash]);
  });

  it("fires from a snapshot that already contains the event at mount", async () => {
    const hash = await putAndEnd(startImageWrite(), pngBytes(3));
    blobMocks.ackedHashes.add(hash);

    // No live delivery at all: the arm mounts onto a transcript that already
    // holds the failure, which is what every reconnect looks like.
    mountArm({
      events: [
        {
          ...preparationFailedEvent({
            eventId: "event-replayed",
            code: "MISSING_ATTACHMENT_BYTES",
            missingHashes: [hash],
          }),
          timestamp: 0,
        },
      ],
      queue: pausedQueue(),
      canAct: true,
    });

    await settle();
    expect(isDraftBlobConfirmed(HOST_ID, hash, OWNER_ID)).toBe(true);
    expect(blobMocks.putBlobCalls).toEqual([hash]);
  });

  it("ignores a preparation failure whose item has left the queue, and a running queue", async () => {
    const hash = await putAndEnd(startImageWrite(), pngBytes(4));
    blobMocks.ackedHashes.add(hash);
    const event = preparationFailedEvent({
      eventId: "event-1",
      code: "MISSING_ATTACHMENT_BYTES",
      missingHashes: [hash],
    });

    mountArm({
      events: [event],
      queue: { status: "paused", items: [] },
      canAct: true,
    });
    mountArm({
      events: [event],
      queue: { status: "running", items: [{ queueItemId: QUEUE_ITEM_ID }] },
      canAct: true,
    });

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(blobMocks.putBlobCalls).toEqual([]);
  });

  it("ignores a send.failed carrying another preparation code", async () => {
    const hash = await putAndEnd(startImageWrite(), pngBytes(5));
    blobMocks.ackedHashes.add(hash);

    mountArm({
      events: [
        preparationFailedEvent({
          eventId: "event-1",
          code: "UNSUPPORTED_IMAGES",
          missingHashes: [],
        }),
      ],
      queue: pausedQueue(),
      canAct: true,
    });

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(blobMocks.putBlobCalls).toEqual([]);
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled();
  });
});
