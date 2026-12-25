import type { RefusedChange } from "@traycer/protocol/host/epic/refused-changes";
import type { EpicDurabilityPlane } from "@/components/epic-canvas/panels/epic-durability-plane";
import type { ArtifactSyncStatus } from "@/components/epic-canvas/panels/use-artifact-sync-status";
import type { AgentActivityPresenceDegradedReason } from "@/hooks/agent/use-agent-activity-presence-degraded";
import type { EpicSyncPillState } from "@/lib/epic-sync-pill-state";
import { refusedChangesMessage } from "@/lib/refused-change-copy";
import type { BackupWords } from "./backup";

/** `warning` and `danger` ask a person to look. */
export type Severity = "steady" | "activity" | "warning" | "danger";

export interface SyncSignals {
  readonly state: EpicSyncPillState;
  /** The connection has been coming back for a while. */
  readonly downTooLong: boolean;
  readonly refusedChanges: readonly RefusedChange[];
  /** The task's changes are held back because one was refused. */
  readonly outboundBlocked: boolean;
  readonly artifacts: ArtifactSyncStatus;
  readonly durability: EpicDurabilityPlane | null;
  readonly backup: BackupWords | null;
  readonly updatesDelayed: boolean;
  readonly presence: AgentActivityPresenceDegradedReason | null;
  readonly presenceMayLead: boolean;
}

export interface SyncWords {
  readonly severity: Severity;
  readonly text: string;
  /** What else there is to say, beside `text`. */
  readonly details: readonly string[];
  /** What VoiceOver should say without being asked, or null. */
  readonly announcement: string | null;
}

interface Said {
  readonly severity: Severity;
  /** The short form, where there is one. */
  readonly label: string | null;
  readonly sentence: string;
}

interface Source extends Said {
  readonly from: "link" | "artifacts" | "durability" | "presence" | "other";
}

const RANK: Record<Severity, number> = {
  steady: 0,
  activity: 1,
  warning: 2,
  danger: 3,
};

/** Whether a person should look at it. */
export function asksToLook(severity: Severity): boolean {
  return RANK[severity] >= RANK.warning;
}

function dot(severity: Severity, sentence: string): Said {
  return { severity, label: null, sentence };
}

function linkDown(coming: "Connecting" | "Reconnecting", long: boolean): Said {
  if (!long)
    return {
      severity: "warning",
      label: `${coming}…`,
      sentence: `${coming} to server`,
    };
  const still = `Still ${coming.toLowerCase()}`;
  return {
    severity: "warning",
    label: `${still}…`,
    sentence: `${still}. This keeps retrying on its own. Changes can’t be saved until then.`,
  };
}

function linkWords(state: EpicSyncPillState, downTooLong: boolean): Said {
  switch (state) {
    case "synced":
      return dot("steady", "All changes synced");
    case "syncing":
    case "hostPending":
      return dot("activity", "Saving changes");
    case "reloading":
      return dot("activity", "Loading the task again");
    case "storedLocally":
      return dot("steady", "Saved. Not synced yet.");
    case "connected":
      return {
        severity: "activity",
        label: "Connected",
        sentence: "Connected",
      };
    case "offlineWithUnsavedChanges":
    case "offlineWithHostPending":
      return {
        severity: "warning",
        label: "Offline — changes pending",
        sentence:
          "Offline. Pending changes are still being processed on the host serving this task; keep that host running.",
      };
    case "offlineChangesSavedLocally":
      return {
        severity: "warning",
        label: "Offline — changes saved",
        sentence:
          "Offline. Your changes are saved and sync when the connection is back.",
      };
    case "unprotected":
      return {
        severity: "danger",
        label: "Offline — new edits not backed up",
        sentence:
          "Offline. Anything you edit now is not backed up. Reconnect, or copy anything you cannot lose.",
      };
    case "connecting":
      return linkDown("Connecting", downTooLong);
    case "reconnecting":
      return linkDown("Reconnecting", downTooLong);
    case "offline":
      return {
        severity: "danger",
        label: "Offline",
        sentence: "Disconnected. Changes can’t be saved until it reconnects.",
      };
  }
}

