import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
} from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  recordNegotiatedStreamMethodVersions,
  resetNegotiatedStreamVersions,
} from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import { HostRuntime } from "@traycer-clients/shared/host-client/host-runtime";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  poolEntry,
  remoteEntry,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  hostRpcRouteOf,
  settleProcessHostRpcTierPlan,
} from "@traycer-clients/shared/host-client/host-rpc-routing";
import { EFFECTIVE_HOST_POST_SESSION_CEILING_MS } from "@traycer-clients/shared/host-selection/selection-authority-engine";
import type { HostFleetEntry } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import { serializeDraftHeadDocument } from "@traycer/protocol/persistence/draft/document";
import { DRAFT_HEAD_SCHEMA_VERSION } from "@traycer/protocol/persistence/draft/version";
import {
  utf8Bytes,
  webCryptoSha256Hex,
} from "@traycer-clients/shared/cloud-chat/bytes";
import {
  landingDocument,
  listDraftsOnHost,
} from "@/lib/drafts/__tests__/draft-listing-test-support";
import { pngBytesOfSize } from "@/lib/composer/__tests__/image-fixtures";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import {
  deleteImageBytesUnchecked,
  getImageBytes,
} from "@/lib/composer/landing-image-store";
import { appendImageAttachmentAtoms } from "@/lib/composer/image-atoms";
import { bytesToBase64 } from "@/lib/composer/image-base64";
import { readCloudDraftImageBytes } from "@/lib/drafts/cloud-draft-image-recovery";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { resetDraftMirrorCoordinatorForTests } from "@/lib/drafts/draft-mirror-coordinator";
import { isComputerNeeded } from "@/hooks/host/use-computer-needed";
import { AuthService } from "@/lib/auth/auth-service";
import { HostDirectoryService } from "@/lib/host/host-directory-service";
import { HostRuntimeContext } from "@/lib/host/runtime";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { readHostServingDecision } from "@/lib/host/serving-decision";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { useHostClient } from "@/lib/host";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  useDerivedEffectiveHostId,
  useEffectiveHostId,
} from "@/hooks/host/use-effective-host-id";
import { useComposerPlacement } from "@/hooks/host/use-composer-placement";
import { PoolDraftsIngestMount } from "@/hooks/drafts/use-pool-drafts";
import { usePoolTierHostClient } from "@/hooks/host/use-pool-tier";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  useHostQuery,
  useHostQueryWithResponseMap,
} from "@/hooks/host/use-host-query";
import { useHostQueries } from "@/hooks/host/use-host-queries";

class PoolRunnerHost extends MockRunnerHost {
  override readonly poolBaseUrl = poolEntry.websocketUrl ?? "";
}

const COMPUTER_A = "computer-a";
const COMPUTER_B = "computer-b";
const CONNECTING = "computer-p";
const INCUMBENT = "incumbent";

function relayComputer(hostId: string): HostFleetEntry {
  return { hostId, kind: "remote", route: "relay", teamOwned: false };
}

interface BatchView {
  readonly settled: boolean;
  readonly computerNeeded: boolean;
  readonly code: string | undefined;
}

const noProviders = { providers: [], native: null };

interface World {
  readonly messenger: MockHostMessenger<HostRpcRegistry>;
  readonly Wrapper: (props: { readonly children: ReactNode }) => ReactNode;
}

/**
 * The app's runtime over the real selection-authority store, with the
 * messenger as the only fake: it records every frame a call would send.
 */
