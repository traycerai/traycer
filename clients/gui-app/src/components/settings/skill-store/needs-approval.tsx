import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Sparkles } from "lucide-react";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useSkillAgentReview } from "@/hooks/skill-store/use-skill-agent-review";
import {
  useSkillAnyWriteOnItsWay,
  useSkillBulkSettle,
  type SkillBulkSettleInput,
} from "@/hooks/skill-store/use-skill-store-writes";
import {
  skillName,
  type NewSkillsMode,
  type SkillList,
} from "@/lib/skill-store/skill-store-answers";
import {
  NO_OWN_HOST_FOR_AGENT_REVIEW,
  authorName,
  formatNaturalList,
  requestAction,
  WHO_GETS_IT,
  REVIEW_ATTACHED_PROMPT,
  skillsToReview,
  waitingAction,
} from "@/lib/skill-store/skill-store-words";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import { cn } from "@/lib/utils";
import { authorValue } from "./author-value";
import { focusOpenTab } from "./focus-open-tab";
import { BulkSettleConfirmDialog } from "./needs-approval-confirm";
import {
  acceptTargetsFor,
  confirmRowsSignature,
  confirmWarranted,
  declineTargetsFor,
  partitionWaitingRows,
  pruneSelected,
  rowWaitingSignature,
  type BulkConfirmState,
} from "./needs-approval-model";
import { PlacesCell } from "./places-cell";
import { RowAge } from "./row-age";
import { CUSTOMIZED, customizedMark } from "./skill-dialog-words";
import type { WaitingRow } from "./skill-list-model";
import { placeValue } from "./skill-table-model";
import {
  RowControls,
  RowOpener,
  RowTick,
  TableRow,
  TickableTable,
  type TableColumns,
} from "./skill-table-parts";
import { TableRowsBody, TableRowsTools } from "./table-rows";
import {
  A_TO_Z,
  NEWEST_THEN_OLDEST,
  sortAfterPress,
  type TableSort,
} from "./table-sort";
import { TableSortHead } from "./table-sort-head";
import { unavailableAria } from "./unavailable-aria";
import {
  NEWEST_FIRST,
  type KeptWaitingView,
  type WaitingSort,
} from "./use-kept-tables";
import { useTableRows, type RowColumn, type TableRows } from "./use-table-rows";
import { WaitingAuthors } from "./waiting-authors";

const COLUMNS: TableColumns = {
  grid: cn(
    // At medium width the names keep their room, and descriptions end earlier.
    "@xl/skills:gap-x-3 @xl/skills:grid-cols-[1rem_minmax(0,1.6fr)_4.5rem_minmax(0,1.05fr)_minmax(0,1.1fr)_3.5rem]",
    "@3xl/skills:gap-x-4 @3xl/skills:grid-cols-[1rem_minmax(0,1.9fr)_minmax(0,0.8fr)_minmax(0,1.1fr)_minmax(0,1fr)_3.5rem]",
  ),
  count: 6,
};

/**
 * Needs approval: a row for each skill with waiting changes. An admin settles
 * several at once, asked first where that would drop or replace something, or
 * goes through them with an agent; a member only reads. How many wait is the
 * tab's to say.
 */
export function NeedsApproval(props: {
  readonly environment: SkillsPickEnvironment;
  readonly rows: readonly WaitingRow[];
  readonly newSkillsMode: NewSkillsMode;
  readonly newSkillsIn: SkillList["newSkillsIn"];
  readonly onSources: () => void;
  /** `through`: the skills as the table shows them, by their ids; null where that is all of them, the newest first. */
  readonly onOpenReview: (
    row: WaitingRow,
    through: readonly string[] | null,
  ) => void;
  readonly kept: KeptWaitingView;
}): ReactNode {
  if (props.rows.length === 0)
    return (
      <NothingWaits
        personal={props.environment.personal}
        // New skills raised in a repository do not wait here, whatever their mode.
        newSkillsWait={
          props.newSkillsMode === "supervised" && props.newSkillsIn === null
        }
        onSources={props.onSources}
      />
    );
  return <WaitingTable {...props} />;
}

