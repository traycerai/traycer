import { describe, expect, it } from "vitest";
import {
  parseSelectionAttachResult,
  parseSelectionChange,
} from "../selection-authority-contract";

const CHANGE = {
  preferredHostId: null,
  targetHostId: null,
  effectiveHostId: "host-1",
  previousEffectiveHostId: null,
  servingPeer: { kind: "computer", hostId: "host-1" },
  noPeerPresentation: null,
  cause: "failover",
};

const ATTACH = {
  ok: true,
  incarnationId: "inc-1",
  snapshot: {
    contractVersion: 1,
    revision: 3,
    preferredHostId: null,
    targetHostId: null,
    effectiveHostId: "host-1",
    servingPeer: { kind: "computer", hostId: "host-1" },
    noPeerPresentation: null,
    leases: [],
  },
};

function attachedAwaitedHostIds(awaitedHostIds: unknown): readonly string[] {
  const parsed = parseSelectionAttachResult({
    ...ATTACH,
    snapshot: { ...ATTACH.snapshot, awaitedHostIds },
  });
  if (parsed === null || !parsed.ok) throw new Error("attach result dropped");
  return parsed.snapshot.awaitedHostIds;
}

describe("awaitedHostIds at the selection contract's raw boundary", () => {
  it("only accepts a boolean speculative-return marker", () => {
    expect(
      parseSelectionChange(CHANGE)?.awaitingReturnReadiness,
    ).toBeUndefined();
    expect(
      parseSelectionChange({ ...CHANGE, awaitingReturnReadiness: true })
        ?.awaitingReturnReadiness,
    ).toBe(true);
    expect(
      parseSelectionChange({ ...CHANGE, awaitingReturnReadiness: "true" })
        ?.awaitingReturnReadiness,
    ).toBeUndefined();
  });
  it("accepts the empty-window return marker only on a recovery", () => {
    expect(parseSelectionChange(CHANGE)?.returnedToLeftHost).toBeUndefined();
    expect(
      parseSelectionChange({
        ...CHANGE,
        cause: "recovery",
        returnedToLeftHost: true,
      })?.returnedToLeftHost,
    ).toBe(true);
    expect(
      parseSelectionChange({
        ...CHANGE,
        cause: "recovery",
        returnedToLeftHost: "true",
      })?.returnedToLeftHost,
    ).toBeUndefined();
    expect(
      parseSelectionChange({ ...CHANGE, returnedToLeftHost: true })
        ?.returnedToLeftHost,
    ).toBeUndefined();
  });
  it("reads a change from an authority that predates the field as an empty list", () => {
    expect(parseSelectionChange(CHANGE)?.awaitedHostIds).toEqual([]);
  });

  it("keeps only the strings of a change's list", () => {
    expect(
      parseSelectionChange({
        ...CHANGE,
        awaitedHostIds: ["host-2", 7, null, "host-3", { id: "host-4" }],
      })?.awaitedHostIds,
    ).toEqual(["host-2", "host-3"]);
  });

  it("reads a change whose list is not an array as empty", () => {
    expect(
      parseSelectionChange({ ...CHANGE, awaitedHostIds: "host-2" })
        ?.awaitedHostIds,
    ).toEqual([]);
  });

  it("reads an attach snapshot from an authority that predates the field as an empty list", () => {
    const parsed = parseSelectionAttachResult(ATTACH);
    if (parsed === null || !parsed.ok) throw new Error("attach result dropped");
    expect(parsed.snapshot.awaitedHostIds).toEqual([]);
  });

  it("keeps only the strings of an attach snapshot's list", () => {
    expect(attachedAwaitedHostIds(["host-2", 7, "host-3", null])).toEqual([
      "host-2",
      "host-3",
    ]);
  });
});
