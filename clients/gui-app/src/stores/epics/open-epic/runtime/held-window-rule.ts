import type { ProvedBodyPlacement } from "@/lib/editor/place-uncovered-body-changes";
import type {
  ArtifactBodyReplaySource,
  ArtifactBodyTakeoverSeed,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { ArtifactSeedCoverage } from "@traycer/protocol/host/epic/artifact-subscribe";
import {
  compareArtifactSeedCoverage,
  readReceiptedReplayBase,
  seedCoversOutgoingBody,
  type ArtifactSeedRequirement,
} from "./artifact-seed-coverage";
import {
  ARTIFACT_CHAIN_MINOR,
  judgeSuccessorBody,
  type DocumentStreamMinor,
} from "./judge-successor-body";
import type { AcknowledgedBodyCarry } from "./worker/named-body-obligations";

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
  readonly documentMinor: DocumentStreamMinor;
}

/**
 * - `proved`: the copy holds every edit the old server confirmed, and nothing
 *   else was given to that server. What the window shows beyond the confirmed
 *   text is typing no server has, and is placed once.
 * - `unanswered`: the old server was given edits it never answered, so it may
 *   hold them. `covered` says whether the window may take the copy; they are
 *   then placed with the rest, and can come out twice.
 * - `unproved`: the copy is not shown to hold the confirmed edits.
 */
export type OutgoingBodyRuling =
  | { readonly kind: "proved"; readonly placement: ProvedBodyPlacement }
  | {
      readonly kind: "unanswered";
      readonly covered: boolean;
      readonly savedOffer?: {
        readonly receipt: ArtifactSeedCoverage;
        readonly successor: Uint8Array;
      };
    }
  | { readonly kind: "unproved" };

/** Use the saved offer as the replay basis if its prefix can be recovered. */
export function rebaseSavedBodyOffer(
  artifactId: string,
  source: ArtifactBodyReplaySource,
  ruling: OutgoingBodyRuling | null,
): ArtifactBodyReplaySource {
  if (ruling?.kind !== "unanswered" || ruling.savedOffer === undefined)
    return source;
  const { receipt, successor } = ruling.savedOffer;
  const baseUpdate = readReceiptedReplayBase(
    artifactId,
    source,
    receipt,
    successor,
  );
  return baseUpdate === null ? source : { ...source, baseUpdate };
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

/**
 * What a window may do with the new server's copy of one document, for one
 * outgoing session. Asked before anything of it is placed.
 */
export function ruleOnOutgoingBody({
  artifactId,
  onChain,
  outgoing,
  copy,
}: {
  readonly artifactId: string;
  readonly onChain: boolean;
  readonly outgoing: OutgoingBody;
  readonly copy: SuccessorCopy;
}): OutgoingBodyRuling {
  const { requirement } = outgoing;
  const covered = () =>
    seedCoversOutgoingBody(requirement, copy.receipt, copy.update);

  const publishedSeq = confirmedPosition(outgoing);
  const successorSeq = copy.publishedSeq ?? null;
  const verdict = judgeSuccessorBody({
    artifactId,
    onChain,
    confirmed: {
      hostId: outgoing.hostId,
      publishedSeq,
      body: requirement.coveredUpdate,
    },
    successor: {
      hostId: copy.hostId,
      // Only a copy served from the chain states either.
      documentMinor:
        copy.publishedSeq === undefined && copy.receipt === undefined
          ? copy.documentMinor
          : ARTIFACT_CHAIN_MINOR,
      publishedSeq: successorSeq,
      body: copy.update,
    },
  });
  // A copy that holds the confirmed edits can still lack the unanswered ones,
  // and no answer for them comes after the move. They are placed again.
  if (requirement.offered) {
    const { receipt } = requirement;
    if (
      receipt !== null &&
      compareArtifactSeedCoverage(copy.receipt, receipt) === "covered"
    )
      return {
        kind: "unanswered",
        covered: true,
        savedOffer: { receipt, successor: copy.update },
      };
    return {
      kind: "unanswered",
      covered: verdict === "holds" || covered(),
    };
  }
  if (verdict === "holds") return { kind: "proved", placement: "by-word" };
  if (verdict === "holds-own-copy")
    return { kind: "proved", placement: "by-block" };
  // Two stated positions decide alone whether a copy has taken in an edit this
  // window had confirmed. Where one is missing, or there is no such edit, the
  // copy can still name the old document up to what was confirmed, or hold the
  // same text. That includes a server whose minor is not known yet: one known
  // to be too old serves no copy a window is offered.
  const positionsDecide =
    publishedSeq !== null &&
    successorSeq !== null &&
    hasConfirmedEdit(outgoing);
  return verdict === "behind" && !positionsDecide && covered()
    ? { kind: "proved", placement: "by-word" }
    : { kind: "unproved" };
}