const PRESENCE: Record<AgentActivityPresenceDegradedReason, Said> = {
  "stream-down": {
    severity: "warning",
    label: "Agent status may be stale",
    sentence:
      "Live agent activity is unavailable. Agent status may be stale or unknown until it reconnects.",
  },
  "cloud-down": {
    severity: "warning",
    label: "Remote agent status unavailable",
    sentence:
      "This task’s computer can’t reach the cloud right now, so agents on other computers may show as idle. Agents on it are live.",
  },
};

/** Everything there is to say, the connection first and then by weight. */
function sourcesOf(signals: SyncSignals): readonly Source[] {
  const { refusedChanges, artifacts, durability, backup, presence } = signals;
  const link: Source = {
    from: "link",
    ...linkWords(signals.state, signals.downTooLong),
  };
  return [
    link,
    ...(refusedChanges.length > 0
      ? [
          {
            from: "other",
            severity: "danger",
            label: "Change not saved",
            sentence: refusedChangesMessage(refusedChanges),
          } satisfies Source,
        ]
      : []),
    ...(signals.outboundBlocked
      ? [
          {
            from: "other",
            severity: "danger",
            label: "Changes couldn’t be saved",
            sentence: "Some changes were refused and could not be saved.",
          } satisfies Source,
        ]
      : []),
    ...(artifacts.kind === "calm"
      ? []
      : [
          {
            from: "artifacts",
            ...dot(
              artifacts.kind === "retrying" ? "activity" : "warning",
              artifacts.sentence,
            ),
          } satisfies Source,
        ]),
    ...(durability === null
      ? []
      : [
          {
            from: "durability",
            ...dot(durability.severity, durability.sentence),
          } satisfies Source,
        ]),
    ...(backup === null
      ? []
      : [
          {
            from: "other",
            ...dot(backup.severity, backup.sentence),
          } satisfies Source,
        ]),
    ...(signals.updatesDelayed
      ? [
          {
            from: "other",
            ...dot("warning", "Live updates delayed — checking periodically."),
          } satisfies Source,
        ]
      : []),
    ...(presence === null
      ? []
      : [{ from: "presence", ...PRESENCE[presence] } satisfies Source]),
  ];
}

/** Whether `next` is said before `held`. A tie stays with the earlier one. */
function outranks(next: Source, held: Source): boolean {
  // Artifacts still on their way say more than the plain "Saving changes".
  const explainsSaving =
    next.from === "artifacts" &&
    next.severity === "activity" &&
    held.from === "link" &&
    held.severity === "activity" &&
    held.label === null;
  return RANK[next.severity] > RANK[held.severity] || explainsSaving;
}

/** States of the connection that are worth interrupting a person for. */
function announcesLink(state: EpicSyncPillState, downTooLong: boolean) {
  switch (state) {
    case "offlineWithUnsavedChanges":
    case "offlineWithHostPending":
    case "offlineChangesSavedLocally":
    case "unprotected":
    case "offline":
      return true;
    case "connecting":
    case "reconnecting":
      return downTooLong;
    default:
      return false;
  }
}

/** How the task is syncing: the weightiest thing first, then any other trouble. */
export function syncWords(signals: SyncSignals): SyncWords {
  const sources = sourcesOf(signals);
  const first = sources.reduce((held, next) =>
    (next.from !== "presence" || signals.presenceMayLead) &&
    outranks(next, held)
      ? next
      : held,
  );
  const others = sources.filter(
    (source) =>
      source !== first &&
      (asksToLook(source.severity) || source.from === "durability"),
  );
  const sentences = [first, ...others].map(({ sentence }) => sentence);
  const text = first.label ?? first.sentence;
  const announces =
    (first.from !== "link" && asksToLook(first.severity)) ||
    announcesLink(signals.state, signals.downTooLong);
  return {
    severity: first.severity,
    text,
    details: sentences.filter((sentence) => sentence !== text),
    announcement: announces ? sentences.join(" ") : null,
  };
}
