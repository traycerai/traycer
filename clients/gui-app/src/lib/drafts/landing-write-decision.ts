import type {
  DraftDocument,
  DraftHeldRevisionState,
  DraftWrite,
} from "@traycer/protocol/host";
import type { LandingMirrorSave } from "@traycer-clients/shared/landing-draft-projection";
import type { LandingDraftTab } from "@/stores/home/landing-draft-store";
import { isEmptyLandingDraftContent } from "@/lib/composer/landing-draft-empty";
import {
  completeLandingContent,
  landingAuthoredDigest,
  localLandingAuthoredDigest,
} from "./landing-authored-digest";
import { landingSaveDigest } from "./landing-save-evidence";
import { CLOUD_DRAFT_STORE_ID } from "./draft-numbering";

type LandingDocument = Extract<DraftDocument, { kind: "landing" }>;
type LiveCheck = {
  phase: "install";
  deletedView?: boolean;
  local: LandingDraftTab;
  incoming?: LandingDocument;
};

export type LandingWriteFacts = {
  phase: "prepare" | "refused" | "reply";
  local: LandingDraftTab;
  write: DraftWrite;
  hostId: string;
  storeId: string | null;
  checked: boolean;
  held: DraftHeldRevisionState["kind"];
  // The session has already scoped the proof to this owner, host and ID.
  proof: LandingMirrorSave | undefined;
  incoming: DraftDocument | undefined;
};

type Decision =
  | { kind: "none" | "hold" | "read" | "separate" }
  | { kind: "save"; revision: number }
  | { kind: "confirmed" | "rebase"; row: LandingDocument }
  | { kind: "take"; publishView: boolean };

function blankSeed({ workspace, target, portable }: LandingDocument) {
  return (
    (!workspace ||
      (!workspace.folders.length &&
        workspace.primaryPath === null &&
        !Object.keys(workspace.folderInfoByPath).length)) &&
    target.epicId === null &&
    target.chatId === null &&
    target.blockId === null &&
    portable.runSettings === null &&
    portable.composerMode === "chat" &&
    !portable.blobHashes.length &&
    isEmptyLandingDraftContent(portable.content)
  );
}

// Re-evaluate after the last editor flush. Equality with a past body cannot
// cancel a deliberate revert. Equality with the incoming body preserves both.
function onDivergence(
  local: LandingDraftTab,
  incoming: LandingDocument | undefined,
): Decision {
  if (local.keepSubmittedContent) return { kind: "separate" };
  const authored =
    local.mirrorOutstanding !== undefined ||
    (local.localContentGeneration ?? 0) > local.syncedGeneration ||
    !local.mirrorBase ||
    local.mirrorBase.digest !== localLandingAuthoredDigest(local);
  if (
    authored &&
    (!incoming ||
      localLandingAuthoredDigest(local) !== landingAuthoredDigest(incoming))
  )
    return { kind: "separate" };
  return {
    kind: "take",
    publishView:
      !!incoming &&
      local.mirrorBase?.storeId !== "" &&
      local.closed !== incoming.portable.closed,
  };
}

function afterRead(
  facts: LandingWriteFacts,
  row: LandingDocument | undefined,
): Decision {
  const { proof, write, local } = facts;
  if (
    proof?.outstandingDigest &&
    row?.revision === proof.revision &&
    landingSaveDigest(row) === proof.outstandingDigest
  )
    return { kind: "confirmed", row };
  // A failed create can be retried only if the row is still absent.
  if (
    proof &&
    proof.revision === write.revision + 1 &&
    (row?.revision ?? 0) === write.revision &&
    (!facts.incoming || row)
  )
    return { kind: "save", revision: write.revision };
  return onDivergence(local, row);
}

function onPrepare(
  facts: LandingWriteFacts,
  row: LandingDocument | undefined,
): Decision {
  const { proof, storeId, local, write } = facts;
  const { revision } = write;
  if (!storeId) return { kind: "hold" };
  // An edit after the deleted save needs a fresh ID. A view alone can go.
  if (facts.held === "tombstone") return onDivergence(local, undefined);
  if (!facts.checked)
    return facts.held === "row" ? onDivergence(local, row) : { kind: "hold" };
  if (proof?.storeId === storeId && proof.outstandingDigest)
    return { kind: "read" };
  if (storeId === CLOUD_DRAFT_STORE_ID) return { kind: "save", revision };
  return checkedBase(facts, row);
}

