import { describe, expect, it } from "vitest";
import { hostEffectiveTelemetrySchema } from "@traycer/protocol/host/environment/effective-settings-contracts";
import {
  frozenOnePlanMovePlanSchema,
  frozenV2TelemetrySchema,
} from "./frozen-schema";
import { buildMoveReview } from "./frozen-model";
import {
  personalLocalReleasePlan,
  releaseCloudPlan,
  releasePlan,
  teamReleasePlan,
} from "./move-plan.fixture";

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

  it("shows the manual Team connector and variable conflict as replaced, with the cleared key in stays", () => {
    const plan = frozenOnePlanMovePlanSchema.parse(teamReleasePlan);
    const review = buildMoveReview({
      plan,
      hostName: "Workstation",
      sourceLabel: "Team",
      destination: { kind: "personal" },
    });
    const replaced = review.sections.find(
      (section) => section.kind === "replaced",
    );
    if (replaced?.kind !== "replaced")
      throw new Error("expected replaced section");
    expect(replaced.rows).toContainEqual(
      expect.objectContaining({
        label: "Claude Code · manual-team-mcp",
        before: "On",
        after: "Not in Personal",
      }),
    );
    expect(replaced.rows).toContainEqual(
      expect.objectContaining({
        label: "SHARED",
        before: "team-value",
        after: "personal-value",
      }),
    );
    const stay = review.sections.find((section) => section.kind === "stay");
    if (stay?.kind !== "stay") throw new Error("expected stay section");
    expect(stay.groups.flatMap((group) => group.names)).toContainEqual({
      name: "Claude Code · ANTHROPIC_API_KEY · Unset",
      detail: null,
    });
  });

  it("keeps cloud operations and hash when the released parser drops native connector telemetry", () => {
    const telemetry = {
      detectedVersions: {},
      accountLabels: {},
      probedAt: null,
      unmanagedHarnessIds: ["amp"],
      nativeMcpServers: { codex: { "local-mcp": true } },
    };
    const legacy = frozenV2TelemetrySchema.parse(telemetry);
    expect(legacy).not.toHaveProperty("unmanagedHarnessIds");
    expect(legacy).not.toHaveProperty("nativeMcpServers");
    const current = hostEffectiveTelemetrySchema.parse(telemetry);
    expect(current).toEqual(telemetry);
    const expected = releaseCloudPlan(current);
    const relayed = releaseCloudPlan(legacy);
    expect(relayed.operations).toEqual(expected.operations);
    expect(relayed.planHash).toBe(expected.planHash);
  });

  it("renders only the native retained connector in the released Personal→Local keep review", () => {
    const plan = frozenOnePlanMovePlanSchema.parse(personalLocalReleasePlan);
    expect(
      plan.rows
        .filter((row) => row.category === "depart")
        .map((row) => row.key),
    ).toEqual(
      expect.arrayContaining([
        "conn:shared-departs",
        "xconn:codex::depart-local",
        "mprov:opencode::cloud-key",
      ]),
    );
    const review = buildMoveReview({
      plan,
      hostName: "Workstation",
      sourceLabel: "Personal",
      destination: { kind: "local" },
    });
    expect(review.sections.map((section) => section.kind)).toEqual(["keep"]);
    const keep = review.sections[0];
    if (keep.kind !== "keep") throw new Error("expected keep review section");
    expect(keep.groups.flatMap((group) => group.names)).toEqual([
      { name: "native-local", detail: null },
    ]);
  });
});
