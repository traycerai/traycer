import type { ListeningLevel } from "@traycer/protocol/persistence/epic/outside-conversation";

const LOUDEST_FIRST: readonly ListeningLevel[] = [
  "everything",
  "replies",
  "mentions",
];

/** What a row offers: the service's levels, and always the one it is on. */
export function levelChoices(
  offered: readonly ListeningLevel[],
  current: ListeningLevel,
): readonly ListeningLevel[] {
  return LOUDEST_FIRST.filter(
    (level) => level === current || offered.includes(level),
  );
}
