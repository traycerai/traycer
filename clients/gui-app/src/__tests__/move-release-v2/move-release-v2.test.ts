import { describe, expect, it } from "vitest";
import { frozenOnePlanMovePlanSchema } from "./frozen-schema";
import { buildMoveReview } from "./frozen-model";
import { releasePlan } from "./move-plan.fixture";

describe("desktop v2.0.0 move review compatibility", () => {
  it("parses new plans without a new row kind and renders the CLI and cleared-key labels", () => {
    const parsed = frozenOnePlanMovePlanSchema.parse(releasePlan);
    expect(parsed).not.toHaveProperty("choosableRowIds");
    expect(parsed.rows.map((row) => row.settingKind)).toEqual([
      "cli",
      "provider_env",
      "cli",
    ]);

    const review = buildMoveReview({
      plan: parsed,
      hostName: "Workstation",
      sourceLabel: "Local",
      destination: { kind: "personal" },
    });
    const stay = review.sections.find((section) => section.kind === "stay");
    if (stay?.kind !== "stay") throw new Error("expected stay section");
    expect(stay.groups.map((group) => group.title)).toEqual([
      "Claude Code CLI · /opt/claude/bin/claude",
      "Codex CLI · PATH",
      "1 provider variable",
    ]);
    expect(stay.groups[2]?.names).toEqual([
      { name: "Claude Code · ANTHROPIC_API_KEY · Unset", detail: null },
    ]);
  });
});
