import { describe, expect, it } from "vitest";
import type { ExternalMessagePlace } from "@traycer/protocol/persistence/epic/outside-conversation";
import { externalNoteSentence } from "@/components/chat/external-sender-label";
import { listeningAsk } from "@/components/chat/segments/request-card-text";

const PLACE: ExternalMessagePlace = {
  id: "place-1",
  name: "#ops",
  kind: "public",
  shared: false,
  thread: null,
  threadTitle: null,
  message: null,
  asked: false,
  url: null,
  botsInARow: null,
};

describe("a listening level in a chat", () => {
  it.each([
    { provider: "slack", thread: null, level: "mentions", says: "Mentions" },
    {
      provider: "slack",
      thread: "thread-1",
      level: "replies",
      says: "People’s replies",
    },
    {
      provider: "linear",
      thread: null,
      level: "mentions",
      says: "Mentions and replies",
    },
    {
      provider: "linear",
      thread: "thread-1",
      level: "mentions",
      says: "Mentions only",
    },
  ] as const)(
    "is called $says in $provider, thread $thread",
    ({ provider, thread, level, says }) => {
      const { words } = externalNoteSentence(
        {
          sender: { displayName: "Priya Shah", provider },
          replyable: true,
          late: false,
          place: { ...PLACE, thread },
        },
        { kind: "level", level },
        "the bot",
        "",
      );
      expect(words.endsWith(` to ${says}`)).toBe(true);

      const ask = listeningAsk({
        provider,
        place: { id: PLACE.id, name: PLACE.name, kind: PLACE.kind },
        thread,
        threadTitle: null,
        level,
        posts: null,
        receiver: null,
      });
      expect(ask.endsWith(`: ${says}`)).toBe(true);
    },
  );
});
