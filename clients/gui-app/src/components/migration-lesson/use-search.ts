import { useMemo, useState } from "react";
import {
  chatsOfGroups,
  chatsOfPairs,
  chatsWithName,
  pairsWithChats,
  type BeforeNowChat,
  type BeforeNowPair,
} from "@/components/migration-lesson/before-now-pairs";
import {
  MORE_AT_ONCE,
  type BeforeNowState,
} from "@/components/migration-lesson/before-now-state";

/** What a search found on a side. */
export interface FoundThere {
  readonly isNone: boolean;
  /** How many of them are not shown. */
  readonly more: number;
  /** The one before the first of those. */
  readonly last: string | null;
  readonly showMore: () => void;
}

/** The first of the chats a search found, and those that were asked for since. */
export interface Found {
  readonly pairs: readonly BeforeNowPair[];
  readonly before: FoundThere;
  readonly now: FoundThere;
  /** On both sides together, each chat once. */
  readonly both: FoundThere;
}

/** What `wanted` showed so far: no answer takes one of them away. */
interface Seen {
  readonly wanted: string;
  readonly ids: ReadonlySet<string>;
}

const NOTHING_SEEN: Seen = { wanted: "", ids: new Set() };

/** "Find a chat" over the chats of `pairs`. */
export function useSearch(props: {
  readonly pairs: readonly BeforeNowPair[];
  readonly view: BeforeNowState;
  readonly onViewChange: (view: BeforeNowState) => void;
}): {
  readonly text: string;
  readonly onTextChange: (text: string) => void;
  /** `null` while nothing is searched for. */
  readonly found: Found | null;
} {
  const { pairs, view } = props;
  const [text, setText] = useState("");
  const [held, setHeld] = useState(NOTHING_SEEN);
  const wanted = text.trim();
  const seen = held.wanted === wanted ? held.ids : NOTHING_SEEN.ids;
  const sides = useMemo(
    () => ({
      before: new Set(pairs.flatMap((pair) => pair.before.map(chatOf))),
      now: new Set(chatsOfGroups(pairs.flatMap((pair) => pair.now))),
      both: new Set(chatsOfPairs(pairs)),
    }),
    [pairs],
  );
  const matches = useMemo(
    () => (wanted === "" ? [] : chatsWithName([...sides.both], wanted, seen)),
    [sides, wanted, seen],
  );
  const shown = useMemo(
    () =>
      new Set(
        matches.flatMap(({ id }, at) =>
          at < MORE_AT_ONCE || seen.has(id) || view.changed.has(id) ? [id] : [],
        ),
      ),
    [matches, seen, view.changed],
  );
  if (held.wanted !== wanted || [...shown].some((id) => !seen.has(id)))
    setHeld({ wanted, ids: new Set([...seen, ...shown]) });
  const foundPairs = useMemo(
    () => pairsWithChats(pairs, shown),
    [pairs, shown],
  );
  const foundIn = (chats: ReadonlySet<BeforeNowChat>): FoundThere => {
    const there = matches.filter((chat) => chats.has(chat));
    const rest = there.flatMap(({ id }) => (shown.has(id) ? [] : [id]));
    const cut = there.findIndex(({ id }) => !shown.has(id));
    return {
      isNone: there.length === 0,
      more: rest.length,
      last: cut > 0 ? there[cut - 1].id : null,
      showMore: () => {
        const next = rest.slice(0, MORE_AT_ONCE);
        setHeld({ wanted, ids: new Set([...seen, ...next]) });
      },
    };
  };
  return {
    text,
    onTextChange: (next) => {
      setText(next);
      // The whole list comes back, and the chat that was just changed is in it.
      if (wanted !== "" && next.trim() === "" && view.sought !== null)
        props.onViewChange({ ...view, sought: { ...view.sought } });
    },
    found:
      wanted === ""
        ? null
        : {
            pairs: foundPairs,
            before: foundIn(sides.before),
            now: foundIn(sides.now),
            both: foundIn(sides.both),
          },
  };
}

function chatOf({ chat }: { readonly chat: BeforeNowChat }): BeforeNowChat {
  return chat;
}
