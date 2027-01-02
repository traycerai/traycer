import { Bot, History, MoreHorizontal, RefreshCw } from "lucide-react";
import type { ReactNode } from "react";
import type { SandboxSetupBuild } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { MarkdownEditPreview } from "@/components/markdown-edit-preview";
import { useNowMs } from "@/components/settings/panels/host-settings-panel-hooks";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TabsContent } from "@/components/ui/tabs";
import { ScriptOsTabs } from "@/components/workspaces/script-os-tabs";
import type { SandboxSetupFix } from "@/hooks/sandbox-setup/use-fix-sandbox-setup";
import {
  useSandboxSetupIdentity,
  useSandboxSetupVersion,
} from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import type {
  SandboxSetupScriptEdit,
  SandboxSetupTab,
} from "@/hooks/sandbox-setup/use-sandbox-setup-tab";
import { formatMessageTime, relativeTimeInSentence } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import type { SandboxSetupOs } from "./sandbox-setup-account";
import { SandboxSetupBoxNotice } from "./sandbox-setup-box-notice";
import { sandboxSetupScriptLanguages } from "./sandbox-setup-card-model";
import {
  SandboxSetupError,
  SandboxSetupReadFailed,
} from "./sandbox-setup-cards";
import { SandboxSetupFixButton } from "./sandbox-setup-fix-button";
import {
  SandboxSetupHistory,
  type SandboxSetupUseBuild,
} from "./sandbox-setup-history";
import {
  historyClock,
  historyDay,
  setupHistoryVersions,
  type SetupHistoryVersion,
} from "./sandbox-setup-history-versions";
import {
  approvedSetupBuild,
  platformName,
  setupImageStatus,
  type PlatformSetupSettings,
} from "./sandbox-setup-platforms";
import { SandboxSetupDot } from "./sandbox-setup-rows";
import {
  SandboxSetupVersionBadge,
  SandboxSetupWorking,
} from "./sandbox-setup-version-card";
import { useReadAgainPress } from "./use-read-again-press";

/** How long the shown answers may go unrefreshed before the box says so. */
const STALE_AFTER_MS = 2 * 60_000;
const STALE_TICK_MS = 5_000;

export interface SandboxSetupRebuild {
  readonly start: (platform: PlatformSetupSettings) => void;
  readonly pendingOs: SandboxSetupOs | null;
  readonly failed: boolean;
}

export interface MacSetupTask {
  readonly target:
    | { readonly kind: "sandbox"; readonly name: string }
    | { readonly kind: "reuse" }
    | { readonly kind: "book" };
  readonly open: () => void;
}

interface ScriptBoxProps {
  readonly macTask: MacSetupTask | null;
  readonly setup: SandboxSetupTab;
  readonly now: number;
  readonly rebuild: SandboxSetupRebuild;
  readonly useBuild: SandboxSetupUseBuild;
  readonly fix: SandboxSetupFix;
  readonly onOpenLog: (buildId: string) => void;
  readonly onNewTask: Readonly<
    Record<SandboxSetupBuild["os"], (() => void) | null>
  >;
}

/** One system's part of the box. */
interface ShownSystem {
  readonly os: SandboxSetupOs;
  /** Undefined where its settings failed to load. */
  readonly shown: PlatformSetupSettings | undefined;
  readonly versions: readonly SetupHistoryVersion[];
}

/**
 * The setup scripts, one platform's at a time, read and edited in place, with
 * the script's History opened in the same box.
 */
