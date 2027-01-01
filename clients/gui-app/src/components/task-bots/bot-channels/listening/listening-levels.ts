import type { PlaceLevel } from "@traycer/protocol/environment/connector-places";

const LOUDEST_FIRST: readonly PlaceLevel[] = [
  "everything",
  "replies",
  "mentions",
  "off",
];

export function levelChoices(
  offered: readonly PlaceLevel[],
  current: PlaceLevel,
): readonly PlaceLevel[] {
  return LOUDEST_FIRST.filter(
    (level) =>
      offered.includes(level) || (level !== "off" && level === current),
  );
}
