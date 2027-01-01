import { act, renderHook } from "@testing-library/react";
import {
  QueryClient,
  QueryClientProvider,
  queryOptions,
} from "@tanstack/react-query";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { z } from "zod";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { RequestOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type { ProvidersListResponse } from "@traycer/protocol/host/provider-schemas";
import {
  answerHost,
  CODEX_READY,
  createChatCalls,
  deferred,
  deliveryLines,
  mocks,
  mountDroppableStrip,
  resolvePendingCreate,
  SANDBOX_HOST,
  seed,
  SEEDED,
  SEND_ID,
} from "@/components/sandboxes/__tests__/pending-sandbox-send-fixture";
import { pinProfile } from "@/components/providers/__tests__/profile-pin-fixtures";
import { useFirstMessageDefaultProfileId } from "@/hooks/providers/use-first-message-default-profile-id";
import * as providersListQuery from "@/hooks/providers/use-providers-list-query";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { hostQueryKeys } from "@/lib/query-keys";
import {
  FIRST_MESSAGE_READ,
  finishSandboxDelivery,
  markSandboxDeliveryReadiness,
  watchSandboxAccountReads,
} from "@/lib/sandboxes/sandbox-delivery-timing";
import {
  readStagedSandbox,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import { STAGED_NEW_TARGET } from "@/stores/composer/__tests__/staged-sandbox-fixtures";
import {
  PICKED_SETTINGS,
  providerRow,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";

const WORK_PROFILE = pinProfile({
  profileId: "work",
  label: "Work",
  kind: "managed",
  enabled: true,
  authStatus: "authenticated",
  aliases: [],
  personNotice: null,
  terminalOnThisComputer: false,
  otherNames: [],
});

/** Codex signed out on the computer, with the given other accounts. */
function codexList(
  authPending: boolean,
  profiles: readonly (typeof WORK_PROFILE)[],
): ProvidersListResponse {
  return {
    native: null,
    providers: [
      {
        ...providerRow("codex", { status: "installed" }),
        auth: {
          status: authPending ? "unknown" : "unauthenticated",
          badgeText: null,
          label: null,
          detail: null,
        },
        authPending,
        profiles: [...profiles],
      },
    ],
  };
}

/** A real requester for the sandbox, so its reads go through the query cache. */
function providersClient(
  listProviders: (
    params: RequestOfMethod<HostRpcRegistry, "providers.list">,
  ) => Promise<ProvidersListResponse> | ProvidersListResponse,
) {
  const invalidationClient = new QueryClient();
  onTestFinished(() => invalidationClient.clear());
  let requestId = 0;
  const endpoint = { ...mockLocalHostEntry, hostId: SANDBOX_HOST };
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => `read-${String((requestId += 1))}`,
      handlers: { "providers.list": listProviders },
    }),
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: createHostQueryInvalidator(invalidationClient),
    findHostById: (hostId) => (hostId === SANDBOX_HOST ? endpoint : null),
  });
  spine.setRequestContext(
    createRequestContextFixture({
      identity: { userId: "user-1", username: "user-1", providerHandle: null },
      origin: "renderer",
      bearerToken: "synthetic",
    }),
  );
  return spine.createRequester(endpoint);
}

async function advance(milliseconds: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(milliseconds);
  });
}

