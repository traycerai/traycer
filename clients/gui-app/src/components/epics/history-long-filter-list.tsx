import { useState, type ReactNode } from "react";
import { ChevronRight, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NoMatchState } from "@/components/ui/empty-state";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { cn } from "@/lib/utils";

/** How many choices a section lists before it folds the rest. */
const FOLDED_COUNT = 6;

export interface LongFilterChoice {
  readonly key: string;
  /** What the section's search looks in. */
  readonly text: string;
  readonly checked: boolean;
  readonly node: ReactNode;
}

/**
 * The choices a fold keeps in sight whatever else it hides: the checked ones,
 * and one just unchecked, which still has the keyboard's focus. `reset` drops
 * the latter; call it from a control that takes the focus itself.
 */
function useKeptChoices(choices: ReadonlyArray<LongFilterChoice>): {
  readonly kept: ReadonlySet<string>;
  readonly reset: () => void;
} {
  const [kept, setKept] = useState<ReadonlySet<string>>(new Set());
  const checked = choices.filter((item) => item.checked);
  const added = checked.filter((item) => !kept.has(item.key));
  // React's "adjust state during render" idiom: it runs again before a paint.
  if (added.length > 0) {
    setKept(new Set([...kept, ...added.map((item) => item.key)]));
  }
  return {
    kept,
    reset: () => setKept(new Set(checked.map((item) => item.key))),
  };
}

/**
 * A filter section's choices. A list longer than a few folds to its first ones
 * and every checked one, with a search over all of them. A checked choice
 * stays in sight while the search does not match it, so no filter is ever on
 * out of sight. Once long, the list keeps its search while it is open: a count
 * that shrinks it must not take the box away from someone typing in it.
 */
export function LongFilterList(props: {
  /** What the choices are, in lowercase: "repositories". */
  readonly things: string;
  readonly choices: ReadonlyArray<LongFilterChoice>;
  /** Choices under a line of their own, which the search looks in too. */
  readonly folded: FoldedChoices | null;
}): ReactNode {
  const { choices, folded, things } = props;
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const { kept, reset } = useKeptChoices(choices);
  const [long, setLong] = useState(false);
  const all = [...choices, ...(folded?.choices ?? [])];
  if (!long && all.length > FOLDED_COUNT) setLong(true);
  if (!long && all.length <= FOLDED_COUNT) {
    return (
      <>
        {choices.map((item) => item.node)}
        {folded === null ? null : (
          <FoldedFilterChoices folded={folded} matches={null} />
        )}
      </>
    );
  }
  const needle = query.trim().toLowerCase();
  const matches = (item: LongFilterChoice): boolean =>
    item.text.toLowerCase().includes(needle);
  const shown = choices.filter((item, index) => {
    if (kept.has(item.key)) return true;
    if (needle.length > 0) return matches(item);
    return open || index < FOLDED_COUNT;
  });
  return (
    <>
      <InputGroup className="mb-1 h-8!" variant="search">
        <InputGroupInput
          value={query}
          placeholder={`Search ${things}…`}
          aria-label={`Search ${things}`}
          onChange={(event) => {
            setQuery(event.target.value);
            reset();
          }}
        />
        <InputGroupAddon>
          <Search />
        </InputGroupAddon>
      </InputGroup>
      {all.some(matches) ? null : (
        <NoMatchState
          things={things}
          query={query}
          note={null}
          onClear={() => setQuery("")}
          size="inline"
          testId={undefined}
        />
      )}
      {shown.map((item) => item.node)}
      {needle.length > 0 ||
      (!open && shown.length === choices.length) ? null : (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="w-full justify-start"
          aria-expanded={open}
          onClick={() => {
            setOpen(!open);
            reset();
          }}
        >
          {open ? "Show fewer" : `Show all ${String(choices.length)}`}
        </Button>
      )}
      {folded === null ? null : (
        <FoldedFilterChoices
          folded={folded}
          matches={needle.length > 0 ? matches : null}
        />
      )}
    </>
  );
}

interface FoldedChoices {
  /** "Unknown hosts". */
  readonly label: string;
  readonly choices: ReadonlyArray<LongFilterChoice>;
}

/**
 * Choices that say little on their own, folded under one line that counts
 * them. Each is still its own choice, and a checked one stays in sight.
 */
function FoldedFilterChoices(props: {
  readonly folded: FoldedChoices;
  /** What the section's search finds, `null` with nothing typed. */
  readonly matches: ((item: LongFilterChoice) => boolean) | null;
}): ReactNode {
  const { matches } = props;
  const { choices, label } = props.folded;
  const [open, setOpen] = useState(false);
  const { kept, reset } = useKeptChoices(choices);
  return (
    <>
      {matches === null ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="w-full justify-start"
          aria-expanded={open}
          onClick={() => {
            setOpen(!open);
            reset();
          }}
        >
          <ChevronRight aria-hidden className={cn(open && "rotate-90")} />
          {label} ({choices.length})
        </Button>
      ) : null}
      {choices
        .filter((item) => kept.has(item.key) || (matches?.(item) ?? open))
        .map((item) => item.node)}
    </>
  );
}
