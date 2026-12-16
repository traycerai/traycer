import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Eye,
  FileCode,
  TextQuote,
  X,
  type LucideIcon,
} from "lucide-react";
import type {
  PrActivityItem,
  PrActivitySection,
  PrDetailCore,
  PrReviewState,
  PrReviewThread,
  PrReviewThreadsSection,
} from "@traycer/protocol/host/pr-schemas";
import {
  groupPrConversation,
  partitionThreadsByResolution,
  prReviewThreadAnchor,
  type PrConversationEntry,
  type PrReviewActivityItem,
} from "@/lib/pr/pr-conversation";
import type { PrQuoteTo } from "@/lib/pr/pr-quote";
import { buildPrReviewHunkPatch } from "@/lib/pr/pr-review-hunk";
import {
  DiffContentFrame,
  DiffContentPrimitive,
} from "@/components/diff/diff-content-primitive";
import { StartTruncatedText } from "@/components/ui/start-truncated-text";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { PrExternalGitHubLink } from "@/components/epic-canvas/pr/pr-external-github-link";
import {
  formatPrActorName,
  formatPrReviewStateLabel,
} from "@/lib/pr/pr-detail-projection";
import {
  PR_TONE_CHIP_CLASS,
  PR_TONE_TEXT_CLASS,
  prReviewStateTone,
} from "@/components/epic-canvas/pr/pr-detail-tone";
import { PrActorAvatar } from "@/components/epic-canvas/pr/pr-detail-avatar";
import { TraycerMarkdown } from "@/markdown/traycer-markdown";
import { useRelativeTimestamp } from "@/lib/relative-time";
import { cn } from "@/lib/utils";

/**
 * Conversation surfaces: the description and the Feedback feed.
 *
 * The shape here is a STACK OF CARDS, not GitHub's timeline. GitHub threads
 * every entry onto a 2px connector line through an avatar gutter, which buys
 * one thing - a visual claim that these events are one continuous sequence -
 * and costs a fixed 2.75rem indent on every row plus an avatar-sized column of
 * whitespace down the whole page. We do not need the claim: the entries are
 * already in order, and the feed is a triage inbox rather than a negotiation
 * transcript. Dropping the line returns the full column width to the text and
 * lets each entry be a self-contained card in the same language as the rest of
 * the app.
 */

const REVIEW_EVENT: Record<
  PrReviewState,
  { readonly sentence: string; readonly Icon: LucideIcon }
> = {
  approved: { sentence: "approved these changes", Icon: Check },
  changes_requested: { sentence: "requested changes", Icon: X },
  commented: { sentence: "reviewed", Icon: Eye },
  dismissed: { sentence: "dismissed a review", Icon: X },
  pending: { sentence: "started a review", Icon: Clock },
};

export function PrDetailDescriptionCard(props: {
  readonly core: PrDetailCore;
  readonly quoteDescription: PrQuoteTo<PrDetailCore> | null;
}): ReactNode {
  const body = props.core.body ?? "";
  return (
    <PrSurfaceCard
      tone="none"
      testId="pr-detail-description-section"
      header={
        <>
          <h2 className="min-w-0 flex-1 truncate text-ui-xs font-semibold tracking-wide text-muted-foreground uppercase">
            Description
          </h2>
          <PrQuoteAction
            quoted="the description"
            fact={props.core}
            quoteTo={props.quoteDescription}
            testId="pr-detail-description-quote"
          />
        </>
      }
    >
      <PrCardBody
        body={body}
        emptyBody="No description provided."
        density="card"
      />
    </PrSurfaceCard>
  );
}

/**
 * The Feedback tab: every comment and review body that has text, as cards,
 * with body-less review submissions folded into one-line events between them.
 */
