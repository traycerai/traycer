import { canonicalJsonSha256 } from "@traycer/protocol/environment/canonical-sha256";
import type { DraftDocument, DraftWrite } from "@traycer/protocol/host";
import {
  readDraftOwnerLifetimeSnapshot,
  type DraftOwnerLifetime,
} from "@/lib/persist/draft-owner";
import {
  emptyLandingDraftWorkspaceSnapshot,
  landingDocumentWorkspace,
  type LandingDraftTab,
} from "@/stores/home/landing-draft-store";
import { strictRunSettingsOrNull } from "./draft-write-codec";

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
  readonly body: string;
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
    workspace,
    portable,
    supersedes,
  });
}

export function rememberLandingSave(
  row: LandingDocument | LandingWrite,
  {
    hostId,
    storeId,
    owner,
    generation,
  }: {
    hostId: string;
    storeId: string;
    owner: string | null;
    generation: number | null;
  },
): void {
  const lifetime = readDraftOwnerLifetimeSnapshot();
  if (!lifetime || lifetime.owner !== owner) return;
  if (
    "origin" in row &&
    (row.origin !== "own" || row.ownerHostId !== hostId || row.revision <= 0)
  )
    return;
  saves.set(row.draftId, {
    hostId,
    storeId,
    lifetime,
    body: canonicalJsonSha256([
      row.portable.content,
      row.portable.runSettings,
      row.workspace ?? emptyLandingDraftWorkspaceSnapshot(),
    ]),
    expectedRevision: generation === null ? row.revision : row.revision + 1,
    ...(generation === null
      ? {}
      : { generation, outstandingDigest: landingSaveDigest(row) }),
  });
}

export function landingBaseScope(
  draftId: string,
  hostId: string,
  storeId: string,
  { revision, owner }: { revision: number; owner: string },
): string {
  return canonicalJsonSha256([draftId, hostId, storeId, revision, owner]);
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
  const saved = landingSaveFor(row.id, hostId);
  if (
    !saved ||
    saved.body !==
      canonicalJsonSha256([
        row.content,
        strictRunSettingsOrNull(row.settings),
        landingDocumentWorkspace(row),
      ])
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
