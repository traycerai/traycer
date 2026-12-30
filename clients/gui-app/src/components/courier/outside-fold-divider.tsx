import { useCheckingPosts } from "./use-checking-posts";
import { parseHttpUrl } from "@/lib/browser-view/browser-tab-display";
import { markdownToPlainText } from "@/lib/markdown/markdown-to-plain-text";
import { useCourierChatScope } from "./courier-chat-scope";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { Fragment, type ReactNode } from "react";
import { ChevronDown, ChevronRight, ArrowUpRight } from "lucide-react";
import type { ConnectorPostStamp } from "@traycer/protocol/persistence/epic/outside-conversation";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import { ExternalProviderMark } from "@/components/task-bots/external-provider-mark";
import {
  ConnectorPostMark,
  FailedPostActions,
} from "@/components/chat/segments/connector-post-mark";
import {
  externalSenderName,
  externalSenderOwnName,
  slackSenderName,
} from "@/components/chat/external-sender-label";
import { webhookRequestParts } from "@/components/chat/segments/webhook/webhook-request-parts";
import { formatCount } from "@/lib/format-count";
import { computeInitials } from "@/lib/auth/compute-initials";
import { useOpenLink } from "@/lib/links/open-link";
import { cn } from "@/lib/utils";
import { useSetActivityGroupOpen } from "@/stores/chats/activity-group-open-store-context";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import {
  formatFullTimestamp,
  formatMessageTime,
  hasRenderableMessageTime,
} from "@/lib/relative-time";
import { CourierCardRunTime } from "./courier-bubble-stamp";
import { OutsideConversationContext } from "./outside-conversation-context";
import { conversationId } from "./outside-fold-open";
import {
  conversationPreviewParts,
  type ActivityItem,
  type ActivityCard,
  type ActivityLine,
  type ActivityPreview,
  type Conversation,
  type OutsidePart,
} from "./outside-activity";
import {
  useOpenActivityTab,
  useOpenPlaceActivityTab,
} from "./outside-activity-tab";

function isFailure(count: string): boolean {
  return count === "Not sent" || count.endsWith(" not sent");
}

function phoneCountOrder(count: string): string {
  if (isFailure(count)) return "@max-md/activity:order-first";
  if (count.endsWith("in progress") || count.endsWith(" held"))
    return "@max-md/activity:order-1";
  if (count.endsWith("resolved")) return "@max-md/activity:order-2";
  return "@max-md/activity:order-3";
}

function ActivityHeader({ item }: { readonly item: ActivityItem }): ReactNode {
  const { open, line } = item;
  useCheckingPosts(line);
  const setOpen = useSetActivityGroupOpen();
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <div
      data-testid="outside-fold"
      data-find-skip=""
      className="@container/activity relative isolate flex items-center gap-2 max-sm:mr-12 max-sm:gap-0"
    >
      <span
        aria-hidden
        className="h-px min-w-1 flex-1 bg-border/60 max-sm:hidden"
      />
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(line.id, !open)}
        aria-label={[line.name, ...line.counts].join(" · ")}
        className="flex h-11 min-w-0 items-center gap-1.5 rounded-sm p-0.5 @max-md/activity:w-full @max-md/activity:flex-wrap @max-md/activity:content-start @max-md/activity:gap-y-0 @min-[42rem]/activity:h-6 text-ui-xs text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring pointer-coarse:min-h-11"
      >
        {line.providers.slice(0, 3).map((provider) => (
          <ExternalProviderMark key={provider} provider={provider} inline />
        ))}
        <span className="flex max-h-10 min-w-0 flex-wrap items-center gap-x-3 overflow-hidden leading-5 @max-md/activity:contents @min-[42rem]/activity:flex-nowrap">
          <span className="max-w-36 min-w-0 truncate font-medium text-foreground @max-md/activity:h-5 @max-md/activity:max-w-none @max-md/activity:flex-1 @max-md/activity:text-left @max-md/activity:leading-5 @min-[42rem]/activity:max-w-none">
            {line.name}
          </span>
          <span className="contents @max-md/activity:order-last @max-md/activity:flex @max-md/activity:h-5 @max-md/activity:w-full @max-md/activity:flex-wrap @max-md/activity:gap-x-3 @max-md/activity:overflow-hidden @max-md/activity:leading-5">
            {line.counts.map((count) => {
              const status = isFailure(count) || count.endsWith("in progress");
              return (
                <span
                  key={count}
                  className={cn(
                    "relative inline-flex items-center gap-1 whitespace-nowrap",
                    phoneCountOrder(count),
                    status &&
                      (isFailure(count)
                        ? "text-destructive"
                        : "text-info-foreground"),
                  )}
                >
                  <span
                    aria-hidden
                    className="absolute -left-3 w-3 text-center text-muted-foreground"
                  >
                    ·
                  </span>
                  {status ? (
                    <span className="size-1.5 rounded-full bg-current" />
                  ) : null}
                  {count}
                </span>
              );
            })}
          </span>
        </span>
        <Chevron className="size-3 shrink-0" aria-hidden />
      </button>
      <span
        aria-hidden
        className="h-px min-w-1 flex-1 bg-border/60 max-sm:hidden"
      />
    </div>
  );
}

