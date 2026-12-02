import "../../../../__tests__/test-browser-apis";
import {
  notifyManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { ExternalToast } from "sonner";
import type { ReactNode } from "react";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import type { FakeStreamSession } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import {
  HostClient,
  type IHostQueryInvalidator,
} from "@traycer-clients/shared/host-client/host-client";
import {
  MockHostMessenger,
  type MockHandlerMap,
  type MockPhaseEvent,
} from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type {
  HostPageCloseReason,
  HostPageConnectionTarget,
  HostPageConnector,
  HostPageViewBridge,
  HostPageViewHandle,
  HostPageViewSupport,
} from "@traycer-clients/shared/platform/host-page-view";
import {
  createRequestContext,
  identityFromAuthenticatedUser,
} from "@traycer/protocol/auth/request-context";
import type { PermissionRole } from "@traycer/protocol/host/epic/unary-schemas";
import {
  LOOPBACK_GRANT_CREATE_METHOD,
  LOOPBACK_GRANT_GONE_CODE,
  LOOPBACK_GRANT_RELEASE_METHOD,
  LOOPBACK_NO_EDIT_ACCESS_CODE,
  type LoopbackGrantCreateResponse,
  type LoopbackGrantReleaseResponse,
  type LoopbackTunnelOpenRequest,
} from "@traycer/protocol/host/loopback-tunnel";
import { LOOPBACK_TUNNEL_OPEN_METHOD } from "@traycer/protocol/host/tunnel-stream";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
  type HostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import type { HostResourceScope } from "@traycer/protocol/host/resource-scope";
import type { HostTunnelHandlers } from "@traycer/protocol/host-transport/remote/tunnel-client";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { OpenOnThisPhoneButton } from "@/components/browser-tile/open-on-this-phone-button";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";

const LABEL = "Open on this phone";
const FAILED = "Couldn't open the page on this phone.";
const PAGE = "http://localhost:5173/";
const SUBDOMAIN_PAGE = "http://app.localhost:5173/";
const EPIC_SCOPE: HostResourceScope = { kind: "epic", epicId: "epic-1" };
const INDEPENDENT_SCOPE: HostResourceScope = { kind: "independent" };
const WITH_SUBDOMAINS: HostPageViewSupport = { localhostSubdomains: true };
const WITHOUT_SUBDOMAINS: HostPageViewSupport = { localhostSubdomains: false };
const LOCALHOST_TARGET: HostPageConnectionTarget = {
  host: "localhost",
  port: 5173,
};
const BOTH_METHODS: readonly string[] = [
  LOOPBACK_GRANT_CREATE_METHOD,
  LOOPBACK_GRANT_RELEASE_METHOD,
];
const FORBIDDEN: LoopbackGrantCreateResponse = {
  ok: false,
  reason: "forbidden",
};
const grantScript: { responses: LoopbackGrantCreateResponse[] } = {
  responses: [],
};
const releaseScript: {
  response: Promise<LoopbackGrantReleaseResponse> | null;
} = { response: null };

type ToastError = (
  message: ReactNode,
  options: ExternalToast | undefined,
) => string;

interface EpicRoleBox {
  current: PermissionRole | null;
}

interface HostClientBox {
  current: HostClient<HostRpcRegistry> | null;
}

const roleBox = vi.hoisted((): EpicRoleBox => ({ current: "editor" }));
const hostClientBox = vi.hoisted((): HostClientBox => ({ current: null }));
const toastError = vi.hoisted(() => vi.fn<ToastError>());

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { error: toastError }),
}));

