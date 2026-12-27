import { parseHttpUrl } from "@/lib/browser-view/browser-tab-display";
import { useCourierChatScope } from "./courier-chat-scope";
import type { ChatMessage } from "@/stores/composer/chat-store";
import type { ReactNode } from "react";
import { ChevronDown, ChevronRight, ArrowUpRight } from "lucide-react";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import { ExternalProviderMark } from "@/components/task-bots/external-provider-mark";
import { ConnectorPostMark } from "@/components/chat/segments/connector-post-mark";
import {
  externalSenderName,
  slackSenderName,
} from "@/components/chat/external-sender-label";
import { computeInitials } from "@/lib/auth/compute-initials";
import { useOpenLink } from "@/lib/links/open-link";
import { cn } from "@/lib/utils";
import { useSetActivityGroupOpen } from "@/stores/chats/activity-group-open-store-context";
import { courierClockLabel } from "./courier-time-label";
import { OutsideFoldBoxContext } from "./outside-fold-box";
import { conversationId } from "./outside-fold-open";
import type {
  ActivityItem,
  Conversation,
  OutsidePart,
} from "./outside-activity";
import { useOpenActivityTab } from "./outside-activity-tab";

function ActivityHeader({ item }: { readonly item: ActivityItem }): ReactNode {
  const { open, line } = item;
  const setOpen = useSetActivityGroupOpen();
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <div
      data-testid="outside-fold"
      data-find-skip=""
      className="@container/activity relative isolate flex items-center gap-2 max-sm:mr-[48px] max-sm:gap-0"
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
        className="flex h-11 min-w-0 items-center gap-1.5 rounded-sm p-0.5 @min-[42rem]/activity:h-6 text-ui-xs text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring pointer-coarse:min-h-11"
      >
        {line.providers.slice(0, 3).map((provider) => (
          <ExternalProviderMark key={provider} provider={provider} />
        ))}
        <span className="flex max-h-10 min-w-0 flex-wrap items-center gap-x-3 overflow-hidden leading-5 @min-[42rem]/activity:flex-nowrap">
          <span className="max-w-36 min-w-0 truncate font-medium text-foreground @min-[42rem]/activity:max-w-none">
            {line.name}
          </span>
          {line.counts.map((count) => {
            const status =
              count.endsWith("not sent") || count.endsWith("in progress");
            return (
              <span
                key={count}
                className={cn(
                  "relative inline-flex items-center gap-1 whitespace-nowrap",
                  status &&
                    (count.endsWith("not sent")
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

function writerOf(model: ChatMessage | null, group: Conversation): string {
  const incoming = model?.externalMessage;
  if (incoming)
    return incoming.webhook?.name ?? externalSenderName(incoming.sender);
  if (model?.slackMessage) return slackSenderName(model.slackMessage);
  return group.name;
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
    "bg-emerald-500/20",
    "bg-violet-500/20",
    "bg-orange-500/20",
    "bg-pink-500/20",
  ];
  let hash = 0;
  for (const letter of writer)
    hash = (hash * 31 + letter.charCodeAt(0)) % colors.length;
  return colors[hash];
}

function previewText(model: ChatMessage | null, first: OutsidePart) {
  const incoming = model?.externalMessage;
  const post = postOf(first);
  return (
    incoming?.webhook?.title ??
    incoming?.event?.title ??
    post?.text ??
    post?.files.join(", ") ??
    model?.content
  );
}

function preview(group: Conversation) {
  const first = group.parts.find((part) => part.arrival) ?? group.parts[0];
  const model = first.row.kind === "hydrated" ? first.row.model : null;
  const sent = group.parts.findLast((part) => part.post?.status === "posted");
  const text = previewText(model, first);
  const answer = sent && sent !== first ? postOf(sent) : null;
  return {
    writer: writerOf(model, group),
    text,
    answer: answer?.text ?? answer?.files.join(", "),
    url: partUrl(first),
    at: first.at,
  };
}

export function ConversationPreview(props: {
  readonly group: Conversation;
  readonly expanded: boolean;
  readonly toggle: () => void;
  readonly heading: boolean;
}): ReactNode {
  const { group, expanded, heading, toggle } = props;
  const { writer, text, answer, url, at } = preview(group);
  const Chevron = expanded ? ChevronDown : ChevronRight;
  const openLink = useOpenLink();
  return (
    <div data-find-skip="" className="min-w-0 text-ui-sm">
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
        className="grid w-full min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-px rounded-md p-1.5 text-left hover:bg-foreground/5 focus-visible:ring-1 focus-visible:ring-ring"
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
        <span className="truncate">
          <b className="font-semibold">{writer}</b> {text}
        </span>
        <span className="flex items-center gap-1.5 text-ui-xs text-muted-foreground">
          {courierClockLabel(at)}
          <Chevron aria-hidden className="size-3" />
        </span>
        {answer || group.active ? (
          <span
            className={cn(
              "col-start-2 truncate",
              group.active ? "text-info-foreground" : "text-muted-foreground",
            )}
          >
            {group.active ? "In progress" : answer}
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

function MoreActivity({ item }: { readonly item: ActivityItem }): ReactNode {
  const open = useOpenActivityTab();
  const { line, content } = item;
  if (content.kind !== "more") return null;
  const button =
    "flex w-full items-center gap-1.5 rounded-md p-1.5 text-ui-sm text-muted-foreground hover:bg-foreground/5 hover:text-foreground";
  return (
    <div data-find-skip="">
      {content.all ? (
        <button
          type="button"
          className={button}
          onClick={() => open(line, line.answered ? "answered" : "all")}
        >
          {line.answered && line.complete
            ? `Show all ${String(line.answered)} answered`
            : "Show all"}
          <ChevronRight className="size-3" aria-hidden />
        </button>
      ) : null}
      {line.unanswered ? (
        <button
          type="button"
          className={button}
          onClick={() => open(line, "unanswered")}
        >
          {line.complete
            ? `${String(line.unanswered)} not answered`
            : "Not answered"}
          <ChevronRight className="size-3" aria-hidden />
        </button>
      ) : null}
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
  const setOpen = useSetActivityGroupOpen();
  const { content, first, last, line } = item;
  if (content.kind === "head") return <ActivityHeader item={item} />;
  return (
    <div
      data-testid="outside-fold-box"
      className={cn(
        "flex min-w-0 flex-col border-x border-border/60 bg-muted/30 px-2",
        first && "mt-1 rounded-t-lg border-t pt-2",
        last && "rounded-b-lg border-b pb-2",
      )}
    >
      {content.kind === "preview" ? (
        <ConversationPreview
          group={content.group}
          heading={content.heading}
          expanded={content.expanded}
          toggle={() =>
            setOpen(
              conversationId(line.id, content.group.id),
              !content.expanded,
            )
          }
        />
      ) : null}
      {content.kind === "more" ? <MoreActivity item={item} /> : null}
      {content.kind === "thread" ? (
        <OutsideConversationMessage message={message} group={content.group}>
          {children}
        </OutsideConversationMessage>
      ) : null}
    </div>
  );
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
      ? group.parts.map(partUrl).find(Boolean)
      : null;
  const part = group.parts.find(
    (p) => p.row.kind === "hydrated" && p.row.model === message,
  );
  const openLink = useOpenLink();
  return (
    <OutsideFoldBoxContext value={{ first: true, last: true, titled: true }}>
      <div className="mr-1.5 ml-9 flex min-w-0 flex-col gap-1 border-l py-1 pl-3">
        {part && scope && message.role === "assistant" ? (
          <div className="flex gap-2 text-ui-xs text-muted-foreground">
            <b className="font-semibold text-foreground">{scope.botName}</b>
            {courierClockLabel(part.at)}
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
    </OutsideFoldBoxContext>
  );
}
