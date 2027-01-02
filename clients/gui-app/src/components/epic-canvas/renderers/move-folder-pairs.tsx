import { useId, useRef, useState, type ReactNode } from "react";
import {
  ArrowRight,
  ChevronDown,
  CircleMinus,
  Folder,
  FolderPlus,
  GitBranch,
  History,
} from "lucide-react";
import type {
  WorktreeFolderIntent,
  WorktreeBranch,
} from "@traycer/protocol/host/worktree-schemas";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { FolderLocationControl } from "@/components/home/host-workspace-selector/folder-location-control";
import { FolderBranchControl } from "@/components/home/host-workspace-selector/folder-branch-control";
import { WorkspaceModeIcon } from "@/components/home/host-workspace-selector/workspace-mode-icon";
import {
  FOLDER_CONTROL_TRIGGER_CLASS,
  type WorkspaceRunItem,
} from "@/components/home/host-workspace-selector/workspace-run-item";
import { WorktreeBranchPicker } from "@/components/home/worktree/worktree-branch-picker";
import { useWorkspaceFolderActionsForClient } from "@/hooks/workspace/use-workspace-folder-actions";
import { useWorkspaceListRecentWorkspaces } from "@/hooks/workspace/use-workspace-list-recent-workspaces-query";
import {
  accountWriteLifetimeCurrent,
  captureAccountWriteLifetime,
} from "@/lib/persist/preference-storage";
import { workspaceFolderName } from "@/lib/worktree/workspace-folder-name";
import { cn } from "@/lib/utils";
import {
  branchIntent,
  checkedOutBranch,
  type Folder as MoveFolder,
  type MovePair,
  type Summary,
  type SourceFolder,
} from "./move-folder-model";
import type { MoveWorkspace } from "./use-move-workspace";

const ICON = "size-3.5 shrink-0 text-muted-foreground";
const CELL =
  "flex min-w-0 flex-col justify-center gap-0.5 rounded-md border p-1.5";
const CONTROLS =
  "grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] items-center gap-1 text-ui-sm";
const NO_COUNTS = new Map<string, number>();

export function MovePairLayout(props: {
  left: ReactNode;
  right: ReactNode;
  header?: boolean;
}) {
  return (
    <div
      className={cn(
        "grid min-w-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1.12fr)] gap-2 @max-[34rem]:grid-cols-1 @max-[34rem]:pb-2",
        props.header ? "items-end" : "items-stretch",
      )}
    >
      {props.left ?? <span className="@max-[34rem]:hidden" />}
      <div
        aria-hidden
        className={cn(
          "flex w-5 items-center justify-center justify-self-center text-muted-foreground @max-[34rem]:rotate-90",
          props.header && "h-9 @max-[34rem]:h-auto",
          props.left === null && "@max-[34rem]:hidden",
        )}
      >
        {props.left === null ? null : <ArrowRight className="size-3.5" />}
      </div>
      {props.right}
    </div>
  );
}

function FolderName(props: { path: string }) {
  return (
    <>
      <Folder className={ICON} aria-hidden />
      <span className="max-w-[48%] truncate font-medium">
        {workspaceFolderName(props.path)}
      </span>
      <TooltipWrapper
        label={props.path}
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        <span className="min-w-0 flex-1 truncate text-left text-ui-xs text-muted-foreground">
          {props.path}
        </span>
      </TooltipWrapper>
    </>
  );
}

function FromFolder({ source }: { source: SourceFolder }) {
  return (
    <div className={cn(CELL, "bg-foreground/5")}>
      <div className="flex min-h-7 items-center gap-1.5 px-1.5">
        <FolderName path={source.workspacePath} />
      </div>
      <div className={cn(CONTROLS, "text-muted-foreground")}>
        <span className="flex items-center gap-1.5 px-1.5 py-1">
          <WorkspaceModeIcon mode={source.mode} />
          {source.mode === "local" ? "Local" : "Worktree"}
        </span>
        {source.branch === null ? null : (
          <span className="flex min-w-0 items-center gap-1.5 px-1.5 py-1">
            <GitBranch className={ICON} aria-hidden />
            <TooltipWrapper
              label={source.branch}
              side="top"
              sideOffset={undefined}
              align={undefined}
            >
              <span className="truncate">{source.branch}</span>
            </TooltipWrapper>
          </span>
        )}
      </div>
    </div>
  );
}

