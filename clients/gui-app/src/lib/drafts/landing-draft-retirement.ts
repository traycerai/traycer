import {
  canBindLandingRevision,
  type LandingReturn,
  type SentLanding,
} from "@traycer-clients/shared/landing-send-operations";
import { appLogger, describeLogError } from "@/lib/logger";
import {
  desktopLandingSends,
  currentDesktopLandingDelete,
  bindDesktopLandingDelete,
  retireDesktopLandingDraft,
  importDesktopLandingDraftRetirement,
  desktopLandingDraftAdmission,
  readDesktopAllowedDraftIds,
  readDesktopLandingAdmission,
  desktopLandingDraftPresentation,
  useLandingDraftRetirements,
  useLandingSendStamps,
  type LandingDraftAdmission,
  type LandingDraftRetirementMirror,
} from "@/lib/persist/landing-sends-port";
import { currentDraftBlobOwnerId } from "./draft-blob-transport";
import type { PendingHostDelete } from "./draft-mirror-session";

import {
  landingDraftRetirementKey,
  landingDraftRetirementPrefix,
  readLandingRetirementAt,
  readStoredLandingDraftRetirement,
  retirementIdsUnder,
  storedLandingDraftRetirementIds,
  type LegacyLandingDraftRetirement as LandingDraftRetirement,
} from "@/lib/persist/legacy-landing-draft-retirements";

const volatileRetirements = new Map<string, LandingDraftRetirement>();

function retirementPrefix(): string {
  if (desktopLandingSends()) return landingDraftRetirementPrefix;
  const owner = currentDraftBlobOwnerId();
  return (
    landingDraftRetirementPrefix +
    (owner === null ? "anon:" : `account:${encodeURIComponent(owner)}:`)
  );
}

function receiptKey(draftId: string): string {
  return retirementPrefix() + encodeURIComponent(draftId);
}

export function readLandingDraftRetirement(
  draftId: string,
): LandingDraftRetirement | undefined {
  return (
    volatileRetirements.get(receiptKey(draftId)) ??
    readLandingRetirementAt(receiptKey(draftId)) ??
    // Written before receipts had an account: every account honours it.
    readStoredLandingDraftRetirement(draftId)
  );
}

function writeRetirement(
  draftId: string,
  retirement: LandingDraftRetirement,
): void {
  try {
    window.localStorage.setItem(
      receiptKey(draftId),
      JSON.stringify(retirement),
    );
    volatileRetirements.delete(receiptKey(draftId));
  } catch (error: unknown) {
    // Storage failure must not reopen the submitted prompt in this renderer.
    volatileRetirements.set(receiptKey(draftId), retirement);
    appLogger.warn("[draft-retirement] could not persist deletion receipt", {
      error: describeLogError(error),
    });
  }
}

function retiredIds(): readonly string[] {
  return [
    ...new Set([
      ...Array.from(volatileRetirements.keys()).flatMap((key) =>
        key.startsWith(retirementPrefix())
          ? [decodeURIComponent(key.slice(retirementPrefix().length))]
          : [],
      ),
      ...retirementIdsUnder(retirementPrefix()),
      ...storedLandingDraftRetirementIds(),
    ]),
  ];
}

export function recordDesktopLandingDraftRetirement(
  draftId: string,
  host: string | { readonly hostId: string; readonly retract: true } | null,
  hostDeleted: boolean,
): boolean {
  const accountId = currentDraftBlobOwnerId();
  const target = typeof host === "string" ? { hostId: host } : host;
  return retireDesktopLandingDraft(
    draftId,
    target !== null && accountId !== null ? { ...target, accountId } : null,
    hostDeleted,
  );
}

// A reload must see the receipt immediately. Only the presenting renderer
// keeps its existing surface until the tab command actually removes the row.
const placingPhoneDrafts = new Set<string>();

export function placePhoneLandingSend(
  draftId: string,
  sent: SentLanding | undefined,
  place: () => void,
): void {
  if (desktopLandingSends() || readLandingDraftRetirement(draftId))
    return place();
  const key = receiptKey(draftId);
  placingPhoneDrafts.add(key);
  try {
    retirePhoneLandingSend(draftId, sent);
    place();
  } finally {
    placingPhoneDrafts.delete(key);
  }
}

/** The Send owns this local retirement. Manual discards have no such proof. */
export function retirePhoneLandingSend(
  draftId: string,
  sent: SentLanding | undefined,
): void {
  if (desktopLandingSends() || readLandingDraftRetirement(draftId)) return;
  if (sent && sent.accountId !== currentDraftBlobOwnerId()) return;
  writeRetirement(draftId, {
    sentLanding: sent,
    hostId: sent?.hostId ?? null,
    ownerResolved: true,
    pendingDelete: sent !== undefined,
    retract: false,
  });
}

export function sentLandingVersion(draftId: string): SentLanding | null {
  const saved = desktopLandingSends()
    ? useLandingSendStamps
        .getState()
        .view?.deliveries.find((row) => row.draftId === draftId)?.sentLanding
    : readLandingDraftRetirement(draftId)?.sentLanding;
  return saved && saved.accountId === currentDraftBlobOwnerId() ? saved : null;
}

