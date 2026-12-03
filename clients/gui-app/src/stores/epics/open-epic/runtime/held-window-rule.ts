import type { ProvedBodyPlacement } from "@/lib/editor/place-uncovered-body-changes";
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
import type { ProvedBodyBase } from "./worker/proved-body-sources";
import type { AcknowledgedBodyCarry } from "./worker/named-body-obligations";

const CONFIRMED_BASE: ProvedBodyBase = { kind: "confirmed" };

/** What an outgoing session left of one document. */
export interface OutgoingBody {
  readonly hostId: string;
  /** The copy its server confirmed, and whether it was given more. */
  readonly requirement: ArtifactSeedRequirement;
  /** The edits of this window that its server confirmed. */
  readonly confirmed: readonly AcknowledgedBodyCarry[];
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

/**
 * What the copy was seen to have, or to lack, of `update`: this window's edits
 * that the old server confirmed, and the batches credited with them.
 */
function seenInCopy(
  kind: "credited" | "before-own-edits",
  outgoing: OutgoingBody,
  confirmedUpdate: Uint8Array,
  update: Uint8Array,
): ProvedBodyBase {
  const before =
    readOwnEdits(outgoing).at(0)?.source.baseUpdate ?? confirmedUpdate;
  return { kind, before, update };
}

/** The ruling where this window's confirmed edits are placed again. */
function placeAgain(
  outgoing: OutgoingBody,
  confirmedUpdate: Uint8Array,
): OutgoingBodyRuling {
  return {
    kind: "proved",
    placement: "by-block",
    base: seenInCopy(
      "before-own-edits",
      outgoing,
      confirmedUpdate,
      confirmedUpdate,
    ),
  };
}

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

/** The old server's document, and the text it confirmed. */
interface ConfirmedSource {
  readonly docGuid: string;
  readonly confirmedUpdate: Uint8Array;
}

function sentBatchesInput(
  { artifactId, outgoing, copy }: OutgoingBodyInput,
  { docGuid, confirmedUpdate }: ConfirmedSource,
): SentBatchesInput {
  return {
    artifactId,
    source: { hostId: outgoing.hostId, docGuid },
    confirmedUpdate,
    sentBatches: outgoing.requirement.sentBatches,
    successor: copy,
  };
}

/**
 * The rule where a pool was given batches it never answered. A copy that has
 * them all, and what the pool had confirmed before, settles them. Any other
 * copy says nothing of what the pool did with them.
 */
function ruleOnPoolBatches(
  input: OutgoingBodyInput,
  source: ConfirmedSource,
): OutgoingBodyRuling {
  const credited = creditSentBatches(sentBatchesInput(input, source));
  return credited !== null && ruleOnOwnEdits(input, credited) === "holds"
    ? {
        kind: "proved",
        placement: "by-word",
        base: seenInCopy(
          "credited",
          input.outgoing,
          source.confirmedUpdate,
          credited,
        ),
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
  source: ConfirmedSource,
): OutgoingBodyRuling {
  const batches = judgeSentBatches(sentBatchesInput(input, source));
  if (batches.kind === "hold") return { kind: "withheld" };
  const verdict = ruleOnOwnEdits(input, batches.baseUpdate);
  if (verdict === "placed-again")
    return placeAgain(input.outgoing, source.confirmedUpdate);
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
    base: seenInCopy(
      "credited",
      input.outgoing,
      source.confirmedUpdate,
      batches.baseUpdate,
    ),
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
      base: seenInCopy(
        "credited",
        input.outgoing,
        confirmedUpdate,
        confirmedUpdate,
      ),
    };
  // A chain document's computer saves what it confirmed, so the copy gets it.
  return verdict === "placed-again" && !input.onChain
    ? placeAgain(input.outgoing, confirmedUpdate)
    : { kind: "unproved" };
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
  if (requirement.offered) {
    if (coveredUpdate === null || sourceDocGuid === null)
      return { kind: "unanswered", covered: receiptCovers(input) };
    const source = {
      docGuid: sourceDocGuid,
      confirmedUpdate: coveredUpdate,
    };
    return hostId === POOL_HOST_ID
      ? ruleOnPoolBatches(input, source)
      : ruleOnSentBatches(input, source);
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
