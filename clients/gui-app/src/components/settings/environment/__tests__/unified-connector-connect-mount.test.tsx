import { StrictMode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ConnectorAttemptRecord,
  ConnectorAttemptScope,
  ConnectorReturnDelivery,
  ConnectorReturnStore,
} from "@traycer-clients/shared/platform/connector-return";
import type {
  IRunnerHost,
  SystemResumeEvent,
} from "@traycer-clients/shared/platform/runner-host";
import type { Disposable } from "@traycer-clients/shared/platform/uri-callback";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { ConnectorReturnResult } from "@traycer/protocol/environment/connector-returns";
import type { EnvironmentListResponseV11 } from "@traycer/protocol/host/environment/contracts";
import {
  ConnectorAttempt,
  ConnectorAttemptFailed,
} from "@/components/settings/environment/connector-attempt";
import { useConnectorReturn } from "@/components/settings/environment/use-connector-return";
import { UnifiedConnectorConnectMount } from "@/components/settings/environment/unified-connector-connect-mount";
import { useUnifiedConnectorConnect } from "@/components/chat/segments/connector-proposal-connect";
import {
  connectorKey,
  retireSignedOutConnections,
  returnView,
} from "@/components/settings/environment/connector-return-broker";
import { OwnEnvironmentAuthProvider } from "@/hooks/environment/__tests__/own-environment-auth-provider";
import {
  createOwnEnvironmentAuthRuntime,
  installOwnEnvironmentTransport,
  jsonResponse,
  signInOwnEnvironmentAs,
  type OwnEnvironmentAuthRuntime,
  type OwnEnvironmentTransport,
} from "@/hooks/environment/__tests__/own-environment-authn-test-support";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { useAuthStore, type AuthState } from "@/stores/auth/auth-store";
import { toast } from "sonner";
import {
  githubAccount,
  githubRow,
  githubSelection,
} from "./environment-connectors-support";
import { PERSONAL_CONFIGURATION_ID } from "@/lib/settings-environment-pages";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { systemTabModalApiFixture } from "@/stores/tabs/__tests__/system-tab-modal-api-fixture";
import {
  useGithubAccountsStore,
  useGithubView,
} from "@/stores/settings/github-accounts-store";

const opened = vi.hoisted(() => ({ pages: vi.fn() }));
vi.mock("@/components/settings/environment/open-environment-page", () => ({
  openEnvironmentPage: opened.pages,
}));

const USER_ID = "user-1";
const FAMILY_ID = "test-session-family";
const ENVIRONMENT_ID = "env-1";
const ATTEMPT_ID = "11111111-1111-4111-8111-111111111111";
const UNKNOWN_ATTEMPT_ID = "33333333-3333-4333-8333-333333333333";
const PHASE_ID = "22222222-2222-4222-8222-222222222222";
const VERIFIER = "A".repeat(43);
const RECEIPT = "E".repeat(43);
const UNMATCHED_NOTICE =
  "We couldn't match this return. Open Traycer where you started the connection.";

const DIRECTORY: EnvironmentListResponseV11 = {
  environments: [
    {
      environmentId: ENVIRONMENT_ID,
      ownerKind: "user",
      ownerId: USER_ID,
      roomId: "room-personal",
      label: "Personal",
      effectiveRole: "owner",
      kind: "personal",
      hostCount: 1,
      providerHandle: null,
    },
  ],
};

