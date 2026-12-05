import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { act, cleanup, render } from "@testing-library/react";
import { use, useEffect, type ReactNode } from "react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  mockLocalHostEntry,
  mockRemoteHostEntry,
} from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { resetHostConnectionRegistryForTest } from "@traycer-clients/shared/host-client/host-connection-registry";
import type {
  StreamCloseReason,
  StreamConnectionStatus,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { ListGuiAgentModelsResponse } from "@traycer/protocol/host/index";
import { DEFAULT_PROVIDER_NATIVE_CAPABILITIES } from "@traycer/protocol/host/provider-native-schemas";
import type {
  ProviderCliState,
  ProviderId,
  ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import { useSurfaceHostStreamBinding } from "@/hooks/host/use-surface-host-stream-binding";
import { useGuiHarnessModelsQueryForClient } from "@/hooks/harnesses/use-gui-harness-catalog";
import {
  useCachedProviderProfilesReader,
  type CachedProviderProfilesReader,
} from "@/hooks/providers/use-cached-providers-list";
import { useProviderUpdateForClient } from "@/hooks/providers/use-provider-update";
import { useProvidersListForClient } from "@/hooks/providers/use-providers-list-query";
import { useSandboxDefaultModel } from "@/hooks/sandboxes/use-sandbox-default-model";
import { useHostQueries } from "@/hooks/host/use-host-queries";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { StreamRuntimeContext } from "@/lib/host/stream-runtime-context";
import { hostQueryKeys } from "@/lib/query-keys";
import { createAppQueryClient } from "@/lib/query-client";
import {
  ProvidersChangedDefaultHostMount,
  ProvidersChangedStreamMount,
} from "@/providers/providers-changed-stream-mount";

interface OpenedStream {
  readonly hostId: string;
  readonly emitChanged: (providerId: ProviderId) => void;
  readonly emitStatus: (
    status: StreamConnectionStatus,
    reason: StreamCloseReason | null,
  ) => void;
  closed: boolean;
}

// The transport boundary for streams: a `ProvidersChangedStreamClient` that
// records which computer's stream it was opened over and lets a test deliver
// `changed` on it.
const streams = vi.hoisted((): { readonly opened: Array<OpenedStream> } => ({
  opened: [],
}));

vi.mock(
  "@traycer-clients/shared/host-transport/providers-changed-stream-client",
  () => ({
    ProvidersChangedStreamClient: class {
      private readonly stream: OpenedStream;
      constructor(options: {
        readonly wsStreamClient: { readonly hostId: string };
        readonly onChanged: (providerId: ProviderId) => void;
        readonly onConnectionStatus: (
          status: StreamConnectionStatus,
          reason: StreamCloseReason | null,
        ) => void;
      }) {
        this.stream = {
          hostId: options.wsStreamClient.hostId,
          emitChanged: options.onChanged,
          emitStatus: options.onConnectionStatus,
          closed: false,
        };
        streams.opened.push(this.stream);
      }

      close(): void {
        this.stream.closed = true;
      }
    },
  }),
);

// One stable fake binding per computer, as the real per-host binding is.
vi.mock("@/hooks/host/use-surface-host-stream-binding", () => {
  const bindings = new Map<
    string,
    {
      readonly wsStreamClient: { readonly hostId: string };
      readonly hostId: string;
      readonly retain: null;
    }
  >();
  return {
    useSurfaceHostStreamBinding: (hostId: string | null) => {
      if (hostId === null) return null;
      let binding = bindings.get(hostId);
      if (binding === undefined) {
        binding = { wsStreamClient: { hostId }, hostId, retain: null };
        bindings.set(hostId, binding);
      }
      return binding;
    },
  };
});

vi.mock("@/lib/host/stream-runtime-context", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/host/stream-runtime-context")>();
  return {
    ...actual,
    useWsStreamClient: () =>
      use(actual.StreamRuntimeContext)?.wsStreamClient ?? null,
    useStreamHostId: () => use(actual.StreamRuntimeContext)?.hostId ?? null,
    useStreamMethodSupport: () => "supported",
  };
});

const ACTIVE = { enabled: true, subscribed: true };
const COMPUTER_A = mockLocalHostEntry;
const COMPUTER_B = mockRemoteHostEntry;

type HeldMethod = "providers.list" | "agent.gui.listModels";

interface Computer {
  readonly client: HostClient<HostRpcRegistry>;
  readonly entry: HostDirectoryEntry;
  readonly requestCount: (method: HeldMethod) => number;
  /** Resolves once this computer's transport has been asked `count` times. */
  readonly asked: (method: HeldMethod, count: number) => Promise<void>;
  readonly answerList: (request: number, label: string) => Promise<void>;
  /** The update requests this computer's host received, in arrival order. */
  readonly received: ReadonlyArray<string>;
  /** Resolves once the host has received `request`. */
  readonly receivedRequest: (request: string) => Promise<void>;
  /** The account each model read named (`null`: the harness-wide catalog). */
  readonly modelReads: ReadonlyArray<string | null>;
  readonly answerModels: (request: number, slug: string) => Promise<void>;
}

function providerState(label: string): ProviderCliState {
  return {
    providerId: "claude-code",
    packId: "claude-code",
    enabled: true,
    disabledBy: null,
    nativeCapabilities: DEFAULT_PROVIDER_NATIVE_CAPABILITIES,
    selected: { kind: "bundled" },
    candidates: [],
    auth: {
      status: "authenticated",
      badgeText: null,
      label: null,
      detail: null,
    },
    authPending: false,
    checkedAt: null,
    apiKey: { supported: false, configured: false, source: null },
    terminalAgentArgs: "",
    envOverrides: [],
    loginCapability: null,
    availabilityPending: false,
    profiles: [
      {
        profileId: "ambient",
        enabled: true,
        kind: "ambient",
        authType: "oauth",
        label,
        auth: {
          status: "authenticated",
          badgeText: null,
          label: null,
          detail: null,
        },
        identity: null,
        usageUpdatedAt: null,
        rateLimitStatus: "ok",
        rateLimitLimitedScopes: null,
        duplicateOfProfileId: null,
        accentColor: null,
        ambientDriftNotice: null,
      },
    ],
  };
}

async function inAct(run: () => void): Promise<void> {
  await act(() => {
    run();
    return Promise.resolve();
  });
}

function listOf(label: string): ProvidersListResponse {
  return { providers: [providerState(label)], native: null };
}

function modelsOf(slug: string): ListGuiAgentModelsResponse {
  return {
    harnessId: "claude",
    models: [
      {
        harnessId: "claude",
        slug,
        label: slug,
        description: null,
        contextWindow: null,
        maxOutputTokens: null,
        defaultReasoningEffort: null,
        supportedReasoningEfforts: [],
        defaultServiceTier: null,
        supportedServiceTiers: [],
        metadata: {},
      },
    ],
  };
}

/**
 * A computer whose host answers only when the test says so. Every request is
 * recorded in arrival order, so "the request begun after the event" is the
 * one with the higher number.
 */
function createComputer(
  entry: HostDirectoryEntry,
  queryClient: QueryClient,
): Computer {
  const lists: Array<(response: ProvidersListResponse) => void> = [];
  const models: Array<(response: ListGuiAgentModelsResponse) => void> = [];
  const waiters: Array<{
    readonly check: () => boolean;
    readonly done: () => void;
  }> = [];
  const settleWaiters = (): void => {
    for (const waiter of [...waiters]) {
      if (!waiter.check()) continue;
      waiters.splice(waiters.indexOf(waiter), 1);
      waiter.done();
    }
  };
  const received: Array<string> = [];
  const modelReads: Array<string | null> = [];
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) => (hostId === entry.hostId ? entry : null),
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => `req-${entry.hostId}-${String(Math.random())}`,
      handlers: {
        "providers.list": () =>
          new Promise<ProvidersListResponse>((resolve) => {
            lists.push(resolve);
            settleWaiters();
          }),
        "providers.refreshPackDiscovery": (params) => {
          received.push(`check ${params.packId}`);
          settleWaiters();
          return { result: { ok: true, outcome: "moved" } };
        },
        "providers.ensurePack": (params) => {
          received.push(`update ${params.providerId}`);
          settleWaiters();
          return {
            managedInstallState: {
              status: "downloading",
              percent: 10,
              version: "2",
            },
          };
        },
        "agent.gui.listModels": (params) =>
          new Promise<ListGuiAgentModelsResponse>((resolve) => {
            models.push(resolve);
            modelReads.push(params.profileId ?? null);
            settleWaiters();
          }),
      },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  const requestCount = (method: HeldMethod): number =>
    method === "providers.list" ? lists.length : models.length;
  return {
    client: spine.createRequester(entry),
    entry,
    requestCount,
    received,
    modelReads,
    receivedRequest: (request) =>
      received.includes(request)
        ? Promise.resolve()
        : new Promise<void>((done) => {
            waiters.push({ check: () => received.includes(request), done });
          }),
    asked: (method, count) =>
      requestCount(method) >= count
        ? Promise.resolve()
        : new Promise<void>((done) => {
            waiters.push({ check: () => requestCount(method) >= count, done });
          }),
    answerList: async (request, label) => {
      await inAct(() => {
        lists[request - 1]?.(listOf(label));
      });
    },
    answerModels: async (request, slug) => {
      await inAct(() => {
        models[request - 1]?.(modelsOf(slug));
      });
    },
  };
}

