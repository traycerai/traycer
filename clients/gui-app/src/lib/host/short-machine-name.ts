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
