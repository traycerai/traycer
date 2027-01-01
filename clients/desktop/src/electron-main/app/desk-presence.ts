import { randomUUID } from "node:crypto";
import { readAccessTokenFamilyId } from "@traycer-clients/shared/auth/jwt-exp";
import type {
  DeskPresenceReport,
  DeskPresenceReportResult,
  DeskPresenceSeverity,
} from "@traycer-clients/shared/host-client/desk-presence";

export const DESK_PRESENCE_POLL_MS = 15_000;
export const DESK_PRESENCE_IDLE_SECONDS = 300;
export const DESK_PRESENCE_RENEWAL_MS = 60_000;
const DESK_PRESENCE_IDLE_MS = DESK_PRESENCE_IDLE_SECONDS * 1_000;
const DESK_PRESENCE_MAX_LEASE_MS = 150_000;

interface DeskPresencePorts {
  readonly now: () => number;
  readonly readSystemIdleTime: () => number;
  readonly readSystemLocked: () => boolean;
  readonly send: (
    token: string,
    report: DeskPresenceReport,
  ) => Promise<DeskPresenceReportResult>;
}

interface DeskAccount {
  readonly userId: string;
  readonly token: string;
}

interface Attempt {
  readonly report: DeskPresenceReport;
  readonly at: number;
  result: DeskPresenceReportResult | null;
}

interface SignedInDesk {
  readonly userId: string;
  readonly familyId: string | null;
  token: string;
  unavailable: boolean;
  last: Attempt | null;
}

export class DeskPresenceReporter {
  private readonly sessionId = randomUUID();
  private seq = 0;
  private account: SignedInDesk | null = null;
  private readonly retiring = new Map<string, SignedInDesk>();
  private severities: readonly DeskPresenceSeverity[] | null = null;
  private hasLiveWindow = false;
  private lastWindowInput: number | null = null;
  private idleClockWorks = false;
  private locked = false;
  private suspended = false;
  private quitting = false;
  private nextPollAt: number;

  constructor(private readonly ports: DeskPresencePorts) {
    this.nextPollAt = ports.now() + DESK_PRESENCE_POLL_MS;
  }

  setAccount(account: DeskAccount | null): void {
    const previous = this.account;
    if (previous === null && account === null) return;
    const sameUser = previous?.userId === account?.userId;
    const familyId =
      account === null ? null : readAccessTokenFamilyId(account.token);
    if (
      previous !== null &&
      account !== null &&
      sameUser &&
      previous.familyId === familyId
    ) {
      previous.token = account.token;
      return;
    }
    this.account =
      account === null
        ? null
        : { ...account, familyId, unavailable: false, last: null };
    if (account !== null) this.retiring.delete(account.userId);

    if (
      previous !== null &&
      !sameUser &&
      !previous.unavailable &&
      previous.last !== null &&
      (previous.last.report.state === "here" || previous.last.result !== "ok")
    ) {
      this.retiring.set(previous.userId, previous);
      this.send(previous, null, this.severities ?? [], this.ports.now(), false);
    }
    this.reconcile("edge");
  }

  setAlertSeverities(severities: readonly DeskPresenceSeverity[] | null): void {
    if (
      this.severities === severities ||
      (this.severities !== null &&
        severities !== null &&
        sameSeverities(this.severities, severities))
    )
      return;
    this.severities = severities;
    this.reconcile("edge");
  }

  setHasLiveWindow(hasLiveWindow: boolean): void {
    if (this.hasLiveWindow === hasLiveWindow) return;
    this.hasLiveWindow = hasLiveWindow;
    this.reconcile("edge");
  }

  setLocked(locked: boolean): void {
    this.locked = locked;
    if (locked) this.lastWindowInput = null;
    this.reconcile("edge");
  }

  setSuspended(suspended: boolean): void {
    this.suspended = suspended;
    if (suspended) this.lastWindowInput = null;
    this.reconcile("edge");
  }

  setQuitting(quitting: boolean): void {
    this.quitting = quitting;
    this.reconcile("edge");
  }

  noteInput(): void {
    if (this.locked || this.suspended || this.quitting) return;
    if (!this.idleClockWorks) this.lastWindowInput = this.ports.now();
    const last = this.account?.last;
    if (
      last?.report.state === "here" &&
      last.at + deskPresenceLeaseMs(last.report.idleMs) >= this.nextPollAt
    ) {
      return;
    }
    this.reconcile("input");
  }

