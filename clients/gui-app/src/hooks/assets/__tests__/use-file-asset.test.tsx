import { act, cleanup, renderHook } from "@testing-library/react";
import { AUTHENTICATED_USER_FIXTURE_ID } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { resetHostConnectionRegistryForTest } from "@traycer-clients/shared/host-client/host-connection-registry";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useEffect, useRef, type ReactNode } from "react";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import {
  DOCX_MEDIA_TYPE,
  type AssetStreamServerFrame,
} from "@traycer/protocol/host/asset-stream-schemas";
import type {
  IStreamSession,
  ServerFrameHandler,
  StatusChangeHandler,
  StreamCloseReason,
  StreamFrameEnvelope,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import {
  hostStreamRpcRegistry,
  type HostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import {
  WsStreamClient,
  type ParamsOf,
} from "@traycer-clients/shared/host-transport/ws-stream-client";

import { installHostRow } from "@/hooks/host/__tests__/installed-host-row";
import { imageBlobCache } from "@/lib/attachments/image-blob-cache";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import {
  PaneSurfaceActivityContext,
  PaneVisibilityContext,
} from "@/components/epic-tabs/pane-visibility-context";
import {
  useFileAsset,
  useHostFileAsset,
  type FileAssetRequest,
} from "../use-file-asset";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { AssetStreamFailureReason } from "@traycer-clients/shared/host-transport/asset-stream-client";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";

const tabHostIdRef = vi.hoisted(() => ({ value: "host-1" }));
const wsStreamClientRef = vi.hoisted(() => ({
  value: null as WsStreamClient<HostStreamRpcRegistry> | null,
}));

type TestStreamBinding = {
  readonly client: WsStreamClient<HostStreamRpcRegistry>;
  readonly transportKey: string;
  readonly pin: () => void;
  readonly unpin: () => void;
  readonly onUnmount?: () => void;
};

const perHookBindingFactoryRef = vi.hoisted(() => ({
  value: null as (() => TestStreamBinding) | null,
}));

vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", () => ({
  useTabHostId: () => tabHostIdRef.value,
}));

const EMPTY_HOST_DIRECTORY = vi.hoisted(() => ({
  onChange: () => ({ dispose() {} }),
  findById: () => null,
}));

