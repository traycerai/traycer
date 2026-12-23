import "../../../../__tests__/test-browser-apis";
import type { ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrowserSettingsSection } from "@/components/settings/browser-settings-section";
import { useSettingsStore } from "@/stores/settings/settings-store";

/**
 * Settings ▸ Browser rendered with NO `<HostRuntimeProvider>` above it, which
 * is how the General panel is reached before a host is bound.
 *
 * Its own file, and with the host hooks left REAL: the saved-logins list runs
 * `useHostClient()`, which throws rather than answering null when no runtime is
 * bound, and mocking it away is exactly what would hide that. Only the desktop
 * bridge is faked here, so the group has every other reason to render.
 */

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => ({ browserView: {} }),
}));

vi.mock("@/lib/browser-view/use-browser-save-logins", () => ({
  useBrowserSaveLogins: () => ({
    enabled: true,
    pending: false,
    setEnabled: () => undefined,
  }),
}));

function agentOpenedTabsStub(): ReactNode {
  return <div data-testid="agent-opened-tabs-stub">Agent-opened tabs stub</div>;
}

describe("<BrowserSettingsSection /> without a host runtime", () => {
  afterEach(() => {
    cleanup();
    useSettingsStore.setState({ browserDevOrigins: [] });
  });

  it("renders the panel instead of throwing, and leaves the website-session group out", () => {
    useSettingsStore.setState({ browserDevOrigins: ["http://localhost:5173"] });
    render(
      <BrowserSettingsSection agentOpenedTabsRow={agentOpenedTabsStub()} />,
    );

    expect(screen.getByTestId("settings-browser-agents")).not.toBeNull();
    expect(screen.getByText("Detected development sites")).not.toBeNull();
    expect(screen.getByTestId("agent-opened-tabs-stub")).not.toBeNull();
    expect(screen.queryByText("Website sessions")).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
  });
});
