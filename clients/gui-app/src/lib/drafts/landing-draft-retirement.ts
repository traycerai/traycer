import { v5 as uuidv5 } from "uuid";
import { canonicalFoldJson } from "@traycer/protocol/persistence/chat-transcript/row-projection-fold-state";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { LandingDraftTab } from "@/stores/home/landing-draft-store";
import {
  readAcceptedWholeDraftHandoffs,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import { notifyDraftLocalDelete } from "./draft-local-edits";
import { z } from "zod";
import { persistKey, scopedPersistKey, STORE_KEYS } from "@/lib/persist";
import { appLogger, describeLogError } from "@/lib/logger";
import type { PendingHostDelete } from "./draft-mirror-session";

const retirementSchema = z.object({
  hostId: z.string().nullable(),
  pendingDelete: z.boolean(),
  ownerResolved: z.boolean(),
  // A pending request that is a `drafts.retract` of a row `hostId` does not
  // own (a foreign row deleted here), not a `drafts.delete`. Receipts
  // written before the field existed are deletes.
  retract: z.boolean().default(false),
  wholeOwnerUserId: z.string().optional(),
});

export interface LandingDraftRetirement {
  readonly hostId: string | null;
  readonly pendingDelete: boolean;
  readonly ownerResolved: boolean;
  readonly retract: boolean;
  readonly wholeOwnerUserId?: string;
}

// Desktop disables the landing store's localStorage persistence. Keep its
// retirement receipts separately, one key per ID so windows cannot overwrite
// each other's receipts. A host ACK does not prove a stale cloud head is gone:
// retain the small receipt until the normal GUI-state wipe, without prompt bytes.
const prefix = `${persistKey(STORE_KEYS.landingDraftRetirement)}:`;
const volatileRetirements = new Map<string, LandingDraftRetirement>();

function retirementKey(draftId: string): string {
  return scopedPersistKey(
    STORE_KEYS.landingDraftRetirement,
    encodeURIComponent(draftId),
  );
}

function readDurableRetirement(
  draftId: string,
): LandingDraftRetirement | undefined {
  const raw = window.localStorage.getItem(retirementKey(draftId));
  return raw === null ? undefined : retirementSchema.parse(JSON.parse(raw));
}

function readRetirement(draftId: string): LandingDraftRetirement | undefined {
  try {
    return readDurableRetirement(draftId) ?? volatileRetirements.get(draftId);
  } catch {
    return volatileRetirements.get(draftId);
  }
}

function writeRetirement(
  draftId: string,
  retirement: LandingDraftRetirement,
): boolean {
  try {
    window.localStorage.setItem(
      retirementKey(draftId),
      JSON.stringify(retirement),
    );
    volatileRetirements.delete(draftId);
    return true;
  } catch (error: unknown) {
    if (retirement.wholeOwnerUserId !== undefined) return false;
    // Storage failure must not reopen the submitted prompt in this renderer.
    volatileRetirements.set(draftId, retirement);
    appLogger.warn("[draft-retirement] could not persist deletion receipt", {
      error: describeLogError(error),
    });
    return false;
  }
}

function changeRetirement(
  draftId: string,
  change: (
    current: LandingDraftRetirement | undefined,
  ) => LandingDraftRetirement | undefined,
): void {
  try {
    const current =
      readDurableRetirement(draftId) ?? volatileRetirements.get(draftId);
    const next = change(current);
    if (next !== undefined) writeRetirement(draftId, next);
  } catch {
    // An unreadable receipt cannot authorize a new write.
  }
}

export function retireWholeLandingDraft(
  draftId: string,
  hostId: string,
  userId: string,
): boolean {
  try {
    const existing = readDurableRetirement(draftId);
    if (existing !== undefined) return existing.wholeOwnerUserId === userId;
  } catch {
    return false;
  }
  return writeRetirement(draftId, {
    hostId,
    pendingDelete: true,
    ownerResolved: true,
    retract: false,
    wholeOwnerUserId: userId,
  });
}

export function wholeDraftSourceWitness(row: LandingDraftTab): string {
  const { content, wholeDraftAnnotations, settings, composerMode, workspace } =
    row;
  return uuidv5(
    `whole-draft-submission:${canonicalFoldJson({
      content,
      wholeDraftAnnotations,
      settings,
      composerMode,
      workspace,
    })}`,
    uuidv5.URL,
  );
}

/** An accepted source is resolved before its arriving projection can be opened. */
export function admitWholeDraftProjection(
  draft: LandingDraftTab,
  userId: string,
): boolean {
  const proofs = readAcceptedWholeDraftHandoffs(draft.id, userId);
  if (proofs.length === 0) return true;
  const witness = wholeDraftSourceWitness(draft);
  const matching = proofs.some(
    (proof) => proof.sourceWholeDraftWitness === witness,
  );
  if (matching && !retireWholeLandingDraft(draft.id, POOL_HOST_ID, userId))
    return false;
  if (matching) notifyDraftLocalDelete(draft.id);
  const store = useInitialChatHandoffStore.getState();
  for (const proof of proofs) store.finishAcceptedWholeDraft(proof);
  return !matching;
}

export function pendingWholeLandingDraftDeleteOwner(
  draftId: string,
): string | undefined {
  const receipt = readRetirement(draftId);
  return receipt?.pendingDelete ? receipt.wholeOwnerUserId : undefined;
}

function retiredIds(): string[] {
  const ids = new Set(volatileRetirements.keys());
  try {
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);
      if (key?.startsWith(prefix)) {
        ids.add(decodeURIComponent(key.slice(prefix.length)));
      }
    }
  } catch {
    // The in-memory receipts still protect a renderer with storage disabled.
  }
  return [...ids];
}

