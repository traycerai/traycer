import type { ReactNode } from "react";
import {
  QueryClient,
  QueryClientProvider,
  type UseMutationResult,
} from "@tanstack/react-query";
import {
  act,
  cleanup,
  renderHook,
  waitFor,
  type RenderHookResult,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ConnectorBotKey,
  ConnectedBotChannel,
} from "@traycer/protocol/environment/connector-bot-settings";
import {
  BOT,
  createServer,
  opsOf,
  signIn,
  signOut,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import {
  useBotChannelUpdateMutation,
  type BotChannelUpdate,
} from "@/hooks/bot-connectors/use-bot-channel-update-mutation";
import type { BotChannelsRead } from "@/hooks/bot-connectors/use-bot-channels-query";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import { botConnectorQueryKeys } from "@/lib/query-keys";

const BOT_B: ConnectorBotKey = { ...BOT, botChatId: "chat-2" };
const CONNECT = {
  provider: "slack",
  installKey: "T1",
  enabled: true,
  handle: "triage-bot",
} as const;

interface HookProps {
  readonly bot: ConnectorBotKey;
  readonly connectPicture: () => Promise<void>;
}

let queryClient: QueryClient;

function mountHook(
  server: Server,
  connectPicture: () => Promise<void>,
): RenderHookResult<
  UseMutationResult<ConnectedBotChannel, Error, BotChannelUpdate>,
  HookProps
> {
  const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      <BotConnectorSettingsClientContext value={server.client}>
        {props.children}
      </BotConnectorSettingsClientContext>
    </QueryClientProvider>
  );
  return renderHook<
    UseMutationResult<ConnectedBotChannel, Error, BotChannelUpdate>,
    HookProps
  >(
    (props: HookProps) =>
      useBotChannelUpdateMutation(props.bot, props.connectPicture),
    { wrapper, initialProps: { bot: BOT, connectPicture } },
  );
}

/** The sign-in the client answers for now, which a press is drawn under. */
function clientSignIn(server: Server): { identity: string; session: number } {
  const live = server.client.signIn();
  if (live === null) throw new Error("nobody is signed in");
  return live;
}

function channelsOf(
  server: Server,
  signInOf: { identity: string; session: number },
  bot: ConnectorBotKey,
): unknown {
  return queryClient.getQueryData<BotChannelsRead>(
    botConnectorQueryKeys.channels(
      { client: server.client, signIn: signInOf },
      bot,
    ),
  )?.channels;
}

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { queryKeyHashFn: hashAppQueryKey } },
  });
  signIn("user-1");
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  signOut();
});

describe("a Connect pressed on a mounted mutation", () => {
  it("checks the channel again after the picture upload", async () => {
    const server = createServer({});
    const key = botConnectorQueryKeys.channels(
      { client: server.client, signIn: clientSignIn(server) },
      BOT,
    );
    const read = { channels: server.state.channels, mayChange: true };
    queryClient.setQueryData<BotChannelsRead>(key, read);
    const hook = mountHook(server, () => {
      queryClient.setQueryData<BotChannelsRead>(key, {
        ...read,
        failed: ["slack"],
      });
      return Promise.resolve();
    });
    await act(async () => {
      await expect(
        hook.result.current.mutateAsync(CONNECT),
      ).rejects.toMatchObject({ failure: { kind: "unavailable" } });
    });
    expect(opsOf(server, "channels.update")).toEqual([]);
  });

  it("runs wholly for the bot it was pressed for, though the same hook is drawn for another bot before it answers", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createServer({ channelUpdateGate: gate.promise });
    const pictureA = vi.fn<() => Promise<void>>(() => Promise.resolve());
    const pictureB = vi.fn<() => Promise<void>>(() => Promise.resolve());
    const hook = mountHook(server, pictureA);
    const pressed = clientSignIn(server);

    act(() => {
      hook.result.current.mutate(CONNECT);
    });
    await waitFor(() => {
      expect(opsOf(server, "channels.update")).toHaveLength(1);
    });
    hook.rerender({ bot: BOT_B, connectPicture: pictureB });
    gate.resolve();
    await waitFor(() => {
      expect(queryClient.isMutating()).toBe(0);
    });

    expect(opsOf(server, "channels.update")).toEqual([
      {
        op: "channels.update",
        write: { ...BOT, ...CONNECT },
      },
    ]);
    expect(channelsOf(server, pressed, BOT)).toMatchObject([
      { state: "connected", enabled: true, handle: "triage-bot" },
    ]);
    expect(channelsOf(server, pressed, BOT_B)).toBeUndefined();
    expect(pictureA).toHaveBeenCalledTimes(1);
    expect(pictureB).not.toHaveBeenCalled();
  });

  it("puts its answer under the session it was pressed in when the same person signs in again before it answers", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createServer({ channelUpdateGate: gate.promise });
    const hook = mountHook(server, () => Promise.resolve());
    const pressed = clientSignIn(server);

    act(() => {
      hook.result.current.mutate(CONNECT);
    });
    await waitFor(() => {
      expect(opsOf(server, "channels.update")).toHaveLength(1);
    });
    signOut();
    signIn("user-1");
    const later = clientSignIn(server);
    expect(later.session).not.toBe(pressed.session);
    gate.resolve();
    await waitFor(() => {
      expect(queryClient.isMutating()).toBe(0);
    });

    expect(channelsOf(server, pressed, BOT)).toMatchObject([
      { state: "connected", enabled: true },
    ]);
    expect(channelsOf(server, later, BOT)).toBeUndefined();
  });
});