interface EditableFolderProps {
  readonly summary: Summary;
  readonly intent: WorktreeFolderIntent;
  readonly branches: readonly WorktreeBranch[];
  readonly boundary: HTMLElement | null;
  readonly emit: (intent: WorktreeFolderIntent) => void;
}

function EditableFolder(props: EditableFolderProps) {
  const { summary, intent, branches, boundary, emit } = props;
  const controls = useRef<HTMLDivElement>(null);
  const openBranchAfterMenu = useRef(false);
  const [choosingBranch, setChoosingBranch] = useState(false);
  const { workspacePath, repoIdentifier, isPrimary } = intent;
  const branchLabel =
    intent.kind === "worktree"
      ? intent.branch.name
      : (checkedOutBranch(
          summary,
          intent.kind === "import" ? intent.worktreePath : null,
        ) ?? (summary.isGitRepo ? "Detached HEAD" : "Local"));
  const mode = intent.kind === "local" ? "local" : "worktree";
  const item: WorkspaceRunItem = {
    key: workspacePath,
    displayPath: workspacePath,
    displayName: workspaceFolderName(workspacePath),
    unresolved: false,
    metadataPending: false,
    missing: false,
    isGitRepo: summary.isGitRepo,
    mode,
    branchLabel,
    summary,
    currentIntent: intent,
    defaultNewBranchName: "",
    branchPrefixWarning: null,
    repoIdentifier,
    isPrimary,
    canChangePrimary: false,
    makePrimaryDisabled: true,
    makePrimaryDisabledReason: null,
    hostClient: null,
    modeDisabled: false,
    modeDisabledReason: null,
    removeDisabled: false,
    removeDisabledReason: null,
    removePending: false,
    onEmit: emit,
    onLocate: null,
    onMakePrimary: () => undefined,
    onRemove: null,
    onSelectMode: (next) => {
      if (next === intent.kind) return;
      if (next === "local") {
        emit({ kind: "local", workspacePath, repoIdentifier, isPrimary });
        return;
      }
      openBranchAfterMenu.current = true;
    },
  };
  const location = (
    <FolderLocationControl
      item={item}
      boundaryEl={boundary}
      readOnly={false}
      uncommittedByPath={NO_COUNTS}
      onCloseAutoFocus={(event) => {
        if (!openBranchAfterMenu.current) return;
        openBranchAfterMenu.current = false;
        event.preventDefault();
        setChoosingBranch(true);
      }}
    />
  );
  if (!summary.isGitRepo) return <div className={CONTROLS}>{location}</div>;
  return (
    <div className={CONTROLS} ref={controls}>
      {location}
      {intent.kind !== "worktree" && !choosingBranch ? (
        <FolderBranchControl
          item={item}
          boundaryEl={boundary}
          readOnly={false}
        />
      ) : (
        <WorktreeBranchPicker
          trigger={
            <button
              type="button"
              aria-label="Choose worktree branch"
              className={FOLDER_CONTROL_TRIGGER_CLASS}
            >
              <GitBranch className={ICON} aria-hidden />
              <TooltipWrapper
                label={branchLabel}
                side="top"
                sideOffset={undefined}
                align={undefined}
              >
                <span className="min-w-0 flex-1 truncate text-left">
                  {branchLabel}
                </span>
              </TooltipWrapper>
              <ChevronDown className={ICON} aria-hidden />
            </button>
          }
          rows={branches.map((b) => ({
            id: b.name,
            value: b.name,
            primaryLabel: b.name,
            secondaryLabel: null,
            secondaryTitle: null,
            badges: b.isRemoteOnly ? ["Remote"] : [],
            selected:
              intent.kind === "worktree" && intent.branch.type === "new"
                ? intent.branch.source === b.name
                : branchLabel === b.name,
            disabled: false,
            disabledReason: null,
            testId: null,
            searchBranch: b.name,
            searchPathTail: "",
            searchPathBasename: "",
            searchFullPath: "",
          }))}
          pinnedRows={[]}
          actions={[]}
          searchPlaceholder="Search branches"
          listboxLabel="Worktree branch"
          emptyLabel="No branches available"
          align="start"
          side="bottom"
          defaultOpen={choosingBranch}
          onDismiss={() => {
            if (!choosingBranch) return;
            setChoosingBranch(false);
            // The temporary branch trigger unmounts on dismissal. Restore the
            // menu button that opened it instead of leaving focus on the page.
            controls.current
              ?.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')
              ?.focus({ preventScroll: true });
          }}
          contentClassName={undefined}
          portalContainer={boundary}
          onSelectRow={(row) => {
            setChoosingBranch(false);
            const b = branches.find((branch) => branch.name === row.value);
            if (b !== undefined) emit(branchIntent(summary, b));
          }}
        />
      )}
    </div>
  );
}

