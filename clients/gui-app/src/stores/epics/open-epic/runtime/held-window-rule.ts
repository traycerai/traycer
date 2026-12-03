import type { ProvedBodyPlacement } from "@/lib/editor/place-uncovered-body-changes";
import type { ArtifactBodyTakeoverSeed } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import {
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
  | { readonly kind: "unanswered"; readonly covered: boolean }
  | { readonly kind: "unproved" };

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
  if (requirement.offered) return { kind: "unanswered", covered: covered() };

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
  if (verdict === "holds") return { kind: "proved", placement: "by-word" };
  if (verdict === "holds-own-copy")
    return { kind: "proved", placement: "by-block" };
  // Two stated positions decide alone. Where one is missing, the copy can still
  // name the old document up to what was confirmed, or hold the same text from
  // a server whose minor is not known yet: one known to be too old serves no
  // copy a window is offered.
  return verdict === "behind" &&
    (publishedSeq === null || successorSeq === null) &&
    covered()
    ? { kind: "proved", placement: "by-word" }
    : { kind: "unproved" };
}
