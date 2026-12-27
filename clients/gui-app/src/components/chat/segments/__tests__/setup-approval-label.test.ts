import { describe, expect, it } from "vitest";
import { setupApprovalLabel } from "../setup-approval-label";

describe("setupApprovalLabel", () => {
  it("uses Jira in the standing setup label for Atlassian", () => {
    expect(setupApprovalLabel("atlassian")).toBe(
      "Allow this bot to set up future Jira alerts",
    );
  });
});
