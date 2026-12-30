import { describe, it, expect, afterEach, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { withRouter } from "@/__tests__/connector-router";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import {
  resetSettingsOpenIntentForTests,
  useSettingsOpenIntentStore,
} from "@/stores/tabs/settings-open-intent-store";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";
import { setSystemModalsAvailable } from "@/stores/tabs/system-tab-modal-bridge";
import { HostUnsupported } from "../empty-states/host-unsupported";

vi.mock("@/components/settings/host-scope/use-settings-host-entry", () => ({
  useHostEntryResolution: (hostId: string) => ({
    outcome: hostId === "removed" ? { kind: "abandon", hostId } : null,
  }),
}));

describe("HostUnsupported", () => {
  afterEach(() => {
    cleanup();
    setSystemModalsAvailable(false);
    useSettingsSectionStore.getState().setSection(null);
    useSettingsHostScopeStore.getState().reset();
    resetSettingsOpenIntentForTests();
  });

  it.each(["removed", "loading"])(
    "opens Hosts without a computer or tab when the computer is %s",
    (hostId) => {
      setSystemModalsAvailable(true);
      render(<HostUnsupported hostId={hostId} reason="git unavailable" />, {
        wrapper: withRouter({ Wrapper: ({ children }) => children }),
      });
      fireEvent.click(
        screen.getByRole("button", { name: "Update Traycer Host" }),
      );
      expect(useSettingsSectionStore.getState().section).toBe("host");
      expect(useSettingsOpenIntentStore.getState().intent).toBeNull();
      expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
    },
  );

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
