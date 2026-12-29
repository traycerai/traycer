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
 * report the initially scheduled delay or zero if no wait was armed. */
export class EarlyExitTrace {
  private previousEndpoint: string | null = null;
  private current: StreamEarlyExit | null = null;

  private readonly report: (exit: StreamEarlyExit) => void;
  private readonly method: string;
  private readonly lane: StreamEarlyExit["lane"];
  private readonly nextAttempt: () => number;

  constructor(
    report: (exit: StreamEarlyExit) => void,
    method: string,
    lane: StreamEarlyExit["lane"],
    nextAttempt: () => number,
  ) {
    this.report = report;
    this.method = method;
    this.lane = lane;
    this.nextAttempt = nextAttempt;
  }

  begin(endpoint: string): void {
    this.finish();
    this.current = {
      attempt: this.nextAttempt(),
      lane: this.lane,
      method: this.method,
      endpointSame: endpoint === this.previousEndpoint,
      instanceChangedAtOpen: false,
      instanceChangedAtAck: false,
      ack: "none",
      closeClass: "peer-close",
      rung: 0,
      delayMs: 0,
    };
    this.previousEndpoint = endpoint;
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
    this.current = null;
  }

  closing(reason: string): void {
    if (this.current) this.current.closeClass = closeClass(reason);
  }

  scheduled(rung: number, delayMs: number): void {
    if (!this.current) return;
    this.current.rung = rung;
    this.current.delayMs = delayMs;
    this.finish();
  }

  finish(): void {
    const exit = this.current;
    this.current = null;
    if (!exit) return;
    try {
      this.report(exit);
    } catch {
      // A failed diagnostic must never prevent a redial or a close.
    }
  }
}
