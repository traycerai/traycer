import type { EnvironmentPick } from "@/lib/settings-environment-pages";

export function samePick(
  a: EnvironmentPick | null,
  b: EnvironmentPick | null,
): boolean {
  if (a === null || b === null) return a === b;
  if (a.kind === "team")
    return b.kind === "team" && a.environmentId === b.environmentId;
  if (a.kind === "local") return b.kind === "local" && a.hostId === b.hostId;
  return a.kind === b.kind;
}
