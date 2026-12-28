import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { SandboxSingleRowAnswer } from "@/hooks/sandboxes/use-sandbox-list-query";
import type { HostDirectoryService } from "@/lib/host/host-directory-service";

export const EARLY_LOOK_MS = 500;
export type RowTrigger =
  | "initial"
  | "sleep"
  | "early"
  | "registration"
  | "stamp"
  | "status"
  | "shared";
type DialGate = "registration" | "stamp" | "proof";

export interface StartTiming {
  awakeReadTrigger?: RowTrigger;
  awakeAfterCreateMs?: number;
  readyToDialMs?: number;
  dialWaitFor?: DialGate | "none";
}

/** One new sandbox requested by Send. Never shared with wakes or background starts. */
export class NewSandboxStart {
  private readonly seen = new Set<string>();
  private readonly createdAt: number;
  private earlyAt: number | undefined;
  private readyAt: number | undefined;
  private checkedDirectory = false;
  private lastGate: DialGate | "none" = "none";
  readonly timing: StartTiming = {};
  trigger: RowTrigger = "initial";
  lastAnswer: SandboxSingleRowAnswer | null | undefined;

  private readonly now: () => number;

  constructor(now: () => number) {
    this.now = now;
    this.createdAt = now();
  }

  earlyLook(row: SandboxSummary | null | undefined): boolean {
    if (row?.state !== "creating") return false;
    const { phase } = row;
    if (phase !== "attaching" && phase !== "proxy-reachable") return false;
    if (this.seen.has(phase)) return false;
    this.seen.add(phase);
    return true;
  }

  beginRead(): void {
    if (this.trigger === "early") this.earlyAt = this.now();
  }

  pollDue(): boolean {
    return (
      this.earlyAt === undefined || this.now() - this.earlyAt >= EARLY_LOOK_MS
    );
  }

  awake(row: SandboxSummary): void {
    const now = this.now();
    this.timing.awakeReadTrigger ??= this.trigger;
    this.timing.awakeAfterCreateMs ??= Math.round(now - this.createdAt);
    if (row.phase === "ready" && row.guestConfigured === true)
      this.readyAt ??= now;
  }

  /** The normal paced read counts. An exception never moves the shared clock. */
  needsListing(
    directory: HostDirectoryService,
    refreshed: boolean,
    gate: "registration" | "proof",
  ): void {
    if (this.readyAt === undefined) return;
    this.lastGate = gate;
    if (this.checkedDirectory) return;
    this.checkedDirectory = true;
    if (!refreshed) void directory.refresh();
  }

  waitingForStamp(): void {
    this.lastGate = "stamp";
  }

  /** First request for registered settings, before any settings retries. */
  dial(): void {
    if (this.readyAt === undefined || this.timing.readyToDialMs !== undefined)
      return;
    this.timing.readyToDialMs = Math.round(this.now() - this.readyAt);
    this.timing.dialWaitFor = this.lastGate;
  }
}
