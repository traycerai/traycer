import type { HostEndpointProvider } from "./ws-rpc-client";

// Keep this a closed set of scalars. No endpoint, process id, frame,
// credential, exception, caller text or peer close reason enters the sink.
export type StreamEarlyExit = {
  attempt: number;
  lane: "legacy" | "discovery";
  method: string;
  endpointSame: boolean;
  instanceChangedAtOpen: boolean;
  instanceChangedAtAck: boolean;
  ack: "none" | "accepted" | "discarded" | "invalid";
  closeClass:
    | "peer-close"
    | "earlier-host-instance"
    | "socket-error"
    | "dial-timeout"
    | "openAck-timeout"
    | "missed-pongs"
    | "send-failed"
    | "host-retryable"
    | "host-fatal-error"
    | "host-unauthorized"
    | "clock-skew-park"
    | "caller"
    | "protocol"
    | "consumer"
    | "auth"
    | "local";
  rung: number;
  delayMs: number;
};

function closeClass(reason: string): StreamEarlyExit["closeClass"] {
  switch (reason) {
    case "earlier-host-instance":
    case "socket-error":
    case "dial-timeout":
    case "openAck-timeout":
    case "missed-pongs":
    case "send-failed":
    case "host-retryable":
    case "host-fatal-error":
    case "host-unauthorized":
    case "clock-skew-park":
      return reason;
    case "closed-by-caller":
      return "caller";
    case "unexpected-openAck":
    case "missing-binary-payload":
    case "stream-frame-before-subscribe":
    case "unexpected-binary-frame":
    case "malformed-text-frame":
      return "protocol";
    case "reconnect-requested-by-consumer":
      return "consumer";
    case "owner-sign-in":
    case "no-host-token-probe":
    case "owner-sign-in-refused":
    case "local-grant-refused":
    case "missing-open-token":
    case "released-host-sign-on":
    case "session-grant-required":
    case "sign-in-adopted":
      return "auth";
    default:
      return "local";
  }
}

type PendingExit = {
  exit: StreamEarlyExit;
  stillArmed: (() => boolean) | null;
};

/** One record per physical attempt. Drop it on first delivery, otherwise
 * report the effective delay once synchronous retry decisions have settled. */
export class EarlyExitTrace {
  private dialed: { hostId: string; url: string } | null = null;
  private readonly endpoint: HostEndpointProvider;
  private current: StreamEarlyExit | null = null;
  private pending: PendingExit | null = null;

  private readonly report: (exit: StreamEarlyExit) => void;
  private readonly method: string;
  private readonly lane: StreamEarlyExit["lane"];
  private readonly nextAttempt: () => number;

  constructor(
    report: (exit: StreamEarlyExit) => void,
    method: string,
    lane: StreamEarlyExit["lane"],
    nextAttempt: () => number,
    endpoint: HostEndpointProvider,
  ) {
    this.endpoint = endpoint;
    this.report = report;
    this.method = method;
    this.lane = lane;
    this.nextAttempt = nextAttempt;
  }

  begin(hostId: string, url: string): void {
    this.finish();
    this.pending = null;
    this.current = {
      attempt: this.nextAttempt(),
      lane: this.lane,
      method: this.method,
      endpointSame: false,
      instanceChangedAtOpen: false,
      instanceChangedAtAck: false,
      ack: "none",
      closeClass: "peer-close",
      rung: 0,
      delayMs: 0,
    };
    this.dialed = { hostId, url };
  }

  staleOpen(): void {
    if (this.current) this.current.instanceChangedAtOpen = true;
  }

  acknowledge(disposition: StreamEarlyExit["ack"]): void {
    if (!this.current || this.current.ack !== "none") return;
    this.current.ack = disposition;
    this.current.instanceChangedAtAck = disposition === "discarded";
  }

  delivered(): void {
    this.dialed = null;
    this.current = null;
  }

  closing(reason: string): void {
    if (this.current) this.current.closeClass = closeClass(reason);
  }

  scheduled(rung: number, delayMs: number, stillArmed: () => boolean): void {
    // The last synchronous arm wins, including a reentrant reconnect or
    // admission invalidation after the socket was already retired.
    this.finish();
    const pending = this.pending;
    if (!pending) return;
    pending.exit.rung = rung;
    pending.exit.delayMs = delayMs;
    pending.stillArmed = stillArmed;
  }

  finish(): void {
    const exit = this.current;
    const dialed = this.dialed;
    if (!exit || !dialed) return;
    this.delivered();

    // Queue exactly once, in retirement order, even for a caller close or
    // an immediate redial. begin() detaches this slot from later attempts
    // without cancelling its publication.
    const pending: PendingExit = {
      exit,
      stillArmed: null,
    };
    this.pending = pending;
    queueMicrotask(() => {
      if (this.pending === pending) this.pending = null;
      if (pending.stillArmed && !pending.stillArmed()) exit.delayMs = 0;
      try {
        this.report(exit);
      } catch {
        // Diagnostics must not interrupt a redial or a close.
      }
    });

    // Compare at exit, before a redial can change the directory row.
    try {
      const row = this.endpoint();
      exit.endpointSame =
        row?.hostId === dialed.hostId && row.websocketUrl === dialed.url;
    } catch {
      // No readable row to confirm a match.
    }
  }
}