function NothingWaits(props: {
  readonly personal: boolean;
  readonly newSkillsWait: boolean;
  readonly onSources: () => void;
}): ReactNode {
  return (
    <div className="flex flex-col items-center gap-1 rounded-lg border border-border/60 px-4 py-8 text-center text-ui-sm">
      <p className="font-medium">Nothing to approve.</p>
      <p className="max-w-[48ch] text-pretty text-muted-foreground">
        Agents' changes to Supervised skills show up here.
        {props.newSkillsWait ? " So do their new skills." : ""}
      </p>
      <Button
        type="button"
        variant="underlined"
        size="inline"
        className="mt-1"
        onClick={props.onSources}
      >
        How new skills start
      </Button>
    </div>
  );
}

/** Of a deletion that is in effect here while an admin decides for the rest. */
const NOT_IN_USE = "Not in use";

function kindOf({ skill, changes }: WaitingRow): string {
  return changes.length > 1
    ? "Several changes"
    : requestAction(skill, changes[0]);
}

/** What the table can be filtered and grouped by. */
function columnsIn(
  environment: SkillsPickEnvironment,
): readonly RowColumn<WaitingRow>[] {
  return [
    {
      id: "what",
      label: "What",
      valuesOf: (row) => [{ key: kindOf(row), label: kindOf(row), mark: null }],
      inOrder: null,
    },
    {
      id: "from",
      label: "From",
      valuesOf: ({ changes }) => changes.map(({ by }) => authorValue(by)),
      inOrder: null,
    },
    {
      id: "who",
      label: WHO_GETS_IT,
      valuesOf: ({ places }) =>
        places.length === 0
          ? [{ key: NOT_IN_USE, label: NOT_IN_USE, mark: null }]
          : places.map((place) => placeValue(environment, place)),
      inOrder: null,
    },
  ];
}

function wordsOf(row: WaitingRow): string {
  return `${skillName(row.skill)}\n${lineOf(row)}`;
}

/** Under the skill's name: what it is for, or, with several changes to choose from, whose they are. */
function lineOf({ changes, descriptionLine }: WaitingRow): string {
  if (changes.length === 1) return descriptionLine;
  const names = [...new Set(changes.map(({ by }) => authorName(by)))];
  return names.length === 1
    ? `${String(changes.length)} changes from ${names[0]}.`
    : `From ${formatNaturalList(names)}.`;
}

function sortedWaiting(
  environment: SkillsPickEnvironment,
  rows: readonly WaitingRow[],
  { column, reversed }: TableSort<WaitingSort>,
): readonly WaitingRow[] {
  if (column === "when") return reversed ? rows.toReversed() : rows;
  const direction = reversed ? -1 : 1;
  const word = (row: WaitingRow): string => {
    switch (column) {
      case "name":
        return skillName(row.skill);
      case "what":
        return kindOf(row);
      case "from":
        return authorName(row.changes[0].by);
      case "who":
        return row.places.length === 0
          ? NOT_IN_USE
          : placeValue(environment, row.places[0]).label;
    }
  };
  return [...rows].sort((a, b) => direction * word(a).localeCompare(word(b)));
}

/** The skills of a table that is searched, filtered, sorted or grouped, as they stand in it; null for `rows` as they are. */
function orderOnScreen(
  { shown, groups }: TableRows<WaitingRow>,
  rows: readonly WaitingRow[],
): readonly string[] | null {
  const inSight =
    groups === null
      ? shown
      : groups.flatMap(({ folded, rows: under }) => (folded ? [] : under));
  const order = [...new Set(inSight)];
  return order.length === rows.length &&
    order.every((row, at) => row === rows[at])
    ? null
    : order.map(({ skill }) => skill.skillId);
}

