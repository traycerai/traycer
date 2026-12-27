import { describe, expect, it } from "vitest";
import { attemptStatus } from "../connector-attempt-status";
import type { ReturnView } from "../connector-return-broker";

function waiting(
  catalogueId: string | null,
  second: boolean,
  approvedPlace: string | null,
): ReturnView {
  return {
    state: { kind: "waiting", copied: false },
    catalogueId,
    second,
    approvedPlace,
  } as ReturnView;
}

describe("browser return wait status", () => {
  it.each(["slack", "github", "sentry", "linear", "custom"] as const)(
    "uses one waiting line and waiting tone for %s",
    (catalogueId) => {
      expect(
        attemptStatus(
          waiting(catalogueId, false, null),
          "waiting",
          catalogueId,
          `Waiting for ${catalogueId}`,
        ),
      ).toEqual({
        tone: "waiting",
        line: "Finish connecting in your browser",
      });
    },
  );

  it("keeps second approval context after the shared browser instruction, except Linear", () => {
    expect(
      attemptStatus(
        waiting("sentry", true, "Acme"),
        "waiting",
        "Sentry",
        "Waiting for Sentry",
      ).line,
    ).toBe(
      "Finish connecting in your browser · One more approval in your browser · Acme",
    );
    expect(
      attemptStatus(
        waiting("linear", true, "Acme"),
        "waiting",
        "Linear",
        "Waiting for Linear",
      ).line,
    ).toBe("Finish connecting in your browser");
  });
});
