import type { LabelDefinition } from "@traycer/protocol/host/organization/schemas";

/** Names in the order a person reads a list: ignoring case, by their language. */
const NAME_ORDER = new Intl.Collator(undefined, { sensitivity: "base" });

/**
 * The order a task's labels are listed and drawn in: the person's own first,
 * by name; then other people's, by owner and then by name; system labels
 * last. Nothing the app reads records the order labels were put on a task
 * (the host and the cloud list them in no particular order), so the Labels
 * panel, History's chips and the sidebar row's colour bar all use this one,
 * and the label leading one leads them all. Owners go by account id, the one
 * key every one of those surfaces has when it draws.
 */
export function compareLabels(
  userId: string | null,
): (a: LabelDefinition, b: LabelDefinition) => number {
  const rank = (label: LabelDefinition): number => {
    if (label.kind === "system") return 2;
    return label.ownerId === userId ? 0 : 1;
  };
  // Owner ids compare by code unit, so every device orders them alike.
  return (a, b) =>
    rank(a) - rank(b) ||
    Number(a.ownerId > b.ownerId) - Number(a.ownerId < b.ownerId) ||
    NAME_ORDER.compare(a.name, b.name);
}
