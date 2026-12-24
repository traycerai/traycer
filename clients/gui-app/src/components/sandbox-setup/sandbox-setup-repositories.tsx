import { Bot, FileText, GitBranch, MoreHorizontal, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import type { SandboxSetupBuild } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { SandboxSetupFix } from "@/hooks/sandbox-setup/use-fix-sandbox-setup";
import {
  useSandboxSetupRepositoriesEdit,
  type SandboxSetupRepositoriesEdit,
} from "@/hooks/sandbox-setup/use-sandbox-setup-repositories-edit";
import type { SandboxSetupTab } from "@/hooks/sandbox-setup/use-sandbox-setup-tab";
import { cn } from "@/lib/utils";
import {
  sandboxSetupRepositoryKey,
  type SandboxSetupRepository,
} from "./sandbox-setup-account";
import { SandboxSetupError } from "./sandbox-setup-cards";
import { SandboxSetupLogDialog } from "./sandbox-setup-log-dialog";
import {
  approvedSetupBuild,
  approvedSetupFailed,
  type PlatformSetupSettings,
} from "./sandbox-setup-platforms";
import { SandboxSetupRepositoryPicker } from "./sandbox-setup-repository-picker";
import { SandboxSetupDot, SandboxSetupRowList } from "./sandbox-setup-rows";
import { SandboxSetupWorking } from "./sandbox-setup-version-card";

const repositoryTones = {
  Waiting: "warning",
  Removing: "quiet",
  Included: "success",
  Adding: "quiet",
  "Build failed": "destructive",
} as const;

interface RepositoryRow {
  readonly repository: SandboxSetupRepository;
  readonly state: keyof typeof repositoryTones;
  /** The build that failed, on the first platform whose setup did not build. */
  readonly failedBuild: SandboxSetupBuild | undefined;
}

/**
 * The repositories the setup covers or will cover, one row each across the
 * platforms. A platform with no approved setup keeps what it runs.
 */
function repositoryRows(
  platforms: readonly PlatformSetupSettings[],
): readonly (readonly [string, RepositoryRow])[] {
  const rows = new Map<string, RepositoryRow>();
  const place = (
    repositories: readonly SandboxSetupRepository[],
    state: RepositoryRow["state"],
    failedBuild: SandboxSetupBuild | undefined,
  ) => {
    for (const repository of repositories)
      rows.set(sandboxSetupRepositoryKey(repository), {
        repository,
        state,
        failedBuild,
      });
  };
  // A later state replaces an earlier one, on any platform.
  for (const { settings } of platforms)
    place(
      settings.waitingRepositories ??
        settings.waiting.flatMap(({ repositories }) => repositories),
      "Waiting",
      undefined,
    );
  const versions = platforms.map(({ settings }) => {
    const running = settings.running?.repositories ?? [];
    return { running, approved: settings.approved?.repositories ?? running };
  });
  for (const { running } of versions) place(running, "Removing", undefined);
  for (const { approved } of versions) place(approved, "Included", undefined);
  for (const { approved, running } of versions) {
    const runningKeys = new Set(running.map(sandboxSetupRepositoryKey));
    place(
      approved.filter(
        (repository) => !runningKeys.has(sandboxSetupRepositoryKey(repository)),
      ),
      "Adding",
      undefined,
    );
  }
  // Reversed, so the first platform that failed is the one a row opens.
  for (const platform of platforms.toReversed())
    if (approvedSetupFailed(platform))
      place(
        platform.settings.approved?.repositories ?? [],
        "Build failed",
        approvedSetupBuild(platform),
      );
  return [...rows.entries()].sort(([a], [b]) => a.localeCompare(b));
}

/** Why the repositories cannot be changed now, or null when they can. */
function changeBlockedReason(setup: SandboxSetupTab): string | null {
  if (setup.platforms.every(({ settings }) => settings.approved === null))
    return "Set up a script first.";
  // A change moves the approved version the draft was started from.
  return setup.edits.linux.draft === null && setup.edits.windows.draft === null
    ? null
    : "Save or undo your script changes first.";
}

export function SandboxSetupRepositories(props: {
  readonly environmentId: string;
  readonly setup: SandboxSetupTab;
  readonly fix: SandboxSetupFix;
}) {
  const { environmentId, setup } = props;
  const { platforms } = setup;
  const canEdit = platforms.some(({ settings }) => settings.canEdit);
  const blockedReason = changeBlockedReason(setup);
  const edit = useSandboxSetupRepositoriesEdit({
    environmentId,
    platforms,
    allowed: canEdit && blockedReason === null,
  });
  const rows = repositoryRows(platforms);
  if (rows.length === 0 && !canEdit) return null;
  return (
    <section aria-label="Repositories" className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-3">
        <h2 className="text-ui-sm font-semibold">Repositories</h2>
        {canEdit ? (
          <SandboxSetupRepositoryPicker
            environmentId={environmentId}
            platforms={platforms}
            edit={edit}
            blockedReason={blockedReason}
          />
        ) : null}
      </div>
      {rows.length === 0 ? null : (
        <SandboxSetupRowList columns={null}>
          {rows.map(([key, row]) => (
            <li
              key={key}
              className={cn(
                "grid min-h-12 items-center gap-x-3 py-2 ps-4",
                canEdit
                  ? "grid-cols-[1rem_minmax(0,1fr)_auto_1.75rem] pe-2.5"
                  : "grid-cols-[1rem_minmax(0,1fr)_auto] pe-4",
              )}
            >
              <GitBranch aria-hidden className="size-4 text-muted-foreground" />
              <span className="font-medium wrap-anywhere">
                {row.repository.owner}/{row.repository.repo}
              </span>
              <span
                className={cn(
                  "flex items-center gap-2",
                  row.state === "Build failed" && "text-destructive",
                )}
              >
                <SandboxSetupDot
                  tone={repositoryTones[row.state]}
                  label={null}
                />
                {row.state}
              </span>
              {canEdit ? (
                <RepositoryActions
                  environmentId={environmentId}
                  row={row}
                  edit={edit}
                  removeDisabled={
                    blockedReason !== null || edit.pendingKey !== null
                  }
                  fix={props.fix}
                />
              ) : null}
            </li>
          ))}
        </SandboxSetupRowList>
      )}
      {edit.surface === null && edit.failure !== null ? (
        <SandboxSetupError operation={edit.failure} />
      ) : null}
      {edit.surface?.kind === "remove" ? (
        <RemoveRepositoryDialog
          edit={edit}
          repository={edit.surface.repository}
          opener={edit.surface.opener}
        />
      ) : null}
    </section>
  );
}

function RemoveRepositoryDialog(props: {
  readonly edit: SandboxSetupRepositoriesEdit;
  readonly repository: SandboxSetupRepository;
  readonly opener: HTMLElement | null;
}) {
  const { edit, repository } = props;
  return (
    <ConfirmDestructiveDialog
      open
      onOpenChange={(open) => {
        if (!open) edit.show(null);
      }}
      returnFocusTo={props.opener}
      title={`Remove ${repository.owner}/${repository.repo}?`}
      description="New sandboxes will no longer be set up for this repository."
      cascadeSummary={null}
      actionLabel="Remove"
      isPending={edit.pendingKey !== null}
      dismissableWhilePending
      blockedReason={null}
      onConfirm={() => edit.write("remove", repository)}
    >
      {edit.failure === null ? null : (
        <div className="px-5 pb-5">
          <SandboxSetupError operation={edit.failure} />
        </div>
      )}
    </ConfirmDestructiveDialog>
  );
}

interface RepositoryActionsProps {
  readonly environmentId: string;
  readonly row: RepositoryRow;
  readonly edit: SandboxSetupRepositoriesEdit;
  readonly removeDisabled: boolean;
  readonly fix: SandboxSetupFix;
}

function RepositoryActions(props: RepositoryActionsProps) {
  const { state, failedBuild } = props.row;
  if (state === "Waiting" || state === "Removing") return null;
  if (failedBuild === undefined)
    return <RepositoryMenu {...props} failed={null} />;
  return <FailedRepositoryActions {...props} build={failedBuild} />;
}

/** The menu of a repository whose setup did not build. */
function FailedRepositoryActions(
  props: RepositoryActionsProps & { readonly build: SandboxSetupBuild },
) {
  const { environmentId, build } = props;
  const [logOpen, setLogOpen] = useState(false);
  return (
    <>
      <RepositoryMenu
        {...props}
        failed={{
          build,
          openLog: () => setLogOpen(true),
        }}
      />
      {logOpen ? (
        <SandboxSetupLogDialog
          environmentId={environmentId}
          buildId={build.buildId}
          onClose={() => setLogOpen(false)}
        />
      ) : null}
    </>
  );
}

function RepositoryMenu(
  props: RepositoryActionsProps & {
    readonly failed: {
      readonly build: SandboxSetupBuild;
      readonly openLog: () => void;
    } | null;
  },
) {
  const { edit, failed } = props;
  const { fixFor, pendingBuildId } = props.fix;
  const { repository } = props.row;
  const trigger = useRef<HTMLButtonElement>(null);
  const onFix =
    failed?.build.failureKind === "script" ? fixFor(failed.build) : null;
  const working =
    (failed !== null && pendingBuildId === failed.build.buildId) ||
    edit.pendingKey === sandboxSetupRepositoryKey(repository);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          ref={trigger}
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={`Actions for ${repository.owner}/${repository.repo}`}
          aria-busy={working}
        >
          {working ? <SandboxSetupWorking /> : <MoreHorizontal aria-hidden />}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto">
        {failed === null ? null : (
          <>
            {onFix === null ? null : (
              <DropdownMenuItem
                disabled={pendingBuildId !== null}
                onSelect={onFix}
              >
                <Bot aria-hidden />
                Fix with an agent
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onSelect={failed.openLog}>
              <FileText aria-hidden />
              Open log
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuItem
          variant="destructive"
          disabled={props.removeDisabled}
          onSelect={() =>
            edit.show({ kind: "remove", repository, opener: trigger.current })
          }
        >
          <Trash2 aria-hidden />
          Remove
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