export function SandboxSetupScriptBox(props: ScriptBoxProps) {
  const { setup, rebuild, useBuild, fix } = props;
  const { platforms, reads } = setup;
  const { userId } = useSandboxSetupIdentity();
  const systems = (["linux", "windows", "macos"] as const).filter(
    (os) =>
      (os === "macos" && reads.macLoading) ||
      reads.failedSystems.includes(os) ||
      platforms.some(({ target }) => target.os === os),
  );
  const os =
    systems.find((system) => system === setup.selectedOs) ?? systems[0];
  if (systems.length === 0) return null;
  const shown = platforms.find(({ target }) => target.os === os);
  const versions =
    shown === undefined ? [] : setupHistoryVersions(shown, userId);
  return (
    <section aria-label="Setup script" className="flex min-w-0 flex-col gap-2">
      <h2 className="text-ui-sm font-semibold">Setup script</h2>
      <ScriptOsTabs
        tabs={systems.map((key) => ({
          key,
          label: platformName(key),
          marked: false,
        }))}
        value={os}
        onValueChange={setup.selectOs}
        ariaLabel="Setup script platform"
        focusFrame={!setup.history.open}
        trailing={
          <BoxActions {...props} os={os} shown={shown} versions={versions} />
        }
      >
        <TabsContent key={os} value={os}>
          <BoxBody {...props} os={os} shown={shown} versions={versions} />
        </TabsContent>
      </ScriptOsTabs>
      {shown !== undefined && reads.failedSystems.includes("macos") ? (
        <SandboxSetupReadFailed onRetry={reads.readAgain} />
      ) : null}
      {os !== "macos" && (rebuild.failed || useBuild.failed) ? (
        <SandboxSetupError operation="save" />
      ) : null}
      {os === "macos" || fix.failedBuildId === null ? null : (
        <SandboxSetupError operation="load" />
      )}
    </section>
  );
}

function taskForSystem(props: ScriptBoxProps & ShownSystem) {
  return props.os === "macos"
    ? (props.macTask?.open ?? null)
    : props.onNewTask[props.os];
}

/** The system's status, history and script menu. */
function BoxActions(props: ScriptBoxProps & ShownSystem) {
  const { shown } = props;
  const { history } = props.setup;
  const editable =
    shown !== undefined &&
    shown.settings.canEdit &&
    shown.settings.approved !== null;
  return (
    <>
      {history.open ? (
        <span className="hidden items-center gap-1.5 pe-1 text-ui-sm font-semibold @2xl/setup:flex">
          <History aria-hidden className="size-3.5" />
          History
        </span>
      ) : null}
      {history.open || shown === undefined ? null : (
        <ImageStatus platform={shown} now={props.now} />
      )}
      {history.open || props.versions.length > 0 ? (
        <Button
          // One button through the press, so it keeps the keyboard's focus.
          key="history"
          type="button"
          variant="ghost"
          size="sm"
          className="me-1.5"
          onClick={history.toggle}
        >
          {history.open ? null : <History aria-hidden />}
          {history.open ? "Back to script" : "History"}
        </Button>
      ) : null}
      {editable &&
      !history.open &&
      (props.os !== "macos" || props.macTask !== null) ? (
        <ScriptMenu
          platform={shown}
          rebuild={props.rebuild}
          macTask={props.macTask}
          onNewTask={taskForSystem(props)}
        />
      ) : null}
    </>
  );
}

function BoxBody(props: ScriptBoxProps & ShownSystem) {
  const { setup, os, shown, versions, now, fix, onOpenLog } = props;
  const { history, reads } = setup;
  const staleSince = reads.staleSince[os];
  const staleNow = useNowMs(STALE_TICK_MS, staleSince !== null);
  if (shown === undefined)
    return (
      <div className="flex min-h-56 items-center justify-center p-6">
        {os === "macos" && reads.macLoading ? (
          <SandboxSetupWorking />
        ) : (
          <SandboxSetupReadFailed onRetry={reads.readAgain} />
        )}
      </div>
    );
  const stale =
    staleSince !== null && staleNow - staleSince >= STALE_AFTER_MS ? (
      <RefreshFailed
        since={relativeTimeInSentence(staleSince, staleNow)}
        readAgain={reads.readAgain}
      />
    ) : null;
  if (history.open)
    return (
      <>
        <SandboxSetupHistory
          platform={shown}
          versions={versions}
          view={history}
          reads={reads}
          now={now}
          useBuild={props.useBuild}
          fix={fix}
          onOpenLog={onOpenLog}
        />
        {stale === null ? null : <BoxFooter>{stale}</BoxFooter>}
      </>
    );
  return (
    <>
      <PlatformScript
        platform={shown}
        edit={setup.edits[os]}
        locked={setup.repositories.pendingKey !== null}
        macTask={props.macTask}
        onNewTask={taskForSystem(props)}
      />
      <ScriptFooter
        platform={shown}
        edit={setup.edits[os]}
        stale={stale}
        now={now}
        fix={fix}
        onOpenLog={onOpenLog}
      />
    </>
  );
}

