import { useState } from "react";
import { MessageSquareShare } from "lucide-react";
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import { useCanvasAnnotationChatTargets } from "@/components/canvas-artifact/use-canvas-annotation-chat-targets";
import { buildQuoteBlockquote } from "@/components/chat/quote/append-quote-to-draft";
import type { ArtifactQuote } from "@/components/chat/quote/append-artifact-quote-to-draft";
import { useArtifactQuoteActions } from "@/components/epic-canvas/renderers/artifact-quote/use-artifact-quote-actions";
import { ChatTargetMenu } from "@/components/epic-canvas/renderers/chat-target-menu/chat-target-menu";
import { useEpicViewTabId } from "@/components/epic-canvas/view-tab-context";
import { Button } from "@/components/ui/button";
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
  const [quote, setQuote] = useState<Pick<ArtifactQuote, "blocks"> | null>(
    null,
  );
  const targets = useCanvasAnnotationChatTargets(props);
  const actions = useArtifactQuoteActions(props);

  function snapshot() {
    const text = props.threads
      .map((thread) => {
        const { data, comments } = thread;
        const anchor = [
          data.page,
          data.artboard,
          data.elementId,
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
        return [
          title,
          ...lines,
          `Thread: .comments/${thread.threadId}.md`,
        ].join("\n");
      })
      .join("\n\n");
    return {
      blocks: buildQuoteBlockquote({ text, fenceLanguage: null }).content ?? [],
    };
  }

  return (
    <ChatTargetMenu
      targets={targets}
      open={quote !== null}
      onOpenChange={(open) => setQuote(open ? snapshot() : null)}
      onClosed={null}
      onSelectChat={(chatId) => {
        if (quote === null) return;
        actions.quoteToChat(chatId, quote);
        props.onQuoted?.();
      }}
      onSelectNewChat={() => {
        if (quote === null) return;
        actions.quoteToNewChat(quote);
        props.onQuoted?.();
      }}
      trigger={
        <Button type="button" variant="ghost" size="sm" className="mr-auto">
          <MessageSquareShare aria-hidden="true" />
          {props.onQuoted === null
            ? "Send to agent"
            : `Send ${props.threads.length} to agent`}
        </Button>
      }
    />
  );
}
