import { useState } from "react";
import type { ChatRecordSummaryV116 } from "@traycer/protocol/host/epic/chat-records";

import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  useChatTitleSearch,
  type ChatTitleSearch,
  type ChatTitleSearchMore,
  type ChatTitleSearchScope,
} from "@/hooks/chats/use-chat-title-search";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import type { TaskChatRole } from "@/lib/bots-in-tasks/classify-task-chat";
import {
  chatSuggestionEntries,
  type MentionFlowStep,
  type MentionMenuEntry,
  type MentionStepChromeStatus,
} from "@/lib/composer/mentions";
import {
  chatSearchMoreEntry,
  chatSearchRetryEntry,
} from "@/lib/composer/mentions/chat-search-rows";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

import type { ComposerPickerCommit } from "./composer-picker-store";
import {
  chatTitleMentionHits,
  type ChatMentionSearchList,
  type HeldTaskChats,
} from "./task-bot-mention-entries";

/** The @-menu's chat rows a title search gives its current text. */
export interface ChatMentionSearch {
  /**
   * Whether `rows` stand in the held chat rows' place. Otherwise the menu
   * lists the held rows, which it matches itself, and `rows` is empty.
   */
  readonly replacesHeld: boolean;
  /** The matches in the host's order, then the row that acts on the search. */
  readonly rows: ReadonlyArray<MentionMenuEntry>;
  /** How many of `rows` are matches. */
  readonly matches: number;
  /** The first page is still to come. */
  readonly loading: boolean;
  /** A further page is on its way. */
  readonly fetching: boolean;
  /** The matches are not yet the whole answer for this text. */
  readonly unsettled: boolean;
  /** The notice under the rows once the search failed. */
  readonly status: MentionStepChromeStatus | null;
}

interface ChatMentionSearchPlan {
  readonly list: ChatMentionSearchList;
  readonly roles: ReadonlyArray<TaskChatRole> | null;
  readonly scopes: ReadonlyArray<ChatTitleSearchScope>;
  readonly failedLabel: string;
  readonly retryLabel: string;
}

/**
 * What each list asks. Bots and Threads list only the unarchived chats their
 * categories hold; root and Workers read the archived ones after them.
 */
const SEARCH_PLANS: Readonly<
  Record<ChatMentionSearchList, ChatMentionSearchPlan>
> = {
  root: {
    list: "root",
    roles: null,
    scopes: ["exclude", "only"],
    failedLabel: "Couldn’t search bots, threads, and workers.",
    retryLabel: "Retry search",
  },
  bots: {
    list: "bots",
    roles: ["bot"],
    scopes: ["exclude"],
    failedLabel: "Couldn’t load bots.",
    retryLabel: "Retry",
  },
  threads: {
    list: "threads",
    roles: ["thread"],
    scopes: ["exclude"],
    failedLabel: "Couldn’t load threads.",
    retryLabel: "Retry",
  },
  workers: {
    list: "workers",
    roles: null,
    scopes: ["exclude", "only"],
    failedLabel: "Couldn’t load workers.",
    retryLabel: "Retry",
  },
};

const NO_SCOPES: ReadonlyArray<ChatTitleSearchScope> = [];
/** The notice in the chat rows' place while the text is longer than a search may be. */
const TOO_LONG_LABEL =
  "Shorten your search to find bots, threads, and workers.";
const HELD: ChatMentionSearch = {
  replacesHeld: false,
  rows: [],
  matches: 0,
  loading: false,
  fetching: false,
  unsettled: false,
  status: null,
};

/**
 * The @-menu's chat rows for typed text on a host that answers title
 * searches: at root, and on the Bots, Threads and Workers steps. Empty text,
 * another step, and a host that answers no title search keep the held rows.
 * Text longer than a search may be shows no chat row, only a notice to
 * shorten it.
 *
 * A changed text takes the earlier matches back at once; the search asks
 * once typing pauses, and its request is cancelled when the text changes
 * again or the menu closes. Each opening of the menu asks afresh.
 */
