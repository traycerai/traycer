import { useMemo, useState } from "react";
import {
  useChatTitleSearch,
  type ChatTitleSearch,
} from "@/hooks/chats/use-chat-title-search";
import { displayTitle } from "@/lib/display-title";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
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
  readonly searchStatus?: "loading" | "error";
  readonly retry?: () => void;
  readonly hasMorePages?: boolean;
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
  readonly chats: readonly BeforeNowChat[];
  readonly showBefore: boolean;
  readonly view: BeforeNowState;
  readonly onViewChange: (view: BeforeNowState) => void;
}): {
  readonly text: string;
  readonly onTextChange: (text: string) => void;
  /** `null` while nothing is searched for. */
  readonly found: Found | null;
} {
  const { pairs, view, chats, showBefore } = props;
  const [text, setText] = useState("");
  const [held, setHeld] = useState(NOTHING_SEEN);
  const wanted = text.trim();
  const handle = useMaybeOpenEpicHandle();
  const titleSearch = useChatTitleSearch({
    handle,
    text,
    roles: null,
    archived: "include",
    limit: MORE_AT_ONCE,
  });
  const searchPairs = useMemo(
    () =>
      pairsForTitleHits({ pairs, chats, hits: titleSearch.hits, showBefore }),
    [pairs, chats, titleSearch.hits, showBefore],
  );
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
    () =>
      wanted === "" || titleSearch.supported
        ? []
        : chatsWithName([...sides.both], wanted, seen),
    [sides, wanted, seen, titleSearch.supported],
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
  const findings = titleSearch.supported
    ? titleFindings(searchPairs, titleSearch)
    : {
        pairs: foundPairs,
        before: foundIn(sides.before),
        now: foundIn(sides.now),
        both: foundIn(sides.both),
      };
  return {
    text,
    onTextChange: (next) => {
      setText(next);
      // The whole list comes back, and the chat that was just changed is in it.
      if (wanted !== "" && next.trim() === "" && view.sought !== null)
        props.onViewChange({ ...view, sought: { ...view.sought } });
    },
    found: wanted === "" ? null : findings,
  };
}

function chatOf({ chat }: { readonly chat: BeforeNowChat }): BeforeNowChat {
  return chat;
}

function pairsForTitleHits(args: {
  readonly pairs: readonly BeforeNowPair[];
  readonly chats: readonly BeforeNowChat[];
  readonly hits: ChatTitleSearch["hits"];
  readonly showBefore: boolean;
}): readonly BeforeNowPair[] {
  if (args.hits.length === 0) return [];
  const known = new Map(args.chats.map((chat) => [chat.id, chat]));
  const ids = new Set(args.hits.map((hit) => hit.chatId));
  const placed = pairsWithChats(args.pairs, ids);
  const before = new Set(
    placed.flatMap((pair) => pair.before.map(({ chat }) => chat.id)),
  );
  const now = new Set(
    chatsOfGroups(placed.flatMap((pair) => pair.now)).map(({ id }) => id),
  );
  const standalone: BeforeNowPair[] = [];
  for (const hit of args.hits) {
    const held = known.get(hit.chatId);
    const needsBefore =
      args.showBefore &&
      held !== undefined &&
      !held.isNew &&
      !before.has(hit.chatId);
    if (!needsBefore && now.has(hit.chatId)) continue;
    const chat = held ?? {
      id: hit.chatId,
      name: displayTitle(
        hit.title,
        hit.role === "artifact-chat" ? "chat" : (hit.role ?? "chat"),
      ),
      appearance: null,
      wasUnder: null,
      kind: "not-known" as const,
      isUnder: null,
      threadOf: null,
      isNew: true,
      isArchived: hit.archived,
      searchOnly: true,
    };
    standalone.push({
      id: `search:${hit.chatId}`,
      before: needsBefore ? [{ chat, depth: 0 }] : [],
      now: now.has(hit.chatId)
        ? []
        : [{ top: chat, threads: [], workers: [], archivedWorkers: 0 }],
      movedUnder: null,
    });
  }
  return [...placed, ...standalone];
}

function titleFindings(
  pairs: readonly BeforeNowPair[],
  search: ChatTitleSearch,
): Found {
  const there = (ids: readonly string[]): FoundThere => ({
    isNone: ids.length === 0,
    more: 0,
    last: ids.at(-1) ?? null,
    showMore: search.loadMore,
    hasMorePages: search.hasMore,
    ...(search.status === "loading" || search.status === "error"
      ? { searchStatus: search.status, retry: search.retry }
      : {}),
  });
  const before = pairs.flatMap((pair) =>
    pair.before.map(({ chat }) => chat.id),
  );
  const now = chatsOfGroups(pairs.flatMap((pair) => pair.now)).map(
    ({ id }) => id,
  );
  return {
    pairs,
    before: there(before),
    now: there(now),
    both: there([...before, ...now]),
  };
}
