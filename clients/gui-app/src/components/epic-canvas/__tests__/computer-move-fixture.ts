import { act } from "@testing-library/react";
import { onTestFinished } from "vitest";
import { beginMove, updateMove } from "@/stores/settings/move-activity";

const destinations = {
  team: {
    destinationLabel: "Orchard",
    targetEnvironmentId: "orchard",
    direction: "personal_to_team",
  },
  local: {
    destinationLabel: "Local",
    targetEnvironmentId: null,
    direction: "personal_to_local",
  },
  personal: {
    destinationLabel: "Personal",
    targetEnvironmentId: "personal",
    direction: "local_to_personal",
  },
} as const;

export function moveComputer(
  hostId: string,
  userId: string,
  destinationKind: "personal" | "team" | "local",
) {
  const attemptId = crypto.randomUUID();
  const move = {
    attemptId,
    hostId,
    hostName: "Atlas",
    userId,
    destinationKind,
    ...destinations[destinationKind],
    sourceEnvironmentId: destinationKind === "personal" ? null : "personal",
    commitGeneration: 2,
    acceptanceId: crypto.randomUUID(),
    lastAnswer: Date.now(),
    stopped: false,
    committed: true,
  } as const;
  act(() => beginMove(move));
  const finish = () => act(() => updateMove(attemptId, null));
  onTestFinished(() => {
    finish();
  });
  return finish;
}
