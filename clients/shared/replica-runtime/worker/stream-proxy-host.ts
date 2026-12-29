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
import type {
  IStreamClient,
  StreamParamsProvider,
} from "@traycer-clients/shared/host-transport/i-stream-client";
import type { IStreamSession } from "@traycer-clients/shared/host-transport/i-stream-session";
import {
  parseEpicStatusFrame,
  type EpicStatusServerFrame,
  type EpicStatusSnapshotFrame,
} from "@traycer-clients/shared/host-transport/epic-status-stream-client";
import type { EpicArtifactPair } from "@traycer/protocol/host/epic/artifact-pair";
import { EPIC_STATE_ARTIFACT_NOTICES_MINOR } from "@traycer/protocol/host/epic/state-subscribe";
import { isIndexedArtifactPair } from "@traycer/protocol/host/epic/artifact-pair";
import {
  timeOpenStream,
  type OpenStreamMark,
} from "@traycer-clients/shared/host-transport/open-timing";
import {
  ARTIFACT_SUBSCRIBE_IDENTITY_GUARD_MINOR,
  ARTIFACT_SUBSCRIBE_MIN_PUBLISHED_SEQ_MINOR,
  ARTIFACT_SUBSCRIBE_PLACED_EDITS_MINOR,
  ARTIFACT_SUBSCRIBE_SESSION_RECORDS_MINOR,
} from "@traycer/protocol/host/epic/artifact-subscribe";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import type {
  MainToWorkerEvent,
  StreamProxyWorkerEvent,
} from "./bridge-protocol";
import {
  EPIC_WORKER_STREAM_METHOD_LIST,
  EPIC_WORKER_STREAM_METHODS,
  OPEN_PARAMS_PARSERS,
  parseStateOpenParams,
  parseStreamProxyFrame,
  STREAM_PROXY_CANNOT_PIN_CODE,
  STREAM_PROXY_UNKNOWN_METHOD_CODE,
  type EpicWorkerStreamMethod,
  type StreamProxyFrame,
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

/** Main may have renegotiated while the worker's frame was in flight. */
function sendArtifactFrame(
  session: IStreamSession,
  { envelope, binaryPayload }: StreamProxyFrame,
  cycle: number,
  placing: StreamProxyFrame["placing"],
): void {
  const version = session.getNegotiatedSchemaVersion();
  const minor = version?.major === 1 ? version.minor : -1;
  if (
    envelope.kind === "applyUpdate" &&
    envelope.placed !== undefined &&
    (minor < ARTIFACT_SUBSCRIBE_PLACED_EDITS_MINOR ||
      (placing !== undefined &&
        (placing.cycle !== cycle || !(Date.now() < placing.expires))))
  ) {
    // An older peer could accept the deletion without its statement. Reset
    // the attachment so the worker reclaims the write waiting for its ack.
    session.requestReconnect();
    return;
  }
  if (envelope.kind === "needSessionRecords") {
    if (minor < ARTIFACT_SUBSCRIBE_SESSION_RECORDS_MINOR) return;
    if (minor < ARTIFACT_SUBSCRIBE_PLACED_EDITS_MINOR) {
      const { heldSince: _since, ...question } = envelope;
      session.sendClientFrame(question, binaryPayload);
      return;
    }
  }
  if (
    envelope.kind === "needPublishedSeq" &&
    minor < ARTIFACT_SUBSCRIBE_MIN_PUBLISHED_SEQ_MINOR
  )
    return;
  session.sendClientFrame(envelope, binaryPayload);
}

/**
 * The identity guard a body open carries, or `null`. A guarded open is made
 * only pinned at `artifact.subscribe@1.9`, so a peer below it is refused before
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
  requiredStateVersion: SchemaVersion | undefined,
  allowsStateDeclaration: () => boolean,
  onStateDeclaration: () => void,
): IStreamSession | null {
  if (method === "epic.state.subscribe") {
    const read: StreamParamsProvider<HostStreamRpcRegistry, typeof method> = (
      version,
    ) => {
      if (
        requiredStateVersion !== undefined &&
        (version?.major !== requiredStateVersion.major ||
          version.minor < requiredStateVersion.minor)
      )
        throw new Error("The transport changed the task's selected state line");
      const answer = parseStateOpenParams(
        paramsProvider === null ? params : paramsProvider(),
        version,
        paramsProvider !== null && requiredStateVersion === undefined,
      );
      onStateDeclaration();
      return answer;
    };
    if (requiredStateVersion === undefined)
      return streams.subscribeWithParamsProvider(method, read);
    if (streams.subscribeWithParamsProviderAtVersion === undefined) return null;
    let claimed = false;
    return streams.subscribeWithParamsProviderAtVersion(
      method,
      requiredStateVersion,
      Object.assign(read, {
        claimDeclaration: () => {
          if (claimed || !allowsStateDeclaration()) return false;
          claimed = true;
          return true;
        },
        declarationStillAuthorized: allowsStateDeclaration,
      }),
    );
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

interface StatusSelectionProof {
  readonly streamId: number;
  readonly cycle: number;
  readonly stateMajor: number;
  readonly minStateMinor: number;
}

interface StatusSelectionEvidence {
  readonly authorityEpoch: string;
  readonly securityEpoch: number;
  readonly permissionRole: EpicStatusSnapshotFrame["permissionRole"];
  readonly pair: EpicArtifactPair | "none" | null;
}

function selectionEvidenceAfter(
  frame: EpicStatusServerFrame | null,
  previous: StatusSelectionEvidence | null,
): StatusSelectionEvidence | null {
  if (frame === null || frame.kind === "pong") return previous;
  if (frame.kind === "snapshot") {
    return {
      authorityEpoch: frame.authorityEpoch,
      securityEpoch: frame.securityEpoch,
      permissionRole: frame.permissionRole,
      pair:
        frame.deletion.state === "deleted"
          ? "none"
          : "artifactPair" in frame
            ? frame.artifactPair
            : "state1",
    };
  }
  if (frame.kind === "artifactPairSelected") {
    return previous?.authorityEpoch === frame.authorityEpoch &&
      previous.pair === null
      ? { ...previous, pair: frame.artifactPair }
      : previous;
  }
  if (previous?.authorityEpoch !== frame.authorityEpoch) return null;
  switch (frame.kind) {
    case "permissionChanged":
      return {
        ...previous,
        permissionRole: frame.permissionRole,
        securityEpoch: frame.securityEpoch,
      };
    case "epicDeleted":
      return { ...previous, pair: "none" };
    default:
      return previous;
  }
}

function selectionEvidenceChanged(
  before: StatusSelectionEvidence | null,
  after: StatusSelectionEvidence | null,
): boolean {
  return (
    before?.authorityEpoch !== after?.authorityEpoch ||
    before?.securityEpoch !== after?.securityEpoch ||
    before?.permissionRole !== after?.permissionRole ||
    before?.pair !== after?.pair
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
  const openedGuards = new Map<number, { identity: unknown; cycle: number }>();
  let disposed = false;
  let nextStatusCycle = 0;
  let currentStatus: StatusSelectionProof | null = null;

  function wire(
    streamId: number,
    session: IStreamSession,
    method: EpicWorkerStreamMethod,
    mark: OpenStreamMark | undefined,
  ): void {
    let statusEvidence: StatusSelectionEvidence | null = null;
    let statusProof: StatusSelectionProof | null = null;
    let statusOpen = false;
    const artifact = openedGuards.get(streamId);
    session.onServerFrame((envelope, binaryPayload) => {
      if (
        artifact &&
        ["doc", "docUpdate", "docAck", "unavailable", "placedRefused"].includes(
          envelope.kind,
        )
      )
        artifact.cycle++;
      if (method === "epic.status.subscribe" && binaryPayload === null) {
        const version = session.getNegotiatedSchemaVersion();
        const frame =
          version?.major === 1
            ? parseEpicStatusFrame(envelope, version.minor)
            : null;
        const next = selectionEvidenceAfter(frame, statusEvidence);
        if (selectionEvidenceChanged(statusEvidence, next)) {
          statusEvidence = next;
          if (
            next !== null &&
            next.permissionRole !== null &&
            (next.pair === "state1" || isIndexedArtifactPair(next.pair))
          ) {
            nextStatusCycle += 1;
            statusProof = {
              streamId,
              cycle: nextStatusCycle,
              stateMajor: next.pair === "state1" ? 1 : 2,
              minStateMinor:
                next.pair === "state2Read1"
                  ? EPIC_STATE_ARTIFACT_NOTICES_MINOR
                  : 0,
            };
          } else {
            statusProof = null;
          }
          if (currentStatus?.streamId === streamId) currentStatus = null;
          if (statusOpen) currentStatus = statusProof;
        }
      }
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
            ...(artifact && envelope.kind === "sessionRecords"
              ? { artifactCycle: artifact.cycle }
              : {}),
            ...(method === "epic.status.subscribe"
              ? {
                  selectionCycle:
                    currentStatus?.streamId === streamId
                      ? currentStatus.cycle
                      : null,
                }
              : {}),
          },
        },
        prepared === null ? NO_TRANSFER : prepared.transfer,
      );
    });
    session.onStatusChange((status, reason, retryCause, continuity) => {
      if (artifact) artifact.cycle++;
      if (method === "epic.status.subscribe") {
        if (currentStatus?.streamId === streamId) currentStatus = null;
        statusOpen = status === "open" && sessions.get(streamId) === session;
        if (continuity === null) {
          statusEvidence = null;
          statusProof = null;
        }
        if (statusOpen) currentStatus = statusProof;
      }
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
      const handshakeSupport: Partial<Record<EpicWorkerStreamMethod, boolean>> =
        {};
      if (status === "open" && method === "epic.status.subscribe") {
        for (const lane of EPIC_WORKER_STREAM_METHOD_LIST) {
          const supported = session.getHandshakeMethodSupport?.(lane);
          if (supported !== null && supported !== undefined)
            handshakeSupport[lane] = supported;
        }
      }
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
            ...(currentStatus?.streamId === streamId
              ? { selectionCycle: currentStatus.cycle }
              : {}),
            ...(Object.keys(handshakeSupport).length > 0
              ? { handshakeSupport }
              : null),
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
          const {
            streamId,
            method,
            params,
            withParamsProvider,
            requiredStateVersion,
            stateSelectionCycle,
          } = event.open;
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
              requiredStateVersion,
              // Main can re-link before the worker processes the status loss.
              // Check its actual status subscription at the physical send.
              () =>
                stateSelectionCycle !== undefined &&
                currentStatus?.cycle === stateSelectionCycle &&
                currentStatus.stateMajor === requiredStateVersion?.major &&
                requiredStateVersion.minor >= currentStatus.minStateMinor,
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
              requiredStateVersion === undefined
                ? "This stream transport cannot pin the schema version a guarded open needs"
                : "This stream transport cannot pin the task's selected state line",
            );
            return;
          }
          mark?.bind(session);
          sessions.set(streamId, session);
          if (method === "artifact.subscribe")
            openedGuards.set(streamId, { identity: guard, cycle: 0 });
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
              openedGuards.get(event.params.streamId)?.identity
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
          const artifact = openedGuards.get(parsed.frame.streamId);
          if (artifact)
            sendArtifactFrame(
              session,
              parsed.frame,
              artifact.cycle,
              event.frame.placing,
            );
          else
            session.sendClientFrame(
              parsed.frame.envelope,
              parsed.frame.binaryPayload,
            );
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
          if (currentStatus?.streamId === event.stream.streamId)
            currentStatus = null;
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
      currentStatus = null;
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
