import {
  act,
  cleanup,
  fireEvent,
  screen,
  within,
} from "@testing-library/react";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DAY_ONE,
  renderRows,
  turn,
  words,
} from "@/components/courier/__tests__/courier-outside-folds-support";
import {
  alert,
  answered,
  ran,
  requestRow,
  steer,
  type Scene,
} from "@/components/courier/__tests__/courier-webhook-folds-support";
import type { ChatMessage } from "@/stores/composer/chat-store";
import {
  BOT,
  cleanUpOldHistoryEnvironment,
  EPIC_ID,
  installOldHistoryEnvironment,
  mount,
  mountWithFind,
  rowOf,
  scene,
  settle,
} from "./chat-messages-old-history-helpers";

beforeEach(installOldHistoryEnvironment);

afterEach(() => {
  cleanup();
  cleanUpOldHistoryEnvironment();
  vi.unstubAllGlobals();
});

class FakeHighlight {
  readonly ranges: ReadonlyArray<Range>;
  constructor(...ranges: ReadonlyArray<Range>) {
    this.ranges = ranges;
  }
}

const ANSWER = "The papaya box is fine.";

function rows(input: Scene): ReadonlyArray<ChatMessage> {
  return renderRows(input.messages, {
    events: input.events,
    activeTurn: null,
  });
}

function one(title: string): Scene {
  return {
    messages: [
      requestRow(alert("r1", DAY_ONE, title)),
      turn("t1", DAY_ONE + 1, [words(ANSWER, DAY_ONE + 1, null)]),
    ],
    events: ran("t1", "r1", DAY_ONE + 1),
  };
}

const LATENCY = "p95 latency above 2 s";

function dividers(): HTMLElement[] {
  return screen
    .queryAllByTestId("outside-fold")
    .map((fold) => within(fold).getByRole("button"));
}

async function press(element: HTMLElement): Promise<void> {
  act(() => {
    fireEvent.click(element);
  });
  await settle();
}

