import {
  NOISE_SUITE_V1,
  type NoiseSuite,
} from "@traycer/protocol/crypto/noise";
import type { VersionedRpcRegistry } from "@traycer/protocol/framework/index";
import type { VersionedStreamRpcRegistry } from "@traycer/protocol/framework/versioned-stream-rpc";
import { vi } from "vitest";
import type { IRemoteSession } from "../host-transport/remote/remote-session";

/** A remote session that only records what the session cache does to it. */
interface FakeSession extends IRemoteSession<
  VersionedRpcRegistry,
  VersionedStreamRpcRegistry
> {
  readonly closeCalls: number;
  ready: boolean;
  /** The suite the channel negotiated; V1 matches the keyless identities these tests use. */
  suite: NoiseSuite | null;
  closedUnderneath: boolean;
}

export function fakeSession(): FakeSession {
  let closeCalls = 0;
  const session: FakeSession = {
    get closeCalls() {
      return closeCalls;
    },
    ready: false,
    suite: NOISE_SUITE_V1,
    closedUnderneath: false,
    start: vi.fn(),
    isClosed: () => closeCalls > 0 || session.closedUnderneath,
    isReady: () => session.ready,
    // Structural member: this fake models readiness, never silence.
    isSilentFor: () => false,
    sendUnary: vi.fn(async () => ({}) as never),
    forceReconnect: vi.fn(),
    redialIfWaiting: vi.fn(),
    subscribe: vi.fn(() => {
      throw new Error("not exercised by these tests");
    }),
    subscribeAtVersion: vi.fn(() => {
      throw new Error("not exercised by these tests");
    }),
    subscribeWithParamsProvider: vi.fn(() => {
      throw new Error("not exercised by these tests");
    }),
    subscribeWithParamsProviderAtVersion: vi.fn(() => {
      throw new Error("not exercised by these tests");
    }),
    notifyBearerRotated: vi.fn(),
    notifyCloudVerdictChanged: vi.fn(),
    wake: vi.fn(),
    onClosed: () => () => undefined,
    subscribeAvailabilityRecovered: () => () => undefined,
    subscribeReadinessLost: () => () => undefined,
    isHostAttached: () => session.ready,
    subscribeHostAttached: () => () => undefined,
    // Borrow/linger is pure timer-and-map logic; it never negotiates a method,
    // so these answer the inert defaults rather than modelling support changes
    // (`active-remote-sessions.test.ts` is where that behaviour is pinned).
    getMethodSupport: () => "supported",
    getMethodSchemaVersion: () => ({ major: 1, minor: 0 }),
    subscribeMethodSupport: () => () => undefined,
    noiseSuite: () => session.suite,
    terminalFatal: () => null,
    close: () => {
      closeCalls += 1;
    },
  };
  return session;
}