async function mountWorld(computers: ReadonlyArray<string>): Promise<World> {
  settleProcessHostRpcTierPlan(poolEntry);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "req-1",
    handlers: { "providers.list": () => noProviders },
  });
  const runnerHost = new PoolRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "https://authn.traycer.invalid",
    localHost: null,
    hosts: computers.map((hostId) => remoteEntry(hostId, null)),
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: false,
    traycerCli: undefined,
  });
  const auth = new AuthService({ runnerHost });
  const directory = new HostDirectoryService({
    runnerHost,
    remoteFetcher: () =>
      Promise.resolve({
        kind: "hosts",
        entries: computers.map((hostId) => remoteEntry(hostId, null)),
      }),
    onRegistryPollTick: null,
    authContextId: null,
    credentialGeneration: null,
    localHostIdSeeder: null,
  });
  await directory.start();
  await directory.refresh();
  const runtime = new HostRuntime<HostRpcRegistry>({
    runnerHost,
    onHostTokenRenewal: () => undefined,
    registry: hostRpcRegistry,
    messenger,
    singleAttemptMessenger: null,
    requestContextProvider: auth.getRequestContextProvider(),
    directory,
    invalidator: createHostQueryInvalidator(queryClient),
    schedulingPolicy: hostRpcSchedulingPolicy,
    connectionRegistry: null,
    authorityRegistry: null,
    requestCoordinator: null,
    selectedHostId: () => useSelectionAuthorityStore.getState().effectiveHostId,
    servingDecision: () =>
      readHostServingDecision((hostId) => directory.findById(hostId)),
  });
  runtime.start();
  runtime.hostClient.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "test-token",
      identity: {
        userId: "user-1",
        username: "User",
        providerHandle: "user",
      },
    }),
  );
  const binding: HostRuntimeBinding<HostRpcRegistry> = {
    runtime,
    hostClient: runtime.hostClient,
    directory,
    auth,
    hostId: null,
  };
  const Wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <HostRuntimeContext.Provider value={binding}>
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    </HostRuntimeContext.Provider>
  );
  onWorldDispose.push(() => {
    runtime.dispose();
    directory.dispose();
    auth.dispose();
    queryClient.clear();
  });
  return { messenger, Wrapper };
}

const onWorldDispose: Array<() => void> = [];

beforeEach(() => {
  useSelectionAuthorityStore.getState().reset();
});

afterEach(() => {
  cleanup();
  for (const dispose of onWorldDispose.splice(0)) dispose();
});

function useProvidersQuery() {
  const client = useHostClient();
  return useHostQuery({
    client,
    cacheKeyIdentity: undefined,
    method: "providers.list",
    params: { native: null },
    options: null,
  });
}

it("does not render a computer-only provider query for either serving manifest", async () => {
  mountTestSelectionAuthority({
    hosts: [relayComputer(COMPUTER_A)],
    readyComputers: [COMPUTER_A],
  });
  const { Wrapper, messenger } = await mountWorld([COMPUTER_A]);
  onTestFinished(() => {
    resetNegotiatedManifests();
    resetNegotiatedStreamVersions();
  });
  let renders = 0;
  const query = renderHook(
    () => {
      renders += 1;
      return useProvidersQuery();
    },
    { wrapper: Wrapper },
  );
  await waitFor(() => expect(query.result.current.isSuccess).toBe(true));
  const settled = renders;
  act(() => {
    recordNegotiatedStreamMethodVersions(
      COMPUTER_A,
      new Map([["chat.subscribe", { major: 1, minor: 0 }]]),
    );
  });
  act(() => {
    recordNegotiatedHostMethods(COMPUTER_A, ["providers.list"]);
  });
  expect(renders).toBe(settled);
  expect(messenger.calls.map((call) => call.authority.endpoint.hostId)).toEqual(
    [COMPUTER_A],
  );
});

