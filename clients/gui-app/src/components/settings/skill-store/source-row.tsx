import type { ReactNode } from "react";
import { TruncatedTextWithTooltip } from "@/components/settings/truncated-text-with-tooltip";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { cn } from "@/lib/utils";
import type { ListRow } from "./skill-list-model";
import { TableRow, type TableColumns } from "./skill-table-parts";
import { SkillValueMark } from "./skill-value-mark";
import type { ValueMark } from "./table-values";

const COLUMNS: TableColumns = {
  grid: "@xl/skills:grid-cols-[minmax(0,2fr)_minmax(0,3fr)_2rem]",
  count: 3,
};

/** One of the places skills come from: its name over what is known of it, what becomes of a new skill from there, and what can be done with it. */
export function SourceRow(props: {
  readonly rowIndex: number;
  readonly mark: ValueMark;
  readonly name: string;
  /** Its `Fact`s. */
  readonly facts: ReactNode;
  /** A sentence, in which the words one can change are pickers. Null for a source with nothing to say. */
  readonly newSkills: ReactNode;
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
        className="grid min-w-0 grid-cols-[1rem_minmax(0,1fr)] items-center gap-x-1.5"
      >
        <SkillValueMark mark={props.mark} />
        <TruncatedTextWithTooltip
          text={props.name}
          className="block min-w-0 truncate font-medium"
        />
        {/* Cuts off the dot of a fact that begins a line, with room for a focus ring. */}
        <span className="col-start-2 min-w-0 text-ui-xs text-muted-foreground [clip-path:inset(-4px)]">
          <span className="-ms-3 flex flex-wrap">{props.facts}</span>
        </span>
      </span>
      {props.newSkills === null ? null : (
        <span
          role="cell"
          className="col-span-2 row-start-2 min-w-0 ps-5.5 leading-6 text-muted-foreground @xl/skills:col-span-1 @xl/skills:col-start-2 @xl/skills:row-start-1 @xl/skills:ps-0"
        >
          {props.newSkills}
        </span>
      )}
      <span
        role="cell"
        className={cn(
          "col-start-2 row-start-1 flex justify-end",
          props.newSkills === null
            ? "@xl/skills:col-end-4"
            : "@xl/skills:col-start-3",
        )}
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

/**
 * What is said of a source for a moment, after its facts; null for nothing. It
 * takes the room they leave on their line, so the row stays as high as it is.
 */
export function FactForNow(props: {
  readonly words: string | null;
}): ReactNode {
  return (
    <span role="status" className={cn(FACT, "flex-1 basis-0")}>
      {props.words === null ? null : (
        <TruncatedTextWithTooltip
          text={props.words}
          className="block min-w-0 truncate text-foreground"
        />
      )}
    </span>
  );
}

/** What is wrong with a source, and why on hover. */
export function SourceMark(props: {
  readonly label: string;
  readonly why: string | null;
}): ReactNode {
  return (
    <Fact>
      <TooltipWrapper
        label={props.why}
        side="top"
        sideOffset={undefined}
        align="center"
      >
        <Badge variant="warning" tabIndex={0}>
          {props.label}
        </Badge>
      </TooltipWrapper>
    </Fact>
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
  const off = rows.filter((row) => !isOn(row)).length;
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

function isOn({ skill, off }: ListRow): boolean {
  return skill === null ? off === null : skill.inUse.on;
}
