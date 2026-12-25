import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectorAppLink } from "@traycer/protocol/environment/connector-app-links";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import {
  createServer,
  opsOf,
  signIn,
  signOut,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { ConnectorAppLinkHost } from "@/components/connector-app-link-host";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { createAppQueryClient } from "@/lib/query-client";
import { RunnerHostContext } from "@/providers/runner-host-context";

const settings = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ openSettings: settings.open }),
}));

const FIRST = "ticket_0123456789-abcdef";
const SECOND = "ticket_fedcba9876-543210";
const TITLE = "Connect @my_triage_bot";

beforeEach(() => {
  signIn("user-1");
  settings.open.mockReset();
});

afterEach(() => {
  cleanup();
  signOut();
  vi.restoreAllMocks();
});

function mountHost() {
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
  const view = render(
    <QueryClientProvider client={createAppQueryClient()}>
      <RunnerHostContext value={runnerHost}>
        <BotConnectorSettingsClientContext value={server.client}>
          <ConnectorAppLinkHost />
        </BotConnectorSettingsClientContext>
      </RunnerHostContext>
    </QueryClientProvider>,
  );
  const hand = (link: ConnectorAppLink) =>
    act(() => {
      for (const listener of listeners) listener(link);
    });
  const ticketsRead = () =>
    opsOf(server, "telegram.ticket").map((read) => read.ticket);
  return { view, listeners, hand, ticketsRead };
}

describe("ConnectorAppLinkHost", () => {
  it("opens the dialog for a ticket, moves to another and closes", async () => {
    const user = userEvent.setup();
    const { hand, ticketsRead } = mountHost();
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

  it("opens Settings at Connectors for the Settings link", () => {
    const { hand } = mountHost();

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

  it("stops listening when it goes away", () => {
    const { view, listeners } = mountHost();
    expect(listeners.size).toBe(1);

    view.unmount();

    expect(listeners.size).toBe(0);
  });
});
