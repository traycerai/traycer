/**
 * The parent of a skill directory, honouring whichever separator the host's
 * path already uses. Returns null when there is no parent segment to take.
 */
export function parentDir(path: string): string | null {
  const separator = path.includes("\\") && !path.includes("/") ? "\\" : "/";
  const trimmed = path.endsWith(separator) ? path.slice(0, -1) : path;
  const index = trimmed.lastIndexOf(separator);
  if (index <= 0) return null;
  return trimmed.slice(0, index);
}
