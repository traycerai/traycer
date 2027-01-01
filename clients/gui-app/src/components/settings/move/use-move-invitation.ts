import { useState } from "react";
import { providerSetUp } from "@/components/onboarding/set-up-personal";
import type { ThisComputer } from "@/components/settings/move/this-computer";
import {
  type ThisComputersMove,
  useThisComputersMove,
} from "@/components/settings/move/use-this-computers-move";
import { useProvidersListForClient } from "@/hooks/providers/use-providers-list-query";
import { useOnboardingStore } from "@/stores/onboarding/onboarding-store";

/**
 * Ask about an unanswered move only when a provider is set up, including
 * via a stored API key.
 * A failed provider read cannot confirm even a cached sign-in. Treat it
 * as not_asked here so the person can sign in first.
 */
export type MoveInvitation = "pending" | "asked" | "not_asked";

export function useMoveInvitation(
  computer: ThisComputer,
  enabled: boolean,
): MoveInvitation {
  const move = useThisComputersMove(computer, enabled);
  const invitation = useMoveInvitationForMove(computer, move);
  return invitation === "unavailable" ? "not_asked" : invitation;
}

export function useMoveInvitationForMove(
  computer: ThisComputer,
  move: ThisComputersMove,
): MoveInvitation | "unavailable" {
  const answered = useOnboardingStore((state) => state.moveInvitationAnswered);
  const waits = move === "not_moved" && !answered;
  const providers = useProvidersListForClient(computer.client, {
    enabled: waits,
    subscribed: waits,
  });
  // A kept list may be from before a sign-in, so the first answer for a computer
  // waits for the read under way. Later reads leave the answer standing.
  const [settledHostId, setSettledHostId] = useState<string | null>(null);
  const settled = settledHostId === computer.hostId;
  const readIsIn = !providers.isFetching && !providers.isPending;
  if (waits && readIsIn && !settled) setSettledHostId(computer.hostId);
  if (move === "pending") return "pending";
  if (!waits) return "not_asked";
  if (providers.isFetching && !settled) return "pending";
  // A failed refresh cannot invite someone or revoke a standing invitation.
  if (providers.isError) return "unavailable";
  return providers.isSuccess && providerSetUp(providers.data.providers)
    ? "asked"
    : "not_asked";
}
