import "../../../../__tests__/test-browser-apis";
import {
  notifyManager,
  QueryClient,
  QueryObserver,
  QueryClientProvider,
} from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import type {
  ConnectorServiceActionSnapshot,
  EnvironmentConnectorsResponse,
} from "@traycer/protocol/environment/connector-installs";
import {
  captureConnectorServicesContinuation,
  connectorServicesScopeKey,
  pollConnectorServices,
  useConnectorServices,
} from "../use-connector-services";
import { teamsConnectionKey } from "../use-teams-connection";
import { environmentMutationKeys } from "@/lib/query-keys";
import { WAITING_ACCOUNT } from "@/components/settings/environment/__tests__/environment-connectors-github-test-support";
import { githubRow } from "@/components/settings/environment/__tests__/environment-connectors-support";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  createOwnEnvironmentAuthRuntime,
  installOwnEnvironmentTransport,
  jsonResponse,
  signInOwnEnvironment,
  signInOwnEnvironmentAs,
  type OwnEnvironmentAuthRuntime,
  type OwnEnvironmentTransport,
} from "./own-environment-authn-test-support";
import { OwnEnvironmentAuthProvider } from "./own-environment-auth-provider";

const ENVIRONMENT_ID = "env-connectors";
const CONNECTOR_PATH = `/api/v3/environments/${ENVIRONMENT_ID}/connector-services`;
const CONNECTOR_QUERY_PREFIX = [
  "environment",
  "connector-services",
  ENVIRONMENT_ID,
] as const;

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => {
    throw new Error("deferred response was not initialized");
  };
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

/** The stamp `connectorResponse`'s row carries; a press made on that row sends it. */
const ROW_ACTION_SNAPSHOT: ConnectorServiceActionSnapshot = {
  tools: null,
  install: null,
};

function connectorResponse(catalogueId: string): EnvironmentConnectorsResponse {
  return {
    connectors: [
      {
        catalogueId,
        tools: { status: "disconnected", serverId: null },
        events: null,
        actionSnapshot: ROW_ACTION_SNAPSHOT,
      },
    ],
  };
}

function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, retryDelay: 0 } },
  });
}

type ConnectorServicesRoute = (
  url: URL,
  method: string,
) => Response | Promise<Response> | undefined;

let runtime: OwnEnvironmentAuthRuntime;
let transport: OwnEnvironmentTransport;
let queryClient: QueryClient;
let route: ConnectorServicesRoute;

function wrapper(props: { readonly children: ReactNode }): ReactNode {
  return (
    <OwnEnvironmentAuthProvider binding={runtime.binding}>
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    </OwnEnvironmentAuthProvider>
  );
}

function connectorRequests(): OwnEnvironmentTransport["requests"] {
  return transport.requests.filter(
    (request) => request.url.pathname === CONNECTOR_PATH,
  );
}

function connectorQueries(viewerId: string) {
  return queryClient.getQueryCache().findAll({
    queryKey: [...CONNECTOR_QUERY_PREFIX, viewerId],
  });
}

function originCloud(): EnvironmentCloud {
  return {
    authnBaseUrl: "https://authn.example.test",
    bearer: { kind: "cloud", getBearerToken: () => "steady" },
    transport: () =>
      Promise.reject(new Error("the continuation test sends nothing")),
    onOriginSignIn: () => true,
  };
}

function captureSignedIn() {
  return captureConnectorServicesContinuation({
    environmentId: ENVIRONMENT_ID,
    viewerId: "user-1",
    auth: runtime.auth,
    cloud: originCloud(),
    authorized: true,
  });
}