/** The window's app-wide stream, bound to its default computer. */
function WindowDefault(props: {
  readonly hostId: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <StreamRuntimeContext value={useSurfaceHostStreamBinding(props.hostId)}>
      {props.children}
    </StreamRuntimeContext>
  );
}

/** What a mounted reader last rendered. */
class Seen {
  label: string | undefined = undefined;
  slug: string | undefined = undefined;
  readonly listeners = new Set<() => void>();

  record(field: "label" | "slug", value: string | undefined): void {
    this[field] = value;
    for (const listener of [...this.listeners]) listener();
  }
}

/** Resolves once what the readers rendered satisfies `matches`. */
function until(seen: Seen, matches: () => boolean): Promise<void> {
  return new Promise((resolve) => {
    const check = (): void => {
      if (!matches()) return;
      seen.listeners.delete(check);
      resolve();
    };
    seen.listeners.add(check);
    check();
  });
}

function ListReader(props: {
  readonly computer: Computer;
  readonly seen: Seen;
}): ReactNode {
  const label = useProvidersListForClient(props.computer.client, ACTIVE).data
    ?.providers[0]?.profiles[0]?.label;
  useEffect(() => {
    props.seen.record("label", label);
  }, [label, props.seen]);
  return null;
}

function ModelsReader(props: {
  readonly computer: Computer;
  readonly seen: Seen;
}): ReactNode {
  const slug = useGuiHarnessModelsQueryForClient(
    props.computer.client,
    "claude",
    null,
    { ...ACTIVE, profileId: null },
  ).data?.models[0]?.slug;
  useEffect(() => {
    props.seen.record("slug", slug);
  }, [slug, props.seen]);
  return null;
}

