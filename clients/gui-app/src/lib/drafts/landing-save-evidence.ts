import { landingSaveScope } from "./landing-save-scope";
import { CLOUD_DRAFT_STORE_ID } from "./draft-numbering";
import { canonicalJsonSha256 } from "@traycer/protocol/environment/canonical-sha256";
import type { DraftDocument, DraftWrite } from "@traycer/protocol/host";
import {
  readDraftOwnerLifetimeSnapshot,
  type DraftOwnerLifetime,
} from "@/lib/persist/draft-owner";
import {
  draftHasWorkInFlight,
  emptyLandingDraftWorkspaceSnapshot,
  useLandingDraftStore,
  type LandingDraftTab,
} from "@/stores/home/landing-draft-store";
import {
  completeLandingContent,
  landingAuthoredDigest,
  localLandingAuthoredDigest,
} from "./landing-authored-digest";
import type { LandingMirrorSave } from "@traycer-clients/shared/landing-draft-projection";

type LandingDocument = Extract<DraftDocument, { kind: "landing" }>;
type LandingWrite = Extract<DraftWrite, { kind: "landing" }>;

interface LandingSave {
  readonly storeId: string;
  readonly expectedRevision: number;
  readonly outstandingDigest?: string;
}

interface Evidence extends LandingSave {
  readonly lifetime: DraftOwnerLifetime;
  readonly hostId: string;
  readonly proof: LandingMirrorSave;
  readonly generation?: number;
}

const saves = new Map<string, Evidence>();

// Only the immediate successor can prove a lost reply. Compare the complete
// write, excluding the separately checked revision and host-owned metadata.
export function landingSaveDigest(row: LandingDocument | LandingWrite): string {
  const {
    draftId,
    kind,
    target,
    lastTouchedAt,
    workspace,
    portable,
    supersedes,
  } = row;
  return canonicalJsonSha256({
    draftId,
    kind,
    target,
    lastTouchedAt,
    // The store installs a missing workspace as the empty workspace.
    workspace: workspace ?? emptyLandingDraftWorkspaceSnapshot(),
    portable,
    supersedes,
  });
}

// Browser generations persist. Desktop restores an edit ID and a dirty
// bit, so use that ID there. The close bit belongs to the attempted write.
function editToken(row: LandingDraftTab) {
  return JSON.stringify([
    row.localContentEditId ?? row.localContentGeneration ?? 0,
    row.closed,
  ]);
}

function installedView(row: LandingDocument | LandingWrite) {
  return row.supersedes === null && completeLandingContent(row)
    ? { closed: row.portable.closed }
    : {};
}

export function rememberLandingSave(
  row: LandingDocument | LandingWrite,
  {
    hostId,
    storeId,
    owner,
    generation,
    local,
  }: {
    hostId: string;
    storeId: string;
    owner: string | null;
    generation: number | null;
    local?: LandingDraftTab | undefined;
  },
): LandingMirrorSave | undefined {
  const lifetime = readDraftOwnerLifetimeSnapshot();
  if (!lifetime || lifetime.owner !== owner) return;
  if (
    "origin" in row &&
    (row.origin !== "own" || row.ownerHostId !== hostId || row.revision <= 0)
  )
    return;
  const draftId = row.draftId;
  const revision = generation === null ? row.revision : row.revision + 1;
  const attempt: LandingMirrorSave = {
    storeId,
    revision,
    scope: landingSaveScope(draftId, hostId, owner, { storeId, revision }),
    ...(local && generation !== null ? { editToken: editToken(local) } : {}),
    digest: landingAuthoredDigest(row),
    ...(generation === null
      ? installedView(row)
      : { outstandingDigest: landingSaveDigest(row) }),
  };
  const proof = attemptedView(local, hostId, attempt)
    ? { ...attempt, viewOnly: true as const }
    : attempt;
  saves.set(draftId, {
    hostId,
    lifetime,
    proof,
    storeId,
    expectedRevision: revision,
    ...(generation === null || !proof.outstandingDigest
      ? {}
      : { generation, outstandingDigest: proof.outstandingDigest }),
  });
  if (generation !== null)
    useLandingDraftStore.setState((state) => ({
      drafts: state.drafts.map((draft) =>
        draft.id === draftId &&
        draft.adoption.state === "adopted" &&
        draft.adoption.hostId === hostId
          ? { ...draft, mirrorOutstanding: proof }
          : draft,
      ),
    }));
  return proof;
}

// A definitive refusal ends only the attempt that received it. A transport
// failure instead leaves its evidence for reconciliation on the next read.
export function rejectLandingSave(
  draftId: string,
  hostId: string,
  proof: LandingMirrorSave,
) {
  if (landingSaveFor(draftId, hostId)?.proof === proof) saves.delete(draftId);
  useLandingDraftStore.setState((state) => ({
    drafts: state.drafts.map((row) =>
      row.id === draftId && row.mirrorOutstanding === proof
        ? { ...row, mirrorOutstanding: undefined }
        : row,
    ),
  }));
}

function scoped(
  row: LandingDraftTab,
  proof: LandingMirrorSave | undefined,
  hostId: string,
  owner: string,
) {
  if (!proof) return;
  return proof.scope === landingSaveScope(row.id, hostId, owner, proof)
    ? proof
    : undefined;
}

