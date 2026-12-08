import "../../../../__tests__/test-browser-apis";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrowserSettingsSection } from "@/components/settings/browser-settings-section";
import { HostRuntimeTestProvider } from "@/lib/host/__tests__/host-runtime-test-provider";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { useSettingsStore } from "@/stores/settings/settings-store";

/**
 * Settings ▸ Browser on Traycer cloud with no computer serving: the saved
 * website sessions row offers a computer instead of claiming the host is
 * out of date. The real selection authority and host runtime run; only the
 * desktop bridge is faked.
 */

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => ({ browserView: {} }),
}));

vi.mock("@/lib/browser-view/use-browser-save-logins", () => ({
  useBrowserSaveLogins: () => ({
    enabled: true,
    pending: false,
    setEnabled: () => Promise.resolve(null),
  }),
}));

describe("<BrowserSettingsSection /> on Traycer cloud with no computer", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    useSettingsStore.setState({ browserDevOrigins: [] });
  });

  it("offers one Connect a computer for saved website sessions, and never the host-update text", async () => {
    vi.useFakeTimers();
    mountTestSelectionAuthority({ hosts: [] });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <HostRuntimeTestProvider>
          <BrowserSettingsSection agentOpenedTabsRow={null} />
        </HostRuntimeTestProvider>
      </QueryClientProvider>,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });

    const state = screen.getByTestId("saved-website-sessions-computer-needed");
    expect(state.textContent).toBe("Connect a computer");
    expect(screen.getAllByText("Connect a computer")).toHaveLength(1);
    expect(screen.queryByText(/Update the connected Traycer host/)).toBeNull();
    expect(screen.queryByText("Loading…")).toBeNull();
  });
});
