import type {
  GithubMentionRepository,
  GithubMentionSection,
} from "@traycer/protocol/host/mention-schemas";
import type {
  PrSourceNotice,
  PrSourceStatus,
} from "@traycer/protocol/host/pr-schemas";

import type { GithubMentionFilter } from "./github-mention-rows";
import type { MentionStepChrome, MentionStepChromeStatus } from "./step-chrome";

// Keep banner, notice and empty-state decisions pure so tests can exercise
// them independently of query hooks.

// A sweep can wait 8 s behind gh, pause about 1 s, then take another
// 8 s. Keep the spinner up long enough to cover all three.
export const GITHUB_MENTION_REFRESH_TIMEOUT_MS = 20_000;

export const GITHUB_MENTION_SEARCHING_LABEL = "Searching GitHub…";

// A rejection supplies no new banner, notice or freshness data. Once
// search settles, show an error even over cached rows and offer Refresh.
export const GITHUB_MENTION_ERRORED_LABEL = "Couldn't reach GitHub.";

// Distinct from "no matching pull requests" on purpose: one says the search
// came back empty, the other says there was never anything to search.
export const GITHUB_MENTION_EMPTY_SCOPE_LABEL =
  "No GitHub repositories found in this task's folders.";

export interface GithubMentionChromeInput {
  readonly section: GithubMentionSection;
  /** Reuse the row and query scope key (host, epic, folders) in the
   *  refresh button's remount key. */
  readonly scopeKey: string;
  /** Null in the landing composer; only decides where stickiness is keyed. */
  readonly epicId: string | null;
  /** The host's resolved scope, never inferred from the rows. */
  readonly repositories: ReadonlyArray<GithubMentionRepository>;
  /** Already reconciled against `repositories` by the caller. */
  readonly selected: GithubMentionFilter;
  /** False until the host has answered at all for this scope. */
  readonly scopeResolved: boolean;
  readonly sourceStatus: PrSourceStatus;
  readonly catalogNotice: PrSourceNotice | null;
  readonly searchNotice: PrSourceNotice | null;
  readonly freshnessAt: number | null;
  /**
   * The live search's own status, or null when no search has answered.
   *
   * Separate from `sourceStatus` because the two reads reach GitHub by
   * different routes: the catalog is cache-only and the search is not, so the
   * search can discover `gh-unavailable` while the catalog is still serving a
   * perfectly good cached list.
   */
  readonly searchSourceStatus: PrSourceStatus | null;
  readonly checking: boolean;
  readonly searching: boolean;
  /** The catalog or search rejected without even a degraded reply. */
  readonly errored: boolean;
  readonly onRefresh: () => Promise<void>;
}

export function githubMentionChromeFor(
  input: GithubMentionChromeInput,
): MentionStepChrome {
  // A cached catalog can still succeed after gh disappears. The live search
  // may be the first to report it unavailable.
  const ghUnavailable =
    input.sourceStatus === "gh-unavailable" ||
    input.searchSourceStatus === "gh-unavailable";
  return {
    refresh: {
      onRefresh: input.onRefresh,
      refreshing: input.checking,
      // Scope AND section: both catalogs are refreshed by the same button
      // shape, and stepping between them is as much a target change as
      // detaching a folder.
      targetKey: `${input.scopeKey}\x1f${input.section}`,
      label:
        input.section === "pull-requests"
          ? "Refresh pull requests"
          : "Refresh issues",
      timeoutMs: GITHUB_MENTION_REFRESH_TIMEOUT_MS,
    },
    freshness: { updatedAt: input.freshnessAt, checking: input.checking },
    notice: noticeFor(input, ghUnavailable),
    filter: {
      section: input.section,
      epicId: input.epicId,
      repositories: input.repositories,
      selected: input.selected,
    },
    banner: ghUnavailable
      ? { kind: "gh-unavailable", section: input.section }
      : null,
    appendedStatus: appendedStatusFor(input),
    emptyLabel: emptyLabelFor(input),
  };
}

/**
 * Missing or signed-out gh needs the banner. Suppress even a stray notice
 * because a countdown cannot fix it. Otherwise prefer the catalog notice
 * for host-wide pauses, including budget limits reported as rate-limited
 * with retryAt.
 */
function noticeFor(
  input: GithubMentionChromeInput,
  ghUnavailable: boolean,
): PrSourceNotice | null {
  if (ghUnavailable) return null;
  return input.catalogNotice ?? input.searchNotice;
}

/**
 * Suppress the empty verdict while searching or after failure. Retries
 * keep the spinner active until the search settles. Show a final failure
 * without spinning even when cached rows remain visible.
 */
function appendedStatusFor(
  input: GithubMentionChromeInput,
): MentionStepChromeStatus | null {
  if (input.searching) {
    return { label: GITHUB_MENTION_SEARCHING_LABEL, busy: true };
  }
  if (input.errored) {
    return { label: GITHUB_MENTION_ERRORED_LABEL, busy: false };
  }
  return null;
}

/** Only a resolved scope can establish that no repositories exist. */
function emptyLabelFor(input: GithubMentionChromeInput): string | null {
  if (!input.scopeResolved) return null;
  if (input.repositories.length > 0) return null;
  return GITHUB_MENTION_EMPTY_SCOPE_LABEL;
}