interface MoveFolderProps {
  readonly workspace: MoveWorkspace;
  readonly pairs: readonly MovePair[];
  readonly hostId: string;
  readonly name: string;
  readonly boundary: HTMLElement | null;
}

export function MoveFolderPairs(props: MoveFolderProps) {
  const { workspace, pairs, hostId, name, boundary } = props;
  const { target, update } = workspace;
  const actions = useWorkspaceFolderActionsForClient(target);
  const recents = useWorkspaceListRecentWorkspaces({
    client: target,
    enabled: true,
  });
  const paths = new Set(
    pairs.flatMap(({ row }) =>
      row.folder === null ? [] : [row.folder.workspacePath],
    ),
  );
  const recent = (recents.data?.recentWorkspaces ?? []).filter(
    (r) => !paths.has(r.path),
  );
  function locate(key: string | null, path: string | null) {
    return workspace.prepare(async () => {
      const lifetime = captureAccountWriteLifetime();
      const result =
        path === null
          ? await actions.pickAndPrepareFolders(true)
          : await actions.prepareFoldersMutation
              .mutateAsync({
                operation: "prepare",
                folderPaths: [path],
                path: null,
                bumpRecency: true,
              })
              .catch(() => null);
      if (
        result === null ||
        !accountWriteLifetimeCurrent(lifetime) ||
        target?.getActiveHostId() !== hostId ||
        ("hostId" in result && result.hostId !== hostId)
      )
        return null;
      const next = new Map<string, { folder: MoveFolder; choice: null }>();
      const selected = new Set(paths);
      const current = pairs.find((pair) => pair.row.key === key);
      if (current?.intent === null && current.row.folder !== null)
        selected.delete(current.row.folder.workspacePath);
      for (const folder of result.folders) {
        if (selected.has(folder.workspacePath)) continue;
        selected.add(folder.workspacePath);
        const id =
          key !== null && next.size === 0
            ? key
            : "added:" + crypto.randomUUID();
        next.set(id, { folder, choice: null });
      }
      return next;
    });
  }
  return (
    <>
      {pairs.map(({ row, intent, summary, branches }) => {
        const path = row.folder?.workspacePath;
        const pick = () => void locate(row.key, null);
        const remove =
          path === undefined ? null : (
            <button
              type="button"
              aria-label={"Move without " + workspaceFolderName(path)}
              className="inline-flex size-6 shrink-0 items-center justify-center rounded-md hover:bg-foreground/5"
              onClick={() => update(new Map([[row.key, null]]))}
            >
              <CircleMinus className={ICON} aria-hidden />
            </button>
          );
        const right =
          intent === null || summary === null || path === undefined ? (
            <div className={cn(CELL, "items-start gap-1 border-dashed px-3")}>
              {path === undefined ? null : (
                <div className="flex w-full min-w-0 items-center gap-1.5">
                  <FolderName path={path} />
                  {remove}
                </div>
              )}
              <span className="text-ui-sm text-muted-foreground">
                {row.removed
                  ? "Move without this folder"
                  : "Not available on " + name}
              </span>
              <Button type="button" size="sm" variant="outline" onClick={pick}>
                Locate on this host…
              </Button>
            </div>
          ) : (
            <div className={CELL}>
              <div className="flex min-h-7 min-w-0 items-center gap-1.5">
                <button
                  type="button"
                  className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 py-1 hover:bg-foreground/5"
                  onClick={pick}
                >
                  <FolderName path={path} />
                  <ChevronDown className={ICON} aria-hidden />
                </button>
                {remove}
              </div>
              <EditableFolder
                key={path}
                summary={summary}
                intent={intent}
                boundary={boundary}
                branches={branches}
                emit={(choice) =>
                  update(new Map([[row.key, { folder: choice, choice }]]))
                }
              />
            </div>
          );
        return (
          <MovePairLayout
            key={row.key}
            left={
              row.source === null ? null : <FromFolder source={row.source} />
            }
            right={right}
          />
        );
      })}
      <MovePairLayout
        left={null}
        right={
          <div className="flex min-w-0 gap-1.5">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => void locate(null, null)}
            >
              <FolderPlus aria-hidden />
              Add folder
            </Button>
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={recent.length === 0}
                >
                  <History aria-hidden />
                  Recent
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                container={boundary ?? undefined}
              >
                {recent.map((r) => (
                  <DropdownMenuItem
                    key={r.path}
                    onSelect={() => void locate(null, r.path)}
                  >
                    {r.path}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        }
      />
    </>
  );
}
export function ChatMoveFolders({
  name,
  sourceName,
  target,
  workspace,
  boundary,
}: {
  name: string;
  sourceName: string | undefined;
  target: { hostId: string; name: string };
  workspace: MoveWorkspace;
  boundary: HTMLElement | null;
}) {
  const description = useId();
  const [open, setOpen] = useState(false);
  const pairs = workspace.pairs ?? [];
  const first = pairs.at(0);
  const intent = first?.intent;
  const branch = folderBranch(first);
  return (
    <div className="py-1 wrap-anywhere">
      <div className="flex items-center gap-2.5 px-2.5">
        <div className="grid min-w-0 flex-1 items-center gap-1 @min-[34rem]:grid-cols-[36%_1fr]">
          <span className="font-medium">{name}</span>
          <span
            id={description}
            className="flex min-w-0 flex-wrap items-center gap-1.5 text-ui-xs text-muted-foreground"
          >
            {sourceName ? (
              <span className="sr-only">From {sourceName}. </span>
            ) : null}
            <Folder className={ICON} />
            {pairs.length > 1
              ? pairs.length + " folders"
              : (intent?.workspacePath ?? "No folder")}
            {pairs.length === 1 && intent ? (
              <>
                <span>·</span>
                {intent.kind === "local" ? "Local" : "Worktree"}
                {branch ? (
                  <>
                    <GitBranch className={ICON} />
                    {branch}
                  </>
                ) : null}
              </>
            ) : null}
          </span>
        </div>
        <Button
          size="sm"
          variant="ghost"
          aria-expanded={open}
          aria-describedby={description}
          aria-label={
            (open ? "Done changing folders for " : "Change folders for ") + name
          }
          onClick={() => setOpen(!open)}
        >
          {open ? "Done" : "Change"}
        </Button>
      </div>
      {pairs.some((pair) => !pair.intent) ? (
        <p className="px-2.5 text-ui-xs">
          Folders without a match won’t be used.
        </p>
      ) : null}
      {open ? (
        <fieldset
          aria-label={"Folders for " + name}
          disabled={workspace.preparing}
          className="min-w-0 p-2"
        >
          <MoveFolderPairs
            workspace={workspace}
            pairs={pairs}
            hostId={target.hostId}
            name={target.name}
            boundary={boundary}
          />
        </fieldset>
      ) : null}
    </div>
  );
}

function folderBranch(first: MovePair | undefined) {
  if (!first?.summary) return null;
  const { intent, summary } = first;
  if (intent?.kind === "worktree") return intent.branch.name;
  return checkedOutBranch(
    summary,
    intent?.kind === "import" ? intent.worktreePath : null,
  );
}
