import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";

/**
 * Makes `hostId` the computer that serves, and the authority's pick, through
 * the real selection authority; for a test that stands in the host lists but
 * not the authority. A scope follows only the serving computer.
 */
export function serveComputer(hostId: string): void {
  mountTestSelectionAuthority({
    hosts: [{ hostId, kind: "remote", teamOwned: false, route: "relay" }],
    readyComputers: [hostId],
    savedPick: hostId,
  });
}