function unnumberedImport({ proof, local, write }: LandingWriteFacts) {
  return (
    !write.revision &&
    !local.hostRevision &&
    !proof &&
    !local.mirrorBase &&
    !local.mirrorOutstanding
  );
}

function checkedBase(
  facts: LandingWriteFacts,
  row: LandingDocument | undefined,
): Decision {
  const {
    proof,
    storeId,
    local,
    write: { revision },
  } = facts;
  if (proof?.storeId === "") {
    // Learning the store's identity does not install the latest listing.
    if (
      row?.revision === revision &&
      proof.revision === revision &&
      landingAuthoredDigest(row) === proof.digest
    )
      return { kind: "save", revision };
    return onDivergence(local, row);
  }
  // Only a never-numbered import can fill a genuinely blank seed.
  if (unnumberedImport(facts) && row && blankSeed(row))
    return { kind: "save", revision: row.revision };
  if (!revision || (proof?.storeId === storeId && proof.revision === revision))
    return { kind: "save", revision };
  return onDivergence(local, row);
}

function ownIncoming({ write, hostId, incoming }: LandingWriteFacts) {
  return incoming?.kind === "landing" &&
    incoming.origin === "own" &&
    incoming.ownerHostId === hostId &&
    incoming.draftId === write.draftId
    ? incoming
    : undefined;
}

// Retry once per newer stored revision with the same authored content.
// A peer may have closed and reopened between saves. A further retry
// requires another revision from the peer, even if its view is unchanged.
function onlyViewAdvanced(
  { checked, local, proof, storeId, write, held }: LandingWriteFacts,
  row: LandingDocument,
) {
  if (
    !checked ||
    !storeId ||
    held === "tombstone" ||
    local.keepSubmittedContent ||
    local.mirrorOutstanding ||
    !proof ||
    proof.closed === undefined
  )
    return false;
  return (
    proof.scope === local.mirrorBase?.scope &&
    proof.storeId === storeId &&
    proof.revision === write.revision &&
    row.revision > write.revision &&
    row.supersedes === null &&
    completeLandingContent(row) &&
    landingAuthoredDigest(row) === proof.digest
  );
}

/** Select the next action without mutating the draft, timer, queue or proof. */
export function decideLandingWrite(
  facts:
    | LandingWriteFacts
    | LiveCheck
    | { phase: "delete"; local: LandingDraftTab; submitting: boolean },
): Decision {
  if (facts.phase === "delete") {
    if (facts.submitting) return { kind: "hold" };
    return { kind: facts.local.keepSubmittedContent ? "separate" : "none" };
  }
  // A witnessed deletion resolves just this view attempt. The final
  // editor flush may still have left a real edit or a protected Send.
  const local =
    facts.phase === "install" && facts.deletedView
      ? { ...facts.local, mirrorOutstanding: undefined }
      : facts.local;
  if (local.generation <= local.syncedGeneration && !local.mirrorOutstanding)
    return { kind: "none" };
  if (facts.phase === "install") return onDivergence(local, facts.incoming);
  const row = ownIncoming(facts);
  if (facts.phase === "prepare") return onPrepare(facts, row);
  if (facts.phase === "reply") return afterRead(facts, row);
  return afterRefusal(facts, row);
}

function afterRefusal(
  facts: LandingWriteFacts,
  row: LandingDocument | undefined,
): Decision {
  const { local, write } = facts;
  if (
    row &&
    (local.localContentGeneration ?? 0) > local.syncedGeneration &&
    onlyViewAdvanced(facts, row)
  )
    return { kind: "rebase", row };
  // An old application may have persisted its first write without the ACK.
  if (
    row &&
    !local.mirrorBase &&
    write.kind === "landing" &&
    !write.revision &&
    landingSaveDigest(write) === landingSaveDigest(row)
  )
    return { kind: "confirmed", row };
  return onDivergence(local, row);
}