export function useChatTitleMentionSearch(input: {
  readonly active: boolean;
  /** The menu's current opening, fresh each time it opens. */
  readonly opening: ComposerPickerCommit | null;
  readonly step: MentionFlowStep;
  readonly query: string;
  /** Empty where the composer has no task. */
  readonly epicId: string;
  readonly currentChatId: string | null;
  readonly handle: OpenEpicStoreHandle | null;
  /** The task's chats as the menu read them when it opened. */
  readonly held: HeldTaskChats | null;
  readonly limit: number;
}): ChatMentionSearch {
  const { active, opening, step, epicId, currentChatId, handle, held } = input;
  const plan = active ? planOf(step) : null;
  // Counted during render, as React documents for state that follows a value:
  // one opening can follow another with no closed render between.
  const [openings, setOpenings] = useState({ opening, count: 0 });
  if (openings.opening !== opening) {
    setOpenings({ opening, count: openings.count + 1 });
  }
  const viewerUserId = useCloudChatViewerId();
  const search = useChatTitleSearch({
    client: useEpicSessionHostClient(),
    epicId,
    viewerUserId,
    sessionFence: handle?.store.getState().ingestFenceIdentity ?? null,
    text: plan === null ? "" : input.query,
    listsEmptyText: false,
    opening: openings.count,
    roles: plan === null ? null : plan.roles,
    scopes: plan === null ? NO_SCOPES : plan.scopes,
    limit: input.limit,
  });
  if (plan === null) return HELD;
  return servedSearch(search, plan, (rows) =>
    held === null
      ? []
      : chatSuggestionEntries(
          chatTitleMentionHits({
            held,
            text: input.query,
            rows,
            list: plan.list,
            viewerUserId,
            epicId,
            currentChatId,
          }),
        ),
  );
}

/** What `step` searches for typed text, `null` for a step with no chats. */
function planOf(step: MentionFlowStep): ChatMentionSearchPlan | null {
  if (step.kind === "root") return SEARCH_PLANS.root;
  switch (step.providerId) {
    case "bots":
    case "threads":
    case "workers":
      return SEARCH_PLANS[step.providerId];
    default:
      return null;
  }
}

function servedSearch(
  search: ChatTitleSearch,
  plan: ChatMentionSearchPlan,
  hits: (
    rows: ReadonlyArray<ChatRecordSummaryV116>,
  ) => ReadonlyArray<MentionMenuEntry>,
): ChatMentionSearch {
  switch (search.kind) {
    case "unserved":
    case "idle":
      return HELD;
    case "unsearchable":
      // Nothing is asked, so nothing is settled: the held rows would answer
      // for titles the host was never asked about.
      return {
        replacesHeld: true,
        rows: [],
        matches: 0,
        loading: false,
        fetching: false,
        unsettled: true,
        status: { label: TOO_LONG_LABEL, busy: false },
      };
    case "loading":
      return {
        replacesHeld: true,
        rows: [],
        matches: 0,
        loading: true,
        fetching: false,
        unsettled: true,
        status: null,
      };
    case "failed":
      return {
        replacesHeld: true,
        rows: [chatSearchRetryEntry(plan.retryLabel, once(search.retry))],
        matches: 0,
        loading: false,
        fetching: false,
        unsettled: true,
        status: { label: plan.failedLabel, busy: false },
      };
    case "ready": {
      const matches = hits(search.rows);
      const { more } = search;
      return {
        replacesHeld: true,
        rows:
          more.kind === "none"
            ? matches
            : [...matches, chatSearchMoreEntry(continuation(more))],
        matches: matches.length,
        loading: false,
        fetching: more.kind === "loading",
        unsettled: more.kind !== "none",
        // The matches before the failed page stay, and the row after them
        // asks that page again.
        status:
          more.kind === "failed"
            ? { label: plan.failedLabel, busy: false }
            : null,
      };
    }
  }
}

/**
 * What the row after the matches does: load the next page, nothing while it
 * loads, or ask the failed page again.
 */
function continuation(
  more: Exclude<ChatTitleSearchMore, { readonly kind: "none" }>,
): () => void {
  switch (more.kind) {
    case "available":
      return more.load;
    case "loading":
      return () => undefined;
    case "failed":
      return once(more.retry);
  }
}

/** `run`, asked once: a second activation of the same row is ignored. */
function once(run: () => void): () => void {
  let asked = false;
  return () => {
    if (asked) return;
    asked = true;
    run();
  };
}