export function PrDetailConversation(props: {
  readonly core: PrDetailCore;
  readonly activity: PrActivitySection;
  readonly reviewThreads: PrReviewThreadsSection;
  readonly quoteActivity: PrQuoteTo<PrActivityItem> | null;
  readonly quoteThread: PrQuoteTo<PrReviewThread> | null;
}): ReactNode {
  const { entries, orphanThreads } = groupPrConversation(
    props.activity.items,
    props.reviewThreads.threads,
  );
  if (entries.length === 0 && orphanThreads.length === 0) {
    return (
      <p
        className="rounded-xl border border-dashed border-border/60 py-10 text-center text-ui-sm text-muted-foreground/70"
        data-testid="pr-detail-conversation-empty"
      >
        No comments or reviews yet.
      </p>
    );
  }
  return (
    <div
      className="flex min-w-0 flex-col gap-3"
      data-testid="pr-detail-conversation"
    >
      {entries.map((entry) => (
        <PrConversationRow
          key={entry.key}
          entry={entry}
          quoteActivity={props.quoteActivity}
          quoteThread={props.quoteThread}
        />
      ))}
      {orphanThreads.length > 0 ? (
        <PrOrphanThreads
          threads={orphanThreads}
          quoteThread={props.quoteThread}
        />
      ) : null}
      {props.activity.isTruncated && props.core.prUrl !== null ? (
        <PrOlderOnGitHub
          href={props.core.prUrl}
          label="View older activity on GitHub"
        />
      ) : null}
      {props.reviewThreads.isTruncated && props.core.prUrl !== null ? (
        <PrOlderOnGitHub
          href={props.core.prUrl}
          label="View the remaining inline comments on GitHub"
        />
      ) : null}
    </div>
  );
}

function PrConversationRow(props: {
  readonly entry: PrConversationEntry;
  readonly quoteActivity: PrQuoteTo<PrActivityItem> | null;
  readonly quoteThread: PrQuoteTo<PrReviewThread> | null;
}): ReactNode {
  if (props.entry.kind === "event") {
    return (
      <PrReviewEventRow item={props.entry.item} repeats={props.entry.repeats} />
    );
  }
  const { item, threads } = props.entry;
  const verdict = item.kind === "review" ? item.state : null;
  return (
    <PrSurfaceCard
      tone={verdict === null ? "none" : prReviewStateTone(verdict)}
      testId="pr-detail-activity-item"
      header={
        <>
          <PrActorAvatar actor={item.author} size="sm" className="shrink-0" />
          <span className="min-w-0 truncate font-medium text-foreground">
            {formatPrActorName(item.author)}
          </span>
          {verdict !== null ? (
            <span
              className={cn(
                "shrink-0 rounded-full border px-1.5 text-ui-xs",
                PR_TONE_CHIP_CLASS[prReviewStateTone(verdict)],
              )}
            >
              {formatPrReviewStateLabel(verdict)}
            </span>
          ) : null}
          <span className="flex-1" aria-hidden />
          <PrRelativeTime timestamp={item.createdAt} />
          <PrQuoteAction
            quoted={`${formatPrActorName(item.author)}'s ${item.kind}`}
            fact={item}
            quoteTo={props.quoteActivity}
            testId="pr-detail-activity-quote"
          />
        </>
      }
    >
      {/* A review that posted findings but wrote no summary gets its findings
          and nothing else - "No content." beneath five real objections would
          be actively wrong. */}
      {item.body.trim().length > 0 || threads.length === 0 ? (
        <PrCardBody body={item.body} emptyBody="No content." density="card" />
      ) : null}
      {threads.length > 0 ? (
        <PrReviewThreadList threads={threads} quoteThread={props.quoteThread} />
      ) : null}
    </PrSurfaceCard>
  );
}

/**
 * A review's inline findings: open ones in full, resolved ones as one
 * collapsed row each.
 *
 * The split is the tab's whole premise - Feedback answers "what is blocking
 * this" - but a resolved finding keeps a one-line footprint naming the file it
 * pointed at, because "was this already dealt with?" is the next question a
 * reader asks and the file is usually enough to answer it.
 */
