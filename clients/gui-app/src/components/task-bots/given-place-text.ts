import type { ConnectorPlaceRow } from "@traycer/protocol/environment/connector-places";
import type { ListeningLevel } from "@traycer/protocol/persistence/epic/outside-conversation";
import {
  heardPlace,
  postsIn24h,
} from "@/components/chat/external-sender-label";

const HEARS: Readonly<Record<ListeningLevel, string>> = {
  everything: "everything",
  replies: "people’s replies",
  mentions: "mentions",
};

/** What the bot takes back when the agent it gave `row` to is deleted. */
export function givenBackText(botName: string, row: ConnectorPlaceRow): string {
  const { kind, name, thread, inPlace, level, posts } = row;
  const where = heardPlace({
    kind,
    name: inPlace ?? name,
    thread,
    threadTitle: thread === null ? null : name,
  });
  const came = posts === null ? "" : `, ${postsIn24h(posts)}`;
  return `${botName} gets ${HEARS[level]} in ${where}${came}.`;
}
