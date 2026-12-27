import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ActivityLine,
  Conversation,
  OutsidePart,
} from "@/components/courier/outside-activity";
import { OutsideActivityView } from "@/components/courier/outside-activity-view";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import {
  installLegendListTestClock,
  installLegendListViewportMetrics,
  restoreLegendListTestClock,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { makeOutsideActivityTileRef } from "@/stores/epics/canvas/tile-schema/outside-activity-tile";
import type { OutsideActivityFilter } from "@/stores/epics/canvas/types";
import type { ChatMessage } from "@/stores/composer/chat-store";

vi.mock("@/components/chat/chat-message", () => ({
  ChatMessage: ({ message }: { readonly message: ChatMessage }) => (
    <div data-testid="expanded-message">{message.content}</div>
  ),
}));
vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => () => undefined,
}));

const NODE = makeOutsideActivityTileRef({
  epicId: "activity-epic",
  chatId: "reviewer",
  hostId: "host-a",
  ownerUserId: "viewer-a",
  courier: true,
  lineId: "activity-line",
  name: "Slack",
  filter: "all",
});

function group(input: {
  readonly id: string;
  readonly name: string;
  readonly content: string;
  readonly ordinal: number;
  readonly answered: number;
  readonly unanswered: number;
}): Conversation {
  const model: ChatMessage = {
    ...makeMessage(input.ordinal, "user"),
    id: input.id,
    content: input.content,
  };
  const part: OutsidePart = {
    row: {
      kind: "hydrated",
      key: input.id,
      ordinal: input.ordinal,
      model,
      part: null,
    },
    at: input.ordinal,
    arrival: null,
    post: null,
    answers: undefined,
    send: null,
  };
  return {
    id: input.id,
    place: JSON.stringify(["slack", input.name]),
    name: input.name,
    provider: "slack",
    parts: [part],
    at: input.ordinal,
    count: input.answered + input.unanswered,
    answered: input.answered,
    unanswered: input.unanswered,
    active: 0,
    failed: 0,
  };
}

function line(conversations: ReadonlyArray<Conversation>): ActivityLine {
  const answered = conversations.reduce((sum, item) => sum + item.answered, 0);
  const unanswered = conversations.reduce(
    (sum, item) => sum + item.unanswered,
    0,
  );
  return {
    id: "activity-line",
    day: 0,
    providers: ["slack"],
    name: "#eng",
    counts: [],
    conversations: [...conversations],
    answered,
    unanswered,
    count: answered + unanswered,
    active: 0,
    failed: 0,
    complete: true,
  };
}

const ANSWERED = group({
  id: "answered-row",
  name: "Alex",
  content: "The release is ready.",
  ordinal: 4,
  answered: 2,
  unanswered: 0,
});
const UNANSWERED = group({
  id: "unanswered-row",
  name: "Priya",
  content: "Please review this change.",
  ordinal: 9,
  answered: 0,
  unanswered: 3,
});

const FILTER: OutsideActivityFilter = "all";

beforeEach(() => {
  installLegendListViewportMetrics();
  installLegendListTestClock();
});

afterEach(() => {
  cleanup();
  restoreLegendListTestClock();
  vi.restoreAllMocks();
});

describe("OutsideActivityView", () => {
  it("explains when a restored line no longer exists", () => {
    render(
      <OutsideActivityView
        node={NODE}
        line={null}
        onFilter={vi.fn()}
        onDemand={vi.fn()}
      />,
    );
    expect(screen.getByRole("status").textContent).toBe(
      "This activity is no longer available.",
    );
  });

  it("filters live conversations and keeps an expanded row open as activity arrives", async () => {
    const onFilter = vi.fn<(filter: OutsideActivityFilter) => void>();
    const release = vi.fn();
    const onDemand = vi.fn(() => release);
    const initialLine = line([ANSWERED, UNANSWERED]);
    const view = render(
      <OutsideActivityView
        node={{ ...NODE, filter: FILTER }}
        line={initialLine}
        onFilter={onFilter}
        onDemand={onDemand}
      />,
    );

    await settleLegendList();
    expect(screen.getByRole("button", { name: "All 5" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Answered 2" })).toBeTruthy();
    const unansweredFilter = screen.getByRole("button", {
      name: "Not answered 3",
    });

    fireEvent.click(unansweredFilter);
    expect(onFilter).toHaveBeenLastCalledWith("unanswered");
    view.rerender(
      <OutsideActivityView
        node={{ ...NODE, filter: "unanswered" }}
        line={initialLine}
        onFilter={onFilter}
        onDemand={onDemand}
      />,
    );
    await settleLegendList();

    expect(screen.getByRole("button", { name: /Priya/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Alex/ })).toBeNull();
    const conversation = screen.getByRole("button", { name: /Priya/ });
    fireEvent.click(conversation);
    expect(conversation.getAttribute("aria-expanded")).toBe("true");
    expect((await screen.findByTestId("expanded-message")).textContent).toBe(
      "Please review this change.",
    );
    expect(onDemand).toHaveBeenCalledWith([9]);

    const incoming = group({
      id: "new-unanswered-row",
      name: "Sam",
      content: "Can you check this too?",
      ordinal: 12,
      answered: 0,
      unanswered: 1,
    });
    view.rerender(
      <OutsideActivityView
        node={{ ...NODE, filter: "unanswered" }}
        line={line([ANSWERED, UNANSWERED, incoming])}
        onFilter={onFilter}
        onDemand={onDemand}
      />,
    );
    await settleLegendList();
    expect(screen.getByRole("button", { name: /Sam/ })).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: /Priya/ })
        .getAttribute("aria-expanded"),
    ).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Answered 2" }));
    expect(onFilter).toHaveBeenLastCalledWith("answered");
    view.rerender(
      <OutsideActivityView
        node={{ ...NODE, filter: "answered" }}
        line={line([ANSWERED, UNANSWERED, incoming])}
        onFilter={onFilter}
        onDemand={onDemand}
      />,
    );
    await settleLegendList();
    expect(
      screen
        .getByRole("button", { name: /Alex/ })
        .getAttribute("aria-expanded"),
    ).toBe("false");
    expect(screen.queryByRole("button", { name: /Sam/ })).toBeNull();

    view.unmount();
    expect(release).toHaveBeenCalled();
  });
});
