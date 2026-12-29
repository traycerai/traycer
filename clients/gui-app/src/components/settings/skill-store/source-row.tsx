import { useState, type ReactNode } from "react";
import { TruncatedTextWithTooltip } from "@/components/settings/truncated-text-with-tooltip";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import type { ListRow } from "./skill-list-model";
import { TableHeads, TableRow, type TableColumns } from "./skill-table-parts";
import { SkillValueMark } from "./skill-value-mark";
import type { ValueMark } from "./table-values";

const COLUMNS: TableColumns = {
  grid: "@xl/skills:grid-cols-[minmax(0,2fr)_minmax(0,3fr)_2rem]",
  count: 3,
};

const WHEN_ADDED = "When a skill is added there";

/** The titles over the rows. Too narrow for them, only a screen reader has them, and each row's sentence says the second itself. */
export function SourceHeads(): ReactNode {
  return (
    <div className="@max-xl/skills:sr-only">
      <TableHeads columns={COLUMNS}>
        {/* Over the names, past the pictures before them. */}
        <span role="columnheader" className="ps-5.5">
          Source
        </span>
        <span role="columnheader">{WHEN_ADDED}</span>
        <span role="columnheader" className="sr-only">
          More
        </span>
      </TableHeads>
    </div>
  );
}

/** How a row's sentence starts, which finishes the title over it: "It starts as". */
export function ItWhenAdded(props: { readonly does: string }): ReactNode {
  return (
    <>
      <span aria-hidden className="@xl/skills:hidden">
        {WHEN_ADDED}, it {props.does}{" "}
      </span>
      <span className="@max-xl/skills:sr-only">It {props.does} </span>
    </>
  );
}

/** One of the places skills come from: its name over what is known of it, what becomes of a new skill from there, and what can be done with it. */
export function SourceRow(props: {
  readonly rowIndex: number;
  readonly mark: ValueMark;
  readonly name: string;
  /** Its `Fact`s. */
  readonly facts: ReactNode;
  /** What becomes of a skill that is added there: a sentence, in which the words one can change are pickers. */
  readonly whenAdded: ReactNode;
  readonly end: ReactNode;
}): ReactNode {
  return (
    <TableRow
      columns={COLUMNS}
      rowIndex={props.rowIndex}
      onOpen={null}
      ticked={false}
      className="grid-cols-[minmax(0,1fr)_auto] @xl/skills:min-h-14"
    >
      <span
        role="cell"
        className="grid min-w-0 grid-cols-[1rem_minmax(0,1fr)] items-center gap-x-1.5 @max-3xs/skills:col-span-full"
      >
        <SkillValueMark mark={props.mark} />
        <TruncatedTextWithTooltip
          text={props.name}
          className="block min-w-0 wrap-anywhere font-medium @3xs/skills:truncate"
        />
        {/* Cuts off the dot of a fact that begins a line, with room for a focus ring. */}
        <span className="col-start-2 min-w-0 text-ui-xs text-muted-foreground [clip-path:inset(-4px)]">
          <span className="-ms-3 flex flex-wrap">{props.facts}</span>
        </span>
      </span>
      <span
        role="cell"
        className="col-span-2 row-start-2 min-w-0 ps-5.5 leading-6 text-muted-foreground @xl/skills:col-span-1 @xl/skills:col-start-2 @xl/skills:row-start-1 @xl/skills:ps-0"
      >
        {props.whenAdded}
      </span>
      <span
        role="cell"
        className="flex justify-end @max-3xs/skills:col-span-full @3xs/skills:col-start-2 @3xs/skills:row-start-1 @xl/skills:col-start-3"
      >
        {props.end}
      </span>
    </TableRow>
  );
}

/** The dot between two facts hangs before the second. */
const FACT =
  "relative flex min-w-0 items-center ps-3 before:absolute before:start-0 before:w-3 before:text-center before:content-['·'] first:before:content-none empty:before:content-none";

/** One thing known of a source. */
export function Fact(props: { readonly children: ReactNode }): ReactNode {
  return <span className={FACT}>{props.children}</span>;
}

/** What is said of a source for a moment, after its facts, or under them where it has no room there; null for nothing. */
export function FactForNow(props: {
  readonly words: string | null;
}): ReactNode {
  return (
    <span role="status" className={FACT}>
      {props.words === null ? null : (
        <span className="min-w-0 wrap-anywhere text-foreground">
          {props.words}
        </span>
      )}
    </span>
  );
}

/** What is wrong with a source, among its facts. */
export function SourceMark(props: {
  readonly label: string;
  readonly why: string | null;
}): ReactNode {
  return (
    <Fact>
      <WarningMark {...props} />
    </Fact>
  );
}

/** What is wrong, and why on hover, or on a press where a finger has none. */
export function WarningMark(props: {
  readonly label: string;
  readonly why: string | null;
}): ReactNode {
  const [saysWhy, setSaysWhy] = useState(false);
  return (
    <TooltipWrapper
      open={saysWhy}
      onOpenChange={setSaysWhy}
      label={props.why}
      side="top"
      sideOffset={undefined}
      align="center"
    >
      <Badge variant="warning" asChild>
        <button
          type="button"
          onClick={(event) => {
            // Else the tooltip takes it as a press to close on.
            event.preventDefault();
            setSaysWhy(true);
          }}
        >
          {props.label}
        </button>
      </Badge>
    </TooltipWrapper>
  );
}

/** How many skills came from a source, which leads to them in Shared, and how many of them are off when any is. */
export function SkillsFrom(props: {
  /** They, as Shared lists them. */
  readonly rows: readonly ListRow[];
  /** "8 skills", or how many of those there are were imported. */
  readonly words: string;
  readonly onShow: () => void;
}): ReactNode {
  const { rows } = props;
  const off = rows.filter((row) => row.off !== null).length;
  return (
    <>
      <Fact>
        {rows.length === 0 ? (
          props.words
        ) : (
          <Button
            type="button"
            variant="underlined"
            size="inline-xs"
            // Its border would push the words off the edge of the name over them.
            className="-mx-px"
            onClick={props.onShow}
          >
            {props.words}
          </Button>
        )}
      </Fact>
      {off === 0 ? null : <Fact>{off} off</Fact>}
    </>
  );
}
