import {
  HOST_HEALTH_WORD,
  hostHealthOf,
} from "@/components/layout/tabs/side-strip/side-strip-host-health";
import { expect, it } from "vitest";
import { localEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { leaseUnavailability } from "../lease-unavailability";
import { listedComputerEntry } from "../test-support/listed-computer-entries";

it("requires this computer's offline lease and a remote listing that has not confirmed offline", () => {
  const hostId = "mac";
  const lease = {
    hostId,
    status: "dead",
    dead: { reason: "offline" },
  } as const;
  const live = listedComputerEntry(hostId, "Mac", "connectable");
  expect(leaseUnavailability(null, live)).toBeNull();
  expect(
    leaseUnavailability({ hostId, status: "connecting", dead: null }, live),
  ).toBeNull();
  expect(
    leaseUnavailability({ ...lease, dead: { reason: "removed" } }, live),
  ).toBeNull();
  for (const entry of [
    null,
    undefined,
    { ...localEntry, hostId },
    { ...live, hostId: "other" },
    listedComputerEntry(hostId, "Mac", "local-only"),
    listedComputerEntry(hostId, "Mac", "offline"),
  ]) {
    expect(leaseUnavailability(lease, entry)).toBe("offline");
  }
  expect(
    HOST_HEALTH_WORD[
      hostHealthOf(lease, listedComputerEntry(hostId, "Mac", "offline"), false)
    ],
  ).toBe("Offline");
  for (const entry of [live, listedComputerEntry(hostId, "Mac", "unknown")]) {
    expect(leaseUnavailability(lease, entry)).toBe("unreached");
    expect(HOST_HEALTH_WORD[hostHealthOf(lease, entry, false)]).toBe(
      "Unreachable",
    );
  }
});
