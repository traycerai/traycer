import { createContext, type ReactNode } from "react";
import type {
  ChatTreeBotEntry,
  ChatTreeBotRef,
  ChatTreeHeading,
} from "./chat-tree-rows";

/**
 * The Bots panel's layout of the chat tree: the panel's bots, each drawn by
 * the panel, with their threads and workers under them as the tree's own
 * rows (menus, drag, keyboard and all), in one list. `null` - every other
 * mount - draws the tree as it always has.
 *
 * The panel owns the search box, and hands the tree its query while it
 * searches (`searchQuery`): the tree then lists the chats that match, under
 * the bots that hold them.
 */
export interface ChatTreeBotsLayout {
  /** The person's own bots, then teammates', in the panel's order. */
  readonly bots: readonly ChatTreeBotEntry[];
  /** The archived bots, as the panel lists them. */
  readonly archivedBots: readonly string[];
  /**
   * Whether the archived bots are listed. While they are not, one is listed
   * only for a worker under it that the tree still shows.
   */
  readonly showArchivedBots: boolean;
  /**
   * Every worker is listed. Otherwise only the failed ones are, each with the
   * rows above it.
   */
  readonly showWorkers: boolean;
  /**
   * With `showWorkers`: only the workers that work, wait on the person or
   * have failed, each with the rows above it.
   */
  readonly workingOnly: boolean;
  /** The task's failed workers: listed under any filter, and tagged. */
  readonly failedIds: ReadonlySet<string>;
  /** The panel's query while it searches; empty while it does not. */
  readonly searchQuery: string;
  /** Told how many chats match the query, while it searches. */
  readonly onSearchRows: ((count: number) => void) | null;
  /** The panel's scroller, which the list is drawn in. */
  readonly scrollElement: HTMLDivElement | null;
  readonly renderBot: (bot: ChatTreeBotRef) => ReactNode;
  readonly renderHeading: (
    heading: ChatTreeHeading,
    count: number,
  ) => ReactNode;
}

export const ChatTreeBotsLayoutContext =
  createContext<ChatTreeBotsLayout | null>(null);

const NO_FAILED_IDS: ReadonlySet<string> = new Set();

/** The workers whose rows carry the failure tag: none outside the Bots panel. */
export const ChatTreeFailedIdsContext =
  createContext<ReadonlySet<string>>(NO_FAILED_IDS);
