import { useState } from "react";
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import { buildQuoteBlockquote } from "@/components/chat/quote/append-quote-to-draft";
import type { ArtifactQuote } from "@/components/chat/quote/append-artifact-quote-to-draft";
import { useArtifactQuoteActions } from "@/components/epic-canvas/renderers/artifact-quote/use-artifact-quote-actions";
import { useEpicViewTabId } from "@/components/epic-canvas/view-tab-context";
import { SendToButton } from "@/components/task-bots/send-to-button";
import { useSendToRecipients } from "@/components/task-bots/use-send-to-recipients";
import type { CommentArtifactKind } from "@/lib/comments/artifact-comment-kind";
import { threadQuotedText } from "@/lib/comments/thread-quoted-text";
import { commentDraftText } from "@/lib/comments/comment-draft-text";

interface ThreadQuoteProps {
  readonly epicId: string;
  readonly artifactId: string;
  readonly artifactKind: CommentArtifactKind;
  readonly threads: readonly CommentThreadWire[];
  readonly onQuoted: (() => void) | null;
}

export function CommentThreadSendToChat(props: ThreadQuoteProps) {
  const viewTabId = useEpicViewTabId();
  if (
    viewTabId === null ||
    !props.threads.some((thread) => thread.comments.length > 0)
  )
    return null;
  return <ThreadChatMenu {...props} viewTabId={viewTabId} />;
}

function ThreadChatMenu(
  props: ThreadQuoteProps & { readonly viewTabId: string },
) {
  // An artifact is on every computer serving the task, so any bot can read it.
  const recipients = useSendToRecipients({
    epicId: props.epicId,
    viewTabId: props.viewTabId,
    sourceHostId: null,
  });
  const actions = useArtifactQuoteActions(props);
  // A pick from the list quotes the discussion as it stood when the list
  // opened: a reply that lands while the person chooses is not what they chose
  // to send. The one-click part quotes it as it stands at the click.
  const [quoteAtOpen, setQuoteAtOpen] = useState<Pick<
    ArtifactQuote,
    "blocks"
  > | null>(null);

  function quote(): Pick<ArtifactQuote, "blocks"> {
    const text = props.threads
      .map((thread) => {
        const { data, comments } = thread;
        const anchor = [
          data.page,
          data.artboard,
          data.board,
          data.elementId,
          data.noteId,
          threadQuotedText(props.artifactKind, thread),
        ]
          .filter(Boolean)
          .join(" · ");
        const lines = comments.map(({ author, content }, index) => {
          const label =
            author.fallbackHandle || (index === 0 ? "Comment" : "Reply");
          return `${label}: ${commentDraftText(content)}`;
        });
        const title = anchor ? `Comments on ${anchor}` : "Comments";
        // The host names the comment folder of a PDF or PowerPoint file, and
        // shortens a long one, so such a thread goes by its id alone.
        const reference =
          props.artifactKind === "file"
            ? thread.threadId
            : `.comments/${thread.threadId}.md`;
        return [title, ...lines, `Thread: ${reference}`].join("\n");
      })
      .join("\n\n");
    return {
      blocks: buildQuoteBlockquote({ text, fenceLanguage: null }).content ?? [],
    };
  }

  return (
    <div className="mr-auto min-w-0">
      <SendToButton
        epicId={props.epicId}
        recipients={recipients.recipients}
        sendTo={recipients.sendTo}
        verb={
          props.onQuoted === null
            ? "Send to"
            : `Send ${props.threads.length} to`
        }
        onSend={(chatId) => {
          actions.quoteToChat(chatId, quoteAtOpen ?? quote());
          props.onQuoted?.();
        }}
        onNewBot={() => {
          actions.quoteToNewChat(quoteAtOpen ?? quote());
          props.onQuoted?.();
        }}
        variant="ghost"
        disabled={false}
        pending={false}
        onMenuOpenChange={(open) => setQuoteAtOpen(open ? quote() : null)}
        onMenuClosed={null}
        menuContainer={null}
      />
    </div>
  );
}
