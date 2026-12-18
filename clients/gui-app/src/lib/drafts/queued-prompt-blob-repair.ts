import {
  type DraftBlobClient,
  invalidateDraftBlobConfirmations,
  putDraftBlobs,
} from "@/lib/drafts/draft-blob-transport";

export type QueuedPromptBlobRepairVerdict = "repaired" | "bytes-missing";

/**
 * Invalidate stale confirmations even if the upload fails, so future sends
 * still check these hashes. A successful upload only confirms the bytes.
 * The host decides whether the waiting message is eligible to run.
 */
export async function repairQueuedPromptBlobs(input: {
  readonly hostId: string;
  readonly client: DraftBlobClient;
  readonly missingHashes: ReadonlyArray<string>;
  readonly ownerUserId: string | null;
}): Promise<QueuedPromptBlobRepairVerdict> {
  if (input.missingHashes.length === 0) return "bytes-missing";
  invalidateDraftBlobConfirmations(input.hostId, input.missingHashes);
  const confirmed = new Set(
    await putDraftBlobs(
      input.hostId,
      input.client,
      input.missingHashes,
      input.ownerUserId,
    ),
  );
  for (const hash of input.missingHashes) {
    if (!confirmed.has(hash)) return "bytes-missing";
  }
  return "repaired";
}
