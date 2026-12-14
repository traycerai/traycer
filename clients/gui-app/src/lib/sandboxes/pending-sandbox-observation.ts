import type { SandboxWakeAnswer } from "./sandbox-wake";

export type UnconfirmedWake = Extract<
  SandboxWakeAnswer,
  { kind: "unconfirmed" }
> & {
  /** Names the held wake request by equality, never by order. The row's
   * operation identifies the attempt the server made. */
  readonly requestedAt: number;
  /** Main elects one saved send to spend a press shared by several chats. */
  readonly repeatOwnerId?: string;
};

// Read order is a renderer's own sequence, never the device clock, so a
// boundary is kept per renderer and per held object. A renderer holds its own
// lost reply's object, or one it read from storage (another window's, or its
// own before a restart) after that reply was lost. Two sends never share one.
const wakeReadBoundaries = new WeakMap<UnconfirmedWake, number>();

/** The last read begun before this renderer first held the lost wake: only a
 * later read can settle it. */
export function wakeReadBoundary(
  held: UnconfirmedWake,
  latestRead: number,
): number {
  const known = wakeReadBoundaries.get(held);
  if (known !== undefined) return known;
  wakeReadBoundaries.set(held, latestRead);
  return latestRead;
}

/** Provenance accompanies an observation; arrival time is never freshness evidence. */
export type PendingSandboxObservation =
  | { readonly kind: "none" }
  | { readonly kind: "intent" }
  | {
      readonly kind: "list";
      readonly sentAt: number | null;
      readonly mountedAt: number;
      readonly missingSandboxId?: string;
    }
  | { readonly kind: "stop-result"; readonly requestedAt: number | null }
  | {
      readonly kind: "wake-result";
      readonly requestedAt: number | null;
      readonly unconfirmed?: UnconfirmedWake;
      /** This wake ended at rest without a failure before delivery resumed. */
      readonly rested?: true;
      /** The server's failure code when it refused the wake. */
      readonly failureCode?: string;
    }
  | {
      readonly kind: "dispatch-result";
      readonly chatId: string;
      readonly hostId: string;
    };

type HostObservation = "unknown" | "awake" | "resting" | "waking" | "ended";
export interface PendingSandboxPresence {
  readonly sandboxId: string;
  readonly rowSeen: boolean;
}

interface HeldSandboxRequest {
  readonly createdAt: number;
  readonly stopRequested?: boolean;
  readonly stopRequestedAt?: number;
  readonly observationRequestedAt?: number;
  readonly createdSandbox?: PendingSandboxPresence;
  readonly delivery?: {
    readonly chatId: string;
    readonly hostId: string;
  } | null;
  readonly dispatch?: {
    readonly input: { readonly chatId: string; readonly hostId: string };
  } | null;
}

function pendingRequestBoundary(
  request: HeldSandboxRequest | null,
  mountedAt: number,
): number {
  if (request === null) return mountedAt;
  return Math.max(
    request.createdAt,
    request.observationRequestedAt ??
      (request.dispatch !== null && request.dispatch !== undefined
        ? Infinity
        : request.createdAt),
    request.stopRequested === true
      ? (request.stopRequestedAt ?? Infinity)
      : request.createdAt,
  );
}

/** An operation result proves only its own currently held request. */
function confirmedObservationMatches(
  request: HeldSandboxRequest,
  observation: PendingSandboxObservation,
): boolean {
  switch (observation.kind) {
    case "stop-result":
      return (
        request.stopRequested === true &&
        observation.requestedAt !== null &&
        observation.requestedAt === request.stopRequestedAt
      );
    case "wake-result":
      return (
        request.stopRequested !== true &&
        observation.requestedAt !== null &&
        observation.requestedAt === request.observationRequestedAt
      );
    case "dispatch-result": {
      const identity = request.dispatch?.input ?? request.delivery;
      return (
        identity?.chatId === observation.chatId &&
        identity.hostId === observation.hostId
      );
    }
    default:
      return false;
  }
}

/** A matching failure remains current even when it proves no host state. */
export function pendingSandboxOperationResultCurrent(
  request: HeldSandboxRequest | null,
  observation: PendingSandboxObservation,
): boolean {
  switch (observation.kind) {
    case "stop-result":
    case "wake-result":
    case "dispatch-result":
      return (
        request !== null && confirmedObservationMatches(request, observation)
      );
    default:
      return true;
  }
}

/** All settlement evidence crosses this boundary, including confirmed operation results. */
export function decodePendingSandboxObservation(
  request: HeldSandboxRequest | null,
  host: HostObservation,
  observation: PendingSandboxObservation,
): HostObservation {
  if (observation.kind === "list")
    return observation.sentAt !== null &&
      observation.sentAt >
        pendingRequestBoundary(request, observation.mountedAt) &&
      !(
        observation.missingSandboxId !== undefined &&
        request?.createdSandbox?.sandboxId === observation.missingSandboxId &&
        !request.createdSandbox.rowSeen
      )
      ? host
      : "unknown";
  if (request === null) return "unknown";
  if (observation.kind === "intent") {
    // A named wake intent proves no settlement or readiness.
    return host === "resting" && request.stopRequested !== true
      ? host
      : "unknown";
  }
  return confirmedObservationMatches(request, observation) ? host : "unknown";
}
