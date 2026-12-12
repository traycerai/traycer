import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useConfigurationMcpServerSave } from "@/hooks/environment/team/use-mcp-servers";
import {
  initialMcpServerForm,
  mcpServerSave,
} from "@/components/settings/environment/mcp-server-form";
import { useEnvironmentUndoMutation } from "@/hooks/environment/use-environment-undo-mutation";
import { useAuthStore } from "@/stores/auth/auth-store";
import { ENVIRONMENT_CLOUD_QUERY_SCOPE } from "@/hooks/environment/use-environment-cloud";
import type { HostRpcRegistry } from "@/lib/host";
import { hostQueryKeys } from "@/lib/query-keys";
import { OwnEnvironmentAuthProvider } from "./own-environment-auth-provider";
import {
  createOwnEnvironmentAuthRuntime,
  installOwnEnvironmentTransport,
  jsonResponse,
  signInOwnEnvironment,
  type OwnEnvironmentAuthRuntime,
  type OwnEnvironmentTransport,
} from "./own-environment-authn-test-support";

const directory = {
  environments: [
    {
      environmentId: "env-personal",
      ownerKind: "user",
      ownerId: "user-1",
      roomId: "room-personal",
      label: "Personal",
    },
  ],
};
const item = {
  kind: "variable",
  key: "KEY",
  os: null,
  value: { value: "v" },
  revision: 2,
  updatedAt: 1,
  writtenBy: { source: "user", hostId: null, hostName: null },
};
let runtime: OwnEnvironmentAuthRuntime;
let transport: OwnEnvironmentTransport;
let client: QueryClient;
let write: () => Promise<Response>;
function wrapper({ children }: { children: ReactNode }) {
  return (
    <OwnEnvironmentAuthProvider binding={runtime.binding}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </OwnEnvironmentAuthProvider>
  );
}
beforeEach(async () => {
  write = () => Promise.resolve(jsonResponse(200, { item }));
  transport = installOwnEnvironmentTransport((request) => {
    if (
      request.method === "GET" &&
      request.url.search.includes("kind=mcp_server")
    )
      return jsonResponse(200, { items: [] });
    if (request.url.pathname.endsWith("/hosts"))
      return jsonResponse(200, { hosts: [] });
    if (
      request.method === "POST" &&
      (request.url.pathname.endsWith("/undo") ||
        request.url.pathname.endsWith("/apply") ||
        request.url.pathname.endsWith("/mcp-servers"))
    )
      return write();
    return undefined;
  }, directory);
  runtime = createOwnEnvironmentAuthRuntime();
  await signInOwnEnvironment(runtime);
  useAuthStore.setState({ shareableTeams: [] });
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
});
afterEach(() => {
  cleanup();
  transport.restore();
  runtime.dispose();
  client.clear();
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  vi.restoreAllMocks();
});
const noticeId = JSON.stringify([1, "variable", "KEY", null]);
/** Authn's answer to the write and the host's to the hand-over, each held until called. */
function holdAnswers() {
  const authn = Promise.withResolvers<Response>();
  const host = Promise.withResolvers<{ applied: boolean }>();
  const sent = Promise.withResolvers<void>();
  write = () => authn.promise;
  const request = vi
    .spyOn(runtime.binding.hostClient, "request")
    .mockImplementation(() => {
      sent.resolve();
      return host.promise;
    });
  return {
    answerWrite: authn.resolve,
    answerHost: host.resolve,
    hostSent: sent.promise,
    request,
  };
}

/**
 * The personal hooks learn their environment's id from the directory read
 * (`environment.list`); a press before it answers sends nothing.
 */
async function directoryRead(): Promise<void> {
  const directoryKey = hostQueryKeys.method<
    HostRpcRegistry,
    "environment.list"
  >(ENVIRONMENT_CLOUD_QUERY_SCOPE, "environment.list", {});
  await waitFor(() =>
    expect(
      client
        .getQueryCache()
        .findAll({ queryKey: directoryKey })
        .some((query) => query.state.status === "success"),
    ).toBe(true),
  );
}

describe("direct saves hand over", () => {
  it("undo waits for authn and then for the host", async () => {
    const { answerWrite, answerHost, hostSent, request } = holdAnswers();
    const { result } = renderHook(() => useEnvironmentUndoMutation(), {
      wrapper,
    });
    await waitFor(() =>
      expect(
        transport.requests.some((r) => r.url.pathname.endsWith("/hosts")),
      ).toBe(true),
    );
    await directoryRead();
    let settled = false;
    const mutation = result.current.mutateAsync({ noticeId }).then((value) => {
      settled = true;
      return value;
    });
    await waitFor(() =>
      expect(
        transport.requests.some((r) => r.url.pathname.endsWith("/undo")),
      ).toBe(true),
    );
    expect(request).not.toHaveBeenCalled();
    answerWrite(jsonResponse(200, { item }));
    await hostSent;
    expect(request).toHaveBeenCalledExactlyOnceWith("environment.readNow", {
      environmentId: "env-personal",
    });
    expect(settled).toBe(false);
    answerHost({ applied: true });
    expect(await mutation).toEqual({ outcome: "saved", revision: 2 });
  });
  it("MCP save waits for authn and then for the host", async () => {
    const { answerWrite, answerHost, hostSent, request } = holdAnswers();
    const { result } = renderHook(
      () => useConfigurationMcpServerSave(() => ({ kind: "none" }), false),
      { wrapper },
    );
    const save = mcpServerSave(
      {
        ...initialMcpServerForm(null),
        name: "example",
        url: "https://example.test",
      },
      null,
      "env-personal",
      null,
    );
    let settled = false;
    const mutation = result.current.mutateAsync(save).then((value) => {
      settled = true;
      return value;
    });
    await waitFor(() =>
      expect(
        transport.requests.some(
          (r) => r.method === "POST" && r.url.pathname.endsWith("/mcp-servers"),
        ),
      ).toBe(true),
    );
    expect(request).not.toHaveBeenCalled();
    answerWrite(jsonResponse(403, {}));
    await hostSent;
    expect(request).toHaveBeenCalledExactlyOnceWith("environment.readNow", {
      environmentId: "env-personal",
    });
    expect(settled).toBe(false);
    answerHost({ applied: true });
    expect(await mutation).toEqual({
      outcome: "forbidden",
      reason: null,
      serverId: null,
      enableOutcome: null,
    });
  });

  it.each(["undo", "mcp"])(
    "%s does not hand over when authn throws",
    async (kind) => {
      write = () => Promise.reject(new Error("offline"));
      const request = vi.spyOn(runtime.binding.hostClient, "request");
      const { result } = renderHook(
        () => ({
          undo: useEnvironmentUndoMutation(),
          mcp: useConfigurationMcpServerSave(() => ({ kind: "none" }), false),
        }),
        { wrapper },
      );
      await directoryRead();
      const run = () => {
        if (kind === "undo")
          return result.current.undo.mutateAsync({ noticeId });
        return result.current.mcp.mutateAsync(
          mcpServerSave(
            {
              ...initialMcpServerForm(null),
              name: "example",
              url: "https://example.test",
            },
            null,
            "env-personal",
            null,
          ),
        );
      };
      await expect(run()).rejects.toBeDefined();
      expect(request).not.toHaveBeenCalled();
    },
  );
});
