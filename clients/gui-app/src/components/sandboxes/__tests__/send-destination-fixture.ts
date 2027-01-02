import { transport } from "./send-transport-fixture";
import { vi, onTestFinished } from "vitest";
import type { HostDirectoryService } from "@/lib/host/host-directory-service";
import { resetNegotiatedStreamVersions } from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import { hostRpcRegistry } from "@traycer/protocol/host";
import {
  createHostTokenSource,
  createMemoryHostTokenPersistence,
} from "@traycer-clients/shared/auth/host-token-source";
import { DefaultRequestContextProvider } from "@traycer-clients/shared/auth/request-context-provider";
import { SelectionEvidenceKernel } from "@traycer-clients/shared/host-selection/selection-evidence-kernel";
import { silentAuthorityLog } from "@traycer-clients/shared/host-selection/selection-authority-engine";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import { mountReturnWatch } from "@/lib/host/return-watch";
import * as owners from "@/lib/host/host-owner";
import {
  clearSessionCreatedEpics,
  markEpicCreatedThisSession,
} from "@/lib/epics/session-created-epics";
import {
  __getOpenEpicRegistryForTests,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";

export function watchDestination(
  directory: HostDirectoryService,
  userId: string,
) {
  const kernel = new SelectionEvidenceKernel({
    client: {
      attach: () => Promise.reject(new Error("unexpected attachment")),
      reportEvidence: () => Promise.resolve(),
      onSelectionChanged: () => ({ dispose: () => undefined }),
      onLeasesChanged: () => ({ dispose: () => undefined }),
      onReattachRequired: () => ({ dispose: () => undefined }),
    },
    now: Date.now,
    log: silentAuthorityLog,
  });
  const requestContextProvider = new DefaultRequestContextProvider({
    origin: "renderer",
  });
  const context = createRequestContextFixture({
    origin: "renderer",
    bearerToken: "token",
  });
  vi.spyOn(requestContextProvider, "current").mockReturnValue({
    ...context,
    identity: { ...context.identity, userId },
  });
  const watch = mountReturnWatch({
    kernel,
    directory,
    requestContextProvider,
    awakeChatSandboxes: {
      read: () => new Set(),
      subscribe: () => () => undefined,
    },
    registry: hostRpcRegistry,
    auth: {
      revalidateForReconnect: () =>
        Promise.reject(new Error("unexpected reconnect")),
    },
    authnBaseUrl: "https://authn.traycer.invalid",
    hostTokens: createHostTokenSource({
      persistence: createMemoryHostTokenPersistence(),
      mint: () => Promise.resolve({ kind: "no-sign-in" }),
      signIn: null,
      now: Date.now,
    }),
    requestId: () => "request-1",
  });
  onTestFinished(() => {
    watch.dispose();
    kernel.dispose();
  });
}

export function publishedTask(
  epicId: string,
  userId: string,
  originHostId: string,
) {
  const registry = __getOpenEpicRegistryForTests();
  const handle = registry.acquire(epicId, () =>
    openStoreForTest({
      epicId: epicId,
      userId,
      factories: silentLaneFactories(),
      writeCommand: null,
    }),
  );
  handleHostIds.set(handle, originHostId);
  markEpicCreatedThisSession(epicId, originHostId);
  handle.store.setState({
    snapshotLoaded: true,
    hostTransportStatus: "open",
    cloudSyncStatus: "connected",
    permissionRole: "owner",
    statusAuthorityEpoch: "published",
    durabilityStatus: "cloud",
  });
  vi.spyOn(owners, "readHostOwner").mockReturnValue({
    kind: "user",
    id: userId,
  });
  const stream = new FakeStreamClient(true);
  transport.open.mockReturnValue({
    wsStreamClient: stream,
    close: transport.closeStatus,
  });
  onTestFinished(() => {
    registry.release(epicId, "discard", null);
    clearSessionCreatedEpics();
    resetNegotiatedStreamVersions();
  });
  return { subscribe: vi.spyOn(stream, "subscribe") };
}
export { transport };
