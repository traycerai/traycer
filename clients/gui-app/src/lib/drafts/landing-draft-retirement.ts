import { appLogger, describeLogError } from "@/lib/logger";
import {
  desktopLandingSends,
  retireDesktopLandingDraft,
  importDesktopLandingDraftRetirement,
  desktopLandingDraftAdmission,
  desktopLandingDraftPresentation,
  useLandingDraftRetirements,
  type LandingDraftAdmission,
  type LandingDraftRetirementMirror,
} from "@/lib/persist/landing-sends-port";
import { currentDraftBlobOwnerId } from "./draft-blob-transport";
import {
  currentDraftEditAccount,
  owedByAnotherAccount,
} from "./draft-edit-account";
import type { PendingHostDelete } from "./draft-mirror-session";

import {
  landingDraftRetirementKey,
  landingDraftRetirementPrefix,
  readStoredLandingDraftRetirement,
  storedLandingDraftRetirementIds,
  type LegacyLandingDraftRetirement as LandingDraftRetirement,
} from "@/lib/persist/legacy-landing-draft-retirements";

const volatileRetirements = new Map<string, LandingDraftRetirement>();

function readRetirement(draftId: string): LandingDraftRetirement | undefined {
  return (
    volatileRetirements.get(draftId) ??
    readStoredLandingDraftRetirement(draftId)
  );
}

/**
 * The only receipt writer. A pending request is recorded against the
 * signed-in account, so only its session sends or settles it; a settled
 * receipt keeps no account.
 */
function writeRetirement(
  draftId: string,
  written: LandingDraftRetirement,
): void {
  const editAccount = written.pendingDelete
    ? (currentDraftEditAccount() ?? undefined)
    : undefined;
  const retirement = { ...written, editAccount };
  try {
    window.localStorage.setItem(
      landingDraftRetirementKey(draftId),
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

function retiredIds(): readonly string[] {
  return [
    ...new Set([
      ...volatileRetirements.keys(),
      ...storedLandingDraftRetirementIds(),
    ]),
  ];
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
 * request is retried like a pending delete until the host answers. On the
 * desktop it is main's delete record for the signed-in account, sent by that
 * account only; signed out, nothing is owed. Elsewhere a receipt already
 * pending a request is left alone.
 */
export function retireLandingDraftForRetract(
  draftId: string,
  hostId: string,
): boolean {
  if (desktopLandingSends()) {
    const accountId = currentDraftBlobOwnerId();
    return retireDesktopLandingDraft(
      draftId,
      accountId === null ? null : { hostId, accountId, retract: true },
      false,
    );
  }
  const receipt = readRetirement(draftId);
  if (receipt?.pendingDelete === true) return true;
  writeRetirement(draftId, {
    ...receipt,
    hostId,
    pendingDelete: true,
    ownerResolved: true,
    retract: true,
  });
  return true;
}

/**
 * A host document names the owner of a draft retired before its owner was
 * known, so its delete is now owed through that host. On the desktop it is
 * main's delete record for the signed-in account, like every owed delete
 * there, and the receipt is left as it was: no desktop receipt owes a delete.
 */
export function resolveLandingDraftRetirementOwner(
  draftId: string,
  hostId: string,
): void {
  const receipt = readRetirement(draftId);
  if (receipt === undefined || receipt.ownerResolved) return;
  if (desktopLandingSends()) {
    recordDesktopLandingDraftRetirement(draftId, hostId, false);
    return;
  }
  writeRetirement(draftId, {
    ...receipt,
    hostId,
    pendingDelete: true,
    ownerResolved: true,
    retract: false,
  });
}

export function isLandingDraftRetirementKey(key: string | null): boolean {
  return key?.startsWith(landingDraftRetirementPrefix) === true;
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
  if (current === "retired" || retirement === undefined) return current;
  return importDesktopLandingDraftRetirement(
    draftId,
    retirement,
    currentDraftBlobOwnerId(),
  )
    ? "retired"
    : "unavailable";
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
    let retry = false;
    for (const id of retiredIds()) {
      const receipt = readRetirement(id);
      if (receipt === undefined) continue;
      if (
        importDesktopLandingDraftRetirement(
          id,
          receipt,
          currentDraftBlobOwnerId(),
        )
      ) {
        if (receipt.ownerResolved && !receipt.pendingDelete)
          volatileRetirements.delete(id);
      } else retry = true;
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
    if (before !== after && after !== null) scheduleLegacyRetirementMigration();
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

export function pendingLandingDraftEditAccount(
  draftId: string,
): string | undefined {
  return pendingLandingRetirement(draftId)?.editAccount;
}

export function pendingLandingDraftRetractHostId(
  draftId: string,
): string | null {
  const receipt = pendingLandingRetirement(draftId);
  return receipt?.retract === true ? receipt.hostId : null;
}

/**
 * Every receipt still pending a request through `hostId`, with its kind,
 * except the ones another account owes.
 */
export function pendingLandingDraftDeletesForHost(
  hostId: string,
): readonly PendingHostDelete[] {
  const out: PendingHostDelete[] = [];
  for (const draftId of retiredIds()) {
    const receipt = pendingLandingRetirement(draftId);
    if (receipt?.hostId !== hostId) continue;
    if (owedByAnotherAccount(receipt.editAccount)) continue;
    out.push({
      draftId,
      retract: receipt.retract,
      ...(receipt.editAccount === undefined
        ? {}
        : { editAccount: receipt.editAccount }),
    });
  }
  return out;
}

/** Every receipt `completeLandingDraftDelete` can still advance. */
export function unsettledLandingDraftRetirementIds(): readonly string[] {
  const out: string[] = [];
  for (const draftId of retiredIds()) {
    const receipt = readRetirement(draftId);
    if (receipt === undefined) continue;
    if (receipt.pendingDelete || !receipt.ownerResolved) out.push(draftId);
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
    confirmedAt: Date.now(),
  });
  if (desktopLandingSends()) scheduleLegacyRetirementMigration();
}

export function resetLandingDraftRetirementsForTests(): void {
  for (const draftId of retiredIds()) {
    window.localStorage.removeItem(landingDraftRetirementKey(draftId));
  }
  volatileRetirements.clear();
}
