/**
 * Non-component cmdk helpers shared by the modal command palette and the inline
 * in-pane opener: the fuzzy filter, the cmdk row value, and the controller hook
 * that owns the sub-page stack + item dispatch. Split out from the view
 * components (`palette-cmdk.tsx`) so each file stays fast-refresh friendly.
 */
import {
  useCallback,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { defaultFilter } from "cmdk";
import { runCommandItem } from "@/lib/commands/dispatch";
import { isPathLikeQuery, matchesPathQuery } from "@/lib/commands/path-query";
import { parseScopePrefix } from "@/lib/commands/scopes";
import type {
  CommandContext,
  CommandItem as CommandItemShape,
  CommandSubpage,
} from "@/lib/commands/types";
import {
  Analytics,
  AnalyticsEvent,
  type AnalyticsCommand,
} from "@/lib/analytics";

/**
 * What a page's search field says: what the page lists, else its title without
 * the verb it opens with.
 */
export function subpageSearchHint(page: CommandSubpage): string {
  if (page.lists !== undefined) return `Search ${page.lists}…`;
  const things = page.title.replace(/^(open|change) /i, "");
  return `Search ${things.charAt(0).toLowerCase()}${things.slice(1)}…`;
}

export function buildCmdkValue(item: CommandItemShape): string {
  return `${item.id} ${item.label}`;
}

export interface PaletteScrollReset {
  readonly listRef: RefObject<HTMLDivElement | null>;
  readonly handleQueryChange: (value: string) => void;
}

/**
 * cmdk physically re-sorts its item DOM nodes on every keystroke and its
 * built-in scroll-into-view (run a render later than the query change) can leave
 * the list parked at an offbeat position. Since the top match is always the
 * auto-selected/active row, the correct behaviour while filtering is to snap the
 * scroll container back to the top.
 *
 * Pass the surface's `setQuery`; the returned `handleQueryChange` writes the
 * query and then snaps the bound list to the top. Wire it to the input's
 * `onValueChange` and spread `listRef` onto the `CommandList`. The reset is
 * deferred to the next frame so it lands AFTER cmdk's own scroll.
 */
export function usePaletteScrollReset(
  setQuery: (value: string) => void,
): PaletteScrollReset {
  const listRef = useRef<HTMLDivElement | null>(null);
  const handleQueryChange = useCallback(
    (value: string) => {
      setQuery(value);
      requestAnimationFrame(() => {
        const el = listRef.current;
        if (el !== null) el.scrollTop = 0;
      });
    },
    [setQuery],
  );
  return { listRef, handleQueryChange };
}

export type PalettePageDirection = "up" | "down";

function pointerMoveEvent(): Event {
  if (typeof PointerEvent === "function") {
    return new PointerEvent("pointermove", { bubbles: true });
  }
  return new MouseEvent("pointermove", { bubbles: true });
}

/** The row one visible page above or below the selected row. */
export function paletteRowOnePageAway(
  list: HTMLElement,
  direction: PalettePageDirection,
): HTMLElement | null {
  const items = Array.from(
    list.querySelectorAll<HTMLElement>('[data-slot="command-item"]'),
  ).filter((el) => el.closest("[hidden]") === null);
  if (items.length === 0) return null;

  const rowHeight = items[0]?.offsetHeight || 36;
  const pageSize = Math.max(1, Math.floor(list.clientHeight / rowHeight) - 1);
  const selectedIndex = items.findIndex(
    (el) => el.getAttribute("data-selected") === "true",
  );
  // When nothing is selected yet, anchor just outside the list so the first
  // page lands on the first/last row.
  const unselectedAnchor = direction === "down" ? -1 : items.length;
  const from = selectedIndex === -1 ? unselectedAnchor : selectedIndex;
  const delta = direction === "down" ? pageSize : -pageSize;
  const targetIndex = Math.min(items.length - 1, Math.max(0, from + delta));
  return items[targetIndex];
}

export function movePaletteSelectionByPage(
  list: HTMLElement,
  direction: PalettePageDirection,
): void {
  const target = paletteRowOnePageAway(list, direction);
  if (target === null) return;
  target.dispatchEvent(pointerMoveEvent());
  target.scrollIntoView({ block: "nearest" });
}

export function handlePalettePageNavigation(
  event: KeyboardEvent,
  listRef: RefObject<HTMLDivElement | null>,
): boolean {
  if (event.key !== "PageDown" && event.key !== "PageUp") return false;

  event.preventDefault();
  const list = listRef.current;
  if (list !== null) {
    movePaletteSelectionByPage(list, event.key === "PageDown" ? "down" : "up");
  }
  return true;
}

/**
 * Rows that outrank every other match of a query they match: typing
 * "layout" means the two layout doors, not the tasks whose titles say it.
 */
const PRIMARY_ITEM_IDS: ReadonlyArray<string> = [
  "customize:layout",
  "customize:layout-settings",
];

export function paletteFilter(
  value: string,
  search: string,
  keywords: string[] | undefined,
): number {
  // Strip the leading scope prefix (`>`, `#`, `@`, `?`) before handing the
  // query to cmdk's fuzzy scorer so the prefix char doesn't leak into the
  // item's haystack. Empty query already returns 1 from `defaultFilter`.
  const parsed = parseScopePrefix(search);
  const query = parsed?.restQuery ?? search;
  const score = matchesOwnTexts(query, [value, ...(keywords ?? [])])
    ? boundedScore(value, query, keywords)
    : 0;
  if (score > 0 && PRIMARY_ITEM_IDS.some((id) => value.startsWith(`${id} `)))
    return 1 + score;
  if (score > 0 || keywords === undefined || !isPathLikeQuery(query)) {
    return score;
  }
  // Rescue an over-qualified PASTED path. command-score can't subsequence-match
  // a query that is longer/more-qualified than the candidate (an absolute or
  // repo-relative path pasted against the workspace-relative one), so file/diff
  // rows - whose keyword is the workspace-relative path - would vanish. Treat a
  // trailing-sub-path match as a top hit so the pasted file sorts to the top.
  return keywords.some((keyword) => matchesPathQuery(query, keyword)) ? 1 : 0;
}

/** How much of each text cmdk scores. Its time grows with the square of it. */
const SCORED_LENGTH = 160;
/** The score of a match past {@link SCORED_LENGTH}: listed, under the rest. */
const FAR_MATCH_SCORE = 0.0001;

/** cmdk's score of a row that matches, quick for a title of any length. */
function boundedScore(
  value: string,
  query: string,
  keywords: string[] | undefined,
): number {
  const texts = [value, ...(keywords ?? [])];
  if (texts.every((text) => text.length <= SCORED_LENGTH)) {
    return defaultFilter(value, query, keywords);
  }
  const [head, ...rest] = texts.map((text) => text.slice(0, SCORED_LENGTH));
  return defaultFilter(head, query, rest) || FAR_MATCH_SCORE;
}

/**
 * Whether each word of `query` is found in the row's own texts: whole in one of
 * them, or shortened ({@link abbreviates}) from the words of one of them, or
 * from its one-word aliases read together, so "bugreport" and "kbsc" find rows
 * filed under "bug", "report" and "keybindings", "shortcuts". An alias gives
 * two letters or more: single ones line up in almost any row.
 *
 * The scorer alone finds letters in order across all of them joined, from
 * inside a word too, so a row with many keywords matches almost any word and
 * shows nothing that says why.
 */
function matchesOwnTexts(
  query: string,
  fields: ReadonlyArray<string>,
): boolean {
  const lowered = fields.map((field) => field.toLowerCase());
  const words = fields.map(wordsOf);
  const aliases = words.flatMap((field) => (field.length === 1 ? field : []));
  return query
    .toLowerCase()
    .split(/\s+/)
    .every(
      (term) =>
        lowered.some((field) => field.includes(term)) ||
        words.some((field) =>
          wordsOf(term).every((part) => abbreviates(part, field, 1)),
        ) ||
        abbreviates(term, aliases, 2),
    );
}

/** The words of a label or a path, `camelCase` ones apart. */
function wordsOf(text: string): ReadonlyArray<string> {
  return text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 0);
}

