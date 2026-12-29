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
import { landingEditIntent, landingSaveDigest } from "./landing-save-evidence";
import { CLOUD_DRAFT_STORE_ID } from "./draft-numbering";

type LandingDocument = Extract<DraftDocument, { kind: "landing" }>;
type LiveCheck = {
  phase: "install";
  supersededView?: boolean | undefined;
  local: LandingDraftTab;
  incoming?: LandingDocument | undefined;
};

export type LandingWriteFacts = {
  phase: "prepare" | "refused" | "reply";
  local: LandingDraftTab;
  write: DraftWrite;
  hostId: string;
  storeId: string | null;
  checked: boolean;
  supersededView?: boolean | undefined;
  held: DraftHeldRevisionState["kind"];
  // The session has already scoped the proof to this owner, host and ID.
  proof: LandingMirrorSave | undefined;
  installedBase?: LandingMirrorSave | undefined;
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
function onDivergence({
  local,
  incoming,
  supersededView,
}: Omit<LiveCheck, "phase">): Decision {
  const intent = landingEditIntent(local, !!supersededView);
  if (intent === "submitted") return { kind: "separate" };
  if (
    intent === "authored" &&
    (!incoming ||
      localLandingAuthoredDigest(local) !== landingAuthoredDigest(incoming))
  )
    return { kind: "separate" };
  return {
    kind: "take",
    publishView:
      !supersededView &&
      !!incoming &&
      local.mirrorBase?.storeId !== "" &&
      local.closed !== incoming.portable.closed,
  };
}

function canRetryUnanswered(
  { proof, write, incoming }: LandingWriteFacts,
  row: LandingDocument | undefined,
) {
  if (!proof || proof.revision !== write.revision + 1) return false;
  // A failed create can be retried only if the row is still absent.
  if (!row) return !incoming && write.revision === 0 && !proof.viewOnly;
  // Carry a tab gesture forward only on its original, unchanged base.
  return (
    row.revision === write.revision &&
    (!proof.viewOnly || landingAuthoredDigest(row) === proof.digest)
  );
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
  if (row && onlyViewAdvanced(facts, row)) return { kind: "rebase", row };
  if (canRetryUnanswered(facts, row))
    return { kind: "save", revision: write.revision };
  return onDivergence({
    local,
    incoming: row,
    supersededView: !!row && facts.supersededView,
  });
}

function onPrepare(
  facts: LandingWriteFacts,
  row: LandingDocument | undefined,
): Decision {
  const { proof, storeId, local, write } = facts;
  const { revision } = write;
  if (!storeId) return { kind: "hold" };
  // An edit after the deleted save needs a fresh ID. A view alone can go.
  if (facts.held === "tombstone") return onDivergence({ local });
  if (!facts.checked)
    return facts.held === "row"
      ? onDivergence({ local, incoming: row })
      : { kind: "hold" };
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
    return onDivergence({ local, incoming: row });
  }
  // Only a never-numbered import can fill a genuinely blank seed.
  if (unnumberedImport(facts) && row && blankSeed(row))
    return { kind: "save", revision: row.revision };
  if (!revision || (proof?.storeId === storeId && proof.revision === revision))
    return { kind: "save", revision };
  return onDivergence({ local, incoming: row });
}

function ownIncoming({ write, hostId, incoming }: LandingWriteFacts) {
  return incoming?.kind === "landing" &&
    incoming.origin === "own" &&
    incoming.ownerHostId === hostId &&
    incoming.draftId === write.draftId
    ? incoming
    : undefined;
}

// After a transport failure, only the immediate successor can prove
// that a different write took our slot. A later revision could instead
// follow a committed edit whose answer was lost.
function retryBase(facts: LandingWriteFacts, row: LandingDocument) {
  const { proof, local, installedBase } = facts;
  if (facts.phase === "refused")
    return local.mirrorOutstanding ? undefined : proof;
  if (
    proof?.outstandingDigest &&
    proof.storeId === facts.storeId &&
    proof.scope === local.mirrorOutstanding?.scope &&
    proof.revision === facts.write.revision + 1 &&
    row.revision === proof.revision &&
    proof.digest !== installedBase?.digest
  )
    return installedBase;
  return undefined;
}

// Retry once per newer stored revision with the same authored content.
// A peer may have closed and reopened between saves. A further retry
// requires another revision from the peer, even if its view is unchanged.
function onlyViewAdvanced(facts: LandingWriteFacts, row: LandingDocument) {
  const { checked, local, storeId, write, held } = facts;
  const proof = retryBase(facts, row);
  if (
    !checked ||
    !storeId ||
    held === "tombstone" ||
    local.keepSubmittedContent ||
    (local.localContentGeneration ?? 0) <= local.syncedGeneration ||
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
  const { local } = facts;
  if (local.generation <= local.syncedGeneration && !local.mirrorOutstanding)
    return { kind: "none" };
  if (facts.phase === "install") return onDivergence(facts);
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
  if (row && onlyViewAdvanced(facts, row)) return { kind: "rebase", row };
  // An old application may have persisted its first write without the ACK.
  if (
    row &&
    !local.mirrorBase &&
    write.kind === "landing" &&
    !write.revision &&
    landingSaveDigest(write) === landingSaveDigest(row)
  )
    return { kind: "confirmed", row };
  return onDivergence({ local, incoming: row });
}
