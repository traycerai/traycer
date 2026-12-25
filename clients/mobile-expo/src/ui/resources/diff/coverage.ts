/** Why a find didn't look through all of a file. */
export type Unsearched =
  | "unloaded"
  | "collapsed"
  | "large"
  | "binary"
  | "truncated"
  | "failed";

const ORDER: readonly Unsearched[] = [
  "unloaded",
  "collapsed",
  "large",
  "binary",
  "truncated",
  "failed",
];

/** Null when every file was searched in full. */
export function coverageNote(files: readonly Unsearched[]): string | null {
  const parts = ORDER.flatMap((reason) => {
    const count = files.filter((file) => file === reason).length;
    if (count === 0) return [];
    return [`${count} ${reason} ${count === 1 ? "file was" : "files were"}`];
  });
  if (parts.length === 0) return null;
  const last = parts[parts.length - 1];
  const list =
    parts.length < 3
      ? parts.join(" and ")
      : `${parts.slice(0, -1).join(", ")}, and ${last}`;
  return `Partial results: ${list} not fully searched.`;
}
