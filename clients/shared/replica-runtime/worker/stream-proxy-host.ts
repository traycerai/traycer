/**
 * The main-thread half of the stream proxy.
 *
 * Owns the REAL `IStreamSession`s, one per `streamId` the worker opened, and
 * relays each one's frames and status back. It is deliberately the only object
 * on this side that knows a worker exists: the durable transport it is built
 * over is untouched, and `detachTransport()` acts on THIS, not on the socket.
 *
 * Three rules that are all about the same hazard - a message arriving for
 * something that is gone:
 *
 *   1. an open for a method outside the closed union is answered with a
 *      synthetic `closed` + `fatalError`, never a throw and never
 *      `INCOMPATIBLE`;
 *   2. a `send` / `reconnect` / `close` for a `streamId` this host no longer
 *      holds is DROPPED - the worker closed it, or an older worker generation
 *      is still draining;
 *   3. `dispose()` closes every real session it opened, so a worker that goes
 *      away cannot leave a live subscription behind it.
 */
import type { IStreamClient } from "@traycer-clients/shared/host-transport/i-stream-client";
import type { IStreamSession } from "@traycer-clients/shared/host-transport/i-stream-session";
import {
  timeOpenStream,
  type OpenStreamMark,
} from "@traycer-clients/shared/host-transport/open-timing";
import {
  ARTIFACT_SUBSCRIBE_IDENTITY_GUARD_MINOR,
  ARTIFACT_SUBSCRIBE_MIN_PUBLISHED_SEQ_MINOR,
} from "@traycer/protocol/host/epic/artifact-subscribe";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type {
  MainToWorkerEvent,
  StreamProxyWorkerEvent,
} from "./bridge-protocol";
import {
  EPIC_WORKER_STREAM_METHODS,
  OPEN_PARAMS_PARSERS,
  parseStateOpenParams,
  parseStreamProxyFrame,
  STREAM_PROXY_CANNOT_PIN_CODE,
  STREAM_PROXY_UNKNOWN_METHOD_CODE,
  type EpicWorkerStreamMethod,
} from "./stream-proxy-protocol";
import { takeBytesForTransfer, NO_TRANSFER } from "./transferable-bytes";

export type StreamProxyPush = (
  event: MainToWorkerEvent,
  transfer: readonly ArrayBuffer[],
) => void;

export interface StreamProxyHost {
  /**
   * Applies one worker->main stream event. Unknown ids are dropped.
   *
   * Takes the NARROWED family rather than the whole union, and answers
   * nothing. Both halves are load-bearing and were both wrong before:
   *
   * The parameter is the type-level guarantee. With the full union this switch
   * needed a `default` arm, which absorbed any future `stream/*` member
   * silently - the opposite of the main->worker direction, where every kind is
   * named and `assertNever` makes an unhandled one a COMPILE error. Now a new
   * member fails here until it is handled, and "is this event mine" is
   * answered by {@link isStreamProxyEvent} at the one place that peels.
   *
   * `void` because the old `boolean` was a lie by omission: it reported
   * handled/dropped and its only caller discarded it, so a dropped event was
   * indistinguishable from a delivered one anywhere it mattered - on the same
   * boundary whose `onReject` is documented as required precisely because a
   * silent drop reads as a quiet host. The remaining drops are the ones that
   * are correct by construction (an id this host no longer holds, a frame
   * after disposal), and a rejected FRAME still goes to `onReject`.
   */
  handle(event: StreamProxyWorkerEvent): void;
  /** Closes every real session this host opened. Idempotent. */
  dispose(): void;
  /** How many real sessions are open. For the leak pin. */
  openCount(): number;
}

/**
 * Narrows a wire method to the closed union WITHOUT asserting.
 *
 * `Object.hasOwn` against the record is the check; the record's type is a
 * mapped literal over the union, so a key it owns IS a member. This is why the proxy needs no
 * cast anywhere: everything downstream of this guard is typed.
 */