function postOf(part: OutsidePart) {
  if (!part.post || part.row.kind !== "hydrated") return null;
  const segment = part.row.model.segments.find(
    (s) => s.id === part.post?.blockId,
  );
  return segment?.kind === "tool" || segment?.kind === "text"
    ? (segment.connectorPost ?? null)
    : null;
}

function writerOf(model: ChatMessage | null, fallback: string): string {
  const incoming = model?.externalMessage;
  if (incoming)
    return incoming.webhook?.name ?? externalSenderName(incoming.sender);
  if (model?.slackMessage) return slackSenderName(model.slackMessage);
  return fallback;
}

function partUrl(part: OutsidePart) {
  const incoming =
    part.row.kind === "hydrated" ? part.row.model.externalMessage : undefined;
  const url = incoming?.place?.url ?? incoming?.event?.url ?? postOf(part)?.url;
  return url && parseHttpUrl(url)?.protocol === "https:" ? url : null;
}

function avatarColor(writer: string): string {
  const colors = [
    "bg-info/30",
    "bg-success/20",
    "bg-primary/20",
    "bg-warning/20",
  ];
  let hash = 0;
  for (const letter of writer)
    hash = (hash * 31 + letter.charCodeAt(0)) % colors.length;
  return colors[hash];
}

function postPreview(post: ConnectorPostStamp): string {
  const text = post.text ?? "";
  // Text with no words of its own, such as an image alone, shows as written.
  return markdownToPlainText(text).trim() || post.files.join(", ") || text;
}

// People outside write plain text, so their words stay as written.
function previewText(
  part: OutsidePart,
  model: ChatMessage | null,
): string | undefined {
  const incoming = model?.externalMessage;
  if (incoming?.webhook) return webhookRequestParts(incoming.webhook).title;
  if (incoming?.event) return incoming.event.title;
  const post = postOf(part);
  if (post) return postPreview(post);
  return model?.content;
}

function conversationStatus(group: Conversation, answer: string | undefined) {
  if (group.held) return "Held";
  return group.active ? "In progress" : answer;
}

function preview(group: Conversation) {
  const { first, reply } = conversationPreviewParts(group);
  const model = first.row.kind === "hydrated" ? first.row.model : null;
  const answer = reply && postOf(reply);
  return {
    writer: writerOf(model, group.name),
    text: previewText(first, model),
    answer: answer ? postPreview(answer) : undefined,
    url: partUrl(first),
    first,
  };
}

function ActivityClock({
  part,
  className,
}: {
  readonly part: OutsidePart;
  readonly className?: string;
}): ReactNode {
  // Keep the line on its arrival day. A delayed message can show an earlier date.
  if (part.row.kind === "placeholder") return null;
  const at = part.row.model.externalMessage?.occurredAt ?? part.at;
  if (!hasRenderableMessageTime(at)) return null;
  return (
    <TooltipWrapper
      label={formatFullTimestamp(at)}
      side="top"
      sideOffset={6}
      align="end"
    >
      <time className={className} dateTime={new Date(at).toISOString()}>
        {formatMessageTime(at, part.at)}
      </time>
    </TooltipWrapper>
  );
}

// In a narrow column the writer and clock share the first row. The message
// gets the full second row, including the space below the clock.
function PreviewWords({
  writer,
  text,
}: {
  readonly writer: string;
  readonly text: string | undefined;
}): ReactNode {
  return (
    <span className="min-w-0 flex-1 truncate @max-xs/preview:contents">
      <b className="truncate font-semibold text-foreground">{writer}</b>{" "}
      {text ? (
        <span className="col-start-2 -col-end-1 row-start-2 contents truncate text-foreground/80 @max-xs/preview:block">
          {text}
        </span>
      ) : null}
    </span>
  );
}

