import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import {
  UNNAMED_HOST_LABEL,
  type HostReachability,
} from "@/hooks/agent/use-host-reachability";
import { useImageWaitsForComputer } from "@/hooks/agent/use-image-waits-for-computer";

const OFFLINE: HostReachability = {
  status: "unreachable",
  hostLabel: "Ada's Mac",
  unavailability: "offline",
  basis: "directory",
  hostKind: "remote",
};
const computer = vi.hoisted<{ value: unknown }>(() => ({ value: null }));

vi.mock(
  import("@/hooks/agent/use-host-reachability"),
  async (importOriginal) => ({
    ...(await importOriginal()),
    useHostReachability: () => computer.value as HostReachability,
  }),
);

function sentenceFor(reachability: HostReachability): string | null {
  computer.value = reachability;
  return renderHook(() => useImageWaitsForComputer("host-a")).result.current;
}

it("names the computer that is offline", () => {
  expect(sentenceFor(OFFLINE)).toBe(
    `"Ada's Mac" is offline. This image loads when it's back online.`,
  );
});

it("names the network when a listed computer cannot be reached", () => {
  expect(sentenceFor({ ...OFFLINE, unavailability: "network" })).toBe(
    `"Ada's Mac" can't be reached from this network. This image loads when connected.`,
  );
});

it("calls it the computer when it has no name", () => {
  expect(sentenceFor({ ...OFFLINE, hostLabel: UNNAMED_HOST_LABEL })).toBe(
    "The computer is offline. This image loads when it's back online.",
  );
});

it.each<[string, Partial<HostReachability>]>([
  ["is reachable", { status: "reachable", unavailability: null }],
  ["is starting", { status: "host-starting", unavailability: null }],
  ["only took too long to start", { basis: "starting-deadline" }],
  ["isn't one of the account's", { hostKind: "unknown" }],
  ["is the one the app runs on", { hostKind: "local" }],
])("says nothing while the computer %s", (_name, reading) => {
  expect(sentenceFor({ ...OFFLINE, ...reading })).toBeNull();
});
