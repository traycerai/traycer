import type {
  ConnectionManifest,
  SchemaVersion,
} from "@traycer/protocol/framework/index";
import type { ServedStreamVersionsByMethod } from "@traycer/protocol/framework/capability-manifest";

/** Probe sizing for {@link IRemoteSession.wake}. */
export type WakeProbeTuning = {
  readonly timeoutMs: number;
  readonly immediateRedialOnFailure: boolean;
};

export type ServerClockVerdict = "unknown" | "ok" | "skewed";

export interface ServerClockState {
  readonly verdict: ServerClockVerdict;
}

/**
 * Runtime-neutral wall-clock trust signal. Client transports wrap the shared
 * tracker; host dialers pass `null`.
 */
export interface ServerClockSkewSignal {
  canMakeValidBearersLookExpired(): boolean;
  currentState(): ServerClockState;
  subscribeToRecovery(listener: () => void): () => void;
}

export function clockSkewStreamReason(state: ServerClockState): string {
  return state.verdict;
}

export type ServedStreamMajors = ServedStreamVersionsByMethod;

export type NegotiatedManifestRecorder = (
  hostId: string,
  manifest: ConnectionManifest,
) => void;

/**
 * At `openAck`, publish stream versions alongside the unary manifest.
 * The session pairs both manifests against the majors it serves. A missing
 * method in the resulting map means no bridge is possible. An unqueried
 * host has no map yet.
 */
export type NegotiatedStreamVersionRecorder = (
  hostId: string,
  versions: ReadonlyMap<string, SchemaVersion>,
) => void;