describe("a computer-only read while Traycer cloud serves", () => {
  it("settles at once with computerNeeded and sends nothing when no computer is effective", async () => {
    mountTestSelectionAuthority({ hosts: [] });
    const { messenger, Wrapper } = await mountWorld([]);

    const rendered = renderHook(() => useProvidersQuery(), {
      wrapper: Wrapper,
    });

    await waitFor(() => {
      expect(rendered.result.current.isError).toBe(true);
    });
    expect(rendered.result.current.computerNeeded).toBe(true);
    expect(rendered.result.current.isPending).toBe(false);
    expect(rendered.result.current.error?.code).toBe("E_COMPUTER_NEEDED");
    expect(messenger.calls).toEqual([]);
  });

  it("does the same while the sole fleet computer is only connecting, and never dials it", async () => {
    const authority = mountTestSelectionAuthority({
      hosts: [relayComputer(CONNECTING)],
    });
    const { messenger, Wrapper } = await mountWorld([CONNECTING]);
    expect(authority.snapshot().servingPeer).toEqual({ kind: "pool" });
    expect(authority.snapshot().effectiveHostId).toBe(CONNECTING);

    const rendered = renderHook(() => useProvidersQuery(), {
      wrapper: Wrapper,
    });

    await waitFor(() => {
      expect(rendered.result.current.isError).toBe(true);
    });
    expect(rendered.result.current.computerNeeded).toBe(true);
    expect(rendered.result.current.error?.code).toBe("E_COMPUTER_NEEDED");
    expect(messenger.calls).toEqual([]);
    expect(authority.hasLiveTransport(CONNECTING)).toBe(false);
  });

  it("gives every result of a batch the same computerNeeded", async () => {
    mountTestSelectionAuthority({ hosts: [] });
    const { messenger, Wrapper } = await mountWorld([]);

    const rendered = renderHook(
      () => {
        const client = useHostClient();
        return useHostQueries<
          HostRpcRegistry,
          "providers.list",
          Array<BatchView>
        >({
          client,
          cacheKeyIdentity: undefined,
          requests: [
            { method: "providers.list", params: { native: null } },
            { method: "providers.list", params: { native: null } },
          ],
          options: { enabled: true },
          combine: (results) =>
            results.map((result) => ({
              settled: result.isError,
              computerNeeded: result.computerNeeded,
              code: result.error?.code,
            })),
        });
      },
      { wrapper: Wrapper },
    );

    await waitFor(() => {
      expect(rendered.result.current.every((result) => result.settled)).toBe(
        true,
      );
    });
    expect(
      rendered.result.current.map((result) => result.computerNeeded),
    ).toEqual([true, true]);
    expect(rendered.result.current.map((result) => result.code)).toEqual([
      "E_COMPUTER_NEEDED",
      "E_COMPUTER_NEEDED",
    ]);
    expect(messenger.calls).toEqual([]);
  });
});

describe("sandbox usage reads while the pool or the cloud serves", () => {
  it("never asks for a computer, while a target-host method still does", () => {
    for (const method of [
      "host.usage.sandboxResources",
      "host.usage.sandboxSummary",
    ]) {
      expect(isComputerNeeded(method, POOL_HOST_ID, true)).toBe(false);
      expect(isComputerNeeded(method, null, true)).toBe(false);
    }
    const control = "host.sandbox.repairGuestConfiguration";
    expect(hostRpcRouteOf(control)).toBe("target-host");
    expect(isComputerNeeded(control, POOL_HOST_ID, true)).toBe(true);
  });
});

describe("a failover where one computer serves while another is the target", () => {
  it("sends computer work to the serving computer, which the composer names", async () => {
    const authority = mountTestSelectionAuthority({
      hosts: [
        { ...relayComputer(COMPUTER_A), kind: "local" as const },
        relayComputer(COMPUTER_B),
        relayComputer(INCUMBENT),
      ],
      localHostId: COMPUTER_A,
      readyComputers: [INCUMBENT],
    });
    authority.loseSession(INCUMBENT);
    authority.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS);
    authority.connectComputer(COMPUTER_B);
    authority.finishReturnDamping();
    expect(authority.snapshot().servingPeer).toEqual({
      kind: "computer",
      hostId: COMPUTER_B,
    });
    expect(authority.snapshot().effectiveHostId).toBe(COMPUTER_A);
    const { messenger, Wrapper } = await mountWorld([
      COMPUTER_A,
      COMPUTER_B,
      INCUMBENT,
    ]);

    const rendered = renderHook(
      () => ({
        effective: useEffectiveHostId(),
        derived: useDerivedEffectiveHostId(),
        query: useProvidersQuery(),
        placement: useComposerPlacement(null),
      }),
      { wrapper: Wrapper },
    );

    await waitFor(() => {
      expect(rendered.result.current.query.isSuccess).toBe(true);
    });
    expect(rendered.result.current.effective).toBe(COMPUTER_B);
    expect(rendered.result.current.derived).toBe(COMPUTER_A);
    expect(rendered.result.current.query.computerNeeded).toBe(false);
    expect(
      messenger.calls.map((call) => call.authority.endpoint.hostId),
    ).toEqual([COMPUTER_B]);
    expect(rendered.result.current.placement.target.resolvedHostId).toBe(
      COMPUTER_B,
    );
  });
});

