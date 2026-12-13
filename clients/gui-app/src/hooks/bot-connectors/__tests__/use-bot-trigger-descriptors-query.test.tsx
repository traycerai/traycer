import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ConnectorTriggerDescriptor } from "@traycer/protocol/environment/connector-trigger-descriptors";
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
  botConnectorReadsOf,
  refreshBotConnectorReads,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  BotTriggerDescriptorsRouteContext,
  useBotTriggerDescriptorsQuery,
} from "@/hooks/bot-connectors/use-bot-trigger-descriptors-query";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";

const DESCRIPTORS: ConnectorTriggerDescriptor[] = [
  {
    provider: "slack",
    bindingSchema: {
      triggers: [
        {
          kind: "mention",
          label: "Mention",
          sender: "human",
          requiresExistingConversation: false,
          addressesBot: true,
          parameters: [],
        },
      ],
      scopeKinds: ["channel"],
    },
    installs: [{ installKey: "T1", accountDisplayName: null }],
  },
  {
    provider: "github",
    bindingSchema: {
      triggers: [],
      scopeKinds: ["repository"],
    },
    installs: [],
  },
];

let queryClient: QueryClient;

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: {
      queries: { queryKeyHashFn: hashAppQueryKey, retryDelay: 0 },
    },
  });
  signIn("user-1");
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  signOut();
});

/** The hook under the fake server's client, as the section's harness mounts it. */
function mountHook(server: Server, routeServed: boolean | null) {
  const wrapper = (props: { readonly children: ReactNode }): ReactNode => {
    const tree = (
      <BotConnectorSettingsClientContext value={server.client}>
        {props.children}
      </BotConnectorSettingsClientContext>
    );
    return (
      <QueryClientProvider client={queryClient}>
        {routeServed === null ? (
          tree
        ) : (
          <BotTriggerDescriptorsRouteContext value={routeServed}>
            {tree}
          </BotTriggerDescriptorsRouteContext>
        )}
      </QueryClientProvider>
    );
  };
  return renderHook(() => useBotTriggerDescriptorsQuery(BOT, true), {
    wrapper,
  });
}

describe("useBotTriggerDescriptorsQuery", () => {
  it("reads nothing while the route is not served", async () => {
    const server = createServer({ descriptors: DESCRIPTORS });

    const { result } = mountHook(server, null);

    await waitFor(() => {
      expect(queryClient.isFetching()).toBe(0);
    });
    expect(result.current.fetchStatus).toBe("idle");
    expect(result.current.status).toBe("pending");
    expect(opsOf(server, "descriptors.list")).toEqual([]);
  });

  it("reads the bot's descriptors once the route is served, and again when the bot's reads are refreshed", async () => {
    const server = createServer({ descriptors: DESCRIPTORS });

    const { result } = mountHook(server, true);

    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });
    expect(result.current.data).toEqual({ providers: DESCRIPTORS });
    expect(opsOf(server, "descriptors.list")).toEqual([
      { op: "descriptors.list", bot: BOT },
    ]);
    const scope = { client: server.client, signIn: server.client.signIn() };
    await act(async () => {
      await refreshBotConnectorReads(
        queryClient,
        botConnectorReadsOf(scope, BOT),
      );
    });
    expect(opsOf(server, "descriptors.list")).toHaveLength(2);
  });

  it("ends in error, not in success with nothing listed, when the read fails", async () => {
    const server = createServer({
      descriptors: DESCRIPTORS,
      descriptorsFailure: { kind: "unavailable" },
    });

    const { result } = mountHook(server, true);

    await waitFor(() => {
      expect(result.current.isError).toBe(true);
    });
    expect(result.current.isSuccess).toBe(false);
    expect(result.current.data).toBeUndefined();
  });
});