vi.mock("@/providers/use-open-epic-handle", () => ({
  useMaybeOpenEpicHandle: () => {
    const role = roleBox.current;
    if (role === null) return null;
    return {
      store: {
        subscribe: () => () => undefined,
        getState: () => ({ permissionRole: role }),
      },
    };
  },
  useOpenEpicHandle: () => {
    throw new Error("Open on this phone reads the maybe handle");
  },
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/host/use-host-client-for-host-id")
    >();
  return {
    ...actual,
    useHostClientForHostId: () => hostClientBox.current,
  };
});

class Deferred<T> {
  readonly promise: Promise<T>;
  private resolvePromise: ((value: T) => void) | null = null;

  constructor() {
    this.promise = new Promise((resolve) => {
      this.resolvePromise = resolve;
    });
  }

  resolve(value: T): void {
    const resolvePromise = this.resolvePromise;
    if (resolvePromise === null) throw new Error("deferred was not installed");
    resolvePromise(value);
  }
}

class DebtReportingStreamClient extends FakeStreamClient {
  override subscribe(method: string, params: unknown): FakeStreamSession {
    return Object.assign(super.subscribe(method, params), {
      outboundDebtBytes(): number {
        return 0;
      },
      onOutboundProgress(): void {
        return;
      },
    });
  }
}

interface Rig {
  readonly messenger: MockHostMessenger<typeof hostRpcRegistry>;
  readonly requester: HostClient<HostRpcRegistry>;
}

interface RenderInput {
  readonly bridge: HostPageViewBridge | null;
  readonly scope: HostResourceScope;
  readonly url: string;
  readonly streamClient: IHostStreamClient<HostStreamRpcRegistry> | null;
}

interface SettledDevice {
  readonly kind: "settled";
  readonly support: HostPageViewSupport | null;
}

interface PlainDevice {
  readonly kind: "none" | "pending";
}

interface GateRow {
  readonly device: SettledDevice | PlainDevice;
  readonly scope: HostResourceScope;
  readonly role: PermissionRole | null;
  readonly methods: readonly string[];
  readonly tunnel: "supported" | "unsupported" | "none";
  readonly hostClient: boolean;
  readonly url: string;
  readonly shown: boolean;
}

const PASSING_ROW: GateRow = {
  device: { kind: "settled", support: WITHOUT_SUBDOMAINS },
  scope: EPIC_SCOPE,
  role: "editor",
  methods: BOTH_METHODS,
  tunnel: "supported",
  hostClient: true,
  url: PAGE,
  shown: true,
};

const GATE_ROWS: readonly GateRow[] = [
  PASSING_ROW,
  {
    ...PASSING_ROW,
    device: { kind: "none" },
    shown: false,
  },
  {
    ...PASSING_ROW,
    device: { kind: "pending" },
    shown: false,
  },
  {
    ...PASSING_ROW,
    device: { kind: "settled", support: null },
    shown: false,
  },
  {
    ...PASSING_ROW,
    scope: INDEPENDENT_SCOPE,
    shown: false,
  },
  {
    ...PASSING_ROW,
    role: null,
    shown: false,
  },
  {
    ...PASSING_ROW,
    methods: [LOOPBACK_GRANT_RELEASE_METHOD],
    shown: false,
  },
  {
    ...PASSING_ROW,
    methods: [LOOPBACK_GRANT_CREATE_METHOD],
    shown: false,
  },
  {
    ...PASSING_ROW,
    tunnel: "unsupported",
    shown: false,
  },
  {
    ...PASSING_ROW,
    hostClient: false,
    shown: false,
  },
  {
    ...PASSING_ROW,
    tunnel: "none",
    shown: false,
  },
  {
    ...PASSING_ROW,
    url: "https://localhost:5173/",
    shown: false,
  },
  {
    ...PASSING_ROW,
    url: "http://example.com/",
    shown: false,
  },
  {
    ...PASSING_ROW,
    device: { kind: "settled", support: WITHOUT_SUBDOMAINS },
    url: SUBDOMAIN_PAGE,
    shown: false,
  },
  {
    ...PASSING_ROW,
    device: { kind: "settled", support: WITH_SUBDOMAINS },
    url: SUBDOMAIN_PAGE,
    shown: true,
  },
];

let rig: Rig | null = null;

function requireRig(): Rig {
  if (rig === null) throw new Error("host client was not installed");
  return rig;
}

function idleHandlers(): HostTunnelHandlers {
  return {
    onOpen: () => undefined,
    onData: () => undefined,
    onEnd: () => undefined,
    onDrain: () => undefined,
    onFinished: () => undefined,
    onReset: () => undefined,
  };
}

function streamWith(
  support: "supported" | "unsupported",
): DebtReportingStreamClient {
  const client = new DebtReportingStreamClient(true);
  client.methodSupport = support;
  return client;
}

function bridgeFor(
  support: Deferred<HostPageViewSupport | null>,
  open: HostPageViewBridge["open"],
): HostPageViewBridge {
  return {
    support: () => support.promise,
    open,
    close: () => Promise.resolve(),
  };
}

const closedOpen: HostPageViewBridge["open"] = () => Promise.resolve("ended");

function installHost(): Rig {
  const granted: LoopbackGrantCreateResponse = {
    ok: true,
    grantId: "grant-fixture-1",
  };
  const released: LoopbackGrantReleaseResponse = { released: true };
  const handlers: MockHandlerMap<typeof hostRpcRegistry> = {
    [LOOPBACK_GRANT_CREATE_METHOD]: () => {
      const scripted = grantScript.responses.shift();
      if (scripted !== undefined) return scripted;
      return granted;
    },
    [LOOPBACK_GRANT_RELEASE_METHOD]: () => releaseScript.response ?? released,
  };
  const messenger = new MockHostMessenger({
    registry: hostRpcRegistry,
    handlers,
    requestId: () => "request-synthetic",
  });
  const directory = new Map([[mockLocalHostEntry.hostId, mockLocalHostEntry]]);
  const invalidator: IHostQueryInvalidator = {
    invalidateHostScope: () => undefined,
  };
  const client = new HostClient({
    registry: hostRpcRegistry,
    messenger,
    invalidator,
    requestCoordinator: null,
    findHostById: (hostId) => directory.get(hostId) ?? null,
  });
  client.setRequestContext(
    createRequestContext({
      identity: identityFromAuthenticatedUser(
        createAuthenticatedUserFixture(undefined),
      ),
      bearerToken: "session-fixture",
      origin: "test",
      connectionId: undefined,
      operationId: undefined,
      externalAbortSignal: undefined,
      cloudAuthorized: true,
    }),
  );
  const requester = client.createRequesterForHostId(mockLocalHostEntry.hostId);
  const installed: Rig = { messenger, requester };
  rig = installed;
  hostClientBox.current = requester;
  return installed;
}

function renderButton(input: RenderInput): QueryClient {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider
        runnerHost={createFakeRunnerHost({ hostPageView: input.bridge })}
      >
        <OpenOnThisPhoneButton
          scope={input.scope}
          hostId={mockLocalHostEntry.hostId}
          url={input.url}
          streamClient={input.streamClient}
        />
      </RunnerHostProvider>
    </QueryClientProvider>,
  );
  return queryClient;
}