describe("a build with no pool", () => {
  it("reads the store's effective computer in each state it reaches", async () => {
    const authority = mountTestSelectionAuthority({
      hosts: [relayComputer(COMPUTER_A)],
      readyComputers: [COMPUTER_A],
      pool: "disabled",
    });
    const { Wrapper } = await mountWorld([COMPUTER_A]);
    const rendered = renderHook(() => useEffectiveHostId(), {
      wrapper: Wrapper,
    });
    const effectiveInStore = (): string | null =>
      useSelectionAuthorityStore.getState().effectiveHostId;

    expect(effectiveInStore()).toBe(COMPUTER_A);
    expect(rendered.result.current).toBe(effectiveInStore());

    authority.loseSession(COMPUTER_A);
    await waitFor(() => {
      expect(rendered.result.current).toBe(effectiveInStore());
    });
    expect(
      useSelectionAuthorityStore
        .getState()
        .leases.find((lease) => lease.hostId === COMPUTER_A)?.status,
    ).toBe("connecting");
    expect(rendered.result.current).toBe(COMPUTER_A);

    authority.publishFleet([], null);
    await waitFor(() => {
      expect(rendered.result.current).toBeNull();
    });
    expect(effectiveInStore()).toBeNull();
  });
});

const SCOPE_PARAMS = { taskId: "scp_pool" };

function chatsOf<TResponse>(args: { readonly response: TResponse }): TResponse {
  return args.response;
}

