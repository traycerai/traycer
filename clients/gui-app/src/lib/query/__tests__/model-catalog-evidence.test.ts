import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import { createAppQueryClient } from "@/lib/query-client";
import {
  beginModelCatalogRead,
  readVerifiedModelCatalog,
  shareModelCatalogResult,
} from "@/lib/query/model-catalog-evidence";
import { markModelCatalogInvalidationsTracked } from "@/lib/query/model-catalog-invalidation";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { currentViewerGeneration } from "@/stores/auth/viewer-generation";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { registrationTestDirectory } from "@/lib/host/test-support/registration-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  pqKeyWire,
  staticKeyHex,
} from "@traycer-clients/shared/test-fixtures/pq-public-keys";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import {
  listGuiAgentModelsResponseSchema,
  type ListGuiAgentModelsResponse,
} from "@traycer/protocol/host/agent/gui/unary-schemas";

const hostId = "catalog-registration-host";
const queryKey = hostQueryKeys.method(hostId, "agent.gui.listModels", {
  harnessId: "claude",
  workingDirectory: null,
  profileId: null,
});

function answer(label: string): ListGuiAgentModelsResponse {
  return listGuiAgentModelsResponseSchema.parse({
    harnessId: "claude",
    models: [
      {
        harnessId: "claude",
        slug: label,
        label,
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
  });
}

describe("model catalog registration evidence", () => {
  afterEach(() => {
    useAuthStore.getState().setSignedOut();
  });

  it("keeps structural sharing within a registration and rejects a late success after 7 to 12", async () => {
    useAuthStore.getState().setSignedIn(
      {
        userId: "catalog-viewer",
        userName: "Viewer",
        email: "viewer@example.test",
      },
      { userId: "catalog-viewer", username: "Viewer" },
      [],
    );
    const original = {
      ...remoteEntry(hostId, null),
      publicKey: staticKeyHex(`${hostId}-same-s`),
      pqPublicKey: pqKeyWire(`${hostId}-same-k`),
      registrationRevision: "7",
      websocketUrl: "wss://relay.example.test/attach",
    };
    const newer = { ...original, registrationRevision: "12" };
    const listings = [original, newer];
    const directory = registrationTestDirectory(() => {
      const entry = listings.shift();
      if (entry === undefined) throw new Error("No catalog directory listing");
      return Promise.resolve({ kind: "hosts", entries: [entry] });
    });
    onTestFinished(() => directory.dispose());
    await directory.start();
    const initial = directory.findById(hostId);
    if (initial === null || initial.kind !== "remote")
      throw new Error("Expected the catalog host in the directory");
    const queryClient = createAppQueryClient();
    markModelCatalogInvalidationsTracked(queryClient);
    queryClient.setQueryDefaults(queryKey, {
      structuralSharing: shareModelCatalogResult,
    });
    const client = new HostClient({
      registry: hostRpcRegistry,
      invalidator: { invalidateHostScope: () => undefined },
      findHostById: (id) => directory.findById(id),
      messenger: new MockHostMessenger({
        registry: hostRpcRegistry,
        requestId: () => "model-catalog-evidence",
        handlers: {},
      }),
    });
    onTestFinished(() => {
      client.getAuthorityRegistry().dispose();
      queryClient.clear();
    });
    client.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "catalog-token",
        identity: {
          userId: "catalog-viewer",
          username: "Viewer",
          providerHandle: null,
        },
      }),
    );
    queryClient.setQueryData(queryKey, answer("placeholder"));
    const requester = client.createRequester(initial);
    const controller = new AbortController();
    const viewer = {
      userId: "catalog-viewer",
      generation: currentViewerGeneration(),
    };
    const accepted = beginModelCatalogRead({
      method: "agent.gui.listModels",
      client: requester,
      hostId,
      queryClient,
      queryKey,
      signal: controller.signal,
    });
    const rawFirst = answer("first");
    const first = accepted(rawFirst);
    expect(first).not.toBe(rawFirst);
    queryClient.setQueryData(queryKey, first);
    const sameRegistration = beginModelCatalogRead({
      method: "agent.gui.listModels",
      client: requester,
      hostId,
      queryClient,
      queryKey,
      signal: new AbortController().signal,
    })(answer("first"));
    const shared = shareModelCatalogResult(first, sameRegistration);
    expect(shared).toBe(first);
    expect(
      readVerifiedModelCatalog({
        queryClient,
        queryKey,
        hostId,
        client: requester,
        viewer,
      }),
    ).toBe(first);

    const late = beginModelCatalogRead({
      method: "agent.gui.listModels",
      client: requester,
      hostId,
      queryClient,
      queryKey,
      signal: new AbortController().signal,
    });
    await directory.refresh();
    const current = directory.findById(hostId);
    if (current === null || current.kind !== "remote")
      throw new Error("Expected the updated catalog host in the directory");
    const currentRequester = client.createRequester(current);
    const newResult = beginModelCatalogRead({
      method: "agent.gui.listModels",
      client: currentRequester,
      hostId,
      queryClient,
      queryKey,
      signal: new AbortController().signal,
    })(answer("current"));
    const lateResult = late(answer("late"));
    queryClient.setQueryData(queryKey, lateResult);
    expect(
      readVerifiedModelCatalog({
        queryClient,
        queryKey,
        hostId,
        client: currentRequester,
        viewer,
      }),
    ).toBeUndefined();
    queryClient.setQueryData(
      queryKey,
      shareModelCatalogResult(lateResult, newResult),
    );
    expect(
      readVerifiedModelCatalog({
        queryClient,
        queryKey,
        hostId,
        client: currentRequester,
        viewer,
      }),
    ).toBe(newResult);
  });
});
