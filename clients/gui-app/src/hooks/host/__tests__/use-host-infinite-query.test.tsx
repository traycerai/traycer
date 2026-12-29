import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import {
  HostClient,
  type HostRequester,
} from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type {
  HostRequestOptions,
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { sandboxUsageAnswer } from "@/components/usage-analytics/__tests__/sandbox-usage-answers";
import { useHostInfiniteQuery } from "@/hooks/host/use-host-infinite-query";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { cloudReadRefusedWithoutVerdict } from "@/lib/host/cloud-verdict-preflight";
import { HostBelowMinimumError } from "@/lib/host/host-below-minimum-error";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { USAGE_SUMMARY_RESPONSE_TIMEOUT_MS } from "@/lib/usage-analytics/usage-summary-timing";

type SandboxRequest = RequestOfMethod<
  HostRpcRegistry,
  "host.usage.sandboxSummary"
>;
type SandboxPage = ResponseOfMethod<
  HostRpcRegistry,
  "host.usage.sandboxSummary"
>;

/** Refuses as a computer that needs an update does, while `refusing`. */
class FloorMessenger extends MockHostMessenger<HostRpcRegistry> {
  refusing = false;
  readonly attempted: string[] = [];

  override request<Method extends keyof HostRpcRegistry & string>(
    method: Method,
    params: RequestOfMethod<HostRpcRegistry, Method>,
    options: HostRequestOptions,
  ): Promise<ResponseOfMethod<HostRpcRegistry, Method>> {
    this.attempted.push(method);
    if (this.refusing) {
      return Promise.reject(
        new HostBelowMinimumError({ requestId: "floor-refused", method }),
      );
    }
    return super.request(method, params, options);
  }
}

function sandboxRow(
  sandboxId: string,
  settledAmountMc: number,
): SandboxPage["sandboxes"][number] {
  return {
    sandboxId,
    settledAmountMc,
    awakeMinutes: 1,
    suspendedMinutes: 0,
    label: null,
    lifetimeAwakeMinutes: 1,
    days: [],
  };
}

interface World {
  readonly client: HostClient<HostRpcRegistry>;
  readonly queryClient: QueryClient;
  readonly requester: HostRequester<HostRpcRegistry>;
  readonly messenger: FloorMessenger;
  readonly Wrapper: (props: { readonly children: ReactNode }) => ReactNode;
}

function createWorld(entry: HostDirectoryEntry, retry: number): World {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry, retryDelay: 60_000 } },
  });
  const messenger = new FloorMessenger({
    registry: hostRpcRegistry,
    requestId: () => "infinite-query-request",
    handlers: {
      "host.usage.sandboxSummary": (request) =>
        sandboxUsageAnswer(request, {
          window: { fromAtMs: 0, toAtMs: 1 },
          coverage: "complete",
          sandboxes: [
            sandboxRow("sandbox-a", 200),
            sandboxRow("sandbox-b", 100),
          ],
        }),
    },
  });
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) => (hostId === entry.hostId ? entry : null),
    messenger,
  });
  client.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "tok-infinite-query",
    }),
  );
  onTestFinished(() => {
    client.dispose();
    queryClient.clear();
  });
  const Wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
  return {
    client,
    queryClient,
    requester: client.createRequester(entry),
    messenger,
    Wrapper,
  };
}

/** The task's sandbox list, one row a page. */
function renderSandboxPages(world: World, preflight: () => void) {
  const params: SandboxRequest = {
    epicId: "epic-1",
    owner: null,
    timezone: "UTC",
    windowDays: 7,
    page: { limit: 1, cursor: null, sortBy: "charge" },
    sandboxId: null,
  };
  return renderHook(
    () =>
      useHostInfiniteQuery<
        HostRpcRegistry,
        "host.usage.sandboxSummary",
        string[]
      >({
        cacheKeyIdentity: undefined,
        client: world.requester,
        method: "host.usage.sandboxSummary",
        params,
        pageRequest: (cursor) => ({
          ...params,
          page: { limit: 1, cursor, sortBy: "charge" },
        }),
        nextCursor: (page) => page.nextCursor,
        acceptPage: (page) => page,
        select: (data) =>
          data.pages.flatMap((page) =>
            page.sandboxes.map((row) => row.sandboxId),
          ),
        preflight,
        responseTimeoutMs: USAGE_SUMMARY_RESPONSE_TIMEOUT_MS,
        enabled: true,
        freshness: {},
      }).query,
    { wrapper: world.Wrapper },
  );
}

