import type { ProvedBodyPlacement } from "@/lib/editor/place-uncovered-body-changes";
import * as Y from "yjs";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { ArtifactBodyTakeoverSeed } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import {
  seedCoversOutgoingBody,
  type ArtifactSeedRequirement,
} from "./artifact-seed-coverage";
import { copyShowsChange } from "./copy-shows-change";
import {
  creditSentBatches,
  judgeSentBatches,
  type SentBatchesInput,
} from "./judge-sent-batches";
import {
  ARTIFACT_CHAIN_MINOR,
  judgeSuccessorBody,
  type DocumentStreamMinor,
  type SuccessorBodyInput,
  type SuccessorBodyVerdict,
} from "./judge-successor-body";
import type {
  OpenBodyWrite,
  ProvedBodyBase,
} from "./worker/proved-body-sources";
import type { AcknowledgedBodyCarry } from "./worker/named-body-obligations";

const CONFIRMED_BASE: ProvedBodyBase = { kind: "confirmed" };

/** What an outgoing session left of one document. */
export interface OutgoingBody {
  readonly hostId: string;
  /** The copy its server confirmed, and whether it was given more. */
  readonly requirement: ArtifactSeedRequirement;
  /** The edits of this window that its server confirmed. */
  readonly confirmed: readonly AcknowledgedBodyCarry[];
  /** What was placed on a computer since, which was lost in its turn. */
  readonly written: OpenBodyWrite | null;
}

/** The new server's copy of the same document. */
export interface SuccessorCopy extends Pick<
  ArtifactBodyTakeoverSeed,
  "update" | "receipt" | "publishedSeq"
> {
  readonly hostId: string;
  readonly docGuid: string;
  readonly documentMinor: DocumentStreamMinor;
  /** Nothing that the cloud already has is missing from the copy. */
  readonly reconciled: boolean;
  /** The document is in its room, and the copy has the room's whole state. */
  readonly wholeRoom: boolean;
}

/**
 * - `proved`: the copy holds every edit the old server confirmed, and where
 *   it was given more, the copy has settled that. What the window shows beyond
 *   `base` is placed once.
 * - `unanswered`: the old server was a pool and was given edits it never
 *   answered, so it may hold them, and the copy does not show them. `covered` says whether the window may take
 *   the copy; they are then placed with the rest, and can come out twice.
 * - `withheld`: the old server was a computer and may hold edits it never
 *   answered. This server is given none of them, nor what was typed after.
 * - `unproved`: the copy is not shown to hold the confirmed edits.
 */
export type OutgoingBodyRuling =
  | {
      readonly kind: "proved";
      readonly placement: ProvedBodyPlacement;
      readonly base: ProvedBodyBase;
    }
  | { readonly kind: "unanswered"; readonly covered: boolean }
  | { readonly kind: "withheld" }
  | { readonly kind: "unproved" };

const PLACED_AGAIN: OutgoingBodyRuling = {
  kind: "proved",
  placement: "by-block",
  base: { kind: "before-own-edits" },
};

/** The minor of a copy's server. Only a chain copy states either field. */
function servedMinor(copy: SuccessorCopy): DocumentStreamMinor {
  return copy.publishedSeq === undefined && copy.receipt === undefined
    ? copy.documentMinor
    : ARTIFACT_CHAIN_MINOR;
}

/**
 * The position that covers the whole confirmed copy, or null when it is not
 * known: an edit confirmed without one can be past every position stated.
 */
function confirmedPosition({
  requirement,
  confirmed,
}: OutgoingBody): number | null {
  let position = requirement.publishedSeq;
  for (const { source, publishedSeq } of confirmed) {
    if (source.sourceDocGuid !== requirement.sourceDocGuid) continue;
    if (publishedSeq === null) return null;
    position = Math.max(position ?? 0, publishedSeq);
  }
  return position;
}

/** This window's edits of the old document, as its server confirmed them. */
function readOwnEdits({ requirement, confirmed }: OutgoingBody) {
  return confirmed.filter(
    ({ source }) => source.sourceDocGuid === requirement.sourceDocGuid,
  );
}

interface OutgoingBodyInput {
  readonly artifactId: string;
  readonly onChain: boolean;
  readonly outgoing: OutgoingBody;
  readonly copy: SuccessorCopy;
}

function receiptCovers({ outgoing, copy }: OutgoingBodyInput): boolean {
  return seedCoversOutgoingBody(
    outgoing.requirement,
    copy.receipt,
    copy.update,
  );
}

