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
import { FakeTunnelStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type {
  HostPageCloseReason,
  HostPageConnectionTarget,
  HostPageConnector,
  HostPageViewBridge,
  HostPageViewHandle,
  HostPageViewSupport,
} from "@traycer-clients/shared/platform/host-page-view";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { sandboxHostEntryWithoutOwner } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import type { PermissionRole } from "@traycer/protocol/host/epic/unary-schemas";
import {
  LOOPBACK_NOT_ADMITTED_CODE,
  LOOPBACK_TARGET_REFUSED_CODE,
  type LoopbackTunnelOpenForSessionRequest,
} from "@traycer/protocol/host/loopback-tunnel";
import { LOOPBACK_SESSION_TUNNEL_OPEN_METHOD } from "@traycer/protocol/host/tunnel-stream";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { HostResourceScope } from "@traycer/protocol/host/resource-scope";
import type { HostTunnelHandlers } from "@traycer/protocol/host-transport/remote/tunnel-client";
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
function sandboxEntry(label: string) {
  return {
    ...sandboxHostEntryWithoutOwner(mockLocalHostEntry.hostId),
    label,
  };
}
type ToastError = (
  message: ReactNode,
  options: ExternalToast | undefined,
) => string;

interface EpicRoleBox {
  current: PermissionRole | null;
}

const roleBox = vi.hoisted((): EpicRoleBox => ({ current: "editor" }));
const toastError = vi.hoisted(() => vi.fn<ToastError>());
const directoryEntry = vi.hoisted(
  (): { current: HostDirectoryEntry | null } => ({ current: null }),
);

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
  readonly tunnel: "supported" | "unsupported" | "none";
  readonly url: string;
  readonly shown: boolean;
}

