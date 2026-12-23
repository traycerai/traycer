import { Fragment, useState, type ReactNode } from "react";
import { Sparkles, XIcon } from "lucide-react";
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
  useSkillAnyWriteOnItsWay,
  useSkillBulkSettle,
  type SkillBulkSettleInput,
} from "@/hooks/skill-store/use-skill-store-writes";
import { useCompactRelativeTime } from "@/lib/relative-time";
import {
  isNewSkill,
  modeOnceAccepted,
  type NewSkillsMode,
  skillIsCustomized,
  skillName,
  type SkillInUse,
  type SkillPlace,
  type WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import {
  NO_PERSONAL_COMPUTER_FOR_AGENT_REVIEW,
  authorName,
  competingChangePhrase,
  formatNaturalList,
  possessive,
  reviewAllWaitingPrompt,
  reviewSelectedWaitingPrompt,
  skillModeLabel,
  sourceUpdateName,
  waitingRowKindLabel,
  waitingSkillSummary,
} from "@/lib/skill-store/skill-store-words";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import { cn } from "@/lib/utils";
import { AuthorChatMark } from "./author-chat-mark";
import { InfoTip } from "./info-tip";
import { CUSTOMIZED, customizedMark } from "./skill-dialog-words";
import type { WaitingRow } from "./skill-list-model";
import { SkillPlaceChip } from "./skill-place-chip";
import { unavailableAria } from "./unavailable-aria";

type BulkConfirmKind = "accept" | "decline";

interface BulkConfirmState {
  readonly kind: BulkConfirmKind;
  /** Frozen while a bulk mutation + reread is in flight so the dialog cannot morph mid-reread. */
  readonly snapshotRows: readonly WaitingRow[];
}

function rowWaitingSignature(row: WaitingRow): string {
  return `${row.skill.shared ?? ""}:${row.changes.map((change) => change.version).join(",")}`;
}

function confirmRowsSignature(rows: readonly WaitingRow[]): string {
  return rows
    .map((row) => `${row.skill.skillId}:${rowWaitingSignature(row)}`)
    .join("\0");
}

function confirmWarranted(
  kind: BulkConfirmKind,
  rows: readonly WaitingRow[],
): boolean {
  if (rows.length === 0) return false;
  const parts = partitionWaitingRows(rows);
  return kind === "accept"
    ? parts.competing.length > 0 || parts.customizedUpdates.length > 0
    : parts.competing.length > 0;
}

function resolveConfirmRows(
  confirm: BulkConfirmState | null,
  selectedRows: readonly WaitingRow[],
  bulkBusy: boolean,
): readonly WaitingRow[] {
  if (confirm === null) return [];
  return bulkBusy ? confirm.snapshotRows : selectedRows;
}

function pruneSelected(
  selected: ReadonlyMap<string, string>,
  selectableRows: readonly WaitingRow[],
): ReadonlyMap<string, string> {
  if (selected.size === 0) return selected;
  const current = new Map(
    selectableRows.map((row) => [row.skill.skillId, rowWaitingSignature(row)]),
  );
  let changed = false;
  for (const [id, signature] of selected) {
    if (current.get(id) !== signature) {
      changed = true;
      break;
    }
  }
  if (!changed) return selected;
  const next = new Map<string, string>();
  for (const [id, signature] of selected) {
    if (current.get(id) === signature) next.set(id, signature);
  }
  return next;
}

/** An update from the repository `source` that would replace edits made here. */
interface CustomizedUpdate {
  readonly row: WaitingRow;
  readonly source: string;
}

interface PartitionedRows {
  readonly competing: readonly WaitingRow[];
  readonly customizedUpdates: readonly CustomizedUpdate[];
  readonly straightforward: readonly WaitingRow[];
  readonly unambiguous: readonly WaitingRow[];
}

function partitionWaitingRows(rows: readonly WaitingRow[]): PartitionedRows {
  const competing: WaitingRow[] = [];
  const customizedUpdates: CustomizedUpdate[] = [];
  const straightforward: WaitingRow[] = [];
  const unambiguous: WaitingRow[] = [];
  for (const row of rows) {
    if (row.changes.length > 1) {
      competing.push(row);
      continue;
    }
    unambiguous.push(row);
    const source = sourceUpdateName(row.changes[0]);
    if (source !== null && skillIsCustomized(row.skill)) {
      customizedUpdates.push({ row, source });
    } else {
      straightforward.push(row);
    }
  }
  return { competing, customizedUpdates, straightforward, unambiguous };
}

function nonEmptyPlaces(
  places: readonly SkillPlace[],
): SkillInUse["places"] | null {
  return places.length === 0 ? null : [places[0], ...places.slice(1)];
}

function headerCheckboxState(
  selectableCount: number,
  selectedCount: number,
): boolean | "indeterminate" {
  if (selectedCount === 0) return false;
  if (selectableCount > 0 && selectedCount === selectableCount) return true;
  return "indeterminate";
}

function acceptTargetsFor(
  rows: readonly WaitingRow[],
  newSkillsMode: NewSkillsMode,
): SkillBulkSettleInput {
  return {
    choice: "accept",
    targets: rows.map((row) => ({
      skill: row.skill,
      change: row.changes[0],
      mode: isNewSkill(row.skill)
        ? modeOnceAccepted(row.skill, newSkillsMode)
        : null,
    })),
  };
}

function declineTargetsFor(rows: readonly WaitingRow[]): SkillBulkSettleInput {
  return {
    choice: "decline",
    skills: rows.map((row) => row.skill),
  };
}

/**
 * The Needs approval panel at the top of the Skills tab: one row per skill
 * with waiting changes, fixed-height Variation A action header, single-dialog
 * bulk confirmation for risky/competing cases, and folderless "Review with an
 * agent" launch.
 */
export function NeedsApproval(props: {
  readonly pickKey: string;
  readonly environment: SkillsPickEnvironment;
  readonly rows: readonly WaitingRow[];
  readonly newSkillsMode: NewSkillsMode;
  readonly newSkillsDisabled: boolean;
  readonly onChangeNewSkills: () => void;
  readonly onOpenReview: (row: WaitingRow) => void;
}): ReactNode {
  if (props.rows.length === 0) return null;
  const selectableRows = props.rows.filter((row) => row.skill.reviewer);
  const explainsNewSkills =
    props.newSkillsMode === "supervised" &&
    props.rows.some((row) => isNewSkill(row.skill));
  if (selectableRows.length === 0) {
    return (
      <MemberNeedsApproval
        environmentName={props.environment.name}
        rows={props.rows}
        explainsNewSkills={explainsNewSkills}
        onOpenReview={props.onOpenReview}
      />
    );
  }
  return (
    <AdminNeedsApproval
      pickKey={props.pickKey}
      environment={props.environment}
      rows={props.rows}
      selectableRows={selectableRows}
      newSkillsMode={props.newSkillsMode}
      explainsNewSkills={explainsNewSkills}
      newSkillsDisabled={props.newSkillsDisabled}
      onChangeNewSkills={props.onChangeNewSkills}
      onOpenReview={props.onOpenReview}
    />
  );
}

function NeedsApprovalNewSkillsLine(props: {
  readonly environmentName: string;
  readonly reviewer: boolean;
  readonly disabled: boolean;
  readonly onChange: () => void;
}): ReactNode {
  return (
    <p className="px-3 pb-1.5 text-ui-xs text-muted-foreground wrap-anywhere">
      New skills in {props.environmentName} start{" "}
      {skillModeLabel("supervised", null)}, so new ones wait here.
      {props.reviewer ? (
        <>
          {" "}
          <span className="text-foreground">
            <Button
              type="button"
              variant="plain-link"
              size="inline-xs"
              className="underline underline-offset-2"
              disabled={props.disabled}
              onClick={props.onChange}
            >
              Change
            </Button>
          </span>
        </>
      ) : null}
    </p>
  );
}

function MemberNeedsApproval(props: {
  readonly environmentName: string;
  readonly rows: readonly WaitingRow[];
  readonly explainsNewSkills: boolean;
  readonly onOpenReview: (row: WaitingRow) => void;
}): ReactNode {
  return (
    <section
      aria-label="Needs approval"
      className="@container/approval flex min-w-0 flex-col overflow-hidden rounded-lg border border-border/60 bg-foreground/3"
    >
      <div className="flex h-12 shrink-0 items-center gap-2 px-3">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className="truncate text-ui-sm font-semibold">
            Needs approval
          </span>
          <UnreadCountBadge
            count={props.rows.length}
            size="sm"
            testId="skills-needs-approval-count"
            corner={null}
            noun="waiting"
          />
          <InfoTip label="An admin decides." mark="info" side="top" />
        </div>
      </div>
      {props.explainsNewSkills ? (
        <NeedsApprovalNewSkillsLine
          environmentName={props.environmentName}
          reviewer={false}
          disabled={false}
          onChange={() => undefined}
        />
      ) : null}
      {props.rows.map((row) => (
        <NeedsApprovalRow
          key={row.skill.skillId}
          row={row}
          selectable={false}
          selected={false}
          disabled={false}
          onToggle={() => undefined}
          onOpenReview={() => props.onOpenReview(row)}
        />
      ))}
    </section>
  );
}

function AdminNeedsApproval(props: {
  readonly pickKey: string;
  readonly environment: SkillsPickEnvironment;
  readonly rows: readonly WaitingRow[];
  readonly selectableRows: readonly WaitingRow[];
  readonly newSkillsMode: NewSkillsMode;
  readonly explainsNewSkills: boolean;
  readonly newSkillsDisabled: boolean;
  readonly onChangeNewSkills: () => void;
  readonly onOpenReview: (row: WaitingRow) => void;
}): ReactNode {
  const { environment, rows, selectableRows } = props;
  const [selected, setSelected] = useState<ReadonlyMap<string, string>>(
    () => new Map(),
  );
  const [confirmState, setConfirmState] = useState<BulkConfirmState | null>(
    null,
  );
  const bulkSettle = useSkillBulkSettle(environment.environmentId);
  const anyWritePending = useSkillAnyWriteOnItsWay();
  const bulkBusy = bulkSettle.isPending || anyWritePending;
  const agentReview = useSkillAgentReview();

  const selectableKey = confirmRowsSignature(selectableRows);
  const [trackedPickKey, setTrackedPickKey] = useState(props.pickKey);
  const [trackedSelectableKey, setTrackedSelectableKey] =
    useState(selectableKey);
  if (trackedPickKey !== props.pickKey) {
    setTrackedPickKey(props.pickKey);
    setTrackedSelectableKey(selectableKey);
    setSelected(new Map());
    setConfirmState(null);
  } else if (!bulkBusy && trackedSelectableKey !== selectableKey) {
    setTrackedSelectableKey(selectableKey);
    const pruned = pruneSelected(selected, selectableRows);
    if (pruned !== selected) setSelected(pruned);
  }

  const isRowSelected = (row: WaitingRow): boolean =>
    selected.get(row.skill.skillId) === rowWaitingSignature(row);
  const selectedRows = selectableRows.filter(isRowSelected);
  const hasSelection = selectedRows.length > 0;
  const dialogStillValid =
    confirmState !== null &&
    (bulkBusy ||
      (confirmWarranted(confirmState.kind, selectedRows) &&
        confirmRowsSignature(selectedRows) ===
          confirmRowsSignature(confirmState.snapshotRows)));
  if (confirmState !== null && !dialogStillValid) {
    setConfirmState(null);
  }
  const activeConfirm = dialogStillValid ? confirmState : null;
  const confirmRows = resolveConfirmRows(activeConfirm, selectedRows, bulkBusy);

  const toggleRow = (row: WaitingRow): void => {
    const signature = rowWaitingSignature(row);
    setSelected((prev) => {
      const next = new Map(prev);
      if (next.get(row.skill.skillId) === signature) {
        next.delete(row.skill.skillId);
      } else {
        next.set(row.skill.skillId, signature);
      }
      return next;
    });
  };

  const handleHeaderCheckbox = (): void => {
    if (hasSelection) {
      setSelected(new Map());
      setConfirmState(null);
      return;
    }
    setSelected(
      new Map(
        selectableRows.map((row) => [
          row.skill.skillId,
          rowWaitingSignature(row),
        ]),
      ),
    );
  };

  const runBulk = (input: SkillBulkSettleInput): void => {
    bulkSettle.mutate(input, {
      onSuccess: (result) => {
        if (result.settled.length > 0 || result.stale > 0) {
          setSelected(new Map());
          setConfirmState(null);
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
      runBulk(acceptTargetsFor(selectedRows, props.newSkillsMode));
      return;
    }
    setConfirmState({ kind: "accept", snapshotRows: selectedRows });
  };

  const handleDeclineClick = (): void => {
    if (!hasSelection || bulkBusy) return;
    const parts = partitionWaitingRows(selectedRows);
    if (parts.competing.length === 0) {
      runBulk(declineTargetsFor(selectedRows));
      return;
    }
    setConfirmState({ kind: "decline", snapshotRows: selectedRows });
  };

  const handleAgentReview = (targets: readonly WaitingRow[]): void => {
    if (bulkBusy || !agentReview.available) return;
    const prompt =
      targets.length === 0
        ? reviewAllWaitingPrompt(environment.name)
        : reviewSelectedWaitingPrompt(environment.name, targets);
    if (agentReview.launch(prompt)) {
      setConfirmState(null);
    }
  };

  const pendingChoice = bulkSettle.isPending
    ? bulkSettle.variables.choice
    : null;

  return (
    <section
      aria-label="Needs approval"
      className="@container/approval flex min-w-0 flex-col overflow-hidden rounded-lg border border-border/60 bg-foreground/3"
    >
      <AdminNeedsApprovalHeader
        rowsCount={rows.length}
        selectableCount={selectableRows.length}
        selectedCount={selectedRows.length}
        bulkBusy={bulkBusy}
        pendingChoice={pendingChoice}
        agentHidden={agentReview.hidden}
        agentAvailable={agentReview.available}
        onHeaderCheckbox={handleHeaderCheckbox}
        onDecline={handleDeclineClick}
        onAccept={handleAcceptClick}
        onAgentReview={() =>
          handleAgentReview(hasSelection ? selectedRows : [])
        }
      />
      {props.explainsNewSkills ? (
        <NeedsApprovalNewSkillsLine
          environmentName={environment.name}
          reviewer
          disabled={props.newSkillsDisabled}
          onChange={props.onChangeNewSkills}
        />
      ) : null}
      {rows.map((row) => (
        <NeedsApprovalRow
          key={row.skill.skillId}
          row={row}
          selectable={row.skill.reviewer}
          selected={isRowSelected(row)}
          disabled={bulkBusy}
          onToggle={() => toggleRow(row)}
          onOpenReview={() => props.onOpenReview(row)}
        />
      ))}
      {activeConfirm === null ? null : (
        <BulkSettleConfirmDialog
          kind={activeConfirm.kind}
          personal={environment.personal}
          rows={confirmRows}
          pending={bulkBusy}
          agentHidden={agentReview.hidden}
          agentAvailable={agentReview.available}
          onReviewWithAgent={() => handleAgentReview(confirmRows)}
          onConfirm={(targets) => {
            setConfirmState({
              kind: activeConfirm.kind,
              snapshotRows: confirmRows,
            });
            runBulk(
              activeConfirm.kind === "accept"
                ? acceptTargetsFor(targets, props.newSkillsMode)
                : declineTargetsFor(targets),
            );
          }}
          onClose={() => setConfirmState(null)}
        />
      )}
    </section>
  );
}

function AdminNeedsApprovalHeader(props: {
  readonly rowsCount: number;
  readonly selectableCount: number;
  readonly selectedCount: number;
  readonly bulkBusy: boolean;
  readonly pendingChoice: BulkConfirmKind | null;
  readonly agentHidden: boolean;
  readonly agentAvailable: boolean;
  readonly onHeaderCheckbox: () => void;
  readonly onDecline: () => void;
  readonly onAccept: () => void;
  readonly onAgentReview: () => void;
}): ReactNode {
  const hasSelection = props.selectedCount > 0;
  const headerChecked = headerCheckboxState(
    props.selectableCount,
    props.selectedCount,
  );
  const noComputerReason =
    !props.bulkBusy && !props.agentAvailable
      ? NO_PERSONAL_COMPUTER_FOR_AGENT_REVIEW
      : null;
  const agentTooltip =
    noComputerReason ?? (props.bulkBusy ? null : "Review with an agent");

  return (
    <div className="flex min-h-12 shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1.5 px-3 py-1.5 @min-[26rem]/approval:h-12 @min-[26rem]/approval:flex-nowrap @min-[26rem]/approval:py-0">
      <div className="flex min-w-0 basis-full items-center gap-2 @min-[26rem]/approval:flex-1 @min-[26rem]/approval:basis-auto">
        <TooltipWrapper
          label={hasSelection ? "Clear selection" : null}
          side="top"
          sideOffset={undefined}
          align="start"
        >
          <Checkbox
            checked={headerChecked}
            disabled={props.bulkBusy}
            aria-label={
              hasSelection ? "Clear selection" : "Select all waiting changes"
            }
            onCheckedChange={props.onHeaderCheckbox}
          />
        </TooltipWrapper>
        {hasSelection ? (
          <span className="truncate text-ui-sm font-semibold tabular-nums">
            {props.selectedCount} selected
          </span>
        ) : (
          <>
            <span className="truncate text-ui-sm font-semibold">
              Needs approval
            </span>
            <UnreadCountBadge
              count={props.rowsCount}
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
          disabled={!hasSelection || props.bulkBusy}
          onClick={props.onDecline}
        >
          {props.pendingChoice === "decline" ? <MutedAgentSpinner /> : null}
          Decline
        </Button>
        <Button
          type="button"
          variant={hasSelection ? "default" : "outline"}
          size="sm"
          disabled={!hasSelection || props.bulkBusy}
          onClick={props.onAccept}
        >
          {props.pendingChoice === "accept" ? <MutedAgentSpinner /> : null}
          Accept
        </Button>
        {props.agentHidden ? null : (
          <TooltipWrapper
            label={agentTooltip}
            side="top"
            sideOffset={undefined}
            align="end"
          >
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={props.bulkBusy}
              {...unavailableAria(noComputerReason)}
              className="aria-disabled:cursor-default aria-disabled:opacity-50"
              onClick={props.onAgentReview}
            >
              <Sparkles className="size-3.5" aria-hidden />
              <span className="@max-[35rem]/approval:sr-only">
                Review with an agent
              </span>
            </Button>
          </TooltipWrapper>
        )}
      </div>
    </div>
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
  const { source } = row.skill;
  return (
    <div
      className={cn(
        "flex min-w-0 items-start gap-2.5 border-t border-border/60 px-3 py-1.5 hover:bg-foreground/5 @min-[47.5rem]/approval:min-h-10 @min-[47.5rem]/approval:items-center @min-[47.5rem]/approval:py-0",
        props.selected && "bg-foreground/5",
      )}
    >
      {props.selectable ? (
        <Checkbox
          checked={props.selected}
          disabled={props.disabled}
          aria-label={`Select ${name}`}
          className="mt-1 @min-[47.5rem]/approval:mt-0"
          onCheckedChange={props.onToggle}
        />
      ) : null}
      <button
        type="button"
        onClick={props.onOpenReview}
        className="grid min-w-0 flex-1 grid-cols-[minmax(0,max-content)_minmax(4.5rem,1fr)] items-center gap-x-2.5 gap-y-0.5 py-0.5 text-left text-ui-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50 @min-[47.5rem]/approval:min-h-10 @min-[47.5rem]/approval:grid-cols-[min(8.5rem,18%)_minmax(0,min(15.5rem,28%))_minmax(0,1fr)_auto_auto] @min-[47.5rem]/approval:py-1.5"
      >
        <span
          className={cn(
            "col-start-1 row-start-1 min-w-0 truncate text-ui-xs font-semibold",
            competing ? "text-warning-foreground" : "text-foreground",
          )}
        >
          {kindLabel}
        </span>
        <span className="col-span-2 col-start-1 row-start-2 flex min-w-0 flex-wrap items-center gap-1.5 @min-[47.5rem]/approval:col-span-1 @min-[47.5rem]/approval:col-start-2 @min-[47.5rem]/approval:row-start-1 @min-[47.5rem]/approval:flex-nowrap">
          <span className="min-w-0 truncate font-medium">{name}</span>
          {source !== null && source.customized ? (
            <TooltipWrapper
              label={customizedMark(source, row.skill.mode).tooltip}
              side="top"
              sideOffset={undefined}
              align="center"
            >
              <Badge variant="warning" className="shrink-0">
                {CUSTOMIZED}
              </Badge>
            </TooltipWrapper>
          ) : null}
        </span>
        <span className="col-span-2 col-start-1 row-start-3 min-w-0 truncate text-ui-xs text-muted-foreground @min-[47.5rem]/approval:col-span-1 @min-[47.5rem]/approval:col-start-3 @min-[47.5rem]/approval:row-start-1">
          {row.descriptionLine}
        </span>
        <span className="col-span-2 col-start-1 row-start-4 flex max-w-full min-w-0 justify-self-start overflow-hidden @min-[47.5rem]/approval:col-span-1 @min-[47.5rem]/approval:col-start-4 @min-[47.5rem]/approval:row-start-1 @min-[47.5rem]/approval:max-w-32 @min-[47.5rem]/approval:justify-self-end @min-[58rem]/approval:max-w-44">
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
  const multiple = props.changes.length > 1;
  return (
    <span className="col-start-2 row-start-1 flex max-w-full min-w-0 items-center justify-end overflow-hidden text-ui-xs whitespace-nowrap text-muted-foreground @min-[47.5rem]/approval:col-start-5 @min-[47.5rem]/approval:min-w-[4.5rem] @min-[47.5rem]/approval:max-w-32 @min-[58rem]/approval:max-w-44">
      <span className="flex min-w-0 items-center overflow-hidden">
        {props.changes.map((change, index) => (
          <Fragment key={change.version}>
            {index > 0 ? <span className="shrink-0">,&nbsp;</span> : null}
            <span
              className={cn(
                "flex items-center gap-0.5 overflow-hidden",
                multiple && sourceUpdateName(change) !== null
                  ? "max-w-[min(100%,max(3.5rem,55%))] shrink-0"
                  : "min-w-0",
              )}
            >
              <AuthorChatMark author={change.by} />
              <span className="min-w-0 truncate">{authorName(change.by)}</span>
            </span>
          </Fragment>
        ))}
      </span>
      <span className="shrink-0 tabular-nums">&nbsp;·&nbsp;{age}</span>
    </span>
  );
}

interface BulkConfirmSpec {
  readonly title: string;
  readonly primaryLabel: string | null;
  readonly primaryTargets: readonly WaitingRow[];
  readonly competing: readonly WaitingRow[];
  readonly customizedCallouts: readonly CustomizedUpdate[];
  readonly summaryLead: string | null;
  readonly summaryRows: readonly WaitingRow[];
}

function acceptConfirmPrimary(
  rows: readonly WaitingRow[],
  parts: PartitionedRows,
): {
  readonly label: string | null;
  readonly targets: readonly WaitingRow[];
} {
  if (parts.competing.length === 0) {
    return {
      label:
        rows.length === 1
          ? "Replace & accept"
          : `Replace & accept all ${String(rows.length)}`,
      targets: rows,
    };
  }
  if (parts.unambiguous.length === 0) {
    return { label: null, targets: [] };
  }
  const verb =
    parts.customizedUpdates.length > 0 ? "Replace & accept" : "Accept";
  return {
    label: `${verb} ${String(parts.unambiguous.length)}, skip ${String(parts.competing.length)}`,
    targets: parts.unambiguous,
  };
}

function declineConfirmPrimary(
  rows: readonly WaitingRow[],
  competing: readonly WaitingRow[],
): string {
  if (rows.length === 1 && competing.length === 1) {
    const count = competing[0].changes.length;
    return count === 2 ? "Decline both" : `Decline all ${String(count)}`;
  }
  return `Decline all ${String(rows.length)}`;
}

function bulkConfirmSummary(
  kind: BulkConfirmKind,
  parts: PartitionedRows,
): {
  readonly lead: string | null;
  readonly rows: readonly WaitingRow[];
} {
  if (kind === "decline") {
    return parts.unambiguous.length > 0
      ? { lead: "Also declining:", rows: parts.unambiguous }
      : { lead: null, rows: [] };
  }
  if (parts.competing.length > 0 && parts.unambiguous.length > 0) {
    return { lead: "Ready to accept now:", rows: parts.unambiguous };
  }
  if (parts.competing.length === 0 && parts.straightforward.length > 0) {
    return { lead: "Also accepting:", rows: parts.straightforward };
  }
  return { lead: null, rows: [] };
}

function bulkConfirmSpec(
  kind: BulkConfirmKind,
  rows: readonly WaitingRow[],
): BulkConfirmSpec {
  const parts = partitionWaitingRows(rows);
  const summary = bulkConfirmSummary(kind, parts);
  if (kind === "decline") {
    return {
      title: "Decline selected changes?",
      primaryLabel: declineConfirmPrimary(rows, parts.competing),
      primaryTargets: rows,
      competing: parts.competing,
      customizedCallouts: [],
      summaryLead: summary.lead,
      summaryRows: summary.rows,
    };
  }
  const primary = acceptConfirmPrimary(rows, parts);
  let title = "Accept selected changes?";
  if (parts.competing.length === 0) {
    title =
      rows.length === 1
        ? "Accept 1 selected change?"
        : `Accept ${String(rows.length)} selected changes?`;
  }
  return {
    title,
    primaryLabel: primary.label,
    primaryTargets: primary.targets,
    competing: parts.competing,
    customizedCallouts: parts.customizedUpdates,
    summaryLead: summary.lead,
    summaryRows: summary.rows,
  };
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
  const spec = bulkConfirmSpec(props.kind, props.rows);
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
          <DialogTitle className="min-w-0 flex-1">{spec.title}</DialogTitle>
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
          {spec.competing.map((row) => (
            <WarningCallout
              key={row.skill.skillId}
              name={skillName(row.skill)}
              badge={`${String(row.changes.length)} changes`}
              body={competingCalloutBody(props.kind, row)}
            />
          ))}
          {spec.customizedCallouts.map(({ row, source }) => (
            <WarningCallout
              key={row.skill.skillId}
              name={skillName(row.skill)}
              badge={CUSTOMIZED}
              body={
                props.personal
                  ? `Accepting replaces your edits with ${possessive(source)} version.`
                  : `Accepting replaces your team's edits with ${possessive(source)} version.`
              }
            />
          ))}
          {spec.summaryLead === null ? null : (
            <p className="text-ui-sm text-muted-foreground">
              {spec.summaryLead}{" "}
              {formatNaturalList(
                spec.summaryRows.map((row) =>
                  waitingSkillSummary(row.skill, row.changes),
                ),
              )}
              .
            </p>
          )}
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
          {spec.primaryLabel === null ? null : (
            <Button
              type="button"
              disabled={props.pending}
              onClick={() => props.onConfirm(spec.primaryTargets)}
            >
              {props.pending ? <MutedAgentSpinner /> : null}
              {spec.primaryLabel}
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
    <div className="flex flex-col gap-1 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2.5 text-warning-foreground">
      <div className="flex flex-wrap items-center gap-1.5 text-ui-sm font-semibold">
        <span>{props.name}</span>
        <Badge variant="warning">{props.badge}</Badge>
      </div>
      <p className="text-ui-sm">{props.body}</p>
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
