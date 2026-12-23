import { useState, type ReactNode } from "react";
import { Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NoMatchState } from "@/components/ui/empty-state";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";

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
 * A filter section's choices. A list longer than a few folds to its first ones
 * and every checked one, with a search over all of them.
 */
export function LongFilterList(props: {
  /** What the choices are, in lowercase: "repositories". */
  readonly things: string;
  readonly choices: ReadonlyArray<LongFilterChoice>;
}): ReactNode {
  const { choices, things } = props;
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  if (choices.length <= FOLDED_COUNT) return choices.map((item) => item.node);
  const needle = query.trim().toLowerCase();
  const matches = choices.filter((item) =>
    item.text.toLowerCase().includes(needle),
  );
  const shown =
    needle.length > 0 || open
      ? matches
      : choices.filter((item, index) => index < FOLDED_COUNT || item.checked);
  return (
    <>
      <InputGroup className="mb-1 h-8!" variant="search">
        <InputGroupInput
          value={query}
          placeholder={`Search ${things}…`}
          aria-label={`Search ${things}`}
          onChange={(event) => setQuery(event.target.value)}
        />
        <InputGroupAddon>
          <Search />
        </InputGroupAddon>
      </InputGroup>
      {matches.length === 0 ? (
        <NoMatchState
          things={things}
          query={query}
          note={null}
          onClear={() => setQuery("")}
          size="inline"
          testId={undefined}
        />
      ) : (
        shown.map((item) => item.node)
      )}
      {needle.length > 0 ||
      (!open && shown.length === choices.length) ? null : (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="w-full justify-start"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? "Show fewer" : `Show all ${String(choices.length)}`}
        </Button>
      )}
    </>
  );
}
