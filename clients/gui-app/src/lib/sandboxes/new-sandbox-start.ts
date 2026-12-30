import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { dialableHostEndpoint } from "@/lib/host/transport-key";
import type { SandboxStartObservation } from "./sandbox-start-observation";
import { directoryStep } from "@/lib/host/directory-timing";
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
  observation?: SandboxStartObservation["data"];
  directory?: SandboxStartObservation["directory"];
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
  private directoryCheck: "unused" | "deferred" | "spent" = "unused";
  // Undefined until the first eligible observation, null once spent.
  private early: Promise<readonly HostDirectoryEntry[]> | null | undefined;
  private lastGate: DialGate | "none" = "none";
  readonly timing: StartTiming = { settingsChecks: [] };
  private readonly now: () => number;

  constructor(
    now: () => number,
    createdAt: number,
    readonly observation: SandboxStartObservation,
    private readonly earlyAllowed: () => boolean,
  ) {
    this.timing.observation = observation.data;
    this.timing.directory = observation.directory;
    this.now = now;
    this.createdAt = createdAt;
  }

  awake(
    row: SandboxSummary,
    trigger: RowTrigger,
    source: SandboxSingleRowAnswer["kind"],
    directory: HostDirectoryService,
  ): void {
    const now = this.now();
    this.observation.mark("awakeMs");
    this.timing.awakeWokenBy ??= trigger;
    this.timing.awakeRowSource ??= source;
    this.timing.awakeAfterCreateMs ??= Math.round(now - this.createdAt);
    if (row.phase === "ready" && row.guestConfigured === true) {
      this.observation.mark("configuredMs");
      this.readyAt ??= now;
    } else this.readWhileConfiguring(row, directory);
  }

  /** Reading an already authorized directory confers no setup proof. Join a
   * listing in progress without moving the normal refresh clock. */
  private readWhileConfiguring(
    row: SandboxSummary,
    directory: HostDirectoryService,
  ): void {
    if (
      this.early !== undefined ||
      this.readyAt !== undefined ||
      row.guestConfigured === false ||
      !this.earlyAllowed()
    )
      return;
    this.early = null;
    if (dialableHostEndpoint(directory.findById(row.hostId)) !== null) return;
    directoryStep(directory, "awake");
    this.early = directory.refresh();
    const settled = () => {
      this.early = null;
    };
    void this.early.then(settled, settled);
  }

  /** The normal paced read counts. An exception never moves the shared clock. */
  needsListing(
    directory: HostDirectoryService,
    refreshed: boolean,
    gate: "registration" | "proof",
  ): void {
    if (this.readyAt === undefined) return;
    this.lastGate = gate;
    if (this.directoryCheck === "spent") return;
    // A joined read can settle after the composer releases its Send.
    // Keep the deferred opportunity tied to its owner even after settlement.
    if (this.early || this.directoryCheck === "deferred") {
      this.directoryCheck = "deferred";
      if (
        !this.earlyAllowed() ||
        (this.early && directory.canJoinRefresh(this.early))
      )
        return;
    }
    this.directoryCheck = "spent";
    if (!refreshed) {
      directoryStep(directory, gate);
      void directory.refresh();
    }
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