describe("a webhook's finished requests in the list", () => {
  it("opens one box of the fields and the answer, and closes it", async () => {
    mount(scene(null, rows(one(LATENCY))));
    await settle();
    expect(dividers().map((d) => d.textContent)).toEqual([
      `Alerts · ${LATENCY}`,
    ]);
    expect(screen.queryByText("quince-7")).toBeNull();
    expect(screen.queryByText(ANSWER)).toBeNull();

    await press(dividers()[0]);

    const boxes = screen.getAllByTestId("outside-fold-box");
    expect(boxes).toHaveLength(2);
    expect(within(boxes[0]).getByText("quince-7")).toBeTruthy();
    expect(within(boxes[1]).getByText(ANSWER)).toBeTruthy();
    // The box is the fold's own: the request draws none inside it.
    expect(boxes[0].querySelector(".border-input")).toBeNull();
    expect(screen.getByText(LATENCY).className).toContain("sr-only");

    await press(dividers()[0]);
    expect(screen.queryByText("quince-7")).toBeNull();
  });

  it("counts equal ones, and requests one turn took in", async () => {
    const equal = answered(
      [0, 1, 2, 3].map((index) =>
        alert(`q${String(index)}`, DAY_ONE + index * 10, "Queue is growing"),
      ),
    );
    mount(scene(null, rows(equal)));
    await settle();
    expect(dividers().map((d) => d.textContent)).toEqual([
      "Alerts · Queue is growing · 4",
    ]);
    cleanup();

    const [a, b, c] = ["One", "Two", "Three"].map((title, index) =>
      alert(`r${String(index)}`, DAY_ONE + index, title),
    );
    mount(
      scene(
        null,
        rows({
          messages: [
            requestRow(a),
            requestRow(b),
            requestRow(c),
            turn("t1", DAY_ONE + 10, [
              steer(b.id, DAY_ONE + 11),
              steer(c.id, DAY_ONE + 12),
              words(ANSWER, DAY_ONE + 13, null),
            ]),
          ],
          events: ran("t1", a.id, DAY_ONE + 10),
        }),
      ),
    );
    await settle();
    expect(dividers().map((d) => d.textContent)).toEqual([
      "Alerts · 3 requests",
    ]);
  });

  it.each([
    { where: "the answer", query: "papaya" },
    { where: "a field", query: "quince" },
    { where: "the title", query: "latency" },
  ])("opens the fold for find on $where", async ({ query }) => {
    // jsdom resolves no utility classes, and the title is clipped by one.
    const style = document.createElement("style");
    style.textContent = ".text-ellipsis { text-overflow: ellipsis }";
    document.head.append(style);
    // jsdom paints no highlights, and a match is only followed where it can.
    vi.stubGlobal("CSS", { highlights: new Map(), escape: String });
    vi.stubGlobal("Highlight", FakeHighlight);
    const { adapter } = mountWithFind(scene(null, rows(one(LATENCY))));
    await settle();

    act(() => {
      void adapter().search({ requestId: 1, query, matchCase: false });
    });
    await settle();

    expect(adapter().getSnapshot()).toMatchObject({ current: 1, total: 1 });
    expect(dividers()[0].getAttribute("aria-expanded")).toBe("true");
    if (query === "latency") {
      expect(
        screen.getByText(LATENCY).hasAttribute("data-find-whole-line"),
      ).toBe(true);
    }
    style.remove();
  });

  function four(prefix: string): Scene {
    return answered(
      [0, 1, 2, 3].map((index) =>
        alert(`${prefix}${String(index)}`, DAY_ONE + index * 10, "Disk"),
      ),
    );
  }

  it.each([
    { which: "the first of its divider", prefix: "a", index: 0 },
    { which: "the third of four", prefix: "b", index: 2 },
  ])("opens the fold for a link to $which", async ({ prefix, index }) => {
    const target = `${prefix}${String(index)}`;
    const mounted = mount(scene(null, rows(four(prefix))));
    await settle();
    expect(dividers()[0].getAttribute("aria-expanded")).toBe("false");

    mounted.update({
      scrollRequest: {
        kind: "message",
        messageId: target,
        blockId: null,
        requestId: 1,
      },
    });
    await settle();

    expect(dividers()[0].getAttribute("aria-expanded")).toBe("true");
    expect(rowOf(target)).not.toBeNull();
  });

  it("opens the fold for a link whose row loads after it", async () => {
    const mounted = mount({
      ...scene(null, []),
      scrollRequest: {
        kind: "message",
        messageId: "c2",
        blockId: null,
        requestId: 1,
      },
    });
    await settle();

    mounted.update({ messages: rows(four("c")) });
    await settle();

    expect(dividers()[0].getAttribute("aria-expanded")).toBe("true");
    expect(rowOf("c2")).not.toBeNull();
  });
});

/** The scene's chat in the classic view, as the kind of chat `chatKind` says. */
async function mountClassic(chatKind: "bot" | "agent", input: Scene) {
  const mounted = mountWithFind({
    ...scene(null, rows(input)),
    courierSkin: false,
  });
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error("expected open task store");
  act(() => {
    handle.store.setState((state) => ({
      chats: {
        ...state.chats,
        byId: {
          ...state.chats.byId,
          [BOT]: { ...state.chats.byId[BOT], chatKind },
        },
      },
    }));
  });
  await settle();
  return mounted;
}

describe("a webhook's finished request in the classic view", () => {
  it("folds in a worker's chat, opens on a press, and opens for find", async () => {
    const { adapter } = await mountClassic("agent", one(LATENCY));
    expect(dividers().map((d) => d.textContent)).toEqual([
      `Alerts · ${LATENCY}`,
    ]);
    expect(screen.queryByText("quince-7")).toBeNull();
    expect(screen.queryByText(ANSWER)).toBeNull();

    await press(dividers()[0]);
    expect(screen.getAllByTestId("outside-fold-box")).toHaveLength(2);
    expect(screen.getByText("quince-7")).toBeTruthy();
    expect(screen.getByText(ANSWER)).toBeTruthy();

    await press(dividers()[0]);
    act(() => {
      void adapter().search({
        requestId: 1,
        query: "papaya",
        matchCase: false,
      });
    });
    await settle();
    expect(dividers()[0].getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(ANSWER)).toBeTruthy();
  });

  it("draws a bot's Detailed view in full, under no divider", async () => {
    await mountClassic("bot", one(LATENCY));

    expect(dividers()).toEqual([]);
    expect(screen.getByText("quince-7")).toBeTruthy();
    expect(screen.getByText(ANSWER)).toBeTruthy();
  });
});