const PASSING_ROW: GateRow = {
  device: { kind: "settled", support: WITHOUT_SUBDOMAINS },
  scope: EPIC_SCOPE,
  role: "editor",
  tunnel: "supported",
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
    tunnel: "unsupported",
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
): FakeTunnelStreamClient {
  const client = new FakeTunnelStreamClient(true);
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
          hostEntry={directoryEntry.current}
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

async function visibleFor(row: GateRow): Promise<boolean> {
  cleanup();
  roleBox.current = row.role;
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
  streamClient: FakeTunnelStreamClient,
  url: string,
): Promise<QueryClient> {
  const support = new Deferred<HostPageViewSupport | null>();
  const queryClient = renderButton({
    bridge: bridgeFor(support, open),
    scope: EPIC_SCOPE,
    url,
    streamClient,
  });
  await resolveSupportAndCommit(queryClient, support, WITHOUT_SUBDOMAINS);
  fireEvent.click(screen.getByRole("button", { name: LABEL }));
  await whenOpenSettles(queryClient);
  return queryClient;
}

interface VerdictOutcome {
  /** Whether the host accepted the close request. */
  readonly closeResult: boolean;
  readonly reason: HostPageCloseReason;
}

type VerdictDrive = (
  connect: HostPageConnector,
  view: HostPageViewHandle,
  streamClient: FakeTunnelStreamClient,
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

/** A toast follows a confirmed host close, not a connect rejection alone. */
function hostVerdictOpen(
  drive: VerdictDrive,
  streamClient: FakeTunnelStreamClient,
): HostPageViewBridge["open"] {
  return async (_url, connect) => {
    const answered = verdictView(true);
    try {
      await drive(connect, answered.view, streamClient);
    } catch {
      // The verdict rejects connect. The reason comes from the view's answer.
    }
    return answered.accepted.current ? "host-closed" : "dismissed";
  };
}

/** Pins the close answer and the reason, for a close that lost or a dismissal. */
function hostVerdictOpenAs(
  drive: VerdictDrive,
  streamClient: FakeTunnelStreamClient,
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
    useDesktopDialogStore.setState({ reportIssueAvailable: false });
    roleBox.current = "editor";
    toastError.mockClear();
    directoryEntry.current = {
      ...mockLocalHostEntry,
      label: "Studio",
    };
  });

  afterEach(() => {
    cleanup();
    directoryEntry.current = null;
  });

  it("shows the button only when every gate passes, on a host that serves openForSession and no grant verbs", async () => {
    const shown: boolean[] = [];
    for (const row of GATE_ROWS) {
      shown.push(await visibleFor(row));
    }
    expect(shown).toEqual(GATE_ROWS.map((row) => row.shown));
  });

  it("opens the page through loopbackTunnel.openForSession with its port and address only", async () => {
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

    const openRequest: LoopbackTunnelOpenForSessionRequest = {
      port: 5173,
      address: "localhost",
    };
    expect(opened).toEqual([PAGE]);
    expect(streamClient.subscribes).toEqual([
      { method: LOOPBACK_SESSION_TUNNEL_OPEN_METHOD, params: openRequest },
    ]);
  });

  it("enables the button at dismissal while the active tunnel drain is pending", async () => {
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
      expect(streamClient.sessions[0].closed).toBe(false);
    } finally {
      streamClient.sessions[0].emitClosed({ kind: "caller" });
    }
  });

  it("toasts the one failure line when opening the page rejects", async () => {
    await clickOpen(
      () => Promise.reject(new Error("the page closed")),
      streamWith("supported"),
      PAGE,
    );

    expect(toastError.mock.calls).toEqual([[FAILED]]);
  });

  it("toasts when the first load fails", async () => {
    await clickOpen(
      () => Promise.resolve("failed"),
      streamWith("supported"),
      PAGE,
    );

    expect(toastError.mock.calls).toEqual([[FAILED]]);
  });

  it("keeps the generic wording when a first-load failure has no refusal verdict", async () => {
    const streamClient = streamWith("supported");
    await clickOpen(
      () => Promise.resolve("first-load-failed"),
      streamClient,
      PAGE,
    );
    expect(toastError.mock.calls).toEqual([[FAILED]]);
  });

  it("uses the literal host label in a confirmed session refusal", async () => {
    directoryEntry.current = { ...mockLocalHostEntry, label: "the host" };
    const streamClient = streamWith("supported");
    await clickOpen(
      hostVerdictOpen(async (connect, view, client) => {
        await connect(LOCALHOST_TARGET, idleHandlers(), view);
        const session = client.sessions.at(-1);
        if (session === undefined) throw new Error("tunnel was not opened");
        session.emitFatalWithCode(LOOPBACK_NOT_ADMITTED_CODE, "not admitted");
      }, streamClient),
      streamClient,
      PAGE,
    );

    expect(toastError.mock.calls).toEqual([
      ["the host refused this connection."],
    ]);
  });

  it("toasts when the host does not admit the session", async () => {
    const streamClient = streamWith("supported");
    await clickOpen(
      hostVerdictOpen(async (connect, view, client) => {
        await connect(LOCALHOST_TARGET, idleHandlers(), view);
        const session = client.sessions.at(-1);
        if (session === undefined) throw new Error("tunnel was not opened");
        session.emitFatalWithCode(LOOPBACK_NOT_ADMITTED_CODE, "not admitted");
      }, streamClient),
      streamClient,
      PAGE,
    );

    expect(toastError.mock.calls).toEqual([
      ["Studio refused this connection."],
    ]);
  });

  it("keeps the confirmed session refusal after tunnel data reached the page", async () => {
    const streamClient = streamWith("supported");
    const received = new Deferred<void>();
    await clickOpen(
      hostVerdictOpen(async (connect, view, client) => {
        await connect(
          LOCALHOST_TARGET,
          {
            ...idleHandlers(),
            onData: () => received.resolve(undefined),
          },
          view,
        );
        const session = client.sessions.at(-1);
        if (session === undefined) throw new Error("tunnel was not opened");
        session.emit({ kind: "accept", hasBinaryPayload: false }, null);
        session.emit(
          { kind: "data", hasBinaryPayload: true },
          Uint8Array.of(1),
        );
        await received.promise;
        session.emitFatalWithCode(LOOPBACK_NOT_ADMITTED_CODE, "not admitted");
      }, streamClient),
      streamClient,
      PAGE,
    );

    expect(toastError.mock.calls).toEqual([
      ["Studio refused this connection."],
    ]);
  });

  it("keeps a legacy ambiguous closed result silent even after a refusal", async () => {
    const streamClient = streamWith("supported");
    await clickOpen(
      hostVerdictOpenAs(
        async (connect, view, client) => {
          await connect(LOCALHOST_TARGET, idleHandlers(), view);
          const session = client.sessions.at(-1);
          if (session === undefined) throw new Error("tunnel was not opened");
          session.emitFatalWithCode(LOOPBACK_NOT_ADMITTED_CODE, "not admitted");
        },
        streamClient,
        { closeResult: true, reason: "closed" },
      ),
      streamClient,
      PAGE,
    );

    expect(toastError.mock.calls).toEqual([]);
  });

  it("reports a refused opening port only when every matching first-target attempt refused before data", async () => {
    const streamClient = streamWith("supported");
    await clickOpen(
      hostVerdictOpenAs(
        async (connect, view, client) => {
          await connect(LOCALHOST_TARGET, idleHandlers(), view);
          let session = client.sessions.at(-1);
          if (session === undefined)
            throw new Error("first tunnel was not opened");
          session.emitFatalWithCode(LOOPBACK_TARGET_REFUSED_CODE, "refused");
          await connect(LOCALHOST_TARGET, idleHandlers(), view);
          session = client.sessions.at(-1);
          if (session === undefined)
            throw new Error("second tunnel was not opened");
          session.emitFatalWithCode(LOOPBACK_TARGET_REFUSED_CODE, "refused");
        },
        streamClient,
        { closeResult: true, reason: "first-load-failed" },
      ),
      streamClient,
      PAGE,
    );

    expect(toastError.mock.calls).toEqual([
      ["Can't reach port 5173 on Studio."],
    ]);
  });

  it("uses the default HTTP port when matching a refused opening address", async () => {
    const streamClient = streamWith("supported");
    const defaultPortTarget: HostPageConnectionTarget = {
      host: "localhost",
      port: 80,
    };
    await clickOpen(
      hostVerdictOpenAs(
        async (connect, view, client) => {
          await connect(defaultPortTarget, idleHandlers(), view);
          const session = client.sessions.at(-1);
          if (session === undefined) throw new Error("tunnel was not opened");
          session.emitFatalWithCode(LOOPBACK_TARGET_REFUSED_CODE, "refused");
        },
        streamClient,
        { closeResult: true, reason: "first-load-failed" },
      ),
      streamClient,
      "http://localhost/",
    );

    expect(toastError.mock.calls).toEqual([["Can't reach port 80 on Studio."]]);
  });

  it("uses sandbox and unnamed computer fallbacks for a confirmed session refusal", async () => {
    directoryEntry.current = sandboxEntry("Preview");
    const sandboxStream = streamWith("supported");
    await clickOpen(
      hostVerdictOpen(async (connect, view, client) => {
        await connect(LOCALHOST_TARGET, idleHandlers(), view);
        const session = client.sessions.at(-1);
        if (session === undefined) throw new Error("tunnel was not opened");
        session.emitFatalWithCode(LOOPBACK_NOT_ADMITTED_CODE, "not admitted");
      }, sandboxStream),
      sandboxStream,
      PAGE,
    );
    expect(toastError.mock.calls).toEqual([
      ["Preview refused this connection."],
    ]);

    cleanup();
    toastError.mockClear();
    directoryEntry.current = {
      ...mockLocalHostEntry,
      label: mockLocalHostEntry.hostId,
    };
    const unnamedStream = streamWith("supported");
    await clickOpen(
      hostVerdictOpen(async (connect, view, client) => {
        await connect(LOCALHOST_TARGET, idleHandlers(), view);
        const session = client.sessions.at(-1);
        if (session === undefined) throw new Error("tunnel was not opened");
        session.emitFatalWithCode(LOOPBACK_NOT_ADMITTED_CODE, "not admitted");
      }, unnamedStream),
      unnamedStream,
      PAGE,
    );
    expect(toastError.mock.calls).toEqual([
      ["That computer refused this connection."],
    ]);

    cleanup();
    toastError.mockClear();
    directoryEntry.current = sandboxEntry(mockLocalHostEntry.hostId);
    const unnamedSandboxStream = streamWith("supported");
    await clickOpen(
      hostVerdictOpen(async (connect, view, client) => {
        await connect(LOCALHOST_TARGET, idleHandlers(), view);
        const session = client.sessions.at(-1);
        if (session === undefined) throw new Error("tunnel was not opened");
        session.emitFatalWithCode(LOOPBACK_NOT_ADMITTED_CODE, "not admitted");
      }, unnamedSandboxStream),
      unnamedSandboxStream,
      PAGE,
    );
    expect(toastError.mock.calls).toEqual([
      ["That sandbox refused this connection."],
    ]);
  });

  it("does not toast when the host refuses one connection's target", async () => {
    const streamClient = streamWith("supported");
    await clickOpen(
      hostVerdictOpen(async (connect, view, client) => {
        await connect(LOCALHOST_TARGET, idleHandlers(), view);
        const session = client.sessions.at(-1);
        if (session === undefined) throw new Error("tunnel was not opened");
        session.emitFatalWithCode(LOOPBACK_TARGET_REFUSED_CODE, "refused");
      }, streamClient),
      streamClient,
      PAGE,
    );

    expect(toastError.mock.calls).toEqual([]);
  });

  it("does not toast after the tile unmounts while the phone open is pending", async () => {
    const support = new Deferred<HostPageViewSupport | null>();
    const entered = new Deferred<void>();
    const finishOpen = new Deferred<HostPageCloseReason>();
    const queryClient = renderButton({
      bridge: bridgeFor(support, async () => {
        entered.resolve(undefined);
        return finishOpen.promise;
      }),
      scope: EPIC_SCOPE,
      url: PAGE,
      streamClient: streamWith("supported"),
    });
    await resolveSupportAndCommit(queryClient, support, WITHOUT_SUBDOMAINS);
    fireEvent.click(screen.getByRole("button", { name: LABEL }));
    await entered.promise;
    cleanup();
    finishOpen.resolve("failed");
    await whenOpenSettles(queryClient);

    expect(openMutationStatus(queryClient)).toBe("error");
    expect(toastError.mock.calls).toEqual([]);
  });

  it("does not toast when the person dismisses a page the host refused", async () => {
    const streamClient = streamWith("supported");
    await clickOpen(
      hostVerdictOpenAs(
        async (connect, view, client) => {
          await connect(LOCALHOST_TARGET, idleHandlers(), view);
          const session = client.sessions.at(-1);
          if (session === undefined) throw new Error("tunnel was not opened");
          session.emitFatalWithCode(LOOPBACK_NOT_ADMITTED_CODE, "refused");
        },
        streamClient,
        { closeResult: true, reason: "dismissed" },
      ),
      streamClient,
      PAGE,
    );

    expect(toastError.mock.calls).toEqual([]);
  });

  it("does not toast when the host's close lost and the view still closed", async () => {
    const streamClient = streamWith("supported");
    await clickOpen(
      hostVerdictOpenAs(
        async (connect, view, client) => {
          await connect(LOCALHOST_TARGET, idleHandlers(), view);
          const session = client.sessions.at(-1);
          if (session === undefined) throw new Error("tunnel was not opened");
          session.emitFatalWithCode(LOOPBACK_NOT_ADMITTED_CODE, "refused");
        },
        streamClient,
        { closeResult: false, reason: "closed" },
      ),
      streamClient,
      PAGE,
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
      await clickOpen(
        () => Promise.resolve(reason),
        streamWith("supported"),
        PAGE,
      );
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
          hostEntry={directoryEntry.current}
          url={PAGE}
          streamClient={streamWith("supported")}
        />
      </RunnerHostProvider>,
    );

    expect(screen.queryByRole("button", { name: LABEL })).toBeNull();
  });
});