function PrReviewThreadList(props: {
  readonly threads: readonly PrReviewThread[];
  readonly quoteThread: PrQuoteTo<PrReviewThread> | null;
}): ReactNode {
  const { open, resolved } = partitionThreadsByResolution(props.threads);
  return (
    <div
      className="mt-3 flex min-w-0 flex-col gap-2 border-t border-border/50 px-4 pt-3 pb-3.5"
      data-testid="pr-detail-review-threads"
    >
      {open.map((thread) => (
        <PrReviewThreadCard
          key={thread.id}
          thread={thread}
          quoteThread={props.quoteThread}
          onCollapse={null}
        />
      ))}
      {resolved.map((thread) => (
        <PrResolvedThreadRow
          key={thread.id}
          thread={thread}
          quoteThread={props.quoteThread}
        />
      ))}
    </div>
  );
}

/**
 * A resolved finding: a collapsed row that expands in place into the full
 * thread card.
 *
 * Collapsed is a real unmount, not `<details>` CSS hiding: every expanded
 * thread mounts a diff renderer that parses and highlights its hunk off the
 * main thread, and a bot pass with fifteen resolved findings must not pay for
 * fifteen highlight jobs nobody has asked to see. Per-row expansion keeps the
 * bill itemised - opening one finding mounts one renderer.
 */
function PrResolvedThreadRow(props: {
  readonly thread: PrReviewThread;
  readonly quoteThread: PrQuoteTo<PrReviewThread> | null;
}): ReactNode {
  const [isOpen, setIsOpen] = useState(false);
  const swapRef = useRef<HTMLDivElement | null>(null);
  const movesFocus = useRef(false);
  // Toggling unmounts the control the keyboard was on - row and chevron are
  // different elements - so focus would fall back to <body> and the next Tab
  // would restart at the top of the page instead of entering the thread. Hand
  // focus to whichever control replaced it, found by the `aria-expanded` that
  // defines a disclosure and reached through the DOM rather than a ref crossing
  // into the card, which would read to the React Compiler as this card
  // touching a ref mid-render. Only on a toggle: the same effect runs on mount,
  // where stealing focus for every resolved row would be its own bug.
  useLayoutEffect(() => {
    if (!movesFocus.current) {
      return;
    }
    movesFocus.current = false;
    swapRef.current
      ?.querySelector<HTMLButtonElement>("button[aria-expanded]")
      ?.focus();
  }, [isOpen]);
  const anchor = prReviewThreadAnchor(props.thread);
  return (
    <div className="min-w-0" ref={swapRef}>
      {isOpen ? (
        <PrReviewThreadCard
          thread={props.thread}
          quoteThread={props.quoteThread}
          onCollapse={() => {
            movesFocus.current = true;
            setIsOpen(false);
          }}
        />
      ) : (
        <button
          type="button"
          onClick={() => {
            movesFocus.current = true;
            setIsOpen(true);
          }}
          aria-expanded={false}
          data-testid="pr-detail-resolved-thread"
          // muted-fill-ok: resolved-thread row paints on PrSurfaceCard bg-canvas section
          className="flex w-full min-w-0 items-center gap-2 rounded-lg border border-border/60 bg-muted/20 px-2.5 py-1.5 text-left opacity-70 transition-opacity hover:opacity-100 focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
        >
          <ChevronRight
            className="size-3.5 shrink-0 text-muted-foreground"
            aria-hidden
          />
          <StartTruncatedText className="min-w-0 flex-1 font-mono text-ui-xs text-foreground">
            {anchor.label}
          </StartTruncatedText>
          {/* muted-fill-ok: pill on the canvas-surface resolved row below */}
          <span className="shrink-0 rounded-full border border-transparent bg-muted/60 px-1.5 text-ui-xs text-muted-foreground">
            Resolved
          </span>
        </button>
      )}
    </div>
  );
}

/**
 * One finding: where it points, the hunk it points at, and the discussion.
 * `onCollapse` is non-null when the card was expanded from a resolved row - it
 * renders the chevron that folds the card back into that row.
 */
