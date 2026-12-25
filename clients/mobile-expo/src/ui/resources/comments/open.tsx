import type { CreateCommentThreadAnchor } from "@traycer/protocol/host/epic/unary-schemas";
import { useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import type { Remote } from "../../../live/directory/rpc";
import { AppText, haptic } from "../../parts";
import {
  useNavigator,
  type Navigator,
  type TaskRef,
} from "../../shell/navigator";
import type { Artifact } from "../records";
import { CommentField, Quote } from "./Composer";
import { commentContent, NEW_COMMENT, type CommentDraft } from "./content";
import { ThreadList } from "./ThreadList";
import { ThreadScreen } from "./ThreadScreen";
import { CommentFailure, createThread } from "./writes";

export function openComments(
  go: Pick<Navigator, "present">,
  task: TaskRef,
  { artifactId }: { readonly artifactId: string },
): void {
  const { id, title } = task;
  go.present({
    title: "Comments",
    detents: "half",
    render: () => <ThreadList task={{ id, title }} artifactId={artifactId} />,
  });
}

export function openThread(
  go: Pick<Navigator, "present">,
  task: TaskRef,
  thread: { readonly artifactId: string; readonly threadId: string },
): void {
  const { id, title } = task;
  go.present({
    title: "Comment",
    detents: "half",
    render: () => <ThreadScreen task={{ id, title }} {...thread} />,
  });
}

interface NewComment {
  readonly artifact: Artifact;
  readonly anchor: CreateCommentThreadAnchor | null;
  readonly quote: string;
  /** The sheet is gone, sent or not. */
  readonly onClose: () => void;
  readonly onSent: (threadId: string) => void;
}

/** Asks for the words of a new comment and posts it. */
export function composeComment(
  go: Pick<Navigator, "present">,
  remote: Remote,
  task: TaskRef,
  comment: NewComment,
): void {
  go.present({
    title: "New comment",
    detents: "fit",
    onClose: comment.onClose,
    render: () => <NewThread remote={remote} epicId={task.id} {...comment} />,
  });
}

function NewThread({
  remote,
  epicId,
  artifact,
  anchor,
  quote,
  onSent,
}: NewComment & {
  readonly remote: Remote;
  readonly epicId: string;
}) {
  const go = useNavigator();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const ids = useRef({
    threadId: crypto.randomUUID(),
    commentId: crypto.randomUUID(),
  });
  async function send(draft: CommentDraft): Promise<boolean> {
    setBusy(true);
    setFailed(null);
    try {
      const { threadId } = await createThread(remote, {
        epicId,
        artifactType: artifact.kind,
        artifactId: artifact.id,
        content: commentContent(draft),
        quotedText: quote,
        ids: ids.current,
        ...(anchor === null ? {} : { anchor }),
      });
      haptic("success");
      onSent(threadId);
      go.back();
      return true;
    } catch (error) {
      haptic("error");
      setFailed(
        error instanceof CommentFailure
          ? error.message
          : "The comment could not be saved. Try again.",
      );
      setBusy(false);
      return false;
    }
  }
  return (
    <View style={styles.sheet}>
      <Quote>{quote}</Quote>
      <CommentField
        taskId={epicId}
        placeholder="Add a comment…"
        initial={NEW_COMMENT}
        autoFocus
        busy={busy}
        onSubmit={send}
      />
      {failed !== null && (
        <AppText kind="footnote" tone="error" accessibilityRole="alert">
          {failed}
        </AppText>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  sheet: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 20, gap: 12 },
});
