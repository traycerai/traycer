import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { SandboxSingleRowAnswer } from "@/hooks/sandboxes/use-sandbox-list-query";
import type { HostDirectoryService } from "@/lib/host/host-directory-service";

export type RowTrigger =
  | "initial"
  | "sleep"
  | "registration"
  | "stamp"
  | "status";
type DialGate = "registration" | "stamp" | "proof";

export interface StartTiming {
  awakeWokenBy?: RowTrigger;
  awakeRowSource?: SandboxSingleRowAnswer["kind"];
  awakeAfterCreateMs?: number;
  readyToDialMs?: number;
  dialWaitFor?: DialGate | "none";
}

/** One new sandbox requested by Send. Never shared with wakes or background starts. */
export class NewSandboxStart {
  private readonly createdAt: number;
  private readyAt: number | undefined;
  private checkedDirectory = false;
  private lastGate: DialGate | "none" = "none";
  readonly timing: StartTiming = {};
  private readonly now: () => number;

  constructor(now: () => number, createdAt: number) {
    this.now = now;
    this.createdAt = createdAt;
  }

  awake(
    row: SandboxSummary,
    trigger: RowTrigger,
    source: SandboxSingleRowAnswer["kind"],
  ): void {
    const now = this.now();
    this.timing.awakeWokenBy ??= trigger;
    this.timing.awakeRowSource ??= source;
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