vi.mock("@/lib/host", () => ({
  useHostDirectory: () => EMPTY_HOST_DIRECTORY,
  useHostBinding: () => ({ directory: EMPTY_HOST_DIRECTORY }),
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));

const defaultStreamBindingRef = vi.hoisted(() => ({
  // Memoized per `wsStreamClientRef.value` (not rebuilt on every call) - the
  // real `useHostStreamClientBindingFor` returns a REFERENCE-STABLE binding
  // across renders via React state, and `useFileAsset`'s effect now
  // depends on this binding directly. A mock returning a fresh object every
  // call would make that dependency change on EVERY render, re-running the
  // effect forever (caught as an OOM crash, not a normal test failure).
  client: null as WsStreamClient<HostStreamRpcRegistry> | null,
  binding: null as {
    readonly client: WsStreamClient<HostStreamRpcRegistry>;
    readonly transportKey: string;
    readonly pin: () => void;
    readonly unpin: () => void;
  } | null,
}));

vi.mock("@/hooks/host/use-host-stream-client-for", () => ({
  useHostStreamClientFor: () => wsStreamClientRef.value,
  // `useFileAsset` now takes the full binding (transport
  // pin/unpin) - `pin`/`unpin` are no-ops here since the mock's single
  // shared `wsStreamClientRef.value` never actually tears down regardless;
  // tests exercising the pin/unpin CONTRACT itself construct their own
  // per-hook bindings instead of relying on this default.
  useHostStreamClientBindingFor: () => {
    // The early-returns this replaced used to skip the `useEffect` call
    // below on some renders (rules-of-hooks violation: a hook can't be
    // called conditionally) - resolving the binding into a local instead,
    // falling through to an UNCONDITIONAL `useEffect` call every render.
    const bindingRef = useRef<TestStreamBinding | null>(null);
    if (bindingRef.current === null) {
      const factory = perHookBindingFactoryRef.value;
      if (factory !== null) {
        bindingRef.current = factory();
      } else if (wsStreamClientRef.value !== null) {
        if (defaultStreamBindingRef.client !== wsStreamClientRef.value) {
          defaultStreamBindingRef.client = wsStreamClientRef.value;
          defaultStreamBindingRef.binding = {
            client: wsStreamClientRef.value,
            transportKey: "test-transport",
            pin: () => {},
            unpin: () => {},
          };
        }
        bindingRef.current = defaultStreamBindingRef.binding;
      }
    }
    useEffect(() => {
      const binding = bindingRef.current;
      return () => binding?.onUnmount?.();
    }, []);
    return bindingRef.current;
  },
}));

class MockStreamSession implements IStreamSession {
  private serverFrameHandler: ServerFrameHandler | null = null;
  private statusChangeHandler: StatusChangeHandler | null = null;
  closed: boolean = false;

  onServerFrame(handler: ServerFrameHandler): void {
    this.serverFrameHandler = handler;
  }

  onStatusChange(handler: StatusChangeHandler): void {
    this.statusChangeHandler = handler;
  }

  sendClientFrame(
    _envelope: StreamFrameEnvelope,
    _binaryPayload: Uint8Array | null,
  ): void {}

  getNegotiatedSchemaVersion(): SchemaVersion | null {
    return null;
  }

  hasSentOpenRequest(): boolean {
    return false;
  }
  requestReconnect(): void {}

  close(): void {
    this.closed = true;
    this.statusChangeHandler?.("closed", { kind: "caller" }, null, null);
  }

  emitFrame(
    frame: AssetStreamServerFrame,
    binaryPayload: Uint8Array | null,
  ): void {
    const handler = this.serverFrameHandler;
    if (handler === null) return;
    const envelope = { ...frame } satisfies StreamFrameEnvelope;
    handler(envelope, binaryPayload);
  }

  emitStatus(
    status: "connecting" | "open" | "reconnecting" | "closed",
    reason: StreamCloseReason | null,
  ): void {
    this.statusChangeHandler?.(status, reason, null, null);
  }
}

class MockWsStreamClient extends WsStreamClient<HostStreamRpcRegistry> {
  readonly sessions: MockStreamSession[] = [];
  readonly requests: { readonly method: string; readonly params: unknown }[] =
    [];
  closeCalls: number = 0;

  constructor() {
    super({
      clientIdentity: TEST_CLIENT_IDENTITY,
      registry: hostStreamRpcRegistry,
      // This endpoint resolves no host, so there is none to name.
      hostId: null,
      endpoint: () => null,
      bearer: () => null,
      userId: AUTHENTICATED_USER_FIXTURE_ID,
      auth: null,
      clock: null,
      hostCredentialMint: null,
      onHostCredentialState: null,
      evidence: NO_TRANSPORT_EVIDENCE,
      webSocketFactory: {
        create: () => {
          throw new Error("MockWsStreamClient should not open a websocket");
        },
      },
      dialTimeoutMs: 1_000,
      openAckTimeoutMs: 1_000,
      pingIntervalMs: 25_000,
      pongTimeoutMs: 50_000,
      initialBackoffMs: 10,
      maxBackoffMs: 1_000,
    });
  }

  override subscribe<Method extends keyof HostStreamRpcRegistry & string>(
    method: Method,
    params: ParamsOf<HostStreamRpcRegistry, Method>,
  ): IStreamSession {
    const session = new MockStreamSession();
    this.sessions.push(session);
    this.requests.push({ method, params });
    return session;
  }

  override close(reason: string): void {
    this.closeCalls += 1;
    super.close(reason);
  }
}

interface PerHookTransport {
  readonly client: MockWsStreamClient;
  pinCalls: number;
  unpinCalls: number;
}

function enablePerHookTransports(): PerHookTransport[] {
  const transports: PerHookTransport[] = [];
  perHookBindingFactoryRef.value = () => {
    const transport: PerHookTransport = {
      client: new MockWsStreamClient(),
      pinCalls: 0,
      unpinCalls: 0,
    };
    transports.push(transport);
    let pinCount = 0;
    let unmountedWhilePinned = false;
    return {
      client: transport.client,
      transportKey: `per-hook-${transports.length}`,
      pin: () => {
        transport.pinCalls += 1;
        pinCount += 1;
      },
      unpin: () => {
        transport.unpinCalls += 1;
        pinCount = Math.max(0, pinCount - 1);
        if (pinCount === 0 && unmountedWhilePinned) {
          transport.client.close("test-pinned-transport-teardown");
        }
      },
      onUnmount: () => {
        if (pinCount === 0) {
          transport.client.close("test-transport-teardown");
        } else {
          unmountedWhilePinned = true;
        }
      },
    };
  };
  return transports;
}

const WORKSPACE_REQUEST: FileAssetRequest = {
  method: "workspace",
  workspacePath: "/repo",
  filePath: "images/logo.png",
};

const FILE_ASSET_HOST_ROW = {
  ...mockLocalHostEntry,
  hostId: "host-1",
  version: "1.0.0",
};

const GIT_REQUEST: FileAssetRequest = {
  method: "git",
  runningDir: "/repo",
  filePath: "images/logo.png",
  previousPath: "images/old-logo.png",
  side: "old",
  stage: "staged",
  coalesceRevision: "git-revision-1",
};

interface PaneTestState {
  focused: boolean;
  visible: boolean;
}

function makePaneWrapper(state: PaneTestState) {
  return ({ children }: { readonly children: ReactNode }) => (
    <PaneSurfaceActivityContext.Provider
      value={{ focused: state.focused, visible: state.visible }}
    >
      <PaneVisibilityContext.Provider value={state.visible}>
        {children}
      </PaneVisibilityContext.Provider>
    </PaneSurfaceActivityContext.Provider>
  );
}

function headerFrame(
  contentIdentity: string,
  sizeBytes: number,
): AssetStreamServerFrame {
  return {
    kind: "assetHeader",
    hasBinaryPayload: false,
    mediaType: "image/png",
    sizeBytes,
    width: 120,
    height: 80,
    contentIdentity,
  };
}

function emitHeader(
  session: MockStreamSession,
  contentIdentity: string,
  sizeBytes: number,
): void {
  session.emitFrame(headerFrame(contentIdentity, sizeBytes), null);
}

function emitBytes(session: MockStreamSession, bytes: readonly number[]): void {
  session.emitFrame(
    {
      kind: "assetChunk",
      hasBinaryPayload: true,
      index: 0,
      byteLength: bytes.length,
    },
    new Uint8Array(bytes),
  );
  session.emitFrame({ kind: "assetComplete", hasBinaryPayload: false }, null);
}

function emitFailure(
  session: MockStreamSession,
  reason: AssetStreamFailureReason,
): void {
  switch (reason) {
    case "unsupported-method":
      session.emitStatus("closed", {
        kind: "fatalError",
        signInVerdict: null,
        details: {
          code: "INCOMPATIBLE",
          reason: "workspace.streamAsset is unsupported",
          incompatibleMethods: [
            {
              method: "workspace.streamAsset",
              clientCanonical: null,
              hostCanonical: null,
              blocking: "host-missing-method",
            },
          ],
          upgradeGuidance: {
            clientShouldUpgrade: false,
            hostShouldUpgrade: true,
          },
        },
      });
      return;
    case "fatal":
      session.emitStatus("closed", {
        kind: "fatalError",
        signInVerdict: null,
        details: {
          code: "FATAL",
          reason: "stream failed",
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
      });
      return;
    case "interrupted":
      session.emitStatus("closed", null);
      return;
    case "length-mismatch":
      emitHeader(session, "length-mismatch", 3);
      session.emitFrame(
        {
          kind: "assetChunk",
          hasBinaryPayload: true,
          index: 0,
          byteLength: 1,
        },
        new Uint8Array([1]),
      );
      session.emitFrame(
        { kind: "assetComplete", hasBinaryPayload: false },
        null,
      );
      return;
    case "not-found":
    case "not-image":
    case "mismatch":
    case "too-large":
    case "too-many-pixels":
    case "read-failed":
      session.emitFrame(
        {
          kind: "assetError",
          hasBinaryPayload: false,
          error: `host reported ${reason}`,
          reason,
        },
        null,
      );
      return;
  }
}

async function flushPromises(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

// One row per DISTINCT plumbing path through `emitFailure` below - not one
// per `AssetStreamFailureReason` value. `unsupported-method` is covered by
// its own dedicated test in asset-stream-client.test.ts; the other five
// `assetError`-reason values (not-image, mismatch, too-large, too-many-
// pixels, read-failed) share the exact same `case "assetError"` plumbing as
// `not-found` below and only differ in a `FAILURE_MESSAGES` string, which
// `Record<AssetStreamFailureReason, string>` already makes exhaustive at
// compile time. `read-failed` is the exception: it stands in for every
// `assetError` reason that is NOT `not-found`, the one reason that reports
// the file as missing.
const FALLBACK_CASES = [
  {
    reason: "fatal",
    expected: "This image could not be loaded.",
    totalBytes: null,
    missing: false,
  },
  {
    reason: "interrupted",
    expected: "The image transfer was interrupted.",
    totalBytes: null,
    missing: false,
  },
  {
    reason: "length-mismatch",
    expected: "The image transfer did not complete.",
    totalBytes: 3,
    missing: false,
  },
  {
    reason: "not-found",
    expected: "This file could not be found.",
    totalBytes: null,
    missing: true,
  },
  {
    reason: "read-failed",
    expected: "This image could not be read.",
    totalBytes: null,
    missing: false,
  },
] satisfies readonly {
  readonly reason: AssetStreamFailureReason;
  readonly expected: string;
  readonly totalBytes: number | null;
  readonly missing: boolean;
}[];

let mockWsStreamClient: MockWsStreamClient;
let urlCounter = 0;
const createObjectUrlMock = vi.fn(
  (_blob: Blob) => `blob:image/${++urlCounter}`,
);
const revokeObjectUrlMock = vi.fn((_url: string) => undefined);
const originalCreateObjectURLDescriptor = Object.getOwnPropertyDescriptor(
  URL,
  "createObjectURL",
);
const originalRevokeObjectURLDescriptor = Object.getOwnPropertyDescriptor(
  URL,
  "revokeObjectURL",
);

function restoreUrlMethod(
  name: "createObjectURL" | "revokeObjectURL",
  descriptor: PropertyDescriptor | undefined,
): void {
  if (descriptor === undefined) {
    Reflect.deleteProperty(URL, name);
    return;
  }
  Object.defineProperty(URL, name, descriptor);
}

beforeEach(() => {
  vi.useFakeTimers();
  urlCounter = 0;
  createObjectUrlMock.mockClear();
  revokeObjectUrlMock.mockClear();
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    writable: true,
    value: createObjectUrlMock,
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    configurable: true,
    writable: true,
    value: revokeObjectUrlMock,
  });

  mockWsStreamClient = new MockWsStreamClient();
  wsStreamClientRef.value = mockWsStreamClient;
  tabHostIdRef.value = "host-1";
});

afterEach(async () => {
  cleanup();
  resetHostConnectionRegistryForTest();
  perHookBindingFactoryRef.value = null;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10_000);
  });
  // "session"-retention entries (immutable git object identities) never
  // revoke on their own - advancing timers above only clears grace-retention
  // ones. This is the shared app-wide singleton, so a leftover session entry
  // from one test would otherwise leak into every later test's size()/URL
  // assertions.
  imageBlobCache.clear();
  wsStreamClientRef.value = null;
  vi.restoreAllMocks();
  vi.useRealTimers();
  restoreUrlMethod("createObjectURL", originalCreateObjectURLDescriptor);
  restoreUrlMethod("revokeObjectURL", originalRevokeObjectURLDescriptor);
});

