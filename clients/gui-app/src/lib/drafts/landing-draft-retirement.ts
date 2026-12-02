import { z } from "zod";
import { persistKey, scopedPersistKey, STORE_KEYS } from "@/lib/persist";
import { appLogger, describeLogError } from "@/lib/logger";
import {
  desktopLandingSends,
  retireDesktopLandingDraft,
  desktopLandingDraftAdmission,
  desktopLandingDraftPresentation,
  useLandingDraftRetirements,
  type LandingDraftAdmission,
  type LandingDraftRetirementMirror,
} from "@/lib/persist/landing-sends-port";
import { currentDraftBlobOwnerId } from "./draft-blob-transport";
import type { PendingHostDelete } from "./draft-mirror-session";

const retirementSchema = z.object({
  hostId: z.string().nullable(),
  pendingDelete: z.boolean(),
  ownerResolved: z.boolean(),
  // A pending request that is a `drafts.retract` of a row `hostId` does not
  // own (a foreign row deleted here), not a `drafts.delete`. Receipts
  // written before the field existed are deletes.
  retract: z.boolean().default(false),
});

interface LandingDraftRetirement {
  readonly hostId: string | null;
  readonly pendingDelete: boolean;
  readonly ownerResolved: boolean;
  readonly retract: boolean;
}

// Web keeps its retirement receipts separately so windows do not overwrite
// each other's IDs. Desktop reads legacy receipts for migration. A foreign
// retract still uses its separate host route; the durable ledger gates admission.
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
): void {
  try {
    window.localStorage.setItem(
      retirementKey(draftId),
      JSON.stringify(retirement),
    );
    volatileRetirements.delete(draftId);
  } catch (error: unknown) {
    // Storage failure must not reopen the submitted prompt in this renderer.
    volatileRetirements.set(draftId, retirement);
    appLogger.warn("[draft-retirement] could not persist deletion receipt", {
      error: describeLogError(error),
    });
  }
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

export function recordDesktopLandingDraftRetirement(
  draftId: string,
  hostId: string | null,
  hostDeleted: boolean,
): boolean {
  const accountId = currentDraftBlobOwnerId();
  return retireDesktopLandingDraft(
    draftId,
    hostId !== null && accountId !== null ? { hostId, accountId } : null,
    hostDeleted,
  );
}

export function retireLandingDraft(
  draftId: string,
  hostId: string | null,
): boolean {
  if (desktopLandingSends())
    return recordDesktopLandingDraftRetirement(draftId, hostId, false);
  if (readRetirement(draftId) !== undefined) return true;
  writeRetirement(draftId, {
    hostId,
    pendingDelete: hostId !== null,
    ownerResolved: hostId !== null,
    retract: false,
  });
  return true;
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
    ...receipt,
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
    ...receipt,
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
  return landingDraftAdmission(draftId) === "retired";
}

/** Admission for draft data that can lag a desktop delivery notice. */
export function landingDraftAdmission(draftId: string): LandingDraftAdmission {
  const retirement = readRetirement(draftId);
  if (!desktopLandingSends())
    return retirement === undefined ? "allowed" : "retired";
  const current = desktopLandingDraftAdmission(draftId);
  if (current !== "allowed" || retirement === undefined) return current;
  // Commit a legacy receipt to main before treating its ID as retired.
  return recordDesktopLandingDraftRetirement(
    draftId,
    retirement.retract ? null : retirement.hostId,
    false,
  )
    ? "retired"
    : desktopLandingDraftAdmission(draftId);
}

export function landingDraftMayRestore(draftId: string): boolean {
  return landingDraftAdmission(draftId) === "allowed";
}

const LEGACY_RETIREMENT_RETRY_MS = 1_000;
let migrationScheduled = false;

function scheduleLegacyRetirementMigration(): void {
  if (!desktopLandingSends() || migrationScheduled) return;
  migrationScheduled = true;
  queueMicrotask(() => {
    migrationScheduled = false;
    if (useLandingDraftRetirements.getState().retiredIds === null) return;
    let retry = false;
    for (const id of retiredIds()) {
      const receipt = readRetirement(id);
      if (
        receipt === undefined ||
        desktopLandingDraftPresentation(id, undefined) === "retired"
      )
        continue;
      if (
        !recordDesktopLandingDraftRetirement(
          id,
          receipt.retract ? null : receipt.hostId,
          false,
        )
      )
        retry = true;
    }
    if (retry) {
      migrationScheduled = true;
      setTimeout(() => {
        migrationScheduled = false;
        scheduleLegacyRetirementMigration();
      }, LEGACY_RETIREMENT_RETRY_MS);
    }
  });
}

useLandingDraftRetirements.subscribe(
  ({ retiredIds: after }, { retiredIds: before }) => {
    if (before === null && after !== null) scheduleLegacyRetirementMigration();
  },
);
scheduleLegacyRetirementMigration();

/** Rendering uses main's pushed snapshot. Actions still ask main. */
export function landingDraftPresentation(
  draftId: string,
  view: LandingDraftRetirementMirror | undefined,
): LandingDraftAdmission {
  if (!desktopLandingSends())
    return readRetirement(draftId) === undefined ? "allowed" : "retired";
  return desktopLandingDraftPresentation(draftId, view);
}

function pendingLandingRetirement(
  draftId: string,
): LandingDraftRetirement | undefined {
  const receipt = readRetirement(draftId);
  if (receipt?.pendingDelete !== true) return undefined;
  return !desktopLandingSends() ||
    desktopLandingDraftAdmission(draftId) === "retired"
    ? receipt
    : undefined;
}

export function pendingLandingDraftDeleteHostId(
  draftId: string,
): string | null {
  return pendingLandingRetirement(draftId)?.hostId ?? null;
}

/** Every receipt still pending a request through `hostId`, with its kind. */
export function pendingLandingDraftDeletesForHost(
  hostId: string,
): readonly PendingHostDelete[] {
  const out: PendingHostDelete[] = [];
  for (const draftId of retiredIds()) {
    const receipt = pendingLandingRetirement(draftId);
    if (receipt?.hostId !== hostId) continue;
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
  volatileRetirements.clear();
}
