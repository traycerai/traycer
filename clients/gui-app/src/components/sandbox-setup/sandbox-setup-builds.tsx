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
import { useFixSandboxSetup } from "@/hooks/sandbox-setup/use-fix-sandbox-setup";
import { useSandboxSetupIdentity } from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import { formatRelativeTimestamp } from "@/lib/relative-time";
import { formatCredits } from "@/lib/sandboxes/sandbox-pricing";
import { cn } from "@/lib/utils";
import type { SandboxSetupSettings } from "./sandbox-setup-account";
import { SandboxSetupError } from "./sandbox-setup-cards";
import { SandboxSetupLogDialog } from "./sandbox-setup-log-dialog";
import {
  approvedSetupBuild,
  platformName,
  relativeTimeInSentence,
  setupBuildOutcome,
  type PlatformSetupSettings,
  type SetupBuildOutcome,
} from "./sandbox-setup-platforms";
import { SandboxSetupDot, SandboxSetupRows } from "./sandbox-setup-rows";
import { SandboxSetupWorking } from "./sandbox-setup-version-card";

const shownAtFirst = 5;

export interface UseSetupBuildInput {
  readonly buildId: string;
  readonly turnOnCount: number;
}

export interface SandboxSetupUseBuild {
  readonly start: (input: UseSetupBuildInput) => void;
  readonly pendingBuildId: string | null;
  readonly failed: boolean;
}

