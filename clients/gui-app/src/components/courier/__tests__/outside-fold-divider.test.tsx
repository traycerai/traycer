import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { formatFullTimestamp } from "@/lib/relative-time";
import { courierClockLabel } from "@/components/courier/courier-time-label";
import { ChatTileSessionContext } from "@/components/chat/chat-tile-session-context";
import {
  ChatSessionHandleContext,
  PublishedCloudChatHistoryContext,
} from "@/components/courier/chat-history-fact";
import {
  DAY_ONE,
  asListed,
  drawRun,
  outsideRow,
  priya,
  ownerRow,
  posted,
  post,
  turn,
  type Drawn,
} from "@/components/courier/__tests__/courier-outside-folds-support";
import {
  ConversationPreview,
  OutsideActivityRow,
} from "@/components/courier/outside-fold-divider";
import { ActivityGroupOpenStoreProvider } from "@/stores/chats/activity-group-open-store";
import type { ActivityItem } from "@/components/courier/outside-activity";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";

const { openPlace } = vi.hoisted(() => ({ openPlace: vi.fn() }));

vi.mock("@/components/courier/outside-activity-tab", async (importOriginal) => {
  const original =
    await importOriginal<
      typeof import("@/components/courier/outside-activity-tab")
    >();
  return { ...original, useOpenPlaceActivityTab: () => openPlace };
});

vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => () => undefined,
}));

afterEach(cleanup);

function openedItem(messages: ReadonlyArray<Message>): {
  readonly drawn: Drawn;
  readonly item: ActivityItem;
} {
  const closed = drawRun(
    messages,
    { events: [], activeTurn: null },
    [],
    asListed,
  );
  const line = [...closed.lines.values()][0];
  const drawn = drawRun(
    messages,
    { events: [], activeTurn: null },
    [line.id],
    asListed,
  );
  const marker = drawn.rows.find(
    (row) =>
      row.kind === "hydrated" && row.activity?.content.kind === "preview",
  );
  if (marker?.kind !== "hydrated" || marker.activity === undefined)
    throw new Error("expected an opened activity card row");
  return { drawn, item: marker.activity };
}

