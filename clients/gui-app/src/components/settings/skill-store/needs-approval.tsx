import { Fragment, useState, type ReactNode } from "react";
import { Bot, Sparkles, XIcon } from "lucide-react";
import { UnreadCountBadge } from "@/components/notifications/unread-count-badge";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useSkillAgentReview } from "@/hooks/skill-store/use-skill-agent-review";
import {
  useSkillBulkSettle,
  useSkillBulkSettlePending,
  type SkillBulkSettleInput,
} from "@/hooks/skill-store/use-skill-store-writes";
import { useCompactRelativeTime } from "@/lib/relative-time";
import {
  skillName,
  type SkillInUse,
  type SkillPlace,
  type WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import {
  NO_PERSONAL_COMPUTER_FOR_AGENT_REVIEW,
  authorIsAgent,
  authorName,
  competingChangePhrase,
  formatNaturalList,
  possessive,
  reviewAllWaitingPrompt,
  reviewSelectedWaitingPrompt,
  sourceUpdateName,
  waitingRowKindLabel,
  waitingSkillSummary,
} from "@/lib/skill-store/skill-store-words";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import { cn } from "@/lib/utils";
import { InfoTip } from "./info-tip";
import { CUSTOMIZED_MARK } from "./skill-dialog-words";
import type { WaitingRow } from "./skill-list-model";
import { SkillPlaceChip } from "./skill-place-chip";
import { unavailableAria } from "./unavailable-aria";

type BulkConfirmKind = "accept" | "decline";

interface PartitionedRows {
  readonly competing: readonly WaitingRow[];
  readonly customizedUpdates: readonly WaitingRow[];
  readonly straightforward: readonly WaitingRow[];
  readonly unambiguous: readonly WaitingRow[];
}

function partitionWaitingRows(rows: readonly WaitingRow[]): PartitionedRows {
  const competing: WaitingRow[] = [];
  const customizedUpdates: WaitingRow[] = [];
  const straightforward: WaitingRow[] = [];
  const unambiguous: WaitingRow[] = [];
  for (const row of rows) {
    if (row.changes.length > 1) {
      competing.push(row);
      continue;
    }
    unambiguous.push(row);
    if (row.customized && sourceUpdateName(row.changes[0]) !== null) {
      customizedUpdates.push(row);
    } else {
      straightforward.push(row);
    }
  }
  return { competing, customizedUpdates, straightforward, unambiguous };
}

function nonEmptyPlaces(
  places: readonly SkillPlace[],
): SkillInUse["places"] | null {
  const [first, ...rest] = places;
  return first === undefined ? null : [first, ...rest];
}

/**
 * The Needs approval panel at the top of the Skills tab: one row per skill
 * with waiting changes, fixed-height Variation A action header, single-dialog
 * bulk confirmation for risky/competing cases, and folderless "Review with an
 * agent" launch.
 */
export function NeedsApproval(props: {
  readonly environment: SkillsPickEnvironment;
  readonly rows: readonly WaitingRow[];
  readonly reviewer: boolean;
  readonly onOpenReview: (row: WaitingRow) => void;
}): ReactNode {
  const { environment, rows } = props;
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [confirmKind, setConfirmKind] = useState<BulkConfirmKind | null>(null);
  const [trackedEnv, setTrackedEnv] = useState(environment.environmentId);
  if (trackedEnv !== environment.environmentId) {
    setTrackedEnv(environment.environmentId);
    setSelectedIds(new Set());
    setConfirmKind(null);
  }
  const bulkSettle = useSkillBulkSettle(environment.environmentId);
  const bulkPendingElsewhere = useSkillBulkSettlePending(
    environment.environmentId,
  );
  const bulkBusy = bulkSettle.isPending || bulkPendingElsewhere;
  const agentReview = useSkillAgentReview();

  if (rows.length === 0) return null;

  const selectableRows = rows.filter((row) => row.skill.reviewer);
  const isAdmin = props.reviewer && selectableRows.length > 0;
  const selectedRows = isAdmin
    ? selectableRows.filter((row) => selectedIds.has(row.skill.skillId))
    : [];
  const selectedCount = selectedRows.length;
  const hasSelection = selectedCount > 0;
  const allSelected =
    selectableRows.length > 0 && selectedCount === selectableRows.length;
  const headerChecked: boolean | "indeterminate" = allSelected
    ? true
    : hasSelection
      ? "indeterminate"
      : false;

  const activeConfirmKind = hasSelection ? confirmKind : null;

  const toggleRow = (skillId: string): void => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(skillId)) next.delete(skillId);
      else next.add(skillId);
      return next;
    });
  };

  const handleHeaderCheckbox = (): void => {
    if (hasSelection) {
      setSelectedIds(new Set());
      setConfirmKind(null);
      return;
    }
    setSelectedIds(new Set(selectableRows.map((row) => row.skill.skillId)));
  };

  const runBulk = (input: SkillBulkSettleInput): void => {
    bulkSettle.mutate(input, {
      onSuccess: (result) => {
        if (result.settled.length > 0 || result.stale > 0) {
          setSelectedIds(new Set());
          setConfirmKind(null);
        }
      },
    });
  };

  const handleAcceptClick = (): void => {
    if (!hasSelection || bulkBusy) return;
    const parts = partitionWaitingRows(selectedRows);
    if (selectedRows.length === 1 && parts.competing.length === 1) {
      props.onOpenReview(parts.competing[0]);
      return;
    }
    if (parts.competing.length === 0 && parts.customizedUpdates.length === 0) {
      runBulk({
        choice: "accept",
        targets: selectedRows.map((row) => ({
          skill: row.skill,
          change: row.changes[0],
        })),
      });
      return;
    }
    setConfirmKind("accept");
  };

  const handleDeclineClick = (): void => {
    if (!hasSelection || bulkBusy) return;
    const parts = partitionWaitingRows(selectedRows);
    if (parts.competing.length === 0) {
      runBulk({
        choice: "decline",
        skills: selectedRows.map((row) => row.skill),
      });
      return;
    }
    setConfirmKind("decline");
  };

  const handleAgentReview = (targets: readonly WaitingRow[]): void => {
    if (bulkBusy || !agentReview.available) return;
    const prompt =
      targets.length === 0
        ? reviewAllWaitingPrompt(environment.name)
        : reviewSelectedWaitingPrompt(environment.name, targets);
    if (agentReview.launch(prompt)) {
      setConfirmKind(null);
    }
  };

  const pendingChoice = bulkSettle.isPending
    ? bulkSettle.variables.choice
    : null;
  const noComputerReason =
    !bulkBusy && !agentReview.available
      ? NO_PERSONAL_COMPUTER_FOR_AGENT_REVIEW
      : null;

  return (
    <section
      aria-label="Needs approval"
      className="@container/approval flex min-w-0 flex-col overflow-hidden rounded-lg border border-border/60 bg-foreground/3"
    >
      <div className="flex h-12 shrink-0 items-center gap-2 px-3">
        {isAdmin ? (
          <>
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <TooltipWrapper
                label={hasSelection ? "Clear selection" : null}
                side="top"
                sideOffset={undefined}
                align="start"
              >
                <Checkbox
                  checked={headerChecked}
                  disabled={bulkBusy}
                  aria-label={
                    hasSelection
                      ? "Clear selection"
                      : "Select all waiting changes"
                  }
                  onCheckedChange={handleHeaderCheckbox}
                />
              </TooltipWrapper>
              {hasSelection ? (
                <span className="truncate text-ui-sm font-semibold tabular-nums">
                  {selectedCount} selected
                </span>
              ) : (
                <>
                  <span className="truncate text-ui-sm font-semibold">
                    Needs approval
                  </span>
                  <UnreadCountBadge
                    count={rows.length}
                    size="sm"
                    testId="skills-needs-approval-count"
                    corner={null}
                    noun="waiting"
                  />
                </>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!hasSelection || bulkBusy}
                onClick={handleDeclineClick}
              >
                {pendingChoice === "decline" ? <MutedAgentSpinner /> : null}
                Decline
              </Button>
              <Button
                type="button"
                variant={hasSelection ? "default" : "outline"}
                size="sm"
                disabled={!hasSelection || bulkBusy}
                onClick={handleAcceptClick}
              >
                {pendingChoice === "accept" ? <MutedAgentSpinner /> : null}
                Accept
              </Button>
              {agentReview.hidden ? null : (
                <TooltipWrapper
                  label={
                    noComputerReason ??
                    (bulkBusy ? null : "Review with an agent")
                  }
                  side="top"
                  sideOffset={undefined}
                  align="end"
                >
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={bulkBusy}
                    {...unavailableAria(noComputerReason)}
                    className="aria-disabled:cursor-default aria-disabled:opacity-50"
                    onClick={() =>
                      handleAgentReview(hasSelection ? selectedRows : [])
                    }
                  >
                    <Sparkles className="size-3.5" aria-hidden />
                    <span className="@max-[35rem]/approval:sr-only">
                      Review with an agent
                    </span>
                  </Button>
                </TooltipWrapper>
              )}
            </div>
          </>
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <span className="truncate text-ui-sm font-semibold">
              Needs approval
            </span>
            <UnreadCountBadge
              count={rows.length}
              size="sm"
              testId="skills-needs-approval-count"
              corner={null}
              noun="waiting"
            />
            <InfoTip label="An admin decides." mark="info" side="top" />
          </div>
        )}
      </div>
      {rows.map((row) => (
        <NeedsApprovalRow
          key={row.skill.skillId}
          row={row}
          selectable={isAdmin && row.skill.reviewer}
          selected={selectedIds.has(row.skill.skillId)}
          disabled={bulkBusy}
          onToggle={() => toggleRow(row.skill.skillId)}
          onOpenReview={() => props.onOpenReview(row)}
        />
      ))}
      {activeConfirmKind === null ? null : (
        <BulkSettleConfirmDialog
          kind={activeConfirmKind}
          personal={environment.personal}
          rows={selectedRows}
          pending={bulkBusy}
          agentHidden={agentReview.hidden}
          agentAvailable={agentReview.available}
          onReviewWithAgent={() => handleAgentReview(selectedRows)}
          onConfirm={(targets) => {
            if (activeConfirmKind === "accept") {
              runBulk({
                choice: "accept",
                targets: targets.map((row) => ({
                  skill: row.skill,
                  change: row.changes[0],
                })),
              });
            } else {
              runBulk({
                choice: "decline",
                skills: targets.map((row) => row.skill),
              });
            }
          }}
          onClose={() => setConfirmKind(null)}
        />
      )}
    </section>
  );
}

