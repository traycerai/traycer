import type { ReactNode } from "react";
import { ArrowUpRight, CircleAlert, Paperclip, X } from "lucide-react";
import type { ConnectorPostStamp } from "@traycer/protocol/persistence/epic/outside-conversation";
import { ConversationWords } from "@/components/chat/conversation-words";
import { outsideBotName, useOutsideBot } from "@/components/chat/outside-bot";
import {
  useChatTileSession,
  type ChatTileSessionValue,
} from "@/components/chat/chat-tile-session-context";
import {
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
  const session = useChatTileSession();
  const canEdit = useCanEditProposals();
  return (
    <div
      role="alert"
      // On touch the buttons get finger-sized hit areas, the row's height
      // unchanged.
      data-mobile-shell-touch-scope=""
      className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-1 py-1 text-ui-sm text-destructive"
    >
      <span className="flex min-w-0 items-start gap-2">
        <CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
        <span
          data-chat-find-unit={postFindUnitId(blockId, "delivery")}
          className="min-w-0 wrap-anywhere"
        >
          {postDeliveryText(post, outsideBotName(bot))}
        </span>
      </span>
      {session === null || !canEdit ? null : (
        <FailedActions session={session} blockId={blockId} post={post} />
      )}
    </div>
  );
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
