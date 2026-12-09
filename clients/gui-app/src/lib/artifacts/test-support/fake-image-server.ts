import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  artifactImageFinishResponseFixtures,
  type CommitArtifactImageResponse,
  type FinishArtifactImageRequest,
  type PrepareArtifactImageResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import type { HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { createAppQueryClient } from "@/lib/query-client";

export const FAKE_IMAGE_SRC = "images/shot.png";
export const FAKE_IMAGE_HASH = "b".repeat(64);

export interface FakeImageServerCall {
  readonly method: "prepare" | "commit" | "abort";
  readonly operationId: string | null;
}

/** A server that takes owed images: it records what it was sent and answers. */
export interface FakeImageServer {
  readonly client: HostClient<HostRpcRegistry>;
  readonly calls: FakeImageServerCall[];
  /** What this server answers a Prepare with; may wait or throw. */
  prepare: () =>
    | PrepareArtifactImageResponse
    | Promise<PrepareArtifactImageResponse>;
  /** What this server answers a commit with; may wait or throw. */
  commit: () =>
    | CommitArtifactImageResponse
    | Promise<CommitArtifactImageResponse>;
}

/** The calls of one method, in the order the server received them. */
export function callsOf(
  server: FakeImageServer,
  method: FakeImageServerCall["method"],
): number {
  return server.calls.filter((call) => call.method === method).length;
}

/**
 * Must be built from the same module instances as the code that calls it: a
 * suite that resets modules builds it after the reset. It holds no copy of
 * the picture, and it tells a missing one from one still arriving, so a
 * presence read answers missing.
 */
export function createFakeImageServer(): FakeImageServer {
  recordNegotiatedHostManifest(mockLocalHostEntry.hostId, {
    "epic.prepareArtifactImage": { major: 1, minor: 0 },
    "epic.finishArtifactImage": { major: 1, minor: 0 },
    "epic.fetchArtifactAttachment": { major: 1, minor: 1 },
  });
  const calls: FakeImageServerCall[] = [];
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "fake-image-request",
    handlers: {
      "epic.prepareArtifactImage": () => {
        calls.push({ method: "prepare", operationId: null });
        return server.prepare();
      },
      "epic.fetchArtifactAttachment": () => ({
        ok: false,
        reason: "missing",
      }),
      "epic.finishArtifactImage": (request: FinishArtifactImageRequest) => {
        calls.push({
          method: request.commit ? "commit" : "abort",
          operationId: request.operationId,
        });
        return request.commit
          ? server.commit()
          : artifactImageFinishResponseFixtures.abort.aborted;
      },
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(createAppQueryClient()),
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger,
    schedulingPolicy: hostRpcSchedulingPolicy,
  });
  const client = spine.createRequester(mockLocalHostEntry);
  client.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok" }),
  );
  const server: FakeImageServer = {
    client,
    calls,
    prepare: () => ({
      ok: true,
      operationId: "op-1",
      attachmentHash: FAKE_IMAGE_HASH,
      mediaType: "image/png",
      src: FAKE_IMAGE_SRC,
    }),
    commit: () => artifactImageFinishResponseFixtures.commit.committed,
  };
  return server;
}