beforeEach(async () => {
  route = () => undefined;
  transport = installOwnEnvironmentTransport(
    (request) => {
      const url = request.url;
      return route(url, request.method);
    },
    { environments: [] },
  );
  runtime = createOwnEnvironmentAuthRuntime();
  queryClient = createQueryClient();
  await signInOwnEnvironment(runtime);
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  queryClient.clear();
  transport.restore();
  runtime.dispose();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

describe("useConnectorServices", () => {
  it("reads the requested environment under the signed-in viewer's cache key", async () => {
    const response = connectorResponse("slack");
    route = (url, method) =>
      url.pathname === CONNECTOR_PATH && method === "GET"
        ? jsonResponse(200, response)
        : undefined;

    const { result } = renderHook(() => useConnectorServices(ENVIRONMENT_ID), {
      wrapper,
    });

    await waitFor(() => expect(result.current.data).toEqual(response));
    expect(connectorQueries("user-1")).toHaveLength(1);
    expect(connectorQueries("user-1")[0].state.data).toMatchObject({
      value: response,
    });
    expect(
      connectorRequests().map(({ url, method }) => ({
        path: url.pathname,
        method,
      })),
    ).toEqual([{ path: CONNECTOR_PATH, method: "GET" }]);
  });

  it("retires denied cache data through a server failure until a fresh answer", async () => {
    const answers = [
      jsonResponse(200, connectorResponse("authorized-before-refusal")),
      jsonResponse(401, { code: "unauthorized" }),
      jsonResponse(403, { code: "environment_action_forbidden" }),
      jsonResponse(503, { code: "server_error" }),
      jsonResponse(503, { code: "server_error" }),
      jsonResponse(200, connectorResponse("authorized-after-refusal")),
    ];
    let answerIndex = 0;
    route = (url, method) => {
      if (url.pathname !== CONNECTOR_PATH || method !== "GET") return undefined;
      const answer = answers[answerIndex];
      answerIndex += 1;
      return answer;
    };

    const { result } = renderHook(() => useConnectorServices(ENVIRONMENT_ID), {
      wrapper,
    });
    await waitFor(() => {
      expect(result.current.data).toEqual(
        connectorResponse("authorized-before-refusal"),
      );
    });
    const queries = connectorQueries("user-1");
    if (queries.length === 0) {
      throw new Error("connector query was not created");
    }
    const query = queries[0];

    const refusals = [
      { expectedRequestCount: 2, kind: "unauthorized" },
      { expectedRequestCount: 3, kind: "forbidden" },
      { expectedRequestCount: 5, kind: "unavailable" },
    ] as const;
    for (const refusal of refusals) {
      await act(async () => {
        const refetchResult = await result.current.refetch();
        expect(refetchResult).toBeUndefined();
      });
      await waitFor(() => {
        expect(query.state.status).toBe("error");
        expect(connectorRequests()).toHaveLength(refusal.expectedRequestCount);
        expect(result.current.error).toMatchObject({ kind: refusal.kind });
      });
      expect(result.current.data).toBeUndefined();
    }

    await act(async () => {
      const refetchResult = await result.current.refetch();
      expect(refetchResult).toBeUndefined();
    });
    await waitFor(() => {
      expect(result.current.data).toEqual(
        connectorResponse("authorized-after-refusal"),
      );
    });
  });

  it("ignores a canceled late refusal after a newer refetch succeeds", async () => {
    const heldAResponse = deferred<Response>();
    const freshBResponse = deferred<Response>();
    const heldAStarted = deferred<void>();
    const freshBStarted = deferred<void>();
    let requestCount = 0;
    route = (url, method) => {
      if (url.pathname !== CONNECTOR_PATH || method !== "GET") return undefined;
      requestCount += 1;
      if (requestCount === 1) {
        return jsonResponse(200, connectorResponse("before-refetches"));
      }
      if (requestCount === 2) {
        heldAStarted.resolve(undefined);
        return heldAResponse.promise;
      }
      freshBStarted.resolve(undefined);
      return freshBResponse.promise;
    };

    const { result } = renderHook(() => useConnectorServices(ENVIRONMENT_ID), {
      wrapper,
    });
    await waitFor(() => {
      expect(result.current.data).toEqual(
        connectorResponse("before-refetches"),
      );
    });

    let heldARefetch = Promise.resolve();
    act(() => {
      heldARefetch = result.current.refetch();
    });
    await heldAStarted.promise;

    let freshBRefetch = Promise.resolve();
    act(() => {
      freshBRefetch = result.current.refetch();
    });
    await freshBStarted.promise;
    await act(async () => {
      freshBResponse.resolve(
        jsonResponse(200, connectorResponse("fresh-refetch-b")),
      );
      await freshBRefetch;
    });
    await waitFor(() => {
      expect(result.current.data).toEqual(connectorResponse("fresh-refetch-b"));
    });

    await act(async () => {
      heldAResponse.resolve(
        jsonResponse(403, { code: "environment_action_forbidden" }),
      );
      await heldARefetch;
    });
    expect(requestCount).toBe(3);
    expect(result.current.data).toEqual(connectorResponse("fresh-refetch-b"));
  });

  it("does not let an old-generation 401 deny a rotated bearer after a transient failure", async () => {
    const heldOldGenerationResponse = deferred<Response>();
    const newGenerationStarted = deferred<void>();
    let requestCount = 0;
    route = (url, method) => {
      if (url.pathname !== CONNECTOR_PATH || method !== "GET") return undefined;
      requestCount += 1;
      if (requestCount === 1) {
        return jsonResponse(200, connectorResponse("before-bearer-rotation"));
      }
      if (requestCount === 2) return heldOldGenerationResponse.promise;
      if (requestCount === 3) {
        newGenerationStarted.resolve(undefined);
        return jsonResponse(503, { code: "server_error" });
      }
      if (requestCount === 4) {
        return jsonResponse(503, { code: "server_error" });
      }
      return jsonResponse(200, connectorResponse("after-bearer-rotation"));
    };

    const { result } = renderHook(() => useConnectorServices(ENVIRONMENT_ID), {
      wrapper,
    });
    await waitFor(() => {
      expect(result.current.data).toEqual(
        connectorResponse("before-bearer-rotation"),
      );
    });

    let oldGenerationRefetch = Promise.resolve();
    act(() => {
      oldGenerationRefetch = result.current.refetch();
    });
    await waitFor(() => expect(connectorRequests()).toHaveLength(2));

    await act(async () => {
      await signInOwnEnvironmentAs(runtime, "user-1", "user-1-rotated-token");
    });
    await newGenerationStarted.promise;
    await waitFor(() => {
      expect(result.current.error).toMatchObject({ kind: "unavailable" });
      expect(result.current.data).toBeUndefined();
    });
    expect(connectorRequests()).toHaveLength(4);

    await act(async () => {
      heldOldGenerationResponse.resolve(
        jsonResponse(401, { code: "unauthorized" }),
      );
      await oldGenerationRefetch;
    });
    expect(result.current.accessRefused).toBe(false);
    expect(result.current.data).toBeUndefined();

    await act(async () => {
      await result.current.refetch();
    });
    await waitFor(() => {
      expect(result.current.data).toEqual(
        connectorResponse("after-bearer-rotation"),
      );
    });
    expect(requestCount).toBe(5);
  });

  it("does not send a request when there is no signed-in viewer", () => {
    useAuthStore.getState().setSignedOut();

    const { result } = renderHook(() => useConnectorServices(ENVIRONMENT_ID), {
      wrapper,
    });

    expect(result.current.fetchStatus).toBe("idle");
    expect(connectorQueries("")).toHaveLength(1);
    expect(connectorQueries("")[0].state.fetchStatus).toBe("idle");
    expect(connectorRequests()).toEqual([]);
  });

  it("rejects a held response while the viewer store and live auth identity disagree", async () => {
    const aResponse = deferred<Response>();
    const aRequestStarted = deferred<void>();
    route = (url, method) => {
      if (url.pathname === CONNECTOR_PATH && method === "GET") {
        aRequestStarted.resolve(undefined);
        return aResponse.promise;
      }
      return undefined;
    };

    const { result } = renderHook(() => useConnectorServices(ENVIRONMENT_ID), {
      wrapper,
    });
    await aRequestStarted.promise;

    act(() => {
      useAuthStore.setState({
        contextMetadata: { userId: "user-b", username: "user-b" },
      });
    });
    await waitFor(() => expect(connectorQueries("user-b")).toHaveLength(1));
    expect(connectorRequests()).toHaveLength(1);

    await act(async () => {
      aResponse.resolve(jsonResponse(200, connectorResponse("viewer-a-only")));
      await aResponse.promise;
    });
    expect(result.current.data).toBeUndefined();
    expect(
      connectorQueries("user-b").every(
        (query) => query.state.data === undefined,
      ),
    ).toBe(true);
  });

  it("rejects a held response when the same viewer enters a new sign-in era", async () => {
    const heldResponse = deferred<Response>();
    const freshResponse = deferred<Response>();
    const freshRequestStarted = deferred<void>();
    let requestCount = 0;
    route = (url, method) => {
      if (url.pathname !== CONNECTOR_PATH || method !== "GET") return undefined;
      requestCount += 1;
      if (requestCount === 1) return heldResponse.promise;
      freshRequestStarted.resolve(undefined);
      return freshResponse.promise;
    };

    const oldCloud = runtime.auth.environmentCloud();
    const { result } = renderHook(() => useConnectorServices(ENVIRONMENT_ID), {
      wrapper,
    });
    await waitFor(() => expect(connectorRequests()).toHaveLength(1));
    expect(oldCloud.onOriginSignIn()).toBe(true);

    await act(async () => {
      await signInOwnEnvironmentAs(runtime, "user-1", "user-1-next-token");
    });
    await freshRequestStarted.promise;
    expect(oldCloud.onOriginSignIn()).toBe(false);
    expect(result.current.data).toBeUndefined();

    await act(async () => {
      heldResponse.resolve(jsonResponse(200, connectorResponse("stale-era")));
      await heldResponse.promise;
    });
    expect(result.current.data).toBeUndefined();

    await act(async () => {
      freshResponse.resolve(jsonResponse(200, connectorResponse("fresh-era")));
      await freshResponse.promise;
    });
    await waitFor(() => {
      expect(result.current.data).toEqual(connectorResponse("fresh-era"));
    });
  });

  it("does not reuse completed data after same-user sign-in with production cache defaults", async () => {
    const freshResponse = deferred<Response>();
    const freshRequestStarted = deferred<void>();
    let requestCount = 0;
    route = (url, method) => {
      if (url.pathname !== CONNECTOR_PATH || method !== "GET") return undefined;
      requestCount += 1;
      if (requestCount === 1) {
        return jsonResponse(200, connectorResponse("completed-old-era"));
      }
      freshRequestStarted.resolve(undefined);
      return freshResponse.promise;
    };

    const { result } = renderHook(() => useConnectorServices(ENVIRONMENT_ID), {
      wrapper,
    });
    await waitFor(() => {
      expect(result.current.data).toEqual(
        connectorResponse("completed-old-era"),
      );
    });

    await act(async () => {
      await signInOwnEnvironmentAs(runtime, "user-1", "user-1-next-token");
    });
    await freshRequestStarted.promise;

    const completedQuery = connectorQueries("user-1").find(
      (query) => query.state.data !== undefined,
    );
    expect(completedQuery?.state.data).toMatchObject({
      value: connectorResponse("completed-old-era"),
    });
    expect(result.current.data).toBeUndefined();
    await act(async () => {
      freshResponse.resolve(jsonResponse(200, connectorResponse("fresh-era")));
      await freshResponse.promise;
    });
    await waitFor(() => {
      expect(result.current.data).toEqual(connectorResponse("fresh-era"));
    });
  });

  it("uses a new answer after a store-only authorized to unverified to authorized transition", async () => {
    const recoveredResponse = deferred<Response>();
    const recoveredRequestStarted = deferred<void>();
    let requestCount = 0;
    route = (url, method) => {
      if (url.pathname !== CONNECTOR_PATH || method !== "GET") return undefined;
      requestCount += 1;
      if (requestCount === 1) {
        return jsonResponse(
          200,
          connectorResponse("completed-before-unverified"),
        );
      }
      recoveredRequestStarted.resolve(undefined);
      return recoveredResponse.promise;
    };

    const { result } = renderHook(() => useConnectorServices(ENVIRONMENT_ID), {
      wrapper,
    });
    await waitFor(() => {
      expect(result.current.data).toEqual(
        connectorResponse("completed-before-unverified"),
      );
    });
    const generation = runtime.auth.currentAuthEra().credentialGeneration;

    act(() => useAuthStore.setState({ status: "unverified" }));
    expect(result.current.data).toBeUndefined();
    expect(result.current.fetchStatus).toBe("idle");

    act(() => useAuthStore.setState({ status: "signed-in" }));
    await recoveredRequestStarted.promise;
    expect(runtime.auth.currentAuthEra().credentialGeneration).toBe(generation);
    expect(result.current.data).toBeUndefined();

    await act(async () => {
      recoveredResponse.resolve(
        jsonResponse(200, connectorResponse("recovered-after-unverified")),
      );
      await recoveredResponse.promise;
    });
    await waitFor(() => {
      expect(result.current.data).toEqual(
        connectorResponse("recovered-after-unverified"),
      );
    });
  });

  it("does not reuse a completed result when the same viewer gets a replacement auth service", async () => {
    const replacementResponse = deferred<Response>();
    const replacementRequestStarted = deferred<void>();
    let requestCount = 0;
    route = (url, method) => {
      if (url.pathname !== CONNECTOR_PATH || method !== "GET") return undefined;
      requestCount += 1;
      if (requestCount === 1) {
        return jsonResponse(200, connectorResponse("old-auth-service"));
      }
      replacementRequestStarted.resolve(undefined);
      return replacementResponse.promise;
    };

    const { result, rerender } = renderHook(
      () => useConnectorServices(ENVIRONMENT_ID),
      { wrapper },
    );
    await waitFor(() => {
      expect(result.current.data).toEqual(
        connectorResponse("old-auth-service"),
      );
    });
    const oldRuntime = runtime;
    const oldGeneration = oldRuntime.auth.currentAuthEra().credentialGeneration;
    oldRuntime.dispose();
    runtime = createOwnEnvironmentAuthRuntime();
    await signInOwnEnvironment(runtime);
    expect(runtime.auth.currentAuthEra().credentialGeneration).toBe(
      oldGeneration,
    );
    rerender();
    await replacementRequestStarted.promise;

    const oldAuthQuery = connectorQueries("user-1").find(
      (query) => query.state.data !== undefined,
    );
    expect(oldAuthQuery?.state.data).toMatchObject({
      value: connectorResponse("old-auth-service"),
    });
    expect(result.current.data).toBeUndefined();
    await act(async () => {
      replacementResponse.resolve(
        jsonResponse(200, connectorResponse("replacement-auth-service")),
      );
      await replacementResponse.promise;
    });
    await waitFor(() => {
      expect(result.current.data).toEqual(
        connectorResponse("replacement-auth-service"),
      );
    });
  });

  it("continues a click only while the captured sign-in remains current", () => {
    const captured = captureSignedIn();
    expect(captured?.environmentId).toBe(ENVIRONMENT_ID);
    expect(captured?.viewerId).toBe("user-1");
    expect(captured?.current()).toBe(true);
    expect(
      captureConnectorServicesContinuation({
        environmentId: ENVIRONMENT_ID,
        viewerId: "user-1",
        auth: runtime.auth,
        cloud: originCloud(),
        authorized: false,
      }),
    ).toBeNull();

    act(() => {
      useAuthStore.setState(useAuthStore.getInitialState(), true);
    });
    expect(captured?.current()).toBe(false);
  });

  it("ends a captured continuation when the same viewer gets a new credential", async () => {
    const captured = captureSignedIn();
    expect(captured?.current()).toBe(true);
    await act(async () => {
      await signInOwnEnvironmentAs(runtime, "user-1", "user-1-next-token");
    });
    expect(captured?.current()).toBe(false);
  });

  it("ends a captured continuation when the authorization epoch moves", async () => {
    route = (url, method) =>
      url.pathname === CONNECTOR_PATH && method === "GET"
        ? jsonResponse(200, connectorResponse("epoch"))
        : undefined;
    renderHook(() => useConnectorServices(ENVIRONMENT_ID), { wrapper });
    await waitFor(() => expect(connectorRequests()).toHaveLength(1));
    const captured = captureSignedIn();
    expect(captured?.current()).toBe(true);
    const generation = runtime.auth.currentAuthEra().credentialGeneration;

    act(() => {
      useAuthStore.setState({ status: "unverified" });
      useAuthStore.setState({ status: "signed-in" });
    });

    expect(runtime.auth.currentAuthEra().credentialGeneration).toBe(generation);
    expect(captured?.current()).toBe(false);
  });

  it("refuses a click after this environment's read is denied", async () => {
    route = (url, method) =>
      url.pathname === CONNECTOR_PATH && method === "GET"
        ? jsonResponse(403, { code: "environment_action_forbidden" })
        : undefined;
    const { result } = renderHook(() => useConnectorServices(ENVIRONMENT_ID), {
      wrapper,
    });
    await waitFor(() => expect(result.current.accessRefused).toBe(true));
    expect(result.current.isViewAllowed()).toBe(false);
    expect(captureSignedIn()).toBeNull();
  });

  it("reads once a minute for two views of one environment", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // A second view takes the answer the first one has.
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
    });
    route = (url, method) =>
      url.pathname === CONNECTOR_PATH && method === "GET"
        ? jsonResponse(200, {
            connectors: [githubRow([WAITING_ACCOUNT], false)],
          })
        : undefined;
    const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
    const view = () =>
      renderHook(() => useConnectorServices(ENVIRONMENT_ID), { wrapper });
    const first = view();
    await waitFor(() => expect(first.result.current.data).toBeDefined());

    await pass(30_000);
    view();
    await pass(35_000);
    expect(connectorRequests()).toHaveLength(2);
    await pass(60_000);
    expect(connectorRequests()).toHaveLength(3);
    await pass(60_000);
    expect(connectorRequests()).toHaveLength(4);
  });
});