/** Says how old the answers on screen are, and reads them again. */
function RefreshFailed(props: {
  readonly since: string;
  readonly readAgain: () => Promise<void>;
}) {
  const { press, working, failedAgain } = useReadAgainPress(props.readAgain);
  return (
    <p
      role="status"
      className="flex flex-wrap items-center gap-x-2 text-ui-xs text-muted-foreground"
    >
      {failedAgain ? "Still couldn’t refresh." : "Couldn’t refresh."} This is
      from {props.since}.
      <Button
        type="button"
        variant="link"
        size="inline-xs"
        disabled={working}
        onClick={press}
      >
        Try again
        {working ? <SandboxSetupWorking /> : null}
      </Button>
    </p>
  );
}

function BoxFooter(props: { readonly children: ReactNode }) {
  return (
    <div className="flex min-h-11 flex-wrap items-center gap-2 border-t border-foreground/10 p-2 ps-3">
      {props.children}
    </div>
  );
}

function MacStatus(props: {
  readonly platform: PlatformSetupSettings;
  readonly now: number;
}) {
  const { now } = props;
  const { approved } = props.platform.settings;
  const savedAt = approved === null ? null : Date.parse(approved.approvedAt);
  const day = historyDay(savedAt, now);
  const when = day === "Today" || day === "Yesterday" ? day.toLowerCase() : day;
  return (
    <span className="order-last flex min-h-8 min-w-0 basis-full items-center px-3 text-ui-sm text-muted-foreground @min-[40rem]/setup:order-none @min-[40rem]/setup:basis-auto">
      {savedAt === null
        ? "Not set up"
        : `Saved ${when}, ${historyClock(savedAt)}`}
    </span>
  );
}

function ImageStatus(props: {
  readonly platform: PlatformSetupSettings;
  readonly now: number;
}) {
  const { now } = props;
  if (props.platform.target.os === "macos") return <MacStatus {...props} />;
  const status = setupImageStatus(props.platform);
  if (status === null) return null;
  let tone: "success" | "destructive" | "quiet" | null = null;
  let label = "Not set up";
  let time: string | null = null;
  switch (status.kind) {
    case "not-set-up":
      break;
    case "building":
      tone = "quiet";
      label = "Building";
      if (status.startedAt !== null)
        time = `started ${relativeTimeInSentence(status.startedAt, now)}`;
      break;
    case "failed":
      tone = "destructive";
      label = "Build failed";
      break;
    case "cancelled":
      tone = "quiet";
      label = "Image not built";
      break;
    case "ready":
      tone = "success";
      label = "Image ready";
      if (status.builtAt !== null)
        time = `built ${relativeTimeInSentence(status.builtAt, now)}`;
      break;
  }
  return (
    <span
      data-testid="sandbox-setup-image-status"
      className="order-last flex min-h-8 min-w-0 basis-full items-center gap-2 px-3 text-ui-sm @min-[40rem]/setup:order-none @min-[40rem]/setup:basis-auto"
    >
      {tone === null ? null : <SandboxSetupDot tone={tone} label={null} />}
      <span
        className={cn(
          tone === null && "text-muted-foreground",
          tone === "destructive" && "text-destructive",
        )}
      >
        {label}
        {time === null ? null : (
          <span className="text-muted-foreground"> · {time}</span>
        )}
      </span>
    </span>
  );
}