function NeedsApprovalRow(props: {
  readonly row: WaitingRow;
  readonly selectable: boolean;
  readonly selected: boolean;
  readonly disabled: boolean;
  readonly onToggle: () => void;
  readonly onOpenReview: () => void;
}): ReactNode {
  const { row } = props;
  const name = skillName(row.skill);
  const kindLabel = waitingRowKindLabel(row.skill, row.changes);
  const competing = row.changes.length > 1;
  const reachPlaces = nonEmptyPlaces(row.places);
  return (
    <div
      className={cn(
        "flex min-w-0 items-start gap-2.5 border-t border-border/60 px-3 py-1.5 hover:bg-foreground/5 @min-[40rem]/approval:min-h-10 @min-[40rem]/approval:items-center @min-[40rem]/approval:py-0",
        props.selected && "bg-foreground/5",
      )}
    >
      {props.selectable ? (
        <Checkbox
          checked={props.selected}
          disabled={props.disabled}
          aria-label={`Select ${name}`}
          className="mt-1 @min-[40rem]/approval:mt-0"
          onCheckedChange={props.onToggle}
        />
      ) : null}
      <button
        type="button"
        onClick={props.onOpenReview}
        className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2.5 gap-y-0.5 py-0.5 text-left text-ui-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50 @min-[40rem]/approval:min-h-10 @min-[40rem]/approval:grid-cols-[min(9.5rem,22%)_minmax(0,min(13rem,28%))_minmax(0,1fr)_auto_auto] @min-[40rem]/approval:py-1.5"
      >
        <span
          className={cn(
            "col-start-1 row-start-1 min-w-0 truncate text-ui-xs font-semibold",
            competing ? "text-warning-foreground" : "text-foreground",
          )}
        >
          {kindLabel}
        </span>
        <span className="col-span-2 col-start-1 row-start-2 flex min-w-0 flex-wrap items-center gap-1.5 @min-[40rem]/approval:col-span-1 @min-[40rem]/approval:col-start-2 @min-[40rem]/approval:row-start-1 @min-[40rem]/approval:flex-nowrap">
          <span className="min-w-0 truncate font-medium">{name}</span>
          {row.customized ? (
            <TooltipWrapper
              label={CUSTOMIZED_MARK.tooltip}
              side="top"
              sideOffset={undefined}
              align="center"
            >
              <Badge variant="warning" className="shrink-0">
                {CUSTOMIZED_MARK.label}
              </Badge>
            </TooltipWrapper>
          ) : null}
        </span>
        <span className="col-span-2 col-start-1 row-start-3 min-w-0 truncate text-ui-xs text-muted-foreground @min-[40rem]/approval:col-span-1 @min-[40rem]/approval:col-start-3 @min-[40rem]/approval:row-start-1">
          {row.descriptionLine}
        </span>
        <span className="col-span-2 col-start-1 row-start-4 flex max-w-full min-w-0 justify-self-start overflow-hidden @min-[40rem]/approval:col-span-1 @min-[40rem]/approval:col-start-4 @min-[40rem]/approval:row-start-1 @min-[40rem]/approval:justify-self-end">
          {reachPlaces === null ? null : (
            <SkillPlaceChip places={reachPlaces} owner={row.skill.owner} />
          )}
        </span>
        <WaitingRowAuthors changes={row.changes} latestAt={row.latestAt} />
      </button>
    </div>
  );
}