export function ConversationPreview(props: {
  readonly group: Conversation;
  readonly expanded: boolean;
  readonly toggle: () => void;
  readonly heading: boolean;
}): ReactNode {
  const { group, expanded, heading, toggle } = props;
  const { writer, text, answer, url, first } = preview(group);
  const Chevron = expanded ? ChevronDown : ChevronRight;
  const openLink = useOpenLink();
  return (
    <div data-find-skip="" className="@container/preview min-w-0 text-ui-sm">
      {heading ? (
        <div className="flex items-center gap-1.5 px-1.5 pt-1.5 pb-1 text-ui-xs text-muted-foreground">
          <ExternalProviderMark provider={group.provider} />
          <span className="truncate font-semibold text-foreground">
            {group.name}
          </span>
          {url ? (
            <button
              type="button"
              className="ml-auto"
              aria-label={`Open in ${connectorProviderLabel(group.provider)}`}
              onClick={(event) => void openLink(url, "app", event)}
            >
              <ArrowUpRight className="size-3.5" />
            </button>
          ) : null}
        </div>
      ) : null}
      <button
        type="button"
        onClick={toggle}
        aria-expanded={expanded}
        className="grid w-full min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-px @max-xs/preview:gap-x-1.5 rounded-md p-1.5 text-left hover:bg-foreground/5 focus-visible:ring-1 focus-visible:ring-ring"
      >
        <span
          aria-hidden
          className={cn(
            "grid size-5 place-items-center rounded-full text-overline font-semibold",
            avatarColor(writer),
          )}
        >
          {computeInitials(writer, "")}
        </span>
        <PreviewWords writer={writer} text={text} />
        <span className="flex items-center gap-1.5 text-ui-xs text-muted-foreground">
          <ActivityClock part={first} />
          <Chevron aria-hidden className="size-3" />
        </span>
        {answer || group.active || group.held ? (
          <span
            className={cn(
              "col-start-2 truncate @max-xs/preview:-col-end-1",
              group.active ? "text-info-foreground" : "text-muted-foreground",
            )}
          >
            {conversationStatus(group, answer)}
          </span>
        ) : null}
      </button>
      {expanded
        ? null
        : group.parts.map((part) => {
            const post = postOf(part);
            return post?.status === "failed" && !post.dismissed && part.post ? (
              <div key={part.post.blockId} className="pl-7">
                <ConnectorPostMark post={post} blockId={part.post.blockId} />
              </div>
            ) : null;
          })}
    </div>
  );
}

function CardHeading({
  group,
  part,
}: {
  readonly group: Conversation;
  readonly part: OutsidePart | null;
}): ReactNode {
  return (
    <span className="flex min-w-0 items-center gap-2">
      {group.provider ? (
        <ExternalProviderMark provider={group.provider} />
      ) : null}
      <span className="truncate font-semibold">{group.name}</span>
      {part === null ? null : (
        <ActivityClock
          part={part}
          className="relative z-10 ml-auto shrink-0 text-ui-xs text-muted-foreground"
        />
      )}
    </span>
  );
}

function FailureActions({
  failure,
}: {
  readonly failure: OutsidePart;
}): ReactNode {
  const post = postOf(failure);
  if (!failure.post || post?.status !== "failed" || post.dismissed) return null;
  return (
    <span className="relative shrink-0" data-mobile-shell-touch-scope="">
      <FailedPostActions blockId={failure.post.blockId} post={post} />
    </span>
  );
}

function FailureWords({
  recipient,
}: {
  readonly recipient: OutsidePart | undefined;
}): ReactNode {
  const sender =
    recipient?.row.kind === "hydrated"
      ? recipient.row.model.externalMessage?.sender
      : undefined;
  const name = sender && externalSenderOwnName(sender);
  return (
    <span
      role="alert"
      className="min-w-0 flex-1 text-foreground/80 wrap-anywhere"
    >
      {name ? (
        <>
          The answer to <b className="font-semibold">{name}</b> was not sent
        </>
      ) : (
        "A message was not sent"
      )}
    </span>
  );
}