describe("useHostInfiniteQuery", () => {
  afterEach(() => {
    cleanup();
  });

  it("silently cancels a floor-refused first page and loads it on host recovery", async () => {
    const world = createWorld(mockLocalHostEntry, 0);
    world.messenger.refusing = true;
    const rendered = renderSandboxPages(world, () => undefined);

    await waitFor(() => {
      expect(world.messenger.attempted).toHaveLength(1);
      expect(rendered.result.current.fetchStatus).toBe("idle");
    });
    expect(rendered.result.current.status).toBe("pending");
    expect(rendered.result.current.error).toBeNull();

    world.messenger.refusing = false;
    act(() => {
      world.client.invalidateHostScopeUnannounced(mockLocalHostEntry.hostId);
    });

    await waitFor(() => {
      expect(rendered.result.current.data).toEqual(["sandbox-a"]);
    });
  });

  it("keeps the pages read when the next one is floor-refused, and reads it on a second press", async () => {
    const world = createWorld(mockLocalHostEntry, 0);
    const rendered = renderSandboxPages(world, () => undefined);
    await waitFor(() => {
      expect(rendered.result.current.data).toEqual(["sandbox-a"]);
    });

    world.messenger.refusing = true;
    act(() => {
      void rendered.result.current.fetchNextPage();
    });
    // The cache, not the render: the render still shows the idle state from
    // before the press until the observer's notification lands.
    await waitFor(() => {
      expect(world.messenger.attempted).toHaveLength(2);
      expect(world.queryClient.isFetching()).toBe(0);
    });
    await waitFor(() => {
      expect(rendered.result.current.isFetchingNextPage).toBe(false);
    });
    expect(rendered.result.current.data).toEqual(["sandbox-a"]);
    expect(rendered.result.current.error).toBeNull();
    expect(rendered.result.current.hasNextPage).toBe(true);

    world.messenger.refusing = false;
    act(() => {
      void rendered.result.current.fetchNextPage();
    });
    await waitFor(() => {
      expect(rendered.result.current.data).toEqual(["sandbox-a", "sandbox-b"]);
    });
  });

  it("settles a computer-only read at once and sends nothing when the requester names the pool", async () => {
    // A retry would wait a minute, so only a lasting refusal settles here.
    const world = createWorld(poolEntry, 3);
    const params: RequestOfMethod<HostRpcRegistry, "worktree.listAllForHost"> =
      {
        includeActivity: false,
        activityPaths: null,
        cursor: null,
        limit: 20,
        forceRefresh: false,
      };
    const rendered = renderHook(
      () =>
        useHostInfiniteQuery<
          HostRpcRegistry,
          "worktree.listAllForHost",
          number
        >({
          cacheKeyIdentity: undefined,
          client: world.requester,
          method: "worktree.listAllForHost",
          params,
          pageRequest: (cursor) => ({ ...params, cursor }),
          nextCursor: (page) => page.nextCursor,
          acceptPage: (page) => page,
          select: (data) => data.pages.length,
          preflight: () => undefined,
          responseTimeoutMs: 30_000,
          enabled: true,
          freshness: {},
        }).query,
      { wrapper: world.Wrapper },
    );

    await waitFor(() => {
      expect(rendered.result.current.error?.code).toBe("E_COMPUTER_NEEDED");
    });
    expect(world.messenger.attempted).toEqual([]);
  });

  it("sends nothing when the preflight refuses the read", async () => {
    const world = createWorld(mockLocalHostEntry, 0);
    const refusal = cloudReadRefusedWithoutVerdict("host.usage.sandboxSummary");
    const rendered = renderSandboxPages(world, () => {
      throw refusal;
    });

    await waitFor(() => {
      expect(rendered.result.current.error).toBe(refusal);
    });
    expect(world.messenger.attempted).toEqual([]);
  });
});
