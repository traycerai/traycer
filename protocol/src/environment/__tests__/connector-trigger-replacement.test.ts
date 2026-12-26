import { describe, expect, it } from "vitest";
import { eventsAfterReplacing } from "../connector-trigger-replacement";

const HIGH = { urgencies: ["high"] };
const LOW = { urgencies: ["low"] };

function rule(
  provider: "pagerduty" | "sentry",
  parameters: Record<string, string[]>,
  ...kinds: string[]
) {
  return { provider, triggers: kinds.map((kind) => ({ kind, parameters })) };
}

describe("the events of a trigger another one takes the place of", () => {
  it("are the asked one and the others, all with PagerDuty's new filters", () => {
    expect(
      eventsAfterReplacing(
        rule("pagerduty", LOW, "resolved", "triggered", "escalated"),
        rule("pagerduty", HIGH, "triggered"),
      ),
    ).toEqual(
      rule("pagerduty", HIGH, "triggered", "resolved", "escalated").triggers,
    );
  });

  it("keep their own filters in a service that has them for each event", () => {
    expect(
      eventsAfterReplacing(
        rule("sentry", LOW, "resolved", "created"),
        rule("sentry", HIGH, "created"),
      ),
    ).toEqual([
      { kind: "created", parameters: HIGH },
      { kind: "resolved", parameters: LOW },
    ]);
  });

  it("are the asked one alone where the old trigger never had it", () => {
    expect(
      eventsAfterReplacing(
        rule("pagerduty", LOW, "escalated"),
        rule("pagerduty", HIGH, "triggered"),
      ),
    ).toEqual(rule("pagerduty", HIGH, "triggered").triggers);
  });
});
