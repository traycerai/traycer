import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { RequestOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import { prepareRequestPayload } from "@traycer-clients/shared/host-transport/ws-rpc-client";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import type { ListGuiAgentModelsResponse } from "@traycer/protocol/host/index";
import { useGuiHarnessModelsQueryForClient } from "@/hooks/harnesses/use-gui-harness-catalog";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { createAppQueryClient } from "@/lib/query-client";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

const hostBindingMock = vi.hoisted(() => ({
  current: null as { readonly hostClient: unknown } | null,
}));
vi.mock("@/lib/host/runtime", () => ({
  useHostBinding: () => hostBindingMock.current,
  useHostClient: () => hostBindingMock.current?.hostClient ?? null,
  useHostRuntimeClient: () => hostBindingMock.current?.hostClient ?? null,
}));

const CLIENT_CANONICAL: SchemaVersion = { major: 1, minor: 2 };
const LINE_1_1: SchemaVersion = { major: 1, minor: 1 };
const LINE_1_2: SchemaVersion = { major: 1, minor: 2 };

type ListModelsRequest = RequestOfMethod<
  HostRpcRegistry,
  "agent.gui.listModels"
>;

interface HostAtLine {
  readonly wire: ListModelsRequest[];
  readonly Wrapper: (props: { readonly children: ReactNode }) => ReactNode;
  readonly client: HostClient<HostRpcRegistry>;
  readonly queryClient: QueryClient;
}

/**
 * A host negotiating `agent.gui.listModels` at `line`. The request reaches its
 * handler as the client's wire layer leaves it (`prepareRequestPayload`, the
 * projection `WsRpcClient` applies), so a field the line does not carry is
 * gone. The host lists the account named on the wire, else the ambient one.
 */
function hostAtLine(line: SchemaVersion): HostAtLine {
  const queryClient = createAppQueryClient();
  const wire: ListModelsRequest[] = [];
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-models",
      handlers: {
        "agent.gui.listModels": (params): ListGuiAgentModelsResponse => {
          const prepared = prepareRequestPayload<ListModelsRequest>(
            hostRpcRegistry["agent.gui.listModels"],
            CLIENT_CANONICAL,
            line,
            params,
            "req-models",
            "agent.gui.listModels",
          );
          wire.push(prepared.onWirePayload);
          const account = prepared.onWirePayload.profileId ?? "ambient";
          return {
            harnessId: "claude",
            models: [
              {
                harnessId: "claude",
                slug: `model-of-${account}`,
                label: `Model of ${account}`,
                description: null,
                contextWindow: null,
                maxOutputTokens: null,
                defaultReasoningEffort: null,
                supportedReasoningEfforts: [],
                defaultServiceTier: null,
                supportedServiceTiers: [],
                deprecationNotice: null,
                metadata: {},
              },
            ],
          };
        },
      },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  const client = spine.createRequester(mockLocalHostEntry);
  hostBindingMock.current = { hostClient: client };
  useSelectionAuthorityStore.getState().applyKernelSnapshot({
    attached: true,
    preferredHostId: mockLocalHostEntry.hostId,
    targetHostId: mockLocalHostEntry.hostId,
    effectiveHostId: mockLocalHostEntry.hostId,
    leases: [],
    selectionRevision: 1,
  });
  const Wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
  return { wire, Wrapper, client, queryClient };
}

function renderAccounts(host: HostAtLine) {
  const activity = { enabled: true, subscribed: true } as const;
  return renderHook(
    () => ({
      ambient: useGuiHarnessModelsQueryForClient(host.client, "claude", null, {
        ...activity,
        profileId: null,
      }),
      managed: useGuiHarnessModelsQueryForClient(host.client, "claude", null, {
        ...activity,
        profileId: "pro",
      }),
    }),
    { wrapper: host.Wrapper },
  );
}

beforeEach(() => {
  hostBindingMock.current = null;
});

afterEach(() => {
  cleanup();
});

describe("agent.gui.listModels at the negotiated line", () => {
  it("at 1.1 sends a managed profile's request without profileId and shows the one ambient list", async () => {
    const host = hostAtLine(LINE_1_1);
    const view = renderAccounts(host);

    await waitFor(() => {
      expect(view.result.current.managed.data?.models[0]?.slug).toBe(
        "model-of-ambient",
      );
      expect(view.result.current.ambient.data?.models[0]?.slug).toBe(
        "model-of-ambient",
      );
    });
    // Both requests are the 1.1 request: the profile's key never reaches the wire.
    expect(host.wire).toHaveLength(2);
    for (const request of host.wire) {
      expect(request).toStrictEqual({
        harnessId: "claude",
        workingDirectory: null,
      });
    }
  });

  it("at 1.2 lands a managed profile's list in its own cache slot beside the ambient one", async () => {
    const host = hostAtLine(LINE_1_2);
    const view = renderAccounts(host);

    await waitFor(() => {
      expect(view.result.current.managed.data?.models[0]?.slug).toBe(
        "model-of-pro",
      );
      expect(view.result.current.ambient.data?.models[0]?.slug).toBe(
        "model-of-ambient",
      );
    });
    expect(host.wire).toHaveLength(2);
    expect(host.wire.filter((request) => "profileId" in request)).toEqual([
      expect.objectContaining({ harnessId: "claude", profileId: "pro" }),
    ]);
    const slots = host.queryClient
      .getQueryCache()
      .getAll()
      .filter((query) => query.queryKey.includes("agent.gui.listModels"));
    expect(slots).toHaveLength(2);
  });

  it("sends an ambient request byte for byte the same at 1.1 and 1.2", async () => {
    const ambientWire = async (line: SchemaVersion) => {
      const host = hostAtLine(line);
      const view = renderHook(
        () =>
          useGuiHarnessModelsQueryForClient(host.client, "claude", null, {
            enabled: true,
            subscribed: true,
            profileId: null,
          }),
        { wrapper: host.Wrapper },
      );
      await waitFor(() => {
        expect(view.result.current.data?.models).toHaveLength(1);
      });
      cleanup();
      return host.wire;
    };

    const at11 = await ambientWire(LINE_1_1);
    const at12 = await ambientWire(LINE_1_2);

    expect(at12).toStrictEqual(at11);
    expect(at11).toStrictEqual([
      { harnessId: "claude", workingDirectory: null },
    ]);
  });
});
