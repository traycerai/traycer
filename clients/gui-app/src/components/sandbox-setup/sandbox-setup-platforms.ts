import {
  knownSandboxSetupFailureKind,
  sandboxSetupVersionBuild,
  type SandboxSetupBuild,
} from "@traycer-clients/shared/platform/sandbox-setup-builds";
import type { SandboxSetupAnswer } from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import { formatRelativeTimestamp } from "@/lib/relative-time";
import type {
  SandboxSetupOs,
  SandboxSetupSettings,
} from "./sandbox-setup-account";

/** One platform's setup as Settings shows it, with that platform's builds. */
export interface PlatformSetupSettings extends SandboxSetupAnswer {
  /** The build whose image new sandboxes start from. */
  readonly runningBuild: SandboxSetupBuild | undefined;
}

export function platformSetupSettings(
  answer: SandboxSetupAnswer,
): PlatformSetupSettings {
  const builds = answer.builds.filter((build) => build.os === answer.target.os);
  return {
    ...answer,
    builds,
    runningBuild: findRunningBuild(answer.settings, builds),
  };
}

export function platformName(os: SandboxSetupOs): string {
  return os === "linux" ? "Linux" : "Windows";
}

function findRunningBuild(
  settings: SandboxSetupSettings,
  builds: readonly SandboxSetupBuild[],
): SandboxSetupBuild | undefined {
  const running = settings.running;
  if (running === null) return undefined;
  let previous: SandboxSetupBuild | undefined;
  for (const build of builds) {
    if (build.state !== "built" || build.buildNumber === null) continue;
    if (
      build.buildNumber === running.buildNumber &&
      build.versionId === running.versionId &&
      build.approvalNumber === running.approvalNumber
    )
      return build;
    if (
      build.buildNumber < running.buildNumber &&
      build.buildNumber > (previous?.buildNumber ?? 0)
    )
      previous = build;
  }
  // The account can advance before the list shows that build as built.
  return previous;
}

/** The newest build of the platform's approved setup. */
export function approvedSetupBuild({
  target,
  settings,
  builds,
}: PlatformSetupSettings): SandboxSetupBuild | undefined {
  return settings.approved === null
    ? undefined
    : sandboxSetupVersionBuild(builds, {
        versionId: settings.approved.versionId,
        os: target.os,
      });
}

/** The approved setup did not build, so sandboxes do not start from it. */
export function approvedSetupFailed(platform: PlatformSetupSettings): boolean {
  const { approved, running } = platform.settings;
  if (approved === null || approved.versionId === running?.versionId)
    return false;
  const build = approvedSetupBuild(platform);
  return build !== undefined && setupBuildOutcome(build) === "failed";
}

type SetupImageStatus =
  | { readonly kind: "not-set-up" }
  | { readonly kind: "failed" }
  | { readonly kind: "cancelled" }
  | { readonly kind: "building"; readonly startedAt: number | null }
  | { readonly kind: "ready"; readonly builtAt: number | null };

/** What became of the script in the box: its image, or the build making it. */
export function setupImageStatus(
  platform: PlatformSetupSettings,
): SetupImageStatus {
  const { approved, running } = platform.settings;
  if (approved === null) return { kind: "not-set-up" };
  const build = approvedSetupBuild(platform);
  const outcome = build === undefined ? null : setupBuildOutcome(build);
  if (outcome === "queued" || outcome === "building")
    return { kind: "building", startedAt: build?.startedAt ?? null };
  if (approved.versionId !== running?.versionId) {
    if (outcome === "failed" || outcome === "cancelled")
      return { kind: outcome };
    // An approval is listed a moment before its build is.
    if (outcome !== "built") return { kind: "building", startedAt: null };
  }
  const image = platform.runningBuild ?? build;
  return { kind: "ready", builtAt: image?.imageCreatedAt ?? null };
}

export type SetupBuildOutcome =
  | "queued"
  | "building"
  | "built"
  | "failed"
  | "replaced"
  | "stopped"
  | "cancelled";

/** A failure of a kind this app does not know is an ordinary failure. */
export function setupBuildOutcome(build: SandboxSetupBuild): SetupBuildOutcome {
  switch (build.state) {
    case "queued":
      return "queued";
    case "running":
      return "building";
    case "built":
    case "nothing-new":
      return "built";
    case "failed":
      switch (knownSandboxSetupFailureKind(build.failureKind)) {
        case "replaced":
          return "replaced";
        case "stopped":
          return "stopped";
        case "cancelled":
          return "cancelled";
        case "script":
        case "platform":
        case null:
          return "failed";
      }
  }
}

/** A time inside a sentence: "built just now", "built 4h ago", "built Mar 5". */
export function relativeTimeInSentence(at: number, now: number): string {
  const label = formatRelativeTimestamp(at, now);
  return label === "Just now" || label === "Yesterday"
    ? label.toLowerCase()
    : label;
}
