import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectorAppLink } from "@traycer/protocol/environment/connector-app-links";
import type { TelegramTicketResponse } from "@traycer/protocol/environment/connector-telegram";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import {
  BOT,
  createServer,
  opsOf,
  signIn,
  signOut,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { ConnectorAppLinkHost } from "@/components/connector-app-link-host";
import { SettingsOpenContext } from "@/components/settings/environment/__tests__/settings-presence-stand-in";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { createAppQueryClient } from "@/lib/query-client";
import { RunnerHostContext } from "@/providers/runner-host-context";

const settings = vi.hoisted(() => ({ open: vi.fn(), close: vi.fn() }));
const newTask = vi.hoisted(() => ({ start: vi.fn() }));
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ openSettings: settings.open }),
}));
vi.mock("@/lib/settings-navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/settings-navigation")>()),
  closeSystemOverlay: settings.close,
}));
vi.mock(
  "@/hooks/settings/use-settings-presence",
  () =>
    import("@/components/settings/environment/__tests__/settings-presence-stand-in"),
);
vi.mock(
  "@/components/task-bots/new-conversation-actions",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/task-bots/new-conversation-actions")
    >()),
    startNewTask: newTask.start,
  }),
);

const FIRST = "ticket_0123456789-abcdef";
const SECOND = "ticket_fedcba9876-543210";
const TITLE = "Connect @my_triage_bot";
const OFFER: TelegramTicketResponse = {
  username: "my_triage_bot",
  choices: [{ bot: BOT, botName: "Triage Bot", taskName: "" }],
  chosen: BOT,
};

beforeEach(() => {
  signIn("user-1");
  settings.open.mockReset();
  settings.close.mockReset();
  newTask.start.mockReset();
});

afterEach(() => {
  cleanup();
  signOut();
  vi.restoreAllMocks();
});

function mountHost(settingsOpen: boolean | "behind") {
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.test/sign-in",
    authnBaseUrl: "https://auth.traycer.test",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: false,
    traycerCli: null,
  });
  const listeners = new Set<(link: ConnectorAppLink) => void>();
  const linkSource: IRunnerHost = runnerHost;
  vi.spyOn(linkSource, "onConnectorAppLink").mockImplementation((handler) => {
    listeners.add(handler);
    return { dispose: () => void listeners.delete(handler) };
  });
  const server = createServer({});
  const queryClient = createAppQueryClient();
  let currentSettingsOpen = settingsOpen;
  const tree = () => (
    <SettingsOpenContext value={currentSettingsOpen}>
      <QueryClientProvider client={queryClient}>
        <RunnerHostContext value={runnerHost}>
          <BotConnectorSettingsClientContext value={server.client}>
            <ConnectorAppLinkHost />
          </BotConnectorSettingsClientContext>
        </RunnerHostContext>
      </QueryClientProvider>
    </SettingsOpenContext>
  );
  const view = render(tree());
  const setSettingsOpen = (next: boolean | "behind"): void => {
    currentSettingsOpen = next;
    act(() => view.rerender(tree()));
  };
  const hand = (link: ConnectorAppLink) =>
    act(() => {
      for (const listener of listeners) listener(link);
    });
  const ticketsRead = () =>
    opsOf(server, "telegram.ticket").map((read) => read.ticket);
  return {
    view,
    server,
    runnerHost,
    queryClient,
    listeners,
    hand,
    setSettingsOpen,
    ticketsRead,
  };
}

describe("ConnectorAppLinkHost", () => {
  it("opens the dialog for a ticket, moves to another and closes", async () => {
    const user = userEvent.setup();
    const { hand, ticketsRead } = mountHost(false);
    expect(screen.queryByRole("dialog")).toBeNull();

    hand({ kind: "telegram-ticket", ticket: FIRST });
    await screen.findByRole("dialog", { name: TITLE });
    hand({ kind: "telegram-ticket", ticket: SECOND });
    await screen.findByRole("dialog", { name: TITLE });

    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(ticketsRead()).toEqual([FIRST, SECOND]);

    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps the newer ticket's dialog open and opens no link when the first attach resolves late", async () => {
    const user = userEvent.setup();
    const gate = Promise.withResolvers<void>();
    const { server, runnerHost, queryClient, hand } = mountHost(false);
    server.state.telegramTicket = OFFER;
    server.state.telegramWriteGate = gate.promise;

    hand({ kind: "telegram-ticket", ticket: FIRST });
    await screen.findByRole("dialog", { name: TITLE });
    await user.click(screen.getByRole("button", { name: "Connect" }));
    await waitFor(() =>
      expect(opsOf(server, "telegram.attach")).toHaveLength(1),
    );

    server.state.telegramTicket = { ...OFFER, username: "second_bot" };
    server.state.telegramWriteGate = null;
    hand({ kind: "telegram-ticket", ticket: SECOND });
    await screen.findByRole("dialog", { name: "Connect @second_bot" });

    await act(async () => {
      gate.resolve();
      await gate.promise;
    });
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));

    expect(runnerHost.openedExternalLinks).toEqual([]);
    expect(
      screen.getByRole("dialog", { name: "Connect @second_bot" }),
    ).not.toBeNull();
  });

  it("opens Settings at Connectors for the Settings link", () => {
    const { hand } = mountHost(false);

    hand({ kind: "telegram-settings" });

    expect(settings.open).toHaveBeenCalledTimes(1);
    expect(settings.open).toHaveBeenCalledWith({
      section: "mcp-servers",
      resetToGeneral: false,
      tab: null,
      draft: null,
      hostId: null,
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it.each([
    ["Acme HQ", "Add yourself to Discord, in Acme HQ."],
    [null, "Add yourself to Discord."],
  ])("opens a Discord new-bot wish for server %s", (server, text) => {
    const { hand } = mountHost(false);

    hand({ kind: "discord-new-bot", server });

    expect(newTask.start).toHaveBeenCalledExactlyOnceWith({
      replace: false,
      text,
    });
  });

  it("keeps the latest Discord link until Settings closes and drops it on unmount", () => {
    const { hand, setSettingsOpen } = mountHost(true);

    hand({ kind: "discord-new-bot", server: "Earlier server" });
    setSettingsOpen("behind");
    hand({ kind: "discord-new-bot", server: "Acme HQ" });

    expect(settings.close).not.toHaveBeenCalled();
    expect(newTask.start).not.toHaveBeenCalled();

    setSettingsOpen(false);

    expect(newTask.start).toHaveBeenCalledExactlyOnceWith({
      replace: false,
      text: "Add yourself to Discord, in Acme HQ.",
    });

    expect(newTask.start).toHaveBeenCalledTimes(1);
  });

  it("drops a held Discord link when its host unmounts", () => {
    const { hand, setSettingsOpen, view } = mountHost(false);

    setSettingsOpen(true);
    hand({ kind: "discord-new-bot", server: "Pending server" });

    expect(newTask.start).not.toHaveBeenCalled();

    view.unmount();
    const fresh = mountHost(false);

    expect(newTask.start).not.toHaveBeenCalled();

    fresh.view.unmount();
  });

  it("stops listening when it goes away", () => {
    const { view, listeners } = mountHost(false);
    expect(listeners.size).toBe(1);

    view.unmount();

    expect(listeners.size).toBe(0);
  });
});
