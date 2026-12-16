import { expect } from "vitest";
import {
  mountTestSelectionAuthority,
  type SelectionAuthorityFixture,
} from "@/lib/host/test-support/selection-authority-fixture";

export function serveComputer(hostId: string): SelectionAuthorityFixture {
  const authority = mountTestSelectionAuthority({
    hosts: [{ hostId, kind: "remote", teamOwned: false, route: "relay" }],
    readyComputers: [hostId],
  });
  expect(authority.snapshot().servingPeer).toEqual({
    kind: "computer",
    hostId,
  });
  return authority;
}