function BatchedModelsReader(props: {
  readonly computer: Computer;
  readonly seen: Seen;
}): ReactNode {
  const result = useHostQueries<HostRpcRegistry, "agent.gui.listModels">({
    client: props.computer.client,
    cacheKeyIdentity: undefined,
    requests: [
      {
        method: "agent.gui.listModels",
        params: { harnessId: "claude", workingDirectory: null },
      },
    ],
    options: { enabled: true, subscribed: true },
  })[0]?.data?.models[0]?.slug;
  useEffect(() => {
    props.seen.record("slug", result);
  }, [result, props.seen]);
  return null;
}

/** One window: the app-wide stream on its default computer, ONE mount, and the readers. */
function Window(props: {
  readonly queryClient: QueryClient;
  readonly defaultHostId: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <QueryClientProvider client={props.queryClient}>
      <WindowDefault hostId={props.defaultHostId}>
        <ProvidersChangedDefaultHostMount />
        <ProvidersChangedStreamMount />
        {props.children}
      </WindowDefault>
    </QueryClientProvider>
  );
}

function renderWindow(
  queryClient: QueryClient,
  children: ReactNode,
): { readonly show: (next: ReactNode) => void } {
  const view = render(
    <Window queryClient={queryClient} defaultHostId={COMPUTER_A.hostId}>
      {children}
    </Window>,
  );
  return {
    show: (next) => {
      view.rerender(
        <Window queryClient={queryClient} defaultHostId={COMPUTER_A.hostId}>
          {next}
        </Window>,
      );
    },
  };
}

