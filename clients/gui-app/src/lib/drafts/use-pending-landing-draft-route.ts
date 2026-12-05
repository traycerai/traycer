import { useRouterState } from "@tanstack/react-router";
import {
  desktopLandingDraftPresentation,
  desktopLandingSends,
  useLandingDraftRetirements,
} from "@/lib/persist/landing-sends-port";
import { readDraftIdFromPath } from "@/lib/routes";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";

export function usePendingLandingDraftRoute(): string | null {
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const draftId = readDraftIdFromPath(pathname);
  const waitingForWindow = useLandingDraftStore(
    (state) => draftId !== null && state.pendingLandingDraftId === draftId,
  );
  const waitingForRetirement = useLandingDraftRetirements(
    (state) =>
      draftId !== null &&
      desktopLandingSends() &&
      desktopLandingDraftPresentation(draftId, state) === "unavailable",
  );
  return waitingForWindow || waitingForRetirement ? pathname : null;
}
