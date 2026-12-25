import { appendArtifactQuoteToDraft } from "@/components/chat/quote/append-artifact-quote-to-draft";
import { buildQuoteBlockquote } from "@/components/chat/quote/append-quote-to-draft";
import { commentDraftText } from "@/lib/comments/comment-draft-text";
import { threadQuotedText } from "@/lib/comments/thread-quoted-text";
import { displayTitle } from "@/lib/display-title";
import type { SFSymbol } from "expo-symbols";
import { FlatList } from "react-native";
import type { Chat, ComputerClient } from "../../../client";
import { Loading } from "../../appearance";
import { useTaskChats } from "../../chat/task-people";
import { EmptyState, Row } from "../../parts";
import {
  useNavigator,
  type Navigator,
  type TaskRef,
} from "../../shell/navigator";
import type { Artifact } from "../records";
import type { Thread } from "./threads";

/** A discussion as the web app quotes it into a chat. */
function discussion(artifact: Artifact, thread: Thread): string {
  const { data, comments, threadId } = thread;
  const anchor = [
    data.page,
    data.artboard,
    data.elementId,
    data.noteId,
    threadQuotedText(artifact.kind, thread),
  ]
    .filter(Boolean)
    .join(" · ");
  return [
    anchor === "" ? "Comments" : `Comments on ${anchor}`,
    ...comments.map(
      ({ author, content }, index) =>
        `${author.fallbackHandle || (index === 0 ? "Comment" : "Reply")}: ${commentDraftText(content)}`,
    ),
    `Thread: .comments/${threadId}.md`,
  ].join("\n");
}

/** Puts words from an artifact in a chat's draft. Nothing is sent. */
export function openSendText(
  go: Pick<Navigator, "present">,
  computer: ComputerClient,
  task: TaskRef,
  artifact: Artifact,
  text: string,
): void {
  go.present({
    title: "Send to",
    detents: "half",
    render: () => (
      <ChatChoice
        computer={computer}
        task={task}
        onChoose={(chat) =>
          appendArtifactQuoteToDraft(
            { epicId: task.id, chatId: chat.id },
            {
              epicId: task.id,
              artifactId: artifact.id,
              artifactKind: artifact.kind,
              artifactTitle: artifact.title,
              artifactStatus: "status" in artifact ? artifact.status : null,
              blocks:
                buildQuoteBlockquote({ text, fenceLanguage: null }).content ??
                [],
            },
          )
        }
      />
    ),
  });
}

export function openSendThreads(
  go: Pick<Navigator, "present">,
  computer: ComputerClient,
  task: TaskRef,
  artifact: Artifact,
  threads: readonly Thread[],
): void {
  openSendText(
    go,
    computer,
    task,
    artifact,
    threads.map((thread) => discussion(artifact, thread)).join("\n\n"),
  );
}

const SYMBOLS: Readonly<Record<NonNullable<Chat["kind"]>, SFSymbol>> = {
  bot: "face.smiling",
  thread: "bubble.left.and.bubble.right",
  worker: "cpu",
};

function ChatChoice({
  computer,
  task,
  onChoose,
}: {
  computer: ComputerClient;
  task: TaskRef;
  onChoose: (chat: Chat) => void;
}) {
  const go = useNavigator();
  const chats = useTaskChats(computer, task.id);
  if (chats.length === 0) return <Loading label="Loading chats…" />;
  const rows = chats.filter((chat) => chat.kind !== "worker");
  return (
    <FlatList
      data={rows}
      keyExtractor={(chat) => chat.id}
      ListEmptyComponent={
        <EmptyState symbol="face.smiling" title="This task has no bots." />
      }
      renderItem={({ item }) => (
        <Row
          title={displayTitle(
            item.title,
            item.kind === "thread" ? "thread" : "bot",
          )}
          symbol={SYMBOLS[item.kind ?? "bot"]}
          onPress={() => {
            onChoose(item);
            go.openChat(task, item, null);
          }}
        />
      )}
    />
  );
}
