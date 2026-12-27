import type { ReactNode } from "react";
import { ExternalLink } from "lucide-react";
import { TruncatedTextWithTooltip } from "@/components/settings/truncated-text-with-tooltip";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useOpenLink } from "@/lib/links/open-link";
import type { Author } from "@/lib/skill-store/skill-store-answers";
import {
  authorWhere,
  workerName,
  workerWhere,
} from "@/lib/skill-store/skill-store-words";
import { cn } from "@/lib/utils";
import { makerValue } from "./author-value";
import {
  canBeRestored,
  nameParts,
  type HistoryEntry,
  type LinkedPullRequest,
} from "./history-entries";
import { RowAge } from "./row-age";
import {
  RowOpener,
  TableRow,
  type OpenRow,
  type TableColumns,
} from "./skill-table-parts";
import { SkillValueMark } from "./skill-value-mark";

/**
 * One row of History: what it was about, what happened, who did it and when.
 * Narrow, it stacks: the name beside when, what happened, then who.
 */
export function HistoryRow(props: {
  readonly columns: TableColumns;
  readonly entry: HistoryEntry;
  readonly search: string;
  readonly rowIndex: number;
  /** Null for a row with nothing to open. */
  readonly onOpen: OpenRow | null;
}): ReactNode {
  const { entry, onOpen } = props;
  const { items, repository } = entry;
  const { name, others } = nameParts(entry, props.search);
  const named = (
    <span className="flex min-w-0 flex-wrap gap-x-1">
      <TruncatedTextWithTooltip
        text={name}
        className="block min-w-0 wrap-anywhere @3xs/skills:truncate"
      />
      {/* Keep the count together when the column has room. */}
      {others === null ? null : (
        <>
          {" "}
          <span className="@3xs/skills:whitespace-nowrap">{others}</span>
        </>
      )}
    </span>
  );
  const pullRequest = items.length === 1 ? items[0].pullRequest : null;
  return (
    <TableRow
      columns={props.columns}
      rowIndex={props.rowIndex}
      onOpen={onOpen}
      ticked={false}
      className="min-h-10 grid-cols-[minmax(0,1fr)] gap-y-0.5 @3xs/skills:grid-cols-[minmax(0,1fr)_auto]"
    >
      <span
        role="cell"
        className={cn(
          "flex min-w-0 items-center gap-1.5",
          items.length === 0 && repository === null
            ? "text-muted-foreground"
            : "font-medium",
        )}
      >
        {repository === null ? null : (
          <SkillValueMark mark={{ kind: "repository" }} />
        )}
        {onOpen === null ? (
          named
        ) : (
          <RowOpener rowKey={entry.key} className="">
            {named}
          </RowOpener>
        )}
      </span>
      <span
        role="cell"
        className="flex min-w-0 items-center gap-1 @max-xl/skills:col-span-full @max-xl/skills:row-start-2"
      >
        <span className="min-w-0 wrap-anywhere">
          {entry.said}
          {canBeRestored(entry) ? (
            <span className="text-muted-foreground"> · can be restored</span>
          ) : null}
        </span>
        {pullRequest === null ? null : (
          <span
            data-slot="row-controls"
            // The same room for a heading in view as `RowOpener` leaves.
            className="flex shrink-0 [&_button]:scroll-mt-14"
          >
            <OpenPullRequest pullRequest={pullRequest} />
          </span>
        )}
      </span>
      <span
        role="cell"
        className="flex min-w-0 text-ui-xs text-muted-foreground @max-xl/skills:col-span-full @max-xl/skills:row-start-3"
      >
        <DoneBy author={entry.by} />
      </span>
      <span
        role="cell"
        className="text-end text-ui-xs whitespace-nowrap text-muted-foreground tabular-nums @3xs/skills:@max-xl/skills:col-start-2 @3xs/skills:@max-xl/skills:row-start-1"
      >
        <RowAge at={entry.at} />
      </span>
    </TableRow>
  );
}

export function OpenPullRequest(props: {
  readonly pullRequest: LinkedPullRequest;
}): ReactNode {
  const { number, url } = props.pullRequest;
  const openLink = useOpenLink();
  const label = `Open pull request #${String(number)} on GitHub`;
  return (
    <TooltipWrapper
      label={label}
      side="top"
      sideOffset={undefined}
      align="center"
    >
      <Button
        type="button"
        variant="muted"
        size="icon-xs"
        aria-label={label}
        onClick={(press) => void openLink(url, "github", press)}
      >
        <ExternalLink aria-hidden />
      </Button>
    </TooltipWrapper>
  );
}

/** Who did it, on one line, and on hover also where. */
export function DoneBy(props: { readonly author: Author }): ReactNode {
  const { author } = props;
  const { mark, label: name } = makerValue(author);
  const where =
    workerName(author) === null ? authorWhere(author) : workerWhere(author);
  return (
    <TooltipWrapper
      label={where === null ? name : `${name}. ${where}`}
      side="top"
      sideOffset={undefined}
      align="start"
    >
      <span className="flex min-w-0 items-center gap-1.5">
        {mark === null ? null : <SkillValueMark mark={mark} />}
        <span className="min-w-0 truncate">{name}</span>
      </span>
    </TooltipWrapper>
  );
}
