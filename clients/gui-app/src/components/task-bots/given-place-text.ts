import type { PlaceLevel } from "@traycer/protocol/environment/connector-places";
import {
  heardPlace,
  postsIn24h,
} from "@/components/chat/external-sender-label";
import type { GivenPlace } from "@/stores/task-bots/listening-agents-store";

const HEARS: Readonly<Record<PlaceLevel, string>> = {
  everything: "everything",
  replies: "people’s replies",
  mentions: "mentions",
  off: "nothing",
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