function isCarriedMethod(method: string): method is EpicWorkerStreamMethod {
  return Object.hasOwn(EPIC_WORKER_STREAM_METHODS, method);
}

/**
 * The export identity guard an open carries, or `null`. A guarded open is made
 * only pinned at `artifact.subscribe@1.7`, so a peer below it is refused before
 * any subscribe rather than handed the open projected through its own schema,
 * which drops the guard. A stream's guard is fixed when it opens.
 */
function identityGuardOf(params: unknown): unknown {
  if (typeof params !== "object" || params === null) return null;
  if (!("identityGuard" in params)) return null;
  return params.identityGuard ?? null;
}

const IDENTITY_GUARD_VERSION = {
  major: 1,
  minor: ARTIFACT_SUBSCRIBE_IDENTITY_GUARD_MINOR,
} as const;

/** `null` when a guarded open needs a pin this transport cannot make. */
function subscribeProxied(
  streams: IStreamClient<HostStreamRpcRegistry>,
  method: EpicWorkerStreamMethod,
  guarded: boolean,
  params: unknown,
  paramsProvider: (() => unknown) | null,
  onStateDeclaration: () => void,
): IStreamSession | null {
  if (method === "epic.state.subscribe") {
    return streams.subscribeWithParamsProvider(method, (version) => {
      const answer = parseStateOpenParams(
        paramsProvider === null ? params : paramsProvider(),
        version,
        paramsProvider !== null,
      );
      onStateDeclaration();
      return answer;
    });
  }
  if (!guarded) {
    return paramsProvider === null
      ? streams.subscribe(method, OPEN_PARAMS_PARSERS[method](params))
      : streams.subscribeWithParamsProvider(method, () =>
          OPEN_PARAMS_PARSERS[method](paramsProvider()),
        );
  }
  if (paramsProvider === null) {
    if (streams.subscribeAtVersion === undefined) return null;
    return streams.subscribeAtVersion(
      method,
      IDENTITY_GUARD_VERSION,
      OPEN_PARAMS_PARSERS[method](params),
    );
  }
  if (streams.subscribeWithParamsProviderAtVersion === undefined) return null;
  return streams.subscribeWithParamsProviderAtVersion(
    method,
    IDENTITY_GUARD_VERSION,
    () => OPEN_PARAMS_PARSERS[method](paramsProvider()),
  );
}