/** Whether the copy holds `confirmed`, the confirmed text to look for in it. */
function ruleOnConfirmed(
  input: OutgoingBodyInput,
  confirmed: SuccessorBodyInput["confirmed"],
): SuccessorBodyVerdict {
  const { artifactId, onChain, copy } = input;
  // A pool answers an edit once the room has it. A copy of the whole room has it
  // too, whatever its text says: somebody else may have changed the words since.
  if (copy.wholeRoom && confirmed?.hostId === POOL_HOST_ID) return "holds";
  const successorSeq = copy.publishedSeq ?? null;
  const verdict = judgeSuccessorBody({
    artifactId,
    onChain,
    confirmed,
    successor: {
      hostId: copy.hostId,
      documentMinor: servedMinor(copy),
      publishedSeq: successorSeq,
      body: copy.update,
    },
  });
  // Two stated positions decide alone whether a copy has taken in an edit this
  // window had confirmed. Where one is missing, or there is no such edit, the
  // copy can still name the old document up to what was confirmed, or hold the
  // same text. That includes a server whose minor is not known yet: one known
  // to be too old serves no copy a window is offered.
  const positionsDecide =
    confirmed !== null &&
    confirmed.publishedSeq !== null &&
    successorSeq !== null &&
    readOwnEdits(input.outgoing).length > 0;
  return verdict === "behind" && !positionsDecide && receiptCovers(input)
    ? "holds"
    : verdict;
}

/**
 * Whether the copy is the one to look in for edits that no proof shows. Two
 * stated positions decide alone, and a chain document is not looked for in a
 * copy of a server whose minor is not known.
 */
function canBeSearched({
  onChain,
  outgoing,
  copy,
}: OutgoingBodyInput): boolean {
  return !(
    (onChain && servedMinor(copy) === "unknown") ||
    (copy.publishedSeq !== undefined && confirmedPosition(outgoing) !== null)
  );
}

/**
 * Whether edits that a computer confirmed, and the copy does not have, are to
 * be placed on it again. A pool's copy can still get them, and another
 * computer's too until it is reconciled with the cloud. What a pool confirmed
 * is in the cloud and always gets there.
 */
function canLackForGood({ outgoing, copy }: OutgoingBodyInput): boolean {
  return (
    outgoing.hostId !== POOL_HOST_ID &&
    copy.hostId !== POOL_HOST_ID &&
    (copy.hostId === outgoing.hostId || copy.reconciled)
  );
}

/**
 * Whether the copy holds the edits of this window that the old server
 * confirmed, in `confirmedUpdate`. `placed-again` is the answer for a copy that
 * lacks them and will not get them.
 */
function ruleOnOwnEdits(
  input: OutgoingBodyInput,
  confirmedUpdate: Uint8Array,
): SuccessorBodyVerdict | "placed-again" {
  const { artifactId, outgoing, copy } = input;
  const ownEdits = readOwnEdits(outgoing);
  const verdict = ruleOnConfirmed(
    input,
    ownEdits.length === 0
      ? null
      : {
          hostId: outgoing.hostId,
          publishedSeq: confirmedPosition(outgoing),
          body: confirmedUpdate,
        },
  );
  if (verdict !== "behind" || ownEdits.length === 0 || !canBeSearched(input))
    return verdict;
  const isShown = copyShowsChange({
    artifactId,
    before: [ownEdits[0].source.baseUpdate],
    after: [confirmedUpdate],
    copy: [copy.update],
  });
  if (isShown) return "holds";
  return canLackForGood(input) ? "placed-again" : "behind";
}

/** The text that is confirmed, and what a lost server was given beyond it. */
type LostBatches = Pick<
  SentBatchesInput,
  "source" | "confirmedUpdate" | "sentBatches"
>;

/**
 * The rule where a pool was given batches it never answered. A copy that has
 * them all, and what the pool had confirmed before, settles them. Any other
 * copy says nothing of what the pool did with them.
 */
function ruleOnPoolBatches(
  input: OutgoingBodyInput,
  lost: LostBatches,
): OutgoingBodyRuling {
  const { artifactId, copy: successor } = input;
  const credited = creditSentBatches({ artifactId, successor, ...lost });
  return credited !== null && ruleOnOwnEdits(input, credited) === "holds"
    ? {
        kind: "proved",
        placement: "by-word",
        base: { kind: "credited", update: credited },
      }
    : { kind: "unanswered", covered: receiptCovers(input) };
}

