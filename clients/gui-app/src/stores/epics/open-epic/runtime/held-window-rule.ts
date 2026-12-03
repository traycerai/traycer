import type { ProvedBodyPlacement } from "@/lib/editor/place-uncovered-body-changes";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { ArtifactBodyTakeoverSeed } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import {
  seedCoversOutgoingBody,
  type ArtifactSeedRequirement,
} from "./artifact-seed-coverage";
import { copyHoldsBodyChange } from "./body-change-in-copy";
import { judgeSentBatches } from "./judge-sent-batches";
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
 *   answered, so it may hold them. `covered` says whether the window may take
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

function hasConfirmedEdit({ requirement, confirmed }: OutgoingBody): boolean {
  return confirmed.some(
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
    hasConfirmedEdit(input.outgoing);
  return verdict === "behind" && !positionsDecide && receiptCovers(input)
    ? "holds"
    : verdict;
}

/**
 * Whether a computer's copy that does not show the edits another session of a
 * computer confirmed is missing them for good, so that they are placed again.
 * A copy that can still take them in is waited for: one at an earlier chain
 * position, one of a server whose minor is not known, and one of another
 * computer that has not caught up with the cloud.
 */
function canLackEdits({ onChain, outgoing, copy }: OutgoingBodyInput): boolean {
  if (copy.hostId === POOL_HOST_ID) return false;
  if (onChain && servedMinor(copy) === "unknown") return false;
  if (copy.publishedSeq !== undefined && confirmedPosition(outgoing) !== null)
    return false;
  return copy.hostId === outgoing.hostId || copy.reconciled;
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
  source: { readonly docGuid: string; readonly confirmedUpdate: Uint8Array },
): OutgoingBodyRuling {
  const { artifactId, outgoing, copy } = input;
  const { hostId } = outgoing;
  const batches = judgeSentBatches({
    artifactId,
    source: { hostId, docGuid: source.docGuid },
    confirmedUpdate: source.confirmedUpdate,
    sentBatches: outgoing.requirement.sentBatches,
    successor: {
      hostId: copy.hostId,
      docGuid: copy.docGuid,
      update: copy.update,
      receipt: copy.receipt,
      reconciled: copy.reconciled,
    },
  });
  if (batches.kind === "hold") return { kind: "withheld" };
  const beforeOwnEdits =
    outgoing.confirmed.find(
      (edit) => edit.source.sourceDocGuid === source.docGuid,
    )?.source.baseUpdate ?? null;
  const positioned = ruleOnConfirmed(
    input,
    beforeOwnEdits === null
      ? null
      : {
          hostId,
          publishedSeq: confirmedPosition(outgoing),
          body: batches.baseUpdate,
        },
  );
  const verdict =
    positioned === "behind" &&
    beforeOwnEdits !== null &&
    copyHoldsBodyChange({
      artifactId,
      before: [beforeOwnEdits],
      after: [batches.baseUpdate],
      copy: [copy.update],
    })
      ? "holds"
      : positioned;
  if (verdict === "behind" && beforeOwnEdits !== null && canLackEdits(input))
    return {
      kind: "proved",
      placement: "by-block",
      base: { kind: "before-own-edits" },
    };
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
 * What a window may do with the new server's copy of one document, for one
 * outgoing session. Asked before anything of it is placed.
 */
export function ruleOnOutgoingBody(
  input: OutgoingBodyInput,
): OutgoingBodyRuling {
  const { outgoing } = input;
  const { hostId, requirement } = outgoing;
  const { coveredUpdate, sourceDocGuid } = requirement;
  if (requirement.offered)
    return hostId === POOL_HOST_ID ||
      coveredUpdate === null ||
      sourceDocGuid === null
      ? { kind: "unanswered", covered: receiptCovers(input) }
      : ruleOnSentBatches(input, {
          docGuid: sourceDocGuid,
          confirmedUpdate: coveredUpdate,
        });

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
    case "never":
      return { kind: "unproved" };
  }
}
