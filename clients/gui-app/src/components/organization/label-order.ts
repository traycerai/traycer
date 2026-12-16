import type { LabelDefinition } from "@traycer/protocol/host/organization/schemas";

/** Names in the order a person reads a list: ignoring case, by their language. */
const NAME_ORDER = new Intl.Collator(undefined, { sensitivity: "base" });

/**
 * The order a task's labels are listed and drawn in: the person's own first,
 * by name, then other people's, by owner and then by name. Nothing the app
 * reads records the order labels were put on a task (the host and the cloud
 * list them in no particular order), so the Labels panel and the sidebar
 * row's colour bar both use this one, and a label never moves between them.
 */
export function compareLabels(
  userId: string | null,
  ownerName: (label: LabelDefinition) => string,
): (a: LabelDefinition, b: LabelDefinition) => number {
  return (a, b) => {
    const aOwn = a.ownerId === userId;
    if (aOwn !== (b.ownerId === userId)) return aOwn ? -1 : 1;
    return (
      NAME_ORDER.compare(ownerName(a), ownerName(b)) ||
      NAME_ORDER.compare(a.name, b.name)
    );
  };
}
