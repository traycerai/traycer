import type { ReactNode } from "react";
import { ArrowUpRight, CircleAlert, Paperclip } from "lucide-react";
import type { ConnectorPostStamp } from "@traycer/protocol/persistence/epic/outside-conversation";
import { outsideBotName, useOutsideBot } from "@/components/chat/outside-bot";
import { postFailureText } from "@/components/chat/segments/connector-post-words";
import { ExternalProviderMark } from "@/components/task-bots/external-provider-mark";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useOpenLink } from "@/lib/links/open-link";

/** The names of the files a post carried, under its text. */
export function ConnectorPostFiles(props: {
  readonly files: ReadonlyArray<string>;
}): ReactNode {
  if (props.files.length === 0) return null;
  return (
    <p className="m-0 flex min-w-0 items-start gap-1.5 text-ui-sm text-muted-foreground">
      <Paperclip className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 wrap-anywhere">{props.files.join(", ")}</span>
    </p>
  );
}

/**
 * What became of a message the bot posted into a service, under the message:
 * sent, which opens it there; not confirmed yet; or why it did not go out.
 */
export function ConnectorPostMark(props: {
  readonly post: ConnectorPostStamp;
}): ReactNode {
  const { post } = props;
  switch (post.status) {
    case "posted":
      return <PostedMark post={post} />;
    case "checking":
      return (
        <p
          role="status"
          className="m-0 flex min-w-0 items-center gap-2 px-1 py-1 text-ui-sm text-muted-foreground"
        >
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant={undefined}
          />
          <span className="min-w-0 truncate">
            Checking that {post.place.name} got this
          </span>
        </p>
      );
    case "failed":
      return post.dismissed ? null : <FailedMark post={post} />;
  }
}

function PostedMark(props: { readonly post: ConnectorPostStamp }): ReactNode {
  const { provider, place, url } = props.post;
  const openLink = useOpenLink();
  const words = (
    <>
      <ExternalProviderMark provider={provider} />
      <span className="min-w-0 truncate">Sent to {place.name}</span>
    </>
  );
  if (url === null) {
    return (
      <p className="m-0 flex min-w-0 items-center gap-2 px-1 py-1 text-ui-sm text-muted-foreground">
        {words}
      </p>
    );
  }
  return (
    <div className="flex min-w-0 justify-start">
      <Button
        type="button"
        variant="muted"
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

function FailedMark(props: { readonly post: ConnectorPostStamp }): ReactNode {
  const bot = useOutsideBot();
  return (
    <p
      role="alert"
      className="m-0 flex min-w-0 items-start gap-2 px-1 py-1 text-ui-sm text-destructive"
    >
      <CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 wrap-anywhere">
        {postFailureText(props.post, outsideBotName(bot))}
      </span>
    </p>
  );
}
