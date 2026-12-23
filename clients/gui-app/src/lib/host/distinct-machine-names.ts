import { shortMachineName } from "@/lib/host/short-machine-name";

/** How much of a host's id first tells it from another with the same name. */
const ID_ENDING_LENGTH = 4;

interface NamedHost {
  readonly hostId: string;
  readonly label: string;
}

/**
 * The shortest name that tells each host from the others listed with it: its
 * short name, then its full one, then the short one with as much of the end of
 * its id as it takes. No two hosts end with the same name, also where one's
 * own name reads like another's with an ending.
 */
export function distinctMachineNames(
  hosts: ReadonlyArray<NamedHost>,
): ReadonlyMap<string, string> {
  const byId = new Map(hosts.map((host) => [host.hostId, host]));
  const names = [...byId.values()].map((host) => ({
    hostId: host.hostId,
    forms: nameForms(host),
    at: 0,
  }));
  for (;;) {
    const taken = countOf(names.map((name) => name.forms[name.at]));
    const clashing = names.filter(
      (name) =>
        (taken.get(name.forms[name.at]) ?? 0) > 1 &&
        name.at < name.forms.length - 1,
    );
    if (clashing.length === 0) break;
    for (const name of clashing) name.at += 1;
  }
  return new Map(names.map((name) => [name.hostId, name.forms[name.at]]));
}

/** What a host can be called, shortest first; the last holds its whole id. */
function nameForms({ hostId, label }: NamedHost): ReadonlyArray<string> {
  const short = shortMachineName(label);
  const forms = [short, label];
  for (let length = ID_ENDING_LENGTH; length < hostId.length; length += 1) {
    forms.push(`${short} · ${hostId.slice(-length)}`);
  }
  forms.push(`${short} · ${hostId}`);
  return forms;
}

function countOf(names: ReadonlyArray<string>): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return counts;
}