/** Freeze a replica read or permanently upgrade a legacy cleanup before dispatch. */
export function bindSentLandingDelete(
  draftId: string,
  target: SentLanding,
  revision: number,
): boolean {
  if (desktopLandingSends())
    return bindDesktopLandingDelete(draftId, target, revision);
  const receipt = readLandingDraftRetirement(draftId);
  if (
    !receipt?.pendingDelete ||
    receipt.sentLanding?.landing.operationId !== target.landing.operationId ||
    receipt.sentLanding.accountId !== target.accountId ||
    receipt.sentLanding.hostId !== target.hostId ||
    !canBindLandingRevision(receipt.sentLanding.landing, revision)
  )
    return false;
  writeRetirement(draftId, {
    ...receipt,
    sentLanding: {
      ...receipt.sentLanding,
      landing: { ...receipt.sentLanding.landing, boundRevision: revision },
    },
  });
  return !volatileRetirements.has(receiptKey(draftId));
}
export function legacyLandingDeletePending(
  draftId: string,
  operationId: string,
): boolean {
  const proof = desktopLandingSends()
    ? currentDesktopLandingDelete(draftId)
    : pendingLandingRetirement(draftId)?.sentLanding?.landing;
  return (
    proof?.operationId === operationId &&
    proof.route === "legacy" &&
    proof.boundRevision === undefined
  );
}

export function retireLandingDraft(
  draftId: string,
  hostId: string | null,
): boolean {
  if (desktopLandingSends())
    return recordDesktopLandingDraftRetirement(draftId, hostId, false);
  placingPhoneDrafts.delete(receiptKey(draftId));
  if (readLandingDraftRetirement(draftId) !== undefined) return true;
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
  const receipt = readLandingDraftRetirement(draftId);
  if (receipt?.pendingDelete === true || receipt?.sentLanding) return;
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
  const receipt = readLandingDraftRetirement(draftId);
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
  return key?.startsWith(landingDraftRetirementPrefix) === true;
}

export function landingDraftIsRetired(draftId: string): boolean {
  return landingDraftAdmission(draftId) === "retired";
}

/**
 * {@link landingDraftIsRetired} for a caller that holds main's complete list.
 * Main is asked only about a draft whose receipt this window still holds:
 * the question hands main a receipt it lacks.
 */
export function landingDraftIsRetiredByList(
  draftId: string,
  retiredIds: ReadonlySet<string>,
): boolean {
  return (
    retiredIds.has(draftId) ||
    (readLandingDraftRetirement(draftId) !== undefined &&
      landingDraftIsRetired(draftId))
  );
}

/** Admission for draft data that can lag a desktop delivery notice. */
export function landingDraftAdmission(draftId: string): LandingDraftAdmission {
  return readLandingAdmission(draftId, null);
}
export function readLandingAdmission(
  draftId: string,
  returns: LandingReturn[] | null,
): LandingDraftAdmission {
  const retirement = readLandingDraftRetirement(draftId);
  if (!desktopLandingSends())
    return retirement === undefined ? "allowed" : "retired";
  const current = readDesktopLandingAdmission(draftId, returns);
  if (current === "retired" || retirement === undefined) return current;
  return importDesktopLandingDraftRetirement(
    draftId,
    retirement,
    currentDraftBlobOwnerId(),
  )
    ? "retired"
    : "unavailable";
}

/** Only batch plain reads. A legacy receipt may import a retirement
 * into main, so that listing must retain the individual operations. */
export function listedDraftsAllowedToRestore(ids: string[]) {
  return readListedDraftsAllowedToRestore(ids, null);
}
export function readListedDraftsAllowedToRestore(
  ids: string[],
  returns: LandingReturn[] | null,
): ReadonlySet<string> | null {
  if (
    !desktopLandingSends() ||
    ids.length < 2 ||
    ids.some((id) => readLandingDraftRetirement(id) !== undefined)
  )
    return null;
  return readDesktopAllowedDraftIds(ids, returns);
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
      const receipt = readLandingDraftRetirement(id);
      if (receipt === undefined) continue;
      if (
        importDesktopLandingDraftRetirement(
          id,
          receipt,
          currentDraftBlobOwnerId(),
        )
      ) {
        if (receipt.ownerResolved && !receipt.pendingDelete)
          volatileRetirements.delete(receiptKey(id));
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
    return placingPhoneDrafts.has(receiptKey(draftId)) ||
      readLandingDraftRetirement(draftId) === undefined
      ? "allowed"
      : "retired";
  return desktopLandingDraftPresentation(draftId, view);
}

function pendingLandingRetirement(
  draftId: string,
): LandingDraftRetirement | undefined {
  const receipt = readLandingDraftRetirement(draftId);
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

export function pendingLandingDraftRetractHostId(
  draftId: string,
): string | null {
  const receipt = pendingLandingRetirement(draftId);
  return receipt?.retract === true ? receipt.hostId : null;
}

/** Every receipt still pending a request through `hostId`, with its kind. */
export function pendingLandingDraftDeletesForHost(
  hostId: string,
): readonly PendingHostDelete[] {
  const out: PendingHostDelete[] = [];
  for (const draftId of retiredIds()) {
    const receipt = pendingLandingRetirement(draftId);
    if (receipt?.hostId !== hostId) continue;
    out.push({
      draftId,
      retract: receipt.retract,
      ...(receipt.sentLanding ? { sentLanding: receipt.sentLanding } : {}),
    });
  }
  return out;
}

/** Every receipt `completeLandingDraftDelete` can still advance. */
export function unsettledLandingDraftRetirementIds(): readonly string[] {
  const out: string[] = [];
  for (const draftId of retiredIds()) {
    const receipt = readLandingDraftRetirement(draftId);
    if (receipt === undefined) continue;
    if (receipt.pendingDelete || !receipt.ownerResolved) out.push(draftId);
  }
  return out;
}

export function completeLandingDraftDelete(draftId: string): void {
  const receipt = readLandingDraftRetirement(draftId);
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
    window.localStorage.removeItem(receiptKey(draftId));
    window.localStorage.removeItem(landingDraftRetirementKey(draftId));
  }
  volatileRetirements.clear();
}