describe("useFileAsset", () => {
  it("surfaces the header before bytes finish and then resolves a blob URL", async () => {
    const { result, unmount } = renderHook(() =>
      useFileAsset(WORKSPACE_REQUEST),
    );

    expect(mockWsStreamClient.sessions).toHaveLength(1);
    const session = mockWsStreamClient.sessions[0];

    expect(result.current.status).toBe("loading");
    act(() => {
      emitHeader(session, "workspace-identity", 3);
    });

    const { reportDecodeFailure, ...headerState } = result.current;
    expect(typeof reportDecodeFailure).toBe("function");
    expect(headerState).toEqual({
      status: "header",
      url: null,
      meta: {
        mediaType: "image/png",
        sizeBytes: 3,
        width: 120,
        height: 80,
      },
      reason: null,
      missing: false,
      totalBytes: 3,
      servedFromCache: false,
    });
    expect(createObjectUrlMock).not.toHaveBeenCalled();

    act(() => {
      session.emitFrame(
        {
          kind: "assetChunk",
          hasBinaryPayload: true,
          index: 0,
          byteLength: 3,
        },
        new Uint8Array([1, 2, 3]),
      );
    });
    expect(result.current.status).toBe("header");

    act(() => {
      session.emitFrame(
        { kind: "assetComplete", hasBinaryPayload: false },
        null,
      );
    });
    await flushPromises();
    expect(result.current.status).toBe("ready");

    expect(result.current.url).toBe("blob:image/1");
    unmount();
  });

  it("creates one URL per identity, shares it, and revokes it after the last release", async () => {
    const first = renderHook(() => useFileAsset(WORKSPACE_REQUEST));
    expect(mockWsStreamClient.sessions).toHaveLength(1);
    const firstSession = mockWsStreamClient.sessions[0];

    const second = renderHook(() => useFileAsset(WORKSPACE_REQUEST));
    expect(mockWsStreamClient.sessions).toHaveLength(1);
    act(() => {
      emitHeader(firstSession, "shared-identity", 3);
    });

    // Both mounts joined the same pre-header subscription, so the one
    // underlying session remains open until the shared transfer settles.
    expect(firstSession.closed).toBe(false);

    act(() => {
      emitBytes(firstSession, [1, 2, 3]);
    });

    await flushPromises();
    expect(first.result.current.status).toBe("ready");
    expect(second.result.current.status).toBe("ready");

    expect(first.result.current.url).toBe("blob:image/1");
    expect(second.result.current.url).toBe("blob:image/1");
    // `first` owns the fetch (its header triggered the fetcher that
    // `emitBytes` above feeds); `second` resolves from the shared cache
    // without ever invoking its own fetcher - a genuine cache hit, and
    // exactly the case a fresh `<img>` remount can't detect via
    // `img.complete`.
    expect(first.result.current.servedFromCache).toBe(false);
    expect(second.result.current.servedFromCache).toBe(true);
    expect(createObjectUrlMock).toHaveBeenCalledTimes(1);
    // The shared session self-closes once the assetComplete frame lands.
    expect(firstSession.closed).toBe(true);

    first.unmount();
    expect(revokeObjectUrlMock).not.toHaveBeenCalled();
    second.unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(revokeObjectUrlMock).toHaveBeenCalledWith("blob:image/1");
    expect(revokeObjectUrlMock).toHaveBeenCalledTimes(1);
    expect(imageBlobCache.size()).toBe(0);
  });

  it("opens exactly one subscription for concurrent first mounts", async () => {
    const first = renderHook(() => useFileAsset(WORKSPACE_REQUEST));
    const second = renderHook(() => useFileAsset(WORKSPACE_REQUEST));

    // This boundary assertion is the regression guard: same-URL sharing alone
    // would also pass against the pre-coalescing implementation.
    expect(mockWsStreamClient.sessions).toHaveLength(1);
    const session = mockWsStreamClient.sessions[0];

    act(() => {
      emitHeader(session, "concurrent-identity", 3);
      emitBytes(session, [1, 2, 3]);
    });
    await flushPromises();

    expect(first.result.current.status).toBe("ready");
    expect(second.result.current.status).toBe("ready");
    expect(second.result.current.servedFromCache).toBe(true);
    first.unmount();
    second.unmount();
  });

  it("replays the header to a late concurrent subscriber", async () => {
    const first = renderHook(() => useFileAsset(WORKSPACE_REQUEST));
    expect(mockWsStreamClient.sessions).toHaveLength(1);
    const session = mockWsStreamClient.sessions[0];

    act(() => {
      emitHeader(session, "late-join-identity", 3);
    });

    const second = renderHook(() => useFileAsset(WORKSPACE_REQUEST));
    expect(mockWsStreamClient.sessions).toHaveLength(1);

    act(() => {
      emitBytes(session, [1, 2, 3]);
    });
    await flushPromises();

    expect(first.result.current.status).toBe("ready");
    expect(second.result.current.status).toBe("ready");
    expect(first.result.current.url).toBe("blob:image/1");
    expect(second.result.current.url).toBe("blob:image/1");
    first.unmount();
    second.unmount();
  });

  it("replays a shared failure to a late concurrent subscriber", async () => {
    const first = renderHook(() => useFileAsset(WORKSPACE_REQUEST));
    expect(mockWsStreamClient.sessions).toHaveLength(1);
    const session = mockWsStreamClient.sessions[0];

    act(() => {
      emitHeader(session, "late-failure-identity", 3);
    });

    const second = renderHook(() => useFileAsset(WORKSPACE_REQUEST));
    expect(mockWsStreamClient.sessions).toHaveLength(1);

    act(() => {
      emitFailure(session, "fatal");
    });
    await flushPromises();

    expect(first.result.current.status).toBe("fallback");
    expect(second.result.current.status).toBe("fallback");

    const third = renderHook(() => useFileAsset(WORKSPACE_REQUEST));
    expect(mockWsStreamClient.sessions).toHaveLength(2);
    const retrySession = mockWsStreamClient.sessions[1];
    act(() => {
      emitHeader(retrySession, "late-failure-identity", 3);
    });
    expect(third.result.current.status).toBe("header");

    first.unmount();
    second.unmount();
    third.unmount();
  });

  it("resumes a same-identity reconnect without leaking its cache lease", async () => {
    const { result, unmount } = renderHook(() =>
      useFileAsset(WORKSPACE_REQUEST),
    );
    expect(mockWsStreamClient.sessions).toHaveLength(1);
    const session = mockWsStreamClient.sessions[0];

    act(() => {
      emitHeader(session, "reconnect-identity", 3);
      session.emitFrame(
        {
          kind: "assetChunk",
          hasBinaryPayload: true,
          index: 0,
          byteLength: 1,
        },
        new Uint8Array([1]),
      );
      session.emitStatus("reconnecting", null);
      emitHeader(session, "reconnect-identity", 3);
      emitBytes(session, [4, 5, 6]);
    });
    await flushPromises();

    expect(result.current.status).toBe("ready");
    expect(result.current.url).toBe("blob:image/1");
    expect(imageBlobCache.size()).toBe(1);

    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(imageBlobCache.size()).toBe(0);
    expect(revokeObjectUrlMock).toHaveBeenCalledWith("blob:image/1");
  });

  it("falls back when a reconnect reports a changed identity", async () => {
    const { result, unmount } = renderHook(() =>
      useFileAsset(WORKSPACE_REQUEST),
    );
    expect(mockWsStreamClient.sessions).toHaveLength(1);
    const session = mockWsStreamClient.sessions[0];

    act(() => {
      emitHeader(session, "reconnect-old-identity", 3);
      session.emitStatus("reconnecting", null);
      emitHeader(session, "reconnect-new-identity", 2);
    });
    await flushPromises();

    expect(result.current.status).toBe("fallback");
    expect(result.current.reason).toBe("This image could not be loaded.");
    expect(imageBlobCache.size()).toBe(0);
    unmount();
  });

  it("reports the file as missing when a reconnect's retry finds it deleted", async () => {
    const { result, unmount } = renderHook(() =>
      useFileAsset(WORKSPACE_REQUEST),
    );
    expect(mockWsStreamClient.sessions).toHaveLength(1);
    const session = mockWsStreamClient.sessions[0];

    // The header already arrived, so the failure travels through the blob
    // cache's rejection rather than the pre-header path.
    act(() => {
      emitHeader(session, "deleted-during-reconnect", 3);
      session.emitStatus("reconnecting", null);
      emitFailure(session, "not-found");
    });
    await flushPromises();

    expect(result.current.status).toBe("fallback");
    expect(result.current.reason).toBe("This file could not be found.");
    expect(result.current.missing).toBe(true);
    expect(imageBlobCache.size()).toBe(0);
    unmount();
  });

  it("reports a browser decode failure by discarding the ready asset", async () => {
    const { result, unmount } = renderHook(() =>
      useFileAsset(WORKSPACE_REQUEST),
    );
    const session = mockWsStreamClient.sessions[0];
    act(() => {
      emitHeader(session, "decode-failure", 3);
      emitBytes(session, [1, 2, 3]);
    });
    await flushPromises();
    expect(result.current.status).toBe("ready");
    const url = result.current.url;

    act(() => {
      result.current.reportDecodeFailure();
    });

    expect(revokeObjectUrlMock).toHaveBeenCalledWith(url);
    expect(imageBlobCache.size()).toBe(0);
    expect(result.current).toMatchObject({
      status: "fallback",
      url: null,
      meta: null,
      reason: "This image could not be decoded.",
    });
    unmount();
  });

  it("discards an immutable git asset on browser decode failure", async () => {
    const { result, unmount } = renderHook(() => useFileAsset(GIT_REQUEST));
    const session = mockWsStreamClient.sessions[0];
    act(() => {
      emitHeader(session, "decode-session", 3);
      emitBytes(session, [4, 5, 6]);
    });
    await flushPromises();
    expect(result.current.status).toBe("ready");

    act(() => {
      result.current.reportDecodeFailure();
    });

    expect(revokeObjectUrlMock).toHaveBeenCalledWith("blob:image/1");
    expect(imageBlobCache.size()).toBe(0);
    expect(result.current.reason).toBe("This image could not be decoded.");
    unmount();
  });

  it("makes repeated decode-failure reports idempotent", async () => {
    const { result, unmount } = renderHook(() =>
      useFileAsset(WORKSPACE_REQUEST),
    );
    const session = mockWsStreamClient.sessions[0];
    act(() => {
      emitHeader(session, "decode-twice", 3);
      emitBytes(session, [1, 2, 3]);
    });
    await flushPromises();
    expect(result.current.status).toBe("ready");

    act(() => {
      result.current.reportDecodeFailure();
      result.current.reportDecodeFailure();
    });

    expect(revokeObjectUrlMock).toHaveBeenCalledTimes(1);
    expect(imageBlobCache.size()).toBe(0);
    expect(result.current.status).toBe("fallback");
    expect(result.current.reason).toBe("This image could not be decoded.");
    unmount();
  });

  it("discards the ready asset when a stale decode error arrives after unmount", async () => {
    const { result, unmount } = renderHook(() => useFileAsset(GIT_REQUEST));
    const session = mockWsStreamClient.sessions[0];
    act(() => {
      emitHeader(session, "decode-after-unmount", 3);
      emitBytes(session, [4, 5, 6]);
    });
    await flushPromises();
    expect(result.current.status).toBe("ready");
    const reportDecodeFailure = result.current.reportDecodeFailure;

    unmount();
    expect(() => reportDecodeFailure()).not.toThrow();
    expect(imageBlobCache.size()).toBe(0);
    expect(revokeObjectUrlMock).toHaveBeenCalledWith("blob:image/1");
  });

  it("ignores a decode reporter captured before the request changes", async () => {
    const secondRequest: FileAssetRequest = {
      method: "workspace",
      workspacePath: "/repo",
      filePath: "images/second.png",
    };
    const { result, rerender, unmount } = renderHook(
      ({ request }: { readonly request: FileAssetRequest }) =>
        useFileAsset(request),
      { initialProps: { request: WORKSPACE_REQUEST } },
    );
    const firstSession = mockWsStreamClient.sessions[0];
    act(() => {
      emitHeader(firstSession, "stale-reporter", 3);
      emitBytes(firstSession, [1, 2, 3]);
    });
    await flushPromises();
    expect(result.current.status).toBe("ready");
    const staleReporter = result.current.reportDecodeFailure;

    rerender({ request: secondRequest });
    expect(mockWsStreamClient.sessions).toHaveLength(2);
    const secondSession = mockWsStreamClient.sessions[1];
    expect(result.current.status).toBe("loading");

    act(() => {
      staleReporter();
    });
    expect(result.current.status).toBe("loading");
    expect(revokeObjectUrlMock).not.toHaveBeenCalled();

    act(() => {
      emitHeader(secondSession, "current-request", 3);
      emitBytes(secondSession, [4, 5, 6]);
    });
    await flushPromises();
    expect(result.current.status).toBe("ready");
    expect(result.current.url).toBe("blob:image/2");
    unmount();
  });

  it("rejoins a git image's in-flight stream when remounted", async () => {
    const first = renderHook(() => useFileAsset(GIT_REQUEST));
    expect(mockWsStreamClient.sessions).toHaveLength(1);
    const firstSession = mockWsStreamClient.sessions[0];

    act(() => {
      emitHeader(firstSession, "remount-in-flight", 3);
    });
    expect(first.result.current.status).toBe("header");
    first.unmount();
    expect(firstSession.closed).toBe(false);
    expect(imageBlobCache.size()).toBe(1);

    const remounted = renderHook(() => useFileAsset(GIT_REQUEST));
    expect(mockWsStreamClient.sessions).toHaveLength(1);
    expect(remounted.result.current.status).toBe("header");
    act(() => {
      emitBytes(firstSession, [1, 2, 3]);
    });
    await flushPromises();
    expect(remounted.result.current.status).toBe("ready");
    expect(createObjectUrlMock).toHaveBeenCalledTimes(1);
    remounted.unmount();
  });

  it("opens a new revision stream while an old consumer keeps its stream alive", async () => {
    const first = renderHook(() => useFileAsset(GIT_REQUEST));
    const second = renderHook(() => useFileAsset(GIT_REQUEST));
    expect(mockWsStreamClient.sessions).toHaveLength(1);
    const sharedSession = mockWsStreamClient.sessions[0];

    act(() => {
      emitHeader(sharedSession, "revision-r1", 3);
    });
    expect(first.result.current.status).toBe("header");
    expect(second.result.current.status).toBe("header");
    first.unmount();

    const remounted = renderHook(() =>
      useFileAsset({
        ...GIT_REQUEST,
        coalesceRevision: "git-revision-2",
      }),
    );
    expect(mockWsStreamClient.sessions).toHaveLength(2);
    const remountedSession = mockWsStreamClient.sessions[1];
    expect(remounted.result.current.status).toBe("loading");

    act(() => {
      emitBytes(sharedSession, [7, 8, 9]);
    });
    await flushPromises();
    expect(second.result.current.status).toBe("ready");
    expect(remounted.result.current.status).toBe("loading");

    act(() => {
      emitHeader(remountedSession, "revision-r2", 3);
      emitBytes(remountedSession, [4, 5, 6]);
    });
    await flushPromises();
    expect(remounted.result.current.status).toBe("ready");
    expect(remounted.result.current.url).toBe("blob:image/2");
    second.unmount();
    remounted.unmount();
  });

  it("keeps a replacement URL after another subscriber reports the old one", async () => {
    const first = renderHook(() => useFileAsset(WORKSPACE_REQUEST));
    const stale = renderHook(() => useFileAsset(WORKSPACE_REQUEST));
    const firstSession = mockWsStreamClient.sessions[0];
    act(() => {
      emitHeader(firstSession, "decode-remount", 3);
      emitBytes(firstSession, [1, 2, 3]);
    });
    await flushPromises();
    expect(first.result.current.status).toBe("ready");
    expect(stale.result.current.url).toBe(first.result.current.url);

    act(() => {
      first.result.current.reportDecodeFailure();
    });
    first.unmount();

    const second = renderHook(() => useFileAsset(WORKSPACE_REQUEST));
    expect(mockWsStreamClient.sessions).toHaveLength(2);
    const secondSession = mockWsStreamClient.sessions[1];
    act(() => {
      emitHeader(secondSession, "decode-remount", 3);
      emitBytes(secondSession, [7, 8, 9]);
    });
    await flushPromises();

    expect(second.result.current.status).toBe("ready");
    const replacementUrl = second.result.current.url;
    expect(createObjectUrlMock).toHaveBeenCalledTimes(2);

    act(() => stale.result.current.reportDecodeFailure());
    expect(stale.result.current.status).toBe("fallback");
    expect(revokeObjectUrlMock).not.toHaveBeenCalledWith(replacementUrl);
    stale.unmount();
    second.unmount();
  });

  it("keeps the owning stream alive when its first mount unmounts mid-fetch", async () => {
    const first = renderHook(() => useFileAsset(WORKSPACE_REQUEST));
    expect(mockWsStreamClient.sessions).toHaveLength(1);
    const firstSession = mockWsStreamClient.sessions[0];

    const second = renderHook(() => useFileAsset(WORKSPACE_REQUEST));
    expect(mockWsStreamClient.sessions).toHaveLength(1);
    act(() => {
      emitHeader(firstSession, "shared-in-flight", 3);
    });

    first.unmount();
    expect(firstSession.closed).toBe(false);

    act(() => {
      emitBytes(firstSession, [1, 2, 3]);
    });
    await flushPromises();

    expect(second.result.current.status).toBe("ready");
    expect(second.result.current.url).toBe("blob:image/1");
    expect(firstSession.closed).toBe(true);
    second.unmount();
  });

  it("retries a shared identity after the owning stream fails", async () => {
    const first = renderHook(() => useFileAsset(WORKSPACE_REQUEST));
    expect(mockWsStreamClient.sessions).toHaveLength(1);
    const firstSession = mockWsStreamClient.sessions[0];

    const second = renderHook(() => useFileAsset(WORKSPACE_REQUEST));
    expect(mockWsStreamClient.sessions).toHaveLength(1);
    act(() => {
      emitHeader(firstSession, "retryable-identity", 3);
      firstSession.emitFrame(
        { kind: "assetChunk", hasBinaryPayload: true, index: 0, byteLength: 1 },
        new Uint8Array([1]),
      );
      firstSession.emitFrame(
        { kind: "assetComplete", hasBinaryPayload: false },
        null,
      );
    });
    await flushPromises();

    expect(first.result.current.status).toBe("fallback");
    expect(second.result.current.status).toBe("fallback");
    expect(imageBlobCache.size()).toBe(0);

    const third = renderHook(() => useFileAsset(WORKSPACE_REQUEST));
    expect(mockWsStreamClient.sessions).toHaveLength(2);
    const thirdSession = mockWsStreamClient.sessions[1];
    act(() => {
      emitHeader(thirdSession, "retryable-identity", 3);
    });

    expect(third.result.current.status).toBe("header");
    expect(thirdSession.closed).toBe(false);
    expect(imageBlobCache.size()).toBe(1);

    first.unmount();
    second.unmount();
    third.unmount();
  });

  it("opens the git stream and keys the old side separately", async () => {
    const acquireSpy = vi.spyOn(imageBlobCache, "acquire");
    const { result, unmount } = renderHook(() => useFileAsset(GIT_REQUEST));

    expect(mockWsStreamClient.sessions).toHaveLength(1);
    const session = mockWsStreamClient.sessions[0];
    expect(mockWsStreamClient.requests[0]).toEqual({
      method: "git.streamFileAsset",
      params: {
        runningDir: "/repo",
        filePath: "images/logo.png",
        previousPath: "images/old-logo.png",
        side: "old",
        stage: "staged",
      },
    });

    act(() => {
      emitHeader(session, "git-oid", 3);
      emitBytes(session, [4, 5, 6]);
    });
    await flushPromises();
    expect(result.current.status).toBe("ready");
    unmount();

    expect(acquireSpy).toHaveBeenCalledWith(
      JSON.stringify([
        // The cache key's first element is the account+host scope pair
        // (`assetHostScope`), not a bare hostId - no account is signed in
        // in this test, so `accountId` is `null`.
        JSON.stringify([null, "host-1"]),
        "git-old",
        "/repo",
        "images/logo.png",
        "git-oid",
      ]),
      "image/png",
      // The scoped shape, not a bare function: `acquire` derives its entry
      // identity from `scopeKey`, so a byte source cannot reach the cache
      // without declaring what it authorizes against.
      expect.objectContaining({ scopeKey: "file-asset" }),
      "session",
    );
  });

  // Rename case: the old side of a rename must classify by
  // its PREVIOUS path, not the new one - `docs/report.bin` alone would read
  // as a generic binary and lose the PDF-specific fallback copy/telemetry.
  it("classifies a git rename's old side as a document by its previous PDF path", async () => {
    const renameOldSideRequest: FileAssetRequest = {
      method: "git",
      runningDir: "/repo",
      filePath: "docs/report.bin",
      previousPath: "docs/report.pdf",
      side: "old",
      stage: "staged",
      coalesceRevision: "git-revision-1",
    };
    const { result, unmount } = renderHook(() =>
      useFileAsset(renameOldSideRequest),
    );
    expect(mockWsStreamClient.sessions).toHaveLength(1);
    const session = mockWsStreamClient.sessions[0];

    act(() => {
      emitFailure(session, "too-large");
    });
    await flushPromises();

    expect(result.current.status).toBe("fallback");
    expect(result.current.reason).toBe("This PDF is too large to preview.");
    unmount();
  });

  // Over-cap telemetry is recorded in the SHARED entry's single failure path
  // (`acquireSharedAssetSubscription`), not in each mounted consumer's own
  // `onFailure` listener - two coalesced consumers of the same too-large PDF
  // stream must therefore record exactly one `PdfPreviewTooLarge` event, not
  // one per consumer.
  it("tracks exactly one PdfPreviewTooLarge event for two coalesced consumers", async () => {
    const track = vi.spyOn(Analytics.getInstance(), "track");
    const pdfRequest: FileAssetRequest = {
      method: "workspace",
      workspacePath: "/repo",
      filePath: "docs/report.pdf",
    };
    const first = renderHook(() => useFileAsset(pdfRequest));
    const second = renderHook(() => useFileAsset(pdfRequest));

    expect(mockWsStreamClient.sessions).toHaveLength(1);
    const session = mockWsStreamClient.sessions[0];

    act(() => {
      emitFailure(session, "too-large");
    });
    await flushPromises();

    expect(first.result.current.status).toBe("fallback");
    expect(second.result.current.status).toBe("fallback");
    const pdfTooLargeCalls = track.mock.calls.filter(
      ([event]) => event === AnalyticsEvent.PdfPreviewTooLarge,
    );
    expect(pdfTooLargeCalls).toHaveLength(1);
    expect(pdfTooLargeCalls[0]?.[1]).toEqual({ surface: "workspace" });

    first.unmount();
    second.unmount();
  });

  // Each document format has its OWN over-cap event, so the 20 MiB cap's
  // evidence stream can be read per format rather than as one PDF-shaped
  // total.
  it("tracks DocxPreviewTooLarge, not the PDF event, for an over-cap Word document", async () => {
    const track = vi.spyOn(Analytics.getInstance(), "track");
    const docxRequest: FileAssetRequest = {
      method: "workspace",
      workspacePath: "/repo",
      filePath: "docs/brief.docx",
    };
    const { result, unmount } = renderHook(() => useFileAsset(docxRequest));

    expect(mockWsStreamClient.sessions).toHaveLength(1);
    const session = mockWsStreamClient.sessions[0];

    act(() => {
      emitFailure(session, "too-large");
    });
    await flushPromises();

    expect(result.current.status).toBe("fallback");
    expect(result.current.reason).toBe(
      "This Word document is too large to preview.",
    );
    const docxTooLargeCalls = track.mock.calls.filter(
      ([event]) => event === AnalyticsEvent.DocxPreviewTooLarge,
    );
    expect(docxTooLargeCalls).toHaveLength(1);
    expect(docxTooLargeCalls[0]?.[1]).toEqual({ surface: "workspace" });
    expect(
      track.mock.calls.filter(
        ([event]) => event === AnalyticsEvent.PdfPreviewTooLarge,
      ),
    ).toHaveLength(0);
    unmount();
  });

  // The wire literal is historical ("unsupported asset type"); for a document
  // request it means the host negotiated below the minor that admitted the
  // format, so the copy has to read as an old host rather than as a bad file.
  it("reads a Word document's refused admission as an unsupported host", async () => {
    const docxRequest: FileAssetRequest = {
      method: "workspace",
      workspacePath: "/repo",
      filePath: "docs/brief.docx",
    };
    const { result, unmount } = renderHook(() => useFileAsset(docxRequest));
    const session = mockWsStreamClient.sessions[0];

    act(() => {
      emitFailure(session, "not-image");
    });
    await flushPromises();

    expect(result.current.status).toBe("fallback");
    expect(result.current.reason).toBe(
      "This host does not support Word document previews yet.",
    );
    unmount();
  });

  it("reports a Word document's render failure in the format's own words", async () => {
    const docxRequest: FileAssetRequest = {
      method: "workspace",
      workspacePath: "/repo",
      filePath: "docs/brief.docx",
    };
    const { result, unmount } = renderHook(() => useFileAsset(docxRequest));
    const session = mockWsStreamClient.sessions[0];
    act(() => {
      session.emitFrame(
        {
          kind: "assetHeader",
          hasBinaryPayload: false,
          mediaType: DOCX_MEDIA_TYPE,
          sizeBytes: 3,
          width: null,
          height: null,
          contentIdentity: "docx-render-failure",
        },
        null,
      );
      emitBytes(session, [1, 2, 3]);
    });
    await flushPromises();
    expect(result.current.status).toBe("ready");

    act(() => {
      result.current.reportDecodeFailure();
    });

    expect(result.current).toMatchObject({
      status: "fallback",
      url: null,
      meta: null,
      reason: "This Word document could not be rendered.",
    });
    unmount();
  });

  it.each(FALLBACK_CASES)(
    "maps $reason to its exact fallback message (missing: $missing)",
    async ({ reason, expected, totalBytes, missing }) => {
      const { result, unmount } = renderHook(() =>
        useFileAsset(WORKSPACE_REQUEST),
      );
      expect(mockWsStreamClient.sessions).toHaveLength(1);
      const session = mockWsStreamClient.sessions[0];

      act(() => {
        emitFailure(session, reason);
      });
      await flushPromises();
      expect(result.current.status).toBe("fallback");

      expect(result.current.reason).toBe(expected);
      expect(result.current.missing).toBe(missing);
      expect(result.current.meta).toBeNull();
      expect(result.current.totalBytes).toBe(totalBytes);
      unmount();
    },
  );

  it("keeps the in-flight stream until grace elapses after last unmount", async () => {
    const acquireSpy = vi.spyOn(imageBlobCache, "acquire");
    const { result, unmount } = renderHook(() =>
      useFileAsset(WORKSPACE_REQUEST),
    );
    expect(mockWsStreamClient.sessions).toHaveLength(1);
    const session = mockWsStreamClient.sessions[0];

    act(() => {
      emitHeader(session, "cancelled-identity", 3);
    });
    expect(result.current.status).toBe("header");

    unmount();

    expect(session.closed).toBe(false);
    expect(imageBlobCache.size()).toBe(1);
    expect(acquireSpy).toHaveBeenCalledWith(
      JSON.stringify([
        // The cache key's first element is the account+host scope pair
        // (`assetHostScope`), not a bare hostId - no account is signed in
        // in this test, so `accountId` is `null`.
        JSON.stringify([null, "host-1"]),
        "workspace",
        "/repo",
        "images/logo.png",
        "cancelled-identity",
      ]),
      "image/png",
      // The scoped shape, not a bare function: `acquire` derives its entry
      // identity from `scopeKey`, so a byte source cannot reach the cache
      // without declaring what it authorizes against.
      expect.objectContaining({ scopeKey: "file-asset" }),
      "grace",
    );
    expect(createObjectUrlMock).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(session.closed).toBe(true);
    expect(imageBlobCache.size()).toBe(0);
  });

  it("ignores frames from a superseded request", async () => {
    const secondRequest: FileAssetRequest = {
      method: "workspace",
      workspacePath: "/repo",
      filePath: "images/second.png",
    };
    const { result, rerender, unmount } = renderHook(
      ({ request }: { readonly request: FileAssetRequest }) =>
        useFileAsset(request),
      { initialProps: { request: WORKSPACE_REQUEST } },
    );

    expect(mockWsStreamClient.sessions).toHaveLength(1);
    const firstSession = mockWsStreamClient.sessions[0];

    rerender({ request: secondRequest });
    expect(mockWsStreamClient.sessions).toHaveLength(2);
    const secondSession = mockWsStreamClient.sessions[1];
    expect(firstSession.closed).toBe(true);
    expect(result.current.status).toBe("loading");

    act(() => {
      emitHeader(firstSession, "stale-identity", 3);
      emitBytes(firstSession, [1, 2, 3]);
    });
    expect(result.current.status).toBe("loading");

    act(() => {
      emitHeader(secondSession, "current-identity", 3);
      emitBytes(secondSession, [4, 5, 6]);
    });
    await flushPromises();
    expect(result.current.status).toBe("ready");
    expect(result.current.meta?.sizeBytes).toBe(3);
    expect(result.current.url).toBe("blob:image/1");
    unmount();
  });

  it("reopens a worktree-backed request on a blurred-to-focused transition", async () => {
    const paneState: PaneTestState = { focused: true, visible: true };
    const wrapper = makePaneWrapper(paneState);
    const { result, rerender, unmount } = renderHook(
      () => useFileAsset(WORKSPACE_REQUEST),
      { wrapper },
    );

    expect(mockWsStreamClient.sessions).toHaveLength(1);
    const firstSession = mockWsStreamClient.sessions[0];
    act(() => {
      emitHeader(firstSession, "focus-refresh", 3);
      emitBytes(firstSession, [1, 2, 3]);
    });
    await flushPromises();
    expect(result.current.status).toBe("ready");

    paneState.focused = false;
    rerender();
    expect(mockWsStreamClient.sessions).toHaveLength(1);

    paneState.focused = true;
    rerender();
    await flushPromises();
    expect(mockWsStreamClient.sessions).toHaveLength(2);
    unmount();
  });

  it("finishes an in-flight refocus refresh when the host reports a new version", async () => {
    const host = installHostRow(FILE_ASSET_HOST_ROW);
    const paneState: PaneTestState = { focused: true, visible: true };
    const { result, rerender } = renderHook(
      () => useFileAsset(WORKSPACE_REQUEST),
      { wrapper: makePaneWrapper(paneState) },
    );

    act(() => emitFailure(mockWsStreamClient.sessions[0], "not-found"));
    expect(result.current.missing).toBe(true);

    paneState.focused = false;
    rerender();
    paneState.focused = true;
    rerender();
    expect(mockWsStreamClient.sessions).toHaveLength(2);
    const refresh = mockWsStreamClient.sessions[1];

    act(() => host.report({ ...FILE_ASSET_HOST_ROW, version: "2.0.0" }));
    expect(mockWsStreamClient.sessions).toHaveLength(2);
    expect(refresh.closed).toBe(false);

    act(() => {
      emitHeader(refresh, "restored-file", 3);
      emitBytes(refresh, [1, 2, 3]);
    });
    await flushPromises();
    expect(result.current.status).toBe("ready");
  });

  it.each([
    {
      content: "the same content",
      identity: "displayed-image",
      bytes: [1, 2, 3],
    },
    {
      content: "changed content",
      identity: "replacement-image",
      bytes: [4, 5, 6],
    },
  ])(
    "refetches $content after the displayed image fails to decode",
    async ({ identity, bytes }) => {
      const host = installHostRow(FILE_ASSET_HOST_ROW);
      const paneState: PaneTestState = { focused: true, visible: true };
      const { result, rerender } = renderHook(
        () => useFileAsset(WORKSPACE_REQUEST),
        { wrapper: makePaneWrapper(paneState) },
      );
      const first = mockWsStreamClient.sessions[0];
      act(() => {
        emitHeader(first, "displayed-image", 3);
        emitBytes(first, [1, 2, 3]);
      });
      await flushPromises();

      paneState.focused = false;
      rerender();
      paneState.focused = true;
      rerender();
      expect(result.current.status).toBe("ready");
      const rejectedUrl = result.current.url;
      const refresh = mockWsStreamClient.sessions[1];

      act(() => result.current.reportDecodeFailure());
      expect(result.current).toMatchObject({
        status: "fallback",
        reason: "This image could not be decoded.",
      });
      expect(revokeObjectUrlMock).toHaveBeenCalledWith(rejectedUrl);

      act(() => host.report({ ...FILE_ASSET_HOST_ROW, version: "2.0.0" }));
      expect(mockWsStreamClient.sessions).toHaveLength(2);
      expect(refresh.closed).toBe(false);

      act(() => {
        emitHeader(refresh, identity, 3);
        emitBytes(refresh, bytes);
      });
      await flushPromises();
      expect(result.current).toMatchObject({
        status: "ready",
        url: "blob:image/2",
        servedFromCache: false,
      });
    },
  );

  it("does not coalesce one pane's refocus refresh onto another pane's stream", async () => {
    const firstPaneState: PaneTestState = { focused: true, visible: true };
    const secondPaneState: PaneTestState = { focused: true, visible: true };
    const first = renderHook(() => useFileAsset(WORKSPACE_REQUEST), {
      wrapper: makePaneWrapper(firstPaneState),
    });
    const second = renderHook(() => useFileAsset(WORKSPACE_REQUEST), {
      wrapper: makePaneWrapper(secondPaneState),
    });

    expect(mockWsStreamClient.sessions).toHaveLength(1);
    const firstSession = mockWsStreamClient.sessions[0];
    act(() => {
      emitHeader(firstSession, "first-pane-refresh", 3);
    });
    expect(first.result.current.status).toBe("header");
    expect(second.result.current.status).toBe("header");

    secondPaneState.focused = false;
    second.rerender();
    secondPaneState.focused = true;
    second.rerender();
    await flushPromises();

    expect(mockWsStreamClient.sessions).toHaveLength(2);
    const secondSession = mockWsStreamClient.sessions[1];
    expect(firstSession.closed).toBe(false);
    expect(first.result.current.status).toBe("header");

    act(() => {
      emitHeader(secondSession, "second-pane-refresh", 3);
      emitBytes(secondSession, [4, 5, 6]);
    });
    await flushPromises();
    expect(second.result.current.status).toBe("ready");

    act(() => {
      emitBytes(firstSession, [1, 2, 3]);
    });
    await flushPromises();
    expect(first.result.current.status).toBe("ready");

    first.unmount();
    second.unmount();
  });

  it("does not collide when two panes refocus at different times", async () => {
    const firstPaneState: PaneTestState = { focused: true, visible: true };
    const secondPaneState: PaneTestState = { focused: true, visible: true };
    const first = renderHook(() => useFileAsset(WORKSPACE_REQUEST), {
      wrapper: makePaneWrapper(firstPaneState),
    });
    const second = renderHook(() => useFileAsset(WORKSPACE_REQUEST), {
      wrapper: makePaneWrapper(secondPaneState),
    });

    expect(mockWsStreamClient.sessions).toHaveLength(1);
    const initialSession = mockWsStreamClient.sessions[0];
    act(() => {
      emitHeader(initialSession, "stale-before-refocus", 3);
    });
    expect(first.result.current.status).toBe("header");
    expect(second.result.current.status).toBe("header");

    firstPaneState.focused = false;
    first.rerender();
    firstPaneState.focused = true;
    first.rerender();
    await flushPromises();

    expect(mockWsStreamClient.sessions).toHaveLength(2);
    const firstRefreshSession = mockWsStreamClient.sessions[1];
    expect(initialSession.closed).toBe(false);
    expect(second.result.current.status).toBe("header");

    secondPaneState.focused = false;
    second.rerender();
    secondPaneState.focused = true;
    second.rerender();
    await flushPromises();

    expect(mockWsStreamClient.sessions).toHaveLength(3);
    const secondRefreshSession = mockWsStreamClient.sessions[2];
    expect(secondRefreshSession).not.toBe(firstRefreshSession);
    expect(firstRefreshSession.closed).toBe(false);

    first.unmount();
    second.unmount();
  });

  it("does not reopen an immutable git-object request on refocus", async () => {
    const paneState: PaneTestState = { focused: true, visible: true };
    const wrapper = makePaneWrapper(paneState);
    const { result, rerender, unmount } = renderHook(
      () => useFileAsset(GIT_REQUEST),
      { wrapper },
    );

    expect(mockWsStreamClient.sessions).toHaveLength(1);
    const firstSession = mockWsStreamClient.sessions[0];
    act(() => {
      emitHeader(firstSession, "immutable-git-oid", 3);
      emitBytes(firstSession, [4, 5, 6]);
    });
    await flushPromises();
    expect(result.current.status).toBe("ready");

    paneState.focused = false;
    rerender();
    paneState.focused = true;
    rerender();
    await flushPromises();

    expect(mockWsStreamClient.sessions).toHaveLength(1);
    unmount();
  });

  it("keeps an owner's per-hook transport alive for a joined transfer", async () => {
    const transports = enablePerHookTransports();
    const first = renderHook(() => useFileAsset(WORKSPACE_REQUEST));
    const second = renderHook(() => useFileAsset(WORKSPACE_REQUEST));

    expect(transports).toHaveLength(2);
    expect(transports[0].client.sessions).toHaveLength(1);
    expect(transports[1].client.sessions).toHaveLength(0);
    expect(transports[0].pinCalls).toBe(1);

    const session = transports[0].client.sessions[0];
    act(() => {
      emitHeader(session, "joined-transport", 3);
    });
    first.unmount();

    expect(transports[0].client.closeCalls).toBe(0);
    expect(transports[0].unpinCalls).toBe(0);

    act(() => {
      emitBytes(session, [1, 2, 3]);
    });
    await flushPromises();

    expect(second.result.current.status).toBe("ready");
    expect(transports[0].unpinCalls).toBe(1);
    expect(transports[0].client.closeCalls).toBe(1);

    second.unmount();
    expect(transports[0].client.closeCalls).toBe(1);
    expect(transports[1].client.closeCalls).toBe(1);
  });

  it("closes an unshared transport after its settled hook unmounts", async () => {
    const transports = enablePerHookTransports();
    const { result, unmount } = renderHook(() =>
      useFileAsset(WORKSPACE_REQUEST),
    );

    expect(transports).toHaveLength(1);
    const transport = transports[0];
    const session = transport.client.sessions[0];
    act(() => {
      emitHeader(session, "unshared-transport", 3);
      emitBytes(session, [1, 2, 3]);
    });
    await flushPromises();

    expect(result.current.status).toBe("ready");
    expect(transport.pinCalls).toBe(1);
    expect(transport.unpinCalls).toBe(1);
    expect(transport.client.closeCalls).toBe(0);

    unmount();
    expect(transport.client.closeCalls).toBe(1);
  });

  it("defers the creator transport close until its pin is released", async () => {
    const transports = enablePerHookTransports();
    const { unmount } = renderHook(() => useFileAsset(WORKSPACE_REQUEST));
    const second = renderHook(() => useFileAsset(WORKSPACE_REQUEST));

    const transport = transports[0];
    const session = transport.client.sessions[0];
    act(() => {
      emitHeader(session, "deferred-close", 3);
    });
    unmount();

    expect(transport.pinCalls).toBe(1);
    expect(transport.unpinCalls).toBe(0);
    expect(transport.client.closeCalls).toBe(0);

    act(() => {
      emitBytes(session, [1, 2, 3]);
    });
    await flushPromises();

    expect(transport.unpinCalls).toBe(1);
    expect(transport.client.closeCalls).toBe(1);
    second.unmount();
    expect(transport.client.closeCalls).toBe(1);
  });
});

