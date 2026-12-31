import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setMobileApp } from "@/lib/mobile-app";
import userEvent from "@testing-library/user-event";
import { HostDoctorIssueCard } from "@/components/settings/panels/host-doctor-issue-card";
import type { HostDoctorIssue } from "@traycer-clients/shared/platform/runner-host";

const issue: HostDoctorIssue = {
  code: "missing-tool",
  severity: "warning",
  title: "Missing tool",
  message: "A required tool could not be found.",
  fixAction: null,
  terminalCommand: "brew install ripgrep",
  details: null,
};

function renderCard() {
  return render(
    <HostDoctorIssueCard
      issue={issue}
      expanded={false}
      recurrenceLocked={false}
      fixPendingCode={null}
      foregroundRun={false}
      onFix={vi.fn()}
      onToggle={vi.fn()}
    />,
  );
}

describe("<HostDoctorIssueCard /> command", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    setMobileApp(false);
  });

  it.each([true, false])(
    "copies the displayed command once (mobile app %s)",
    async (mobile) => {
      setMobileApp(mobile);
      const user = userEvent.setup();
      const write = vi
        .spyOn(navigator.clipboard, "writeText")
        .mockResolvedValue(undefined);
      renderCard();
      await user.click(screen.getByRole("button", { name: "Copy command" }));
      expect(write).toHaveBeenCalledExactlyOnceWith(issue.terminalCommand);
    },
  );
});

// "Update service" (`service-refresh`) - the `host service refresh` doctor
// fix. Same card, a different issue shape.
const serviceRefreshIssue: HostDoctorIssue = {
  code: "HOST_SERVICE_DEFINITION_STALE",
  severity: "warning",
  title: "Host service definition is out of date",
  message: "The registered service predates the current launcher.",
  fixAction: "service-refresh",
  terminalCommand: "traycer host service refresh",
  details: null,
};

describe("<HostDoctorIssueCard /> service-refresh", () => {
  afterEach(() => {
    cleanup();
  });

  it('shows the "Update service" fix button', () => {
    render(
      <HostDoctorIssueCard
        issue={serviceRefreshIssue}
        expanded={false}
        recurrenceLocked={false}
        fixPendingCode={null}
        foregroundRun={false}
        onFix={vi.fn()}
        onToggle={vi.fn()}
      />,
    );
    const button = screen.getByRole("button", { name: "Update service" });
    expect(button.textContent).toBe("Update service");
  });

  it("shows the terminal command as secondary text once expanded", () => {
    render(
      <HostDoctorIssueCard
        issue={serviceRefreshIssue}
        expanded
        recurrenceLocked={false}
        fixPendingCode={null}
        foregroundRun={false}
        onFix={vi.fn()}
        onToggle={vi.fn()}
      />,
    );
    const command = screen.getByTestId("host-doctor-issue-terminal-command");
    expect(command.textContent).toBe("traycer host service refresh");
  });
});
