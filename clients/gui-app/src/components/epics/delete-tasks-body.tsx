import { useId, type ReactNode } from "react";
import { AlertTriangle, ChevronRight, Pin, Users } from "lucide-react";
import type {
  DeleteTaskKind,
  DeleteTasksSummaryLine,
} from "@/components/epics/delete-tasks-summary";
import {
  groupDeleteWorktrees,
  type DeleteWorktreeGroup,
} from "@/components/epics/delete-worktree-groups";
import type { DeleteTasksDescription } from "@/components/epics/use-delete-tasks-summary";
import { FactoryBadge } from "@/components/task-bots/factory-badge";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import type { TaskDeleteWorktreeCandidate } from "@/hooks/epic/use-task-delete-worktree-candidates-query";
import { cn } from "@/lib/utils";

export interface DeleteWorktreeChoices {
  /**
   * Worktrees only the tasks being deleted use. Empty when there are none or
   * they couldn't be read: the offer is an extra and never holds up a delete.
   */
  readonly candidates: ReadonlyArray<TaskDeleteWorktreeCandidate>;
  readonly isChecking: boolean;
  readonly isPathChecked: (worktreePath: string) => boolean;
  readonly onCheckPaths: (
    worktreePaths: ReadonlyArray<string>,
    checked: boolean,
  ) => void;
}

/**
 * What a delete loses and which worktrees go with it, without a frame: the
 * desktop puts it in a dialog and the phone in a sheet, and either one gives it
 * the room to scroll.
 */
export function DeleteTasksBody(props: {
  readonly summary: DeleteTasksDescription;
  readonly worktrees: DeleteWorktreeChoices;
}): ReactNode {
  const { summary, worktrees } = props;
  return (
    <>
      {summary.lines.length > 0 ? (
        <ul
          className="flex min-w-0 flex-col gap-2 px-5 pb-4 text-ui-sm"
          data-testid="delete-tasks-lines"
        >
          {summary.lines.map((line) => (
            <li key={line.key} className="flex min-w-0 items-start gap-2">
              <LineIcon kinds={line.kinds} />
              {line.isTotal ? (
                <TotalLine line={line} />
              ) : (
                <LineWords line={line} />
              )}
            </li>
          ))}
        </ul>
      ) : null}
      {worktrees.candidates.length > 0 ? (
        <WorktreeCleanup
          description={summary.worktreesDescription}
          worktrees={worktrees}
        />
      ) : null}
    </>
  );
}

function LineIcon(props: {
  readonly kinds: readonly DeleteTaskKind[];
}): ReactNode {
  const { kinds } = props;
  let icon: ReactNode = <Pin className="size-4" />;
  if (kinds.includes("factory")) {
    icon = <FactoryBadge color={null} className={undefined} />;
  } else if (kinds.includes("shared")) {
    icon = <Users className="size-4" />;
  } else if (kinds.includes("working")) {
    icon = (
      <AgentSpinningDots
        variant="dots"
        className={undefined}
        testId={undefined}
        tone="muted"
      />
    );
  }
  return (
    <span
      className="flex size-5 shrink-0 items-center justify-center text-muted-foreground"
      aria-hidden
    >
      {icon}
    </span>
  );
}

function LineWords(props: {
  readonly line: DeleteTasksSummaryLine;
}): ReactNode {
  return (
    <span className="min-w-0 flex-1 wrap-anywhere">
      <span className="font-medium">{props.line.lead}</span>
      {props.line.rest === "" ? null : ` ${props.line.rest}`}
    </span>
  );
}

