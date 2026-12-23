/**
 * Shorten likely DNS names; retain ambiguous two-label names, IP addresses and
 * a name whose first label is only a number, which would name nothing alone.
 */
export function shortMachineName(name: string): string {
  const labels = name.split(".");
  if (labels.length < 2 || !/^[a-z]/i.test(labels[labels.length - 1] ?? ""))
    return name;
  if (/^\d+$/.test(labels[0] ?? "")) return name;
  const localSuffix = /\.(?:local|lan|internal|home\.arpa)$/i.test(name);
  if (labels.length < 3 && !localSuffix) return name;
  if (
    name.length > 253 ||
    !labels.every(
      (label) =>
        label.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label),
    )
  )
    return name;
  return labels[0] ?? name;
}

/**
 * Hosts whose short name another one also has while their full names differ:
 * these are drawn by their full name. Pass every host the person can see, not
 * the filtered ones, so typing never renames a row. Hosts with one full name
 * are told apart by their short ids.
 */
export function hostsNeedingFullName(
  hosts: ReadonlyArray<{ readonly hostId: string; readonly name: string }>,
): ReadonlySet<string> {
  const byShortName = Map.groupBy(hosts, (host) =>
    shortMachineName(host.name).toLowerCase(),
  );
  return new Set(
    [...byShortName.values()]
      .filter(
        (group) =>
          new Set(group.map((host) => host.name.toLowerCase())).size > 1,
      )
      .flatMap((group) => group.map((host) => host.hostId)),
  );
}
