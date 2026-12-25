import type { PendingFallback } from "@traycer/protocol/host/agent/gui/subscribe";
import { fallbackLowUsageClause } from "@/components/chat/fallback/fallback-copy";
import type { FallbackTupleIdentity } from "@/components/chat/fallback/fallback-identity";
import type { FallbackReturnLowUsage } from "@/components/chat/fallback/fallback-return-low-usage";
import type { RoutingCountdownPlan } from "@/components/chat/fallback/fallback-state";
import { GRACE_COUNTDOWN_IMMINENT } from "@/lib/relative-time";

/** What happens to the failed message next, and when. */
export function countdownHeadline(
  state: PendingFallback["state"],
  plan: RoutingCountdownPlan,
  /** The time left, as `formatGraceCountdown` says it. */
  left: string,
  /** When the wait ends, or null when that is not known. */
  waitUntil: string | null,
): string {
  if (state === "switching") return committedHeadline(plan);
  if (state === "choosing") return "Paused while you choose";
  const when = left === GRACE_COUNTDOWN_IMMINENT ? left : `in ${left}`;
  switch (plan.kind) {
    case "switch":
      return `Switching ${when}`;
    case "wait":
      return waitUntil === null
        ? `Waiting starts ${when}`
        : `Waiting until ${waitUntil} starts ${when}`;
    case "resume":
      return `Resuming ${when}`;
    case "deciding":
      return "Deciding what to do…";
    case "nothing":
      return "Nothing else to try";
  }
}

function committedHeadline(plan: RoutingCountdownPlan): string {
  switch (plan.kind) {
    case "switch":
      return "Switching…";
    case "resume":
      return "Resuming now…";
    case "wait":
      return "Starting the wait…";
    case "deciding":
    case "nothing":
      return "Deciding what to do…";
  }
}

/** One end of a switch back. Within one provider its account is enough. */
export function endName(
  end: FallbackTupleIdentity,
  other: FallbackTupleIdentity,
): string {
  return end.providerId !== other.providerId || end.profileId === null
    ? `${end.providerLabel} · ${end.model}`
    : end.profileLabel;
}

/** Why going back is offered: the first account is back, and this one is low. */
export function returnReason(
  preferred: FallbackTupleIdentity,
  current: FallbackTupleIdentity,
  low: FallbackReturnLowUsage | null,
): string {
  const reset =
    preferred.profileId === null
      ? `${preferred.providerLabel}'s local sign-in limit has reset`
      : `${preferred.profileLabel}'s limit has reset`;
  return low === null
    ? reset
    : `${reset} · ${fallbackLowUsageClause({
        accountName: endName(current, preferred),
        ...low,
      })}`;
}