function newSeen(): Seen {
  return new Seen();
}

function streamsFor(hostId: string): ReadonlyArray<OpenedStream> {
  return streams.opened.filter((stream) => stream.hostId === hostId);
}

function liveStreamFor(hostId: string): OpenedStream {
  const stream = streamsFor(hostId).find((candidate) => !candidate.closed);
  if (stream === undefined) throw new Error(`no live stream for ${hostId}`);
  return stream;
}

describe(
  "providers.changed follows the computer a list is read from",
  { timeout: 5_000 },
  () => {
    afterEach(() => {
      cleanup();
      resetHostConnectionRegistryForTest();
      streams.opened.length = 0;
    });

    it("re-reads another computer's list when that computer's change arrives, and leaves the default computer's list alone", async () => {
      const queryClient = createAppQueryClient();
      const a = createComputer(COMPUTER_A, queryClient);
      const b = createComputer(COMPUTER_B, queryClient);
      const seenA = newSeen();
      const seenB = newSeen();
      renderWindow(
        queryClient,
        <>
          <ListReader computer={a} seen={seenA} />
          <ListReader computer={b} seen={seenB} />
        </>,
      );
      await a.asked("providers.list", 1);
      await b.asked("providers.list", 1);
      await a.answerList(1, "A account");
      await b.answerList(1, "B before");
      await until(seenA, () => seenA.label === "A account");
      await until(seenB, () => seenB.label === "B before");

      await inAct(() => {
        liveStreamFor(COMPUTER_B.hostId).emitChanged("claude-code");
      });
      await b.asked("providers.list", 2);
      await b.answerList(2, "B after");
      await until(seenB, () => seenB.label === "B after");

      expect(seenB.label).toBe("B after");
      expect(a.requestCount("providers.list")).toBe(1);
      expect(seenA.label).toBe("A account");
    });

    it("opens one subscription for a computer however many readers it has, and closes it with the last", () => {
      const queryClient = createAppQueryClient();
      const b = createComputer(COMPUTER_B, queryClient);
      const window = renderWindow(
        queryClient,
        <>
          <ListReader computer={b} seen={newSeen()} />
          <ListReader computer={b} seen={newSeen()} />
        </>,
      );
      expect(streamsFor(COMPUTER_B.hostId)).toHaveLength(1);

      window.show(<ListReader computer={b} seen={newSeen()} />);
      expect(streamsFor(COMPUTER_B.hostId)).toHaveLength(1);
      expect(liveStreamFor(COMPUTER_B.hostId)).toBeDefined();

      window.show(null);
      expect(
        streamsFor(COMPUTER_B.hostId).every((stream) => stream.closed),
      ).toBe(true);
    });

    it("keeps the default computer subscribed with no list reader, and refreshes its cached lists on change", async () => {
      const queryClient = createAppQueryClient();
      const key = hostQueryKeys.method<HostRpcRegistry, "providers.list">(
        COMPUTER_A.hostId,
        "providers.list",
        { native: null },
      );
      queryClient.setQueryData(key, listOf("A account"));
      const view = render(
        <QueryClientProvider client={queryClient}>
          <WindowDefault hostId={COMPUTER_A.hostId}>
            <ProvidersChangedDefaultHostMount />
            <ProvidersChangedStreamMount />
          </WindowDefault>
        </QueryClientProvider>,
      );

      expect(streamsFor(COMPUTER_A.hostId)).toHaveLength(1);
      await inAct(() => {
        liveStreamFor(COMPUTER_A.hostId).emitChanged("claude-code");
      });
      expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
      view.unmount();
      expect(streamsFor(COMPUTER_A.hostId).every((s) => s.closed)).toBe(true);
    });

    it("re-reads another computer's models for the changed provider's harness when its change arrives", async () => {
      const queryClient = createAppQueryClient();
      const b = createComputer(COMPUTER_B, queryClient);
      const seen = newSeen();
      renderWindow(
        queryClient,
        <>
          <ListReader computer={b} seen={seen} />
          <ModelsReader computer={b} seen={seen} />
        </>,
      );
      await b.asked("providers.list", 1);
      await b.asked("agent.gui.listModels", 1);
      await b.answerList(1, "B before");
      await b.answerModels(1, "model-before");
      await until(
        seen,
        () => seen.label === "B before" && seen.slug === "model-before",
      );

      await inAct(() => {
        liveStreamFor(COMPUTER_B.hostId).emitChanged("claude-code");
      });
      await b.asked("providers.list", 2);
      await b.asked("agent.gui.listModels", 2);
      await b.answerList(2, "B after");
      await b.answerModels(2, "model-after");
      await until(
        seen,
        () => seen.label === "B after" && seen.slug === "model-after",
      );

      expect(seen.slug).toBe("model-after");
      expect(seen.label).toBe("B after");
    });

    it.each([
      ["single", ModelsReader],
      ["batched", BatchedModelsReader],
    ])(
      "subscribes to a nondefault computer for a model-only %s reader",
      async (_name, Reader) => {
        const queryClient = createAppQueryClient();
        const b = createComputer(COMPUTER_B, queryClient);
        const seen = newSeen();
        renderWindow(queryClient, <Reader computer={b} seen={seen} />);

        expect(streamsFor(COMPUTER_A.hostId)).toHaveLength(1);
        expect(streamsFor(COMPUTER_B.hostId)).toHaveLength(1);
        await b.asked("agent.gui.listModels", 1);
        await b.answerModels(1, "model-before");
        await until(seen, () => seen.slug === "model-before");

        await inAct(() => {
          liveStreamFor(COMPUTER_B.hostId).emitChanged("claude-code");
        });
        await b.asked("agent.gui.listModels", 2);
        await b.answerModels(2, "model-after");
        await until(seen, () => seen.slug === "model-after");

        expect(seen.slug).toBe("model-after");
      },
    );
  },
);