describe("the pool's drafts scope", () => {
  beforeEach(() => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-1", username: "User" },
    });
  });
  afterEach(() => {
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    resetDraftMirrorCoordinatorForTests();
    useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  });

  it("does not start the pool draft reader while a computer serves", async () => {
    mountTestSelectionAuthority({
      hosts: [relayComputer(COMPUTER_A)],
      readyComputers: [COMPUTER_A],
    });
    const { messenger, Wrapper } = await mountWorld([COMPUTER_A]);
    const rendered = renderHook(useProvidersQuery, {
      wrapper: ({ children }: { readonly children: ReactNode }) => (
        <Wrapper>
          <PoolDraftsIngestMount />
          {children}
        </Wrapper>
      ),
    });
    await waitFor(() => expect(rendered.result.current.isSuccess).toBe(true));
    expect(messenger.calls.map(({ method }) => method)).toEqual([
      "providers.list",
    ]);
  });

  function useDraftsScopeRead(poolDraftsScopeId: () => string | null) {
    return useHostQueryWithResponseMap({
      client: usePoolTierHostClient(useHostClient()),
      cacheKeyIdentity: undefined,
      method: "epic.listCloudChats",
      params: SCOPE_PARAMS,
      poolDraftsScopeId,
      mapResponse: chatsOf,
      options: null,
    });
  }

  it("asks for the drafts scope again on every render, through the same function", async () => {
    mountTestSelectionAuthority({ hosts: [] });
    const { messenger, Wrapper } = await mountWorld([]);
    messenger.setHandlers({ "epic.listCloudChats": () => ({ chats: [] }) });
    let scope: string | null = null;
    const readScope = () => scope;
    const rendered = renderHook(() => useDraftsScopeRead(readScope), {
      wrapper: Wrapper,
    });
    await waitFor(() => expect(rendered.result.current.isError).toBe(true));
    expect(rendered.result.current.computerNeeded).toBe(true);

    scope = SCOPE_PARAMS.taskId;
    rendered.rerender();
    expect(rendered.result.current.computerNeeded).toBe(false);
    scope = null;
    rendered.rerender();
    expect(rendered.result.current.computerNeeded).toBe(true);
    expect(messenger.calls).toEqual([]);
  });

  it("checks a queued read against the scope function of the latest render", async () => {
    mountTestSelectionAuthority({ hosts: [] });
    const { messenger, Wrapper } = await mountWorld([]);
    messenger.setHandlers({ "epic.listCloudChats": () => ({ chats: [] }) });
    let left = false;
    const scopes: Record<"first" | "second", () => string | null> = {
      first: () => SCOPE_PARAMS.taskId,
      second: () => (left ? null : SCOPE_PARAMS.taskId),
    };
    const rendered = renderHook(
      ({ read }: { readonly read: () => string | null }) =>
        useDraftsScopeRead(read),
      { wrapper: Wrapper, initialProps: { read: scopes.first } },
    );
    await waitFor(() => expect(rendered.result.current.isSuccess).toBe(true));
    expect(messenger.calls).toHaveLength(1);

    rendered.rerender({ read: scopes.second });
    left = true;
    await act(async () => {
      await rendered.result.current.refetch();
    });
    expect(messenger.calls).toHaveLength(1);
  });

  it("reads only offline computers' heads and their images through the pool and refuses ordinary task lists", async () => {
    installFreshIndexedDb();
    mountTestSelectionAuthority({ hosts: [] });
    await listDraftsOnHost([], [], COMPUTER_A);
    const { messenger, Wrapper } = await mountWorld([]);
    const draft = landingDocument("published", 1, "read from the cloud");
    const bytes = pngBytesOfSize(16);
    const hash = await webCryptoSha256Hex(bytes);
    onTestFinished(() => deleteImageBytesUnchecked(hash));
    draft.portable.content = appendImageAttachmentAtoms(
      draft.portable.content,
      [
        {
          id: "image",
          hash,
          fileName: "image.png",
          mimeType: "image/png",
          size: bytes.length,
          b64content: null,
        },
      ],
    );
    draft.portable.blobHashes.push(hash);
    const head = serializeDraftHeadDocument({
      dialect: "draft/v1",
      schemaVersion: DRAFT_HEAD_SCHEMA_VERSION,
      kind: "draft",
      surfaceKind: draft.kind,
      target: draft.target,
      lastTouchedAt: draft.lastTouchedAt,
      hostLocal: { hostId: draft.ownerHostId, workspace: null },
      portable: draft.portable,
    });
    const headSha256 = await webCryptoSha256Hex(utf8Bytes(head));
    const chat: CloudChatSummary = {
      identity: {
        taskId: "scp_pool",
        ownerUserId: "user-1",
        chatId: draft.draftId,
      },
      ownerHostId: draft.ownerHostId,
      createdAt: 1,
      visibility: "private",
      title: null,
      isTitleEditedByUser: false,
      parentChatId: null,
      isArchived: false,
      runSettingsSummary: null,
      metadataUpdatedAt: 1,
      headSha256,
      publishedAt: 1,
      throughRecordSeq: 1,
      isOwnedByViewer: true,
    };
    const live = {
      ...chat,
      identity: { ...chat.identity, chatId: "live" },
      ownerHostId: COMPUTER_A,
    };
    const whole = {
      ...chat,
      identity: { ...chat.identity, chatId: "pool-owned" },
      ownerHostId: POOL_HOST_ID,
      headSha256: "a".repeat(64),
    };
    messenger.setHandlers({
      "drafts.list": () => ({
        drafts: [draft],
        tombstones: [],
        snapshotSeq: 1,
        scopeId: "scp_pool",
      }),
      "epic.listCloudChats": () => ({ chats: [chat, whole, live] }),
      "epic.resolveCloudChatHead": () => ({
        chat,
        outcome: { status: "ok", head, headSha256 },
      }),
      "drafts.readBlob": () => ({
        ok: true,
        bytesBase64: bytesToBase64(bytes),
      }),
    });
    const rendered = renderHook(
      () =>
        useHostQuery({
          client: usePoolTierHostClient(useHostClient()),
          cacheKeyIdentity: undefined,
          method: "epic.listCloudChats",
          params: { taskId: "ordinary-task" },
          options: null,
        }),
      {
        wrapper: ({ children }: { readonly children: ReactNode }) => (
          <Wrapper>
            <PoolDraftsIngestMount />
            {children}
          </Wrapper>
        ),
      },
    );
    await waitFor(() => {
      expect(rendered.result.current.error?.code).toBe("E_COMPUTER_NEEDED");
      expect(useLandingDraftStore.getState().drafts).toMatchObject([
        {
          id: draft.draftId,
          origin: "replica",
          content: draft.portable.content,
        },
      ]);
    });
    expect(rendered.result.current.computerNeeded).toBe(true);
    expect(await readCloudDraftImageBytes(hash, undefined)).toEqual(bytes);
    expect(await getImageBytes(hash)).toEqual(bytes);
    expect(
      messenger.calls.map(({ authority, method, params }) => [
        authority.endpoint.hostId,
        method,
        params,
      ]),
    ).toEqual([
      [POOL_HOST_ID, "drafts.list", {}],
      [POOL_HOST_ID, "epic.listCloudChats", { taskId: "scp_pool" }],
      [POOL_HOST_ID, "epic.resolveCloudChatHead", chat.identity],
      [POOL_HOST_ID, "drafts.readBlob", { sha256: hash }],
    ]);
  });
});
