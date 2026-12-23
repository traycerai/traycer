export type HostSelectorResult<Host> =
  | { readonly kind: "matched"; readonly host: Host }
  | { readonly kind: "missing" }
  | { readonly kind: "ambiguous"; readonly hostIds: readonly string[] };

export function resolveHostSelector<
  Host extends { readonly hostId: string; readonly displayName: string | null },
>(hosts: readonly Host[], selector: string): HostSelectorResult<Host> {
  const exact = hosts.find((host) => host.hostId === selector);
  if (exact !== undefined) return { kind: "matched", host: exact };
  const matches = hosts.filter((host) => host.displayName === selector);
  const [host] = matches;
  if (host === undefined) return { kind: "missing" };
  return matches.length === 1
    ? { kind: "matched", host }
    : {
        kind: "ambiguous",
        hostIds: matches.map((match) => match.hostId).sort(),
      };
}

export function ambiguousHostSelectorMessage(
  hostIds: readonly string[],
): string {
  const listedIds = hostIds.map((id) => JSON.stringify(id)).join(", ");
  return `more than one computer has that name. Pass one of these IDs: ${listedIds}.`;
}