function base64url(text: string): string {
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** A syntactic session token naming a family; its signature is never checked. */
function familyToken(familyId: string): string {
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64url(JSON.stringify({ id: USER_ID, familyId }));
  return `${header}.${payload}.signature`;
}

/** The record a restart finds; its deadline is set when it is seeded. */
let seededDeadline = 0;
function seededRecord(): ConnectorAttemptRecord {
  seededDeadline = Date.now() + 60_000;
  return {
    attemptId: ATTEMPT_ID,
    verifier: VERIFIER,
    environmentId: ENVIRONMENT_ID,
    provider: "slack",
    selection: {
      catalogueId: "slack",
      part: "events",
      offer: { tools: null, events: "disconnected" },
      actionSnapshot: { tools: null, install: null },
      serverId: null,
    },
    phaseId: PHASE_ID,
    expiresAtMs: seededDeadline,
    copies: 0,
  };
}

/** Slack's row in the Connectors list while an attempt of it is there. */
function SlackRow() {
  const view = useConnectorReturn(ENVIRONMENT_ID, "slack", null);
  if (view === null) return null;
  return view.state.kind === "failed" ? (
    <ConnectorAttemptFailed
      view={view}
      title="Slack"
      catalogueId="slack"
      bots={null}
    />
  ) : (
    <ConnectorAttempt
      view={view}
      title="Slack"
      catalogueId="slack"
      bots={null}
      onCopyRequest={null}
    />
  );
}

/** GitHub's row in the Connectors list while an attempt of it is there. */
function GithubRow() {
  const view = useConnectorReturn(ENVIRONMENT_ID, "github", null);
  if (view === null) return null;
  return view.state.kind === "failed" ? (
    <ConnectorAttemptFailed
      view={view}
      title="GitHub"
      catalogueId="github"
      bots={null}
    />
  ) : (
    <ConnectorAttempt
      view={view}
      title="GitHub"
      catalogueId="github"
      bots={null}
      onCopyRequest={null}
    />
  );
}

class ScopedReturnStore implements ConnectorReturnStore {
  private readonly records = new Map<
    string,
    {
      readonly scope: ConnectorAttemptScope;
      readonly record: ConnectorAttemptRecord;
    }
  >();
  constructor(private readonly events: string[]) {}
  /** When set, a restore answers only once this settles. */
  restoreGate: Promise<void> | null = null;

  seed(scope: ConnectorAttemptScope, record: ConnectorAttemptRecord): void {
    this.records.set(record.attemptId, { scope: { ...scope }, record });
  }

  save(
    scope: ConnectorAttemptScope,
    record: ConnectorAttemptRecord,
  ): Promise<void> {
    this.records.set(record.attemptId, { scope: { ...scope }, record });
    return Promise.resolve();
  }

  remove(scope: ConnectorAttemptScope, attemptId: string): Promise<void> {
    const saved = this.records.get(attemptId);
    if (
      saved?.scope.userId === scope.userId &&
      saved.scope.familyId === scope.familyId
    )
      this.records.delete(attemptId);
    return Promise.resolve();
  }

  restore(
    scope: ConnectorAttemptScope,
  ): Promise<readonly ConnectorAttemptRecord[]> {
    this.events.push("restore:begin");
    const records = [...this.records.values()]
      .filter(
        ({ scope: saved }) =>
          saved.userId === scope.userId && saved.familyId === scope.familyId,
      )
      .map(({ record }) => structuredClone(record));
    const finish = () => {
      this.events.push("restore:end");
      return records;
    };
    const gate = this.restoreGate;
    return gate === null ? Promise.resolve(finish()) : gate.then(finish);
  }
}

/** The platform seam the mount reads: a runner whose delivery the test controls. */
interface ConnectorMountRunner {
  readonly runner: IRunnerHost;
  readonly store: ScopedReturnStore;
  readonly publishedOwners: string[][];
  readonly subscriptionCount: () => number;
  /** One delivery the next subscription drains, as a cold start buffers it. */
  readonly bufferColdDelivery: (delivery: ConnectorReturnDelivery) => void;
  /** A delivery to the handler the mount still holds, as a warm start sends it. */
  readonly deliver: (delivery: ConnectorReturnDelivery) => void;
  /** Emits the shell foreground-resume signal without a DOM window focus event. */
  readonly resume: (event: SystemResumeEvent) => void;
}

function connectorRunner(
  store: ScopedReturnStore,
  events: string[],
): ConnectorMountRunner {
  const base = new MockRunnerHost({
    signInUrl: "https://authn.example.test/sign-in",
    authnBaseUrl: "https://authn.example.test",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  let cold: ConnectorReturnDelivery | null = null;
  let subscriptionCount = 0;
  const handlers = new Set<(delivery: ConnectorReturnDelivery) => void>();
  const publishedOwners: string[][] = [];
  const runner = new Proxy(base, {
    get(target, property, receiver) {
      if (property === "connectorReturnStore") return store;
      if (property === "connectorReturnScheme") return null;
      if (property === "setConnectorReturnOwners")
        return (attemptIds: readonly string[]) =>
          publishedOwners.push([...attemptIds]);
      if (property === "onConnectorReturn") {
        return (
          handler: (value: ConnectorReturnDelivery) => void,
        ): Disposable => {
          subscriptionCount += 1;
          events.push(`subscribe:${subscriptionCount}`);
          handlers.add(handler);
          // The buffer is the platform's one cold delivery: taken once.
          const buffered = cold;
          cold = null;
          if (buffered !== null) handler(buffered);
          return { dispose: () => void handlers.delete(handler) };
        };
      }
      const value: unknown = Reflect.get(target, property, receiver);
      return value;
    },
  });
  return {
    runner,
    store,
    publishedOwners,
    subscriptionCount: () => subscriptionCount,
    bufferColdDelivery: (delivery) => {
      cold = delivery;
    },
    deliver: (delivery) => {
      for (const handler of handlers) handler(delivery);
    },
    resume: (event) => {
      base.emitSystemResumed(event);
    },
  };
}

interface RouteSignals {
  readonly status: PromiseWithResolvers<void>;
  readonly redeem: PromiseWithResolvers<void>;
}

type StoredAuth = Pick<
  AuthState,
  "status" | "profile" | "contextMetadata" | "shareableTeams"
>;

let authRuntime: OwnEnvironmentAuthRuntime | null = null;
let transport: OwnEnvironmentTransport | null = null;
let previousAuth: StoredAuth | null = null;
let eventTrace: string[] = [];
let signals: RouteSignals | null = null;
let statusResult: ConnectorReturnResult = { kind: "waiting" };

function responseRoute(
  request: { readonly url: URL; readonly method: string },
  events: string[],
  routeSignals: RouteSignals,
): Response | undefined {
  const path = request.url.pathname;
  if (path.endsWith(`/${ATTEMPT_ID}/status`)) {
    events.push("status");
    routeSignals.status.resolve();
    return jsonResponse(200, {
      attemptId: ATTEMPT_ID,
      phaseId: PHASE_ID,
      expiresAtMs: seededDeadline,
      result: statusResult,
    });
  }
  if (path.endsWith(`/${ATTEMPT_ID}/redeem`)) {
    events.push("redeem");
    routeSignals.redeem.resolve();
    return jsonResponse(200, {
      attemptId: ATTEMPT_ID,
      phaseId: PHASE_ID,
      expiresAtMs: seededDeadline,
      result: { kind: "pending" },
    });
  }
  return undefined;
}

function requestsTo(suffix: string) {
  return (transport?.requests ?? []).filter((request) =>
    request.url.pathname.endsWith(suffix),
  );
}

/** Whether the proposal card's Connect is registered, as the card reads it. */
function ConnectProbe() {
  const connect = useUnifiedConnectorConnect();
  return (
    <p data-testid="proposal-connect">
      {connect === null ? "withdrawn" : "published"}
    </p>
  );
}

function renderMount(
  runner: ConnectorMountRunner,
  client: QueryClient,
  strict: boolean,
) {
  if (authRuntime === null)
    throw new Error("verified auth fixture is unavailable");
  const tree = (
    <QueryClientProvider client={client}>
      <RunnerHostContext.Provider value={runner.runner}>
        <OwnEnvironmentAuthProvider binding={authRuntime.binding}>
          <>
            <UnifiedConnectorConnectMount />
            <ConnectProbe />
          </>
        </OwnEnvironmentAuthProvider>
      </RunnerHostContext.Provider>
    </QueryClientProvider>
  );
  return render(strict ? <StrictMode>{tree}</StrictMode> : tree);
}

/** The verified sign-in's own scope, which a seeded record must carry. */
function verifiedScope(): ConnectorAttemptScope {
  if (authRuntime === null)
    throw new Error("verified auth fixture is unavailable");
  const chosen = authRuntime.auth.chosenSignIn();
  if (chosen.userId !== USER_ID || chosen.sessionFamily !== FAMILY_ID)
    throw new Error("verified auth scope is not the fixture's");
  return { userId: chosen.userId, familyId: chosen.sessionFamily };
}

beforeEach(async () => {
  const { status, profile, contextMetadata, shareableTeams } =
    useAuthStore.getState();
  previousAuth = { status, profile, contextMetadata, shareableTeams };
  eventTrace = [];
  statusResult = { kind: "waiting" };
  signals = {
    status: Promise.withResolvers<void>(),
    redeem: Promise.withResolvers<void>(),
  };
  const routeSignals = signals;
  transport = installOwnEnvironmentTransport(
    (request) => responseRoute(request, eventTrace, routeSignals),
    DIRECTORY,
  );
  authRuntime = createOwnEnvironmentAuthRuntime();
  await signInOwnEnvironmentAs(authRuntime, USER_ID, familyToken(FAMILY_ID));
});

afterEach(() => {
  cleanup();
  useAuthStore.setState({
    status: "signed-out",
    profile: null,
    contextMetadata: null,
  });
  retireSignedOutConnections();
  setSystemTabModalApi(null);
  useGithubAccountsStore.setState({
    environments: new Map(),
    views: new Map(),
    pageFor: null,
  });
  opened.pages.mockClear();
  authRuntime?.dispose();
  authRuntime = null;
  transport?.restore();
  transport = null;
  signals = null;
  if (previousAuth !== null) useAuthStore.setState(previousAuth);
  previousAuth = null;
  vi.restoreAllMocks();
});

function newClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

describe("UnifiedConnectorConnectMount return subscription", () => {
  it("redeems the cold delivery for a stored GitHub attempt once and publishes its owner", async () => {
    if (signals === null) throw new Error("route signals were not created");
    const events = eventTrace;
    const store = new ScopedReturnStore(events);
    store.seed(verifiedScope(), {
      ...seededRecord(),
      provider: "github",
      selection: githubSelection(githubRow([githubAccount(1, {})], false)),
    });
    const runner = connectorRunner(store, events);
    runner.bufferColdDelivery({ attemptId: ATTEMPT_ID, receipt: RECEIPT });
    const client = newClient();

    const mounted = renderMount(runner, client, false);
    await signals.redeem.promise;
    await waitFor(() =>
      expect(runner.publishedOwners.at(-1)).toEqual([ATTEMPT_ID]),
    );

    expect(runner.subscriptionCount()).toBe(1);
    expect(requestsTo("/redeem")).toHaveLength(1);
    // A restored attempt only reads its status: nothing is prepared or started.
    expect(requestsTo("/prepare")).toEqual([]);
    expect(requestsTo("/start")).toEqual([]);
    mounted.unmount();
    client.clear();
  });

  it("subscribes once under StrictMode at a verified first mount and redeems the cold delivery once", async () => {
    if (signals === null) throw new Error("route signals were not created");
    const events = eventTrace;
    const store = new ScopedReturnStore(events);
    store.seed(verifiedScope(), seededRecord());
    const runner = connectorRunner(store, events);
    runner.bufferColdDelivery({ attemptId: ATTEMPT_ID, receipt: RECEIPT });
    const client = newClient();

    const mounted = renderMount(runner, client, true);
    await signals.redeem.promise;
    await waitFor(() =>
      expect(runner.publishedOwners.at(-1)).toEqual([ATTEMPT_ID]),
    );

    // The discarded first effect never subscribed, so it never took the one
    // cold buffer: a single subscription redeemed it a single time.
    expect(runner.subscriptionCount()).toBe(1);
    expect(requestsTo("/redeem")).toHaveLength(1);
    expect(events.filter((event) => event === "status")).toHaveLength(1);
    expect(events.indexOf("subscribe:1")).toBeLessThan(
      events.indexOf("redeem"),
    );
    mounted.unmount();
    client.clear();
  });

  it("defers while unverified, restores before the cold delivery, and redeems once across a StrictMode remount", async () => {
    if (signals === null) throw new Error("route signals were not created");
    const events = eventTrace;
    const store = new ScopedReturnStore(events);
    store.seed(verifiedScope(), seededRecord());
    const runner = connectorRunner(store, events);
    runner.bufferColdDelivery({ attemptId: ATTEMPT_ID, receipt: RECEIPT });
    const client = newClient();
    act(() => useAuthStore.setState({ status: "unverified" }));

    const mounted = renderMount(runner, client, true);
    // Effects have run: an unverified sign-in reads and subscribes to nothing.
    expect(events).toEqual([]);
    expect(runner.subscriptionCount()).toBe(0);
    expect(requestsTo("/status")).toHaveLength(0);

    act(() => useAuthStore.setState({ status: "signed-in" }));
    await signals.redeem.promise;
    await waitFor(() =>
      expect(runner.publishedOwners.at(-1)).toEqual([ATTEMPT_ID]),
    );
    await waitFor(() =>
      expect(
        returnView(connectorKey(ENVIRONMENT_ID, "slack", null))?.state.kind,
      ).toBe("pending"),
    );
    expect(events.lastIndexOf("restore:end")).toBeLessThan(
      events.indexOf("subscribe:1"),
    );
    expect(events.indexOf("status")).toBeLessThan(
      events.indexOf("subscribe:1"),
    );
    expect(events.indexOf("subscribe:1")).toBeLessThan(
      events.indexOf("redeem"),
    );
    expect(requestsTo("/redeem")).toHaveLength(1);

    const publications = runner.publishedOwners.length;
    mounted.unmount();
    const remounted = renderMount(runner, client, true);
    await waitFor(() => expect(runner.subscriptionCount()).toBe(2));
    await waitFor(() =>
      expect(runner.publishedOwners.length).toBeGreaterThan(publications),
    );
    expect(runner.publishedOwners.at(-1)).toEqual([ATTEMPT_ID]);
    // The cold buffer was taken once: the remount redeems nothing more.
    expect(requestsTo("/redeem")).toHaveLength(1);
    remounted.unmount();
    client.clear();
  });

  it("reads nothing and publishes only empty ownership while the store reads signed out", async () => {
    const events = eventTrace;
    const store = new ScopedReturnStore(events);
    store.seed(verifiedScope(), seededRecord());
    const runner = connectorRunner(store, events);
    const client = newClient();

    act(() =>
      useAuthStore.setState({
        status: "signed-out",
        profile: null,
        contextMetadata: null,
      }),
    );
    const mounted = renderMount(runner, client, false);
    await waitFor(() => expect(runner.publishedOwners).toEqual([[]]));

    expect(runner.subscriptionCount()).toBe(1);
    expect(events).toEqual(["subscribe:1"]);
    expect(requestsTo("/status")).toHaveLength(0);
    expect(requestsTo("/redeem")).toHaveLength(0);
    mounted.unmount();
    client.clear();
  });

  it("restores again for a warm delivery no owner matches, then shows the approved notice without reading or redeeming it", async () => {
    const events = eventTrace;
    const store = new ScopedReturnStore(events);
    const runner = connectorRunner(store, events);
    const client = newClient();
    const notice = vi.spyOn(toast, "info").mockImplementation(() => "toast-id");

    const mounted = renderMount(runner, client, false);
    await waitFor(() => expect(runner.publishedOwners).toEqual([[]]));
    expect(runner.subscriptionCount()).toBe(1);
    expect(events.filter((event) => event === "restore:begin")).toHaveLength(1);

    act(() =>
      runner.deliver({ attemptId: UNKNOWN_ATTEMPT_ID, receipt: RECEIPT }),
    );
    await waitFor(() => expect(notice).toHaveBeenCalledWith(UNMATCHED_NOTICE));

    expect(notice).toHaveBeenCalledTimes(1);
    expect(events.filter((event) => event === "restore:begin")).toHaveLength(2);
    expect(requestsTo("/status")).toHaveLength(0);
    expect(requestsTo("/redeem")).toHaveLength(0);
    mounted.unmount();
    client.clear();
  });

  it("keeps the proposal Connect withdrawn until the initial restoration finishes", async () => {
    const events = eventTrace;
    const store = new ScopedReturnStore(events);
    const restoring = Promise.withResolvers<void>();
    store.restoreGate = restoring.promise;
    const runner = connectorRunner(store, events);
    const client = newClient();

    const mounted = renderMount(runner, client, false);
    await waitFor(() => expect(events).toContain("restore:begin"));

    expect(screen.getByTestId("proposal-connect").textContent).toBe(
      "withdrawn",
    );
    restoring.resolve();
    await waitFor(() =>
      expect(screen.getByTestId("proposal-connect").textContent).toBe(
        "published",
      ),
    );
    mounted.unmount();
    client.clear();
  });

  it("withdraws the proposal Connect when the sign-in resets and publishes it again after the next restoration", async () => {
    const events = eventTrace;
    const store = new ScopedReturnStore(events);
    const runner = connectorRunner(store, events);
    const client = newClient();
    const mounted = renderMount(runner, client, false);
    await waitFor(() =>
      expect(screen.getByTestId("proposal-connect").textContent).toBe(
        "published",
      ),
    );

    act(() => useAuthStore.setState({ status: "unverified" }));
    expect(screen.getByTestId("proposal-connect").textContent).toBe(
      "withdrawn",
    );
    const restoring = Promise.withResolvers<void>();
    store.restoreGate = restoring.promise;
    act(() => useAuthStore.setState({ status: "signed-in" }));
    await waitFor(() =>
      expect(events.filter((event) => event === "restore:begin")).toHaveLength(
        2,
      ),
    );
    expect(screen.getByTestId("proposal-connect").textContent).toBe(
      "withdrawn",
    );

    restoring.resolve();
    await waitFor(() =>
      expect(screen.getByTestId("proposal-connect").textContent).toBe(
        "published",
      ),
    );
    mounted.unmount();
    client.clear();
  });

  it("re-checks an open connection on unlocked system resume and updates the connector row", async () => {
    if (signals === null) throw new Error("route signals were not created");
    const events = eventTrace;
    const store = new ScopedReturnStore(events);
    store.seed(verifiedScope(), seededRecord());
    const runner = connectorRunner(store, events);
    const client = newClient();
    if (authRuntime === null)
      throw new Error("verified auth fixture is unavailable");

    const mounted = render(
      <QueryClientProvider client={client}>
        <RunnerHostContext.Provider value={runner.runner}>
          <OwnEnvironmentAuthProvider binding={authRuntime.binding}>
            <>
              <UnifiedConnectorConnectMount />
              <SlackRow />
            </>
          </OwnEnvironmentAuthProvider>
        </RunnerHostContext.Provider>
      </QueryClientProvider>,
    );

    await signals.status.promise;
    expect(
      await screen.findByText("Finish connecting in your browser"),
    ).toBeTruthy();
    await waitFor(() =>
      expect(runner.publishedOwners.at(-1)).toEqual([ATTEMPT_ID]),
    );
    expect(requestsTo("/status")).toHaveLength(1);

    statusResult = {
      kind: "refused",
      code: "connector_access_denied",
      reason: null,
    };

    // Async act: a status read starts a few turns after the resume.
    await act(async () => {
      runner.resume({ backgroundedForMs: null, screenLocked: true });
      await Promise.resolve();
    });
    expect(requestsTo("/status")).toHaveLength(1);
    expect(screen.getByText("Finish connecting in your browser")).toBeTruthy();

    act(() => runner.resume({ backgroundedForMs: 1_500, screenLocked: false }));
    expect(await screen.findByText("You cancelled in Slack")).toBeTruthy();
    expect(screen.queryByText("Finish connecting in your browser")).toBeNull();
    // The return page's Try again still has to reach the window that started it.
    expect(runner.publishedOwners.at(-1)).toEqual([ATTEMPT_ID]);
    expect(requestsTo("/status")).toHaveLength(2);

    mounted.unmount();
    client.clear();
  });

  it("stops re-checking a still-open connection on system resume once unmounted", async () => {
    const store = new ScopedReturnStore(eventTrace);
    store.seed(verifiedScope(), seededRecord());
    const runner = connectorRunner(store, eventTrace);
    const client = newClient();

    const mounted = renderMount(runner, client, false);
    await waitFor(() =>
      expect(runner.publishedOwners.at(-1)).toEqual([ATTEMPT_ID]),
    );
    expect(requestsTo("/status")).toHaveLength(1);

    mounted.unmount();
    await act(async () => {
      runner.resume({ backgroundedForMs: 500, screenLocked: false });
      await Promise.resolve();
    });
    expect(requestsTo("/status")).toHaveLength(1);
    client.clear();
  });

  it("absorbs cold, late and repeated deliveries for a cancelled attempt until sign-out while notifying for unknown attempts", async () => {
    const events = eventTrace;
    const store = new ScopedReturnStore(events);
    store.seed(verifiedScope(), seededRecord());
    const runner = connectorRunner(store, events);
    runner.bufferColdDelivery({ attemptId: ATTEMPT_ID, receipt: RECEIPT });
    const client = newClient();
    const notice = vi.spyOn(toast, "info").mockImplementation(() => "toast-id");
    transport?.restore();
    transport = installOwnEnvironmentTransport((request) => {
      if (request.url.pathname.endsWith("/" + ATTEMPT_ID + "/status")) {
        events.push("status");
        return jsonResponse(200, {
          attemptId: ATTEMPT_ID,
          phaseId: PHASE_ID,
          expiresAtMs: seededDeadline,
          result: { kind: "cancelled" },
        });
      }
      return undefined;
    }, DIRECTORY);

    const mounted = renderMount(runner, client, false);
    await waitFor(() =>
      expect(screen.getByTestId("proposal-connect").textContent).toBe(
        "published",
      ),
    );

    expect(returnView(connectorKey(ENVIRONMENT_ID, "slack", null))).toBeNull();
    expect(runner.publishedOwners.at(-1)).toEqual([ATTEMPT_ID]);
    expect(requestsTo("/status")).toHaveLength(1);
    expect(requestsTo("/redeem")).toHaveLength(0);
    expect(notice).not.toHaveBeenCalled();

    act(() => {
      runner.deliver({ attemptId: ATTEMPT_ID, receipt: RECEIPT });
      runner.deliver({ attemptId: UNKNOWN_ATTEMPT_ID, receipt: RECEIPT });
    });
    await waitFor(() => expect(notice).toHaveBeenCalledWith(UNMATCHED_NOTICE));
    expect(notice).toHaveBeenCalledTimes(1);
    expect(requestsTo("/status")).toHaveLength(1);
    expect(requestsTo("/redeem")).toHaveLength(0);

    if (authRuntime === null) throw new Error("missing auth runtime");
    await act(async () => {
      if (authRuntime === null) throw new Error("missing auth runtime");
      await signInOwnEnvironmentAs(
        authRuntime,
        USER_ID,
        familyToken("other-session-family"),
      );
    });
    await waitFor(() => expect(runner.publishedOwners.at(-1)).toEqual([]));

    act(() => {
      runner.deliver({ attemptId: ATTEMPT_ID, receipt: RECEIPT });
    });
    await waitFor(() => expect(notice).toHaveBeenCalledTimes(2));

    mounted.unmount();
    client.clear();
  });

  it("absorbs a second Open Traycer press after the first redeem settles as cancelled", async () => {
    const events = eventTrace;
    const store = new ScopedReturnStore(events);
    store.seed(verifiedScope(), seededRecord());
    const runner = connectorRunner(store, events);
    const client = newClient();
    const notice = vi.spyOn(toast, "info").mockImplementation(() => "toast-id");
    transport?.restore();
    transport = installOwnEnvironmentTransport((request) => {
      if (request.url.pathname.endsWith("/" + ATTEMPT_ID + "/status")) {
        events.push("status");
        return jsonResponse(200, {
          attemptId: ATTEMPT_ID,
          phaseId: PHASE_ID,
          expiresAtMs: seededDeadline,
          result: { kind: "waiting" },
        });
      }
      if (request.url.pathname.endsWith("/" + ATTEMPT_ID + "/redeem")) {
        events.push("redeem");
        return jsonResponse(200, {
          attemptId: ATTEMPT_ID,
          phaseId: PHASE_ID,
          expiresAtMs: seededDeadline,
          result: { kind: "cancelled" },
        });
      }
      return undefined;
    }, DIRECTORY);

    const mounted = renderMount(runner, client, false);
    await waitFor(() =>
      expect(runner.publishedOwners.at(-1)).toEqual([ATTEMPT_ID]),
    );

    act(() => {
      runner.deliver({ attemptId: ATTEMPT_ID, receipt: RECEIPT });
    });
    await waitFor(() =>
      expect(
        returnView(connectorKey(ENVIRONMENT_ID, "slack", null)),
      ).toBeNull(),
    );
    expect(requestsTo("/redeem")).toHaveLength(1);

    act(() => {
      runner.deliver({ attemptId: ATTEMPT_ID, receipt: RECEIPT });
      runner.deliver({ attemptId: UNKNOWN_ATTEMPT_ID, receipt: RECEIPT });
    });
    await waitFor(() => expect(notice).toHaveBeenCalledWith(UNMATCHED_NOTICE));
    expect(notice).toHaveBeenCalledTimes(1);
    expect(requestsTo("/redeem")).toHaveLength(1);

    mounted.unmount();
    client.clear();
  });

  it("starts nothing and says nothing for a Try again of an attempt this window doesn't know", async () => {
    const events = eventTrace;
    const store = new ScopedReturnStore(events);
    const runner = connectorRunner(store, events);
    const client = newClient();
    const notice = vi.spyOn(toast, "info").mockImplementation(() => "toast-id");
    const mounted = renderMount(runner, client, false);
    await waitFor(() => expect(runner.publishedOwners).toEqual([[]]));
    const sent = transport?.requests.length;

    act(() => runner.deliver({ attemptId: UNKNOWN_ATTEMPT_ID, receipt: null }));
    // The window looks through its saved attempts again before giving up.
    await waitFor(() =>
      expect(events.filter((event) => event === "restore:end")).toHaveLength(2),
    );
    // A later delivery's notice comes after anything the first one would show.
    act(() =>
      runner.deliver({ attemptId: UNKNOWN_ATTEMPT_ID, receipt: RECEIPT }),
    );
    await waitFor(() => expect(notice).toHaveBeenCalled());

    // Only the receipt's delivery got the notice.
    expect(notice).toHaveBeenCalledExactlyOnceWith(UNMATCHED_NOTICE);
    expect(transport?.requests).toHaveLength(sent ?? -1);
    mounted.unmount();
    client.clear();
  });

  it("starts nothing for a Try again once somebody has signed in anew", async () => {
    const events = eventTrace;
    const store = new ScopedReturnStore(events);
    store.seed(verifiedScope(), seededRecord());
    const runner = connectorRunner(store, events);
    const client = newClient();
    const notice = vi.spyOn(toast, "info").mockImplementation(() => "toast-id");
    statusResult = {
      kind: "refused",
      code: "connector_access_denied",
      reason: null,
    };
    const mounted = renderMount(runner, client, false);
    await waitFor(() =>
      expect(runner.publishedOwners.at(-1)).toEqual([ATTEMPT_ID]),
    );

    await act(async () => {
      if (authRuntime === null) throw new Error("missing auth runtime");
      await signInOwnEnvironmentAs(
        authRuntime,
        USER_ID,
        familyToken("other-session-family"),
      );
    });
    await waitFor(() => expect(runner.publishedOwners.at(-1)).toEqual([]));
    const sent = transport?.requests.length;

    act(() => runner.deliver({ attemptId: ATTEMPT_ID, receipt: null }));
    await waitFor(() =>
      expect(events.filter((event) => event === "restore:end")).toHaveLength(3),
    );
    // A delivery with a receipt is handled after it, and says it is unmatched.
    act(() =>
      runner.deliver({ attemptId: UNKNOWN_ATTEMPT_ID, receipt: RECEIPT }),
    );
    await waitFor(() => expect(notice).toHaveBeenCalled());
    expect(notice).toHaveBeenCalledExactlyOnceWith(UNMATCHED_NOTICE);
    expect(transport?.requests).toHaveLength(sent ?? -1);
    mounted.unmount();
    client.clear();
  });

  it("reads an open GitHub attempt when the window gets the focus, and its row follows", async () => {
    const events = eventTrace;
    const store = new ScopedReturnStore(events);
    store.seed(verifiedScope(), {
      ...seededRecord(),
      provider: "github",
      selection: githubSelection(githubRow([githubAccount(1, {})], false)),
    });
    const runner = connectorRunner(store, events);
    const client = newClient();
    if (authRuntime === null)
      throw new Error("verified auth fixture is unavailable");
    const mounted = render(
      <QueryClientProvider client={client}>
        <RunnerHostContext.Provider value={runner.runner}>
          <OwnEnvironmentAuthProvider binding={authRuntime.binding}>
            <>
              <UnifiedConnectorConnectMount />
              <GithubRow />
            </>
          </OwnEnvironmentAuthProvider>
        </RunnerHostContext.Provider>
      </QueryClientProvider>,
    );
    expect(
      await screen.findByText("Finish connecting in your browser"),
    ).toBeTruthy();
    expect(requestsTo("/status")).toHaveLength(1);

    statusResult = {
      kind: "refused",
      code: "connector_access_denied",
      reason: null,
    };
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    const stopped = await screen.findByText("Cancelled on GitHub");
    // The person stopped it: nothing went wrong, so it isn't said as an error.
    expect(stopped.closest(".text-destructive")).toBeNull();
    expect(screen.queryByText("Finish connecting in your browser")).toBeNull();
    expect(requestsTo("/status")).toHaveLength(2);
    mounted.unmount();
    client.clear();
  });

  /** Restores a GitHub attempt whose sign-in finished while the app was away. */
  function mountFinishedSignIn(client: QueryClient) {
    statusResult = { kind: "github-accounts" };
    const store = new ScopedReturnStore(eventTrace);
    store.seed(verifiedScope(), {
      ...seededRecord(),
      provider: "github",
      selection: githubSelection(githubRow([githubAccount(1, {})], false)),
    });
    return renderMount(connectorRunner(store, eventTrace), client, false);
  }

  const listOpen = () =>
    useGithubAccountsStore.getState().environments.get(ENVIRONMENT_ID)
      ?.listOpen;

  function spyOnEnvironmentList() {
    if (authRuntime === null)
      throw new Error("verified auth fixture is unavailable");
    const read = authRuntime.auth.listEnvironments.bind(authRuntime.auth);
    return { read, spy: vi.spyOn(authRuntime.auth, "listEnvironments") };
  }

  const publishSettings = () =>
    act(() => setSystemTabModalApi(systemTabModalApiFixture(() => undefined)));

  it("opens Personal as Personal once the environment list is read and Settings can open", async () => {
    const gate = Promise.withResolvers<void>();
    const { read, spy } = spyOnEnvironmentList();
    spy.mockImplementation(async () => {
      await gate.promise;
      return read();
    });
    const client = newClient();
    const mounted = mountFinishedSignIn(client);

    await waitFor(() => expect(listOpen()).toBe(true));
    await waitFor(() => expect(spy).toHaveBeenCalled());
    expect(opened.pages).not.toHaveBeenCalled();

    gate.resolve();
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(opened.pages).not.toHaveBeenCalled();

    publishSettings();
    await waitFor(() =>
      expect(opened.pages.mock.calls).toEqual([
        [
          {
            configurationId: PERSONAL_CONFIGURATION_ID,
            pageId: "mcp-servers",
          },
        ],
      ]),
    );
    act(() => setSystemTabModalApi(null));
    publishSettings();
    expect(opened.pages).toHaveBeenCalledTimes(1);
    mounted.unmount();
    client.clear();
  });

  it("gives up when the environment list can't be read, also once it is read later", async () => {
    const { read, spy } = spyOnEnvironmentList();
    spy.mockRejectedValue(new Error("The list is unavailable."));
    publishSettings();
    const client = newClient();
    const mounted = mountFinishedSignIn(client);
    await waitFor(() => expect(listOpen()).toBe(true));
    await waitFor(() => expect(spy).toHaveBeenCalled());
    await waitFor(() =>
      expect(useGithubAccountsStore.getState().pageFor).toBeNull(),
    );

    spy.mockImplementation(read);
    if (authRuntime === null)
      throw new Error("verified auth fixture is unavailable");
    const { binding } = authRuntime;
    const later = renderHook(() => useEnvironmentListQuery("at-once"), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>
          <RunnerHostContext.Provider
            value={connectorRunner(new ScopedReturnStore([]), []).runner}
          >
            <OwnEnvironmentAuthProvider binding={binding}>
              {children}
            </OwnEnvironmentAuthProvider>
          </RunnerHostContext.Provider>
        </QueryClientProvider>
      ),
    });
    await waitFor(() => expect(later.result.current.data).toBeDefined());

    expect(opened.pages).not.toHaveBeenCalled();
    later.unmount();
    mounted.unmount();
    client.clear();
  });

  it("leaves the person where a view already shows GitHub", async () => {
    publishSettings();
    const view = renderHook(() => useGithubView(ENVIRONMENT_ID));
    const client = newClient();
    const mounted = mountFinishedSignIn(client);

    await waitFor(() => expect(listOpen()).toBe(true));

    expect(useGithubAccountsStore.getState().pageFor).toBeNull();
    expect(opened.pages).not.toHaveBeenCalled();
    view.unmount();
    mounted.unmount();
    client.clear();
  });
});