function WaitingTable(props: {
  readonly environment: SkillsPickEnvironment;
  readonly rows: readonly WaitingRow[];
  readonly newSkillsMode: NewSkillsMode;
  readonly onOpenReview: (
    row: WaitingRow,
    through: readonly string[] | null,
  ) => void;
  readonly kept: KeptWaitingView;
}): ReactNode {
  const { environment, rows, kept } = props;
  const { sort } = kept;
  const columns = columnsIn(environment);
  const table = useTableRows({
    rows: sortedWaiting(environment, rows, sort),
    wordsOf,
    filterBy: columns,
    groupings: columns,
    kept,
  });
  const decides = rows.some(({ skill }) => skill.reviewer);
  const openReview = (row: WaitingRow) =>
    props.onOpenReview(row, orderOnScreen(table, rows));
  const settling = useSettling({
    environment,
    all: rows,
    shown: table.shown.filter(({ skill }) => skill.reviewer),
    unfolded: table.unfolded.filter(({ skill }) => skill.reviewer),
    newSkillsMode: props.newSkillsMode,
    onOpenReview: openReview,
  });
  const { chosen, busy } = settling;
  const page = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = page.current;
    // With nothing left to decide the table goes, and what has the keyboard
    // with it.
    return () => {
      if (node?.contains(document.activeElement)) focusOpenTab(node);
    };
  }, []);
  const review = (
    label: string,
    says: string | null,
    reviewed: readonly WaitingRow[],
  ) => (
    <ReviewWithAgent
      label={label}
      says={says}
      environment={environment}
      rows={reviewed}
      off={busy || reviewed.length === 0}
    />
  );
  const head = (column: WaitingSort, label: string): ReactNode => (
    <TableSortHead
      column={column}
      label={label}
      words={column === "when" ? NEWEST_THEN_OLDEST : A_TO_Z}
      runsDown={column === "when"}
      sort={sort}
      align={column === "when" ? "end" : "start"}
      shownNarrow={column === "name" || column === "when"}
      className=""
      onSort={(pressed) =>
        kept.onSort(sortAfterPress(sort, pressed, NEWEST_FIRST))
      }
    />
  );
  return (
    <div ref={page} className="flex min-w-0 flex-col gap-4">
      {decides ? null : (
        <p className="text-ui-sm text-muted-foreground">
          An admin decides on these.
        </p>
      )}
      <TableRowsTools
        table={table}
        searchLabel="Search changes"
        beside={34.5}
        countedAs={{ one: "skill", many: "skills" }}
        after={
          decides
            ? review(
                "Review all with an agent",
                table.shown.length === 0
                  ? null
                  : "Opens a chat with all of these attached.",
                table.shown,
              )
            : null
        }
      />
      <TickableTable
        label="Needs approval"
        rowCount={table.rowCount}
        columns={COLUMNS}
        tickAll={
          decides
            ? {
                of: settling.tickable,
                ticked: chosen.length,
                words: "Select all waiting changes",
                disabled: busy,
                onPress: settling.onTickAll,
              }
            : null
        }
        heads={
          <>
            {head("name", "Skill")}
            {head("what", "What")}
            {head("from", "From")}
            {head("who", WHO_GETS_IT)}
            {head("when", "When")}
          </>
        }
        actions={
          <>
            {review("Review with an agent", null, chosen)}
            <SettleButton
              label="Decline"
              variant="outline"
              off={busy}
              pending={settling.sending === "decline"}
              onPress={settling.onDecline}
            />
            <SettleButton
              label="Approve"
              variant="default"
              off={busy}
              pending={settling.sending === "accept"}
              onPress={settling.onAccept}
            />
          </>
        }
      >
        <TableRowsBody
          table={table}
          columns={COLUMNS}
          noneMatch="Nothing matches."
          renderRow={(row, rowIndex) => (
            <WaitingTableRow
              key={row.skill.skillId}
              environment={environment}
              row={row}
              rowIndex={rowIndex}
              ticked={settling.isTicked(row)}
              busy={busy}
              onTick={() => settling.onTick(row)}
              onOpen={() => openReview(row)}
            />
          )}
        />
      </TickableTable>
      {settling.question}
    </div>
  );
}

/**
 * Which of the rows shown are ticked, and accepting or declining those. A tick
 * goes when what waits on its skill changes, and one that the filter leaves out
 * counts again after it.
 */
