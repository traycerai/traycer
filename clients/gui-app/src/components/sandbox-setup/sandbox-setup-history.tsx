import { ChevronLeft } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import type { SandboxSetupBuild } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { useQueryClient } from "@tanstack/react-query";
import { useLiveFlag } from "@/components/settings/environment/configuration-source";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { sandboxSetupQueryKeys } from "@/lib/query-keys/sandbox-setup-query-keys";
import { restoreMacSetupScript } from "./sandbox-setup-account";
import { MarkdownEditPreview } from "@/components/markdown-edit-preview";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { SandboxSetupFix } from "@/hooks/sandbox-setup/use-fix-sandbox-setup";
import type { SandboxSetupHistoryView } from "@/hooks/sandbox-setup/use-sandbox-setup-history-view";
import {
  useSandboxSetupIdentity,
  useSandboxSetupVersion,
} from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import type { SandboxSetupTabReads } from "@/hooks/sandbox-setup/use-sandbox-setup-tab";
import {
  formatRelativeTimestamp,
  relativeTimeInSentence,
} from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { sandboxSetupBuildAnchor } from "@/stores/sandboxes/sandboxes-page-store";
import { SandboxSetupBoxNotice } from "./sandbox-setup-box-notice";
import {
  sandboxSetupScriptFile,
  sandboxSetupScriptLanguages,
} from "./sandbox-setup-card-model";
import {
  SandboxSetupError,
  SandboxSetupReadFailed,
} from "./sandbox-setup-cards";
import { SandboxSetupFixButton } from "./sandbox-setup-fix-button";
import {
  buildReasonWords,
  historyBuiltWords,
  historyClock,
  historyCostWords,
  historyDay,
  type SetupHistoryVersion,
} from "./sandbox-setup-history-versions";
import {
  platformName,
  setupBuildOutcome,
  type PlatformSetupSettings,
  type SetupBuildOutcome,
} from "./sandbox-setup-platforms";
import { SandboxSetupDot } from "./sandbox-setup-rows";
import { SandboxSetupScriptDiff } from "./sandbox-setup-script-row";
import { SandboxSetupWorking } from "./sandbox-setup-version-card";

export interface SandboxSetupUseBuild {
  readonly start: (build: SandboxSetupBuild, turnOnCount: number) => void;
  readonly failed: boolean;
}

interface HistoryProps {
  readonly platform: PlatformSetupSettings;
  /** The platform's saved versions, newest first. */
  readonly versions: readonly SetupHistoryVersion[];
  readonly view: SandboxSetupHistoryView;
  readonly reads: SandboxSetupTabReads;
  readonly now: number;
  readonly useBuild: SandboxSetupUseBuild;
  readonly fix: SandboxSetupFix;
  readonly onOpenLog: (buildId: string) => void;
}

/**
 * A script's saved versions beside the picked one. Narrow, they are two steps:
 * the list, then the version a person picked from it.
 */
export function SandboxSetupHistory(props: HistoryProps) {
  const { platform, versions, view, now } = props;
  const list = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  // A version saved while a person reads joins the list and moves nothing.
  const [openedId, setOpenedId] = useState<string | null>(null);
  const opened =
    versions.find(({ versionId }) => versionId === openedId) ?? versions.at(0);
  if (opened !== undefined && opened.versionId !== openedId)
    setOpenedId(opened.versionId);
  if (opened === undefined)
    return (
      <SandboxSetupBoxNotice
        message={`${platformName(platform.target.os)} has no saved scripts.`}
      >
        {null}
      </SandboxSetupBoxNotice>
    );
  const picked = versions.find(({ versionId }) => versionId === view.pickedId);
  const shown = picked ?? opened;
  return (
    <div className="@2xl/setup:grid @2xl/setup:h-120 @2xl/setup:grid-cols-[minmax(0,2fr)_minmax(0,5fr)]">
      <div
        ref={list}
        tabIndex={-1}
        className={cn(
          "flex-col gap-0.5 overflow-auto p-2 outline-none @2xl/setup:flex @2xl/setup:border-e @2xl/setup:border-foreground/10",
          picked === undefined ? "flex" : "hidden",
        )}
      >
        {versionsByDay(versions, now).map(([day, dayVersions]) => (
          <section key={day} aria-label={day} className="flex flex-col gap-0.5">
            <h3 className="px-3 pt-2 pb-1 text-ui-xs font-semibold text-muted-foreground">
              {day}
            </h3>
            {dayVersions.map((version) => (
              <VersionRow
                key={version.versionId}
                version={version}
                shown={version === shown}
                onPick={() => {
                  flushSync(() => view.pick(version.versionId));
                  // Drawn only where the list has just made room for it.
                  back.current?.focus();
                }}
              />
            ))}
          </section>
        ))}
        {platform.target.os === "macos" ? null : (
          <p className="px-3 pt-2 pb-1 text-ui-xs text-muted-foreground @2xl/setup:hidden">
            You pay once, when an image is built. Keeping images is free.
          </p>
        )}
      </div>
      <div
        className={cn(
          "min-h-0 min-w-0 flex-col @2xl/setup:flex",
          picked === undefined ? "hidden" : "flex",
        )}
      >
        <div className="px-2 pt-2 @2xl/setup:hidden">
          <Button
            ref={back}
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              flushSync(() => view.pick(null));
              list.current?.focus();
            }}
          >
            <ChevronLeft aria-hidden />
            All versions
          </Button>
        </div>
        <ShownVersion key={shown.versionId} {...props} version={shown} />
      </div>
    </div>
  );
}