function CardMessage({
  part,
  single,
}: {
  readonly part: OutsidePart;
  readonly single: boolean;
}): ReactNode {
  const scope = useCourierChatScope();
  if (part.row.kind === "placeholder")
    // Match the avatar or heading row, plus the second line in a narrow preview.
    return (
      <span
        className={cn(
          "flex w-2/3 items-center",
          single
            ? "h-5.5 @max-xs/preview:col-span-full @max-xs/preview:h-[calc(1.375rem+1px+1lh)]"
            : "h-lh @max-xs:h-[2lh]",
        )}
      >
        <span className="h-3 w-full rounded-sm bg-foreground/10" />
      </span>
    );
  const model = part.row.model;
  const writer = writerOf(model, scope?.botName ?? "Bot");
  let text: string | undefined;
  if (part.arrival || (part.post && part.answers === undefined))
    text = previewText(part, model);
  else if (part.post?.status === "posted") text = "Sent";
  if (!single)
    return (
      <span className="w-full truncate text-foreground/80">
        <b className="font-medium text-foreground @max-xs:block @max-xs:truncate">
          {writer}
        </b>{" "}
        {text}
      </span>
    );
  return (
    <>
      <span
        aria-hidden
        className={cn(
          "grid size-5.5 shrink-0 place-items-center rounded-full text-overline font-semibold",
          avatarColor(writer),
        )}
      >
        {computeInitials(writer, "")}
      </span>
      <PreviewWords writer={writer} text={text} />
    </>
  );
}

function PlaceCard({
  card,
  line,
}: {
  readonly card: ActivityCard;
  readonly line: ActivityLine;
}): ReactNode {
  const open = useOpenPlaceActivityTab();
  const { group, counts, rows } = card;
  const { latest, failure } = rows[0];
  return (
    <div className="relative flex min-w-0 flex-col gap-1.5 rounded-xl border bg-foreground/3 px-3.5 py-3 transition-colors hover:bg-foreground/6">
      <button
        type="button"
        onClick={() => open(line, group)}
        className="flex min-w-0 flex-col gap-1.5 text-left outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-1 focus-visible:after:ring-ring"
      >
        <CardHeading group={group} part={latest} />
        {counts.length ? (
          <span className="text-ui-xs text-muted-foreground">
            {counts.map((count, i) => (
              <Fragment key={count}>
                {i > 0 ? " · " : null}
                <span
                  className={cn(
                    "whitespace-nowrap",
                    isFailure(count) && "text-destructive",
                    count.endsWith("in progress") && "text-info-foreground",
                  )}
                >
                  {count}
                </span>
              </Fragment>
            ))}
          </span>
        ) : null}
        {failure ? null : <CardMessage part={latest} single={false} />}
      </button>
      {failure ? (
        <div className="flex min-w-0 items-center gap-2">
          <FailureWords recipient={failure.recipient} />
          <FailureActions failure={failure} />
        </div>
      ) : null}
    </div>
  );
}

function ConversationCardRow({
  row,
  line,
  expanded,
}: {
  readonly row: ActivityPreview;
  readonly line: ActivityLine;
  readonly expanded: boolean;
}): ReactNode {
  const setOpen = useSetActivityGroupOpen();
  const { latest, group, failure } = row;
  return (
    <div className="@container/preview flex min-w-0 items-center gap-2">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setOpen(conversationId(line.id, group.id), !expanded)}
        className={cn(
          "flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-1.5 py-1.75 text-left outline-none hover:bg-foreground/5 focus-visible:ring-1 focus-visible:ring-ring pointer-coarse:min-h-11",
          !failure &&
            "@max-xs/preview:grid @max-xs/preview:grid-cols-[auto_minmax(0,1fr)_auto] @max-xs/preview:gap-y-px @max-xs/preview:gap-x-1.5",
        )}
      >
        {failure ? (
          <FailureWords recipient={failure.recipient} />
        ) : (
          <>
            <CardMessage part={latest} single />
            {group.held || group.active ? (
              <span
                className={cn(
                  "shrink-0 text-ui-xs @max-sm:sr-only",
                  group.active
                    ? "text-info-foreground"
                    : "text-muted-foreground",
                )}
              >
                {conversationStatus(group, undefined)}
              </span>
            ) : null}
            <ActivityClock
              part={latest}
              className="shrink-0 text-right text-ui-xs whitespace-nowrap text-muted-foreground tabular-nums"
            />
          </>
        )}
      </button>
      {failure && !expanded ? <FailureActions failure={failure} /> : null}
    </div>
  );
}

