import type { GithubMentionRow } from "@traycer/protocol/host/mention-schemas";

import { isDefaultGithubMentionHost } from "./github-mention-host";

/*
 * The durable IDENTITY of a GitHub mention, separated from how one is drawn.
 *
 * Host and GUI previews rebuild missing paths with the same identity rules.
 * Keep the host/mention-schemas import type-only. Host modules can import
 * common/, so a runtime dependency back to host/ risks an import cycle.
 */

/**
 * The fold every GitHub identity comparison runs on, exported on its own for
 * the comparisons that are per-FIELD rather than whole-identity: the GUI's
 * display qualification and its popover labels count name collisions one
 * segment at a time, and a verbatim segment compare there under-counts across
 * the same two provenances the row key exists to reconcile.
 */
export function foldGithubIdentitySegment(value: string): string {
  return value.toLowerCase();
}

/** `github-pr:` / `github-issue:` - the prefix `segments.ts` also recognizes. */
export function githubMentionTokenPrefix(row: GithubMentionRow): string {
  return row.kind === "pull-request" ? "github-pr" : "github-issue";
}

/**
 * The durable identity of an inserted GitHub mention.
 *
 * The path doubles as the node ID, attachment deduplication key and
 * sent-message lookup key. Include enterprise hosts to distinguish matching
 * issue numbers in otherwise identical repositories. Omit github.com so
 * stored tokens still match new ones. `segments.ts` accepts both forms.
 *
 * Fold host, owner and repo like the row key so casing changes between
 * cached and live data cannot duplicate an attachment. Preserve display
 * spelling separately.
 */
export function githubMentionToken(row: GithubMentionRow): string {
  return `${githubMentionTokenPrefix(row)}:${githubMentionTokenReference(row)}`;
}

/**
 * Picker rows and restored nodes without a path must share this builder.
 * The default-host comparison ignores case so GitHub.com stays unqualified.
 */
export function githubMentionTokenReference(identity: {
  readonly githubHost: string;
  readonly owner: string;
  readonly repo: string;
  readonly number: number;
}): string {
  const reference = `${foldGithubIdentitySegment(identity.owner)}/${foldGithubIdentitySegment(identity.repo)}#${identity.number}`;
  return isDefaultGithubMentionHost(identity.githubHost)
    ? reference
    : `${foldGithubIdentitySegment(identity.githubHost)}/${reference}`;
}
