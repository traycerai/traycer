import { describe, expect, it } from "vitest";
import {
  triedEventContent,
  triedEventOf,
} from "@traycer/protocol/host/courier/tried-event";
import { richTextCopy } from "@traycer/protocol/persistence/chat-transcript/focused-rich-text";
import { TRIED_INCIDENT } from "./tried-event-fixtures";

const WORDS = "Show me how you work on this past incident.";

describe("the message that has the bot try a past event", () => {
  const content = triedEventContent(TRIED_INCIDENT, WORDS);

  it("names the event, and says the same in words", () => {
    expect(triedEventOf(content)).toEqual(TRIED_INCIDENT);
    expect(content.content?.[0]?.content).toEqual([
      { type: "text", text: WORDS },
    ]);
  });

  it("keeps the event in the focused view, without keys it does not know", () => {
    const stored = triedEventContent(
      Object.assign({ later: "EXTRA" }, TRIED_INCIDENT),
      WORDS,
    );

    expect(richTextCopy(stored)).toEqual(content);
  });

  it("drops an address that is not https, and keeps the event", () => {
    const stored = triedEventContent(
      { ...TRIED_INCIDENT, url: "http://acme.pagerduty.com/incidents/P1" },
      WORDS,
    );

    expect(triedEventOf(stored)).toEqual({ ...TRIED_INCIDENT, url: null });
  });

  it("reads no event past the first paragraph, or from one it cannot read", () => {
    const [tried] = content.content ?? [];
    const lead = { type: "paragraph", content: [{ type: "text", text: "Hi" }] };
    const second = { type: "doc", content: [lead, tried] };
    const broken = {
      type: "doc",
      content: [{ ...tried, attrs: { triedEvent: { id: "P1" } } }],
    };

    expect(triedEventOf(second)).toBeNull();
    expect(JSON.stringify(richTextCopy(second))).not.toContain("triedEvent");
    expect(triedEventOf(broken)).toBeNull();
    expect(triedEventOf(null)).toBeNull();
  });
});