  tick(): void {
    this.nextPollAt = this.ports.now() + DESK_PRESENCE_POLL_MS;
    for (const account of this.retiring.values()) {
      if (account.unavailable) {
        this.retiring.delete(account.userId);
      } else if (account.last?.result === "failed") {
        this.send(
          account,
          null,
          account.last.report.alertSeverities,
          this.ports.now(),
          true,
        );
      }
    }
    this.reconcile("tick");
  }

  renew(): void {
    this.reconcile("renewal");
  }

  checkShortLease(): void {
    this.reconcile("short-lease");
  }

  private reconcile(
    trigger: "edge" | "tick" | "renewal" | "input" | "short-lease",
  ): void {
    const account = this.account;
    if (trigger !== "tick" && (account === null || account.unavailable)) return;
    const now = this.ports.now();
    const idleSeconds = this.ports.readSystemIdleTime();
    if (idleSeconds > 0 && Number.isFinite(idleSeconds))
      this.idleClockWorks = true;
    if (account === null || account.unavailable) return;
    const locked = this.locked || this.ports.readSystemLocked();
    if (locked) this.lastWindowInput = null;
    const last = account.last;
    if (this.severities === null && last === null) return;
    const severities = this.severities ?? [];
    const idleMs =
      trigger === "input"
        ? 0
        : this.idleClockWorks
          ? idleSeconds * 1_000
          : this.lastWindowInput === null
            ? Infinity
            : now - this.lastWindowInput;
    const here =
      this.severities !== null &&
      this.hasLiveWindow &&
      !locked &&
      !this.suspended &&
      !this.quitting &&
      idleMs >= 0 &&
      idleMs < DESK_PRESENCE_IDLE_MS;
    if (
      last === null ||
      last.report.state !== (here ? "here" : "away") ||
      !sameSeverities(last.report.alertSeverities, severities) ||
      (trigger === "tick" && last.result === "failed") ||
      (here &&
        (trigger === "renewal" ||
          trigger === "input" ||
          now - last.at >= DESK_PRESENCE_RENEWAL_MS ||
          ((trigger === "tick" || trigger === "short-lease") &&
            needsEarlyRenewal(last, now, idleMs))))
    ) {
      this.send(
        account,
        here ? Math.floor(idleMs) : null,
        severities,
        now,
        false,
      );
    }
  }

  private send(
    account: SignedInDesk,
    idleMs: number | null,
    alertSeverities: readonly DeskPresenceSeverity[],
    now: number,
    finalAttempt: boolean,
  ): void {
    const base = {
      sessionId: this.sessionId,
      seq: ++this.seq,
      alertSeverities,
    };
    const report: DeskPresenceReport =
      idleMs === null
        ? { ...base, state: "away" }
        : { ...base, state: "here", idleMs };
    const attempt: Attempt = { report, at: now, result: null };
    account.last = attempt;
    // Power and account edges do not wait for an in-flight here. The server's
    // sequence fence makes the later report authoritative even if it arrives first.
    void this.ports.send(account.token, report).then((result) => {
      attempt.result = result;
      if (result === "unavailable") account.unavailable = true;
      if (this.retiring.get(account.userId) !== account) return;
      if (account.last === attempt && (result !== "failed" || finalAttempt)) {
        this.retiring.delete(account.userId);
      }
    });
  }
}

/** Lease duration implied by a `here` report, using the server's two limits. */
export function deskPresenceLeaseMs(idleMs: number): number {
  return Math.min(DESK_PRESENCE_MAX_LEASE_MS, DESK_PRESENCE_IDLE_MS - idleMs);
}

function needsEarlyRenewal(
  last: Attempt,
  now: number,
  idleMs: number,
): boolean {
  if (last.report.state !== "here") return false;
  const previousIdleMs = last.report.idleMs;
  // The OS clock's whole seconds can put the same input up to one second
  // later when two polls fall on different sides of a second boundary.
  return (
    deskPresenceLeaseMs(previousIdleMs) <= DESK_PRESENCE_RENEWAL_MS &&
    now - idleMs >= last.at - previousIdleMs + 1_000
  );
}

function sameSeverities(
  left: readonly DeskPresenceSeverity[],
  right: readonly DeskPresenceSeverity[],
): boolean {
  return (
    left.length === right.length &&
    left.every((kind, index) => kind === right[index])
  );
}