describe("useConnectorServices' reread", () => {
  /** Runs a read until the view has heard its answer, a turn after it settles. */
  async function heard(read: () => Promise<unknown>): Promise<void> {
    await act(async () => {
      await read();
      await new Promise<void>((done) => notifyManager.schedule(done));
    });
  }

  async function drawn() {
    let served = connectorResponse("linear");
    route = (url, method) =>
      url.pathname === CONNECTOR_PATH && method === "GET"
        ? jsonResponse(200, served)
        : undefined;
    const { result } = renderHook(() => useConnectorServices(ENVIRONMENT_ID), {
      wrapper,
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    return {
      result,
      serve: (response: EnvironmentConnectorsResponse) => {
        served = response;
      },
      sequence: () => result.current.answer?.sequence,
    };
  }

  it("keeps the answer whose rows are as they were, and replaces any other", async () => {
    const { result, serve, sequence } = await drawn();
    const first = sequence();

    await heard(async () => {
      expect(await result.current.reread()).toBe(false);
    });
    expect(connectorRequests()).toHaveLength(2);
    expect(sequence()).toBe(first);

    serve(connectorResponse("slack"));
    await heard(async () => {
      expect(await result.current.reread()).toBe(true);
    });
    expect(result.current.data).toEqual(connectorResponse("slack"));
    expect(sequence()).not.toBe(first);
  });

  it("keeps the rows when it fails, but not when it is refused", async () => {
    const { result, sequence } = await drawn();
    const first = sequence();

    route = () => jsonResponse(503, { code: "server_error" });
    await heard(async () => {
      expect(await result.current.reread()).toBe(false);
    });
    expect(result.current.isSuccess).toBe(true);
    expect(sequence()).toBe(first);

    route = () => jsonResponse(403, { code: "environment_action_forbidden" });
    await heard(() => result.current.reread());
    expect(result.current.isError).toBe(true);
    expect(result.current.accessRefused).toBe(true);
    expect(result.current.data).toBeUndefined();
  });

  it("shows no read until one is asked for in its place", async () => {
    const { result, sequence } = await drawn();
    const first = sequence();
    const reads = [deferred<Response>(), deferred<Response>()];
    let sent = 0;
    route = () => reads[sent++].promise;

    act(() => void result.current.reread());
    await waitFor(() => expect(result.current.fetchStatus).toBe("fetching"));
    expect(result.current.isFetching).toBe(false);

    act(() => void result.current.refetch());
    await waitFor(() => expect(result.current.isFetching).toBe(true));

    for (const read of reads)
      read.resolve(jsonResponse(200, connectorResponse("linear")));
    await waitFor(() => expect(result.current.isFetching).toBe(false));
    expect(sequence()).not.toBe(first);
  });

  it("leaves a read that was asked for its new answer", async () => {
    const { result, sequence } = await drawn();
    await heard(() => result.current.reread());
    const kept = sequence();

    await heard(() => result.current.refetch());

    expect(sequence()).not.toBe(kept);
  });

  it("reads nothing while a press on a connector is at work", async () => {
    const { result } = await drawn();
    const work = deferred<void>();
    const press = queryClient.getMutationCache().build(queryClient, {
      mutationKey: environmentMutationKeys.connectorServiceWrite(),
      mutationFn: () => work.promise,
    });
    const pressed = press.execute(undefined);

    await heard(async () => {
      expect(await result.current.reread()).toBe(false);
    });
    expect(connectorRequests()).toHaveLength(1);

    work.resolve();
    await pressed;
    await heard(() => result.current.reread());
    expect(connectorRequests()).toHaveLength(2);
  });

  it("does not poll connector services while the document is hidden", async () => {
    await drawn();
    const visibility = Object.getOwnPropertyDescriptor(
      document,
      "visibilityState",
    );
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "hidden",
    });
    try {
      pollConnectorServices(queryClient, ENVIRONMENT_ID, "user-1", null);
      await act(async () => Promise.resolve());
      expect(connectorRequests()).toHaveLength(1);
    } finally {
      if (visibility === undefined)
        Reflect.deleteProperty(document, "visibilityState");
      else Object.defineProperty(document, "visibilityState", visibility);
    }
  });

  it("polls only active list queries and the exact Teams key, deduplicating list polls", async () => {
    const { result } = await drawn();
    expect(result.current.data).toBeDefined();
    const teamsKey = teamsConnectionKey(ENVIRONMENT_ID, "user-1");
    const siblingKey = [
      ...connectorServicesScopeKey(ENVIRONMENT_ID, "user-1"),
      "another-connector-read",
    ];
    let teamsReads = 0;
    let siblingReads = 0;
    const teamsObserver = new QueryObserver(queryClient, {
      queryKey: teamsKey,
      queryFn: () => {
        teamsReads += 1;
        return { state: "not_connected" as const };
      },
      retry: false,
    });
    const siblingObserver = new QueryObserver(queryClient, {
      queryKey: siblingKey,
      queryFn: () => {
        siblingReads += 1;
        return true;
      },
      retry: false,
    });
    const stopTeams = teamsObserver.subscribe(() => undefined);
    const stopSibling = siblingObserver.subscribe(() => undefined);
    await waitFor(() => {
      expect(teamsReads).toBe(1);
      expect(siblingReads).toBe(1);
    });
    teamsReads = 0;
    siblingReads = 0;

    pollConnectorServices(queryClient, ENVIRONMENT_ID, "user-1", null);
    pollConnectorServices(queryClient, ENVIRONMENT_ID, "user-1", null);
    await waitFor(() => expect(connectorRequests()).toHaveLength(2));
    expect(teamsReads).toBe(0);
    expect(siblingReads).toBe(0);

    pollConnectorServices(queryClient, ENVIRONMENT_ID, "user-1", teamsKey);
    await waitFor(() => expect(teamsReads).toBe(1));
    expect(connectorRequests()).toHaveLength(2);
    expect(siblingReads).toBe(0);
    stopTeams();
    stopSibling();
  });
});