describe(
  "a read begun before a provider change cannot settle the query after it",
  { timeout: 5_000 },
  () => {
    afterEach(() => {
      cleanup();
      resetHostConnectionRegistryForTest();
      streams.opened.length = 0;
    });

    it.each([
      ["the old answer arrives first", true],
      ["the old answer arrives last", false],
    ])("cold providers.list: %s", async (_name, oldFirst) => {
      const queryClient = createAppQueryClient();
      const a = createComputer(COMPUTER_A, queryClient);
      const seen = newSeen();
      renderWindow(queryClient, <ListReader computer={a} seen={seen} />);
      await a.asked("providers.list", 1);

      await inAct(() => {
        liveStreamFor(COMPUTER_A.hostId).emitChanged("claude-code");
      });
      await a.asked("providers.list", 2);
      if (oldFirst) await a.answerList(1, "before the change");
      await a.answerList(2, "after the change");
      await until(seen, () => seen.label === "after the change");
      if (!oldFirst) await a.answerList(1, "before the change");

      expect(seen.label).toBe("after the change");
      expect(a.requestCount("providers.list")).toBe(2);
    });

    it("cold agent.gui.listModels: the old answer arriving last", async () => {
      const queryClient = createAppQueryClient();
      const a = createComputer(COMPUTER_A, queryClient);
      const seen = newSeen();
      renderWindow(
        queryClient,
        <>
          <ListReader computer={a} seen={seen} />
          <ModelsReader computer={a} seen={seen} />
        </>,
      );
      await a.asked("providers.list", 1);
      await a.asked("agent.gui.listModels", 1);
      await a.answerList(1, "A account");
      await until(seen, () => seen.label === "A account");

      await inAct(() => {
        liveStreamFor(COMPUTER_A.hostId).emitChanged("claude-code");
      });
      await a.asked("agent.gui.listModels", 2);
      await a.answerModels(2, "after the change");
      await until(seen, () => seen.slug === "after the change");
      await a.answerModels(1, "before the change");

      expect(seen.slug).toBe("after the change");
      expect(a.requestCount("agent.gui.listModels")).toBe(2);
    });

    it("the catch-up on stream open also supersedes a cold list read", async () => {
      const queryClient = createAppQueryClient();
      const a = createComputer(COMPUTER_A, queryClient);
      const seen = newSeen();
      renderWindow(queryClient, <ListReader computer={a} seen={seen} />);
      await a.asked("providers.list", 1);

      await inAct(() => {
        liveStreamFor(COMPUTER_A.hostId).emitStatus("open", null);
      });
      await a.asked("providers.list", 2);
      await a.answerList(2, "after the catch-up");
      await until(seen, () => seen.label === "after the catch-up");
      await a.answerList(1, "before the catch-up");

      expect(seen.label).toBe("after the catch-up");
    });

    it("the catch-up on stream open also supersedes a cold models read", async () => {
      const queryClient = createAppQueryClient();
      const a = createComputer(COMPUTER_A, queryClient);
      const seen = newSeen();
      renderWindow(
        queryClient,
        <>
          <ListReader computer={a} seen={seen} />
          <ModelsReader computer={a} seen={seen} />
        </>,
      );
      await a.asked("agent.gui.listModels", 1);

      await inAct(() => {
        liveStreamFor(COMPUTER_A.hostId).emitStatus("open", null);
      });
      await a.asked("agent.gui.listModels", 2);
      await a.answerModels(2, "after the catch-up");
      await until(seen, () => seen.slug === "after the catch-up");
      await a.answerModels(1, "before the catch-up");

      expect(seen.slug).toBe("after the catch-up");
    });

    it("does not cancel an inactive explicit providers.list read on change", async () => {
      const queryClient = createAppQueryClient();
      const explicitKey = [
        ...hostQueryKeys.methodScope(COMPUTER_A.hostId, "providers.list"),
        "post-ensure",
        1,
      ];
      let resolveRead: ((value: string) => void) | undefined;
      let wasCancelled = false;
      const explicitRead = queryClient.fetchQuery({
        queryKey: explicitKey,
        queryFn: ({ signal }) =>
          new Promise<string>((resolve, reject) => {
            resolveRead = resolve;
            signal.addEventListener("abort", () => {
              wasCancelled = true;
              reject(new Error("Explicit read cancelled"));
            });
          }),
      });
      renderWindow(queryClient, null);

      await inAct(() => {
        liveStreamFor(COMPUTER_A.hostId).emitChanged("claude-code");
      });
      await inAct(() => resolveRead?.("explicit result"));

      await expect(explicitRead).resolves.toBe("explicit result");
      expect(wasCancelled).toBe(false);
    });
  },
);