/**
 * The rule where a computer was given batches it never answered. It may have
 * them on its disk, so a pool is given none of them, and a computer's copy
 * ends the wait: it holds a batch or it does not.
 *
 * Only this window's own confirmed edits are still to be proved. The rest of
 * the confirmed text came from others, who have changed it since.
 */
function ruleOnSentBatches(
  input: OutgoingBodyInput,
  lost: LostBatches,
): OutgoingBodyRuling {
  const { artifactId, copy: successor } = input;
  const batches = judgeSentBatches({ artifactId, successor, ...lost });
  if (batches.kind === "hold") return { kind: "withheld" };
  const verdict = ruleOnOwnEdits(input, batches.baseUpdate);
  if (verdict === "placed-again") return PLACED_AGAIN;
  if (verdict === "behind" || verdict === "never") return { kind: "withheld" };
  return {
    kind: "proved",
    // Inside a paragraph only where the copy shows the words it was typed on.
    // A batch that was not found can be there all the same, changed by somebody
    // else since, and a computer's own copy can lack what it confirmed.
    placement:
      batches.certain && (verdict === "holds" || receiptCovers(input))
        ? "by-word"
        : "by-block",
    base: { kind: "credited", update: batches.baseUpdate },
  };
}

/**
 * The rule where nothing was lost on the way and no proof shows the confirmed
 * text. A document in its room has no position, and somebody else's words end
 * the proof by the same text, so this window's own edits are looked for.
 */
function ruleOnUnshownEdits(
  input: OutgoingBodyInput,
  confirmedUpdate: Uint8Array,
): OutgoingBodyRuling {
  if (readOwnEdits(input.outgoing).length === 0) return { kind: "unproved" };
  const verdict = ruleOnOwnEdits(input, confirmedUpdate);
  if (verdict === "holds")
    return {
      kind: "proved",
      placement: "by-word",
      base: { kind: "credited", update: confirmedUpdate },
    };
  // A chain document's computer saves what it confirmed, so the copy gets it.
  return verdict === "placed-again" && !input.onChain
    ? PLACED_AGAIN
    : { kind: "unproved" };
}

function readWritten(
  { hostId, docGuid, update, localUpdate, settledUpdate }: OpenBodyWrite,
  coveredUpdate: Uint8Array,
): LostBatches {
  return {
    source: { hostId, docGuid },
    confirmedUpdate:
      settledUpdate === null
        ? coveredUpdate
        : Y.mergeUpdates([coveredUpdate, settledUpdate]),
    sentBatches: [{ edit: localUpdate, sent: update }],
  };
}

/**
 * What a window may do with the new server's copy of one document, for one
 * outgoing session. Asked before anything of it is placed.
 */
export function ruleOnOutgoingBody(
  input: OutgoingBodyInput,
): OutgoingBodyRuling {
  const { outgoing } = input;
  const { hostId, requirement } = outgoing;
  const { coveredUpdate, sourceDocGuid } = requirement;
  if (outgoing.written !== null && coveredUpdate !== null)
    return ruleOnSentBatches(
      input,
      readWritten(outgoing.written, coveredUpdate),
    );
  if (requirement.offered) {
    if (coveredUpdate === null || sourceDocGuid === null)
      return { kind: "unanswered", covered: receiptCovers(input) };
    const lost = {
      source: { hostId, docGuid: sourceDocGuid },
      confirmedUpdate: coveredUpdate,
      sentBatches: requirement.sentBatches.map((batch) => ({
        edit: batch,
        sent: batch,
      })),
    };
    return hostId === POOL_HOST_ID
      ? ruleOnPoolBatches(input, lost)
      : ruleOnSentBatches(input, lost);
  }

  const verdict = ruleOnConfirmed(input, {
    hostId,
    publishedSeq: confirmedPosition(outgoing),
    body: coveredUpdate,
  });
  switch (verdict) {
    case "holds":
      return { kind: "proved", placement: "by-word", base: CONFIRMED_BASE };
    case "holds-own-copy":
      return { kind: "proved", placement: "by-block", base: CONFIRMED_BASE };
    case "behind":
      return coveredUpdate === null
        ? { kind: "unproved" }
        : ruleOnUnshownEdits(input, coveredUpdate);
    case "never":
      return { kind: "unproved" };
  }
}