function PrReviewThreadCard(props: {
  readonly thread: PrReviewThread;
  readonly quoteThread: PrQuoteTo<PrReviewThread> | null;
  readonly onCollapse: (() => void) | null;
}): ReactNode {
  const { thread } = props;
  const anchor = prReviewThreadAnchor(thread);
  const hidden = thread.totalCommentCount - thread.comments.length;
  return (
    <div
      className={cn(
        // muted-fill-ok: thread card sits in PrSurfaceCard bg-canvas section, not a card/popover
        "min-w-0 rounded-lg border border-border/60 bg-muted/20",
        thread.isResolved && "opacity-70",
      )}
      data-testid="pr-detail-review-thread"
      data-resolved={thread.isResolved}
    >
      <div className="group/header flex min-w-0 items-center gap-2 border-b border-border/50 px-2.5 py-1.5">
        {props.onCollapse === null ? (
          <FileCode
            className="size-3.5 shrink-0 text-muted-foreground"
            aria-hidden
          />
        ) : (
          // The only way to fold the card back, so the hit target has to clear
          // a fingertip - negative margin buys it without moving the chevron.
          <button
            type="button"
            onClick={props.onCollapse}
            aria-expanded
            aria-label={`Collapse the resolved thread on ${anchor.label}`}
            className="-m-1.5 shrink-0 rounded p-1.5 text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
          >
            <ChevronDown className="size-3.5" aria-hidden />
          </button>
        )}
        <StartTruncatedText className="min-w-0 flex-1 font-mono text-ui-xs text-foreground">
          {anchor.label}
        </StartTruncatedText>
        {thread.isOutdated ? (
          <TooltipWrapper
            label={
              anchor.isOriginal
                ? "The line this points at has moved or gone; showing its position in the reviewed commit."
                : "This thread refers to an earlier version of the file."
            }
            side="top"
            sideOffset={6}
            align="center"
          >
            {/* muted-fill-ok: pill inside the canvas-surface thread card below */}
            <span className="shrink-0 rounded-full border border-transparent bg-muted/60 px-1.5 text-ui-xs text-muted-foreground">
              Outdated
            </span>
          </TooltipWrapper>
        ) : null}
        {thread.isResolved ? (
          // muted-fill-ok: pill inside the canvas-surface thread card below
          <span className="shrink-0 rounded-full border border-transparent bg-muted/60 px-1.5 text-ui-xs text-muted-foreground">
            Resolved
          </span>
        ) : null}
        <PrQuoteAction
          quoted={`the inline comment on ${anchor.label}`}
          fact={thread}
          quoteTo={props.quoteThread}
          testId="pr-detail-thread-quote"
        />
      </div>
      <PrReviewThreadHunk thread={thread} />
      <div className="flex min-w-0 flex-col divide-y divide-border/40">
        {thread.comments.map((comment) => (
          <div key={comment.id} className="min-w-0">
            <div className="flex min-w-0 items-center gap-1.5 px-2.5 pt-2 text-ui-xs text-muted-foreground">
              <PrActorAvatar
                actor={comment.author}
                size="sm"
                className="shrink-0"
              />
              <span className="min-w-0 truncate font-medium text-foreground">
                {formatPrActorName(comment.author)}
              </span>
              <span className="flex-1" aria-hidden />
              <PrRelativeTime timestamp={comment.createdAt} />
            </div>
            <PrCardBody
              body={comment.body}
              emptyBody="No content."
              density="inline"
            />
          </div>
        ))}
        {hidden > 0 ? (
          <p className="px-2.5 py-1.5 text-ui-xs text-muted-foreground/70">
            {hidden} more {hidden === 1 ? "reply" : "replies"} on GitHub.
          </p>
        ) : null}
      </div>
    </div>
  );
}

