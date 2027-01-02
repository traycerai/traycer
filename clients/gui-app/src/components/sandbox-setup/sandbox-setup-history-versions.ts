import {
  sandboxSetupVersionBuild,
  type SandboxSetupBuild,
} from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { startOfLocalDay } from "@/lib/notifications/notification-temporal-group";
import { formatCredits } from "@/lib/sandboxes/sandbox-pricing";
import {
  setupBuildOutcome,
  setupImageStatus,
  type PlatformSetupSettings,
} from "./sandbox-setup-platforms";

/** One saved version of a system's setup, as History lists it. */
export interface SetupHistoryVersion {
  readonly versionId: string;
  /**
   * When it was saved, or when its first build started for a version the
   * settings do not list. Null while that build waits to start.
   */
  readonly at: number | null;
  /** "you" or a name; null where nobody is known to have saved it. */
  readonly savedBy: string | null;
  /** Newest first, or null while the builds are unread. */
  readonly builds: readonly SandboxSetupBuild[] | null;
  readonly mac: boolean;
  readonly inUse: boolean;
  readonly building: boolean;
  /** Its newest build failed. */
  readonly failed: boolean;
  /** The build going back to this version selects, for a person who may. */
  readonly goBackTo: SandboxSetupBuild | null;
  /** The failed build an agent can be asked to fix, for a person who may. */
  readonly fixable: SandboxSetupBuild | null;
}

/** A system's saved versions, newest first. */
export function setupHistoryVersions(
  platform: PlatformSetupSettings,
  viewerId: string | null,
): readonly SetupHistoryVersion[] {
  const { settings, builds } = platform;
  const saved = settings.history.map(({ versionId, approvedAt, approver }) => {
    const name =
      approver?.userId === viewerId ? "you" : (approver?.displayName ?? null);
    return historyVersion(platform, {
      versionId,
      at: Date.parse(approvedAt),
      savedBy: approver === null ? null : name,
    });
  });
  const savedIds = new Set(saved.map(({ versionId }) => versionId));
  // The oldest build of each other version is the last one met.
  const firstBuilds = new Map(
    (builds ?? [])
      .filter(({ versionId }) => !savedIds.has(versionId))
      .map((build) => [build.versionId, build]),
  );
  const unlisted = [...firstBuilds].map(([versionId, first]) =>
    historyVersion(platform, {
      versionId,
      at: first.startedAt ?? first.endedAt,
      savedBy: null,
    }),
  );
  return [...saved, ...unlisted].sort(
    (a, b) => (b.at ?? Infinity) - (a.at ?? Infinity) || 0,
  );
}

function historyVersion(
  platform: PlatformSetupSettings,
  version: Pick<SetupHistoryVersion, "versionId" | "at" | "savedBy">,
): SetupHistoryVersion {
  const { settings } = platform;
  const { versionId } = version;
  const builds =
    platform.builds?.filter((build) => build.versionId === versionId) ?? null;
  const mac = platform.target.os === "macos";
  const inUse =
    (mac ? settings.approved : settings.running)?.versionId === versionId;
  const built = builds?.find(({ state }) => state === "built") ?? null;
  return {
    ...version,
    builds,
    mac,
    inUse,
    ...newestBuildStanding(platform, versionId, builds ?? []),
    goBackTo: settings.canEdit && !inUse ? built : null,
  };
}

function newestBuildStanding(
  platform: PlatformSetupSettings,
  versionId: string,
  builds: readonly SandboxSetupBuild[],
): Pick<SetupHistoryVersion, "building" | "failed" | "fixable"> {
  const { target, settings } = platform;
  const newest = sandboxSetupVersionBuild(builds, { versionId, os: target.os });
  const outcome = newest === undefined ? null : setupBuildOutcome(newest);
  const failed = outcome === "failed";
  if (settings.approved?.versionId !== versionId)
    return {
      building: outcome === "queued" || outcome === "building",
      failed,
      fixable: null,
    };
  const fixes = settings.canEdit && newest?.failureKind === "script";
  return {
    // A saved version is listed a moment before its build is.
    building: setupImageStatus(platform)?.kind === "building",
    failed,
    fixable: fixes ? newest : null,
  };
}

const clockFormat = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
});
const dayFormat = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "long",
});
const dayAndYearFormat = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "long",
  year: "numeric",
});

export function historyClock(at: number | null): string {
  return at === null ? "Queued" : clockFormat.format(at);
}

/** "Today", "Yesterday", else the date. */
export function historyDay(at: number | null, now: number): string {
  if (at === null || at >= startOfLocalDay(now)) return "Today";
  if (at >= startOfLocalDay(startOfLocalDay(now) - 1)) return "Yesterday";
  const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear();
  return (sameYear ? dayFormat : dayAndYearFormat).format(at);
}

/**
 * How many images the version got. Null where that would mislead: its builds
 * are unread or none is listed, the first one runs, or one found the image in
 * use still right and made none.
 */
export function historyBuiltWords({
  builds,
  building,
}: SetupHistoryVersion): string | null {
  if (builds === null || builds.length === 0) return null;
  const count = builds.filter(({ state }) => state === "built").length;
  if (count === 0)
    return building || builds.some(({ state }) => state === "nothing-new")
      ? null
      : "did not build";
  if (count === 1) return "built once";
  return count === 2 ? "built twice" : `built ${count} times`;
}

/** What the version's builds cost; null while none has ended. */
export function historyCostWords(
  builds: readonly SandboxSetupBuild[],
): string | null {
  const ended = builds.filter(
    ({ state }) => state !== "queued" && state !== "running",
  );
  const count = ended.length;
  if (count === 0) return null;
  const credits = formatCredits(
    ended.reduce((sum, { costMillicredits }) => sum + costMillicredits, 0),
  );
  let which = count === 1 ? "This build" : `These ${count} builds`;
  if (count < builds.length)
    which = count === 1 ? "The finished build" : `The ${count} finished builds`;
  return `${which} cost ${credits} credits, once. Keeping images is free.`;
}

const reasonWords: ReadonlyMap<string, string> = new Map([
  ["approved", "Script saved"],
  ["rebuild", "Rebuild pressed"],
  // The base system changed, or the image stopped working: the list says one
  // reason for both.
  ["broken-image", "Traycer replaced the image"],
  ["chosen-versions", "Newer tool versions"],
  ["default-branch-version", "A repository changed a tool version"],
  ["failed-version", "A tool version did not work"],
]);

/** Why a build ran; null for a reason this app does not know. */
export function buildReasonWords(reason: string): string | null {
  return reasonWords.get(reason) ?? null;
}