function versionsByDay(
  versions: readonly SetupHistoryVersion[],
  now: number,
): readonly (readonly [string, readonly SetupHistoryVersion[]])[] {
  const days = new Map<string, SetupHistoryVersion[]>();
  for (const version of versions) {
    const day = historyDay(version.at, now);
    const listed = days.get(day);
    if (listed === undefined) days.set(day, [version]);
    else listed.push(version);
  }
  return [...days];
}

function VersionRow(props: {
  readonly version: SetupHistoryVersion;
  readonly shown: boolean;
  readonly onPick: () => void;
}) {
  const { version } = props;
  const about = [
    version.savedBy === null ? null : `by ${version.savedBy}`,
    historyBuiltWords(version),
  ].filter((words) => words !== null);
  return (
    <Button
      type="button"
      variant="pane-row"
      size="thread-chip"
      aria-current={props.shown}
      onClick={props.onPick}
    >
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex items-center gap-2">
          <span className="me-auto">{historyClock(version.at)}</span>
          <InUseTag version={version} />
          {version.building ? <Tag tone={null}>Building</Tag> : null}
          {version.failed ? <Tag tone="destructive">Failed</Tag> : null}
        </span>
        <span className="truncate text-ui-xs font-normal text-muted-foreground">
          {about.join(" · ")}
        </span>
      </span>
    </Button>
  );
}

function InUseTag(props: { readonly version: SetupHistoryVersion }) {
  return props.version.inUse ? (
    <Tag tone="success">{props.version.mac ? "Current" : "In use"}</Tag>
  ) : null;
}

function Tag(props: {
  readonly tone: "success" | "destructive" | null;
  readonly children: string;
}) {
  return (
    <span
      className={cn(
        "text-ui-xs font-medium",
        props.tone === "success" && "text-success-foreground",
        props.tone === "destructive" && "text-destructive",
      )}
    >
      {props.children}
    </span>
  );
}

/** Who saved the version, then what its image means for going back to it. */
function versionAbout(version: SetupHistoryVersion): string {
  const { savedBy, goBackTo, failed, builds } = version;
  let image: string | null = null;
  if (goBackTo?.imageReusable === true)
    image = "Going back is instant: its image is kept";
  else if (goBackTo?.imageReusable === false)
    image = "Going back builds a new image";
  else if (failed)
    image = builds?.some((build) => setupBuildOutcome(build) === "built")
      ? "The newest build failed"
      : "The build failed";
  return [savedBy === null ? null : `Saved by ${savedBy}`, image]
    .filter((words) => words !== null)
    .join(". ");
}

