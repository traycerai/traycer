import "../../../../__tests__/test-browser-apis";
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import type { BrowserSavedLoginSitesResponse } from "@traycer/protocol/host/browser/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrowserSettingsSection } from "@/components/settings/browser-settings-section";
import { createAppQueryClient } from "@/lib/query-client";

const { readSites, forgetLogins } = vi.hoisted(() => ({
  readSites: vi.fn<() => Promise<BrowserSavedLoginSitesResponse>>(),
  forgetLogins: vi.fn<() => Promise<boolean>>(),
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => ({ browserView: { forgetLogins } }),
}));
vi.mock("@/lib/host", () => ({
  useHostBinding: () => ({}),
  useHostClient: () => ({
    getActiveHostId: () => "host-1",
    getRequestContextUserId: () => "user-a",
    requestWithSignal: readSites,
  }),
}));
vi.mock("@/lib/browser-view/use-browser-save-logins", () => ({
  useBrowserSaveLogins: () => ({
    enabled: true,
    pending: false,
    setEnabled: () => Promise.resolve(null),
  }),
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostSupportsMethod: () => true,
}));
vi.mock("@/hooks/host/use-reactive-local-host-id", () => ({
  useReactiveLocalHostId: () => null,
}));
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => null,
}));
vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => "host-1",
}));

const cached: BrowserSavedLoginSitesResponse = {
  kind: "sealed",
  removal: null,
};
const previous: BrowserSavedLoginSitesResponse = {
  kind: "sealed",
  removal: { state: "finished", attemptId: "previous" },
};
const failed: BrowserSavedLoginSitesResponse = {
  kind: "sealed",
  removal: { state: "incomplete", attemptId: "new" },
};
const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

function mount(client: QueryClient) {
  return render(
    <QueryClientProvider client={client}>
      <BrowserSettingsSection agentOpenedTabsRow={<div />} />
    </QueryClientProvider>,
  );
}

describe("Remove all with the saved-sites query", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    readSites.mockReset();
    forgetLogins.mockReset();
  });
  it.each(["before", "after"])(
    "waits for a mount refresh resolved %s the native answer",
    async (when) => {
      const client = createAppQueryClient();
      const refresh = Promise.withResolvers<BrowserSavedLoginSitesResponse>();
      const dialog = Promise.withResolvers<boolean>();
      forgetLogins.mockReturnValueOnce(dialog.promise);
      readSites
        .mockResolvedValueOnce(cached)
        .mockReturnValueOnce(refresh.promise)
        .mockResolvedValueOnce(when === "before" ? previous : failed)
        .mockResolvedValue(failed);
      const first = mount(client);
      await tick(25);
      expect(screen.getByText("Locked")).not.toBeNull();
      first.unmount();
      mount(client);
      expect(readSites).toHaveBeenCalledTimes(2);
      fireEvent.click(screen.getByRole("button", { name: "Remove all…" }));
      if (when === "before") {
        refresh.resolve(previous);
        await tick(25);
      }
      dialog.resolve(true);
      await tick(25);
      if (when === "after") {
        expect(forgetLogins).not.toHaveBeenCalled();
        refresh.resolve(previous);
        await tick(25);
      }
      expect(forgetLogins).toHaveBeenCalledTimes(1);
      expect(readSites).toHaveBeenCalledTimes(3);
      expect(screen.queryByText("Locked")).toBeNull();
      await tick(16_000);
      expect(screen.getByText(/Some saved login data couldn’t/)).not.toBeNull();
      client.clear();
    },
  );

  it("does not open a dialog on a computer left during a pending read", async () => {
    const client = createAppQueryClient();
    const held = Promise.withResolvers<BrowserSavedLoginSitesResponse>();
    readSites.mockResolvedValueOnce(cached).mockReturnValueOnce(held.promise);
    const view = mount(client);
    await tick(25);
    fireEvent.click(screen.getByRole("button", { name: "Remove all…" }));
    expect(readSites).toHaveBeenCalledTimes(2);
    view.unmount();
    held.resolve(previous);
    await tick(25);
    expect(forgetLogins).not.toHaveBeenCalled();
    client.clear();
  });
  it("accepts a new finished attempt on the first read after a retry", async () => {
    const client = createAppQueryClient();
    forgetLogins.mockResolvedValueOnce(true);
    readSites
      .mockResolvedValueOnce(failed)
      .mockResolvedValueOnce(failed)
      .mockResolvedValue({
        kind: "sealed",
        removal: { state: "finished", attemptId: "retry" },
      });
    mount(client);
    await tick(25);
    expect(screen.getByText(/Some saved login data couldn’t/)).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Remove all…" }));
    await tick(25);
    expect(screen.getByText("Locked")).not.toBeNull();
    await tick(16_000);
    expect(readSites).toHaveBeenCalledTimes(3);
    client.clear();
  });

  it.each(["stale", "working"])(
    "keeps a failed baseline unconfirmed until work is observed (%s)",
    async (next) => {
      const client = createAppQueryClient();
      client.setDefaultOptions({ queries: { retry: false } });
      forgetLogins.mockResolvedValue(true);
      readSites
        .mockResolvedValueOnce(cached)
        .mockRejectedValueOnce(new Error("Read failed"))
        .mockResolvedValue(previous);
      mount(client);
      await tick(25);
      fireEvent.click(screen.getByRole("button", { name: "Remove all…" }));
      await tick(25);
      expect(forgetLogins).toHaveBeenCalledTimes(1);
      expect(screen.getByText("Removing…")).not.toBeNull();
      if (next === "working") {
        readSites
          .mockResolvedValueOnce({
            kind: "sealed",
            removal: { state: "working", attemptId: "new" },
          })
          .mockResolvedValue(failed);
        await tick(600);
        await tick(1100);
        expect(
          screen.getByText(/Some saved login data couldn’t/),
        ).not.toBeNull();
      } else {
        await tick(16_000);
        expect(screen.getByText(/Couldn’t confirm removal/)).not.toBeNull();
      }
      client.clear();
    },
  );
});