/** Requesters and newest age on a Needs approval row; leaf so the minute clock repaints only this. */
function WaitingRowAuthors(props: {
  readonly changes: readonly [WaitingChange, ...WaitingChange[]];
  readonly latestAt: number;
}): ReactNode {
  const age = useCompactRelativeTime(props.latestAt);
  return (
    <span className="col-start-2 row-start-1 flex max-w-full min-w-0 items-center justify-end overflow-hidden text-ui-xs whitespace-nowrap text-muted-foreground @min-[40rem]/approval:col-start-5">
      <span className="flex min-w-0 items-center overflow-hidden">
        {props.changes.map((change, index) => (
          <Fragment key={change.version}>
            {index > 0 ? <span className="shrink-0">,&nbsp;</span> : null}
            <span className="flex min-w-0 items-center gap-0.5 overflow-hidden">
              {authorIsAgent(change.by) ? (
                <Bot className="size-3 shrink-0" aria-hidden />
              ) : null}
              <span className="min-w-0 truncate">{authorName(change.by)}</span>
            </span>
          </Fragment>
        ))}
      </span>
      <span className="shrink-0 tabular-nums">&nbsp;·&nbsp;{age}</span>
    </span>
  );
}

function BulkSettleConfirmDialog(props: {
  readonly kind: BulkConfirmKind;
  readonly personal: boolean;
  readonly rows: readonly WaitingRow[];
  readonly pending: boolean;
  readonly agentHidden: boolean;
  readonly agentAvailable: boolean;
  readonly onReviewWithAgent: () => void;
  readonly onConfirm: (targets: readonly WaitingRow[]) => void;
  readonly onClose: () => void;
}): ReactNode {
  const { kind, personal, rows } = props;
  const { competing, customizedUpdates, straightforward, unambiguous } =
    partitionWaitingRows(rows);
  const total = rows.length;

  let title: string;
  if (kind === "decline") {
    title = "Decline selected changes?";
  } else if (competing.length > 0) {
    title = "Accept selected changes?";
  } else {
    title =
      total === 1
        ? "Accept 1 selected change?"
        : `Accept ${String(total)} selected changes?`;
  }

  let primaryLabel: string | null = null;
  let primaryTargets: readonly WaitingRow[] = [];
  if (kind === "accept") {
    if (competing.length === 0) {
      primaryLabel =
        total === 1
          ? "Replace & accept"
          : `Replace & accept all ${String(total)}`;
      primaryTargets = rows;
    } else if (unambiguous.length > 0) {
      primaryLabel =
        customizedUpdates.length > 0
          ? `Replace & accept ${String(unambiguous.length)}, skip ${String(competing.length)}`
          : `Accept ${String(unambiguous.length)}, skip ${String(competing.length)}`;
      primaryTargets = unambiguous;
    }
  } else {
    if (total === 1 && competing.length === 1) {
      const count = competing[0].changes.length;
      primaryLabel =
        count === 2 ? "Decline both" : `Decline all ${String(count)}`;
    } else {
      primaryLabel = `Decline all ${String(total)}`;
    }
    primaryTargets = rows;
  }

  const noComputerReason =
    !props.pending && !props.agentAvailable
      ? NO_PERSONAL_COMPUTER_FOR_AGENT_REVIEW
      : null;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !props.pending) props.onClose();
      }}
    >
      <DialogContent
        layout="banded"
        showCloseButton={false}
        aria-describedby={undefined}
        className="flex max-h-[min(86dvh,calc(100dvh-2rem),calc(var(--spacing-safe-dvh)-var(--spacing-safe-bottom)))] w-[min(92vw,34rem,var(--safe-area-width))] flex-col overflow-hidden sm:max-w-[min(92vw,34rem,var(--safe-area-width))]"
      >
        <div className="flex min-w-0 shrink-0 items-start gap-2.5 py-3 ps-4 pe-3">
          <DialogTitle className="min-w-0 flex-1">{title}</DialogTitle>
          <DialogClose asChild>
            <Button
              type="button"
              variant="muted"
              size="icon-sm"
              disabled={props.pending}
              aria-label="Close"
            >
              <XIcon />
            </Button>
          </DialogClose>
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 pb-4">
          {competing.map((row) => (
            <WarningCallout
              key={row.skill.skillId}
              name={skillName(row.skill)}
              badge={`${String(row.changes.length)} changes`}
              body={competingCalloutBody(kind, row)}
            />
          ))}
          {kind === "accept"
            ? customizedUpdates.map((row) => {
                const source = sourceUpdateName(row.changes[0]) ?? "Traycer";
                return (
                  <WarningCallout
                    key={row.skill.skillId}
                    name={skillName(row.skill)}
                    badge={CUSTOMIZED_MARK.label}
                    body={
                      personal
                        ? `Accepting replaces your edits with ${possessive(source)} version.`
                        : `Accepting replaces your team's edits with ${possessive(source)} version.`
                    }
                  />
                );
              })
            : null}
          {kind === "accept" &&
          competing.length > 0 &&
          unambiguous.length > 0 ? (
            <p className="text-ui-sm text-muted-foreground">
              Ready to accept now:{" "}
              {formatNaturalList(
                unambiguous.map((row) =>
                  waitingSkillSummary(row.skill, row.changes),
                ),
              )}
              .
            </p>
          ) : null}
          {kind === "accept" &&
          competing.length === 0 &&
          straightforward.length > 0 ? (
            <p className="text-ui-sm text-muted-foreground">
              Also accepting:{" "}
              {formatNaturalList(
                straightforward.map((row) =>
                  waitingSkillSummary(row.skill, row.changes),
                ),
              )}
              .
            </p>
          ) : null}
          {kind === "decline" && unambiguous.length > 0 ? (
            <p className="text-ui-sm text-muted-foreground">
              Also declining:{" "}
              {formatNaturalList(
                unambiguous.map((row) =>
                  waitingSkillSummary(row.skill, row.changes),
                ),
              )}
              .
            </p>
          ) : null}
        </div>
        <DialogFooter className="flex-row flex-wrap items-center justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={props.pending}
            onClick={props.onClose}
          >
            Cancel
          </Button>
          {props.agentHidden ? null : (
            <TooltipWrapper
              label={noComputerReason}
              side="top"
              sideOffset={undefined}
              align="center"
            >
              <Button
                type="button"
                variant="outline"
                disabled={props.pending}
                {...unavailableAria(noComputerReason)}
                className="aria-disabled:cursor-default aria-disabled:opacity-50"
                onClick={props.onReviewWithAgent}
              >
                <Sparkles className="size-3.5" aria-hidden />
                Review with an agent
              </Button>
            </TooltipWrapper>
          )}
          {primaryLabel === null ? null : (
            <Button
              type="button"
              disabled={props.pending}
              onClick={() => props.onConfirm(primaryTargets)}
            >
              {props.pending ? <MutedAgentSpinner /> : null}
              {primaryLabel}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function WarningCallout(props: {
  readonly name: string;
  readonly badge: string;
  readonly body: string;
}): ReactNode {
  return (
    <div className="flex flex-col gap-1 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-1.5 text-ui-sm font-semibold text-foreground">
        <span>{props.name}</span>
        <Badge variant="warning">{props.badge}</Badge>
      </div>
      <p className="text-ui-sm text-foreground">{props.body}</p>
    </div>
  );
}

function competingCalloutBody(kind: BulkConfirmKind, row: WaitingRow): string {
  const { skill, changes } = row;
  if (changes.length === 2) {
    const first = competingChangePhrase(skill, changes[0]);
    const second = competingChangePhrase(skill, changes[1]);
    return kind === "accept"
      ? `Both ${first} and ${second} are waiting. Choose one or merge them before settling.`
      : `Declining drops both ${first} and ${second}.`;
  }
  return kind === "accept"
    ? `${String(changes.length)} competing changes are waiting on this skill. Choose one or merge them before settling.`
    : `Declining drops all ${String(changes.length)} waiting changes on this skill.`;
}
