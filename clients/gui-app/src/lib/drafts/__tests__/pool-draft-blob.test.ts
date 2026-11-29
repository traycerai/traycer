import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  HostClient,
  type HostRequester,
} from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  recordNegotiatedHostManifest,
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { HostRpcRegistry as ProtocolHostRpcRegistry } from "@traycer/protocol/host";
import { AuthService } from "@/lib/auth/auth-service";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { createAppQueryClient } from "@/lib/query-client";
import { putImage } from "@/lib/composer/landing-image-store";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  hostWithholdsDraftBlobs,
  putDraftBlobs,
  resetDraftBlobTransportForTests,
} from "@/lib/drafts/draft-blob-transport";
import type { DraftBlobClient } from "@/lib/drafts/draft-blob-transport";
import {
  capturePoolDraftViewer,
  poolDraftBlobClient,
} from "@/lib/drafts/pool-draft-client";

type Encoder = (bytes: Uint8Array) => Promise<string>;

const fixture = vi.hoisted(() => ({
  hostClient: null as HostClient<ProtocolHostRpcRegistry> | null,
  requester: null as HostRequester<ProtocolHostRpcRegistry> | null,
  auth: null as { getIdentityGeneration: () => number } | null,
}));

const encoder = vi.hoisted(() => ({
  encode: vi.fn<Encoder>(),
  real: null as Encoder | null,
}));

vi.mock("@/lib/host/runtime", async (load) => ({
  ...(await load<typeof import("@/lib/host/runtime")>()),
  getAppHostClientSnapshot: () => fixture.hostClient,
  getHostBindingSnapshot: () => ({ auth: fixture.auth }),
}));
vi.mock("@/lib/host/binding-host-client", async (load) => ({
  ...(await load<typeof import("@/lib/host/binding-host-client")>()),
  resolvePoolTierHostClient: () => fixture.requester,
}));
vi.mock(
  "@traycer-clients/shared/host-client/host-rpc-routing",
  async (load) => ({
    ...(await load<
      typeof import("@traycer-clients/shared/host-client/host-rpc-routing")
    >()),
    readProcessHostRpcTierPlan: () => ({ pool: {} }),
  }),
);
vi.mock("@/lib/composer/image-base64", async (load) => {
  const actual = await load<typeof import("@/lib/composer/image-base64")>();
  encoder.real = actual.bytesToBase64Async;
  encoder.encode.mockImplementation(actual.bytesToBase64Async);
  return { ...actual, bytesToBase64Async: encoder.encode };
});

const OWNER = "pool-blob-owner";
const PNG_BYTES = [137, 80, 78, 71, 13, 10, 26, 10];
let authService: AuthService | null = null;

function pngBytes(): Uint8Array<ArrayBuffer> {
  return new Uint8Array(PNG_BYTES);
}

function signedInAs(userId: string): void {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId, username: userId },
  });
}

function createAuth(): AuthService {
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "https://authn.traycer.invalid",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  const auth = new AuthService({ runnerHost });
  authService = auth;
  fixture.auth = auth;
  return auth;
}

function createPoolClient(
  onPut: (sha256: string) => Promise<{ readonly ok: true }>,
): {
  readonly client: HostRequester<HostRpcRegistry>;
  readonly puts: () => number;
} {
  let puts = 0;
  const queryClient = createAppQueryClient();
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: (() => {
        let request = 0;
        return () => `pool-blob-${++request}`;
      })(),
      handlers: {
        "drafts.putBlob": ({ sha256 }) => {
          puts += 1;
          return onPut(sha256);
        },
      },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "pool-blob-token",
    }),
  );
  const client = spine.createRequester(mockLocalHostEntry);
  fixture.hostClient = spine;
  fixture.requester = client;
  return { client, puts: () => puts };
}

beforeEach(() => {
  installFreshIndexedDb();
  resetDraftBlobTransportForTests();
  resetNegotiatedManifests();
  encoder.encode.mockReset();
  if (encoder.real !== null) encoder.encode.mockImplementation(encoder.real);
  signedInAs(OWNER);
});

