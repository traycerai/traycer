import type { LabelDefinition } from "@traycer/protocol/host/organization/schemas";

/** Names in the order a person reads a list: ignoring case, by their language. */
const NAME_ORDER = new Intl.Collator(undefined, { sensitivity: "base" });

/**
 * The order a task's labels are listed and drawn in: custom labels by name,
 * system labels last. Nothing the app reads records the order labels were put
 * on a task (the host and the cloud list them in no particular order), so the
 * Labels panel, History's chips and the sidebar row's colour bar all use this
 * one, and the label leading one leads them all. Two labels of one name go by
 * id, compared by code unit, so every device orders them alike.
 */
export function compareLabels(a: LabelDefinition, b: LabelDefinition): number {
  return (
    Number(a.kind === "system") - Number(b.kind === "system") ||
    NAME_ORDER.compare(a.name, b.name) ||
    Number(a.labelId > b.labelId) - Number(a.labelId < b.labelId)
  );
}
