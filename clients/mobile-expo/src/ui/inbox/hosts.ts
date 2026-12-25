import { useMemo } from "react";
import type { ComputerClient } from "../../client";
import { hostDirectory, type HostsSnapshot } from "../../live/directory/hosts";
import { createPlane, type Readable } from "../../live/directory/plane";
import { useReadable } from "../../live/directory/use-readable";

const noHosts: Readable<HostsSnapshot> = createPlane<HostsSnapshot>(
  {
    hosts: [],
    status: "loading",
    sandboxes: "pending",
    servingHostId: null,
    viewerId: null,
  },
  () => () => undefined,
);

function hostsOf(computer: ComputerClient): Readable<HostsSnapshot> {
  if (!computer.remote || !computer.accountReads) return noHosts;
  const directory = hostDirectory(computer);
  return { get: directory.getSnapshot, subscribe: directory.subscribe };
}

/** The account's computers. None in the sample workspace. */
export function useHosts(computer: ComputerClient): HostsSnapshot {
  return useReadable(useMemo(() => hostsOf(computer), [computer]));
}