function ActivityCards({
  line,
  content,
}: {
  readonly line: ActivityLine;
  readonly content: Extract<ActivityItem["content"], { kind: "preview" }>;
}): ReactNode {
  const open = useOpenActivityTab();
  const { cards, expanded, more } = content;
  const first = cards[0];
  const showAll = more ? (
    <button
      type="button"
      onClick={() => open(line, "all")}
      className="w-fit rounded-sm px-1.5 pt-1.5 text-ui-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring pointer-coarse:min-h-11"
    >
      {line.complete && line.count
        ? `Show all ${formatCount(line.count)}`
        : "Show all"}
    </button>
  ) : null;
  return (
    <div
      data-testid="outside-activity-cards"
      data-find-skip=""
      className="@container min-w-0 text-ui-sm"
    >
      {cards.length === 1 ? (
        <div className="flex min-w-0 flex-col gap-0.5 rounded-xl border bg-foreground/3 px-2 pt-3 pb-2.5">
          <div className="px-1.5 pb-1.5">
            <CardHeading group={first.group} part={null} />
          </div>
          {first.rows.map((row) => (
            <ConversationCardRow
              key={row.group.id}
              line={line}
              row={row}
              expanded={expanded.has(row.group.id)}
            />
          ))}
          {showAll}
        </div>
      ) : (
        <>
          <div className="grid min-w-0 grid-cols-1 gap-2.5 @xl:grid-cols-2">
            {cards.map((card) => (
              <PlaceCard key={card.group.place} card={card} line={line} />
            ))}
          </div>
          {showAll}
        </>
      )}
    </div>
  );
}

export function OutsideActivityRow({
  item,
  children,
  message,
}: {
  readonly item: ActivityItem;
  readonly message: ChatMessage;
  readonly children: ReactNode;
}): ReactNode {
  const { content, line } = item;
  switch (content.kind) {
    case "head":
      return <ActivityHeader item={item} />;
    case "preview":
      return <ActivityCards line={line} content={content} />;
    case "thread":
      return (
        <OutsideConversationMessage message={message} group={content.group}>
          {children}
        </OutsideConversationMessage>
      );
  }
}

function conversationLink(group: Conversation): string | null {
  for (const part of group.parts) {
    const url = partUrl(part);
    if (!url) continue;
    // An event card already links to its incident or issue.
    if (
      part.row.kind === "hydrated" &&
      part.row.model.externalMessage?.event?.url === url
    )
      return null;
    return url;
  }
  return null;
}

export function OutsideConversationMessage({
  message,
  group,
  children,
}: {
  readonly group: Conversation;
  readonly message: ChatMessage;
  readonly children: ReactNode;
}): ReactNode {
  const scope = useCourierChatScope();
  const last = group.parts.at(-1)?.row;
  const url =
    last?.kind === "hydrated" && last.model === message
      ? conversationLink(group)
      : null;
  const part = group.parts.find(
    (p) => p.row.kind === "hydrated" && p.row.model === message,
  );
  const openLink = useOpenLink();
  return (
    <OutsideConversationContext value>
      <div className="@container/thread min-w-0">
        <div className="mr-1.5 ml-9 flex min-w-0 flex-col gap-1 border-l py-1 pl-3 @max-xs/thread:mx-0 @max-xs/thread:pl-1.5">
          {part && scope && message.role === "assistant" ? (
            // The reply’s hover actions rise above it. Keep the clock clear of their buttons.
            <div className="flex flex-wrap gap-x-2 text-ui-xs text-muted-foreground md:pointer-fine:mb-4 wrap-anywhere">
              <b className="font-semibold text-foreground">{scope.botName}</b>
              <CourierCardRunTime time={part} className="tabular-nums" />
            </div>
          ) : null}
          {children}
          {url ? (
            <button
              type="button"
              className="flex w-fit items-center gap-1 text-ui-xs text-muted-foreground hover:text-foreground"
              onClick={(event) => void openLink(url, "app", event)}
            >
              Open in {connectorProviderLabel(group.provider)}
              <ArrowUpRight aria-hidden className="size-3" />
            </button>
          ) : null}
        </div>
      </div>
    </OutsideConversationContext>
  );
}