describe("opened outside activity cards", () => {
  it("counts only messages on the line when the bot has posted a reply", () => {
    const { drawn } = openedItem([
      outsideRow(priya("question", DAY_ONE)),
      turn("later", DAY_ONE + 1, [posted("post", DAY_ONE + 1, "question")]),
    ]);
    const head = drawn.rows.find(
      (row) => row.kind === "hydrated" && row.activity?.content.kind === "head",
    );
    if (head?.kind !== "hydrated" || !head.activity)
      throw new Error("Missing activity header");
    render(
      <ActivityGroupOpenStoreProvider store={null}>
        <OutsideActivityRow item={head.activity} message={head.model}>
          {null}
        </OutsideActivityRow>
      </ActivityGroupOpenStoreProvider>,
    );
    const button = screen.getByRole("button");
    expect(button.textContent).not.toMatch(/answered/i);
    expect(button.getAttribute("aria-label")).toBe("#eng · 1 message");
  });

  it("hides the per-row Held label at phone width", () => {
    const { drawn, item } = openedItem([outsideRow(priya("queued", DAY_ONE))]);
    if (item.content.kind !== "preview") throw new Error("expected a preview");
    const group = item.content.cards[0].rows[0].group;
    group.held = 1;
    render(
      <ActivityGroupOpenStoreProvider store={null}>
        <OutsideActivityRow item={item} message={drawn.rendered[0]}>
          {null}
        </OutsideActivityRow>
      </ActivityGroupOpenStoreProvider>,
    );
    expect(screen.getByText("Held").className).toContain("@max-sm:sr-only");
  });

  it.each([true, false])(
    "shows only the first writer’s own reply (answered=%s)",
    (answered) => {
      const maya = priya("Can I delete production?", DAY_ONE);
      const jo = priya("Is my export ready?", DAY_ONE + 1);
      const { item } = openedItem([
        outsideRow({
          ...maya,
          name: "Maya",
          place: { ...maya.place, thread: "shared" },
        }),
        outsideRow({
          ...jo,
          name: "Jo",
          place: { ...jo.place, thread: "shared" },
        }),
        ownerRow("boundary", DAY_ONE + 2),
        turn("later", DAY_ONE + 3, [
          ...(answered ? [posted("Keep it.", DAY_ONE + 3, maya.id)] : []),
          posted("Yes, it is ready.", DAY_ONE + 4, jo.id),
        ]),
      ]);
      render(
        <ConversationPreview
          group={item.line.conversations[0]}
          expanded={false}
          heading={false}
          toggle={vi.fn()}
        />,
      );
      const preview = screen.getByRole("button").textContent;
      expect(preview).toContain(maya.id);
      expect(preview).not.toContain("Yes, it is ready.");
      expect(preview.includes("Keep it.")).toBe(answered);
    },
  );

  it("shows an answer without its Markdown marks and a question as written", () => {
    const question = "Is **vinegar** safe?";
    const { item } = openedItem([
      outsideRow(priya(question, DAY_ONE)),
      turn("later", DAY_ONE + 1, [
        posted("**White vinegar.** Fill the kettle.", DAY_ONE + 1, question),
      ]),
    ]);
    render(
      <ConversationPreview
        group={item.line.conversations[0]}
        expanded={false}
        heading={false}
        toggle={vi.fn()}
      />,
    );
    const preview = screen.getByRole("button").textContent;
    expect(preview).toContain("White vinegar. Fill the kettle.");
    expect(preview).toContain(question);
  });

  it.each([
    [
      "Act quickly, and **blot, don't rub**.",
      "Act quickly, and blot, don't rub.",
    ],
    ["![](a.png) ![](b.png)", "![](a.png) ![](b.png)"],
  ])("shows a message the bot started, %s, as %s", (text, shown) => {
    const { drawn, item } = openedItem([
      turn("alone", DAY_ONE, [posted(text, DAY_ONE, null)]),
    ]);
    render(
      <ActivityGroupOpenStoreProvider store={null}>
        <OutsideActivityRow item={item} message={drawn.rendered[0]}>
          {null}
        </OutsideActivityRow>
      </ActivityGroupOpenStoreProvider>,
    );
    expect(screen.getByTestId("outside-activity-cards").textContent).toContain(
      shown,
    );
  });

  it("shows the full date on hover without lengthening the card clock", async () => {
    const user = userEvent.setup();
    const { drawn, item } = openedItem([outsideRow(priya("message", DAY_ONE))]);
    render(
      <ActivityGroupOpenStoreProvider store={null}>
        <OutsideActivityRow item={item} message={drawn.rendered[0]}>
          {null}
        </OutsideActivityRow>
      </ActivityGroupOpenStoreProvider>,
    );

    const clock = screen.getByText(courierClockLabel(DAY_ONE));
    await user.hover(clock);
    expect((await screen.findByRole("tooltip")).textContent).toBe(
      formatFullTimestamp(DAY_ONE),
    );
  });

  it("shows four place cards, one Show all link, and a single responsive grid", () => {
    const messages = Array.from({ length: 6 }, (_, index) => {
      const id = `place-${String(index + 1)}`;
      const outside = priya(id, DAY_ONE + index);
      return outsideRow({
        ...outside,
        place: { ...outside.place, id, name: `#${id}` },
      });
    });
    const { drawn, item } = openedItem(messages);
    const message = drawn.rendered[0];

    render(
      <ActivityGroupOpenStoreProvider store={null}>
        <OutsideActivityRow item={item} message={message}>
          {null}
        </OutsideActivityRow>
      </ActivityGroupOpenStoreProvider>,
    );

    const cards = screen.getByTestId("outside-activity-cards");
    expect(cards.getAttribute("data-find-skip")).toBe("");
    expect(
      within(cards).getByRole("button", { name: /#place-6/ }),
    ).toBeTruthy();
    expect(
      within(cards).getByRole("button", { name: /#place-5/ }),
    ).toBeTruthy();
    expect(
      within(cards).getByRole("button", { name: /#place-4/ }),
    ).toBeTruthy();
    expect(
      within(cards).getByRole("button", { name: /#place-3/ }),
    ).toBeTruthy();
    expect(
      within(cards).getByRole("button", { name: "Show all 6" }),
    ).toBeTruthy();
    expect(within(cards).queryByText(/not answered/i)).toBeNull();
    expect(screen.queryByTestId("outside-fold-box")).toBeNull();

    const grid = cards.querySelector(".grid");
    expect(grid?.className).toContain("grid-cols-1");
    expect(grid?.className).toContain("@xl:grid-cols-2");
  });

  it("opens the selected place through the place activity action", () => {
    const messages = Array.from({ length: 2 }, (_, index) => {
      const id = `place-${String(index + 1)}`;
      const outside = priya(id, DAY_ONE + index);
      return outsideRow({
        ...outside,
        place: { ...outside.place, id, name: `#${id}` },
      });
    });
    const { drawn, item } = openedItem(messages);
    const message = drawn.rendered[0];
    const target =
      item.content.kind === "preview"
        ? item.content.cards[0]?.group
        : undefined;
    if (!target) throw new Error("expected a place card");
    render(
      <ActivityGroupOpenStoreProvider store={null}>
        <OutsideActivityRow item={item} message={message}>
          {null}
        </OutsideActivityRow>
      </ActivityGroupOpenStoreProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: /#place-2/ }));

    expect(openPlace).toHaveBeenCalledWith(item.line, target);
  });

  it("keeps a published failed-answer card readable without post actions", () => {
    const message = outsideRow(priya("failed-message", DAY_ONE));
    const failed = post("failed-answer", DAY_ONE + 1, "failed-message", {
      status: "failed",
      cause: "no_answer",
      dismissed: false,
    });
    const { drawn, item } = openedItem([
      message,
      turn("failed-turn", DAY_ONE + 1, [failed]),
    ]);
    const transcriptMessage = drawn.rendered[0];

    render(
      <PublishedCloudChatHistoryContext value={{ chatId: "published-chat" }}>
        <ChatSessionHandleContext value={null}>
          <ChatTileSessionContext value={null}>
            <ActivityGroupOpenStoreProvider store={null}>
              <OutsideActivityRow item={item} message={transcriptMessage}>
                {null}
              </OutsideActivityRow>
            </ActivityGroupOpenStoreProvider>
          </ChatTileSessionContext>
        </ChatSessionHandleContext>
      </PublishedCloudChatHistoryContext>,
    );

    expect(screen.getByRole("alert").textContent).toContain(
      "The answer to Priya Shah was not sent",
    );
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
    expect(screen.getByRole("button", { name: /Priya Shah/ })).toBeTruthy();
  });
});
