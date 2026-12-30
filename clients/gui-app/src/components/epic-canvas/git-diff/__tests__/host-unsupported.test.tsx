import { describe, it, expect, afterEach } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { withRouter } from "@/__tests__/connector-router";
import { HostUnsupported } from "../empty-states/host-unsupported";

describe("HostUnsupported", () => {
  afterEach(() => {
    cleanup();
  });

  it("shows the reason without an update action when there is no host", () => {
    render(<HostUnsupported hostId={null} reason="git not found in PATH" />, {
      wrapper: withRouter({ Wrapper: ({ children }) => children }),
    });
    expect(screen.getByText("Git panel unavailable")).toBeDefined();
    expect(screen.getByText("git not found in PATH")).toBeDefined();
    expect(screen.queryByText("Update Traycer Host")).toBeNull();
  });

  it("renders with various reason strings", () => {
    const reasons = [
      "git not found in PATH",
      "host too old (no git.* methods)",
      "repo exceeds 5M files (refused mode)",
      "git unavailable",
    ];

    reasons.forEach((reason) => {
      const { unmount } = render(
        <HostUnsupported hostId="test-host" reason={reason} />,
        {
          wrapper: withRouter({ Wrapper: ({ children }) => children }),
        },
      );
      expect(screen.getByText(reason)).toBeDefined();
      unmount();
    });
  });
});