/**
 * Whether `term` shortens some of `words`, in order: each word it takes from
 * gives its first letter, then more of its own in order, `least` in all or
 * more, so "cmpmenu" is "composer menu". One pass over the words, whatever
 * repeats in them: a palette asks this of every row at every keystroke.
 */
function abbreviates(
  term: string,
  words: ReadonlyArray<string>,
  least: number,
): boolean {
  // How many of the term's first letters the words so far can give.
  let given = new Set([0]);
  for (const word of words) {
    const next = new Set(given);
    for (const start of given) {
      if (word[0] !== term[start]) continue;
      let taken = start;
      for (const letter of word) {
        if (letter !== term[taken]) continue;
        taken += 1;
        if (taken - start >= least) next.add(taken);
      }
    }
    if (next.has(term.length)) return true;
    given = next;
  }
  return false;
}

/** The text a row is matched on: what cmdk scores as its value + keywords. */
export interface RankHaystack {
  readonly value: string;
  readonly keywords: ReadonlyArray<string>;
}

export function rankScore(haystack: RankHaystack, query: string): number {
  return paletteFilter(
    haystack.value.trim(),
    query,
    haystack.keywords.map((keyword) => keyword.trim()),
  );
}

/**
 * The rows that match `query`, best `paletteFilter` score first and ties in
 * the given order: the order cmdk's own filter produces for a fresh list.
 */