describe(
  "Provider Update pressed while the list's first read is in flight",
  { timeout: 5_000 },
  () => {
    afterEach(() => {
      cleanup();
      resetHostConnectionRegistryForTest();
      resetNegotiatedManifests();
      streams.opened.length = 0;
    });

    it.each([
      [
        "a provider change",
        (stream: OpenedStream) => stream.emitChanged("claude-code"),
      ],
      [
        "the catch-up on stream open",
        (stream: OpenedStream) => stream.emitStatus("open", null),
      ],
    ])(
      "still checks the pack before it updates when %s arrives during the lookup",
      async (_name, deliver) => {
        recordNegotiatedHostManifest(
          COMPUTER_A.hostId,
          Object.fromEntries(
            ["providers.ensurePack", "providers.refreshPackDiscovery"].map(
              (method) => [method, { major: 1, minor: 0 }],
            ),
          ),
        );
        const queryClient = createAppQueryClient();
        const a = createComputer(COMPUTER_A, queryClient);
        const pressed: { update: ((harnessId: string) => void) | null } = {
          update: null,
        };
        function Presser(): ReactNode {
          const { update } = useProviderUpdateForClient(
            a.client,
            COMPUTER_A.hostId,
          );
          useEffect(() => {
            pressed.update = update;
          }, [update]);
          return null;
        }
        const window = renderWindow(queryClient, <Presser />);
        const { update } = pressed;
        if (update === null) throw new Error("Update is not offered");
        await inAct(() => {
          update("claude");
        });
        // The lookup is the list's only read so far, and nothing is cached.
        await a.asked("providers.list", 1);
        // A live reader of the same list arrives before it is answered.
        window.show(
          <>
            <Presser />
            <ListReader computer={a} seen={newSeen()} />
          </>,
        );
        await inAct(() => {
          deliver(liveStreamFor(COMPUTER_A.hostId));
        });
        // Answer every list read the host holds, whichever the lookup joined.
        for (let request = 1; request <= 3; request += 1) {
          await a.answerList(request, "list");
        }
        await a.receivedRequest("update claude-code");

        expect(a.received).toEqual(["check claude-code", "update claude-code"]);
      },
    );
  },
);

