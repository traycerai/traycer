import { describe, expect, it } from "vitest";
import { distinctMachineNames } from "@/lib/host/distinct-machine-names";

function namesOf(
  hosts: ReadonlyArray<readonly [hostId: string, label: string]>,
): ReadonlyArray<string | undefined> {
  const names = distinctMachineNames(
    hosts.map(([hostId, label]) => ({ hostId, label })),
  );
  return hosts.map(([hostId]) => names.get(hostId));
}

describe("distinctMachineNames", () => {
  it("shortens a name no other host shares, and keeps two that would shorten alike whole", () => {
    expect(
      namesOf([
        ["host-1", "build.eu.example.internal"],
        ["host-2", "api.eu.example.internal"],
        ["host-3", "api.us.example.internal"],
      ]),
    ).toEqual(["build", "api.eu.example.internal", "api.us.example.internal"]);
  });

  it("tells hosts with one name apart by the end of their ids", () => {
    expect(
      namesOf([
        ["host-aaaa", "Laptop"],
        ["host-bbbb", "Laptop"],
      ]),
    ).toEqual(["Laptop · aaaa", "Laptop · bbbb"]);
  });

  it("takes more of the id where the usual ending is shared", () => {
    expect(
      namesOf([
        ["host-1-same", "Laptop"],
        ["host-2-same", "Laptop"],
      ]),
    ).toEqual(["Laptop · 1-same", "Laptop · 2-same"]);
  });

  it("clears a name a person gave that reads like another host's with its ending", () => {
    const names = namesOf([
      ["host-aaaa", "Laptop"],
      ["host-bbbb", "Laptop"],
      ["host-cccc", "Laptop · aaaa"],
    ]);
    expect(new Set(names).size).toBe(3);
  });
});
