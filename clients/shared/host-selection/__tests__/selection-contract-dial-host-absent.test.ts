import { describe, expect, it } from "vitest";
import { parseSelectionEvidenceReport } from "@traycer-clients/shared/host-selection/selection-authority-contract";

function dialReport(fields: Record<string, unknown>): unknown {
  return {
    kind: "dial",
    hostId: "host-1",
    attemptId: "attempt-1",
    transportKind: "remote-relay",
    at: 1_000,
    ...fields,
  };
}

/**
 * `absentParkId` names the parked relay connection a refusal came from. A
 * window on an older build never sends it, and a malformed one must not turn
 * an ordinary report into the claim that the relay holds no leg for the host.
 */
describe("the dial report's absentParkId qualifier at the raw boundary", () => {
  it("keeps absentParkId on a confirmed refusal", () => {
    expect(
      parseSelectionEvidenceReport(
        dialReport({ outcome: "confirmed-refusal", absentParkId: "park-1" }),
      ),
    ).toMatchObject({ outcome: "confirmed-refusal", absentParkId: "park-1" });
  });

  it("reads a confirmed refusal without it as an ordinary refusal", () => {
    expect(
      parseSelectionEvidenceReport(
        dialReport({ outcome: "confirmed-refusal" }),
      ),
    ).toMatchObject({ outcome: "confirmed-refusal", absentParkId: null });
  });

  it.each([
    ["an empty string", ""],
    ["a non-string", 7],
  ])(
    "reads %s on a confirmed refusal as an ordinary refusal",
    (_name, absentParkId) => {
      expect(
        parseSelectionEvidenceReport(
          dialReport({ outcome: "confirmed-refusal", absentParkId }),
        ),
      ).toMatchObject({ outcome: "confirmed-refusal", absentParkId: null });
    },
  );

  it("drops absentParkId from an outcome that is not a refusal", () => {
    expect(
      parseSelectionEvidenceReport(
        dialReport({ outcome: "timeout", absentParkId: "park-1" }),
      ),
    ).toMatchObject({ outcome: "timeout", absentParkId: null });
  });
});

describe("the host-absence-ended report at the raw boundary", () => {
  const ended = {
    kind: "host-absence-ended",
    hostId: "host-1",
    parkId: "park-1",
    transportKind: "remote-relay",
    at: 1_000,
  };

  it("parses a well-formed report", () => {
    expect(parseSelectionEvidenceReport(ended)).toEqual(ended);
  });

  it.each([
    ["no host id", { hostId: undefined }],
    ["no time", { at: "now" }],
    ["no park id", { parkId: undefined }],
    ["an empty park id", { parkId: "" }],
  ])("drops a report with %s", (_name, override) => {
    expect(parseSelectionEvidenceReport({ ...ended, ...override })).toBeNull();
  });

  it("reads an unknown transport as unknown", () => {
    expect(
      parseSelectionEvidenceReport({
        ...ended,
        transportKind: "carrier-pigeon",
      }),
    ).toMatchObject({ kind: "host-absence-ended", transportKind: "unknown" });
  });
});

it("preserves a failure before relay open without weakening a host absence answer", () => {
  const fields = { outcome: "confirmed-refusal", beforeRelayOpen: true };
  expect(parseSelectionEvidenceReport(dialReport(fields))).toMatchObject(
    fields,
  );
  expect(
    parseSelectionEvidenceReport(
      dialReport({ ...fields, absentParkId: "park-1" }),
    ),
  ).not.toHaveProperty("beforeRelayOpen");
});
