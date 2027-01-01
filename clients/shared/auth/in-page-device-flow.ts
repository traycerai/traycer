import {
  applySlowDown,
  createPollSchedule,
  DEFAULT_DEVICE_REQUEST_TIMEOUT_MS,
  isDeviceExpired,
  pollDeviceToken,
  resetPollInterval,
  startDeviceAuthorization,
  withReturnScheme,
  type DeviceAuthorizationResult,
  type DeviceClientId,
  type DevicePollSchedule,
} from "./device-auth";
import type {
  DeviceFlowAuthorization,
  DeviceFlowResult,
  DeviceFlowSession,
  IDeviceFlowHost,
} from "../platform/runner-host";
import { disposable, type Disposable } from "../platform/uri-callback";

/** A surface the shell shows the approval page in, closed once it has nothing left to show. */
interface ApprovalPage {
  close(): void;
}

export class InPageDeviceFlowHost implements IDeviceFlowHost {
  private liveSession: InPageDeviceFlowSession | null = null;

  constructor(
    private readonly authnBaseUrl: string,
    private readonly clientId: DeviceClientId,
    private readonly hostLabel: string,
    private readonly returnScheme: string | null,
    private readonly approvalPage: ApprovalPage | null,
  ) {}

  async start(): Promise<DeviceFlowSession | null> {
    const authorization = await startDeviceAuthorization(
      this.authnBaseUrl,
      { clientId: this.clientId, hostLabel: this.hostLabel },
      { signal: undefined, timeoutMs: DEFAULT_DEVICE_REQUEST_TIMEOUT_MS },
    );
    if (authorization.kind !== "started") {
      return null;
    }
    const session = new InPageDeviceFlowSession(
      this.authnBaseUrl,
      this.clientId,
      authorization,
      this.returnScheme,
      this.approvalPage,
    );
    this.liveSession = session;
    return session;
  }

  /**
   * Whether `url` is the pre-filled approval page of the attempt in flight -
   * the one URL that belongs in `approvalPage`. The GUI opens it once
   * at sign-in and again from its "Open approval page" button, both through
   * `openExternalLink`.
   */
  isLiveVerificationUrl(url: string): boolean {
    const session = this.liveSession;
    return (
      session !== null &&
      session.isLive &&
      url === session.authorization.verificationUriComplete
    );
  }
}

class InPageDeviceFlowSession implements DeviceFlowSession {
  readonly authorization: DeviceFlowAuthorization;
  private readonly abortController = new AbortController();
  private readonly handlers = new Set<(result: DeviceFlowResult) => void>();
  private settledResult: DeviceFlowResult | null = null;
  private wakePoll: (() => void) | null = null;

  constructor(
    private readonly authnBaseUrl: string,
    private readonly clientId: DeviceClientId,
    private readonly started: Extract<
      DeviceAuthorizationResult,
      { kind: "started" }
    >,
    returnScheme: string | null,
    private readonly approvalPage: ApprovalPage | null,
  ) {
    this.authorization = {
      userCode: started.userCode,
      // Desktop parity: the short display URI stays clean for manual entry;
      // only the pre-filled URL the shell opens carries the return scheme.
      verificationUri: started.verificationUri,
      verificationUriComplete:
        returnScheme === null
          ? started.verificationUriComplete
          : withReturnScheme(started.verificationUriComplete, returnScheme),
      expiresInSeconds: started.expiresInSeconds,
      intervalSeconds: started.intervalSeconds,
    };
    void this.run();
  }

  onResult(handler: (result: DeviceFlowResult) => void): Disposable {
    if (this.settledResult !== null) {
      handler(this.settledResult);
      return disposable();
    }
    this.handlers.add(handler);
    return {
      dispose: () => {
        this.handlers.delete(handler);
      },
    };
  }

  pollNow(): void {
    this.wakePoll?.();
  }

  /** Whether this attempt can still be approved: neither settled nor cancelled. */
  get isLive(): boolean {
    return this.settledResult === null && !this.abortController.signal.aborted;
  }

  cancel(): void {
    this.abortController.abort();
    this.wakePoll?.();
    this.handlers.clear();
    // The attempt is over (superseded, timed out, or signed out); a page
    // left up would cover an app that has already moved on.
    this.approvalPage?.close();
  }

  private async run(): Promise<void> {
    let schedule: DevicePollSchedule = createPollSchedule({
      intervalSeconds: this.started.intervalSeconds,
      expiresInSeconds: this.started.expiresInSeconds,
      startedAtMs: Date.now(),
    });
    while (!this.abortController.signal.aborted) {
      if (isDeviceExpired(schedule, Date.now())) {
        this.settle({ kind: "expired" });
        return;
      }
      const poll = await pollDeviceToken(
        this.authnBaseUrl,
        this.started.deviceCode,
        this.clientId,
        {
          signal: this.abortController.signal,
          timeoutMs: DEFAULT_DEVICE_REQUEST_TIMEOUT_MS,
        },
      );
      if (this.abortController.signal.aborted) {
        return;
      }
      switch (poll.kind) {
        case "authorized":
          this.settle({
            kind: "authorized",
            token: poll.token,
            refreshToken: poll.refreshToken,
          });
          return;
        case "access-denied":
          this.settle({ kind: "denied" });
          return;
        case "expired":
          this.settle({ kind: "expired" });
          return;
        case "invalid":
          this.settle({ kind: "error" });
          return;
        case "slow-down":
          schedule = applySlowDown(schedule, poll.retryAfterSeconds);
          break;
        case "authorization-pending":
          // Desktop parity: an accepted poll means the pacing is compliant
          // again, so any earlier slow_down widening must not outlive the
          // violation (see `resetPollInterval` - especially costly here, where
          // the foreground-resume nudge may poll one interval early).
          schedule = resetPollInterval(schedule);
          break;
        case "network-error":
          break;
      }
      await this.waitForNextPoll(schedule.intervalMs);
    }
  }

  private waitForNextPoll(intervalMs: number): Promise<void> {
    return new Promise((resolve) => {
      const finish = (): void => {
        clearTimeout(timer);
        this.abortController.signal.removeEventListener("abort", finish);
        if (this.wakePoll === finish) {
          this.wakePoll = null;
        }
        resolve();
      };
      const timer = setTimeout(finish, intervalMs);
      this.wakePoll = finish;
      this.abortController.signal.addEventListener("abort", finish, {
        once: true,
      });
    });
  }

  private settle(result: DeviceFlowResult): void {
    if (this.settledResult !== null || this.abortController.signal.aborted) {
      return;
    }
    this.settledResult = result;
    for (const handler of this.handlers) {
      handler(result);
    }
    this.handlers.clear();
    // A page still up over a settled attempt has nothing left to show: the
    // approval was observed by the poll, or the code it displays is dead. A
    // denial stays - that page is where the user reads what happened.
    if (result.kind === "authorized" || result.kind === "expired") {
      this.approvalPage?.close();
    }
  }
}
