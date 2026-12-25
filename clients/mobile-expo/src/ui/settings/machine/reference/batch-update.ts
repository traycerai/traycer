import {
  warrantsFastPoll,
  type FleetUpdateView,
} from "@/lib/host/fleet-update/fleet-update-view";
import {
  compareSemver,
  normalizeSemver,
  type HostListRowItem,
} from "@/components/settings/hosts/hosts-page-model";
import { hostSandboxStateWord } from "@traycer/protocol/host/host-status";
import type { HostUpdateStoreFloorRefusal } from "@traycer/protocol/host/maintenance/index";

// The pure half of the reference's `hosts-batch-update.ts` and its dialog.

export const BATCH_UPDATE_CONCURRENCY = 6;

export type HostBatchUpdateState =
  | {
      readonly kind: "already-updating";
    }
  | {
      readonly kind: "updating";
    }
  | {
      readonly kind: "queued-resume";
    }
  | {
      readonly kind: "queued-checkin";
    }
  | {
      readonly kind: "waiting-busy";
    }
  | {
      readonly kind: "failed";
      readonly detail: string;
    };

export interface HostBatchUpdateTargetResult {
  readonly hostId: string;
  readonly hostName: string;
  readonly targetVersion: string;
  readonly state: HostBatchUpdateState;
}

export interface HostBatchUpdateReceipt {
  readonly targetVersion: string;
  readonly results: readonly HostBatchUpdateTargetResult[];
}

export interface HostBatchUpdateTarget extends HostListRowItem {
  readonly targetVersion: string;
}

export function describeStoreFloorRefusal(
  storeFloor: HostUpdateStoreFloorRefusal,
): string {
  if (storeFloor.kind === "blocked") {
    return "Blocked by newer chat stores on disk — review on host";
  }
  return "Chat store compatibility couldn't be verified — review on host";
}

export function makeTargetResult(
  target: HostListRowItem,
  version: string,
  state: HostBatchUpdateState,
): HostBatchUpdateTargetResult {
  return {
    hostId: target.hostId,
    hostName: target.displayLabel,
    targetVersion: version,
    state,
  };
}

type BatchItemBucket =
  | HostBatchUpdateState
  | {
      readonly kind: "updated";
    };

function classifyBatchReceiptItem(
  item: HostBatchUpdateTargetResult,
  liveRow: HostListRowItem | undefined,
  view: FleetUpdateView,
): BatchItemBucket {
  if (item.state.kind === "failed") return item.state;
  if ((compareSemver(liveRow?.currentVersion, item.targetVersion) ?? -1) >= 0) {
    return { kind: "updated" };
  }
  if (
    item.state.kind === "queued-resume" &&
    liveRow?.sandboxBucket !== "awake"
  ) {
    return item.state;
  }
  return classifyInstallProgress(item, view, liveRow?.kind === "sandbox");
}

function classifyInstallProgress(
  item: HostBatchUpdateTargetResult,
  view: FleetUpdateView,
  isSandbox: boolean,
): HostBatchUpdateState {
  const fallback: HostBatchUpdateState =
    item.state.kind === "queued-resume" ? { kind: "updating" } : item.state;
  if (
    isSandbox ||
    item.state.kind === "already-updating" ||
    item.state.kind === "queued-checkin"
  ) {
    if (
      view.qualified ||
      normalizeSemver(view.targetVersion) !== item.targetVersion
    ) {
      return fallback;
    }
    if (view.kind === "updating" || warrantsFastPoll(view)) {
      return { kind: "updating" };
    }
  }
  if (view.kind === "waiting-for-work" || view.kind === "waiting-to-activate") {
    return { kind: "waiting-busy" };
  }
  if (view.kind === "failed") {
    return { kind: "failed", detail: "Update failed on host" };
  }
  return fallback;
}

function formatBatchSummaryParts(counts: {
  readonly updated: number;
  readonly updating: number;
  readonly busy: number;
  readonly waitingBusy: number;
  readonly queuedResume: number;
  readonly queuedCheckin: number;
  readonly failed: number;
}): string {
  const parts: string[] = [];
  if (counts.updated > 0) parts.push(`${counts.updated} updated`);
  if (counts.updating > 0) parts.push(`${counts.updating} updating`);
  if (counts.busy > 0) parts.push(`${counts.busy} busy`);
  if (counts.waitingBusy > 0) {
    parts.push(`${counts.waitingBusy} waiting on busy sessions`);
  }
  if (counts.queuedResume > 0) {
    const clause = counts.queuedResume === 1 ? "it resumes" : "they resume";
    parts.push(`${counts.queuedResume} when ${clause}`);
  }
  if (counts.queuedCheckin > 0) {
    parts.push(`${counts.queuedCheckin} queued for check-in`);
  }
  if (counts.failed > 0) {
    parts.push(`${counts.failed} failed`);
  }
  return parts.join(" · ");
}

export function formatBatchUpdateHeaderSummary(input: {
  readonly receipt: HostBatchUpdateReceipt;
  readonly rowsById: ReadonlyMap<string, HostListRowItem>;
  readonly updateViewForHost: (hostId: string) => FleetUpdateView;
}): {
  readonly text: string;
  readonly failures: ReadonlyArray<{
    readonly hostName: string;
    readonly detail: string;
  }>;
} {
  let updated = 0;
  let updating = 0;
  let busy = 0;
  let waitingBusy = 0;
  let queuedResume = 0;
  let queuedCheckin = 0;
  const failures: Array<{
    readonly hostName: string;
    readonly detail: string;
  }> = [];
  for (const item of input.receipt.results) {
    const bucket = classifyBatchReceiptItem(
      item,
      input.rowsById.get(item.hostId),
      input.updateViewForHost(item.hostId),
    );
    switch (bucket.kind) {
      case "updated":
        updated += 1;
        break;
      case "updating":
        updating += 1;
        break;
      case "already-updating":
        busy += 1;
        break;
      case "waiting-busy":
        waitingBusy += 1;
        break;
      case "queued-resume":
        queuedResume += 1;
        break;
      case "queued-checkin":
        queuedCheckin += 1;
        break;
      case "failed":
        failures.push({ hostName: item.hostName, detail: bucket.detail });
        break;
    }
  }
  return {
    text: formatBatchSummaryParts({
      updated,
      updating,
      busy,
      waitingBusy,
      queuedResume,
      queuedCheckin,
      failed: failures.length,
    }),
    failures,
  };
}

export function formatTargetVersionLine(
  host: HostBatchUpdateTarget,
  showTarget: boolean,
): string {
  const current =
    host.currentVersion === null ? "Traycer" : `Traycer ${host.currentVersion}`;
  const ver =
    showTarget && host.targetVersion.length > 0
      ? `${current} → ${host.targetVersion}`
      : current;
  if (host.kind === "sandbox") {
    if (host.sandboxBucket === "suspended") {
      return `${ver} · Suspended · updates when it resumes`;
    }
    return `${ver} · ${hostSandboxStateWord(host.sandboxState)}`;
  }
  return ver;
}
