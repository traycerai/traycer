import { Bot, FileText, MoreHorizontal, Undo2 } from "lucide-react";
import { useState } from "react";
import type { SandboxSetupBuild } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { SandboxSetupFix } from "@/hooks/sandbox-setup/use-fix-sandbox-setup";
import type { UseSetupBuildInput } from "@/hooks/sandbox-setup/use-sandbox-setup-build-actions";
import { useSandboxSetupIdentity } from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import {
  formatRelativeTimestamp,
  relativeTimeInSentence,
} from "@/lib/relative-time";
import { formatCredits } from "@/lib/sandboxes/sandbox-pricing";
import { cn } from "@/lib/utils";
import { sandboxSetupBuildAnchor } from "@/stores/sandboxes/sandboxes-page-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
import type { SandboxSetupSettings } from "./sandbox-setup-account";
import { SandboxSetupError } from "./sandbox-setup-cards";
import {
  approvedSetupBuild,
  platformName,
  setupBuildOutcome,
  type PlatformSetupSettings,
  type SetupBuildOutcome,
} from "./sandbox-setup-platforms";
import { SandboxSetupDot, SandboxSetupRows } from "./sandbox-setup-rows";
import { SandboxSetupWorking } from "./sandbox-setup-version-card";

/** How many builds show at first, and how many each "Show older" adds. */
const shownAtOnce = 5;

/*
 * The list owns the columns, so every row's time, status and cost sit on the
 * same lines whatever their lengths: dot, time, system, status, cost, menu.
 * Narrow, the system and the cost drop under the time and the status.
 */
const listColumns =
  "grid grid-cols-[auto_minmax(0,1fr)_auto_auto] gap-x-3 @min-[40rem]/setup:grid-cols-[auto_minmax(max-content,1fr)_minmax(0,5fr)_auto_auto_auto]";

export interface SandboxSetupUseBuild {
  readonly start: (input: UseSetupBuildInput) => void;
  readonly pendingBuildId: string | null;
  readonly failed: boolean;
}

/** Every platform's builds in one list, newest first. */
export function SandboxSetupBuilds(props: {
  readonly platforms: readonly PlatformSetupSettings[];
  readonly now: number;
  readonly useBuild: SandboxSetupUseBuild;
  readonly fix: SandboxSetupFix;
  readonly onOpenLog: (buildId: string) => void;
}) {
  const { useBuild } = props;
  const [shownCount, setShownCount] = useState(shownAtOnce);
  const { userId } = useSandboxSetupIdentity();
  const { fixFor, pendingBuildId, failedBuildId } = props.fix;
  const builds = props.platforms
    .flatMap((platform) =>
      platform.builds.map((build) => ({ build, platform })),
    )
    .sort((a, b) => buildTime(b.build) - buildTime(a.build));
  const revealAnchor = useSettingsSearchStore(
    (state) => state.pendingReveal?.anchor ?? null,
  );
  const newestIndex = (os: SandboxSetupBuild["os"]) =>
    builds.findIndex(({ build }) => build.os === os);
  // A link to a system's newest build shows the list down to it, since the
  // other system's builds can fill the first page.
  const revealedIndex = builds.findIndex(
    ({ build }) => sandboxSetupBuildAnchor(build.os) === revealAnchor,
  );
  if (revealedIndex >= shownCount) setShownCount(revealedIndex + 1);
  if (builds.length === 0) return null;
  const shown = builds.slice(0, shownCount);
  return (
    <>
      <SandboxSetupRows title="Builds" columns={listColumns}>
        {shown.map(({ build, platform }, index) => {
          const { settings, runningBuild } = platform;
          const inUse = build.buildId === runningBuild?.buildId;
          const canFix =
            settings.canEdit &&
            build.failureKind === "script" &&
            build.buildId === approvedSetupBuild(platform)?.buildId;
          return (
            <BuildRow
              key={build.buildId}
              build={build}
              anchor={
                index === newestIndex(build.os)
                  ? sandboxSetupBuildAnchor(build.os)
                  : undefined
              }
              now={props.now}
              approver={approverName(settings.history, build, userId)}
              inUse={inUse}
              onFix={canFix ? fixFor(build) : null}
              pendingFixId={pendingBuildId}
              fixFailed={failedBuildId === build.buildId}
              onUse={
                settings.canEdit && build.state === "built" && !inUse
                  ? () =>
                      useBuild.start({
                        buildId: build.buildId,
                        turnOnCount: settings.setup.turnOnCount,
                      })
                  : null
              }
              pendingUseId={useBuild.pendingBuildId}
              onOpenLog={() => props.onOpenLog(build.buildId)}
            />
          );
        })}
        {shown.length < builds.length ? (
          <li className="col-span-full flex justify-center p-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setShownCount((count) => count + shownAtOnce)}
            >
              Show older
            </Button>
          </li>
        ) : null}
      </SandboxSetupRows>
      {failedBuildId === null ||
      shown.some(({ build }) => build.buildId === failedBuildId) ? null : (
        <SandboxSetupError operation="load" />
      )}
      {useBuild.failed ? <SandboxSetupError operation="save" /> : null}
    </>
  );
}

/** A build with no time yet is waiting to start, so it is the newest. */
function buildTime(build: SandboxSetupBuild): number {
  return build.endedAt ?? build.startedAt ?? Number.MAX_SAFE_INTEGER;
}