function supportSettled(queryClient: QueryClient): boolean {
  return queryClient
    .getQueryCache()
    .getAll()
    .some((query) => {
      const key = query.queryKey;
      return (
        Array.isArray(key) &&
        key[0] === "runner.hostPageView.support" &&
        (query.state.status === "success" || query.state.status === "error")
      );
    });
}

function openMutationStatus(queryClient: QueryClient): string | null {
  for (const mutation of queryClient.getMutationCache().getAll()) {
    const key = mutation.options.mutationKey;
    if (Array.isArray(key) && key[0] === "browser.openOnPhone") {
      return mutation.state.status;
    }
  }
  return null;
}

function whenOpenSettles(queryClient: QueryClient): Promise<void> {
  const isSettled = (): boolean => {
    const status = openMutationStatus(queryClient);
    return status === "success" || status === "error";
  };
  if (isSettled()) return Promise.resolve();
  return new Promise((resolve) => {
    const unsubscribe = queryClient.getMutationCache().subscribe(() => {
      if (isSettled()) {
        unsubscribe();
        resolve();
      }
    });
    if (isSettled()) {
      unsubscribe();
      resolve();
    }
  });
}

function whenSupportSettles(queryClient: QueryClient): Promise<void> {
  if (supportSettled(queryClient)) return Promise.resolve();
  return new Promise((resolve) => {
    const unsubscribe = queryClient.getQueryCache().subscribe(() => {
      if (supportSettled(queryClient)) {
        unsubscribe();
        resolve();
      }
    });
    if (supportSettled(queryClient)) {
      unsubscribe();
      resolve();
    }
  });
}

