import { use, type ReactNode } from "react";
import { ActivityTabContentContext } from "@/components/courier/outside-activity-context";
import {
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Paperclip,
  X,
} from "lucide-react";
import type { ConnectorPostStamp } from "@traycer/protocol/persistence/epic/outside-conversation";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import { firstLineOf } from "./tool-row-display";
import { markdownToPlainTextBlocks } from "@/lib/markdown/markdown-to-plain-text";
import { useCourierDisclosure } from "@/components/courier/use-courier-disclosure";
import {
  useCardFind,
  useOpenedByFind,
} from "@/stores/chats/chat-find-force-store-context";
import { cn } from "@/lib/utils";
import { ConversationWords } from "@/components/chat/conversation-words";
import { outsideBotName, useOutsideBot } from "@/components/chat/outside-bot";
import {
  useChatTileSession,
  type ChatTileSessionValue,
} from "@/components/chat/chat-tile-session-context";
import {
  activityFailureText,
  canRetryPost,
  postDeliveryText,
  postFindUnitId,
  postPlaceName,
  postPlaceNumber,
} from "@/components/chat/segments/connector-post-words";
import { NumberedPlace } from "@/components/chat/numbered-place";
import { useCanEditProposals } from "@/components/chat/segments/trigger-proposal-context";
import { useConnectorPostAction } from "@/components/chat/segments/use-connector-post-action";
import { ExternalProviderMark } from "@/components/task-bots/external-provider-mark";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useOpenLink } from "@/lib/links/open-link";
import "@/components/layout/shell/mobile-shell-touch-targets.css";

function deliveryLabel(post: ConnectorPostStamp): string {
  switch (post.status) {
    case "posted":
      return "Sent to";
    case "checking":
      return "Checking";
    case "failed":
      return post.dismissed ? "Dismissed" : "Not sent to";
  }
}

function firstWords(post: ConnectorPostStamp): string {
  const text = post.text ?? "";
  // Text with no words of its own, such as an image alone, shows as written.
  return (
    firstLineOf(markdownToPlainTextBlocks(text).join("\n"))?.slice(0, 160) ??
    (post.files.join(", ") || text.slice(0, 160))
  );
}

export function ConnectorPostDisclosure(props: {
  readonly blockId: string;
  readonly post: ConnectorPostStamp;
  readonly findUnitId: string;
  readonly children: ReactNode;
}): ReactNode {
  const { post, findUnitId, children } = props;
  const [open, setOpen] = useOpenedByFind(
    useCardFind(findUnitId),
    useCourierDisclosure(findUnitId),
  );
  const openLink = useOpenLink();
  const posted = post.status === "posted";
  const url = posted ? post.url : null;
  const Chevron = open ? ChevronDown : ChevronRight;
  const preview = firstWords(post);
  return (
    <div className="flex min-w-0 flex-col items-start gap-1">
      <Button
        type="button"
        variant="muted"
        size="activity-row"
        className="w-full"
        aria-expanded={open}
        data-find-include={posted ? "true" : undefined}
        data-chat-find-unit={
          posted ? postFindUnitId(props.blockId, "delivery") : undefined
        }
        onClick={() => setOpen(!open)}
      >
        <ExternalProviderMark provider={post.provider} />
        <span
          className={cn(
            "flex min-w-0 truncate",
            !open && preview && "max-w-[65%] shrink-0",
            post.status === "failed" && !post.dismissed && "text-destructive",
          )}
        >
          <NumberedPlace number={postPlaceNumber(post)}>
            {deliveryLabel(post)} {postPlaceName(post)}
          </NumberedPlace>
        </span>
        <span data-find-skip="" className="min-w-0 flex-1 truncate">
          {open ? null : preview}
        </span>
        <Chevron aria-hidden className="size-3.5" />
      </Button>
      {open ? children : null}
      {open && url ? (
        <Button
          type="button"
          variant="muted"
          size="activity-row"
          onClick={(event) => void openLink(url, "app", event)}
        >
          Open in {connectorProviderLabel(post.provider)}
          <ArrowUpRight className="size-3.5" aria-hidden />
        </Button>
      ) : null}
    </div>
  );
}

/** The names of the files a post carried, under its text. */
export function ConnectorPostFiles(props: {
  readonly blockId: string;
  readonly files: ReadonlyArray<string>;
}): ReactNode {
  if (props.files.length === 0) return null;
  return (
    <p
      data-chat-find-unit={postFindUnitId(props.blockId, "files")}
      className="m-0 flex min-w-0 items-start gap-1.5 text-ui-sm text-muted-foreground"
    >
      <Paperclip className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 wrap-anywhere">{props.files.join(", ")}</span>
    </p>
  );
}

