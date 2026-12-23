import { shortMachineName } from "@/lib/host/short-machine-name";

/** How much of a host's id tells it from another with the same name. */
const ID_ENDING_LENGTH = 4;

/**
 * The shortest name that tells each host from the others listed with it: its
 * short name, then its full one, then the short one with the end of its id.
 */
export function distinctMachineNames(
  hosts: ReadonlyArray<{ readonly hostId: string; readonly label: string }>,
): ReadonlyMap<string, string> {
  const labels = new Map(hosts.map((host) => [host.hostId, host.label]));
  const shared = countOf([...labels.values()].map(shortMachineName));
  const sharedWhole = countOf([...labels.values()]);
  return new Map(
    Array.from(labels, ([hostId, label]): [string, string] => {
      const short = shortMachineName(label);
      if ((shared.get(short) ?? 0) < 2) return [hostId, short];
      if ((sharedWhole.get(label) ?? 0) < 2) return [hostId, label];
      return [hostId, `${short} · ${hostId.slice(-ID_ENDING_LENGTH)}`];
    }),
  );
}

function countOf(names: ReadonlyArray<string>): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return counts;
}
