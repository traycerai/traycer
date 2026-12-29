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

/** One record per physical attempt. Drop it on first delivery, otherwise
 * report the effective delay once synchronous retry decisions have settled. */
export class EarlyExitTrace {
  private dialed: { hostId: string; url: string } | null = null;
  private readonly endpoint: HostEndpointProvider;
  private current: StreamEarlyExit | null = null;
  private pending: { exit: StreamEarlyExit; stillArmed: () => boolean } | null =
    null;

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
    // A reconnect listener can arm a timer inside another drop, and the
    // outer drop can then replace it. Follow the last arm for this attempt.
    if (this.pending) {
      this.pending.exit.rung = rung;
      this.pending.exit.delayMs = delayMs;
      this.pending.stillArmed = stillArmed;
      return;
    }
    const exit = this.take();
    if (!exit) return;
    exit.rung = rung;
    exit.delayMs = delayMs;
    const pending = { exit, stillArmed };
    this.pending = pending;
    // The probe can also cancel the wait and redial in this same stack.
    queueMicrotask(() => {
      if (this.pending === pending) this.pending = null;
      if (!pending.stillArmed()) exit.delayMs = 0;
      this.publish(exit);
    });
  }

  finish(): void {
    const exit = this.take();
    if (exit) this.publish(exit);
  }

  private take(): StreamEarlyExit | null {
    const exit = this.current;
    const dialed = this.dialed;
    this.delivered();
    if (!exit || !dialed) return null;
    try {
      const row = this.endpoint();
      exit.endpointSame =
        row?.hostId === dialed.hostId && row.websocketUrl === dialed.url;
    } catch {
      // No readable row to confirm a match.
    }
    return exit;
  }

  private publish(exit: StreamEarlyExit): void {
    try {
      this.report(exit);
    } catch {
      // A failed diagnostic must never prevent a redial or a close.
    }
  }
}
