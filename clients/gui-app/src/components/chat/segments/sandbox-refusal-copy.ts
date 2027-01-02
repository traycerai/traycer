import { SANDBOX_OUT_OF_CREDITS } from "@traycer-clients/shared/host-client/sandbox-control";
import {
  FROZEN_ENDED_TURN,
  type SandboxRefusalCopy,
} from "@traycer/protocol/host/agent/gui/sandbox-refusal-copy";
import { creditLine, type BuyingOffer } from "@/lib/buying/buying-offer";
import {
  onceTeamHasCreditsLine,
  teamOutOfCreditsHeadline,
} from "@/lib/sandboxes/sandbox-strings";

/**
 * The transcript's sandbox refusal copy for a paused team or an unknown payer:
 * the protocol's refusal copy (`sandbox-refusal-copy.ts` there, which decides
 * the refusal and what of the host's message is shown), reworded for who is
 * reading.
 */

/** For someone who can buy the credits, as far as this app may tell them to. */
export function buyerFrozenRefusalCopy(
  copy: SandboxRefusalCopy,
  offer: BuyingOffer,
): SandboxRefusalCopy {
  return offer === "link"
    ? copy
    : { ...copy, description: creditLine(FROZEN_ENDED_TURN, null, offer) };
}

/** Only someone who can buy the team's credits is told to add them. */
export function teamFrozenRefusalCopy(
  copy: SandboxRefusalCopy,
  teamName: string,
  buysTeamCredits: boolean,
): SandboxRefusalCopy {
  return {
    ...copy,
    headline: teamOutOfCreditsHeadline(teamName),
    description: buysTeamCredits
      ? copy.description
      : onceTeamHasCreditsLine(teamName),
  };
}

/** A team pays for the reader's own sandbox: whose credits ran out is not known. */
export function ownSandboxFrozenRefusalCopy(
  copy: SandboxRefusalCopy,
  teamName: string,
): SandboxRefusalCopy {
  return {
    ...copy,
    headline: SANDBOX_OUT_OF_CREDITS,
    description: `${FROZEN_ENDED_TURN} ${teamName} pays for this sandbox.`,
  };
}

/** No remedy is told as the reader's. */
export function unknownPayerFrozenRefusalCopy(
  copy: SandboxRefusalCopy,
): SandboxRefusalCopy {
  return {
    ...copy,
    headline: SANDBOX_OUT_OF_CREDITS,
    description: FROZEN_ENDED_TURN,
  };
}
