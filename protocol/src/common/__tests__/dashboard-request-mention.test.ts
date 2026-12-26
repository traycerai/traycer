import { describe, expect, it } from "vitest";

import { dashboardRequestIdsInContent } from "../dashboard-request-mention";
import { extractPlainTextFromComposerJSONContent } from "../composer-plain-text";
import { ContextType, jsonContentToMarkdown } from "../json-content-serializer";
import type { JsonContent } from "../registry";

const REQUEST_ATTRS = {
  contextType: ContextType.DashboardRequest,
  id: "request-1",
  epicId: "epic-1",
  label: "Deliveries per day",
  tabId: "work",
  widgetId: "deliveries",
  copyOf: null,
};

function mentionDoc(...attrs: Record<string, unknown>[]): JsonContent {
  return {
    type: "doc",
    content: attrs.map((entry) => ({
      type: "paragraph",
      content: [{ type: "mention", attrs: entry }],
    })),
  };
}

describe("a dashboard request on a message", () => {
  it("gives the agent the request id and what it is about", () => {
    const llm = (attrs: Record<string, unknown>): string =>
      jsonContentToMarkdown(mentionDoc(attrs), {
        mentionFormat: "llm",
        platform: "POSIX",
      });
    expect(llm(REQUEST_ATTRS)).toBe(
      "@dashboard-request:Deliveries per day [requestId=request-1 tabId=work widgetId=deliveries]",
    );
    expect(
      llm({
        ...REQUEST_ATTRS,
        label: "New tab",
        tabId: null,
        widgetId: null,
        copyOf: "usage",
      }),
    ).toBe("@dashboard-request:New tab [requestId=request-1 copyOf=usage]");
  });

  it("copies as one token without spaces, whatever the chip reads", () => {
    expect(
      extractPlainTextFromComposerJSONContent(mentionDoc(REQUEST_ATTRS)),
    ).toBe("@dashboard-request:request-1");
  });

  it("names each request once, in reading order, and no other mention", () => {
    const second = { ...REQUEST_ATTRS, id: "request-2" };
    const content = mentionDoc(
      { contextType: ContextType.Chat, id: "chat-1", epicId: "epic-1" },
      REQUEST_ATTRS,
      second,
      REQUEST_ATTRS,
    );
    expect(dashboardRequestIdsInContent(content)).toEqual([
      "request-1",
      "request-2",
    ]);
  });
});
