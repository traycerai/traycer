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
  it.each(["before", "after", "after with a stale first poll"])(
    "waits for a mount refresh resolved %s the native answer",
    async (when) => {
      const client = createAppQueryClient();
      const refresh = Promise.withResolvers<BrowserSavedLoginSitesResponse>();
      const dialog = Promise.withResolvers<boolean>();
      forgetLogins.mockReturnValueOnce(dialog.promise);
      readSites
        .mockResolvedValueOnce(cached)
        .mockReturnValueOnce(refresh.promise)
        .mockResolvedValueOnce(when === "after" ? failed : previous)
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
      if (when !== "before") {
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

  it("keeps a timed-out removal retryable after a failed read and ignores the previous finish on retry", async () => {
    const client = createAppQueryClient();
    client.setDefaultOptions({ queries: { retry: false } });
    const working: BrowserSavedLoginSitesResponse = {
      kind: "sealed",
      removal: { state: "working", attemptId: "previous" },
    };
    readSites.mockResolvedValue(working);
    forgetLogins.mockResolvedValue(true);
    mount(client);
    await tick(25);
    await tick(16_000);
    const remove = () =>
      fireEvent.click(screen.getByRole("button", { name: "Remove all…" }));
    readSites.mockRejectedValueOnce(new Error("Read failed"));
    remove();
    await tick(25);
    expect(forgetLogins).not.toHaveBeenCalled();
    expect(
      screen.getByText(/Couldn’t read saved website sessions/),
    ).not.toBeNull();

    const held = Promise.withResolvers<BrowserSavedLoginSitesResponse>();
    readSites
      .mockResolvedValueOnce(working)
      .mockReturnValueOnce(held.promise)
      .mockResolvedValue(failed);
    remove();
    await tick(25);
    expect(forgetLogins).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByText(/Couldn’t read saved website sessions/),
    ).toBeNull();
    held.resolve(previous);
    await tick(25);
    expect(screen.getByText("Removing…")).not.toBeNull();
    await tick(600);
    expect(screen.getByText(/Some saved login data couldn’t/)).not.toBeNull();
    client.clear();
  });
  const views = ["locked", "manager", "sheet", "status"] as const;
  type View = (typeof views)[number];
  const listed: BrowserSavedLoginSitesResponse = {
    kind: "sites",
    sites: [{ domain: "example.org", lastSeen: 10, contributedByHostId: null }],
    removal: previous.removal,
  };
  function reply(view: View): BrowserSavedLoginSitesResponse {
    if (view === "locked") return previous;
    if (view === "status") return failed;
    return listed;
  }
  function press(name: string | RegExp) {
    fireEvent.click(screen.getByRole("button", { name }));
  }
  const transitions = views.flatMap((from) =>
    views
      .filter((to) => to !== from)
      .flatMap((to) => [
        { from, to, outcome: "rejected" },
        { from, to, outcome: "sent" },
      ]),
  );
  it.each(transitions)(
    "retains a $outcome removal from $from to $to while confirming",
    async ({ from, to, outcome }) => {
      const client = createAppQueryClient();
      client.setDefaultOptions({ queries: { retry: false } });
      readSites.mockResolvedValue(reply(from));
      mount(client);
      await tick(25);
      if (from === "sheet" || from === "manager") press(/^Manage all/);
      if (from === "manager") {
        // A failed read leaves a retry on the list even after the sheet closes.
        readSites.mockRejectedValueOnce(new Error("Read failed"));
        press("Remove all…");
        await tick(25);
        press("Done");
        await tick(25);
        expect(
          screen.getByText(/Couldn’t read saved website sessions/),
        ).not.toBeNull();
      }
      const dialog = Promise.withResolvers<boolean>();
      forgetLogins.mockReturnValueOnce(dialog.promise);
      press("Remove all…");
      await tick(25);
      expect(forgetLogins).toHaveBeenCalledTimes(1);
      if (from === "sheet" && to === "manager") press("Done");
      readSites.mockResolvedValue(reply(to));
      await act(async () => {
        await client.refetchQueries();
      });
      await tick(25);
      if (to === "sheet") press(/^Manage all/);
      if (to === "locked") expect(screen.getByText("Locked")).not.toBeNull();
      if (to === "status")
        expect(screen.getByText("Removal incomplete")).not.toBeNull();
      if (to === "manager")
        expect(
          screen.getByRole("button", { name: /^Manage all/ }),
        ).not.toBeNull();
      const notice = "Not removed on every computer. Try again.";
      if (outcome === "rejected") {
        dialog.reject(new Error("Partial send"));
        await tick(25);
        expect(screen.getByText(notice)).not.toBeNull();
      } else {
        dialog.resolve(true);
        await tick(25);
        const reads = readSites.mock.calls.length;
        await tick(600);
        expect(readSites.mock.calls.length).toBeGreaterThan(reads);
        readSites.mockResolvedValue({
          kind: "sealed",
          removal: { state: "finished", attemptId: "done" },
        });
        await tick(1100);
        expect(screen.getByText("Locked")).not.toBeNull();
      }
      forgetLogins.mockResolvedValueOnce(false);
      press("Remove all…");
      await tick(25);
      expect(forgetLogins).toHaveBeenCalledTimes(2);
      expect(screen.queryByText(notice)).toBeNull();
      client.clear();
    },
  );

  it.each(["locked", "empty"])(
    "shows a partial send after a timed-out removal becomes %s during the read",
    async (view) => {
      const client = createAppQueryClient();
      readSites.mockResolvedValue({
        kind: "sealed",
        removal: { state: "working", attemptId: "previous" },
      });
      const dialog = Promise.withResolvers<boolean>();
      forgetLogins.mockReturnValueOnce(dialog.promise);
      mount(client);
      await tick(25);
      await tick(16_000);
      expect(screen.getByText(/Couldn’t confirm removal/)).not.toBeNull();
      readSites.mockResolvedValue(
        view === "locked"
          ? previous
          : { kind: "sites", sites: [], removal: previous.removal },
      );
      press("Remove all…");
      await tick(25);
      expect(
        screen.getByText(view === "locked" ? "Locked" : "0 sites"),
      ).not.toBeNull();
      dialog.reject(new Error("Partial send"));
      await tick(25);
      expect(
        screen.getByText("Not removed on every computer. Try again."),
      ).not.toBeNull();
      forgetLogins.mockResolvedValueOnce(false);
      press("Remove all…");
      await tick(25);
      expect(forgetLogins).toHaveBeenCalledTimes(2);
      client.clear();
    },
  );
});
