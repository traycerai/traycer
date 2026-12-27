import { describe, expect, it } from "vitest";
import {
  DAY_ONE,
  asListed,
  drawRun,
  eventRow,
  outsideRow,
  ownerRow,
  post,
  priya,
  turn,
  words,
  type ContentBlock,
  type Run,
} from "@/components/courier/__tests__/courier-outside-folds-support";
import {
  alert,
  event,
  ran,
  requestRow,
} from "@/components/courier/__tests__/courier-webhook-folds-support";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";

import { unpostedOutsideTexts } from "@/components/courier/outside-events";

describe("a browser shortcut on a completed webhook", () => {
  const browserSession = {
    hostId: "studio",
    sessionId: "trail",
    tabId: "map",
    profile: "primary",
  } as const;
  const at = DAY_ONE + 1;
  const card: ContentBlock = {
    type: "text",
    blockId: "card",
    status: "completed",
    timestamp: at + 1,
    text: "Browser · Primary",
    providerNotice: null,
    browserSession,
  };

  function handling(blocks: readonly ContentBlock[]) {
    const request = alert("request", DAY_ONE, "Disk");
    return drawRun(
      [requestRow(request), turn("handling", at, blocks)],
      { events: ran("handling", request.id, at), activeTurn: null },
      [],
      asListed,
    );
  }

  it("shows the named tab outside the closed activity line", () => {
    const drawn = handling([card]);
    expect([...drawn.lines.values()]).toMatchObject([
      { count: 1, answered: 0 },
    ]);
    const segments = drawn.rows.flatMap((row) =>
      row.kind === "hydrated" ? row.model.segments : [],
    );
    expect(segments).toContainEqual(
      expect.objectContaining({ id: "card", browserSession }),
    );
    expect([...unpostedOutsideTexts(drawn.rendered)]).toEqual([]);
  });

  it("keeps the preceding unposted answer instead of the shortcut", () => {
    const drawn = handling([words("draft", at, null), card]);
    expect([...unpostedOutsideTexts(drawn.rendered)]).toMatchObject([
      { id: "draft" },
    ]);
  });
});

function lineSummaries(
  messages: ReadonlyArray<Message>,
  runEvents: Run["events"],
) {
  const drawn = drawRun(
    messages,
    { events: runEvents, activeTurn: null },
    [],
    asListed,
  );
  return [...drawn.lines.values()];
}

describe("webhook requests in outside activity", () => {
  it("folds a webhook request immediately while its handling turn is still active", () => {
    const request = alert("request-1", DAY_ONE, "Disk is full");
    const lines = lineSummaries(
      [
        requestRow(request),
        turn("handling", DAY_ONE + 1, [
          post("checking-post", DAY_ONE + 1, request.id, {
            status: "checking",
            cause: null,
            dismissed: false,
          }),
        ]),
      ],
      [event("turn.started", "handling", request.id, DAY_ONE + 1)],
    );

    expect(lines).toMatchObject([
      { count: 1, unanswered: 0, active: 1, failed: 0 },
    ]);
  });

  it("counts a batch by its declared message count once", () => {
    const row = eventRow("batch", DAY_ONE, {
      title: "Three alerts",
      reference: "INC-3",
    });
    if (row.message.kind !== "external" || row.message.event === undefined)
      throw new Error("expected an external event");
    const batch = {
      ...row,
      message: {
        ...row.message,
        event: {
          ...row.message.event,
          batch: { count: 3, open: 2, firstAt: DAY_ONE, lastAt: DAY_ONE + 2 },
        },
      },
    };

    expect(lineSummaries([batch], [])).toMatchObject([{ count: 3 }]);
  });

  it("does not credit a request for unposted words, and preserves it at the next person boundary", () => {
    const request = alert("request-words", DAY_ONE, "Disk");
    const drawn = drawRun(
      [
        requestRow(request),
        turn("handling", DAY_ONE + 1, [
          words("not-a-post", DAY_ONE + 1, request.id),
        ]),
        ownerRow("person", DAY_ONE + 2),
      ],
      {
        events: [
          event("turn.started", "handling", request.id, DAY_ONE + 1),
          event("turn.completed", "handling", null, DAY_ONE + 2),
        ],
        activeTurn: null,
      },
      [],
      asListed,
    );

    expect([...drawn.lines.values()]).toMatchObject([
      { count: 1, answered: 0 },
    ]);
    expect(
      drawn.rows.some(
        (row) => row.kind === "hydrated" && row.model.id === "person",
      ),
    ).toBe(true);
  });

  it("starts a fresh line after a person message even for the same webhook binding", () => {
    const first = alert("request-1", DAY_ONE, "Repeated title");
    const second = alert("request-2", DAY_ONE + 3, "Repeated title");
    const drawn = drawRun(
      [requestRow(first), ownerRow("person", DAY_ONE + 2), requestRow(second)],
      { events: [], activeTurn: null },
      [],
      asListed,
    );

    expect([...drawn.lines.values()].map(({ count }) => count)).toEqual([1, 1]);
  });

  it("keeps separately named Slack and webhook conversations distinct", () => {
    const drawn = drawRun(
      [
        outsideRow(priya("slack-message", DAY_ONE)),
        requestRow(alert("webhook-request", DAY_ONE + 1, "Same words")),
      ],
      { events: [], activeTurn: null },
      [],
      asListed,
    );

    expect([...drawn.lines.values()]).toHaveLength(1);
    expect([...drawn.lines.values()][0].conversations).toHaveLength(2);
  });
});