function ShownVersion(
  props: HistoryProps & { readonly version: SetupHistoryVersion },
) {
  const { platform, version, view, now, useBuild } = props;
  const { goBackTo, fixable, builds } = version;
  const going = version.versionId === view.goingBackTo;
  const part = version.mac && view.part === "builds" ? "changes" : view.part;
  const title =
    version.at === null
      ? historyClock(null)
      : `${historyDay(version.at, now)}, ${historyClock(version.at)}`;
  return (
    <section
      aria-label={title}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <div className="flex flex-wrap items-center gap-3 py-3 ps-4 pe-3">
        <div className="me-auto min-w-0">
          <h3 className="text-ui font-semibold">{title}</h3>
          <p className="text-ui-xs text-muted-foreground">
            {version.mac ? (
              <MacVersionAbout
                version={version}
                canEdit={platform.settings.canEdit}
              />
            ) : (
              versionAbout(version)
            )}
          </p>
        </div>
        <InUseTag version={version} />
        {version.building ? <Tag tone={null}>Building</Tag> : null}
        {fixable === null ? null : (
          <SandboxSetupFixButton build={fixable} fix={props.fix} />
        )}
        {version.mac &&
        !version.inUse &&
        platform.settings.canEdit &&
        platform.settings.approved !== null ? (
          <RestoreMacVersion
            platform={platform}
            view={view}
            versionId={version.versionId}
          />
        ) : null}
        {goBackTo === null ? null : (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={view.goingBackTo !== null}
            aria-busy={going}
            onClick={() =>
              useBuild.start(goBackTo, platform.settings.setup.turnOnCount)
            }
          >
            Use this version
            {going ? <SandboxSetupWorking /> : null}
          </Button>
        )}
      </div>
      <Tabs
        value={part}
        onValueChange={(next) => {
          if (next === "changes" || next === "script" || next === "builds")
            view.setPart(next);
        }}
        className="min-h-0 flex-1 gap-0"
      >
        <TabsList size="sm" aria-label="Version" className="mx-4 mb-2.5">
          <TabsTrigger value="changes">Changes</TabsTrigger>
          <TabsTrigger value="script">Script</TabsTrigger>
          {version.mac ? null : (
            <TabsTrigger value="builds">
              Builds
              {builds === null ? null : (
                <span className="text-muted-foreground">{builds.length}</span>
              )}
            </TabsTrigger>
          )}
        </TabsList>
        <TabsContent value={part} className="flex min-h-0 flex-col">
          <div className="min-h-0 flex-1 overflow-auto border-t border-foreground/10">
            {part === "builds" ? (
              <VersionBuilds {...props} />
            ) : (
              <VersionScript
                platform={platform}
                versionId={version.versionId}
                part={part}
              />
            )}
          </div>
        </TabsContent>
      </Tabs>
    </section>
  );
}

function MacVersionAbout({
  version,
  canEdit,
}: {
  readonly version: SetupHistoryVersion;
  readonly canEdit: boolean;
}) {
  const saved =
    version.savedBy === null ? null : `Saved by ${version.savedBy}.`;
  if (!canEdit) return saved;
  const effect = version.inUse
    ? "New macOS sandboxes run this version."
    : "If you use this version, new macOS sandboxes will run it.";
  return saved === null ? effect : `${saved} ${effect}`;
}

function RestoreMacVersion({
  platform,
  view,
  versionId,
}: {
  readonly platform: PlatformSetupSettings;
  readonly view: SandboxSetupHistoryView;
  readonly versionId: string;
}) {
  const { auth, userId } = useSandboxSetupIdentity();
  const { environmentId } = platform.target;
  const { approved, setup, canEdit } = platform.settings;
  const mayWrite = useLiveFlag(canEdit);
  const client = useQueryClient();
  const restore = usePressCapturedMutation(
    () => {
      if (auth === null || !mayWrite())
        throw new Error("Could not save setup.");
      return auth.environmentCloud();
    },
    {
      mutationKey: sandboxSetupQueryKeys.action(environmentId, "go-back-mac"),
      mutationFn: async (baseVersionId: string, cloud) => {
        if (!mayWrite() || !cloud.onOriginSignIn())
          throw new Error("Could not save setup.");
        const saved = await restoreMacSetupScript(cloud, {
          environmentId,
          versionId,
          baseVersionId,
          turnOnCount: setup.turnOnCount,
        });
        return saved.versionId;
      },
      onSettled: () =>
        client.invalidateQueries({
          queryKey: sandboxSetupQueryKeys.environment(userId, environmentId),
        }),
    },
  );
  const busy = view.goingBackTo !== null;
  return (
    <>
      {restore.isError ? <SandboxSetupError operation="save" /> : null}
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-disabled={busy}
        aria-busy={view.goingBackTo === versionId}
        onClick={() => {
          if (busy || !mayWrite() || approved === null) return;
          view.goBack({ os: "macos", versionId }, () =>
            restore.mutateAsync(approved.versionId),
          );
        }}
      >
        Use this version
        {view.goingBackTo === versionId ? <SandboxSetupWorking /> : null}
      </Button>
    </>
  );
}

