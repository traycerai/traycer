import { Bot, FileText, GitBranch, MoreHorizontal, Trash2 } from "lucide-react";
import { useRef, type RefObject } from "react";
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
import type { SandboxSetupRepositoriesEdit } from "@/hooks/sandbox-setup/use-sandbox-setup-repositories-edit";
import type { SandboxSetupTab } from "@/hooks/sandbox-setup/use-sandbox-setup-tab";
import { cn } from "@/lib/utils";
import {
  sandboxSetupRepositoryKey,
  type SandboxSetupRepository,
} from "./sandbox-setup-account";
import { SandboxSetupError } from "./sandbox-setup-cards";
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
  Adding: "quiet",
  "Build failed": "destructive",
} as const;

interface RepositoryRow {
  readonly repository: SandboxSetupRepository;
  /** Null for a repository in the image, which the row does not say. */
  readonly state: keyof typeof repositoryTones | null;
  /** The build that failed, on the first platform whose setup did not build. */
  readonly failedBuild: SandboxSetupBuild | undefined;
  /** Some platform's approved setup still has it. */
  readonly removable: boolean;
}

/**
 * The repositories the setup covers or will cover, one row each across the
 * platforms. A platform with no approved setup keeps what it runs.
 */
function repositoryRows(
  platforms: readonly PlatformSetupSettings[],
): readonly (readonly [string, RepositoryRow])[] {
  const versions = platforms.map((platform) => {
    const running = platform.settings.running?.repositories ?? [];
    const approved = platform.settings.approved?.repositories ?? running;
    return {
      platform,
      approved,
      added:
        platform.target.os === "macos"
          ? []
          : repositoriesWithout(approved, running),
      removed: repositoriesWithout(running, approved),
    };
  });
  const approvedKeys = new Set(
    platforms.flatMap(({ settings }) =>
      (settings.approved?.repositories ?? []).map(sandboxSetupRepositoryKey),
    ),
  );
  const rows = new Map<string, RepositoryRow>();
  const place = (
    repositories: readonly SandboxSetupRepository[],
    state: RepositoryRow["state"],
    failedBuild: SandboxSetupBuild | undefined,
  ) => {
    for (const repository of repositories) {
      const key = sandboxSetupRepositoryKey(repository);
      const removable = approvedKeys.has(key);
      rows.set(key, { repository, state, failedBuild, removable });
    }
  };
  // A later state replaces an earlier one, on any platform.
  for (const { settings } of platforms)
    place(
      settings.waitingRepositories ??
        settings.waiting.flatMap(({ repositories }) => repositories),
      "Waiting",
      undefined,
    );
  for (const { approved } of versions) place(approved, null, undefined);
  for (const { removed } of versions) place(removed, "Removing", undefined);
  for (const { added } of versions) place(added, "Adding", undefined);
  // Reversed, so the first platform that failed is the one a row opens.
  for (const { platform, approved, removed } of versions.toReversed())
    if (approvedSetupFailed(platform))
      place(
        [...approved, ...removed],
        "Build failed",
        approvedSetupBuild(platform),
      );
  return [...rows.entries()].sort(([a], [b]) => a.localeCompare(b));
}

function repositoriesWithout(
  repositories: readonly SandboxSetupRepository[],
  others: readonly SandboxSetupRepository[],
): readonly SandboxSetupRepository[] {
  const keys = new Set(others.map(sandboxSetupRepositoryKey));
  return repositories.filter(
    (repository) => !keys.has(sandboxSetupRepositoryKey(repository)),
  );
}

export function SandboxSetupRepositories(props: {
  readonly environmentId: string;
  readonly setup: SandboxSetupTab;
  readonly fix: SandboxSetupFix;
  readonly onOpenLog: (buildId: string) => void;
}) {
  const { environmentId } = props;
  const { platforms, repositories: edit } = props.setup;
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const canEdit = platforms.some(({ settings }) => settings.canEdit);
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
            addButtonRef={addButtonRef}
          />
        ) : null}
      </div>
      {rows.length === 0 ? null : (
        <p className="text-ui-sm text-muted-foreground">
          New sandboxes come with the tools these need.
        </p>
      )}
      {rows.length === 0 ? null : (
        <SandboxSetupRowList>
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
                {row.state === null ? null : (
                  <>
                    <SandboxSetupDot
                      tone={repositoryTones[row.state]}
                      label={null}
                    />
                    {row.state}
                  </>
                )}
              </span>
              {canEdit ? (
                <RepositoryActions
                  row={row}
                  edit={edit}
                  removeDisabled={
                    edit.blocked !== null || edit.pendingKey !== null
                  }
                  fix={props.fix}
                  onOpenLog={props.onOpenLog}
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
          addButtonRef={addButtonRef}
        />
      ) : null}
    </section>
  );
}

function RemoveRepositoryDialog(props: {
  readonly edit: SandboxSetupRepositoriesEdit;
  readonly repository: SandboxSetupRepository;
  readonly opener: HTMLElement | null;
  readonly addButtonRef: RefObject<HTMLButtonElement | null>;
}) {
  const { edit, repository, opener } = props;
  return (
    <ConfirmDestructiveDialog
      open
      onOpenChange={(open) => {
        if (!open) edit.show(null);
      }}
      returnFocusTo={opener}
      onCloseAutoFocus={(event) => {
        // The row of a repository being removed has no menu to go back to.
        const add = props.addButtonRef.current;
        const kept = edit.pendingKey === null && opener?.isConnected === true;
        if (kept || add === null) return;
        event.preventDefault();
        add.focus();
      }}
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
  readonly row: RepositoryRow;
  readonly edit: SandboxSetupRepositoriesEdit;
  readonly removeDisabled: boolean;
  readonly fix: SandboxSetupFix;
  readonly onOpenLog: (buildId: string) => void;
}

function RepositoryActions(props: RepositoryActionsProps) {
  const { state, failedBuild, removable } = props.row;
  const empty = failedBuild === undefined && !removable;
  if (empty || state === "Removing") return null;
  return <RepositoryMenu {...props} />;
}

function RepositoryMenu(props: RepositoryActionsProps) {
  const { edit } = props;
  const { fixFor, pendingBuildId } = props.fix;
  const { repository, failedBuild, removable } = props.row;
  const trigger = useRef<HTMLButtonElement>(null);
  const onFix =
    failedBuild?.failureKind === "script" ? fixFor(failedBuild) : null;
  const working =
    (failedBuild !== undefined && pendingBuildId === failedBuild.buildId) ||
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
        {failedBuild === undefined ? null : (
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
            <DropdownMenuItem
              onSelect={() => props.onOpenLog(failedBuild.buildId)}
            >
              <FileText aria-hidden />
              Open log
            </DropdownMenuItem>
            {removable ? <DropdownMenuSeparator /> : null}
          </>
        )}
        {removable ? (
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
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