describe(
  "a pending sandbox send sharing a cold account catalog read",
  { timeout: 5_000 },
  () => {
    afterEach(() => {
      cleanup();
      resetHostConnectionRegistryForTest();
      streams.opened.length = 0;
    });

    it("takes the account's model from the read begun after a provider change, not the harness-wide default", async () => {
      const queryClient = createAppQueryClient();
      const b = createComputer(COMPUTER_B, queryClient);
      const send: {
        refetch: (() => Promise<void> | null) | null;
        readonly models: Array<string>;
      } = { refetch: null, models: [] };
      function AccountModelsReader(): ReactNode {
        useGuiHarnessModelsQueryForClient(b.client, "claude", null, {
          ...ACTIVE,
          profileId: "work",
        });
        return null;
      }
      function PendingSend(): ReactNode {
        const { model, refetch } = useSandboxDefaultModel({
          client: b.client,
          hostId: COMPUTER_B.hostId,
          requestId: "send-1",
          harnessId: "claude",
          profileId: "work",
          automatic: false,
        });
        useEffect(() => {
          send.refetch = refetch;
        }, [refetch]);
        useEffect(() => {
          if (model !== null) send.models.push(model);
        }, [model]);
        return null;
      }
      renderWindow(
        queryClient,
        <>
          <AccountModelsReader />
          <PendingSend />
        </>,
      );
      await b.asked("agent.gui.listModels", 1);
      const { refetch } = send;
      if (refetch === null) throw new Error("The send cannot read its model");
      // The send joins the live reader's first read, still unanswered.
      const reads: Array<Promise<void> | null> = [];
      await inAct(() => {
        reads.push(refetch());
      });

      await inAct(() => {
        liveStreamFor(COMPUTER_B.hostId).emitChanged("claude-code");
      });
      await b.asked("agent.gui.listModels", 2);
      await b.answerModels(1, "before the change");
      await b.answerModels(2, "after the change");
      await act(async () => {
        await reads[0];
      });

      // Both reads named the account: the send never fell back to the
      // harness-wide catalog, and its model is the post-change answer.
      expect(b.modelReads).toEqual(["work", "work"]);
      expect(send.models).toEqual(["after the change"]);
    });
  },
);

describe(
  "a list re-read someone awaits, crossed by a provider change",
  { timeout: 5_000 },
  () => {
    afterEach(() => {
      cleanup();
      resetHostConnectionRegistryForTest();
      streams.opened.length = 0;
    });

    it("settles on the replacement's answer, not the list the cache held", async () => {
      const queryClient = createAppQueryClient();
      const a = createComputer(COMPUTER_A, queryClient);
      const seen = newSeen();
      const readers: Array<CachedProviderProfilesReader> = [];
      function SignInLookup(): ReactNode {
        const reader = useCachedProviderProfilesReader(a.client, "claude-code");
        useEffect(() => {
          readers.push(reader);
        }, [reader]);
        return null;
      }
      renderWindow(
        queryClient,
        <>
          <ListReader computer={a} seen={seen} />
          <SignInLookup />
        </>,
      );
      await a.asked("providers.list", 1);
      await a.answerList(1, "before the sign-in");
      await until(seen, () => seen.label === "before the sign-in");
      const reader = readers.at(-1);
      if (reader === undefined) throw new Error("no sign-in lookup mounted");

      // What sign-in completion does before it looks the account up.
      const reread = reader.rereadList();
      await a.asked("providers.list", 2);
      await inAct(() => {
        liveStreamFor(COMPUTER_A.hostId).emitChanged("claude-code");
      });
      await a.asked("providers.list", 3);
      const labelAtSettle = reread.then(
        () => reader.listedProfiles().profiles[0]?.label,
      );
      await a.answerList(3, "after the change");

      await expect(labelAtSettle).resolves.toBe("after the change");
    });
  },
);
