import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { SandboxSingleRowAnswer } from "@/hooks/sandboxes/use-sandbox-list-query";
import { askListing } from "@/lib/perf/remote-connect-marks";
import type { HostDirectoryService } from "@/lib/host/host-directory-service";

export type RowTrigger =
  | "initial"
  | "sleep"
  | "registration"
  | "stamp"
  | "status";
type DialGate = "registration" | "stamp" | "proof";

const MAX_SETTINGS_CHECKS = 6;
type SettingsCheck = {
  afterCreateMs: number;
  durationMs: number;
  verdict:
    | "stamp-changed"
    | "offline"
    | "registration-changed"
    | "unavailable"
    | "unsupported"
    | "failed"
    | "applying"
    | "ready";
};

export type RecordSettingsCheck = (verdict: SettingsCheck["verdict"]) => void;

export interface StartTiming {
  waitingUsableFromSendMs?: number | null;
  settingsChecks: SettingsCheck[];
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
  readonly timing: StartTiming = {
    settingsChecks: [],
    waitingUsableFromSendMs: null,
  };
  private readonly now: () => number;

  constructor(now: () => number, createdAt: number) {
    this.now = now;
    this.createdAt = createdAt;
  }

  awake(
    row: SandboxSummary,
    trigger: RowTrigger,
    source: SandboxSingleRowAnswer["kind"],
  ): boolean {
    const now = this.now();
    this.timing.awakeWokenBy ??= trigger;
    this.timing.awakeRowSource ??= source;
    this.timing.awakeAfterCreateMs ??= Math.round(now - this.createdAt);
    if (
      this.readyAt !== undefined ||
      row.phase !== "ready" ||
      !row.guestConfigured
    )
      return false;
    this.readyAt = now;
    return true;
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
    if (!refreshed)
      void askListing(gate === "proof" ? "stamp" : gate, () =>
        directory.refresh(),
      );
  }

  waitingForStamp(): void {
    this.lastGate = "stamp";
  }

  /** Only the runner's own reads count, even if a mounted query wakes it. */
  beginSettingsCheck(): RecordSettingsCheck | undefined {
    const checks = this.timing.settingsChecks;
    if (checks.length >= MAX_SETTINGS_CHECKS) return undefined;
    const start = this.now();
    if (this.readyAt !== undefined && this.timing.readyToDialMs === undefined) {
      this.timing.readyToDialMs = Math.round(start - this.readyAt);
      this.timing.dialWaitFor = this.lastGate;
    }
    return (verdict) => {
      checks.push({
        afterCreateMs: Math.round(start - this.createdAt),
        durationMs: Math.round(this.now() - start),
        verdict,
      });
    };
  }
}