export function retireLandingDraft(
  draftId: string,
  hostId: string | null,
): void {
  changeRetirement(draftId, (current) =>
    current === undefined
      ? {
          hostId,
          pendingDelete: hostId !== null,
          ownerResolved: hostId !== null,
          retract: false,
        }
      : undefined,
  );
}

/**
 * Record that a retired foreign row's cloud entry is to be retracted
 * through `hostId` (the placement host, on the user's authority), so the
 * request is retried by that host's session like a pending delete until
 * the host answers. A receipt already pending a request is left alone.
 */
export function retireLandingDraftForRetract(
  draftId: string,
  hostId: string,
): void {
  changeRetirement(draftId, (current) =>
    current?.pendingDelete === true || current?.ownerResolved === true
      ? undefined
      : { hostId, pendingDelete: true, ownerResolved: true, retract: true },
  );
}

export function resolveLandingDraftRetirementOwner(
  draftId: string,
  hostId: string,
): void {
  changeRetirement(draftId, (current) =>
    current === undefined || current.ownerResolved
      ? undefined
      : { hostId, pendingDelete: true, ownerResolved: true, retract: false },
  );
}

export function isLandingDraftRetirementKey(key: string | null): boolean {
  return key?.startsWith(prefix) === true;
}

export function landingDraftIsRetired(draftId: string): boolean {
  return readRetirement(draftId) !== undefined;
}

export function pendingLandingDraftDeleteHostId(
  draftId: string,
): string | null {
  const receipt = readRetirement(draftId);
  return receipt?.pendingDelete && receipt.wholeOwnerUserId === undefined
    ? receipt.hostId
    : null;
}

/** Every receipt still pending a request through `hostId`, with its kind. */
export function pendingLandingDraftDeletesForHost(
  hostId: string,
  wholeOwnerUserId: string | null,
): readonly PendingHostDelete[] {
  const out: PendingHostDelete[] = [];
  for (const draftId of retiredIds()) {
    const receipt = readRetirement(draftId);
    if (!receipt?.pendingDelete) continue;
    if (
      receipt.wholeOwnerUserId === undefined
        ? receipt.hostId !== hostId
        : receipt.wholeOwnerUserId !== wholeOwnerUserId
    )
      continue;
    out.push({ draftId, retract: receipt.retract });
  }
  return out;
}

export function completeLandingDraftDelete(draftId: string): void {
  changeRetirement(draftId, (current) =>
    current === undefined || current.pendingDelete || current.ownerResolved
      ? undefined
      : { ...current, ownerResolved: true },
  );
}

export function pendingLandingDraftRetirement(
  draftId: string,
): LandingDraftRetirement | undefined {
  try {
    const receipt = readDurableRetirement(draftId);
    return receipt?.pendingDelete ? receipt : undefined;
  } catch {
    return undefined;
  }
}

export function acknowledgeLandingDraftRetirement(
  draftId: string,
  expected: LandingDraftRetirement,
): void {
  try {
    const stored = readDurableRetirement(draftId);
    if (
      stored?.pendingDelete &&
      stored.hostId === expected.hostId &&
      stored.retract === expected.retract &&
      stored.wholeOwnerUserId === expected.wholeOwnerUserId &&
      stored.ownerResolved === expected.ownerResolved
    ) {
      writeRetirement(draftId, {
        ...stored,
        pendingDelete: false,
        ownerResolved: true,
      });
    }
  } catch {
    // The acknowledgement cannot settle a receipt we could not read.
  }
}

export function resetLandingDraftRetirementsForTests(): void {
  for (const draftId of retiredIds()) {
    window.localStorage.removeItem(retirementKey(draftId));
  }
  volatileRetirements.clear();
}
