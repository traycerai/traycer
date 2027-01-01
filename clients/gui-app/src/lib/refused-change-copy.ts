import type { RefusedChange } from "@traycer/protocol/host/epic/refused-changes";

const NAMES_SHOWN = 3;

export function describeRefusedChange(change: RefusedChange): string {
  if (change.commentText === null)
    return change.name ?? "A change to this task";
  return change.name === null ? "Comment" : `Comment on “${change.name}”`;
}

export function refusedChangesMessage(
  changes: readonly RefusedChange[],
): string {
  const names = [
    ...new Set(
      changes.flatMap((change) => (change.name === null ? [] : [change.name])),
    ),
  ];
  const shown = names.slice(0, NAMES_SHOWN).map((name) => `“${name}”`);
  const listed = names.length > NAMES_SHOWN ? [...shown, "and more"] : shown;
  const to = listed.length === 0 ? "" : ` to ${listed.join(", ")}`;
  return changes.length === 1
    ? `Your change${to} was refused and has not been saved.`
    : `${changes.length} of your changes${to} were refused and have not been saved.`;
}