function useSettling(input: {
  readonly environment: SkillsPickEnvironment;
  readonly all: readonly WaitingRow[];
  /** The ones shown that the person decides on. */
  readonly shown: readonly WaitingRow[];
  /** Those of `shown` under no folded heading, which one press ticks. */
  readonly unfolded: readonly WaitingRow[];
  readonly newSkillsMode: NewSkillsMode;
  readonly onOpenReview: (row: WaitingRow) => void;
}) {
  const { environment, all, shown, unfolded, newSkillsMode } = input;
  const [ticked, setTicked] = useState<ReadonlyMap<string, string>>(
    () => new Map(),
  );
  const [confirmState, setConfirmState] = useState<BulkConfirmState | null>(
    null,
  );
  const settle = useSkillBulkSettle(environment.environmentId);
  const anyWritePending = useSkillAnyWriteOnItsWay();
  const busy = settle.isPending || anyWritePending;
  const agentReview = useSkillAgentReview();

  const rowsKey = confirmRowsSignature(all);
  const [trackedKey, setTrackedKey] = useState(rowsKey);
  if (!busy && trackedKey !== rowsKey) {
    setTrackedKey(rowsKey);
    const pruned = pruneSelected(ticked, all);
    if (pruned !== ticked) setTicked(pruned);
  }

  const isTicked = (row: WaitingRow): boolean =>
    ticked.get(row.skill.skillId) === rowWaitingSignature(row);
  const chosen = shown.filter(isTicked);
  const stillAsked =
    confirmState !== null &&
    (busy ||
      (confirmWarranted(confirmState.kind, chosen) &&
        confirmRowsSignature(chosen) ===
          confirmRowsSignature(confirmState.snapshotRows)));
  if (confirmState !== null && !stillAsked) setConfirmState(null);
  const asked = stillAsked ? confirmState : null;
  const askedOf = busy ? (asked?.snapshotRows ?? []) : chosen;

  const send = (sent: SkillBulkSettleInput): void => {
    settle.mutate(sent, {
      onSuccess: ({ settled, stale }) => {
        if (settled.length === 0 && stale === 0) return;
        // What failed or was left out stays ticked, to try again. One that came
        // too late has changed, and loses its tick by that.
        const done = new Set(settled.map(({ skill }) => skill.skillId));
        setTicked((now) => new Map([...now].filter(([id]) => !done.has(id))));
        setConfirmState(null);
      },
    });
  };
  const onAccept = (): void => {
    if (busy) return;
    const parts = partitionWaitingRows(chosen);
    if (chosen.length === 1 && parts.competing.length === 1) {
      input.onOpenReview(parts.competing[0]);
      return;
    }
    if (parts.competing.length === 0 && parts.customizedUpdates.length === 0)
      send(acceptTargetsFor(chosen, newSkillsMode));
    else setConfirmState({ kind: "accept", snapshotRows: chosen });
  };
  const onDecline = (): void => {
    if (busy) return;
    if (confirmWarranted("decline", chosen))
      setConfirmState({ kind: "decline", snapshotRows: chosen });
    else send(declineTargetsFor(chosen));
  };
  return {
    chosen,
    tickable: new Set([...unfolded, ...chosen]).size,
    busy,
    isTicked,
    /** Which of the two is on its way; null for neither. */
    sending: settle.isPending ? settle.variables.choice : null,
    onAccept,
    onDecline,
    onTick: (row: WaitingRow): void => {
      const next = new Map(ticked);
      if (isTicked(row)) next.delete(row.skill.skillId);
      else next.set(row.skill.skillId, rowWaitingSignature(row));
      setTicked(next);
    },
    onTickAll: (): void =>
      setTicked(
        new Map(
          chosen.length > 0
            ? []
            : unfolded.map((row) => [
                row.skill.skillId,
                rowWaitingSignature(row),
              ]),
        ),
      ),
    question:
      asked === null ? null : (
        <BulkSettleConfirmDialog
          kind={asked.kind}
          personal={environment.personal}
          rows={askedOf}
          pending={busy}
          agentHidden={agentReview.hidden}
          agentAvailable={agentReview.available}
          onReviewWithAgent={() => {
            if (busy || !agentReview.available) return;
            if (
              agentReview.launch(
                REVIEW_ATTACHED_PROMPT,
                skillsToReview(environment, askedOf),
              )
            )
              setConfirmState(null);
          }}
          onConfirm={(targets) => {
            setConfirmState({ kind: asked.kind, snapshotRows: askedOf });
            send(
              asked.kind === "accept"
                ? acceptTargetsFor(targets, newSkillsMode)
                : declineTargetsFor(targets),
            );
          }}
          onClose={() => setConfirmState(null)}
        />
      ),
  };
}

/** Opens a new chat that goes through `rows` with an agent. Not offered on a phone. */
function ReviewWithAgent(props: {
  readonly label: string;
  /** On hover, while it can be pressed; null for nothing. */
  readonly says: string | null;
  readonly environment: SkillsPickEnvironment;
  readonly rows: readonly WaitingRow[];
  /** Kept in its place while there is nothing to press it for. */
  readonly off: boolean;
}): ReactNode {
  const { environment, rows, off } = props;
  const review = useSkillAgentReview();
  if (review.hidden) return null;
  const reason = off || review.available ? null : NO_OWN_HOST_FOR_AGENT_REVIEW;
  return (
    <TooltipWrapper
      label={reason ?? props.says}
      side="top"
      sideOffset={undefined}
      align="end"
    >
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-disabled={off || undefined}
        {...unavailableAria(reason)}
        className="aria-disabled:cursor-default aria-disabled:opacity-50"
        onClick={() => {
          if (off || !review.available) return;
          review.launch(
            REVIEW_ATTACHED_PROMPT,
            skillsToReview(environment, rows),
          );
        }}
      >
        <Sparkles aria-hidden />
        {props.label}
      </Button>
    </TooltipWrapper>
  );
}

