import {
  CircleCheck,
  CircleDot,
  CircleSlash,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  type LucideIcon,
} from "lucide-react";
import type { ReactElement } from "react";

import type {
  GithubIssueMentionRow,
  GithubMentionRepository,
  GithubMentionRow,
  GithubMentionSection,
  GithubPullRequestMentionRow,
} from "@traycer/protocol/host/mention-schemas";

import { PR_STATE_TINT_CLASS } from "@/components/worktree/worktree-pr-state-palette";
import {
  formatPrBaseFromHead,
  prChecksSummary,
} from "@/lib/pr/pr-list-projection";
import { REVIEW_DECISION_LABEL } from "@/lib/pr/pr-review-decision-label";
import type {
  GithubMentionAttachment,
  MentionPreview,
  MentionPreviewFact,
} from "@/lib/composer/types";
import { formatCompactRelativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";

import { isDefaultGithubMentionHost } from "@traycer/protocol/common/github-mention-host";
import {
  foldGithubIdentitySegment,
  githubMentionToken,
} from "@traycer/protocol/common/github-mention-identity";
import { MENU_ICON_CLASS } from "./mention-entry-display";

/**
 * Re-export the protocol’s rendering-independent identity helpers so GUI
 * callers can use one module.
 */
export {
  githubMentionToken,
  githubMentionTokenPrefix,
  githubMentionTokenReference,
} from "@traycer/protocol/common/github-mention-identity";

/**
 * Reuse the PR panel’s glyphs and contrast-tested tints across the sidebar and
 * preview. Extend that palette for drafts and issues.
 *
 * Draft is not a PR *state* on the wire - it is a flag on an open PR, and
 * `issue-not-planned` is the same shape: a closed issue's `stateReason`.
 */
export type GithubMentionDisplayState =
  | "open"
  | "draft"
  | "merged"
  | "closed"
  | "issue-open"
  | "issue-closed"
  | "issue-not-planned";

/** How much of `host/owner/repo` a row must print to be unambiguous in scope. */
export type GithubRepositoryQualification =
  | "none"
  | "repo"
  | "owner-repo"
  | "host-owner-repo";

const STATE_ICON: Readonly<Record<GithubMentionDisplayState, LucideIcon>> = {
  open: GitPullRequest,
  draft: GitPullRequestDraft,
  merged: GitMerge,
  closed: GitPullRequestClosed,
  "issue-open": CircleDot,
  "issue-closed": CircleCheck,
  "issue-not-planned": CircleSlash,
};

const STATE_TINT: Readonly<Record<GithubMentionDisplayState, string>> = {
  open: PR_STATE_TINT_CLASS.open,
  // Mute drafts because they are not ready for attention.
  draft: "text-muted-foreground",
  merged: PR_STATE_TINT_CLASS.merged,
  closed: PR_STATE_TINT_CLASS.closed,
  "issue-open": PR_STATE_TINT_CLASS.open,
  // A closed issue is resolved, not rejected - purple (the "landed" colour
  // merged PRs already use) rather than the red that means "closed unmerged".
  // Reserve this tint for completed or unspecified closures.
  "issue-closed": PR_STATE_TINT_CLASS.merged,
  // Mute dismissals because red suggests failure.
  "issue-not-planned": "text-muted-foreground",
};

const STATE_LABEL: Readonly<Record<GithubMentionDisplayState, string>> = {
  open: "Open",
  draft: "Draft",
  merged: "Merged",
  closed: "Closed",
  "issue-open": "Open",
  "issue-closed": "Closed",
  "issue-not-planned": "Closed (not planned)",
};

export function githubMentionDisplayState(
  row: GithubMentionRow,
): GithubMentionDisplayState {
  if (row.kind === "issue") {
    if (row.state === "open") return "issue-open";
    // The wire reason is free-form. Treat null as legacy or missing data and
    // infer dismissal only from an explicit non-completed reason.
    if (row.stateReason !== null && row.stateReason !== "completed") {
      return "issue-not-planned";
    }
    return "issue-closed";
  }
  if (row.state === "open" && row.isDraft) return "draft";
  return row.state;
}

export function githubMentionRowIcon(row: GithubMentionRow): ReactElement {
  const state = githubMentionDisplayState(row);
  const Icon = STATE_ICON[state];
  return (
    <Icon
      className={cn(MENU_ICON_CLASS, STATE_TINT[state])}
      aria-label={STATE_LABEL[state]}
    />
  );
}

export function githubMentionCategoryIcon(
  section: GithubMentionSection,
): ReactElement {
  const Icon = section === "pull-requests" ? GitPullRequest : CircleDot;
  return <Icon className={MENU_ICON_CLASS} aria-hidden />;
}

/**
 * Qualify non-default hosts to distinguish identical coordinates across chips,
 * previews and menu descriptions. Omit github.com for byte stability with
 * githubMentionToken.
 */
export function githubMentionReference(row: GithubMentionRow): string {
  const reference = `${row.owner}/${row.repo}#${row.number}`;
  // Share the serializer’s case-insensitive default-host check.
  return isDefaultGithubMentionHost(row.githubHost)
    ? reference
    : `${row.githubHost}/${reference}`;
}

/**
 * Use the shortest unambiguous label in scope. Forks can share a name and
 * separate hosts can even share owner/repo, so repository count alone cannot
 * determine the label.
 */
export function githubRepositoryQualification(
  identity: {
    readonly githubHost: string;
    readonly owner: string;
    readonly repo: string;
  },
  repositories: ReadonlyArray<GithubMentionRepository> | null,
): GithubRepositoryQualification {
  // Live search can show hits before scope resolves. Use owner/repo until we
  // know whether shorter labels collide.
  if (repositories === null) return "owner-repo";
  if (repositories.length <= 1) return "none";
  // Folded per segment: the row is API-cased while the scope's entries carry
  // the remote's user-typed casing, so a verbatim compare under-counts the
  // collisions and fails to escalate - the one job this function has.
  const sharingName = repositories.filter(
    (repository) =>
      foldGithubIdentitySegment(repository.repo) ===
      foldGithubIdentitySegment(identity.repo),
  );
  if (sharingName.length <= 1) return "repo";
  const sharingOwner = sharingName.filter(
    (repository) =>
      foldGithubIdentitySegment(repository.owner) ===
      foldGithubIdentitySegment(identity.owner),
  );
  return sharingOwner.length <= 1 ? "owner-repo" : "host-owner-repo";
}

/** The repository name at that qualification; empty string for `none`. */
export function githubRepositoryQualifiedName(
  row: GithubMentionRow,
  qualification: GithubRepositoryQualification,
): string {
  switch (qualification) {
    case "none":
      return "";
    case "repo":
      return row.repo;
    case "owner-repo":
      return `${row.owner}/${row.repo}`;
    case "host-owner-repo":
      return `${row.githubHost}/${row.owner}/${row.repo}`;
  }
}

/**
 * The row's trailing muted segment: `repo · 2h`, or just `2h` when the whole
 * scope is one repository and naming it every row would say nothing.
 */
export function githubMentionRowTrailing(
  row: GithubMentionRow,
  repositories: ReadonlyArray<GithubMentionRepository> | null,
  now: number,
): string {
  const age = formatCompactRelativeTime(row.updatedAt, now);
  const name = githubRepositoryQualifiedName(
    row,
    githubRepositoryQualification(row, repositories),
  );
  return name === "" ? age : `${name} · ${age}`;
}

/**
 * The preview card. Rendered from the CACHED row only - highlighting a row
 * never fetches, so every fact here is one the catalog already carried.
 *
 * A fact with nothing to say is OMITTED rather than rendered blank: a PR whose
 * checks have not reported yet should not show an empty "Checks" line, because
 * a labelled blank reads as "zero" rather than as "not known".
 */
export function githubMentionPreview(
  row: GithubMentionRow,
  now: number,
): MentionPreview {
  return {
    kind: "card",
    title: row.title,
    subtitle: githubMentionReference(row),
    facts:
      row.kind === "pull-request"
        ? pullRequestFacts(row, now)
        : issueFacts(row, now),
  };
}

function pullRequestFacts(
  row: GithubPullRequestMentionRow,
  now: number,
): ReadonlyArray<MentionPreviewFact> {
  const checks = prChecksSummary(row.checksRollup);
  return [
    { label: "State", value: STATE_LABEL[githubMentionDisplayState(row)] },
    // Share GitHub’s base ← head direction with the PR panel.
    ...(row.baseRefName === null && row.headRefName === null
      ? []
      : [{ label: "Branch", value: formatPrBaseFromHead(row) }]),
    // Use the panel’s worst-check wording.
    ...(checks === null ? [] : [{ label: "Checks", value: checks.label }]),
    ...(row.reviewDecision === null
      ? []
      : [
          {
            label: "Review",
            value: REVIEW_DECISION_LABEL[row.reviewDecision],
          },
        ]),
    ...authorFact(row),
    { label: "Updated", value: formatCompactRelativeTime(row.updatedAt, now) },
  ];
}

function issueFacts(
  row: GithubIssueMentionRow,
  now: number,
): ReadonlyArray<MentionPreviewFact> {
  const assignees = row.assignees.map((actor) => actor.login).join(", ");
  return [
    { label: "State", value: STATE_LABEL[githubMentionDisplayState(row)] },
    ...(row.labels.length === 0
      ? []
      : [{ label: "Labels", value: row.labels.join(", ") }]),
    ...(assignees.length === 0
      ? []
      : [{ label: "Assignees", value: assignees }]),
    ...authorFact(row),
    { label: "Updated", value: formatCompactRelativeTime(row.updatedAt, now) },
  ];
}

function authorFact(row: GithubMentionRow): ReadonlyArray<MentionPreviewFact> {
  const author = row.author;
  if (author === null) return [];
  return [{ label: "Author", value: author.login }];
}

/**
 * Qualify the chip label for this scope. Omit state from the tooltip because it
 * can change after insertion.
 */
export function githubMentionAttachmentFromRow(
  row: GithubMentionRow,
  repositories: ReadonlyArray<GithubMentionRepository> | null,
): GithubMentionAttachment {
  const name = githubRepositoryQualifiedName(
    row,
    githubRepositoryQualification(row, repositories),
  );
  return {
    kind: "mention",
    contextType:
      row.kind === "pull-request" ? "github_pull_request" : "github_issue",
    path: githubMentionToken(row),
    pathKind: null,
    relPath: null,
    absolutePath: null,
    workspacePath: null,
    label: name === "" ? `#${row.number}` : `${name}#${row.number}`,
    description: `${githubMentionReference(row)} · ${row.title}`,
    githubHost: row.githubHost,
    organizationLogin: row.owner,
    repositoryName: row.repo,
    issueNumber: row.number,
    url: row.url,
  };
}