afterEach(() => {
  authService?.dispose();
  authService = null;
  resetDraftBlobTransportForTests();
  resetNegotiatedManifests();
  fixture.hostClient = null;
  fixture.requester = null;
  fixture.auth = null;
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

describe("pool draft blob transport", () => {
  it("does not send bytes after the real auth fixture changes incarnation during encoding", async () => {
    const auth = createAuth();
    const bytes = pngBytes();
    const hash = await putImage(bytes);
    const encodedBytes = Promise.withResolvers<Uint8Array>();
    const releaseEncoding = Promise.withResolvers<void>();
    encoder.encode.mockImplementation(async (loadedBytes) => {
      encodedBytes.resolve(loadedBytes);
      await releaseEncoding.promise;
      const realEncoder = encoder.real;
      if (realEncoder === null)
        throw new Error("real byte encoder was not installed");
      return realEncoder(loadedBytes);
    });
    const { puts } = createPoolClient((_sha256) =>
      Promise.resolve({ ok: true }),
    );
    const viewer = capturePoolDraftViewer(OWNER);
    if (viewer === null) throw new Error("pool viewer was not captured");
    const uploading = putDraftBlobs(
      POOL_HOST_ID,
      poolDraftBlobClient(viewer),
      [hash],
      OWNER,
    );

    const readBytes = await encodedBytes.promise;
    expect(Array.from(readBytes)).toEqual(PNG_BYTES);
    const generation = auth.getIdentityGeneration();
    await auth.signOut();
    expect(auth.getIdentityGeneration()).toBe(generation + 1);
    signedInAs(OWNER);
    releaseEncoding.resolve();

    expect(await uploading).toEqual([]);
    expect(puts()).toBe(0);
  });

  it("does not let an old unsupported refusal restore a verdict after the manifest changes", async () => {
    signedInAs(OWNER);
    recordNegotiatedHostMethods(POOL_HOST_ID, ["drafts.list"]);
    const hash = await putImage(new Uint8Array([...PNG_BYTES, 1]));
    const refusal = Promise.withResolvers<{ readonly ok: true }>();
    const handlerStarted = Promise.withResolvers<void>();
    let attempts = 0;
    const { client, puts } = createPoolClient(() => {
      attempts += 1;
      if (attempts === 1) {
        handlerStarted.resolve();
        return refusal.promise;
      }
      return Promise.resolve({ ok: true });
    });
    const directClient: DraftBlobClient = {
      request: (method, params) => client.request(method, params),
      requestWithOptions: (method, params, options) =>
        client.requestWithOptions(method, params, options),
    };
    const originalUpload = putDraftBlobs(
      POOL_HOST_ID,
      directClient,
      [hash],
      OWNER,
    );
    await handlerStarted.promise;
    expect(puts()).toBe(1);

    recordNegotiatedHostManifest(POOL_HOST_ID, {
      "drafts.list": { major: 1, minor: 0 },
      "drafts.putBlob": { major: 1, minor: 0 },
    });
    expect(hostWithholdsDraftBlobs(POOL_HOST_ID)).toBe(false);
    refusal.reject(
      new HostRpcError({
        code: "E_HOST_UNSUPPORTED",
        message: "An older pool connection refused the upload",
        requestId: "pool-blob-old-connection",
        method: "drafts.putBlob",
        fatalDetails: null,
      }),
    );
    expect(await originalUpload).toEqual([]);
    expect(hostWithholdsDraftBlobs(POOL_HOST_ID)).toBe(false);
    const confirmed = await putDraftBlobs(
      POOL_HOST_ID,
      directClient,
      [hash],
      OWNER,
    );
    expect(confirmed).toEqual([hash]);
    expect(puts()).toBe(2);
  });

  it("clears an unsupported refusal when a later manifest advertises blob puts", async () => {
    signedInAs(OWNER);
    recordNegotiatedHostMethods(POOL_HOST_ID, ["drafts.list"]);
    const hash = await putImage(new Uint8Array([...PNG_BYTES, 2]));
    const refusal = Promise.withResolvers<{ readonly ok: true }>();
    const handlerStarted = Promise.withResolvers<void>();
    let attempts = 0;
    const { client, puts } = createPoolClient(() => {
      attempts += 1;
      if (attempts === 1) {
        handlerStarted.resolve();
        return refusal.promise;
      }
      return Promise.resolve({ ok: true });
    });
    const directClient: DraftBlobClient = {
      request: (method, params) => client.request(method, params),
      requestWithOptions: (method, params, options) =>
        client.requestWithOptions(method, params, options),
    };
    const originalUpload = putDraftBlobs(
      POOL_HOST_ID,
      directClient,
      [hash],
      OWNER,
    );
    await handlerStarted.promise;
    expect(puts()).toBe(1);

    refusal.reject(
      new HostRpcError({
        code: "E_HOST_UNSUPPORTED",
        message: "This pool does not advertise blob uploads yet",
        requestId: "pool-blob-unsupported",
        method: "drafts.putBlob",
        fatalDetails: null,
      }),
    );
    expect(await originalUpload).toEqual([]);
    expect(hostWithholdsDraftBlobs(POOL_HOST_ID)).toBe(true);

    recordNegotiatedHostManifest(POOL_HOST_ID, {
      "drafts.list": { major: 1, minor: 0 },
      "drafts.putBlob": { major: 1, minor: 0 },
    });
    expect(hostWithholdsDraftBlobs(POOL_HOST_ID)).toBe(false);
    const confirmed = await putDraftBlobs(
      POOL_HOST_ID,
      directClient,
      [hash],
      OWNER,
    );
    expect(confirmed).toEqual([hash]);
    expect(puts()).toBe(2);
  });
});
