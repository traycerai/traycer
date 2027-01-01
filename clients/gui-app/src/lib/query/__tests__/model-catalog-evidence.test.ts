import { expect, it, onTestFinished } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { AUTHENTICATED_USER_FIXTURE_ID as userId } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { listGuiAgentModelsResponseSchema } from "@traycer/protocol/host/agent/gui/unary-schemas";
import { createAppQueryClient } from "@/lib/query-client";
import { queryKeys } from "@/lib/query-keys";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { buildHostKeyRotationSweep } from "@/lib/host/host-key-rotation-sweep";
import { sandboxHostEntry } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { useAuthStore } from "@/stores/auth/auth-store";
import { currentViewerGeneration } from "@/stores/auth/viewer-generation";
import {
  beginModelCatalogRead,
  shareModelCatalogResult,
  readVerifiedModelCatalog,
} from "../model-catalog-evidence";

it("retires cached and late model evidence on a registration change without refetching the catalog", async () => {
  const hostId = "catalog-host";
  let row = { ...sandboxHostEntry(hostId, null), registrationRevision: "7" };
  const auth = useAuthStore.getState();
  const queryClient = createAppQueryClient();
  useAuthStore.setState({ contextMetadata: { userId, username: userId } });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "catalog",
      handlers: {},
    }),
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (id) => (id === hostId ? row : null),
  });
  onTestFinished(() => {
    spine.getAuthorityRegistry().dispose();
    queryClient.clear();
    useAuthStore.setState(auth);
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "example" }),
  );
  const client = spine.createRequester(row);
  const viewer = { userId, generation: currentViewerGeneration() };
  const method = "agent.gui.listModels";
  const queryKey = queryKeys.hostMethod<HostRpcRegistry, typeof method>(
    hostId,
    method,
    { harnessId: "claude", workingDirectory: null },
  );
  const read = () =>
    readVerifiedModelCatalog({ queryClient, queryKey, hostId, client, viewer });
  const answer = () =>
    listGuiAgentModelsResponseSchema.parse({
      harnessId: "claude",
      models: [],
    });
  const begin = () =>
    beginModelCatalogRead({
      queryClient,
      queryKey,
      client,
      hostId,
      method,
      signal: new AbortController().signal,
    });
  await queryClient.fetchQuery({ queryKey, queryFn: () => begin()(answer()) });
  const late = begin();
  const work = (id: string) =>
    queryKeys.hostMethod<HostRpcRegistry, "worktree.listAllForHost">(
      id,
      "worktree.listAllForHost",
      {
        includeActivity: false,
        activityPaths: null,
        cursor: null,
        limit: null,
        forceRefresh: false,
      },
    );
  for (const id of [hostId, "other"]) queryClient.setQueryData(work(id), []);
  const subscribe = () =>
    buildHostKeyRotationSweep({
      cache: queryClient,
      sweepHostScope: (id) => spine.invalidateHostScopeAfterKeyRotation(id),
    });
  const sweep = subscribe();
  sweep([row]);
  sweep([{ ...row }]);
  expect(read()).toEqual(answer());
  expect(queryClient.getQueryState(work(hostId))?.isInvalidated).toBe(false);
  sweep([]);
  row = { ...row, registrationRevision: "19" };
  expect(read()).toBeUndefined();
  const changed = Promise.withResolvers<void>();
  const stop = queryClient.getQueryCache().subscribe(() => {
    if (queryClient.getQueryState(work(hostId))?.isInvalidated)
      changed.resolve();
  });
  onTestFinished(stop);
  const afterRemount = subscribe();
  afterRemount([row]);
  await changed.promise;
  expect(queryClient.getQueryState(work("other"))?.isInvalidated).toBe(false);
  expect(queryClient.getQueryState(queryKey)?.isInvalidated).toBe(false);
  await queryClient.fetchQuery({
    queryKey,
    queryFn: () => late(answer()),
    staleTime: 0,
    structuralSharing: shareModelCatalogResult,
  });
  expect(read()).toBeUndefined();
});
