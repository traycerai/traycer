import { describe, expect, it } from "vitest";
import type { SandboxHandoffPhase } from "@traycer/protocol/host/sandbox-handoff";
import { refusal } from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import {
  sandboxHandoffNeedsOtherParty,
  sandboxHandoffQuoteLines,
  sandboxHandoffRefusalLine,
  sandboxHandoffReopenLine,
  sandboxHandoffStage,
  type SandboxHandoffParties,
  type SandboxHandoffStage,
} from "@/lib/sandboxes/sandbox-handoff-copy";

const GIVE: SandboxHandoffParties = {
  kind: "give",
  sandboxName: "build-box",
  from: "you",
  to: "Acme",
};

describe("sandboxHandoffStage", () => {
  it.each<readonly [SandboxHandoffPhase, SandboxHandoffStage]>([
    ["planned", "awaiting-approval"],
    ["accepted", "moving"],
    ["source-held", "moving"],
    ["source-stopped", "moving"],
    ["source-revoked", "moving"],
    ["source-settled", "moving"],
    ["destination-reserved", "moving"],
    ["destination-ready", "moving"],
    ["published", "moving"],
    ["completed", "done"],
    ["rolling-back", "rolled-back"],
    ["rolled-back", "rolled-back"],
    ["fenced", "held"],
  ])("reads %s as %s", (phase, stage) => {
    expect(sandboxHandoffStage(phase)).toBe(stage);
  });
});

describe("sandboxHandoffNeedsOtherParty", () => {
  it.each(["seat-required", "not-authorized", "not-original-owner"])(
    "is true for a handoff_refused with reason %s",
    (reason) => {
      expect(
        sandboxHandoffNeedsOtherParty({
          ...refusal(403, "handoff_refused"),
          reason,
        }),
      ).toBe(true);
    },
  );

  it.each([
    {
      name: "a handoff_refused with another reason",
      failure: { ...refusal(403, "handoff_refused"), reason: "not-owner" },
    },
    {
      name: "a handoff_refused with no reason",
      failure: refusal(403, "handoff_refused"),
    },
    {
      name: "a seat reason under another code",
      failure: { ...refusal(403, "handoff_conflict"), reason: "seat-required" },
    },
    {
      name: "an unauthorized answer",
      failure: { kind: "unauthorized" } as const,
    },
    {
      name: "a network error",
      failure: { kind: "network-error", detail: "down" } as const,
    },
  ])("is false for $name", ({ failure }) => {
    expect(sandboxHandoffNeedsOtherParty(failure)).toBe(false);
  });
});

describe("sandboxHandoffQuoteLines", () => {
  it("names the receiver's new use and the giver's kept copy as separate lines", () => {
    const [receiver, giver] = sandboxHandoffQuoteLines(GIVE, {
      sourceRetainedMcPerHour: 2,
      destinationStartAwakeMcPerHour: 120,
      destinationCeilingAwakeMcPerHour: 120,
      retentionDays: 7,
    });
    expect(receiver).toBe("New use, paid by Acme: $0.12 an hour while awake.");
    expect(giver).toBe(
      "Private copy left behind, paid by you: under $0.01 an hour for 7 days.",
    );
  });

  it("shows a start-to-ceiling range only when the ceiling is higher", () => {
    const grows = sandboxHandoffQuoteLines(GIVE, {
      sourceRetainedMcPerHour: 2,
      destinationStartAwakeMcPerHour: 140,
      destinationCeilingAwakeMcPerHour: 1440,
      retentionDays: 30,
    });
    expect(grows[0]).toBe(
      "New use, paid by Acme: $0.14–$1.44 an hour while awake.",
    );
    expect(grows[1]).toContain("for 30 days");
  });
});

describe("sandboxHandoffRefusalLine for handoff_unavailable", () => {
  it("says approvals could not be checked on a 503, unlike the 404 that means not served", () => {
    const unavailable404 = sandboxHandoffRefusalLine(
      refusal(404, "handoff_unavailable"),
    );
    const unavailable503 = sandboxHandoffRefusalLine(
      refusal(503, "handoff_unavailable"),
    );
    expect(unavailable404).toBe(
      "Giving and returning sandboxes isn't available yet.",
    );
    expect(unavailable503).toBe(
      "Couldn't check approvals right now. Try again in a moment.",
    );
  });
});

describe("sandboxHandoffRefusalLine for a move that has ended or is mid-step", () => {
  it("says a missing move has ended or isn't the person's to accept", () => {
    expect(sandboxHandoffRefusalLine(refusal(404, "handoff_not_found"))).toBe(
      "That move has ended, or it isn't yours to accept.",
    );
  });

  it("asks for a retry on a conflict instead of a restart", () => {
    expect(sandboxHandoffRefusalLine(refusal(409, "handoff_conflict"))).toBe(
      "The move is finishing a step. Try again in a moment.",
    );
  });

  it.each(["handoff_stale_revision", "handoff_binding_mismatch"])(
    "keeps the changed-in-the-meantime line for %s",
    (code) => {
      expect(sandboxHandoffRefusalLine(refusal(409, code))).toBe(
        "The sandbox changed in the meantime. Start again.",
      );
    },
  );
});

describe("sandboxHandoffReopenLine", () => {
  it("sends the sandbox back to the receiver of the return and names whose workspace stays behind", () => {
    expect(
      sandboxHandoffReopenLine({
        kind: "return",
        sandboxName: "build-box",
        from: "Acme",
        to: "you",
      }),
    ).toBe(
      "build-box goes back to you, who gets their own private copy back. Nothing from Acme's workspace goes with it.",
    );
  });
});
