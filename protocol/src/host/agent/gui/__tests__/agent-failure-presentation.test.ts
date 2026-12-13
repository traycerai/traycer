import { describe, expect, it } from "vitest";
import {
  agentFailurePresentation,
  presentationForUntypedCode,
} from "@traycer/protocol/host/agent/gui/agent-failure-presentation";

describe("presentationForUntypedCode", () => {
  it.each(["CLAUDE_RUNTIME_DISPOSED", "HOST_SHUTDOWN"])(
    "presents %s as an interruption headlined Session ended",
    (code) => {
      expect(presentationForUntypedCode(code)).toEqual({
        presentation: "interrupted",
        headline: "Session ended",
      });
    },
  );

  it("presents the team-host codes as interruptions with their own headlines", () => {
    expect(presentationForUntypedCode("TEAM_MEMBER_REMOVED")).toEqual({
      presentation: "interrupted",
      headline: "Member left the team",
    });
    expect(presentationForUntypedCode("TEAM_HOST_RECONNECTING")).toEqual({
      presentation: "interrupted",
      headline: "Waiting for the team's host",
    });
  });

  it("presents an unanswered predecessor fence as an interruption", () => {
    expect(
      presentationForUntypedCode("CLAUDE_PREVIOUS_SESSION_STOPPING"),
    ).toEqual({
      presentation: "interrupted",
      headline: "Previous session still stopping",
    });
  });

  it("presents a turn refused while the previous account's session exits as an interruption", () => {
    expect(
      presentationForUntypedCode("PROFILE_PREVIOUS_SESSION_STOPPING"),
    ).toEqual({
      presentation: "interrupted",
      headline: "Previous session still stopping",
    });
  });

  it("returns null with no code, which keeps the red row", () => {
    expect(presentationForUntypedCode(null)).toBeNull();
  });

  it("returns null for a code the client cannot vouch for", () => {
    expect(presentationForUntypedCode("SOME_OTHER_HOST_CODE")).toBeNull();
    // Matched exactly: neither a different case nor a substring is the code.
    expect(presentationForUntypedCode("claude_runtime_disposed")).toBeNull();
    expect(
      presentationForUntypedCode("CLAUDE_RUNTIME_DISPOSED_LATER"),
    ).toBeNull();
  });

  it("leaves a row with no typed reason red on the typed path", () => {
    // The untyped code table is the ONLY way an untyped row turns calm.
    expect(agentFailurePresentation(null)).toBe("error");
  });
});