async function resolveSupportAndCommit(
  queryClient: QueryClient,
  support: Deferred<HostPageViewSupport | null>,
  value: HostPageViewSupport | null,
): Promise<void> {
  await act(async () => {
    support.resolve(value);
    await whenSupportSettles(queryClient);
    await new Promise<void>((resolve) => {
      notifyManager.schedule(resolve);
    });
  });
}

function requestMethods(phases: readonly MockPhaseEvent[]): string[] {
  return phases.flatMap((phase) =>
    phase.kind === "request" ? [phase.method] : [],
  );
}

async function visibleFor(row: GateRow): Promise<boolean> {
  cleanup();
  roleBox.current = row.role;
  hostClientBox.current = row.hostClient ? requireRig().requester : null;
  recordNegotiatedHostMethods(mockLocalHostEntry.hostId, row.methods);
  const support = new Deferred<HostPageViewSupport | null>();
  const bridge =
    row.device.kind === "none" ? null : bridgeFor(support, closedOpen);
  const streamClient = row.tunnel === "none" ? null : streamWith(row.tunnel);
  const queryClient = renderButton({
    bridge,
    scope: row.scope,
    url: row.url,
    streamClient,
  });
  if (row.device.kind === "settled") {
    await resolveSupportAndCommit(queryClient, support, row.device.support);
  }
  return screen.queryByRole("button", { name: LABEL }) !== null;
}

function whenButtonDisabled(
  button: HTMLElement,
  disabled: boolean,
): Promise<void> {
  if (button.hasAttribute("disabled") === disabled) return Promise.resolve();
  return new Promise((resolve) => {
    const observer = new MutationObserver(() => {
      if (button.hasAttribute("disabled") !== disabled) return;
      observer.disconnect();
      resolve();
    });
    observer.observe(button, {
      attributes: true,
      attributeFilter: ["disabled"],
    });
    // A case that times out never sees the change: its observer ends with it.
    onTestFinished(() => {
      observer.disconnect();
    });
  });
}

async function clickOpen(
  open: HostPageViewBridge["open"],
  streamClient: DebtReportingStreamClient,
): Promise<QueryClient> {
  const support = new Deferred<HostPageViewSupport | null>();
  const queryClient = renderButton({
    bridge: bridgeFor(support, open),
    scope: EPIC_SCOPE,
    url: PAGE,
    streamClient,
  });
  await resolveSupportAndCommit(queryClient, support, WITHOUT_SUBDOMAINS);
  fireEvent.click(screen.getByRole("button", { name: LABEL }));
  await whenOpenSettles(queryClient);
  return queryClient;
}

interface VerdictOutcome {
  /** What `view.close` answers. True only when this close is what ended the view. */
  readonly closeResult: boolean;
  readonly reason: HostPageCloseReason;
}

type VerdictDrive = (
  connect: HostPageConnector,
  view: HostPageViewHandle,
  streamClient: DebtReportingStreamClient,
) => Promise<void>;

function verdictView(closeResult: boolean): {
  readonly view: HostPageViewHandle;
  readonly accepted: { current: boolean };
} {
  const accepted = { current: false };
  const view: HostPageViewHandle = {
    close: () => {
      accepted.current = closeResult;
      return closeResult;
    },
  };
  return { view, accepted };
}

/**
 * Resolves `"closed"` only when `view.close` returned true. A connect error
 * that did not close it resolves `"dismissed"`, so a toast means the verdict
 * itself, not the rejection leaking out of `open`.
 */
function hostVerdictOpen(
  drive: VerdictDrive,
  streamClient: DebtReportingStreamClient,
): HostPageViewBridge["open"] {
  return async (_url, connect) => {
    const answered = verdictView(true);
    try {
      await drive(connect, answered.view, streamClient);
    } catch {
      // The verdict rejects connect. The reason comes from the view's answer.
    }
    return answered.accepted.current ? "closed" : "dismissed";
  };
}

/** Pins the close answer and the reason, for a close that lost or a dismissal. */
function hostVerdictOpenAs(
  drive: VerdictDrive,
  streamClient: DebtReportingStreamClient,
  outcome: VerdictOutcome,
): HostPageViewBridge["open"] {
  return async (_url, connect) => {
    const answered = verdictView(outcome.closeResult);
    try {
      await drive(connect, answered.view, streamClient);
    } catch {
      // The verdict rejects connect. The open settles as the test pinned.
    }
    return outcome.reason;
  };
}

