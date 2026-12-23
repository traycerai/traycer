import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  mockLocalHostEntry,
  mockRemoteHostEntry,
} from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { artifactImageFinishResponseFixtures } from "@traycer/protocol/host/epic/unary-schemas";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import type { HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { createAppQueryClient } from "@/lib/query-client";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  __getOpenEpicRegistryForTests,
} from "@/lib/registries/epic-session-registry";
import { openLoadedEpicSessionAtHost } from "@/lib/registries/test-support/epic-session-swap-test-support";
import { useArtifactImageOperations } from "@/hooks/artifacts/use-artifact-image-operations";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { PrepareArtifactImageRequest } from "@traycer/protocol/host/epic/unary-schemas";

interface RecordedImageRequest {
  readonly method: string;
  readonly request: unknown;
}

function recordingClient(
  entry: HostDirectoryEntry,
  requests: RecordedImageRequest[],
  requestId: () => string,
  messengers: MockHostMessenger<HostRpcRegistry>[],
): HostClient<HostRpcRegistry> {
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId,
    handlers: {
      "epic.prepareArtifactImage": (request: PrepareArtifactImageRequest) => {
        requests.push({ method: "prepare", request });
        return {
          ok: true as const,
          operationId: "prepared-op",
          attachmentHash: "a".repeat(64),
          mediaType: "image/png" as const,
          src: "images/synthetic.png",
        };
      },
      "epic.finishArtifactImage": (request) => {
        requests.push({
          method: request.commit ? "commit" : "abort",
          request,
        });
        return request.commit
          ? artifactImageFinishResponseFixtures.commit.committed
          : artifactImageFinishResponseFixtures.abort.aborted;
      },
    },
  });
  messengers.push(messenger);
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
      bearerToken: "synthetic",
    }),
  );
  return client.createRequester(entry);
}

function sessionTree(
  handle: OpenEpicStoreHandle,
  client: HostClient<HostRpcRegistry>,
  children: ReactNode,
) {
  return (
    <QueryClientProvider client={queryClient}>
      <EpicSessionContext.Provider value={handle}>
        <EpicSessionHostClientContext.Provider value={client}>
          {children}
        </EpicSessionHostClientContext.Provider>
      </EpicSessionContext.Provider>
    </QueryClientProvider>
  );
}

const queryClient: QueryClient = createAppQueryClient();
const methods = ["epic.prepareArtifactImage", "epic.finishArtifactImage"];
const openedHandles: OpenEpicStoreHandle[] = [];

afterEach(() => {
  cleanup();
  queryClient.clear();
  openedHandles.splice(0).forEach((handle) => handle.dispose());
  __getOpenEpicRegistryForTests().disposeAll();
});

describe("useArtifactImageOperations requester capture", () => {
  it("sends each operation to the client it names, and keys Finish by its operation", async () => {
    recordNegotiatedHostMethods(mockLocalHostEntry.hostId, methods);
    recordNegotiatedHostMethods(mockRemoteHostEntry.hostId, methods);
    const localHandle = openLoadedEpicSessionAtHost(
      "image-requester",
      mockLocalHostEntry.hostId,
    );
    const remoteHandle = openLoadedEpicSessionAtHost(
      "image-requester",
      mockRemoteHostEntry.hostId,
    );
    openedHandles.push(localHandle, remoteHandle);
    const localRequests: RecordedImageRequest[] = [];
    const remoteRequests: RecordedImageRequest[] = [];
    const localMessengers: MockHostMessenger<HostRpcRegistry>[] = [];
    const remoteMessengers: MockHostMessenger<HostRpcRegistry>[] = [];
    const localClient = recordingClient(
      mockLocalHostEntry,
      localRequests,
      () => "local-request",
      localMessengers,
    );
    const remoteClient = recordingClient(
      mockRemoteHostEntry,
      remoteRequests,
      () => "remote-request",
      remoteMessengers,
    );
    let activeHandle = localHandle;
    let activeClient = localClient;
    const { result, rerender } = renderHook(
      () => useArtifactImageOperations("image-requester"),
      {
        wrapper: ({ children }) =>
          sessionTree(activeHandle, activeClient, children),
      },
    );
    const before = result.current;
    expect(before.client).toBe(localClient);
    activeHandle = remoteHandle;
    activeClient = remoteClient;
    rerender();
    const operations = result.current;
    expect(operations.client).toBe(remoteClient);

    await act(async () => {
      await operations.prepareBytes(localClient, new Uint8Array([1, 2, 3]));
      await operations.commit(
        localClient,
        "spec-image-requester",
        "prepared-op",
        0,
      );
      await operations.abort(
        remoteClient,
        "spec-image-requester",
        "prepared-op",
      );
    });

    expect(localRequests.map(({ method }) => method)).toEqual([
      "prepare",
      "commit",
    ]);
    expect(remoteRequests.map(({ method }) => method)).toEqual(["abort"]);
    expect(localRequests[0]?.request).toMatchObject({
      epicId: "image-requester",
      source: { kind: "bytes" },
    });
    const keyOf = (
      messengers: MockHostMessenger<HostRpcRegistry>[],
      method: string,
    ): string | null | undefined =>
      messengers
        .flatMap((messenger) => messenger.calls)
        .find((call) => call.method === method)?.idempotencyKey;
    expect(keyOf(localMessengers, "epic.finishArtifactImage")).toBe(
      "artifact-image:prepared-op:commit:0",
    );
    expect(keyOf(remoteMessengers, "epic.finishArtifactImage")).toBe(
      "artifact-image:prepared-op:abort",
    );
  });
});
