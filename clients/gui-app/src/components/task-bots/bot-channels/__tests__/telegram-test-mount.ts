import type { QueryClient } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { createElement } from "react";
import { vi } from "vitest";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { Server } from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { TelegramTree } from "@/components/task-bots/bot-channels/__tests__/telegram-test-harness";
import { createAppQueryClient } from "@/lib/query-client";

export interface TelegramOptions {
  /** Telegram's own app here; "unknown" is a read that never answers. */
  readonly installed: boolean | "unknown";
  readonly canEdit: boolean;
  readonly removalsOnly: boolean;
}

export const DESKTOP_EDITOR: TelegramOptions = {
  installed: false,
  canEdit: true,
  removalsOnly: false,
};

export interface TelegramMounted {
  readonly queryClient: QueryClient;
  readonly runnerHost: MockRunnerHost;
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
  render(
    createElement(TelegramTree, {
      queryClient,
      server,
      runnerHost,
      canEdit: options.canEdit,
      removalsOnly: options.removalsOnly,
    }),
  );
  return { queryClient, runnerHost };
}
