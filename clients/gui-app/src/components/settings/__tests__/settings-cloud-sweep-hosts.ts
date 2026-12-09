import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  hostOptionsFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import type { HostOptions } from "@/components/settings/host-scope/use-host-options";
import { LAPTOP_ID, STUDIO_ID } from "./settings-cloud-sweep-record";

/** The account's host lists: Studio reachable, Laptop registered and not connectable. */
export function sweepHostOptions(): HostOptions {
  return hostOptionsFixture({
    hosts: [
      hostScopeOptionFixture({
        hostId: STUDIO_ID,
        name: "Studio",
        isLocalMachine: false,
        isActive: false,
        entry: mockRemoteHostEntry,
      }),
      hostScopeOptionFixture({
        hostId: LAPTOP_ID,
        name: "Laptop",
        isLocalMachine: false,
        isActive: false,
        connectable: false,
      }),
    ],
    activeHostId: null,
  });
}