function SettleButton(props: {
  readonly label: "Approve" | "Decline";
  readonly variant: "default" | "outline";
  readonly off: boolean;
  readonly pending: boolean;
  readonly onPress: () => void;
}): ReactNode {
  return (
    <Button
      type="button"
      variant={props.variant}
      size="sm"
      // Not `disabled`, which would drop the keyboard while the press is on its way.
      aria-disabled={props.off || undefined}
      className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
      onClick={props.onPress}
    >
      {props.pending ? <MutedAgentSpinner /> : null}
      {props.label}
    </Button>
  );
}

function WaitingTableRow(props: {
  readonly environment: SkillsPickEnvironment;
  readonly row: WaitingRow;
  readonly rowIndex: number;
  readonly ticked: boolean;
  readonly busy: boolean;
  readonly onTick: () => void;
  readonly onOpen: () => void;
}): ReactNode {
  const { row, ticked } = props;
  const { skill, changes, places } = row;
  const name = skillName(skill);
  return (
    <TableRow
      columns={COLUMNS}
      rowIndex={props.rowIndex}
      onOpen={props.onOpen}
      ticked={ticked}
      className="grid-cols-[1rem_minmax(0,1fr)] @3xs/skills:grid-cols-[1rem_minmax(0,1fr)_auto]"
    >
      <RowControls className="flex self-start pt-1 @xl/skills:self-center @xl/skills:pt-0">
        {skill.reviewer ? (
          <RowTick
            label={`Select ${name}`}
            ticked={ticked}
            disabled={props.busy}
            onTick={props.onTick}
          />
        ) : null}
      </RowControls>
      <span
        role="cell"
        className="col-start-2 row-start-1 flex min-w-0 flex-col"
      >
        <span className="flex min-w-0 items-center gap-1.5 font-medium @max-3xs/skills:flex-col @max-3xs/skills:items-start">
          <RowOpener rowKey={skill.skillId} className="">
            {name}
          </RowOpener>
          <EditedHere row={row} />
        </span>
        <span className="truncate text-ui-xs text-muted-foreground">
          {lineOf(row)}
        </span>
      </span>
      <span className="col-span-2 row-start-2 @3xs/skills:col-start-2 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-ui-xs text-muted-foreground @xl/skills:contents">
        <span
          role="cell"
          className="shrink-0 @xl/skills:col-start-3 @xl/skills:row-start-1 @xl/skills:min-w-0 @xl/skills:truncate"
        >
          {waitingAction(skill, changes)}
        </span>
        <span
          role="cell"
          className="flex min-w-0 @xl/skills:col-start-4 @xl/skills:row-start-1"
        >
          <WaitingAuthors changes={changes} />
        </span>
        {places.length === 0 ? (
          <span
            role="cell"
            className="@xl/skills:col-start-5 @xl/skills:row-start-1"
          >
            {NOT_IN_USE}
          </span>
        ) : (
          <PlacesCell
            environment={props.environment}
            places={places}
            said={false}
            className="@xl/skills:col-start-5"
          />
        )}
      </span>
      <span
        role="cell"
        className="@max-3xs/skills:col-span-full @3xs/skills:col-start-3 @3xs/skills:row-start-1 text-end text-ui-xs whitespace-nowrap text-muted-foreground tabular-nums @xl/skills:col-start-6"
      >
        <RowAge at={row.latestAt} />
      </span>
    </TableRow>
  );
}

/** On an imported skill with edits of its own, which an update from its repository would replace. */
function EditedHere(props: { readonly row: WaitingRow }): ReactNode {
  const { source, mode } = props.row.skill;
  if (source === null || !source.customized) return null;
  return (
    <TooltipWrapper
      label={customizedMark(source, mode).tooltip}
      side="top"
      sideOffset={undefined}
      align="center"
    >
      <Badge
        variant="muted"
        className="@max-3xs/skills:h-auto @max-3xs/skills:max-w-full @max-3xs/skills:wrap-anywhere @max-3xs/skills:whitespace-normal"
      >
        {CUSTOMIZED}
      </Badge>
    </TooltipWrapper>
  );
}