describe("OpenOnThisPhoneButton", () => {
  beforeEach(() => {
    resetNegotiatedManifests();
    grantScript.responses = [];
    releaseScript.response = null;
    useDesktopDialogStore.setState({ reportIssueAvailable: false });
    roleBox.current = "editor";
    toastError.mockClear();
    installHost();
    recordNegotiatedHostMethods(mockLocalHostEntry.hostId, BOTH_METHODS);
  });

  afterEach(() => {
    cleanup();
    resetNegotiatedManifests();
    hostClientBox.current = null;
    rig = null;
  });

  it("shows the button only when every gate passes", async () => {
    const shown: boolean[] = [];
    for (const row of GATE_ROWS) {
      shown.push(await visibleFor(row));
    }
    expect(shown).toEqual(GATE_ROWS.map((row) => row.shown));
  });

  it("opens the page and releases the grant after the view closes", async () => {
    const opened: string[] = [];
    const support = new Deferred<HostPageViewSupport | null>();
    const streamClient = streamWith("supported");
    const view: HostPageViewHandle = { close: () => false };
    const bridge = bridgeFor(support, async (url, connect) => {
      opened.push(url);
      await connect(LOCALHOST_TARGET, idleHandlers(), view);
      const session = streamClient.sessions.at(-1);
      if (session === undefined) throw new Error("openStream was not called");
      session.emitClosed({ kind: "caller" });
      return "dismissed";
    });
    const queryClient = renderButton({
      bridge,
      scope: EPIC_SCOPE,
      url: PAGE,
      streamClient,
    });
    await resolveSupportAndCommit(queryClient, support, WITHOUT_SUBDOMAINS);
    fireEvent.click(screen.getByRole("button", { name: LABEL }));
    await whenOpenSettles(queryClient);

    const openRequest: LoopbackTunnelOpenRequest = {
      epicId: "epic-1",
      grantId: "grant-fixture-1",
      port: 5173,
      address: "localhost",
    };
    expect(requestMethods(requireRig().messenger.phases)).toEqual([
      LOOPBACK_GRANT_CREATE_METHOD,
      LOOPBACK_GRANT_RELEASE_METHOD,
    ]);
    expect(opened).toEqual([PAGE]);
    expect(streamClient.subscribes).toEqual([
      { method: LOOPBACK_TUNNEL_OPEN_METHOD, params: openRequest },
    ]);
  });

  it("enables the button at dismissal while the active tunnel drain is pending", async () => {
    const releaseResponse = new Deferred<LoopbackGrantReleaseResponse>();
    releaseScript.response = releaseResponse.promise;
    const connected = new Deferred<void>();
    const dismissed = new Deferred<HostPageCloseReason>();
    const support = new Deferred<HostPageViewSupport | null>();
    const streamClient = streamWith("supported");
    const view: HostPageViewHandle = { close: () => false };
    const bridge = bridgeFor(support, async (_url, connect) => {
      await connect(LOCALHOST_TARGET, idleHandlers(), view);
      connected.resolve(undefined);
      return dismissed.promise;
    });
    const queryClient = renderButton({
      bridge,
      scope: EPIC_SCOPE,
      url: PAGE,
      streamClient,
    });
    await resolveSupportAndCommit(queryClient, support, WITHOUT_SUBDOMAINS);
    fireEvent.click(screen.getByRole("button", { name: LABEL }));
    await connected.promise;

    const button = screen.getByRole("button", { name: LABEL });
    await whenButtonDisabled(button, true);
    expect(streamClient.sessions).toHaveLength(1);

    dismissed.resolve("dismissed");
    try {
      await whenButtonDisabled(button, false);

      expect(openMutationStatus(queryClient)).toBe("success");
      expect(requestMethods(requireRig().messenger.phases)).toEqual([
        LOOPBACK_GRANT_CREATE_METHOD,
      ]);
    } finally {
      const session = streamClient.sessions[0];
      session.emitClosed({ kind: "caller" });
      releaseResponse.resolve({ released: true });
    }
  });

  it("toasts the one failure line when opening the page rejects", async () => {
    await clickOpen(
      () => Promise.reject(new Error("the page closed")),
      streamWith("supported"),
    );

    expect(toastError.mock.calls).toEqual([[FAILED]]);
  });

  it("toasts when the first load fails", async () => {
    await clickOpen(() => Promise.resolve("failed"), streamWith("supported"));

    expect(toastError.mock.calls).toEqual([[FAILED]]);
  });

  it("toasts when the host forbids the grant as the page opens", async () => {
    grantScript.responses = [FORBIDDEN];
    const streamClient = streamWith("supported");
    await clickOpen(
      hostVerdictOpen(async (connect, view) => {
        await connect(LOCALHOST_TARGET, idleHandlers(), view);
      }, streamClient),
      streamClient,
    );

    expect(toastError.mock.calls).toEqual([[FAILED]]);
  });

  it("toasts when a later grant, after the first one is gone, is forbidden", async () => {
    const firstGrant: LoopbackGrantCreateResponse = {
      ok: true,
      grantId: "grant-fixture-1",
    };
    grantScript.responses = [firstGrant, FORBIDDEN];
    const streamClient = streamWith("supported");
    await clickOpen(
      hostVerdictOpen(async (connect, view, client) => {
        await connect(LOCALHOST_TARGET, idleHandlers(), view);
        const session = client.sessions.at(-1);
        if (session === undefined) throw new Error("tunnel was not opened");
        session.emitFatalWithCode(LOOPBACK_GRANT_GONE_CODE, "gone");
        await connect(LOCALHOST_TARGET, idleHandlers(), view);
      }, streamClient),
      streamClient,
    );

    expect(toastError.mock.calls).toEqual([[FAILED]]);
  });

  it("toasts when the host says edit access is gone", async () => {
    const streamClient = streamWith("supported");
    await clickOpen(
      hostVerdictOpen(async (connect, view, client) => {
        await connect(LOCALHOST_TARGET, idleHandlers(), view);
        const session = client.sessions.at(-1);
        if (session === undefined) throw new Error("tunnel was not opened");
        session.emitFatalWithCode(
          LOOPBACK_NO_EDIT_ACCESS_CODE,
          "edit access ended",
        );
      }, streamClient),
      streamClient,
    );

    expect(toastError.mock.calls).toEqual([[FAILED]]);
  });

  it("does not toast when the person dismisses a page the host refused", async () => {
    grantScript.responses = [FORBIDDEN];
    const streamClient = streamWith("supported");
    await clickOpen(
      hostVerdictOpenAs(
        async (connect, view) => {
          await connect(LOCALHOST_TARGET, idleHandlers(), view);
        },
        streamClient,
        { closeResult: true, reason: "dismissed" },
      ),
      streamClient,
    );

    expect(toastError.mock.calls).toEqual([]);
  });

  it("does not toast when the host's close lost and the view still closed", async () => {
    grantScript.responses = [FORBIDDEN];
    const streamClient = streamWith("supported");
    await clickOpen(
      hostVerdictOpenAs(
        async (connect, view) => {
          await connect(LOCALHOST_TARGET, idleHandlers(), view);
        },
        streamClient,
        { closeResult: false, reason: "closed" },
      ),
      streamClient,
    );

    expect(toastError.mock.calls).toEqual([]);
  });

  it("does not toast when the person or the app closes the page", async () => {
    const reasons: readonly HostPageCloseReason[] = [
      "closed",
      "dismissed",
      "background",
    ];
    const calls: unknown[][][] = [];
    for (const reason of reasons) {
      cleanup();
      toastError.mockClear();
      grantScript.responses = [];
      await clickOpen(() => Promise.resolve(reason), streamWith("supported"));
      calls.push(toastError.mock.calls.map((call) => [...call]));
    }

    expect(calls).toEqual([[], [], []]);
  });

  it("renders nothing when the phone has no page view, before any host hook", () => {
    render(
      <RunnerHostProvider
        runnerHost={createFakeRunnerHost({ hostPageView: null })}
      >
        <OpenOnThisPhoneButton
          scope={EPIC_SCOPE}
          hostId={mockLocalHostEntry.hostId}
          url={PAGE}
          streamClient={streamWith("supported")}
        />
      </RunnerHostProvider>,
    );

    expect(screen.queryByRole("button", { name: LABEL })).toBeNull();
  });
});