function TotalLine(props: {
  readonly line: DeleteTasksSummaryLine;
}): ReactNode {
  return (
    <Collapsible className="min-w-0 flex-1">
      <CollapsibleTrigger className="group flex w-full items-start text-left">
        <LineWords line={props.line} />
        <DisclosureChevron />
      </CollapsibleTrigger>
      <CollapsibleContent className="pt-1">
        <ul className="flex max-h-32 flex-col gap-1 overflow-y-auto overscroll-contain text-ui-xs text-muted-foreground">
          {props.line.tasks.map((task) => (
            <li key={task.id} className="wrap-anywhere">
              {task.title}
            </li>
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
}

function DisclosureChevron(): ReactNode {
  return (
    <ChevronRight
      className="mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-90"
      aria-hidden
    />
  );
}

function WorktreeCleanup(props: {
  readonly description: string;
  readonly worktrees: DeleteWorktreeChoices;
}): ReactNode {
  const { worktrees } = props;
  const headingId = useId();
  const descriptionId = useId();
  const groups = groupDeleteWorktrees(worktrees.candidates);
  return (
    <section
      className="min-w-0 border-t border-border/60 bg-foreground/2 px-5 py-4"
      aria-labelledby={headingId}
      aria-describedby={descriptionId}
      data-testid="delete-tasks-worktree-cleanup"
    >
      <h3 id={headingId} className="text-ui-sm font-medium text-foreground">
        Remove local worktrees too?
      </h3>
      <p id={descriptionId} className="text-ui-xs text-muted-foreground">
        {props.description}
      </p>
      <div className="mt-2 -mx-2.5 flex min-w-0 flex-col gap-1">
        {groups === null ? (
          <WorktreeRows
            candidates={worktrees.candidates}
            worktrees={worktrees}
            className={undefined}
          />
        ) : (
          groups.map((group) => (
            <WorktreeGroup
              key={group.kind}
              group={group}
              worktrees={worktrees}
            />
          ))
        )}
      </div>
    </section>
  );
}

function WorktreeGroup(props: {
  readonly group: DeleteWorktreeGroup;
  readonly worktrees: DeleteWorktreeChoices;
}): ReactNode {
  const { group, worktrees } = props;
  const paths = group.candidates.map((candidate) => candidate.worktreePath);
  const checkedCount = paths.filter(worktrees.isPathChecked).length;
  const all = checkedCount === paths.length;
  return (
    <Collapsible className="min-w-0">
      <div className="flex min-w-0 items-center gap-3 px-2.5 py-1.5">
        <Checkbox
          checked={all || (checkedCount > 0 ? "indeterminate" : false)}
          onCheckedChange={(value) =>
            worktrees.onCheckPaths(paths, value === true)
          }
          aria-label={`Remove ${group.label}`}
          data-testid="delete-tasks-worktree-group-checkbox"
        />
        <CollapsibleTrigger className="group flex min-w-0 flex-1 items-center text-left text-ui-sm">
          <span className="min-w-0 flex-1 wrap-anywhere">{group.label}</span>
          <DisclosureChevron />
        </CollapsibleTrigger>
      </div>
      <CollapsibleContent className="pl-7">
        <WorktreeRows
          candidates={group.candidates}
          worktrees={worktrees}
          className="max-h-64 overflow-y-auto overscroll-contain"
        />
      </CollapsibleContent>
    </Collapsible>
  );
}

function WorktreeRows(props: {
  readonly candidates: readonly TaskDeleteWorktreeCandidate[];
  readonly worktrees: DeleteWorktreeChoices;
  readonly className: string | undefined;
}): ReactNode {
  return (
    <ul className={cn("flex min-w-0 flex-col gap-1", props.className)}>
      {props.candidates.map((candidate) => (
        <WorktreeCleanupRow
          key={candidate.worktreePath}
          candidate={candidate}
          checked={props.worktrees.isPathChecked(candidate.worktreePath)}
          onToggle={(worktreePath, checked) =>
            props.worktrees.onCheckPaths([worktreePath], checked)
          }
        />
      ))}
    </ul>
  );
}

function WorktreeCleanupRow(props: {
  readonly candidate: TaskDeleteWorktreeCandidate;
  readonly checked: boolean;
  readonly onToggle: (worktreePath: string, checked: boolean) => void;
}) {
  const { candidate, checked, onToggle } = props;
  const branch = candidate.branch ?? "detached HEAD";
  // Per-row loss/uncertainty hint. Dirty rows name the concrete uncommitted
  // loss; clean rows with local-only commits name that concrete loss; clean rows
  // whose branch status could not be probed carry a neutral "unverified" note
  // (never "safe" / "loss-free"). A clean, proven row is quiet.
  const status = candidate.branchStatus;
  let hint: ReactNode = null;
  if (candidate.uncommittedCount > 0) {
    hint = (
      <span className="mt-0.5 flex items-center gap-1 text-ui-xs text-warning-foreground">
        <AlertTriangle className="size-3 shrink-0" aria-hidden />
        {candidate.uncommittedCount} uncommitted change
        {candidate.uncommittedCount === 1 ? "" : "s"} will be lost
      </span>
    );
  } else if (candidate.branch === null) {
    // Detached HEAD has no branch ref, so removal can orphan its commits -
    // surface this before any branchStatus hint, which a detached row can
    // still carry (e.g. probed against the workspace's default branch).
    hint = (
      <span className="mt-0.5 flex items-center gap-1 text-ui-xs text-warning-foreground">
        <AlertTriangle className="size-3 shrink-0" aria-hidden />
        Detached HEAD — commits could be orphaned by removal
      </span>
    );
  } else if (
    status !== null &&
    status.ahead !== null &&
    status.ahead > 0 &&
    !status.mergedIntoDefault
  ) {
    hint = (
      <span className="mt-0.5 flex items-center gap-1 text-ui-xs text-warning-foreground">
        <AlertTriangle className="size-3 shrink-0" aria-hidden />
        {status.ahead} commit{status.ahead === 1 ? "" : "s"} not on the default
        branch
      </span>
    );
  } else if (
    status !== null &&
    status.ahead === null &&
    !status.mergedIntoDefault
  ) {
    // Never-pushed and not contained in the default branch: local-only commits
    // exist but the count is unknown (no upstream). The branch ref survives
    // removal, so this names the state without claiming unrecoverable loss.
    hint = (
      <span className="mt-0.5 flex items-center gap-1 text-ui-xs text-warning-foreground">
        <AlertTriangle className="size-3 shrink-0" aria-hidden />
        Local-only commits not on the default branch — never pushed
      </span>
    );
  } else if (status === null) {
    hint = (
      <span className="mt-0.5 block text-ui-xs text-muted-foreground">
        Branch status unverified — unpushed work not proven
      </span>
    );
  }
  return (
    <li className="min-w-0">
      <label className="flex min-w-0 cursor-pointer items-start gap-3 rounded-md px-2.5 py-2 transition-colors hover:bg-accent/40">
        <Checkbox
          checked={checked}
          onCheckedChange={(value) =>
            onToggle(candidate.worktreePath, value === true)
          }
          className="mt-0.5"
          aria-label={`Remove worktree ${branch}`}
          data-testid="delete-tasks-worktree-checkbox"
        />
        <span className="min-w-0 flex-1 overflow-hidden">
          <span className="flex min-w-0 flex-col gap-0.5 text-ui-sm text-foreground sm:flex-row sm:flex-wrap sm:items-baseline sm:gap-x-2">
            <span className="font-medium wrap-anywhere">{branch}</span>
            <span className="text-ui-xs text-muted-foreground wrap-anywhere">
              {candidate.repoLabel}
            </span>
          </span>
          <TooltipWrapper
            label={candidate.worktreePath}
            side="top"
            sideOffset={undefined}
            align={undefined}
          >
            <span className="mt-1 block max-w-full truncate font-mono text-ui-xs text-muted-foreground">
              {candidate.worktreePath}
            </span>
          </TooltipWrapper>
          {hint}
        </span>
      </label>
    </li>
  );
}
