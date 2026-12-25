import {
  knownSandboxSetupFailureKind,
  type SandboxSetupBuild,
  type SandboxSetupWorkStage,
} from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { formatCredits } from "@traycer-clients/shared/sandboxes/sandbox-pricing";
import { formatSandboxDuration } from "@/lib/sandboxes/sandbox-row-lines";
import type { SandboxSetupOs } from "./sandbox-setup-account";

const MINUTE_MS = 60_000;
/** How many of the last builds the usual time and cost are taken from. */
const USUAL_FROM_BUILDS = 5;

/** What making an image took. */
export interface SandboxSetupBuildRun {
  readonly durationMs: number;
  readonly costMillicredits: number;
}

/** How a saved setup's image is doing. A `null` stage is one not known. */
export type SandboxSetupImageStatus =
  | { readonly kind: "queued" }
  | {
      readonly kind: "building";
      readonly stage: SandboxSetupWorkStage | null;
      readonly startedAt: number | null;
    }
  | {
      readonly kind: "ready";
      /** `null` when the image was there already, so nothing was built. */
      readonly run: SandboxSetupBuildRun | null;
    }
  | {
      readonly kind: "failed";
      readonly stage: SandboxSetupWorkStage | null;
      readonly message: string | null;
    }
  /** Ended for a newer build, which is no failure of this one. */
  | { readonly kind: "replaced" }
  /** Somebody ended it, so there is no image until one is built. */
  | { readonly kind: "cancelled" };

export const sandboxSetupStageWords: Record<SandboxSetupWorkStage, string> = {
  "installing-tools": "installing tools",
  storing: "storing",
};

/** `null` for a build that turning setup off stopped. */
export function sandboxSetupImageStatus(
  build: SandboxSetupBuild,
): SandboxSetupImageStatus | null {
  switch (build.state) {
    case "queued":
      return { kind: "queued" };
    case "running":
      return {
        kind: "building",
        stage:
          build.stage === "installing-tools" || build.stage === "storing"
            ? build.stage
            : null,
        startedAt: build.startedAt,
      };
    case "built":
    case "nothing-new":
      return { kind: "ready", run: buildRun(build) };
    case "failed":
      switch (knownSandboxSetupFailureKind(build.failureKind)) {
        // `null` is a kind this app does not know: an ordinary failure.
        case "script":
        case "platform":
        case null:
          return {
            kind: "failed",
            stage: build.failedStage,
            message: build.failureMessage,
          };
        case "replaced":
          return { kind: "replaced" };
        case "cancelled":
          return { kind: "cancelled" };
        case "stopped":
          return null;
      }
  }
}

/** `null` unless this build made its image, rather than taking an older one. */
function buildRun(build: SandboxSetupBuild): SandboxSetupBuildRun | null {
  const { startedAt, endedAt, imageCreatedAt } = build;
  if (build.state !== "built" || startedAt === null || endedAt === null)
    return null;
  if (imageCreatedAt !== null && imageCreatedAt < startedAt) return null;
  return {
    durationMs: endedAt - startedAt,
    costMillicredits: build.costMillicredits,
  };
}

/**
 * What an image usually takes: the middle time and the middle cost of the last
 * few on this platform, or `null` when none has been made. `builds` is the
 * list's own order, newest first.
 */
export function sandboxSetupUsualBuild(
  builds: readonly SandboxSetupBuild[],
  os: SandboxSetupOs,
): SandboxSetupBuildRun | null {
  const runs = builds
    .filter((build) => build.os === os)
    .flatMap((build) => buildRun(build) ?? [])
    .slice(0, USUAL_FROM_BUILDS);
  if (runs.length === 0) return null;
  return {
    durationMs: middle(runs.map(({ durationMs }) => durationMs)),
    costMillicredits: middle(
      runs.map(({ costMillicredits }) => costMillicredits),
    ),
  };
}

function middle(values: readonly number[]): number {
  return values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];
}

/** `6 min`, to the nearest minute and never under one. */
export function sandboxSetupBuildTime(durationMs: number): string {
  return formatSandboxDuration(
    Math.max(1, Math.round(durationMs / MINUTE_MS)) * MINUTE_MS,
  );
}

export function sandboxSetupBuildCredits(costMillicredits: number): string {
  return `${formatCredits(costMillicredits)} credits`;
}

/** `about 6 min, 12 credits` */
export function sandboxSetupUsualWords(usual: SandboxSetupBuildRun): string {
  return `about ${sandboxSetupBuildTime(usual.durationMs)}, ${sandboxSetupBuildCredits(usual.costMillicredits)}`;
}