describe("useHostFileAsset (explicit host scope)", () => {
  afterEach(() => {
    useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  });

  it("resolves a stream for an explicitly passed hostId, without any tab context", async () => {
    const { result, unmount } = renderHook(() =>
      useHostFileAsset({
        hostId: "host-1",
        request: WORKSPACE_REQUEST,
        focused: true,
        refreshKey: 0,
      }),
    );
    expect(mockWsStreamClient.sessions).toHaveLength(1);
    const session = mockWsStreamClient.sessions[0];

    act(() => {
      emitHeader(session, "explicit-host-identity", 3);
      emitBytes(session, [1, 2, 3]);
    });
    await flushPromises();

    expect(result.current.status).toBe("ready");
    unmount();
  });

  it("reopens on a blurred-to-focused transition driven by the plain `focused` prop, without a Pane context", async () => {
    const { result, rerender, unmount } = renderHook(
      ({ focused }: { readonly focused: boolean }) =>
        useHostFileAsset({
          hostId: "host-1",
          request: WORKSPACE_REQUEST,
          focused,
          refreshKey: 0,
        }),
      { initialProps: { focused: true } },
    );
    expect(mockWsStreamClient.sessions).toHaveLength(1);
    const firstSession = mockWsStreamClient.sessions[0];
    act(() => {
      emitHeader(firstSession, "explicit-focus-refresh", 3);
      emitBytes(firstSession, [1, 2, 3]);
    });
    await flushPromises();
    expect(result.current.status).toBe("ready");

    rerender({ focused: false });
    expect(mockWsStreamClient.sessions).toHaveLength(1);

    rerender({ focused: true });
    await flushPromises();
    expect(mockWsStreamClient.sessions).toHaveLength(2);
    unmount();
  });

  it("reopens on a refreshKey bump for the identical host+request, and a late frame from the old stream can't repaint it", async () => {
    const { result, rerender, unmount } = renderHook(
      ({ refreshKey }: { readonly refreshKey: number }) =>
        useHostFileAsset({
          hostId: "host-1",
          request: WORKSPACE_REQUEST,
          focused: true,
          refreshKey,
        }),
      { initialProps: { refreshKey: 1 } },
    );
    expect(mockWsStreamClient.sessions).toHaveLength(1);
    const firstSession = mockWsStreamClient.sessions[0];
    act(() => {
      emitHeader(firstSession, "before-refresh", 3);
      emitBytes(firstSession, [1, 2, 3]);
    });
    await flushPromises();
    expect(result.current.status).toBe("ready");
    expect(result.current.url).toBe("blob:image/1");

    rerender({ refreshKey: 2 });
    expect(mockWsStreamClient.sessions).toHaveLength(2);
    const secondSession = mockWsStreamClient.sessions[1];

    // A late frame from the SUPERSEDED (refreshKey:1) stream must not repaint
    // the hook now that refreshKey:2's own request is current.
    act(() => {
      emitHeader(firstSession, "stale-same-path", 3);
      emitBytes(firstSession, [9, 9, 9]);
    });
    await flushPromises();
    expect(result.current.status).toBe("loading");

    act(() => {
      emitHeader(secondSession, "after-refresh", 3);
      emitBytes(secondSession, [4, 5, 6]);
    });
    await flushPromises();
    expect(result.current.status).toBe("ready");
    expect(result.current.url).toBe("blob:image/2");
    unmount();
  });

  it("opens a fresh stream when the signed-in account changes, for the identical host+request", () => {
    const { unmount } = renderHook(() =>
      useHostFileAsset({
        hostId: "host-1",
        request: WORKSPACE_REQUEST,
        focused: true,
        refreshKey: 0,
      }),
    );
    expect(mockWsStreamClient.sessions).toHaveLength(1);

    act(() => {
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: "acct-1", username: "acct-1" },
      });
    });

    expect(mockWsStreamClient.sessions).toHaveLength(2);
    unmount();
  });
});