// Closing a cleared editor can discard only what that editor installed.
// An outstanding write has no acknowledgement and cannot extend this base.
export function installedLandingBase(row: LandingDraftTab, hostId: string) {
  const lifetime = readDraftOwnerLifetimeSnapshot();
  if (!lifetime) return;
  const base = scoped(row, row.mirrorBase, hostId, lifetime.owner);
  return base?.storeId && !base.outstandingDigest ? base : undefined;
}

// Only record intent at dispatch: returning to the base words does not
// make an edit a tab gesture, even if the reply is never received.
function attemptedView(
  local: LandingDraftTab | undefined,
  hostId: string,
  proof: LandingMirrorSave,
) {
  if (!local || !proof.outstandingDigest) return false;
  const base = installedLandingBase(local, hostId);
  return (
    base &&
    base.storeId === proof.storeId &&
    base.revision + 1 === proof.revision &&
    base.digest === proof.digest &&
    !local.keepSubmittedContent &&
    !local.mirrorOutstanding &&
    (local.localContentGeneration ?? 0) <= local.syncedGeneration &&
    !draftHasWorkInFlight(local)
  );
}

export function deletedLandingView(
  local: LandingDraftTab,
  hostId: string,
  deleted: { storeId: string; revision: number },
) {
  const base = installedLandingBase(local, hostId);
  const pending = restoredLandingSave(local, hostId)?.proof;
  return (
    !!base &&
    !!pending?.viewOnly &&
    !!pending.outstandingDigest &&
    pending.editToken === editToken(local) &&
    pending.storeId === deleted.storeId &&
    base.storeId === deleted.storeId &&
    pending.revision === base.revision + 1 &&
    pending.revision < deleted.revision &&
    pending.digest === base.digest
  );
}

export function restoredLandingSave(
  row: LandingDraftTab,
  hostId: string,
): Evidence | undefined {
  const lifetime = readDraftOwnerLifetimeSnapshot();
  if (!lifetime) return;
  const proof =
    scoped(row, row.mirrorOutstanding, hostId, lifetime.owner) ??
    scoped(row, row.mirrorBase, hostId, lifetime.owner);
  if (!proof) return;
  const { storeId, revision: expectedRevision, outstandingDigest } = proof;
  const saved = { hostId, lifetime, proof, storeId, expectedRevision };
  if (!outstandingDigest) return saved;
  // Generations restart with the renderer. Never acknowledge later offline
  // typing when only an earlier write can be proved on the computer.
  return {
    ...saved,
    outstandingDigest,
    generation:
      proof.editToken === editToken(row) &&
      proof.digest === localLandingAuthoredDigest(row)
        ? row.generation
        : 0,
  };
}

export function landingSaveFor(
  draftId: string,
  hostId: string,
): Evidence | undefined {
  const saved = saves.get(draftId);
  return saved?.hostId === hostId &&
    saved.lifetime === readDraftOwnerLifetimeSnapshot()
    ? saved
    : undefined;
}

export function forgetLandingSave(draftId: string, hostId: string): void {
  if (saves.get(draftId)?.hostId === hostId) saves.delete(draftId);
}

export function captureLandingSave(row: LandingDraftTab): LandingSave | null {
  if (
    row.numberedBy === "cloud" ||
    row.origin === "replica" ||
    row.adoption.state !== "adopted"
  )
    return null;
  const hostId = row.adoption.hostId;
  if (row.ownerHostId !== null && row.ownerHostId !== hostId) return null;
  const saved =
    landingSaveFor(row.id, hostId) ?? restoredLandingSave(row, hostId);
  if (
    !saved?.storeId ||
    saved.storeId === CLOUD_DRAFT_STORE_ID ||
    saved.proof.digest !== localLandingAuthoredDigest(row)
  )
    return null;
  const { storeId, expectedRevision, outstandingDigest } = saved;
  if (outstandingDigest !== undefined) {
    return saved.generation === row.generation &&
      expectedRevision === row.hostRevision + 1
      ? { storeId, expectedRevision, outstandingDigest }
      : null;
  }
  return expectedRevision === row.hostRevision &&
    row.generation === row.syncedGeneration
    ? { storeId, expectedRevision }
    : null;
}

// A Send may overtake the acknowledgement for an earlier body. Cleanup
// must prove which of the two known writes is still present before deleting.
export function captureSupersededLandingSave(
  row: LandingDraftTab,
): (LandingSave & { baseRevision?: number; baseDigest?: string }) | null {
  if (row.origin === "replica" || row.adoption.state !== "adopted") return null;
  const hostId = row.adoption.hostId;
  if (row.ownerHostId !== null && row.ownerHostId !== hostId) return null;
  const saved =
    landingSaveFor(row.id, hostId) ?? restoredLandingSave(row, hostId);
  if (!saved?.storeId) return null;
  const { storeId, expectedRevision, outstandingDigest } = saved;
  const base = outstandingDigest
    ? scoped(row, row.mirrorBase, hostId, saved.lifetime.owner)
    : saved.proof;
  return {
    storeId,
    expectedRevision,
    ...(outstandingDigest ? { outstandingDigest } : {}),
    ...(base &&
    base.storeId === storeId &&
    base.revision ===
      (outstandingDigest ? expectedRevision - 1 : expectedRevision)
      ? { baseRevision: base.revision, baseDigest: base.digest }
      : {}),
  };
}
