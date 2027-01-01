import type { NewBotHostAnswer } from "./new-bot-host";

/**
 * The host an unsent new-bot draft keeps. A `hold` is the rule's own answer
 * (`newBotHost`), kept once the draft has something in it so that nothing
 * better moves it; `person` is a pick, which only a person's gesture ends.
 */
export interface NewBotDraftHost {
  readonly hostId: string;
  readonly chosenBy: "hold" | "person";
}

export function parseNewBotDraftHost(value: unknown): NewBotDraftHost | null {
  if (typeof value !== "object" || value === null) return null;
  if (!("hostId" in value) || !("chosenBy" in value)) return null;
  const { hostId, chosenBy } = value;
  if (typeof hostId !== "string" || hostId.length === 0) return null;
  return chosenBy === "hold" || chosenBy === "person"
    ? { hostId, chosenBy }
    : null;
}

/** A choice made on the host can keep it before the other lists settle. */
export function draftCanHoldHost(
  answer: NewBotHostAnswer,
  choseThere: boolean,
): boolean {
  return answer.settled || (choseThere && answer.holdable);
}