/**
 * The lines a finding points at, through the app's own diff renderer.
 *
 * This used to be a `<pre>` of the raw hunk: no gutter, one flat colour for
 * added, removed, and context alike, so the reader had to decode `+`/`-`
 * prefixes by eye to see what the comment was even about. It is a diff, and
 * every other diff in the app is rendered by the same pipeline - reusing it
 * costs one adapter and buys tones, syntax highlighting, and line numbers that
 * agree with the file.
 */
function PrReviewThreadHunk(props: {
  readonly thread: PrReviewThread;
}): ReactNode {
  const { thread } = props;
  const hunk = useMemo(() => buildPrReviewHunkPatch(thread), [thread]);
  if (hunk === null) return null;
  return (
    <div
      className="min-w-0 border-b border-border/50 bg-card"
      data-testid="pr-detail-thread-hunk"
      data-line-numbers={hunk.lineNumbers}
    >
      <DiffContentFrame
        sizing="content"
        banner={null}
        scrollContainerRef={null}
        onScroll={null}
        fileIdentity={null}
      >
        <DiffContentPrimitive
          patch={hunk.patch}
          cacheScope={`pr-review-thread:${thread.id}`}
          mode="unified"
          wordWrap
          backgrounds
          lineNumbers={hunk.lineNumbers}
          indicatorStyle="bars"
          fileHeaders={false}
          isEmptyFile={false}
        />
      </DiffContentFrame>
    </div>
  );
}

/**
 * Findings whose review is not in this frame - it fell out of the review
 * window, or the cached fact predates review ids. Grouped rather than dropped:
 * an unresolved finding is exactly what this tab is for.
 */
function PrOrphanThreads(props: {
  readonly threads: readonly PrReviewThread[];
  readonly quoteThread: PrQuoteTo<PrReviewThread> | null;
}): ReactNode {
  return (
    <PrSurfaceCard
      tone="none"
      testId="pr-detail-orphan-threads"
      header={
        <span className="min-w-0 truncate font-medium text-foreground">
          Inline comments
        </span>
      }
    >
      <PrReviewThreadList
        threads={props.threads}
        quoteThread={props.quoteThread}
      />
    </PrSurfaceCard>
  );
}

/** A review that left no text: one line, never a card. */
function PrReviewEventRow(props: {
  readonly item: PrReviewActivityItem;
  readonly repeats: number;
}): ReactNode {
  const event = REVIEW_EVENT[props.item.state];
  const tone = prReviewStateTone(props.item.state);
  return (
    <div
      className="flex min-w-0 items-center gap-2 px-1 text-ui-xs text-muted-foreground"
      data-testid="pr-detail-activity-event"
      data-repeats={props.repeats}
    >
      <event.Icon
        className={cn("size-3.5 shrink-0", PR_TONE_TEXT_CLASS[tone])}
        aria-hidden
      />
      <PrActorAvatar actor={props.item.author} size="sm" className="shrink-0" />
      <span className="min-w-0 truncate">
        <span className="font-medium text-foreground">
          {formatPrActorName(props.item.author)}
        </span>{" "}
        {event.sentence}
        {props.repeats > 1 ? ` · ${props.repeats}×` : ""}
      </span>
      <span className="flex-1" aria-hidden />
      <PrRelativeTime timestamp={props.item.createdAt} />
    </div>
  );
}

/**
 * The one card shell every conversation surface uses: a muted header rail and
 * a body. `tone` tints only the border, so an approval or an objection is
 * legible at a glance without the body becoming a coloured panel.
 */
function PrSurfaceCard(props: {
  readonly tone: "ok" | "fail" | "pending" | "none";
  readonly testId: string;
  readonly header: ReactNode;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <section
      data-testid={props.testId}
      className={cn(
        "min-w-0 overflow-hidden rounded-xl border bg-canvas",
        props.tone === "ok" && "border-success/25",
        props.tone === "fail" && "border-destructive/30",
        props.tone === "pending" && "border-warning/25",
        props.tone === "none" && "border-border/60",
      )}
    >
      {/* muted-fill-ok: PrSurfaceCard header band paints on that section own bg-canvas */}
      <div className="group/header flex min-w-0 items-center gap-2 border-b border-border/50 bg-muted/25 px-3 py-2 text-ui-xs text-muted-foreground">
        {props.header}
      </div>
      {props.children}
    </section>
  );
}

