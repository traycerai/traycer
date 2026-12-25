import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import { recordNegotiatedStreamMethodVersions } from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import { CLIENT_SERVED_STREAM_MAJORS } from "@traycer-clients/shared/host-transport/served-stream-majors";
import type { ParamsOf } from "@traycer-clients/shared/host-transport/ws-stream-client";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import { buildStreamManifest } from "@traycer/protocol/framework/stream-compat";
import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import type {
  IStreamSession,
  ServerFrameHandler,
  StatusChangeHandler,
  StreamFrameEnvelope,
} from "@traycer/protocol/host-transport/stream-session";
import {
  hostStreamRpcRegistry,
  type HostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import { SampleRefusal, type SampleCall } from "./answers";

type StreamMethod = keyof HostStreamRpcRegistry & string;

/** One open stream, as the simulated computer sees it. */
export interface SampleFeed {
  receive(frame: StreamFrameEnvelope, bytes: Uint8Array | null): void;
  close(): void;
}

/**
 * What the sample's computers stream, by host method. An opener starts one
 * stream: `push` sends to the app, and `refuse` ends the stream as a computer
 * would. A frame is not copied on its way, so push a new one each time.
 */
export type SampleStreams = {
  readonly [M in StreamMethod]?: (
    params: ParamsOf<HostStreamRpcRegistry, M>,
    push: ServerFrameHandler,
    call: Omit<SampleCall, "signal">,
  ) => SampleFeed;
};

export interface SampleStreamHost {
  readonly hostId: string;
  readonly userId: string;
  readonly streams: SampleStreams;
  /** How long a frame takes to arrive, as over a real connection. */
  readonly delayMs: number;
}

/** The newest version of each stream that this app reads. */
const manifest = buildStreamManifest(
  hostStreamRpcRegistry,
  CLIENT_SERVED_STREAM_MAJORS,
);

const versionOf = (method: string): SchemaVersion => {
  const { major, minor } = manifest[method];
  return { major, minor };
};

/** Says what this computer streams, which the app asks before it opens one. */
export function publishSampleStreams({
  hostId,
  streams,
}: Pick<SampleStreamHost, "hostId" | "streams">): void {
  recordNegotiatedStreamMethodVersions(
    hostId,
    new Map(Object.keys(streams).map((name) => [name, versionOf(name)])),
  );
}

/** A connection to a sample computer that serves the streams in its table. */
export function openSampleStream(
  host: SampleStreamHost,
): IHostStreamClient<HostStreamRpcRegistry> {
  const sessions = new Set<IStreamSession>();
  const closing = new Set<() => void>();
  let closedReason: string | null = null;
  publishSampleStreams(host);
  const serves = (name: string) => name in host.streams;

  function subscribe<M extends StreamMethod>(
    method: M,
    params: () => ParamsOf<HostStreamRpcRegistry, M>,
    floor: SchemaVersion | null,
  ): IStreamSession {
    const opener = host.streams[method];
    const version = versionOf(method);
    const session =
      opener === undefined ||
      (floor !== null &&
        (floor.major !== version.major || floor.minor > version.minor))
        ? openFeed(host.delayMs, version, () => {
            throw new SampleRefusal("INCOMPATIBLE", unserved, method);
          })
        : openFeed(host.delayMs, version, (push) =>
            opener(params(), push, {
              hostId: host.hostId,
              userId: host.userId,
            }),
          );
    sessions.add(session);
    return session;
  }

  return {
    instanceId: globalThis.crypto.randomUUID(),
    subscribe: (method, params) => subscribe(method, () => params, null),
    subscribeAtVersion: (method, version, params) =>
      subscribe(method, () => params, version),
    subscribeWithParamsProvider: (method, params) =>
      subscribe(method, () => params(versionOf(method)), null),
    subscribeWithParamsProviderAtVersion: (method, version, params) =>
      subscribe(method, () => params(versionOf(method)), version),
    getMethodSchemaVersion: (name) => (serves(name) ? versionOf(name) : null),
    getMethodSupport: (name) => (serves(name) ? "supported" : "unsupported"),
    subscribeMethodSupport: () => () => undefined,
    subscribeAvailabilityRecovered: () => () => undefined,
    close(reason) {
      if (closedReason !== null) return;
      closedReason = reason;
      for (const session of sessions) session.close();
      sessions.clear();
      for (const listener of closing) listener();
      closing.clear();
    },
    isClosed: () => closedReason !== null,
    getClosedReason: () => closedReason,
    onClosed(listener) {
      closing.add(listener);
      return () => closing.delete(listener);
    },
    notifyBearerRotated: () => undefined,
    notifyCloudVerdictChanged: () => undefined,
    reconnectAll: () => undefined,
    isReady: () => closedReason === null,
  };
}

const unserved = "The sample doesn’t have this.";

function openFeed(
  delayMs: number,
  version: SchemaVersion,
  opener: (push: ServerFrameHandler) => SampleFeed,
): IStreamSession {
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let onFrame: ServerFrameHandler | null = null;
  let onStatus: StatusChangeHandler | null = null;
  let feed: SampleFeed | null = null;
  let refusal: FatalErrorDetails | null = null;
  let closed = false;

  function later(run: () => void): void {
    const timer = setTimeout(() => {
      timers.delete(timer);
      if (!closed) run();
    }, delayMs);
    timers.add(timer);
  }
  const report = () => {
    if (refusal !== null)
      onStatus?.(
        "closed",
        { kind: "fatalError", signInVerdict: null, details: refusal },
        null,
        null,
      );
    else if (feed !== null) onStatus?.("open", null, null, null);
  };

  later(() => {
    // What the opener pushes belongs after the news that the stream is open.
    let early: Parameters<ServerFrameHandler>[] | null = [];
    try {
      feed = opener((frame, bytes) => {
        if (early !== null) early.push([frame, bytes]);
        else if (!closed) onFrame?.(frame, bytes);
      });
    } catch (error) {
      refusal = detailsOf(error);
    }
    report();
    const waiting = early;
    early = null;
    for (const [frame, bytes] of waiting) if (!closed) onFrame?.(frame, bytes);
  });

  return {
    sendClientFrame(envelope, bytes) {
      if (feed !== null) later(() => feed?.receive(envelope, bytes));
    },
    onServerFrame(handler) {
      onFrame = handler;
    },
    onStatusChange(handler) {
      onStatus = handler;
      report();
    },
    requestReconnect: () => undefined,
    hasSentOpenRequest: () => feed !== null,
    getNegotiatedSchemaVersion: () => (feed === null ? null : version),
    close() {
      if (closed) return;
      closed = true;
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      feed?.close();
    },
  };
}

function detailsOf(error: unknown): FatalErrorDetails {
  const refused = error instanceof SampleRefusal ? error : null;
  const missing = refused?.missingMethod ?? null;
  return {
    code: refused?.code ?? "RPC_ERROR",
    reason: error instanceof Error ? error.message : String(error),
    incompatibleMethods:
      missing === null
        ? null
        : [
            {
              method: missing,
              clientCanonical: null,
              hostCanonical: null,
              blocking: "host-missing-method",
            },
          ],
    upgradeGuidance: null,
  };
}