/**
 * What became of a message the bot posted into a service, under the message:
 * sent, which opens it there; not confirmed yet; or why it did not go out,
 * with a way to send it again where that can help.
 */
export function ConnectorPostMark(props: {
  readonly blockId: string;
  readonly post: ConnectorPostStamp;
}): ReactNode {
  const { blockId, post } = props;
  const unitId = postFindUnitId(blockId, "delivery");
  switch (post.status) {
    case "posted":
      return <PostedMark post={post} unitId={unitId} />;
    case "checking":
      return (
        <p
          role="status"
          data-chat-find-unit={unitId}
          className="m-0 flex min-w-0 items-center gap-2 px-1 py-1 text-ui-sm text-muted-foreground"
        >
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant={undefined}
          />
          <span className="min-w-0 truncate">
            <ConversationWords
              lead={null}
              text={postDeliveryText(post, "")}
              tail={null}
            />
          </span>
        </p>
      );
    case "failed":
      return post.dismissed ? null : (
        <FailedMark blockId={blockId} post={post} />
      );
  }
}

function PostedMark(props: {
  readonly post: ConnectorPostStamp;
  readonly unitId: string;
}): ReactNode {
  const { provider, url } = props.post;
  const openLink = useOpenLink();
  const words = (
    <>
      <ExternalProviderMark provider={provider} />
      {provider === "github" ? (
        <span className="min-w-0 truncate">
          <ConversationWords
            lead={null}
            text={`Sent to ${postPlaceName(props.post)}`}
            tail={null}
          />
        </span>
      ) : (
        <NumberedPlace number={postPlaceNumber(props.post)}>
          Sent to {postPlaceName(props.post)}
        </NumberedPlace>
      )}
    </>
  );
  if (url === null) {
    return (
      <p
        data-chat-find-unit={props.unitId}
        className="m-0 flex min-w-0 items-center gap-2 px-1 py-1 text-ui-sm text-muted-foreground"
      >
        {words}
      </p>
    );
  }
  return (
    <div className="flex min-w-0 justify-start">
      <Button
        type="button"
        variant="muted"
        data-chat-find-unit={props.unitId}
        data-find-include="true"
        size="activity-row"
        onClick={(event) => {
          void openLink(url, "app", event);
        }}
      >
        {words}
        <ArrowUpRight className="size-3.5" aria-hidden />
      </Button>
    </div>
  );
}

function FailedMark(props: {
  readonly blockId: string;
  readonly post: ConnectorPostStamp;
}): ReactNode {
  const { blockId, post } = props;
  const bot = useOutsideBot();
  const inTab = use(ActivityTabContentContext);
  return (
    <div
      role="alert"
      // On touch the buttons get finger-sized hit areas, the row's height
      // unchanged.
      data-mobile-shell-touch-scope=""
      className={cn(
        "flex min-w-0 items-center gap-x-2 gap-y-1 px-1 py-1 text-ui-sm text-destructive",
        (!inTab || canRetryPost(post)) && "flex-wrap",
      )}
    >
      <span className="flex min-w-0 items-start gap-2">
        <CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
        <span
          data-chat-find-unit={postFindUnitId(blockId, "delivery")}
          className="min-w-0 wrap-anywhere"
        >
          {inTab
            ? activityFailureText(post, outsideBotName(bot))
            : postDeliveryText(post, outsideBotName(bot))}
        </span>
      </span>
      <FailedPostActions blockId={blockId} post={post} />
    </div>
  );
}

export function FailedPostActions(props: {
  readonly blockId: string;
  readonly post: ConnectorPostStamp;
}): ReactNode {
  const session = useChatTileSession();
  const canEdit = useCanEditProposals();
  return session && canEdit ? (
    <FailedActions session={session} {...props} />
  ) : null;
}

function FailedActions(props: {
  readonly session: ChatTileSessionValue;
  readonly blockId: string;
  readonly post: ConnectorPostStamp;
}): ReactNode {
  const action = useConnectorPostAction(
    props.session,
    props.blockId,
    props.post,
  );
  if (action === null) return null;
  return (
    <span className="flex shrink-0 items-center gap-1">
      {canRetryPost(props.post) ? (
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={action.pending}
          onClick={() => {
            action.press("retry");
          }}
        >
          Try again
        </Button>
      ) : null}
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label="Dismiss"
        disabled={action.pending}
        onClick={() => {
          action.press("dismiss");
        }}
      >
        <X aria-hidden />
      </Button>
    </span>
  );
}