/** Who approved the script a build ran; null once that account is erased. */
function approverName(
  history: SandboxSetupSettings["history"],
  build: SandboxSetupBuild,
  viewerId: string | null,
): string | null {
  const approver =
    history.find(({ versionId }) => versionId === build.versionId)?.approver ??
    null;
  if (approver === null) return null;
  return approver.userId === viewerId ? "you" : approver.displayName;
}

const outcomes: Readonly<
  Record<
    SetupBuildOutcome,
    {
      readonly tone: "success" | "destructive" | "quiet";
      readonly name: string;
      /** The row shows the name; without it, only a screen reader hears it. */
      readonly tagged: boolean;
    }
  >
> = {
  queued: { tone: "quiet", name: "Queued", tagged: false },
  building: { tone: "quiet", name: "Building", tagged: true },
  built: { tone: "success", name: "Built", tagged: false },
  failed: { tone: "destructive", name: "Failed", tagged: true },
  replaced: { tone: "quiet", name: "Replaced", tagged: true },
  stopped: { tone: "quiet", name: "Stopped", tagged: false },
  cancelled: { tone: "quiet", name: "Cancelled", tagged: true },
};

interface BuildRowProps {
  readonly build: SandboxSetupBuild;
  /** The row's `data-settings-anchor`, for a caller that opens Settings at it. */
  readonly anchor: string | undefined;
  readonly now: number;
  readonly approver: string | null;
  readonly inUse: boolean;
  readonly onFix: (() => void) | null;
  readonly pendingFixId: string | null;
  readonly fixFailed: boolean;
  readonly onUse: (() => void) | null;
  readonly pendingUseId: string | null;
  readonly onOpenLog: () => void;
}

function BuildRow(props: BuildRowProps) {
  const { build, now } = props;
  const outcome = setupBuildOutcome(build);
  const { tone, name, tagged } = outcomes[outcome];
  const os = platformName(build.os);
  const at = build.endedAt ?? build.startedAt;
  const waiting = outcome === "queued" && at === null;
  return (
    <li
      className="col-span-full grid min-h-12 grid-cols-subgrid items-center py-2 ps-4 pe-2.5"
      data-settings-anchor={props.anchor}
    >
      <span className="flex size-4 items-center justify-center">
        <SandboxSetupDot tone={tone} label={tagged || waiting ? null : name} />
      </span>
      <span className="truncate font-medium">
        {at === null ? null : formatRelativeTimestamp(at, now)}
        {waiting ? name : null}
      </span>
      <span className="col-start-2 row-start-2 truncate text-ui-xs text-muted-foreground @min-[40rem]/setup:col-start-3 @min-[40rem]/setup:row-start-1 @min-[40rem]/setup:text-ui-sm">
        {os}
        {props.approver === null ? null : ` · by ${props.approver}`}
      </span>
      <BuildStatus outcome={outcome} inUse={props.inUse} />
      <span className="col-start-3 row-start-2 text-end text-ui-xs text-muted-foreground tabular-nums @min-[40rem]/setup:col-start-5 @min-[40rem]/setup:row-start-1 @min-[40rem]/setup:text-ui-sm">
        {outcome === "queued" || outcome === "building"
          ? "—"
          : `${formatCredits(build.costMillicredits)} credits`}
      </span>
      <BuildMenu
        label={menuName(os, at, now)}
        buildId={build.buildId}
        onFix={props.onFix}
        pendingFixId={props.pendingFixId}
        onUse={props.onUse}
        pendingUseId={props.pendingUseId}
        onOpenLog={props.onOpenLog}
      />
      {props.fixFailed ? (
        <div className="col-span-full ps-7">
          <SandboxSetupError operation="load" />
        </div>
      ) : null}
    </li>
  );
}

/** The outcome worth a word in the row, or that the build's image is in use. */
function BuildStatus(props: {
  readonly outcome: SetupBuildOutcome;
  readonly inUse: boolean;
}) {
  const { tone, name, tagged } = outcomes[props.outcome];
  return (
    <span
      className={cn(
        "col-start-3 row-start-1 justify-self-end text-ui-xs font-medium @min-[40rem]/setup:col-start-4",
        props.inUse && "text-success-foreground",
        tone === "destructive" && "text-destructive",
      )}
    >
      {props.inUse ? "In use" : null}
      {tagged ? name : null}
    </span>
  );
}

function menuName(os: string, at: number | null, now: number): string {
  const name = `Actions for the ${os} build`;
  return at === null ? name : `${name} from ${relativeTimeInSentence(at, now)}`;
}

function BuildMenu(props: {
  readonly label: string;
  readonly buildId: string;
  readonly onFix: (() => void) | null;
  readonly pendingFixId: string | null;
  readonly onUse: (() => void) | null;
  readonly pendingUseId: string | null;
  readonly onOpenLog: () => void;
}) {
  const { buildId, onFix, pendingFixId, onUse, pendingUseId } = props;
  const working = pendingUseId === buildId || pendingFixId === buildId;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="col-start-4 row-start-1 @min-[40rem]/setup:col-start-6"
          aria-label={props.label}
          aria-busy={working}
        >
          {working ? <SandboxSetupWorking /> : <MoreHorizontal aria-hidden />}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto">
        {onFix === null ? null : (
          <DropdownMenuItem disabled={pendingFixId !== null} onSelect={onFix}>
            <Bot aria-hidden />
            Fix with an agent
          </DropdownMenuItem>
        )}
        {onUse === null ? null : (
          <DropdownMenuItem disabled={pendingUseId !== null} onSelect={onUse}>
            <Undo2 aria-hidden />
            Use this
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={props.onOpenLog}>
          <FileText aria-hidden />
          Open log
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