describe("following a send's account reads", () => {
  it("renders the delivery no more for a list read starting", async () => {
    vi.useFakeTimers();
    // A send that named no model, and no default model answered: the delivery
    // stays before its create, its agent ready, with its list read live.
    seed({ ...SEEDED, send: { settings: { ...PICKED_SETTINGS, model: "" } } });
    answerHost(SANDBOX_HOST, CODEX_READY);
    const held = deferred<ProvidersListResponse>();
    let reads = 0;
    const client = providersClient(() => {
      reads += 1;
      return reads === 1 ? codexList(false, [WORK_PROFILE]) : held.promise;
    });
    const actual = await vi.importActual<typeof providersListQuery>(
      "@/hooks/providers/use-providers-list-query",
    );
    let renders = 0;
    const query = vi
      .spyOn(providersListQuery, "useProvidersListForClient")
      .mockImplementation(function useProviders(_original, activity) {
        renders += 1;
        return actual.useProvidersListForClient(client, activity);
      });
    onTestFinished(() => query.mockRestore());
    const view = mountDroppableStrip();
    await advance(100);
    const queryKey = hostQueryKeys.method<HostRpcRegistry, "providers.list">(
      SANDBOX_HOST,
      "providers.list",
      { native: null },
    );
    const entry = view.client.getQueryCache().find({ queryKey, exact: true });
    expect(entry?.getObserversCount()).toBeGreaterThan(0);
    expect(createChatCalls()).toEqual([]);
    // The delivery renders again on a flush of its own accord in this state, so
    // a read's start is held against the same flush with nothing started.
    await advance(0);
    const beforeIdle = renders;
    await advance(0);
    const idle = renders - beforeIdle;
    const beforeRead = renders;

    await act(async () => {
      void view.client.refetchQueries({ queryKey, exact: true });
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(entry?.state.fetchStatus).toBe("fetching");
    expect(renders - beforeRead).toBe(idle);
  });

  it("names the list read that released a message's account", async () => {
    vi.useFakeTimers();
    const { lines } = deliveryLines();
    seed(SEEDED);
    // The create stays unanswered, so the delivery stays open and its agent
    // ready: a state that watches no read's fetch state of its own.
    const create =
      deferred<Awaited<NonNullable<typeof mocks.createChatDeferred>>>();
    mocks.createChatDeferred = create.promise;
    answerHost(SANDBOX_HOST, CODEX_READY);
    const held = deferred<ProvidersListResponse>();
    let reads = 0;
    const client = providersClient(() => {
      reads += 1;
      return reads === 1 ? codexList(false, [WORK_PROFILE]) : held.promise;
    });
    const actual = await vi.importActual<typeof providersListQuery>(
      "@/hooks/providers/use-providers-list-query",
    );
    const query = vi
      .spyOn(providersListQuery, "useProvidersListForClient")
      .mockImplementation(function useProviders(_original, activity) {
        return actual.useProvidersListForClient(client, activity);
      });
    onTestFinished(() => query.mockRestore());
    const view = mountDroppableStrip();
    await advance(100);
    const queryKey = hostQueryKeys.method<HostRpcRegistry, "providers.list">(
      SANDBOX_HOST,
      "providers.list",
      { native: null },
    );
    await act(async () => {
      void view.client.refetchQueries({ queryKey, exact: true });
      await vi.advanceTimersByTimeAsync(0);
    });

    held.resolve(codexList(false, [WORK_PROFILE]));
    await resolvePendingCreate(create);
    await advance(500);

    expect(lines()).toHaveLength(1);
    const line = z
      .object({
        accountReleasedBy: z.literal("full"),
        accountQueryStartMs: z.number(),
      })
      .parse(lines()[0]);
    expect(line.accountReleasedBy).toBe("full");
  });

  it("renders a message's own filtered read no more for starting again", async () => {
    vi.useFakeTimers();
    recordNegotiatedHostManifest(SANDBOX_HOST, {
      "providers.list": { major: 10, minor: 24 },
    });
    const held = deferred<ProvidersListResponse>();
    let reads = 0;
    const client = providersClient(() => {
      reads += 1;
      return reads === 1 ? codexList(true, [WORK_PROFILE]) : held.promise;
    });
    const queries = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    onTestFinished(() => queries.clear());
    let renders = 0;
    const view = renderHook(
      () => {
        renders += 1;
        return useFirstMessageDefaultProfileId({
          requestId: SEND_ID,
          active: true,
          client,
          hostId: SANDBOX_HOST,
          harnessId: "codex",
          profileId: null,
          accountFollowsDefault: true,
          providers: undefined,
          providerUpdatedAt: 0,
          harnesses: CODEX_READY.harnesses,
          catalogUpdatedAt: 0,
        });
      },
      {
        wrapper: ({ children }) => (
          <QueryClientProvider client={queries}>{children}</QueryClientProvider>
        ),
      },
    );
    await advance(100);
    expect(reads).toBe(1);
    expect(view.result.current.accountSource).toBe("scoped");
    const before = renders;

    await act(async () => {
      void queries.refetchQueries();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(reads).toBe(2);
    expect(renders).toBe(before);
  });

  it("names a message's own filtered read when that one released", async () => {
    const { lines } = deliveryLines();
    const queries = new QueryClient();
    onTestFinished(() => queries.clear());
    const surface = "account-read-surface";
    useStagedSandboxStore.getState().stage(surface, STAGED_NEW_TARGET);
    onTestFinished(() => useStagedSandboxStore.getState().clear(surface));
    const stage = readStagedSandbox(surface);
    if (stage === null) throw new Error("expected a staged sandbox");
    onTestFinished(
      watchSandboxAccountReads(SEND_ID, queries.getQueryCache(), "full-hash"),
    );
    await queries.fetchQuery(
      queryOptions({
        queryKey: [
          ...hostQueryKeys.method<HostRpcRegistry, "providers.list">(
            SANDBOX_HOST,
            "providers.list",
            { native: null },
          ),
          FIRST_MESSAGE_READ,
          SEND_ID,
        ],
        queryFn: () => codexList(false, [WORK_PROFILE]),
      }),
    );
    markSandboxDeliveryReadiness(
      SEND_ID,
      { settingsReady: true, agentReady: true, modelReady: true },
      {
        agents: true,
        providers: true,
        gate: "other",
        accountSource: "scoped",
      },
      stage,
    );
    finishSandboxDelivery(SEND_ID, "delivered");

    expect(lines()).toEqual([
      expect.objectContaining({ accountReleasedBy: "scoped" }),
    ]);
  });
});