function macTaskDetail(task: MacSetupTask, menu: boolean): string {
  const { target } = task;
  if (target.kind === "book")
    return menu
      ? "Shows the price before you book a Mac"
      : "You see the price before you book a Mac.";
  const action =
    target.kind === "reuse"
      ? "Uses your booked Mac at no extra charge"
      : `Opens a new task on ${target.name}`;
  return menu ? action : action + ".";
}

function ScriptMenu(props: {
  readonly platform: PlatformSetupSettings;
  readonly rebuild: SandboxSetupRebuild;
  readonly macTask: MacSetupTask | null;
  readonly onNewTask: (() => void) | null;
}) {
  const { platform, rebuild, onNewTask } = props;
  const { os } = platform.target;
  const rebuilding = rebuild.pendingOs === os;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="me-1.5"
          aria-label={`More for the ${platformName(os)} script`}
          aria-busy={rebuilding}
        >
          {rebuilding ? (
            <SandboxSetupWorking />
          ) : (
            <MoreHorizontal aria-hidden />
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto">
        {os === "macos" ? null : (
          <DropdownMenuItem
            disabled={rebuild.pendingOs !== null}
            onSelect={() => rebuild.start(platform)}
          >
            <RefreshCw aria-hidden />
            <MenuItemText
              label="Rebuild image"
              detail="Runs the script again. You pay once for the build"
            />
          </DropdownMenuItem>
        )}
        {onNewTask === null ? null : (
          <DropdownMenuItem onSelect={onNewTask}>
            <Bot aria-hidden />
            <MenuItemText
              label="Set up with an agent"
              detail={
                os === "macos" && props.macTask !== null
                  ? macTaskDetail(props.macTask, true)
                  : "An agent updates the script in a new task"
              }
            />
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function MenuItemText(props: {
  readonly label: string;
  readonly detail: string;
}) {
  return (
    <span className="flex flex-col">
      {props.label}
      <span className="text-ui-xs text-muted-foreground">{props.detail}</span>
    </span>
  );
}

function PlatformScript(props: {
  readonly platform: PlatformSetupSettings;
  readonly edit: SandboxSetupScriptEdit;
  /** A repository change is moving the approved version an edit begins from. */
  readonly locked: boolean;
  readonly macTask: MacSetupTask | null;
  readonly onNewTask: (() => void) | null;
}) {
  const { platform, edit, onNewTask } = props;
  const { approved, canEdit } = platform.settings;
  const { os } = platform.target;
  if (approved === null)
    return (
      <SandboxSetupBoxNotice
        message={`${platformName(os)} sandboxes start blank until an agent sets them up.`}
      >
        {canEdit && onNewTask !== null ? (
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onNewTask}
            >
              Set up with an agent
            </Button>
            {os === "macos" && props.macTask !== null ? (
              <p className="text-ui-xs text-muted-foreground wrap-anywhere">
                {macTaskDetail(props.macTask, false)}
              </p>
            ) : null}
          </>
        ) : null}
      </SandboxSetupBoxNotice>
    );
  if (approved.script === null)
    return (
      <SandboxSetupBoxNotice message="Only editors can see the script.">
        {null}
      </SandboxSetupBoxNotice>
    );
  return (
    <div className="h-66">
      <MarkdownEditPreview
        value={edit.draft ?? approved.script}
        onChange={edit.change}
        language={sandboxSetupScriptLanguages[os]}
        readOnly={!canEdit || edit.saving || props.locked}
        placeholder={undefined}
        ariaLabel={`Setup script (${platformName(os)})`}
        testId={`sandbox-setup-script-${os}`}
        showPreview={false}
      />
    </div>
  );
}

interface ScriptFooterProps {
  readonly platform: PlatformSetupSettings;
  readonly edit: SandboxSetupScriptEdit;
  readonly stale: ReactNode;
  readonly now: number;
  readonly fix: SandboxSetupFix;
  readonly onOpenLog: (buildId: string) => void;
}

/** What there is to say or do about the script above; absent with nothing. */
function ScriptFooter(props: ScriptFooterProps) {
  const { platform, stale } = props;
  const { approved, canEdit } = platform.settings;
  const failedBuild =
    setupImageStatus(platform)?.kind === "failed"
      ? approvedSetupBuild(platform)
      : undefined;
  const failure =
    failedBuild === undefined ? null : (
      <FailedBuild {...props} build={failedBuild} />
    );
  if (canEdit && approved !== null && approved.script !== null)
    return (
      <EditFooter {...props} versionId={approved.versionId} failure={failure} />
    );
  return failure === null && stale === null ? null : (
    <BoxFooter>
      {stale}
      {failure}
    </BoxFooter>
  );
}

function showMacSaveNote(
  { platform, edit, stale }: ScriptFooterProps,
  needsSecrets: boolean | undefined,
) {
  return (
    platform.target.os === "macos" &&
    !edit.stale &&
    !edit.saveFailed &&
    stale === null &&
    needsSecrets !== undefined
  );
}

function EditFooter(
  props: ScriptFooterProps & {
    readonly versionId: string;
    readonly failure: ReactNode;
  },
) {
  const { edit } = props;
  // A save repeats whether the script needs secrets, which only this read says.
  const version = useSandboxSetupVersion(
    props.platform.target.environmentId,
    props.versionId,
  );
  const readVersion = version.data?.version;
  const needsSecrets =
    readVersion !== undefined && "content" in readVersion
      ? readVersion.content.needsSecrets
      : undefined;
  return (
    <BoxFooter>
      {showMacSaveNote(props, needsSecrets) ? (
        <p className="min-w-0 flex-1 text-ui-xs text-muted-foreground">
          Saving is free. Setup time counts toward your booking.
        </p>
      ) : null}
      {edit.stale ? <SandboxSetupVersionBadge pill="changed" /> : null}
      {edit.saveFailed &&
      !(props.platform.target.os === "macos" && edit.stale) ? (
        <SandboxSetupError operation="save" />
      ) : null}
      {version.isFetched && needsSecrets === undefined ? (
        <SandboxSetupReadFailed onRetry={() => version.refetch()} />
      ) : null}
      {props.stale}
      {props.failure}
      {props.platform.target.os === "macos" &&
      props.stale !== null &&
      !edit.stale ? null : (
        <EditActions edit={edit} needsSecrets={needsSecrets} />
      )}
    </BoxFooter>
  );
}

function EditActions({
  edit,
  needsSecrets,
}: {
  readonly edit: SandboxSetupScriptEdit;
  readonly needsSecrets: boolean | undefined;
}) {
  return (
    <>
      {edit.stale ? (
        <Button type="button" variant="outline" size="sm" onClick={edit.reload}>
          Discard and reload
        </Button>
      ) : null}
      <Button
        type="button"
        size="sm"
        className="ms-auto"
        disabled={
          edit.draft === null ||
          edit.stale ||
          edit.saving ||
          needsSecrets === undefined
        }
        aria-busy={edit.saving}
        onClick={() => {
          if (needsSecrets !== undefined) edit.save(needsSecrets);
        }}
      >
        Save
        {edit.saving ? <SandboxSetupWorking /> : null}
      </Button>
    </>
  );
}

/** The image sandboxes keep starting from, and what to do about the failure. */
function FailedBuild(
  props: ScriptFooterProps & { readonly build: SandboxSetupBuild },
) {
  const { platform, build } = props;
  const imageAt = platform.runningBuild?.imageCreatedAt ?? null;
  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-2">
      {imageAt === null ? null : (
        <p className="me-auto text-ui-xs text-muted-foreground">
          New sandboxes still use the image from{" "}
          {formatMessageTime(imageAt, props.now)}.
        </p>
      )}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => props.onOpenLog(build.buildId)}
      >
        Log
      </Button>
      {platform.settings.canEdit && build.failureKind === "script" ? (
        <SandboxSetupFixButton build={build} fix={props.fix} />
      ) : null}
    </div>
  );
}
