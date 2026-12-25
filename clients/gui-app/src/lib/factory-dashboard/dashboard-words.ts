const DAY_FORMAT = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
});

/** "Dec 21", as the dashboard writes the day of a change. */
export function changeDay(at: number): string {
  return DAY_FORMAT.format(at);
}

export function quoted(name: string): string {
  return `“${name}”`;
}

/** "a", "a and b", "a, b and c". */
export function listed(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** Clauses that may hold a list of their own: "a, b, and c". */
export function clauses(parts: readonly string[]): string {
  if (parts.length === 2) return `${parts[0]}, and ${parts[1]}`;
  if (parts.length < 2) return parts[0] ?? "";
  return `${parts.slice(0, -1).join(", ")}, and ${parts[parts.length - 1]}`;
}

export function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function counted(count: number, noun: string): string {
  return `${String(count)} ${noun}${count === 1 ? "" : "s"}`;
}
