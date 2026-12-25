import { Bot, MoreHorizontal, RefreshCw } from "lucide-react";
import type { ReactNode } from "react";
import { MarkdownEditPreview } from "@/components/markdown-edit-preview";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TabsContent } from "@/components/ui/tabs";
import { ScriptOsTabs } from "@/components/workspaces/script-os-tabs";
import { useSandboxSetupVersion } from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import type {
  SandboxSetupScriptEdit,
  SandboxSetupTab,
} from "@/hooks/sandbox-setup/use-sandbox-setup-tab";
import { relativeTimeInSentence } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import type { SandboxSetupOs } from "./sandbox-setup-account";
import {
  SandboxSetupError,
  SandboxSetupReadFailed,
} from "./sandbox-setup-cards";
import {
  platformName,
  setupImageStatus,
  type PlatformSetupSettings,
} from "./sandbox-setup-platforms";
import { SandboxSetupDot } from "./sandbox-setup-rows";
import {
  SandboxSetupVersionBadge,
  SandboxSetupWorking,
} from "./sandbox-setup-version-card";

const scriptLanguages = { linux: "shell", windows: "powershell" } as const;

export interface SandboxSetupRebuild {
  readonly start: (platform: PlatformSetupSettings) => void;
  readonly pendingOs: SandboxSetupOs | null;
  readonly failed: boolean;
}

/** The setup scripts, one platform's at a time, read and edited in place. */
export function SandboxSetupScriptBox(props: {
  readonly setup: SandboxSetupTab;
  readonly now: number;
  readonly rebuild: SandboxSetupRebuild;
  readonly onNewTask: Readonly<Record<SandboxSetupOs, (() => void) | null>>;
}) {
  const { setup, rebuild } = props;
  const { platforms } = setup;
  const shown =
    platforms.find(({ target }) => target.os === setup.selectedOs) ??
    platforms[0];
  const { os } = shown.target;
  return (
    <section aria-label="Setup script" className="flex min-w-0 flex-col gap-2">
      <h2 className="text-ui-sm font-semibold">Setup script</h2>
      <ScriptOsTabs
        tabs={platforms.map(({ target, settings }) => ({
          key: target.os,
          label: platformName(target.os),
          marked: settings.approved !== null,
        }))}
        value={os}
        onValueChange={setup.selectOs}
        ariaLabel="Setup script platform"
        trailing={
          <>
            <ImageStatus platform={shown} now={props.now} />
            {shown.settings.canEdit && shown.settings.approved !== null ? (
              <ScriptMenu
                platform={shown}
                rebuild={rebuild}
                onNewTask={props.onNewTask[os]}
              />
            ) : null}
          </>
        }
      >
        {platforms.map((platform) => (
          <TabsContent key={platform.target.os} value={platform.target.os}>
            <PlatformScript
              platform={platform}
              edit={setup.edits[platform.target.os]}
              locked={setup.repositories.pendingKey !== null}
              onNewTask={props.onNewTask[platform.target.os]}
            />
          </TabsContent>
        ))}
      </ScriptOsTabs>
      {rebuild.failed ? <SandboxSetupError operation="save" /> : null}
    </section>
  );
}

function ImageStatus(props: {
  readonly platform: PlatformSetupSettings;
  readonly now: number;
}) {
  const { now } = props;
  const status = setupImageStatus(props.platform);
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

function ScriptMenu(props: {
  readonly platform: PlatformSetupSettings;
  readonly rebuild: SandboxSetupRebuild;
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
        <DropdownMenuItem
          disabled={rebuild.pendingOs !== null}
          onSelect={() => rebuild.start(platform)}
        >
          <RefreshCw aria-hidden />
          <MenuItemText
            label="Rebuild image"
            detail="Runs the script again and makes a new image"
          />
        </DropdownMenuItem>
        {onNewTask === null ? null : (
          <DropdownMenuItem onSelect={onNewTask}>
            <Bot aria-hidden />
            <MenuItemText
              label="Set up with an agent"
              detail="An agent updates the script in a new task"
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
  readonly onNewTask: (() => void) | null;
}) {
  const { platform, edit, onNewTask } = props;
  const { approved, canEdit } = platform.settings;
  const { environmentId, os } = platform.target;
  if (approved === null)
    return (
      <EmptyScript
        message={`${platformName(os)} sandboxes start blank until an agent sets them up.`}
      >
        {canEdit && onNewTask !== null ? (
          <Button type="button" variant="outline" size="sm" onClick={onNewTask}>
            Set up with an agent
          </Button>
        ) : null}
      </EmptyScript>
    );
  if (approved.script === null)
    return (
      <EmptyScript message="Only editors can see the script.">
        {null}
      </EmptyScript>
    );
  return (
    <>
      <MarkdownEditPreview
        value={edit.draft ?? approved.script}
        onChange={edit.change}
        language={scriptLanguages[os]}
        readOnly={!canEdit || edit.saving || props.locked}
        placeholder={undefined}
        ariaLabel={`Setup script (${platformName(os)})`}
        testId={`sandbox-setup-script-${os}`}
        showPreview={false}
      />
      {canEdit ? (
        <ScriptFooter
          environmentId={environmentId}
          versionId={approved.versionId}
          edit={edit}
        />
      ) : null}
    </>
  );
}

function EmptyScript(props: {
  readonly message: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex min-h-56 flex-col items-center justify-center gap-3 px-6 text-center text-ui-sm">
      <p className="text-muted-foreground">{props.message}</p>
      {props.children}
    </div>
  );
}

function ScriptFooter(props: {
  readonly environmentId: string;
  readonly versionId: string;
  readonly edit: SandboxSetupScriptEdit;
}) {
  const { edit } = props;
  // A save repeats whether the script needs secrets, which only this read says.
  const version = useSandboxSetupVersion(props.environmentId, props.versionId);
  const readVersion = version.data?.version;
  const needsSecrets =
    readVersion !== undefined && "content" in readVersion
      ? readVersion.content.needsSecrets
      : undefined;
  const loadFailed =
    version.isError || (!version.isPending && needsSecrets === undefined);
  return (
    <div className="flex flex-wrap items-center justify-end gap-2 border-t border-foreground/10 p-2">
      <div className="me-auto flex min-w-0 flex-wrap items-center gap-2 ps-1">
        {edit.stale ? <SandboxSetupVersionBadge pill="changed" /> : null}
        {edit.saveFailed ? <SandboxSetupError operation="save" /> : null}
        {loadFailed ? (
          <SandboxSetupReadFailed
            retrying={version.isFetching}
            onRetry={() => void version.refetch()}
          />
        ) : null}
      </div>
      {edit.stale ? (
        <Button type="button" variant="outline" size="sm" onClick={edit.reload}>
          Discard and reload
        </Button>
      ) : null}
      <Button
        type="button"
        size="sm"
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
    </div>
  );
}
