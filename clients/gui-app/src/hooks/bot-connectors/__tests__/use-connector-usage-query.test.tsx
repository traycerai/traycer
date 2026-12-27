import { emptyConnectorUsage } from "@/__tests__/empty-connector-usage";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ConnectorUsageResponse } from "@traycer/protocol/environment/connector-bindings";
import type {
  BotConnectorSettingsClient,
  BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { refreshConnectorUsage } from "@/hooks/bot-connectors/bot-connector-settings-read";
import { useConnectorUsageQuery } from "@/hooks/bot-connectors/use-connector-usage-query";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import {
  signIn,
  signOut,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";

const ENVIRONMENT_ID = "env_01J0000000000000000000000A";
const FIRST_USAGE: ConnectorUsageResponse = {
  environmentId: ENVIRONMENT_ID,
  installs: [
    {
      provider: "sentry",
      installKey: "sentry-install",
      ownershipGeneration: "00000000-0000-4000-8000-000000000001",
      complete: true,
      total: 1,
      bots: [
        {
          taskId: "task-usage",
          botOwnerKey: "owner-usage",
          botChatId: "chat-usage",
          title: "Deployment bot",
        },
      ],
    },
  ],
};

interface Deferred {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
}

function deferred(): Deferred {
  let resolve = (): void => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

class UsageClient implements BotConnectorSettingsClient {
  readonly requests: string[] = [];
  private identity: BotConnectorSignIn | null = {
    identity: "user-1",
    session: 1,
    credential: 1,
  };
  private readonly listeners = new Set<() => void>();
  gate: Deferred | null = null;
  taskAccess = true;

  setSignIn(value: BotConnectorSignIn | null): void {
    this.identity = value;
    this.listeners.forEach((listener) => listener());
  }

  signIn(): BotConnectorSignIn | null {
    return this.identity;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async send(
    request: BotConnectorSettingsRequest,
    origin: BotConnectorSignIn,
  ): Promise<BotConnectorSettingsResult> {
    if (request.op !== "usage.list") return { kind: "not_found" };
    if (request.part === "github")
      return emptyConnectorUsage(request.environmentId);
    this.requests.push(request.environmentId);
    const taskAccessAtRequest = this.taskAccess;
    const gate = this.gate;
    if (gate !== null) await gate.promise;
    const live = this.identity;
    if (
      live === null ||
      live.identity !== origin.identity ||
      live.session !== origin.session ||
      live.credential !== origin.credential
    )
      return { kind: "unauthorized" };
    if (!taskAccessAtRequest) return { kind: "unavailable" };
    return { kind: "ok", answer: { op: "usage.list", usage: FIRST_USAGE } };
  }
}

let queryClient: QueryClient;
let client: UsageClient;

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: {
      queries: { queryKeyHashFn: hashAppQueryKey, retry: false },
    },
  });
  client = new UsageClient();
  signIn("user-1");
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  client.setSignIn(null);
  signOut();
});

function mountHook(environmentId: string | null, servicesFetching: boolean) {
  const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      <BotConnectorSettingsClientContext value={client}>
        {props.children}
      </BotConnectorSettingsClientContext>
    </QueryClientProvider>
  );
  return renderHook(
    () => useConnectorUsageQuery(environmentId, servicesFetching, "others"),
    { wrapper },
  );
}

describe("useConnectorUsageQuery", () => {
  it("returns loading only while an enabled usage read is fetching", async () => {
    const gate = deferred();
    client.gate = gate;
    const { result } = mountHook(ENVIRONMENT_ID, false);
    await waitFor(() => expect(client.requests).toHaveLength(1));
    expect(result.current).toBe("loading");

    gate.resolve();
    await waitFor(() => expect(result.current).toEqual(FIRST_USAGE));

    const disabled = mountHook(null, false);
    expect(disabled.result.current).toBeUndefined();
    const servicesPending = mountHook(null, true);
    expect(servicesPending.result.current).toBe("loading");
    expect(client.requests).toHaveLength(1);
  });

  it("does not show loading while the viewer is not ready", () => {
    signOut();
    const { result } = mountHook(null, true);

    expect(result.current).toBeUndefined();
    expect(client.requests).toHaveLength(0);
  });

  it("drops cached task usage when access is lost and ignores a delayed stale answer", async () => {
    const { result } = mountHook(ENVIRONMENT_ID, false);
    await waitFor(() => expect(result.current).toEqual(FIRST_USAGE));

    const gate = deferred();
    client.gate = gate;
    const supersededRefresh = refreshConnectorUsage(queryClient);
    await waitFor(() => expect(result.current).toBe("loading"));
    expect(client.requests).toHaveLength(2);

    client.taskAccess = false;
    client.gate = null;
    await act(async () => refreshConnectorUsage(queryClient));
    expect(client.requests).toHaveLength(3);
    await waitFor(() => expect(result.current).toBeUndefined());

    gate.resolve();
    await act(async () => supersededRefresh);
    expect(
      queryClient
        .getQueryCache()
        .getAll()
        .map((query) => query.state.data),
    ).toEqual([undefined]);
    expect(result.current).toBeUndefined();
    expect(client.signIn()).toMatchObject({ identity: "user-1", session: 1 });
  });

  it("rejects a late usage answer after sign-in access is revoked", async () => {
    const gate = deferred();
    client.gate = gate;
    const { result } = mountHook(ENVIRONMENT_ID, false);
    await waitFor(() => expect(client.requests).toHaveLength(1));

    act(() => {
      client.setSignIn(null);
      signOut();
    });
    expect(result.current).toBeUndefined();
    gate.resolve();
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(result.current).toBeUndefined();
    expect(client.requests).toHaveLength(1);
  });
});