function VersionScript(props: {
  readonly platform: PlatformSetupSettings;
  readonly versionId: string;
  readonly part: "changes" | "script";
}): ReactNode {
  const { versionId, part } = props;
  const { target, settings } = props.platform;
  const { os } = target;
  const read = useSandboxSetupVersion(target.environmentId, versionId);
  const { data } = read;
  const readVersion = data?.version;
  const content =
    readVersion !== undefined && "content" in readVersion ? readVersion : null;
  const { approved } = settings;
  const script =
    content?.content.script ??
    (approved?.versionId === versionId ? approved.script : null);
  if (part === "script" && script !== null)
    return (
      <MarkdownEditPreview
        value={script}
        onChange={() => undefined}
        language={sandboxSetupScriptLanguages[os]}
        readOnly
        placeholder={undefined}
        ariaLabel={`Saved script (${platformName(os)})`}
        testId="sandbox-setup-history-script"
        showPreview={false}
      />
    );
  if (content !== null) {
    // The version it was written from is the one saved before it.
    const before = content.baseScript ?? "";
    const after = content.content.script;
    if (before === after)
      return (
        <SandboxSetupBoxNotice message="No changes">
          {null}
        </SandboxSetupBoxNotice>
      );
    return (
      <SandboxSetupScriptDiff
        diffId={`setup-script-history:${versionId}`}
        filePath={sandboxSetupScriptFile(os)}
        before={before}
        after={after}
      />
    );
  }
  if (data === undefined)
    return (
      <UnreadPart failed={read.isFetched} readAgain={() => read.refetch()} />
    );
  return (
    <SandboxSetupBoxNotice
      message={
        data === null
          ? "This script is no longer available."
          : "Only editors can see the script."
      }
    >
      {null}
    </SandboxSetupBoxNotice>
  );
}

/** Stands where a version's script or builds go until a read has answered. */
function UnreadPart(props: {
  readonly failed: boolean;
  readonly readAgain: () => Promise<unknown>;
}) {
  return (
    <div className="flex min-h-56 items-center justify-center p-6">
      {props.failed ? (
        <SandboxSetupReadFailed onRetry={props.readAgain} />
      ) : (
        <SandboxSetupWorking />
      )}
    </div>
  );
}

const outcomes: Readonly<
  Record<
    SetupBuildOutcome,
    {
      readonly tone: "success" | "destructive" | "quiet";
      readonly name: string;
    }
  >
> = {
  queued: { tone: "quiet", name: "Queued" },
  building: { tone: "quiet", name: "Building" },
  built: { tone: "success", name: "Built" },
  failed: { tone: "destructive", name: "Failed" },
  replaced: { tone: "quiet", name: "Replaced" },
  stopped: { tone: "quiet", name: "Stopped" },
  cancelled: { tone: "quiet", name: "Cancelled" },
};

function VersionBuilds(
  props: HistoryProps & { readonly version: SetupHistoryVersion },
) {
  const { platform, reads, now } = props;
  const { builds } = props.version;
  if (builds === null)
    return (
      <UnreadPart failed={reads.buildsFailed} readAgain={reads.readAgain} />
    );
  if (builds.length === 0)
    return (
      <SandboxSetupBoxNotice message="No builds">{null}</SandboxSetupBoxNotice>
    );
  const cost = historyCostWords(builds);
  const newestId = platform.builds?.[0]?.buildId;
  return (
    <>
      <ul className="grid grid-cols-[auto_auto_minmax(0,1fr)_auto] gap-x-3 divide-y divide-foreground/10 text-ui-sm">
        {builds.map((build) => (
          <BuildRow
            key={build.buildId}
            build={build}
            anchor={
              build.buildId === newestId
                ? sandboxSetupBuildAnchor(build.os)
                : undefined
            }
            now={now}
            onOpenLog={() => props.onOpenLog(build.buildId)}
          />
        ))}
      </ul>
      {cost === null ? null : (
        <p className="border-t border-foreground/10 px-4 py-2.5 text-ui-xs text-muted-foreground">
          {cost}
        </p>
      )}
    </>
  );
}

function BuildRow(props: {
  readonly build: SandboxSetupBuild;
  /** The row's `data-settings-anchor`, for a link that opens Settings at it. */
  readonly anchor: string | undefined;
  readonly now: number;
  readonly onOpenLog: () => void;
}) {
  const { build, now } = props;
  const { tone, name } = outcomes[setupBuildOutcome(build)];
  const at = build.endedAt ?? build.startedAt;
  return (
    <li
      className="col-span-full grid min-h-11 grid-cols-subgrid items-center py-1.5 ps-4 pe-3"
      data-settings-anchor={props.anchor}
    >
      <SandboxSetupDot tone={tone} label={name} />
      <span className="whitespace-nowrap">
        {at === null ? name : formatRelativeTimestamp(at, now)}
      </span>
      <span className="text-muted-foreground">
        {buildReasonWords(build.reason)}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-label={
          at === null ? "Log" : `Log from ${relativeTimeInSentence(at, now)}`
        }
        onClick={props.onOpenLog}
      >
        Log
      </Button>
    </li>
  );
}
