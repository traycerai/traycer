import "../../../../__tests__/test-browser-apis";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import type { EnvironmentConnectorsResponse } from "@traycer/protocol/environment/connector-installs";
import {
  bindUnifiedConnectorConnectRuntime,
  connectUnifiedConnectorService,
} from "@/components/settings/environment/unified-connector-connect";
import {
  captureConnectorServicesContinuation,
  captureRenderedConnectorServices,
  useConnectorServices,
} from "../use-connector-services";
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

function connectorResponse(catalogueId: string): EnvironmentConnectorsResponse {
  return {
    connectors: [
      {
        catalogueId,
        tools: { status: "disconnected", serverId: null },
        events: null,
        actionSnapshot: { tools: null, install: null },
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

  it("publishes the action refusal and keeps it when a held read finishes", async () => {
    const held = deferred<Response>();
    let phase: "list" | "held" = "list";
    route = () =>
      phase === "held"
        ? held.promise
        : jsonResponse(200, connectorResponse("slack"));
    const { result } = renderHook(() => useConnectorServices(ENVIRONMENT_ID), {
      wrapper,
    });
    await waitFor(() => expect(result.current.answer).not.toBeNull());
    phase = "held";
    void result.current.refetch();
    await waitFor(() => expect(connectorRequests()).toHaveLength(2));
    const cloud: EnvironmentCloud = {
      authnBaseUrl: "https://authn.example.test",
      bearer: { kind: "cloud", getBearerToken: () => "steady" },
      onOriginSignIn: () => true,
      transport: (request) => {
        const path = new URL(request.url).pathname;
        if (path === CONNECTOR_PATH && request.method === "GET") {
          return Promise.resolve({
            status: 404,
            text: JSON.stringify({ code: "environment_not_found" }),
          });
        }
        return Promise.resolve({ status: 500, text: "{}" });
      },
    };
    const unbind = bindUnifiedConnectorConnectRuntime(() => ({
      cloud: () => cloud,
      openLink: () => Promise.resolve(),
      signInUrl: "https://authn.example.test",
      teamHandle: () => null,
      stillCurrent: () => false,
      invalidate: () => undefined,
      invalidateBotConnectorSettings: () => undefined,
    }));
    const rendered = result.current.answer;
    const heldCapture =
      rendered === null
        ? null
        : captureRenderedConnectorServices({
            answer: rendered,
            auth: runtime.auth,
            cloud: originCloud(),
            authorized: true,
            client: queryClient,
          });
    if (heldCapture === null)
      throw new Error("the rendered connector read was missing");
    try {
      await expect(
        connectUnifiedConnectorService({
          environmentId: ENVIRONMENT_ID,
          catalogueId: "slack",
          current: () => true,
          captured: {
            client: queryClient,
            auth: runtime.auth,
            answer: heldCapture.answer,
            query: heldCapture.query,
          },
        }),
      ).rejects.toMatchObject({
        kind: "not_readable",
        message: "Could not read connectors.",
      });
      await waitFor(() => expect(result.current.accessRefused).toBe(true));
      expect(result.current.data).toBeUndefined();
      await act(async () => {
        held.resolve(jsonResponse(200, connectorResponse("github")));
        await held.promise;
      });
      expect(result.current.accessRefused).toBe(true);
      expect(result.current.data).toBeUndefined();
    } finally {
      unbind();
    }
  });

  it("does not publish a refusal after the rendered sequence moves", async () => {
    route = () => jsonResponse(200, connectorResponse("slack"));
    const { result } = renderHook(() => useConnectorServices(ENVIRONMENT_ID), {
      wrapper,
    });
    await waitFor(() => expect(result.current.answer).not.toBeNull());
    const answer = result.current.answer;
    if (answer === null)
      throw new Error("the rendered connector answer was missing");
    const captured = captureRenderedConnectorServices({
      answer,
      auth: runtime.auth,
      cloud: originCloud(),
      authorized: true,
      client: queryClient,
    });
    if (captured === null)
      throw new Error("the rendered connector read was missing");
    const issuedKey = captured.query.queryKey;
    const newer = {
      sequence: captured.answer.sequence + 1,
      value: connectorResponse("github"),
    };
    const cloud: EnvironmentCloud = {
      authnBaseUrl: "https://authn.example.test",
      bearer: { kind: "cloud", getBearerToken: () => "steady" },
      onOriginSignIn: () => true,
      transport: () => {
        queryClient.setQueryData(issuedKey, newer);
        return Promise.resolve({
          status: 404,
          text: JSON.stringify({ code: "environment_not_found" }),
        });
      },
    };
    const unbind = bindUnifiedConnectorConnectRuntime(() => ({
      cloud: () => cloud,
      openLink: () => Promise.resolve(),
      signInUrl: null,
      teamHandle: () => null,
      stillCurrent: () => true,
      invalidate: () => undefined,
      invalidateBotConnectorSettings: () => undefined,
    }));
    try {
      await expect(
        connectUnifiedConnectorService({
          environmentId: ENVIRONMENT_ID,
          catalogueId: "slack",
          current: () => true,
          captured: {
            client: queryClient,
            auth: runtime.auth,
            answer: captured.answer,
            query: captured.query,
          },
        }),
      ).rejects.toMatchObject({ kind: "not_readable" });
      expect(queryClient.getQueryData(issuedKey)).toEqual(newer);
      expect(result.current.accessRefused).toBe(false);
      expect(result.current.isViewAllowed()).toBe(true);
    } finally {
      unbind();
    }
  });

  it.each([
    [401, "unauthorized"],
    [403, "forbidden"],
  ] as const)(
    "retires the supplied answer when the combined read is %s",
    async (status, kind) => {
      route = () => jsonResponse(200, connectorResponse("slack"));
      const { result } = renderHook(
        () => useConnectorServices(ENVIRONMENT_ID),
        { wrapper },
      );
      await waitFor(() => expect(result.current.answer).not.toBeNull());
      const answer = result.current.answer;
      if (answer === null)
        throw new Error("the rendered connector answer was missing");
      const captured = captureRenderedConnectorServices({
        answer,
        auth: runtime.auth,
        cloud: originCloud(),
        authorized: true,
        client: queryClient,
      });
      if (captured === null)
        throw new Error("the rendered connector read was missing");
      const other = createQueryClient();
      const otherKey = ["bot-connector-settings", "other"] as const;
      const otherRow = { connected: true };
      other.setQueryData(otherKey, otherRow);
      const unbind = bindUnifiedConnectorConnectRuntime(() => ({
        cloud: () => ({
          authnBaseUrl: "https://authn.example.test",
          bearer: { kind: "cloud", getBearerToken: () => "steady" },
          onOriginSignIn: () => true,
          transport: () =>
            Promise.resolve({ status, text: JSON.stringify({}) }),
        }),
        openLink: () => Promise.resolve(),
        signInUrl: null,
        teamHandle: () => null,
        stillCurrent: () => true,
        invalidate: () => undefined,
        invalidateBotConnectorSettings: () => undefined,
      }));
      try {
        await expect(
          connectUnifiedConnectorService({
            environmentId: ENVIRONMENT_ID,
            catalogueId: "slack",
            current: () => true,
            captured: {
              client: queryClient,
              auth: runtime.auth,
              answer: captured.answer,
              query: captured.query,
            },
          }),
        ).rejects.toMatchObject({ kind });
        await waitFor(() => expect(result.current.accessRefused).toBe(true));
        expect(result.current.error).toMatchObject({
          kind: "not_readable",
          message: "Could not read connectors.",
        });
        expect(other.getQueryData(otherKey)).toEqual(otherRow);
      } finally {
        unbind();
      }
    },
  );

  it("does not retire either client when the press supplies no capture", async () => {
    route = () => jsonResponse(200, connectorResponse("slack"));
    const { result } = renderHook(() => useConnectorServices(ENVIRONMENT_ID), {
      wrapper,
    });
    await waitFor(() => expect(result.current.data).toBeDefined());
    const other = createQueryClient();
    const otherKey = ["environment", "connector-services", "other"] as const;
    const otherRow = connectorResponse("github");
    other.setQueryData(otherKey, otherRow);
    const unbind = bindUnifiedConnectorConnectRuntime(() => ({
      cloud: () => ({
        authnBaseUrl: "https://authn.example.test",
        bearer: { kind: "cloud", getBearerToken: () => "steady" },
        onOriginSignIn: () => true,
        transport: () =>
          Promise.resolve({
            status: 404,
            text: JSON.stringify({ code: "environment_not_found" }),
          }),
      }),
      openLink: () => Promise.resolve(),
      signInUrl: null,
      teamHandle: () => null,
      stillCurrent: () => true,
      invalidate: () => undefined,
      invalidateBotConnectorSettings: () => undefined,
    }));
    try {
      await expect(
        connectUnifiedConnectorService({
          environmentId: ENVIRONMENT_ID,
          catalogueId: "slack",
          current: () => true,
        }),
      ).rejects.toMatchObject({ kind: "not_readable" });
      expect(result.current.accessRefused).toBe(false);
      expect(result.current.data).toBeDefined();
      expect(other.getQueryData(otherKey)).toEqual(otherRow);
    } finally {
      unbind();
    }
  });

  it("does not publish a refusal after the sign-in era moves", async () => {
    route = (url, method) =>
      url.pathname === CONNECTOR_PATH && method === "GET"
        ? jsonResponse(200, connectorResponse("slack"))
        : undefined;
    const { result } = renderHook(() => useConnectorServices(ENVIRONMENT_ID), {
      wrapper,
    });
    await waitFor(() => expect(result.current.answer).not.toBeNull());
    const answer = result.current.answer;
    if (answer === null)
      throw new Error("the rendered connector answer was missing");
    const captured = captureRenderedConnectorServices({
      answer,
      auth: runtime.auth,
      cloud: originCloud(),
      authorized: true,
      client: queryClient,
    });
    if (captured === null)
      throw new Error("the rendered connector read was missing");
    const unbind = bindUnifiedConnectorConnectRuntime(() => ({
      cloud: () => ({
        authnBaseUrl: "https://authn.example.test",
        bearer: { kind: "cloud", getBearerToken: () => "steady" },
        onOriginSignIn: () => true,
        transport: async () => {
          await signInOwnEnvironmentAs(runtime, "user-1", "user-1-next-token");
          return {
            status: 404,
            text: JSON.stringify({ code: "environment_not_found" }),
          };
        },
      }),
      openLink: () => Promise.resolve(),
      signInUrl: null,
      teamHandle: () => null,
      stillCurrent: () => true,
      invalidate: () => undefined,
      invalidateBotConnectorSettings: () => undefined,
    }));
    try {
      await expect(
        connectUnifiedConnectorService({
          environmentId: ENVIRONMENT_ID,
          catalogueId: "slack",
          current: () => true,
          captured: {
            client: queryClient,
            auth: runtime.auth,
            answer: captured.answer,
            query: captured.query,
          },
        }),
      ).rejects.toMatchObject({ kind: "not_readable" });
      expect(result.current.accessRefused).toBe(false);
      expect(captured.query.state.status).toBe("success");
      expect(captured.query.state.data).toBeDefined();
    } finally {
      unbind();
    }
  });
});
