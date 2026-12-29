/** A task host that answers for one artifact's sharing, and the account asking it. */
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type {
  GetArtifactShareResponse,
  UpdateArtifactShareRequest,
  UpdateArtifactShareResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import { createFixtureSessionHostClient } from "@/__tests__/browser/chat-tree-fixture-session";
import { setArtifactSharingDogfoodEnvironment } from "@/lib/artifacts/artifact-sharing-dogfood";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

export const SHARE_METHODS = [
  "epic.getArtifactShare",
  "epic.updateArtifactShare",
] as const;

export interface ShareHost {
  readonly queryClient: QueryClient;
  /** The session's own client, the one sharing is asked through. */
  readonly client: HostClient<HostRpcRegistry>;
  /** The reads and changes the host was sent, in order. */
  readonly reads: unknown[];
  readonly updates: UpdateArtifactShareRequest[];
  readonly Wrapper: (props: { readonly children: ReactNode }) => ReactNode;
}

/**
 * Signs the account in, in a staging install, and serves `handle`'s task from
 * a host that advertised `methods`.
 */
export function serveArtifactShare(input: {
  readonly handle: OpenedStoreForTest;
  readonly methods: ReadonlyArray<string>;
  readonly read: () =>
    | GetArtifactShareResponse
    | Promise<GetArtifactShareResponse>;
  readonly update: (
    request: UpdateArtifactShareRequest,
  ) => UpdateArtifactShareResponse | Promise<UpdateArtifactShareResponse>;
}): ShareHost {
  setArtifactSharingDogfoodEnvironment("staging");
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "share-owner", username: "Owner" },
  });
  recordNegotiatedHostMethods(mockLocalHostEntry.hostId, input.methods);
  handleHostIds.set(input.handle, mockLocalHostEntry.hostId);
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  const reads: unknown[] = [];
  const updates: UpdateArtifactShareRequest[] = [];
  let requests = 0;
  const client = createFixtureSessionHostClient({
    queryClient,
    requestId: () => `artifact-share-${String(++requests)}`,
    bearerToken: "tok-1",
    handlers: {
      "epic.getArtifactShare": (params) => {
        reads.push(params);
        return input.read();
      },
      "epic.updateArtifactShare": (params) => {
        updates.push(params);
        return input.update(params);
      },
    },
  });
  return {
    queryClient,
    client,
    reads,
    updates,
    Wrapper: (props) => (
      <QueryClientProvider client={queryClient}>
        <EpicSessionContext.Provider value={input.handle}>
          <EpicSessionHostClientContext.Provider value={client}>
            {props.children}
          </EpicSessionHostClientContext.Provider>
        </EpicSessionContext.Provider>
      </QueryClientProvider>
    ),
  };
}
