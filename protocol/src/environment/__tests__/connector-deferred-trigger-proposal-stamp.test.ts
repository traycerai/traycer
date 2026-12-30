import { describe, expect, it } from "vitest";
import {
  triggerProposalInputSchema,
  triggerProposalRuleSchema,
} from "@traycer/protocol/environment/connector-bindings";
import {
  deferredTriggerProposalStampSchema,
  triggerProposalStampSchema,
} from "@traycer/protocol/persistence/epic/connector-proposal";

const WAITING = {
  catalogueId: "sentry",
  scopeKey: "project:checkout-web",
  eventKind: "issue.created",
  filters: { levels: ["fatal"] },
  reason: "Find fatal checkout errors.",
  state: "waiting",
};

const { state: _state, reason: _reason, ...rule } = WAITING;

describe("deferredTriggerProposalStampSchema", () => {
  it.each(["waiting", "disconnected", "unavailable", "dismissed"])(
    "round-trips a %s stamp",
    (state) => {
      const stamp = { ...WAITING, state };
      expect(deferredTriggerProposalStampSchema.parse(stamp)).toEqual(stamp);
    },
  );

  it.each([
    { state: "approved" },
    { state: undefined },
    { scopeLabel: "checkout-web" },
    { installSnapshot: { state: "disconnected" } },
    { dismissed: false },
    { instruction: "Label it." },
    { userId: "user-1" },
  ])("refuses a stamp changed by %j", (change) => {
    expect(
      deferredTriggerProposalStampSchema.safeParse({ ...WAITING, ...change })
        .success,
    ).toBe(false);
  });

  it("is not a normal trigger stamp", () => {
    expect(triggerProposalStampSchema.safeParse(WAITING).success).toBe(false);
  });

  it.each([
    { catalogueId: "c".repeat(129) },
    { scopeKey: ":x" },
    { scopeKey: "project:" },
    { eventKind: "issue\ncreated" },
    { filters: { levels: { a: 1 } } },
  ])("judges the rule as the normal proposal does: %j", (patch) => {
    const candidate = { ...WAITING, ...patch };
    expect(
      deferredTriggerProposalStampSchema.safeParse(candidate).success,
    ).toBe(triggerProposalRuleSchema.safeParse({ ...rule, ...patch }).success);
  });

  it.each(["", "   ", "r".repeat(301), "one\ntwo", "  keep me  "])(
    "judges the reason %j as the normal proposal input does",
    (reason) => {
      const stamp = deferredTriggerProposalStampSchema.safeParse({
        ...WAITING,
        reason,
      });
      const input = triggerProposalInputSchema.safeParse({
        ...rule,
        scopeLabel: "checkout-web",
        reason,
      });
      expect(stamp.success).toBe(input.success);
      expect(stamp.success ? stamp.data.reason : null).toBe(
        input.success ? input.data.reason : null,
      );
    },
  );

  it("keeps filter keys, numeric strings and array order as written", () => {
    const filters = { zeta: ["b", "a", "B"], alpha: "007", Alpha: "7", n: 7 };
    const parsed = deferredTriggerProposalStampSchema.parse({
      ...WAITING,
      filters,
    });
    expect(JSON.stringify(parsed.filters)).toBe(JSON.stringify(filters));
  });
});