export function rankRows<T>(
  rows: ReadonlyArray<T>,
  query: string,
  haystack: (row: T) => RankHaystack,
): ReadonlyArray<T> {
  return rows
    .map((row, index) => ({
      row,
      index,
      score: rankScore(haystack(row), query),
    }))
    .filter((entry) => entry.score > 0)
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .map((entry) => entry.row);
}

export interface PaletteControllerArgs {
  readonly ctx: CommandContext;
  readonly resetQuery: () => void;
  readonly recordUse: (id: string) => void;
  readonly close: () => void;
}

export interface PaletteController {
  readonly activeSubpage: CommandSubpage | null;
  readonly runItem: (item: CommandItemShape) => void;
  readonly popSubpage: () => void;
  readonly resetStack: () => void;
}

/**
 * Owns the sub-page push/pop stack and item dispatch. Each palette surface
 * gets its own instance, so multiple inline openers keep independent state.
 */
export function usePaletteController(
  args: PaletteControllerArgs,
): PaletteController {
  const { ctx, resetQuery, recordUse, close } = args;
  const [subpageStack, setSubpageStack] = useState<
    ReadonlyArray<CommandSubpage>
  >([]);
  const activeSubpage =
    subpageStack.length > 0 ? subpageStack[subpageStack.length - 1] : null;

  const runItem = useCallback(
    (item: CommandItemShape) => {
      if (item.readDisabled?.() === true) return;
      if (item.subpage !== null) {
        const next = item.subpage;
        setSubpageStack((prev) => [...prev, next]);
        recordUse(item.id);
        resetQuery();
        return;
      }
      const analyticsCommand = analyticsCommandForItem(item);
      if (analyticsCommand !== null) {
        Analytics.getInstance().track(AnalyticsEvent.CommandExecuted, {
          command: analyticsCommand,
          source: "command_palette",
        });
      }
      void runCommandItem(item, ctx, { recordUse, close });
    },
    [ctx, recordUse, close, resetQuery],
  );

  const popSubpage = useCallback(() => {
    setSubpageStack((prev) => prev.slice(0, -1));
    resetQuery();
  }, [resetQuery]);

  const resetStack = useCallback(() => setSubpageStack([]), []);

  return { activeSubpage, runItem, popSubpage, resetStack };
}

function analyticsCommandForItem(
  item: CommandItemShape,
): AnalyticsCommand | null {
  if (item.id.startsWith("open:files:")) return "open_file";
  if (item.id.startsWith("open:diff:")) return "open_diff";
  if (item.id.startsWith("open:chats:")) return "open_chat";
  if (item.id.startsWith("open:artifacts:")) return "open_artifact";
  if (item.id.startsWith("open:terminals:")) return "open_terminal";
  if (item.id.startsWith("epic:")) return "open_task";
  if (item.id.startsWith("bot:")) return "open_bot";
  if (item.id.startsWith("nav:settings/")) return "open_settings";
  if (item.id === "help:report-issue") return "report_issue";
  if (item.actionId === "epic.new") return "create_task";
  if (item.actionId === "epic.duplicate-tab") return "duplicate_tab";
  if (item.actionId === "app.history.open") return "open_task";
  if (item.actionId === "app.terminal.new") return "open_terminal";
  return null;
}
