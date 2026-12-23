import { focusManager, QueryClientProvider } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  BotChannel,
  ConnectorBotKey,
} from "@traycer/protocol/environment/connector-bot-settings";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  BOT,
  signIn,
  signOut,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  BotConnectorSettingsClientContext,
  type BotConnectorSettingsClient,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import { useBotChannelsQuery } from "@/hooks/bot-connectors/use-bot-channels-query";
import { createAppQueryClient } from "@/lib/query-client";
import { RunnerHostContext } from "@/providers/runner-host-context";

const NOT_CONNECTED: BotChannel = {
  provider: "telegram",
  state: "not_connected",
};
const CONNECTED: BotChannel = {
  provider: "telegram",
  state: "connected",
  installKey: "install-1",
  enabled: false,
  handle: "project_status_bot",
};
const OTHER_BOT: ConnectorBotKey = { ...BOT, botChatId: "chat-2" };

class ChannelsClient implements BotConnectorSettingsClient {
  reads = 0;
  channels: BotChannel[] = [NOT_CONNECTED];
  private readonly identity: BotConnectorSignIn = {
    identity: "user-1",
    session: 1,
    credential: 1,
  };

  signIn(): BotConnectorSignIn {
    return this.identity;
  }

  subscribe(): () => void {
    return () => undefined;
  }

  send(
    request: BotConnectorSettingsRequest,
  ): Promise<BotConnectorSettingsResult> {
    if (request.op !== "channels.list")
      return Promise.resolve({ kind: "not_found" });
    this.reads += 1;
    return Promise.resolve({
      kind: "ok",
      answer: { op: "channels.list", channels: this.channels },
    });
  }
}

let queryClient: QueryClient;
let client: ChannelsClient;
let runnerHost: MockRunnerHost;

beforeEach(() => {
  vi.useFakeTimers();
  queryClient = createAppQueryClient();
  client = new ChannelsClient();
  runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.test/sign-in",
    authnBaseUrl: "https://auth.traycer.test",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: false,
    traycerCli: null,
  });
  signIn("user-1");
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  signOut();
  focusManager.setFocused(undefined);
  vi.useRealTimers();
});

interface Claim {
  readonly bot: ConnectorBotKey;
  readonly telegramPressed: boolean;
}

function mountHook(initial: Claim) {
  const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      <RunnerHostContext.Provider value={runnerHost}>
        <BotConnectorSettingsClientContext value={client}>
          {props.children}
        </BotConnectorSettingsClientContext>
      </RunnerHostContext.Provider>
    </QueryClientProvider>
  );
  return renderHook(
    (claim: Claim) => useBotChannelsQuery(claim.bot, claim.telegramPressed),
    { wrapper, initialProps: initial },
  );
}

/** Lets reads answer and timers up to `elapsed` milliseconds later run. */
async function advance(elapsed: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(elapsed);
  });
}

function resume(screenLocked: boolean): void {
  act(() => {
    runnerHost.emitSystemResumed({ backgroundedForMs: 1_000, screenLocked });
  });
}

describe("useBotChannelsQuery while Telegram is not connected", () => {
  it("polls every three seconds in the background until Telegram reads connected", async () => {
    focusManager.setFocused(false);
    const { result } = mountHook({ bot: BOT, telegramPressed: true });
    await advance(0);
    expect(client.reads).toBe(1);

    await advance(2_999);
    expect(client.reads).toBe(1);
    await advance(1);
    expect(client.reads).toBe(2);

    client.channels = [CONNECTED];
    await advance(3_000);
    // The answer is published on a zero-delay timer, due a millisecond later.
    await advance(1);
    expect(client.reads).toBe(3);
    expect(result.current.data).toEqual([CONNECTED]);
    await advance(30_000);
    expect(client.reads).toBe(3);
  });

  it("reads again when the window gets focus without a visibility change", async () => {
    mountHook({ bot: BOT, telegramPressed: false });
    await advance(0);
    expect(client.reads).toBe(1);

    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await advance(0);

    expect(client.reads).toBe(2);
  });

  it("reads again on an unlocked resume and stops listening when unmounted", async () => {
    const { unmount } = mountHook({ bot: BOT, telegramPressed: false });
    await advance(0);
    expect(client.reads).toBe(1);

    resume(false);
    await advance(0);
    expect(client.reads).toBe(2);

    resume(true);
    await advance(0);
    expect(client.reads).toBe(2);

    unmount();
    resume(false);
    await advance(0);
    expect(client.reads).toBe(2);
  });

  it("reads once more when the claim expires", async () => {
    const { rerender } = mountHook({ bot: BOT, telegramPressed: true });
    await advance(0);
    expect(client.reads).toBe(1);

    rerender({ bot: BOT, telegramPressed: false });
    await advance(0);
    expect(client.reads).toBe(2);

    await advance(30_000);
    expect(client.reads).toBe(2);
  });

  it("does not treat a change of bot as the previous bot's claim expiring", async () => {
    const { rerender } = mountHook({ bot: OTHER_BOT, telegramPressed: false });
    await advance(0);
    rerender({ bot: BOT, telegramPressed: true });
    await advance(0);
    expect(client.reads).toBe(2);

    // The other bot's answer is cached and stale, so showing it reads it once.
    rerender({ bot: OTHER_BOT, telegramPressed: false });
    await advance(0);

    expect(client.reads).toBe(3);
  });
});