export function createStreamProxyHost(
  streams: IStreamClient<HostStreamRpcRegistry>,
  push: StreamProxyPush,
  /**
   * Where a rejected frame's reason goes. Required, not optional: a frame
   * dropped silently on this path is indistinguishable from a host that went
   * quiet, and this is the boundary a stale chunk arrives at.
   */
  onReject: (reason: string) => void,
): StreamProxyHost {
  const sessions = new Map<number, IStreamSession>();
  /** Last params the worker pushed, per stream, for the provider form. */
  const heldParams = new Map<number, unknown>();
  /**
   * Each `artifact.subscribe` stream's identity guard as it opened, `null` for
   * none. A guarded stream stays pinned and keeps that guard for its life.
   */
  const openedGuards = new Map<number, unknown>();
  let disposed = false;

  function wire(
    streamId: number,
    session: IStreamSession,
    method: EpicWorkerStreamMethod,
    mark: OpenStreamMark | undefined,
  ): void {
    session.onServerFrame((envelope, binaryPayload) => {
      if (
        mark &&
        (envelope.kind === "snapshot" || envelope.kind === "resumed")
      ) {
        mark.receive(method === "epic.status.subscribe" ? "status" : "state");
        mark = undefined;
      }
      const prepared =
        binaryPayload === null ? null : takeBytesForTransfer(binaryPayload);
      push(
        {
          kind: "stream/frame",
          frame: {
            streamId,
            envelope,
            binaryPayload: prepared === null ? null : prepared.bytes,
          },
        },
        prepared === null ? NO_TRANSFER : prepared.transfer,
      );
    });
    session.onStatusChange((status, reason, retryCause, continuity) => {
      if (
        status === "closed" &&
        reason?.kind === "fatalError" &&
        reason.details.retryable !== true
      )
        mark?.failed();
      // Version BEFORE status, so a worker reacting to `open` already reads the
      // version negotiated for it. Achievable because the real session sets its
      // version before transitioning and clears it on the first line of
      // `resetForReconnect` - both checked at source.
      push(
        {
          kind: "stream/session-version",
          version: {
            streamId,
            version: session.getNegotiatedSchemaVersion(),
          },
        },
        NO_TRANSFER,
      );
      push(
        {
          kind: "stream/status",
          status: {
            streamId,
            status,
            reason,
            retryCause,
            continuity,
            openRequestSent: session.hasSentOpenRequest(),
          },
        },
        NO_TRANSFER,
      );
    });
  }

  function refuseOpen(streamId: number, code: string, reason: string): void {
    // Synthetic, because there is no real session to transition. Its own code:
    // `INCOMPATIBLE` is read by `isMethodIncompatibleClose` as a verdict about
    // the HOST's capability, and would pin a permanent "too old" on a host that
    // is perfectly able to serve what this proxy or transport cannot carry.
    push(
      {
        kind: "stream/status",
        status: {
          streamId,
          status: "closed",
          retryCause: null,
          continuity: null,
          // No session was opened, so nothing was sent.
          openRequestSent: false,
          reason: {
            kind: "fatalError",
            details: {
              code,
              reason,
              incompatibleMethods: null,
              upgradeGuidance: null,
            },
            signInVerdict: null,
          },
        },
      },
      NO_TRANSFER,
    );
  }

  return {
    handle(event): void {
      if (disposed) return;
      switch (event.kind) {
        case "stream/open": {
          const { streamId, method, params, withParamsProvider } = event.open;
          if (!isCarriedMethod(method)) {
            refuseOpen(
              streamId,
              STREAM_PROXY_UNKNOWN_METHOD_CODE,
              `The runtime worker stream proxy does not carry '${method}'`,
            );
            return;
          }
          // Raw is held, parsed is handed over: the provider re-parses each
          // time, so a pushed params value is validated on the same path as the
          // opening one rather than trusted because it arrived later.
          heldParams.set(streamId, params);
          const timingParams =
            method === "epic.state.subscribe" &&
            withParamsProvider &&
            typeof params === "object" &&
            params !== null &&
            "state1" in params
              ? params.state1
              : params;
          const epicId =
            method !== "artifact.subscribe" &&
            typeof timingParams === "object" &&
            timingParams !== null &&
            "epicId" in timingParams &&
            typeof timingParams.epicId === "string"
              ? timingParams.epicId
              : null;
          const mark =
            epicId === null
              ? undefined
              : timeOpenStream?.(epicId, null, streams);
          const guard =
            method === "artifact.subscribe" ? identityGuardOf(params) : null;
          const guarded = guard !== null;
          let session: IStreamSession | null;
          try {
            session = subscribeProxied(
              streams,
              method,
              guarded,
              params,
              withParamsProvider
                ? // Re-read on every wire subscribe, including a reconnect
                  // re-declare. Answers from the last value the worker pushed:
                  // the provider itself cannot cross, because `WsStreamClient`
                  // invokes it synchronously and a bridge round trip is not.
                  () => heldParams.get(streamId) ?? params
                : null,
              () =>
                push(
                  { kind: "stream/state-declaration", streamId },
                  NO_TRANSFER,
                ),
            );
          } catch (error) {
            mark?.failed();
            throw error;
          }
          if (session === null) {
            mark?.failed();
            heldParams.delete(streamId);
            refuseOpen(
              streamId,
              STREAM_PROXY_CANNOT_PIN_CODE,
              "This stream transport cannot pin the schema version a guarded open needs",
            );
            return;
          }
          mark?.bind(session);
          sessions.set(streamId, session);
          if (method === "artifact.subscribe")
            openedGuards.set(streamId, guard);
          wire(streamId, session, method, mark);
          return;
        }
        case "stream/params": {
          // A params push for a stream this host no longer holds is dropped -
          // the worker closed it, or an older generation is still draining.
          if (!sessions.has(event.params.streamId)) return;
          // A stream keeps the guard it opened with, and its pin with it: a
          // push that adds, drops or swaps the guard would read another
          // artifact under the original read.
          if (
            openedGuards.has(event.params.streamId) &&
            identityGuardOf(event.params.params) !==
              openedGuards.get(event.params.streamId)
          ) {
            onReject("stream/params rejected: the identity guard changed");
            return;
          }
          heldParams.set(event.params.streamId, event.params.params);
          return;
        }
        case "stream/send": {
          const parsed = parseStreamProxyFrame(event.frame);
          if (!parsed.ok) {
            onReject(`stream/send rejected: ${parsed.reason}`);
            return;
          }
          const session = sessions.get(parsed.frame.streamId);
          if (session === undefined) return;
          const { envelope, binaryPayload } = parsed.frame;
          if (envelope.kind === "needPublishedSeq") {
            // A reset may have renegotiated while the worker's frame was in flight.
            const version = session.getNegotiatedSchemaVersion();
            if (
              version?.major !== 1 ||
              version.minor < ARTIFACT_SUBSCRIBE_MIN_PUBLISHED_SEQ_MINOR
            ) {
              return;
            }
          }
          session.sendClientFrame(envelope, binaryPayload);
          return;
        }
        case "stream/reconnect": {
          const session = sessions.get(event.stream.streamId);
          if (session === undefined) return;
          session.requestReconnect();
          return;
        }
        case "stream/close": {
          const session = sessions.get(event.stream.streamId);
          if (session === undefined) return;
          sessions.delete(event.stream.streamId);
          heldParams.delete(event.stream.streamId);
          openedGuards.delete(event.stream.streamId);
          session.close();
          return;
        }
        default:
          assertNever(event);
      }
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      const open = [...sessions.entries()];
      sessions.clear();
      heldParams.clear();
      openedGuards.clear();
      for (const [streamId, session] of open) {
        // Tell the worker BEFORE closing, even though the common case is a
        // worker about to be terminated. The uncommon case is the one that
        // matters: `detachTransport()` ends the transport while the session
        // KEEPS its replica - a retained-dirty buffer that must stop dialling a
        // host this window has left. There the worker SURVIVES, and without
        // this its streams would simply go quiet, which is indistinguishable
        // from a slow host and runs none of the adapters' close handling.
        push(
          {
            kind: "stream/status",
            status: {
              streamId,
              status: "closed",
              reason: { kind: "caller" },
              retryCause: null,
              continuity: null,
              openRequestSent: session.hasSentOpenRequest(),
            },
          },
          NO_TRANSFER,
        );
        // Every one, not just the ones the worker asked about. A worker that was
        // terminated mid-life never sends its closes, and a real session left
        // subscribed is a socket carrying frames nothing reads.
        session.close();
      }
    },
    openCount: () => sessions.size,
  };
}

/**
 * The unhandled-member throw behind the switch's `default`.
 *
 * Unreachable in production rather than merely unlikely: both ends of this
 * bridge ship in ONE module graph, so a peer cannot construct a `stream/*`
 * kind this build does not know. Its job is at compile time - the parameter
 * `never` is what turns an unhandled member into a type error - and the throw
 * exists only so the arm is not empty.
 */
function assertNever(value: never): never {
  throw new Error(`Unhandled stream proxy event ${JSON.stringify(value)}`);
}
