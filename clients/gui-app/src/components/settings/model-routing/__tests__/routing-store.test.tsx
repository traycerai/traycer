import {
  QueryClient,
  QueryClientProvider,
  queryOptions,
} from "@tanstack/react-query";
import { cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { RpcErrorCode } from "@traycer/protocol/framework/index";
import type { FallbackPolicy } from "@traycer/protocol/host/fallback-policy";
import { seededRoutingPolicy } from "../routing-draft";
import { useEnvironmentRoutingPolicy } from "../routing-store";

/** The environment's store over a write and a read each test answers itself. */
type Put = Mock<
  () => Promise<{ readonly outcome: "saved"; readonly revision: number }>
>;
type Refetch = Mock<
  () => Promise<{
    readonly isSuccess: boolean;
    readonly data: {
      readonly policy: FallbackPolicy;
      readonly revision: number;
    };
  }>
>;

const cloud = vi.hoisted(
  (): {
    put: Put;
    refetch: Refetch;
    /** What each write method would toast on failure. */
    toasts: Map<string, string | null>;
  } => ({ put: vi.fn(), refetch: vi.fn(), toasts: new Map() }),
);

vi.mock("@/components/settings/environment/configuration-source", () => ({
  useConfigurationSource: () => ({ kind: "pool", environmentId: "env-1" }),
  useCanEditConfiguration: () => true,
}));
vi.mock("@/components/settings/environment/use-configuration-key", () => ({
  useConfigurationKey: () => "environment:env-1",
}));
vi.mock("@/hooks/environment/team/use-model-routing-query", () => ({
  configurationModelRoutingKey: (environmentId: string, viewerId: string) => [
    "routing",
    environmentId,
    viewerId,
  ],
  useConfigurationModelRoutingQuery: () => ({
    data: undefined,
    refetch: cloud.refetch,
  }),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => "user-me",
}));
vi.mock("@/hooks/environment/team/use-bounded-read", () => ({
  useBoundedRead: () => ({ failed: false, retry: () => {} }),
}));
vi.mock("@/hooks/environment/use-environment-cloud", () => ({
  useEnvironmentCloud: () => null,
  useEnvironmentCloudMutation: (args: {
    readonly method: string;
    readonly errorMessage: string | null;
  }) => {
    cloud.toasts.set(args.method, args.errorMessage);
    return { mutateAsync: cloud.put };
  },
}));

const SENT: FallbackPolicy = { ...seededRoutingPolicy(), enabled: true };

function failure(code: RpcErrorCode): HostRpcError {
  return new HostRpcError({
    code,
    message: "Connect to manage settings.",
    requestId: "",
    method: "environment.configuration.items.put",
    fatalDetails: null,
  });
}

function writeOnce(client: QueryClient) {
  const { result } = renderHook(() => useEnvironmentRoutingPolicy(), {
    wrapper: (props: { readonly children: ReactNode }) => (
      <QueryClientProvider client={client}>
        {props.children}
      </QueryClientProvider>
    ),
  });
  return result.current.prepareWrite(SENT)(1);
}

beforeEach(() => {
  cloud.put = vi.fn();
  cloud.refetch = vi.fn(() =>
    Promise.resolve({
      isSuccess: true,
      data: { policy: SENT, revision: 2 },
    }),
  );
});
afterEach(cleanup);

describe("an environment's routing store", () => {
  it("reads the item back after a lost answer, and toasts nothing", async () => {
    cloud.put = vi.fn(() => Promise.reject(failure("RPC_ERROR")));

    expect(await writeOnce(new QueryClient())).toEqual({
      kind: "saved",
      saved: { policy: SENT, revision: 2 },
    });
    expect(cloud.toasts.get("environment.configuration.items.put")).toBeNull();
  });

  it("takes the service's refusal as the answer", async () => {
    cloud.put = vi.fn(() => Promise.reject(failure("E_INVALID_ARGUMENT")));

    expect(await writeOnce(new QueryClient())).toEqual({
      kind: "failed",
      message: "Couldn't save this change.",
    });
    expect(cloud.refetch).not.toHaveBeenCalled();
  });

  it("drops a closed page's read that began before the save", async () => {
    const client = new QueryClient();
    const older = Promise.withResolvers<string>();
    const routing = queryOptions({
      queryKey: ["routing", "env-1", "user-me"],
      queryFn: () => older.promise,
    });
    client.setQueryData(routing.queryKey, "read before");
    const read = client.fetchQuery(routing).catch(() => "dropped");
    cloud.put = vi.fn(() => Promise.resolve({ outcome: "saved", revision: 1 }));

    expect(await writeOnce(client)).toMatchObject({ kind: "saved" });
    older.resolve("older answer");

    expect(await read).not.toBe("older answer");
    expect(client.getQueryData(routing.queryKey)).toBe("read before");
  });
});
