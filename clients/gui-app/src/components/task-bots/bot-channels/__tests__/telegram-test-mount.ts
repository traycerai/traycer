import type { QueryClient } from "@tanstack/react-query";
import { act, render, type RenderResult } from "@testing-library/react";
import { createElement, type ReactElement } from "react";
import { vi } from "vitest";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { TelegramChannelResponse } from "@traycer/protocol/environment/connector-telegram";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  BOT,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { TelegramTree } from "@/components/task-bots/bot-channels/__tests__/telegram-test-harness";
import { createAppQueryClient } from "@/lib/query-client";

export interface TelegramOptions {
  /** Telegram's own app here; "unknown" is a read that never answers. */
  readonly installed: boolean | "unknown";
  readonly canEdit: boolean;
  readonly locked: boolean;
  readonly removalsOnly: boolean;
}

export const DESKTOP_EDITOR: TelegramOptions = {
  installed: false,
  canEdit: true,
  locked: false,
  removalsOnly: false,
};

export interface TelegramMounted {
  readonly queryClient: QueryClient;
  readonly runnerHost: MockRunnerHost;
  /** The same editor, showing another bot. */
  readonly show: (bot: ConnectorBotKey) => void;
}

// The phone app's tests reach Testing Library through here: that project does
// not depend on it.
export { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";

/** The row for `bot` on a runner host of the caller's. */
function telegramTree(
  server: Server,
  runnerHost: IRunnerHost,
  queryClient: QueryClient,
  options: TelegramOptions,
): (bot: ConnectorBotKey) => ReactElement {
  return (bot) =>
    createElement(TelegramTree, {
      queryClient,
      server,
      runnerHost,
      bot,
      canEdit: options.canEdit,
      locked: options.locked,
      removalsOnly: options.removalsOnly,
    });
}

/** Mounts the row on the phone's or another real runner host. */
export function renderTelegramOn(
  server: Server,
  runnerHost: IRunnerHost,
): { readonly queryClient: QueryClient; readonly view: RenderResult } {
  const queryClient = createAppQueryClient();
  const tree = telegramTree(server, runnerHost, queryClient, DESKTOP_EDITOR);
  return { queryClient, view: render(tree(BOT)) };
}

export function mountTelegram(
  server: Server,
  options: TelegramOptions,
): TelegramMounted {
  const queryClient = createAppQueryClient();
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.test/sign-in",
    authnBaseUrl: "https://auth.traycer.test",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: false,
    traycerCli: null,
  });
  const { installed } = options;
  vi.spyOn(runnerHost, "getRegisteredUrlSchemes").mockImplementation(() => {
    if (installed === "unknown") return new Promise(() => undefined);
    return Promise.resolve(installed ? ["tg"] : []);
  });
  const tree = telegramTree(server, runnerHost, queryClient, options);
  const view = render(tree(BOT));
  return { queryClient, runnerHost, show: (bot) => view.rerender(tree(bot)) };
}

/** The server says `next` from here on, and the window reads it. */
export async function answerWith(
  view: TelegramMounted,
  server: Server,
  next: TelegramChannelResponse,
): Promise<void> {
  server.state.telegram = next;
  await act(async () => {
    await view.queryClient.invalidateQueries({
      queryKey: ["bot-connector-settings", "telegram"],
    });
  });
}
