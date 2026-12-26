import type { ListeningLevel } from "@traycer/protocol/persistence/epic/outside-conversation";
import {
  heardPlace,
  postsIn24h,
} from "@/components/chat/external-sender-label";
import type { GivenPlace } from "@/stores/task-bots/listening-agents-store";

const HEARS: Readonly<Record<ListeningLevel, string>> = {
  everything: "everything",
  replies: "people’s replies",
  mentions: "mentions",
};

/** What the bot takes back when the agent it gave `place` to is deleted. */
export function givenBackText(
  botName: string,
  { provider, place }: Pick<GivenPlace, "provider" | "place">,
): string {
  const { kind, name, thread, inPlace, level, posts } = place;
  const where = heardPlace(
    {
      kind,
      name: inPlace ?? name,
      thread,
      threadTitle: thread === null ? null : name,
    },
    provider,
  );
  const came = posts === null ? "" : `, ${postsIn24h(posts)}`;
  return `${botName} gets ${HEARS[level]} in ${where}${came}.`;
}
