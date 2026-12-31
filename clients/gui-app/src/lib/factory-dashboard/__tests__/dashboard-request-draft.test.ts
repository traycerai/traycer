import type { JsonContent } from "@traycer/protocol/common/registry";
import { dashboardRequestsInContent } from "@traycer/protocol/common/dashboard-request-mention";
import type { FactoryDashboardRequest } from "@traycer/protocol/host/factory-dashboard";
import { describe, expect, it } from "vitest";
import { composerDisplayPlainText } from "@/lib/composer/composer-display-plain-text";
import {
  dashboardRequestBlocks,
  withoutDashboardRequest,
} from "@/lib/factory-dashboard/dashboard-request-draft";

const NOTE = "Show tickets by week.\nLeave the cost alone.";

const request: FactoryDashboardRequest = {
  requestId: "request-1",
  about: { kind: "widget", tabId: "usage", widgetId: "tokens" },
  note: NOTE,
  agentId: "agent-canvas",
  state: "draft",
  reason: null,
  createdAt: 0,
  updatedAt: 0,
};

const blocks = dashboardRequestBlocks({
  epicId: "epic-1",
  request,
  label: "Usage: Tokens",
});

function paragraph(text: string): JsonContent {
  return { type: "paragraph", content: [{ type: "text", text }] };
}

function doc(content: readonly JsonContent[]): JsonContent {
  return { type: "doc", content: [...content] };
}

const before = paragraph("Before the request.");
const after = paragraph("After it.");

describe("a request in a chat's draft", () => {
  it("holds the chip that names the request and the person's words", () => {
    const draft = doc(blocks);

    expect(composerDisplayPlainText(draft)).toBe(
      "@dashboard-request:request-1 Show tickets by week.\n\nLeave the cost alone.",
    );
    expect(dashboardRequestsInContent(draft)).toMatchObject([
      {
        requestId: "request-1",
        tabId: "usage",
        widgetId: "tokens",
        copyOf: null,
        label: "Usage: Tokens",
        description: NOTE,
      },
    ]);
  });

  it("leaves with its untouched words and nothing else of the draft", () => {
    const draft = doc([before, ...blocks, after]);

    expect(withoutDashboardRequest(draft, "request-1", NOTE)).toEqual(
      doc([before, after]),
    );
  });

  it("also removes copied chips while keeping other requests and prose", () => {
    const other = dashboardRequestBlocks({
      epicId: "epic-1",
      request: { ...request, requestId: "request-2" },
      label: "Other",
    });
    const copy = {
      ...after,
      content: [
        ...(blocks[0].content ?? []).slice(0, 1),
        ...(after.content ?? []),
      ],
    };
    const draft = doc([...blocks, copy, ...other]);

    expect(withoutDashboardRequest(draft, "request-1", NOTE)).toEqual(
      doc([after, ...other]),
    );
  });

  it("takes only the chip once the person has changed the words", () => {
    const [first, ...rest] = blocks;
    const edited: JsonContent = {
      ...first,
      content: [
        ...(first.content ?? []).slice(0, 1),
        { type: "text", text: " Show tickets by month." },
      ],
    };

    const left = withoutDashboardRequest(
      doc([before, edited, ...rest, after]),
      "request-1",
      NOTE,
    );

    expect(composerDisplayPlainText(left)).toBe(
      "Before the request.\n\n Show tickets by month.\n\nLeave the cost alone.\n\nAfter it.",
    );
    expect(dashboardRequestsInContent(left)).toEqual([]);
  });

  it("keeps the words and a mention the person put beside the chip", () => {
    const [first, ...rest] = blocks;
    const mention: JsonContent = {
      type: "mention",
      attrs: {
        contextType: "file",
        path: "src/reviews.ts",
        label: "reviews.ts",
      },
    };

    const left = withoutDashboardRequest(
      doc([
        { ...first, content: [...(first.content ?? []), mention] },
        ...rest,
      ]),
      "request-1",
      NOTE,
    );

    expect(left).toEqual(
      doc([
        {
          type: "paragraph",
          content: [{ type: "text", text: " Show tickets by week." }, mention],
        },
        ...rest,
      ]),
    );
  });

  it("leaves a draft alone that holds another request", () => {
    const draft = doc([before, ...blocks]);

    expect(withoutDashboardRequest(draft, "request-2", NOTE)).toBe(draft);
  });
});