/** Every platform's builds in one list, newest first. */
export function SandboxSetupBuilds(props: {
  readonly environmentId: string;
  readonly platforms: readonly PlatformSetupSettings[];
  readonly now: number;
  readonly useBuild: SandboxSetupUseBuild;
  readonly beforeFixOpen: (() => void) | null;
}) {
  const { useBuild } = props;
  const [showOlder, setShowOlder] = useState(false);
  const { userId } = useSandboxSetupIdentity();
  const builds = props.platforms
    .flatMap((platform) =>
      platform.builds.map((build) => ({ build, platform })),
    )
    .sort((a, b) => buildTime(b.build) - buildTime(a.build));
  if (builds.length === 0) return null;
  const shown = showOlder ? builds : builds.slice(0, shownAtFirst);
  return (
    <>
      <SandboxSetupRows title="Builds">
        {shown.map(({ build, platform }) => {
          const { settings, runningBuild } = platform;
          const inUse = build.buildId === runningBuild?.buildId;
          const canFix =
            settings.canEdit &&
            build.failureKind === "script" &&
            build.buildId === approvedSetupBuild(platform)?.buildId;
          return (
            <BuildRow
              key={build.buildId}
              environmentId={props.environmentId}
              build={build}
              now={props.now}
              approver={approverName(settings.history, build, userId)}
              inUse={inUse}
              canFix={canFix}
              beforeFixOpen={props.beforeFixOpen}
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
            />
          );
        })}
        {shown.length < builds.length ? (
          <li className="flex justify-center p-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setShowOlder(true)}
            >
              Show older
            </Button>
          </li>
        ) : null}
      </SandboxSetupRows>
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
      readonly tag: string | null;
    }
  >
> = {
  queued: { tone: "quiet", tag: null },
  building: { tone: "quiet", tag: "Building" },
  built: { tone: "success", tag: null },
  failed: { tone: "destructive", tag: "Failed" },
  replaced: { tone: "quiet", tag: "Replaced" },
  stopped: { tone: "quiet", tag: null },
};

interface BuildRowProps {
  readonly environmentId: string;
  readonly build: SandboxSetupBuild;
  readonly now: number;
  readonly approver: string | null;
  readonly inUse: boolean;
  readonly canFix: boolean;
  readonly beforeFixOpen: (() => void) | null;
  readonly onUse: (() => void) | null;
  readonly pendingUseId: string | null;
}

function BuildRow(props: BuildRowProps) {
  const { build, now } = props;
  const [logOpen, setLogOpen] = useState(false);
  const outcome = setupBuildOutcome(build);
  const { tone, tag } = outcomes[outcome];
  const os = platformName(build.os);
  const at = build.endedAt ?? build.startedAt;
  const time = at === null ? null : formatRelativeTimestamp(at, now);
  const queued = outcome === "queued";
  const menu = {
    label:
      at === null
        ? `Actions for the ${os} build`
        : `Actions for the ${os} build from ${relativeTimeInSentence(at, now)}`,
    onUse: props.onUse,
    pendingUseId: props.pendingUseId,
    using: props.pendingUseId === build.buildId,
    onOpenLog: () => setLogOpen(true),
  };
  return (
    <li className="grid min-h-12 grid-cols-[1rem_minmax(0,1fr)_auto_1.75rem] items-center gap-x-3 py-2 ps-4 pe-2.5 @min-[40rem]/setup:grid-cols-[1rem_7.5rem_minmax(0,1fr)_auto_6rem_1.75rem]">
      <span className="flex justify-self-center">
        <SandboxSetupDot tone={tone} />
      </span>
      <span className="truncate font-medium">
        {time ?? (queued ? "Queued" : null)}
      </span>
      <span className="col-start-2 row-start-2 truncate text-ui-xs text-muted-foreground @min-[40rem]/setup:col-start-3 @min-[40rem]/setup:row-start-1 @min-[40rem]/setup:text-ui-sm">
        {os}
        {props.approver === null ? null : ` · by ${props.approver}`}
      </span>
      <span
        className={cn(
          "col-start-3 row-start-1 justify-self-end text-ui-xs font-medium @min-[40rem]/setup:col-start-4",
          props.inUse && "text-success-foreground",
          tone === "destructive" && "text-destructive",
        )}
      >
        {props.inUse ? "In use" : tag}
      </span>
      <span className="col-start-3 row-start-2 text-end text-ui-xs text-muted-foreground tabular-nums @min-[40rem]/setup:col-start-5 @min-[40rem]/setup:row-start-1 @min-[40rem]/setup:text-ui-sm">
        {queued || outcome === "building"
          ? "—"
          : `${formatCredits(build.costMillicredits)} credits`}
      </span>
      {props.canFix ? (
        <FixableBuildMenu
          environmentId={props.environmentId}
          build={build}
          beforeFixOpen={props.beforeFixOpen}
          menu={menu}
        />
      ) : (
        <BuildMenu {...menu} fix={null} fixing={false} />
      )}
      {logOpen ? (
        <SandboxSetupLogDialog
          environmentId={props.environmentId}
          buildId={build.buildId}
          onClose={() => setLogOpen(false)}
        />
      ) : null}
    </li>
  );
}

interface BuildMenuActions {
  readonly label: string;
  readonly onUse: (() => void) | null;
  readonly pendingUseId: string | null;
  readonly using: boolean;
  readonly onOpenLog: () => void;
}

/** The menu of the one failed build a fix can start from. */
function FixableBuildMenu(props: {
  readonly environmentId: string;
  readonly build: SandboxSetupBuild;
  readonly beforeFixOpen: (() => void) | null;
  readonly menu: BuildMenuActions;
}) {
  const { fix, isPending, isError } = useFixSandboxSetup(props);
  return (
    <>
      <BuildMenu {...props.menu} fix={fix} fixing={isPending} />
      {isError ? (
        <div className="col-span-full ps-7">
          <SandboxSetupError operation="load" />
        </div>
      ) : null}
    </>
  );
}

function BuildMenu(
  props: BuildMenuActions & {
    readonly fix: (() => void) | null;
    readonly fixing: boolean;
  },
) {
  const { fix, onUse } = props;
  const working = props.using || props.fixing;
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
        {fix === null ? null : (
          <DropdownMenuItem disabled={props.fixing} onSelect={fix}>
            <Bot aria-hidden />
            Fix with an agent
          </DropdownMenuItem>
        )}
        {onUse === null ? null : (
          <DropdownMenuItem
            disabled={props.pendingUseId !== null}
            onSelect={onUse}
          >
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
