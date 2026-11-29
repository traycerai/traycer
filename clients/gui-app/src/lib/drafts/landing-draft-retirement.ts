import { v5 as uuidv5 } from "uuid";
import { canonicalFoldJson } from "@traycer/protocol/persistence/chat-transcript/row-projection-fold-state";
import {
  readAcceptedWholeDraftHandoffs,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import type { LandingDraftTab } from "@/stores/home/landing-draft-store";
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

interface LandingDraftRetirement {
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

function readRetirement(draftId: string): LandingDraftRetirement | undefined {
  const fallback = volatileRetirements.get(draftId);
  if (fallback !== undefined) return fallback;
  try {
    const raw = window.localStorage.getItem(retirementKey(draftId));
    if (raw === null) return undefined;
    const parsed = retirementSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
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

type WholeDraftWitnessRow = Pick<
  LandingDraftTab,
  | "id"
  | "content"
  | "wholeDraftAnnotations"
  | "settings"
  | "composerMode"
  | "workspace"
  | "generation"
  | "syncedGeneration"
  | "wholeDraftHeadSha256"
  | "wholeDraftScopeId"
>;

export function wholeDraftSourceWitness(row: WholeDraftWitnessRow): string {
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

const acceptancePrefix = `${prefix}accepted:`;
const acceptedSourceSchema = z.object({
  draftId: z.string(),
  userId: z.string(),
  witness: z.string(),
  deleteState: z.enum(["pending", "deleted", "settled"]),
});

type AcceptedWholeDraft = z.infer<typeof acceptedSourceSchema>;

export type AcceptedWholeDraftReceipt = Readonly<
  AcceptedWholeDraft & { readonly key: string }
>;

function acceptanceSourcePrefix(draftId: string): string {
  return `${acceptancePrefix}${encodeURIComponent(draftId)}:`;
}

function readAcceptance(key: string): AcceptedWholeDraft | null {
  const raw = localStorage.getItem(key);
  if (raw === null) return null;
  return acceptedSourceSchema.parse(JSON.parse(raw));
}

function readAcceptances(
  draftId: string | undefined,
): AcceptedWholeDraftReceipt[] {
  const startsWith =
    draftId === undefined ? acceptancePrefix : acceptanceSourcePrefix(draftId);
  const receipts: AcceptedWholeDraftReceipt[] = [];
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index);
    if (key === null || !key.startsWith(startsWith)) continue;
    const receipt = readAcceptance(key);
    if (receipt !== null) receipts.push({ ...receipt, key });
  }
  return receipts;
}

export function submittedWholeDraftWitness(row: LandingDraftTab): string {
  const fingerprint = wholeDraftSourceWitness(row);
  const digest =
    row.generation === row.syncedGeneration && row.wholeDraftScopeId !== null
      ? row.wholeDraftHeadSha256
      : undefined;
  if (typeof row.wholeDraftScopeId === "string")
    return `${fingerprint}:${digest ?? ""}:${row.wholeDraftScopeId}`;
  return digest === undefined ? fingerprint : `${fingerprint}:${digest}`;
}

export function acceptedWholeDraftScope(witness: string): string | undefined {
  // Older receipts carried only the fingerprint and optionally the digest.
  return witness.split(":").slice(2).join(":") || undefined;
}

function wholeDraftScopeDiffers(
  scope: string | null | undefined,
  witness: string,
): boolean {
  const acceptedScope = acceptedWholeDraftScope(witness);
  return (
    typeof scope === "string" &&
    acceptedScope !== undefined &&
    scope !== acceptedScope
  );
}

export function acceptedWholeDraftHead(witness: string): string | undefined {
  const digest = witness.split(":").at(1);
  return digest !== undefined && /^[0-9a-f]{64}$/.test(digest)
    ? digest
    : undefined;
}

export function wholeDraftMatchesAcceptance(
  draft: WholeDraftWitnessRow,
  witness: string,
): boolean {
  if (wholeDraftScopeDiffers(draft.wholeDraftScopeId, witness)) return false;
  const digest = acceptedWholeDraftHead(witness);
  if (digest !== undefined && draft.generation === draft.syncedGeneration)
    return digest === draft.wholeDraftHeadSha256;
  return witness.split(":")[0] === wholeDraftSourceWitness(draft);
}

export function recordWholeDraftAcceptance(input: {
  readonly draftId: string;
  readonly actionId: string;
  readonly userId: string;
  readonly witness: string;
  readonly localHeadDiffers?: boolean;
}): boolean {
  const { draftId, actionId, userId, witness } = input;
  const key = `${acceptanceSourcePrefix(draftId)}${encodeURIComponent(actionId)}`;
  try {
    const saved = readAcceptance(key);
    if (saved !== null) {
      if (saved.userId !== userId || saved.witness !== witness) return false;
      if (input.localHeadDiffers === true && saved.deleteState === "pending")
        localStorage.setItem(
          key,
          JSON.stringify({ ...saved, deleteState: "settled" }),
        );
      return true;
    }
    const receipt: AcceptedWholeDraft = {
      draftId,
      userId,
      witness,
      deleteState:
        input.localHeadDiffers === true ||
        acceptedWholeDraftHead(witness) === undefined
          ? "settled"
          : "pending",
    };
    localStorage.setItem(key, JSON.stringify(receipt));
    return true;
  } catch {
    return false;
  }
}

export function pendingWholeDraftAcceptances(
  userId: string,
  draftId: string | undefined,
): readonly AcceptedWholeDraftReceipt[] {
  try {
    return readAcceptances(draftId).filter(
      (receipt) =>
        receipt.userId === userId && receipt.deleteState === "pending",
    );
  } catch {
    return [];
  }
}

export function settleWholeDraftAcceptance(
  receipt: AcceptedWholeDraftReceipt,
  deleteState: "deleted" | "settled",
): void {
  try {
    const current = readAcceptance(receipt.key);
    if (
      current === null ||
      current.userId !== receipt.userId ||
      current.witness !== receipt.witness ||
      current.deleteState !== "pending"
    )
      return;
    localStorage.setItem(
      receipt.key,
      JSON.stringify({ ...current, deleteState }),
    );
  } catch {
    // A later attempt reads the head again before issuing a delete.
  }
}

export function wholeDraftWasDeleted(
  draftId: string,
  userId: string,
  scopeId: string | null | undefined,
): boolean {
  try {
    return readAcceptances(draftId).some(
      (receipt) =>
        receipt.userId === userId &&
        receipt.deleteState === "deleted" &&
        !wholeDraftScopeDiffers(scopeId, receipt.witness),
    );
  } catch {
    return false;
  }
}

export function isAcceptedWholeDraftWitness(
  draftId: string | undefined,
  userId: string | null,
  witness: string | undefined,
): boolean {
  if (draftId === undefined || userId === null || witness === undefined)
    return false;
  const matches = (other: string): boolean => {
    if (wholeDraftScopeDiffers(acceptedWholeDraftScope(witness), other))
      return false;
    const digest = acceptedWholeDraftHead(witness);
    const otherDigest = acceptedWholeDraftHead(other);
    if (digest !== undefined && otherDigest !== undefined)
      return digest === otherDigest;
    return witness.split(":")[0] === other.split(":")[0];
  };
  try {
    return (
      readAcceptances(draftId).some(
        (receipt) => receipt.userId === userId && matches(receipt.witness),
      ) ||
      readAcceptedWholeDraftHandoffs(draftId, userId).some(
        (proof) =>
          proof.sourceWholeDraftWitness !== undefined &&
          matches(proof.sourceWholeDraftWitness),
      )
    );
  } catch {
    return true;
  }
}

/** A consumed submission suppresses just its own head, including stale projections. */
export function admitWholeDraftProjection(
  draft: WholeDraftWitnessRow,
  userId: string,
): "admitted" | "suppressed" | "unreadable" {
  try {
    let admitted = true;
    for (const proof of readAcceptedWholeDraftHandoffs(draft.id, userId)) {
      const { sourceWholeDraftWitness: witness, clientActionId: actionId } =
        proof;
      if (witness === undefined || typeof actionId !== "string") continue;
      if (wholeDraftScopeDiffers(draft.wholeDraftScopeId, witness)) continue;
      const localHeadDiffers = !wholeDraftMatchesAcceptance(draft, witness);
      if (
        recordWholeDraftAcceptance({
          draftId: draft.id,
          userId,
          witness,
          actionId,
          localHeadDiffers,
        })
      ) {
        useInitialChatHandoffStore.getState().finishAcceptedWholeDraft(proof);
      }
      if (!localHeadDiffers) admitted = false;
    }
    for (const receipt of readAcceptances(draft.id)) {
      if (
        receipt.userId !== userId ||
        wholeDraftScopeDiffers(draft.wholeDraftScopeId, receipt.witness)
      )
        continue;
      if (wholeDraftMatchesAcceptance(draft, receipt.witness)) {
        admitted = false;
      } else if (receipt.deleteState === "pending") {
        settleWholeDraftAcceptance(receipt, "settled");
      }
    }
    return admitted ? "admitted" : "suppressed";
  } catch {
    return "unreadable";
  }
}

function retiredIds(): string[] {
  const ids = new Set(volatileRetirements.keys());
  try {
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);
      if (key?.startsWith(prefix) && !key.startsWith(acceptancePrefix)) {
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
  if (readRetirement(draftId) !== undefined) return;
  writeRetirement(draftId, {
    hostId,
    pendingDelete: hostId !== null,
    ownerResolved: hostId !== null,
    retract: false,
  });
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
  const receipt = readRetirement(draftId);
  if (receipt?.pendingDelete === true) return;
  writeRetirement(draftId, {
    hostId,
    pendingDelete: true,
    ownerResolved: true,
    retract: true,
  });
}

export function resolveLandingDraftRetirementOwner(
  draftId: string,
  hostId: string,
): void {
  const receipt = readRetirement(draftId);
  if (receipt === undefined || receipt.ownerResolved) return;
  writeRetirement(draftId, {
    hostId,
    pendingDelete: true,
    ownerResolved: true,
    retract: false,
  });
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
): readonly PendingHostDelete[] {
  const out: PendingHostDelete[] = [];
  for (const draftId of retiredIds()) {
    const receipt = readRetirement(draftId);
    if (!receipt?.pendingDelete) continue;
    if (receipt.wholeOwnerUserId !== undefined || receipt.hostId !== hostId)
      continue;
    out.push({ draftId, retract: receipt.retract });
  }
  return out;
}

export function completeLandingDraftDelete(draftId: string): void {
  const receipt = readRetirement(draftId);
  if (
    receipt === undefined ||
    (!receipt.pendingDelete && receipt.ownerResolved)
  )
    return;
  writeRetirement(draftId, {
    ...receipt,
    pendingDelete: false,
    ownerResolved: true,
  });
}

export function resetLandingDraftRetirementsForTests(): void {
  for (const draftId of retiredIds()) {
    window.localStorage.removeItem(retirementKey(draftId));
  }
  for (const receipt of readAcceptances(undefined))
    localStorage.removeItem(receipt.key);
  volatileRetirements.clear();
}