/**
 * `density` is the difference between a card that owns its column and a body
 * nested two borders deep inside one. The nested case has to line up with a
 * 2.5-unit header rail above it; card padding there reads as a text block that
 * drifted right of everything around it.
 */
function PrCardBody(props: {
  readonly body: string;
  readonly emptyBody: string;
  readonly density: "card" | "inline";
}): ReactNode {
  return (
    <div
      className={cn(
        "min-w-0",
        props.density === "card" ? "px-4 py-3.5" : "px-2.5 pt-1.5 pb-2",
      )}
    >
      {props.body.trim().length === 0 ? (
        <p className="text-ui-sm text-muted-foreground/70 italic">
          {props.emptyBody}
        </p>
      ) : (
        <TraycerMarkdown
          className={null}
          proseSize="compact"
          components={null}
          remarkPlugins={null}
          rehypePlugins={null}
          quotable={false}
          isStreaming={false}
        >
          {props.body}
        </TraycerMarkdown>
      )}
    </div>
  );
}

/**
 * Hover-revealed on pointer, always present for keyboard and screen readers.
 * With no recipient in the task it is disabled rather than hidden - a missing
 * button reads as "this cannot be quoted". The tooltip names the recipient,
 * since a quote leaves its chat closed and nothing else on the tab says where
 * it went.
 */
function PrQuoteAction<Fact>(props: {
  /** What the label says is quoted: "the description". */
  readonly quoted: string;
  readonly fact: Fact;
  readonly quoteTo: PrQuoteTo<Fact> | null;
  readonly testId: string;
}): ReactNode {
  const { quoteTo } = props;
  const label =
    quoteTo === null
      ? `Quote ${props.quoted}`
      : `Quote ${props.quoted} to ${quoteTo.recipientTitle}`;
  return (
    <TooltipWrapper
      label={label}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <button
        type="button"
        onClick={quoteTo === null ? undefined : () => quoteTo.quote(props.fact)}
        disabled={quoteTo === null}
        aria-label={label}
        data-testid={props.testId}
        className={cn(
          "shrink-0 rounded p-1 text-muted-foreground/0 transition-colors",
          "group-hover/header:text-muted-foreground hover:text-foreground",
          "focus-visible:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none",
          "disabled:pointer-events-none disabled:opacity-50",
        )}
      >
        <TextQuote className="size-3.5" aria-hidden />
      </button>
    </TooltipWrapper>
  );
}

/**
 * "…and N older on GitHub" - the escape hatch out of a truncated section.
 * Routed through {@link PrExternalGitHubLink} like every other GitHub anchor
 * on these surfaces.
 */
export function PrOlderOnGitHub(props: {
  readonly href: string;
  readonly label: string;
}): ReactNode {
  return (
    <PrExternalGitHubLink
      href={props.href}
      className="self-start px-1 text-ui-xs text-primary hover:underline"
      testId="pr-older-on-github"
    >
      {props.label}
    </PrExternalGitHubLink>
  );
}

/**
 * A timestamp carries its own type treatment.
 *
 * It used to inherit, which meant every call site had to remember to size and
 * mute it - and the one that forgot rendered a comment's date at body size in
 * body colour, so the same "9 Jul" appeared twice in one card at two sizes.
 * A date is metadata wherever it appears here, so it looks like metadata
 * wherever it appears.
 */
export function PrRelativeTime(props: {
  readonly timestamp: number;
}): ReactNode {
  const label = useRelativeTimestamp(props.timestamp);
  return (
    <span
      className="shrink-0 text-ui-xs whitespace-nowrap text-muted-foreground"
      data-testid="pr-relative-time"
    >
      {label}
    </span>
  );
}
